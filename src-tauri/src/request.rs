//! Picks out the log lines of one Lambda request. A log stream handles one request
//! at a time, so a request is everything from its START line to the next one.

use crate::{detect::{Detector, Severity}, parse};
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::sync::LazyLock;

static REPORT_FIELD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|\t)\s*(Duration|Memory Size|Max Memory Used|Status): ([\w.]+)").unwrap()
});

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    duration_ms: Option<f64>,
    memory_used_mb: Option<f64>,
    memory_size_mb: Option<f64>,
    /// "error" or "timeout" when Lambda says so.
    status: Option<String>,
}

/// Lines written by Lambda itself.
#[derive(Debug, PartialEq)]
pub enum Mark {
    Start(Option<String>),
    /// A new environment is starting, so no earlier request is in this stream.
    Init,
    Report(Report),
    /// Nothing the other lines don't already say.
    Other,
}

pub fn mark(raw: &str) -> Option<Mark> {
    if raw.starts_with("START RequestId: ") {
        return Some(Mark::Start(parse::request_id(raw)));
    }
    if raw.starts_with("INIT_START ") {
        return Some(Mark::Init);
    }
    if raw.starts_with("REPORT RequestId: ") {
        let mut report = Report::default();
        for field in REPORT_FIELD.captures_iter(raw) {
            let number = field[2].parse().ok();
            match &field[1] {
                "Duration" => report.duration_ms = number,
                "Memory Size" => report.memory_size_mb = number,
                "Max Memory Used" => report.memory_used_mb = number,
                _ => report.status = Some(field[2].to_string()),
            }
        }
        return Some(Mark::Report(report));
    }
    if raw.starts_with("END RequestId: ") || raw.starts_with("INIT_REPORT ") {
        return Some(Mark::Other);
    }
    // Functions set to JSON logs get the same lines as objects.
    if !raw.starts_with('{') || !raw.contains("\"platform.") {
        return None;
    }
    let json: Value = serde_json::from_str(raw).ok()?;
    let record = &json["record"];
    match json["type"].as_str()?.strip_prefix("platform.")? {
        "start" => Some(Mark::Start(record["requestId"].as_str().map(str::to_string))),
        "initStart" => Some(Mark::Init),
        "report" => Some(Mark::Report(Report {
            duration_ms: record["metrics"]["durationMs"].as_f64(),
            memory_used_mb: record["metrics"]["maxMemoryUsedMB"].as_f64(),
            memory_size_mb: record["metrics"]["memorySizeMB"].as_f64(),
            status: record["status"].as_str().filter(|s| *s != "success").map(str::to_string),
        })),
        _ => Some(Mark::Other),
    }
}

/// Whether a request can't continue past this line in the given direction.
pub fn is_start(raw: &str) -> bool {
    matches!(mark(raw), Some(Mark::Start(_) | Mark::Init))
}

pub fn is_end(raw: &str) -> bool {
    is_start(raw) || matches!(mark(raw), Some(Mark::Report(_)))
}

#[derive(Debug, Clone)]
pub struct Raw {
    pub id: String,
    pub timestamp_ms: i64,
    pub raw: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    id: String,
    timestamp_ms: i64,
    raw: String,
    /// The message without its timestamp and request ID, or a JSON line's message.
    text: String,
    /// All of a JSON line, when `text` is only its message.
    json: Option<String>,
    severity: Option<Severity>,
    /// The error these lines were loaded for.
    current: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestLogs {
    request_id: Option<String>,
    lines: Vec<Line>,
    /// Absent while the request is still running, or if its end wasn't found.
    report: Option<Report>,
    found_start: bool,
}

/// `lines` are oldest first, and `current` is the position of the error in them.
pub fn assemble(lines: &[Raw], current: usize, detector: &Detector) -> RequestLogs {
    let first = (0..=current).rev().find(|i| is_start(&lines[*i].raw));
    let last = (current + 1..lines.len()).find(|i| is_start(&lines[*i].raw)).unwrap_or(lines.len());
    let mut logs = RequestLogs { request_id: None, lines: Vec::new(), report: None, found_start: first.is_some() };
    for (i, line) in lines.iter().enumerate().take(last).skip(first.unwrap_or(0)) {
        let json = parse::find_json(&line.raw);
        let mut fields = None;
        let text = match mark(&line.raw) {
            Some(Mark::Start(id)) => {
                logs.request_id = id;
                "Request started".into()
            }
            Some(Mark::Init) => "Lambda started a new environment".into(),
            Some(Mark::Report(report)) => {
                logs.report = Some(report);
                "Request ended".into()
            }
            Some(Mark::Other) if i != current => continue,
            _ => match json.as_ref().and_then(|j| parse::message_text(&line.raw, j)) {
                Some(message) => {
                    fields = json.as_ref().and_then(|j| parse::json_fields(&line.raw, j));
                    parse::normalize(&message)
                }
                None => parse::body(&line.raw),
            },
        };
        logs.lines.push(Line {
            id: line.id.clone(),
            timestamp_ms: line.timestamp_ms,
            severity: if mark(&line.raw).is_some() { None } else { detector.classify(&line.raw, json.as_ref()) },
            text,
            json: fields,
            raw: line.raw.clone(),
            current: i == current,
        });
    }
    logs
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detect::default_rules;

    const ID: &str = "8f5070b0-1111-4222-8333-abcdefabcdef";

    fn logs(raws: &[&str], current: usize) -> RequestLogs {
        let lines: Vec<_> = raws
            .iter()
            .enumerate()
            .map(|(i, raw)| Raw { id: i.to_string(), timestamp_ms: i as i64, raw: raw.to_string() })
            .collect();
        assemble(&lines, current, &Detector::new(&default_rules()).unwrap())
    }

    #[test]
    fn keeps_only_the_lines_of_one_request() {
        let start = format!("START RequestId: {ID} Version: $LATEST");
        let report = format!("REPORT RequestId: {ID}\tDuration: 412.55 ms\tBilled Duration: 413 ms\tMemory Size: 256 MB\tMax Memory Used: 118 MB\tInit Duration: 99.10 ms\tStatus: timeout");
        let end = format!("END RequestId: {ID}");
        let info = format!("[INFO]\t2026-01-01T00:00:00.000Z\t{ID}\tLoading");
        let found = logs(
            &["START RequestId: old", "ERROR earlier", &start, &info, "ERROR now", &end, &report, "late line", "START RequestId: next", "ERROR later"],
            4,
        );
        let texts: Vec<_> = found.lines.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(texts, ["Request started", "Loading", "ERROR now", "Request ended", "late line"]);
        assert_eq!(found.request_id.as_deref(), Some(ID));
        assert_eq!(found.lines.iter().position(|l| l.current), Some(2));
        assert_eq!(found.lines.iter().filter(|l| l.severity.is_some()).count(), 1);
        assert_eq!(
            found.report,
            Some(Report { duration_ms: Some(412.55), memory_used_mb: Some(118.0), memory_size_mb: Some(256.0), status: Some("timeout".into()) })
        );
    }

    #[test]
    fn a_request_without_its_ends_is_still_shown() {
        let found = logs(&["before", "ERROR now", "after"], 1);
        assert_eq!(found.lines.len(), 3);
        assert!(!found.found_start && found.report.is_none());
    }

    #[test]
    fn json_log_format() {
        let start = format!(r#"{{"time":"t","type":"platform.start","record":{{"requestId":"{ID}","version":"1"}}}}"#);
        let report = format!(r#"{{"time":"t","type":"platform.report","record":{{"requestId":"{ID}","metrics":{{"durationMs":5.5,"memorySizeMB":128,"maxMemoryUsedMB":40}},"status":"success"}}}}"#);
        let found = logs(&[&start, r#"{"level":"ERROR","message":"no"}"#, &report], 1);
        assert_eq!(found.request_id.as_deref(), Some(ID));
        assert_eq!(found.report.unwrap().duration_ms, Some(5.5));
        assert_eq!(found.lines[1].text, "no");
        assert!(found.lines[1].json.as_ref().unwrap().contains("\"level\": \"ERROR\""));
        assert!(found.lines[0].json.is_none());
    }
}
