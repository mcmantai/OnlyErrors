//! Decides which log events are errors.
//!
//! Matching happens twice. CloudWatch applies a broad filter built from the enabled
//! rules, so only candidates leave AWS. Each candidate is then classified here,
//! where the log level and "0 errors" style phrases can be taken into account.

use crate::parse::json_message;
use regex::{Captures, Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{borrow::Cow, sync::LazyLock};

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
    let join = |parts: &[String]| Some(format!("%{}%", parts.join("|"))).filter(|f| f.len() <= MAX_AWS_FILTER);
    let filter = join(&parts)?;
    if level_rule(rules, "error").is_some() {
        parts.extend(aws_regex(r#"level"\s*:\s*5\d"#));
    }
    if level_rule(rules, "fatal").is_some() {
        parts.extend([r#"level"\s*:\s*60"#, "critical", "panic"].into_iter().filter_map(aws_regex));
    }
    // Long custom rules may leave no room. Going without beats downloading everything.
    join(&parts).or(Some(filter))
}

/// The ERROR and FATAL rules also cover other ways of logging at that level, such as
/// CRITICAL or a number, unless they are turned off.
fn level_rule(rules: &[Rule], word: &str) -> Option<Severity> {
    rules
        .iter()
        .find(|r| r.enabled && r.kind == MatchKind::Word && r.pattern.eq_ignore_ascii_case(word))
        .map(|r| r.severity)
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
    /// What a line logged at each level counts as, when that level's rule is on.
    error_level: Option<Severity>,
    fatal_level: Option<Severity>,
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

/// Whether "Error: null" goes on to say something, as in "Error: null value in column".
fn goes_on(found: &str, rest: &str) -> bool {
    static SENTENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(?:error|exception):\s").unwrap());
    static NEXT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?: +|-)([A-Za-z][\w.-]*)( *[:=])?").unwrap());
    // "errors: 0 in 5 files" is a count, and "error=0 done" is a field.
    if !SENTENCE.is_match(found) {
        return false;
    }
    NEXT.captures(rest).is_some_and(|next| {
        let nothing = ["found", "detected", "reported", "occurred"].iter().any(|w| next[1].eq_ignore_ascii_case(w));
        next.get(2).is_none() && !nothing
    })
}

/// Removes phrases that say there was no error.
fn without_negated(message: &str) -> Cow<'_, str> {
    NEGATED.replace_all(message, |found: &Captures| {
        let whole = found.get(0).expect("the whole match");
        if goes_on(whole.as_str(), &message[whole.end()..]) { whole.as_str().to_string() } else { " ".into() }
    })
}

/// CRITICAL written as a level, or the first line of a Go crash. "Found 3 CRITICAL
/// issues" and "CRITICAL: 0" are not levels.
static CRITICAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:^|[\s|(-])\[CRITICAL\]|(?:^|[\s|-])CRITICAL(?:\s*\||\t| - |:\s*(?:[^\s\d]|$))|^(?:\d{4}-\d\d-\d\d\S*\s+(?:\d\d:\S+\s+)?(?:[0-9a-f]{8}-[0-9a-f-]{27}\s+)?)?CRITICAL\s|\blevel=(?:critical|CRITICAL)\b|^panic: ",
    )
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
        Ok(Self {
            rules: compiled,
            aws_filter: aws_filter(rules),
            error_level: level_rule(rules, "error"),
            fatal_level: level_rule(rules, "fatal"),
        })
    }

    /// What the line's own level makes it, whatever its words are.
    fn by_level(&self, message: &str, json: Option<&Value>) -> Option<Severity> {
        match json.and_then(json_level) {
            Some(Level::Loud(Severity::Fatal)) => return self.fatal_level,
            Some(Level::Loud(_)) => return self.error_level,
            Some(Level::Quiet) => return None,
            None => {}
        }
        let header: String = message.lines().next().unwrap_or("").chars().take(110).take_while(|c| *c != '{').collect();
        self.fatal_level.filter(|_| CRITICAL.is_match(&header))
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
        let by_level = self.by_level(message, json);
        let message = said.as_deref().unwrap_or(message);
        let cleaned = without_negated(message);
        let matched = self
            .rules
            .iter()
            .filter(|(regex, _)| regex.is_match(&cleaned))
            .map(|(_, severity)| *severity)
            .chain(by_level)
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
        // Leaves room for rules of your own.
        assert!(filter.len() < MAX_AWS_FILTER / 2, "{}", filter.len());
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
    fn finds_errors_by_their_level_alone() {
        for (message, severity) in [
            (r#"{"level":50,"msg":"payment declined"}"#, Severity::Error),
            (r#"{"level": 60, "msg":"database gone"}"#, Severity::Fatal),
            (r#"{"level":"CRITICAL","message":"database gone"}"#, Severity::Fatal),
            ("[CRITICAL]\t2026-01-01T00:00:00.000Z\tabc\tdatabase gone", Severity::Fatal),
            ("CRITICAL:root:database gone", Severity::Fatal),
            ("CRITICAL database gone", Severity::Fatal),
            ("2026-01-01 10:00:00,000 - app - CRITICAL - database gone", Severity::Fatal),
            ("2026-01-01 10:00:00.000 | CRITICAL | app:run:1 - database gone", Severity::Fatal),
            ("2026-01-01 10:00:00,000 CRITICAL database gone", Severity::Fatal),
            ("level=critical msg=\"database gone\"", Severity::Fatal),
            ("panic: runtime index out of range", Severity::Fatal),
        ] {
            assert_eq!(classify(message), Some(severity), "{message}");
            assert!(aws_lets_through(&default_rules(), message), "{message}");
        }
        for message in [
            "critical path computed",
            "Found 3 CRITICAL issues",
            "Total: 4 (HIGH: 4, CRITICAL: 0)",
            "INFO don't panic: all good",
            r#"{"level":30,"msg":"critical section entered"}"#,
            r#"{"note":"2026 - CRITICAL - x"}"#,
        ] {
            assert_eq!(classify(message), None, "{message}");
        }
    }

    #[test]
    fn levels_follow_the_error_and_fatal_rules() {
        let mut rules = default_rules();
        rules.retain(|r| r.pattern == "Task timed out");
        let detector = Detector::new(&rules).unwrap();
        assert!(!detector.aws_filter.as_ref().unwrap().contains("5\\d"));
        for message in [r#"{"level":50,"msg":"payment declined"}"#, "[CRITICAL] database gone"] {
            assert_eq!(detector.classify(message, find_json(message).as_ref()), None, "{message}");
        }
    }

    #[test]
    fn long_rules_leave_out_levels_before_needing_a_full_download() {
        let mut rules = default_rules();
        rules.push(Rule { pattern: "x".repeat(170), kind: MatchKind::Contains, severity: Severity::Error, enabled: true });
        let filter = aws_filter(&rules).unwrap();
        assert!(filter.len() <= MAX_AWS_FILTER && !filter.contains("[Pp][Aa][Nn][Ii][Cc]"));
    }

    #[test]
    fn an_error_that_starts_with_a_zero_value_is_kept() {
        for message in [
            "error: null value in column \"email\" violates not-null constraint",
            "Error: None of the brokers responded",
            "Error: 0 of 3 replicas available",
        ] {
            assert_eq!(classify(message), Some(Severity::Error), "{message}");
        }
        for message in [
            "Error: null", "error: none found", "errors: 0 in 5 files", "error: 0, warnings: 2", "error: 0 warnings: 2",
            "error=null finished", r#"{"error": null, "ok": true}"#, "error: 0\nall done",
        ] {
            assert_eq!(classify(message), None, "{message}");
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
