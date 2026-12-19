//! Decides which log events are errors.
//!
//! Matching happens twice. CloudWatch applies a broad filter built from the enabled
//! rules, so only candidates leave AWS. Each candidate is then classified here,
//! where the log level and "0 errors" style phrases can be taken into account.

use crate::parse::json_message;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::LazyLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Timeout,
    Fatal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MatchKind {
    /// Matches anywhere, including inside a longer word ("ValueException").
    Contains,
    /// Matches only as a whole word ("error" but not "errors").
    Word,
    Regex,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Rule {
    pub pattern: String,
    pub kind: MatchKind,
    pub severity: Severity,
    pub enabled: bool,
}

pub fn default_rules() -> Vec<Rule> {
    let rule = |pattern: &str, kind, severity| Rule {
        pattern: pattern.into(),
        kind,
        severity,
        enabled: true,
    };
    vec![
        rule("ERROR", MatchKind::Word, Severity::Error),
        rule("FATAL", MatchKind::Word, Severity::Fatal),
        rule("Exception", MatchKind::Contains, Severity::Error),
        rule("Traceback", MatchKind::Contains, Severity::Error),
        rule("Task timed out", MatchKind::Contains, Severity::Timeout),
        rule("Unhandled", MatchKind::Contains, Severity::Error),
        rule("Error:", MatchKind::Contains, Severity::Error),
        // Covers both "Status: timeout" and JSON's "status":"timeout".
        rule(r#"\bstatus"?\s*:\s*"?timeout"#, MatchKind::Regex, Severity::Timeout),
    ]
}

/// The longest filter pattern the FilterLogEvents API accepts.
const MAX_AWS_FILTER: usize = 1024;

/// Writes one literal character in AWS filter syntax, ignoring case. AWS has no
/// case-insensitive flag and rejects most punctuation unless it is hex-escaped.
fn push_aws_char(out: &mut String, c: char) {
    match c {
        'a'..='z' | 'A'..='Z' => {
            out.extend(['[', c.to_ascii_uppercase(), c.to_ascii_lowercase(), ']']);
        }
        '0'..='9' | ':' | '_' | '#' | '=' | '@' | '/' | ';' | ',' | '-' => out.push(c),
        c if c.is_ascii() => out.push_str(&format!("\\x{:02X}", c as u32)),
        // Multi-byte characters are not supported, so match anything there.
        _ => out.push_str(".+"),
    }
}

/// Translates a regex rule, loosening it where AWS has no equivalent. The app
/// checks every event again, so matching too much is fine and too little is not.
fn aws_regex(pattern: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = pattern.chars().peekable();
    let mut repeatable = false;
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next()? {
                'b' => {
                    repeatable = false;
                    continue;
                }
                class @ ('d' | 'D' | 's' | 'S' | 'w' | 'W') => out.extend(['\\', class]),
                literal if literal.is_ascii_punctuation() => push_aws_char(&mut out, literal),
                _ => return None,
            },
            '*' | '+' | '?' if repeatable => {
                out.push(c);
                repeatable = false;
                continue;
            }
            '.' => out.push('.'),
            '|' if !out.is_empty() && !out.ends_with('|') && chars.peek().is_some() => {
                out.push('|');
                repeatable = false;
                continue;
            }
            '(' | ')' | '[' | ']' | '{' | '}' | '^' | '$' | '*' | '+' | '?' | '|' => return None,
            literal => push_aws_char(&mut out, literal),
        }
        repeatable = true;
    }
    (!out.is_empty() && !out.ends_with('|')).then_some(out)
}

fn aws_filter(rules: &[Rule]) -> Option<String> {
    let enabled = || rules.iter().filter(|r| r.enabled);
    let mut literals: Vec<String> =
        enabled().filter(|r| r.kind != MatchKind::Regex).map(|r| r.pattern.to_lowercase()).collect();
    // "error" already covers "error:".
    literals.sort_by_key(String::len);
    let mut kept: Vec<String> = Vec::new();
    for literal in literals {
        if !kept.iter().any(|k| literal.contains(k.as_str())) {
            kept.push(literal);
        }
    }
    let mut parts: Vec<String> = kept
        .iter()
        .map(|literal| {
            let mut out = String::new();
            literal.chars().for_each(|c| push_aws_char(&mut out, c));
            out
        })
        .collect();
    for rule in enabled().filter(|r| r.kind == MatchKind::Regex) {
        parts.push(aws_regex(&rule.pattern)?);
    }
    let filter = format!("%{}%", parts.join("|"));
    (filter.len() <= MAX_AWS_FILTER).then_some(filter)
}

impl Rule {
    fn source(&self) -> String {
        match self.kind {
            MatchKind::Contains => regex::escape(&self.pattern),
            MatchKind::Word => format!(r"\b{}\b", regex::escape(&self.pattern)),
            MatchKind::Regex => self.pattern.clone(),
        }
    }
}

pub struct Detector {
    rules: Vec<(Regex, Severity)>,
    /// A CloudWatch filter that lets through everything the rules could match, or
    /// `None` if a rule can't be expressed in AWS's limited regex syntax.
    pub aws_filter: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Level {
    Quiet,
    Loud(Severity),
}

static NEGATED: LazyLock<Regex> = LazyLock::new(|| {
    RegexBuilder::new(
        r#"\b(?:no|0|zero|without(?: any)?)\s+(?:unhandled\s+)?(?:errors?|exceptions?)\b|\b(?:errors?|exceptions?|errorMessage|errorType)\b["']?\s*[:=]\s*(?:0\b|null\b|none\b|nil\b|false\b|\[\]|\{\}|""|'')"#,
    )
    .case_insensitive(true)
    .build()
    .unwrap()
});

/// A level token near the start of a line: "[INFO]", "INFO:", "\tINFO\t",
/// "level=info", or "2026-01-01 10:00:00,000 - app - INFO - ...".
static LEVEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:^|[\s\[|(-])(?:level=)?(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|CRITICAL|FATAL|trace|debug|info|notice|warn|warning|error|critical|fatal)(?:\]|\)|:|\||\t| - | )",
    )
    .unwrap()
});

/// Evidence strong enough to outrank an INFO or WARN level.
static STRONG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"Traceback \(most recent call last\)|Task timed out after [\d.]+ seconds").unwrap()
});

fn parse_level(word: &str) -> Option<Level> {
    match word.to_ascii_lowercase().as_str() {
        "trace" | "debug" | "info" | "information" | "notice" | "warn" | "warning" => {
            Some(Level::Quiet)
        }
        "error" | "err" | "severe" => Some(Level::Loud(Severity::Error)),
        "critical" | "fatal" | "emergency" | "alert" | "panic" => Some(Level::Loud(Severity::Fatal)),
        _ => None,
    }
}

fn json_level(json: &Value) -> Option<Level> {
    for key in ["level", "levelname", "log_level", "logLevel", "severity", "lvl"] {
        // Some loggers capitalize these.
        let value = json.as_object().and_then(|o| o.iter().find(|(name, _)| name.eq_ignore_ascii_case(key)));
        match value.map(|(_, v)| v) {
            Some(Value::String(s)) => return parse_level(s),
            // Pino and Bunyan write numbers: 30 info, 40 warn, 50 error, 60 fatal.
            Some(Value::Number(n)) => {
                return match n.as_u64()? {
                    10..=49 => Some(Level::Quiet),
                    50..=59 => Some(Level::Loud(Severity::Error)),
                    60 => Some(Level::Loud(Severity::Fatal)),
                    _ => None,
                }
            }
            _ => {}
        }
    }
    None
}

fn text_level(message: &str) -> Option<Level> {
    let first = message.lines().next().unwrap_or("");
    // Only the header counts; "info" deep inside a sentence is not a level.
    let header: String = first.chars().take(110).collect();
    let found = LEVEL.captures(&header)?;
    let word = found.get(1)?;
    // Lowercase words are only levels in "level=info" or at the very start.
    let lower = word.as_str().chars().all(|c| c.is_ascii_lowercase());
    if lower && word.start() > 1 && !header[..word.start()].ends_with("level=") {
        return None;
    }
    parse_level(word.as_str())
}

/// CloudWatch's embedded metric format: numbers for graphs, written as a log line.
fn is_metric(json: &Value) -> bool {
    json.get("_aws").and_then(|aws| aws.get("CloudWatchMetrics")).is_some_and(Value::is_array)
}

impl Detector {
    pub fn new(rules: &[Rule]) -> Result<Self, String> {
        let mut compiled = Vec::new();
        for rule in rules.iter().filter(|r| r.enabled) {
            if rule.pattern.trim().is_empty() {
                return Err("A detection rule has an empty pattern.".into());
            }
            if rule.pattern.contains(['\n', '\r']) {
                return Err("Detection rules must fit on one line.".into());
            }
            let source = rule.source();
            let regex = RegexBuilder::new(&source)
                .case_insensitive(true)
                .build()
                .map_err(|_| format!("\"{}\" is not a valid regular expression.", rule.pattern))?;
            if regex.is_match("") {
                return Err(format!("\"{}\" matches every log line.", rule.pattern));
            }
            compiled.push((regex, rule.severity));
        }
        if compiled.is_empty() {
            return Err("Turn on at least one detection rule in Settings.".into());
        }
        Ok(Self { rules: compiled, aws_filter: aws_filter(rules) })
    }

    /// Returns the severity if this event is an error, or `None` if it is noise.
    pub fn classify(&self, message: &str, json: Option<&Value>) -> Option<Severity> {
        let level = json.and_then(json_level).or_else(|| text_level(message));
        // A metric's name often has "error" in it, so only what the line says counts.
        // One logged as an error, or with a traceback, is read like any other line.
        let said = match json {
            Some(json) if is_metric(json) && !matches!(level, Some(Level::Loud(_))) && !STRONG.is_match(message) => Some(json_message(json)?),
            _ => None,
        };
        let message = said.as_deref().unwrap_or(message);
        let cleaned = NEGATED.replace_all(message, " ");
        let matched = self
            .rules
            .iter()
            .filter(|(regex, _)| regex.is_match(&cleaned))
            .map(|(_, severity)| *severity)
            .max_by_key(|s| *s as u8)?;

        match level {
            Some(Level::Quiet) if !STRONG.is_match(message) => None,
            Some(Level::Loud(Severity::Fatal)) => Some(Severity::Fatal),
            _ => Some(matched),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::find_json;

    fn classify(message: &str) -> Option<Severity> {
        let detector = Detector::new(&default_rules()).unwrap();
        detector.classify(message, find_json(message).as_ref())
    }

    /// Stands in for AWS: its regex syntax is a subset of this crate's.
    fn aws_lets_through(rules: &[Rule], message: &str) -> bool {
        let filter = aws_filter(rules).unwrap();
        Regex::new(filter.trim_matches('%')).unwrap().is_match(message)
    }

    fn regex_rule(pattern: &str) -> Vec<Rule> {
        vec![Rule { pattern: pattern.into(), kind: MatchKind::Regex, severity: Severity::Error, enabled: true }]
    }

    #[test]
    fn aws_filter_uses_only_supported_syntax() {
        let filter = aws_filter(&default_rules()).unwrap();
        assert!(filter.len() < 400);
        let inner = filter.trim_matches('%');
        assert!(inner.chars().all(|c| c.is_ascii_alphanumeric() || r":_#=@/;,-^$?[]{}|\*+.".contains(c)), "{filter}");
        assert!(!inner.contains(r"\b"));
    }

    #[test]
    fn aws_filter_ignores_case_and_escapes_text() {
        assert!(aws_lets_through(&default_rules(), "eRRoR odd"));
        assert!(!aws_lets_through(&default_rules(), "INFO all good"));
        let mut rules = regex_rule("x");
        rules[0].kind = MatchKind::Contains;
        rules[0].pattern = "50% (naïve) %".into();
        assert!(aws_lets_through(&rules, "at 50% (Naïve) % now"));
    }

    #[test]
    fn complex_regex_rules_need_a_full_download() {
        assert!(aws_lets_through(&regex_rule(r"code=5\d\d|\bOOM\b"), "CODE=503"));
        for pattern in ["(a|b)c", "[0-9]+ failed", "^bad", "a{2}", "a+?", "a||b"] {
            assert!(aws_filter(&regex_rule(pattern)).is_none(), "{pattern}");
        }
    }

    #[test]
    fn finds_errors() {
        for (message, severity) in [
            ("ERROR could not connect", Severity::Error),
            ("error: lower case", Severity::Error),
            ("[ERROR] 2026-01-01T00:00:00.000Z abc boom", Severity::Error),
            ("java.lang.NullPointerException at Foo", Severity::Error),
            ("Traceback (most recent call last):\n  File \"a.py\"", Severity::Error),
            ("KeyError: 'id'", Severity::Error),
            ("FATAL out of memory", Severity::Fatal),
            ("2026-01-01T00:00:00Z abc Task timed out after 3.00 seconds", Severity::Timeout),
            ("REPORT RequestId: abc\tDuration: 3000 ms\tStatus: timeout", Severity::Timeout),
            (r#"{"type":"platform.report","record":{"status":"timeout"}}"#, Severity::Timeout),
            (r#"{"level":"ERROR","message":"bad"}"#, Severity::Error),
            (r#"{"level":50,"msg":"error calling api"}"#, Severity::Error),
            (r#"{"level":"CRITICAL","message":"error: db gone"}"#, Severity::Fatal),
            ("Unhandled promise rejection", Severity::Error),
        ] {
            assert_eq!(classify(message), Some(severity), "{message}");
            assert!(aws_lets_through(&default_rules(), message), "{message}");
        }
    }

    #[test]
    fn ignores_noise() {
        for message in [
            "INFO starting up",
            "START RequestId: abc Version: $LATEST",
            "REPORT RequestId: abc\tDuration: 12 ms\tBilled Duration: 13 ms",
            "Finished with 0 errors",
            "completed, no errors found",
            "summary errors=0 processed=10",
            r#"{"level":"INFO","message":"Exception handler registered"}"#,
            r#"{"status":"ok","error":null}"#,
            r#"{"level":30,"msg":"error budget is fine"}"#,
            "[INFO]\t2026-01-01T00:00:00.000Z\tabc\tRegistered error handler",
            "2026-01-01T00:00:00.000Z\tabc\tINFO\tError reporting enabled",
            "2026-01-01 10:00:00,000 - app - INFO - error handler ready",
            "level=info msg=\"error handler ready\"",
        ] {
            assert_eq!(classify(message), None, "{message}");
        }
    }

    #[test]
    fn metrics_are_not_errors_unless_they_report_one() {
        let metric = |more: &str| {
            format!(r#"{{"_aws":{{"Timestamp":1,"CloudWatchMetrics":[{{"Namespace":"App","Dimensions":[["Service"]],"Metrics":[{{"Name":"Error","Unit":"Count"}},{{"Name":"ValidationException"}}]}}]}},"Service":"App","Error":1,"ValidationException":2{more}}}"#)
        };
        for more in ["", r#","errorType":"ValueError""#, r#","message":"request finished""#, r#","level":"INFO","message":"error: retried""#] {
            assert_eq!(classify(&metric(more)), None, "{more}");
        }
        for more in [r#","message":"Error: could not save""#, r#","level":"ERROR","message":"could not save""#, r#","trace":"Traceback (most recent call last):""#] {
            assert_eq!(classify(&metric(more)), Some(Severity::Error), "{more}");
        }
        assert_eq!(classify(r#"{"_aws":"none","error":"Error: boom"}"#), Some(Severity::Error));
    }

    #[test]
    fn strong_evidence_outranks_a_quiet_level() {
        let message = "[INFO] failed\nTraceback (most recent call last):\n  File \"a.py\"";
        assert_eq!(classify(message), Some(Severity::Error));
    }

    #[test]
    fn the_word_info_inside_an_error_is_not_a_level() {
        assert_eq!(classify("Failed to load user info due to Error: 500"), Some(Severity::Error));
    }

    #[test]
    fn rejects_unusable_rules() {
        let rule = |pattern: &str, enabled| Rule {
            pattern: pattern.into(),
            kind: MatchKind::Regex,
            severity: Severity::Error,
            enabled,
        };
        assert!(Detector::new(&[rule("(", true)]).is_err());
        assert!(Detector::new(&[rule(".*", true)]).is_err());
        assert!(Detector::new(&[rule(" ", true)]).is_err());
        assert!(Detector::new(&[rule("ok", false)]).is_err());
    }

    #[test]
    fn json_level_names_ignore_capitals() {
        let detector = Detector::new(&default_rules()).unwrap();
        for key in ["Severity", "LEVEL", "LogLevel", "LevelName"] {
            let message = format!(r#"{{"{key}":"INFO","Message":"retrying after error: busy"}}"#);
            let json = serde_json::from_str(&message).unwrap();
            assert_eq!(detector.classify(&message, Some(&json)), None, "{key}");
        }
    }
}
