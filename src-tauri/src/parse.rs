//! Turns raw log text into the pieces the interface shows. Log content is only
//! ever treated as data.

use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

static REQUEST_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:request_?id|aws_?request_?id)"?\s*[:=]\s*"?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"#).unwrap()
});
/// Lambda runtimes put a bare request ID between the timestamp and the message.
static HEADER_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\[[A-Z]+\]\s+)?\d{4}-\d\d-\d\dT[\d:.]+Z\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b").unwrap()
});
static HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\[[A-Z]+\]\s+)?\d{4}-\d\d-\d\d[T ][\d:.,]+Z?\s+(?:[0-9a-f]{8}-[0-9a-f-]{27}\s+)?(?:(?:ERROR|FATAL|CRITICAL|WARN|INFO|DEBUG)\s+)?").unwrap()
});
static FRAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?m)^\s+at \S|^\s+File ".+", line \d+|^\s*Caused by: |^goroutine \d+ "#).unwrap());
static ERROR_TYPE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b((?:[A-Za-z_][\w$]*\.)*[A-Z][\w$]*(?:Error|Exception|Timeout|Fault))\b").unwrap()
});

/// The Python runtime separates traceback lines with carriage returns.
pub fn normalize(message: &str) -> String {
    message.replace("\r\n", "\n").replace('\r', "\n").trim_end().to_string()
}

/// Finds a JSON object in a message: the whole message, or one after a text prefix.
pub fn find_json(message: &str) -> Option<Value> {
    let start = message.find('{')?;
    let body = message[start..].trim_end();
    if !body.ends_with('}') {
        return None;
    }
    serde_json::from_str::<Value>(body)
        .ok()
        .filter(|v| v.as_object().is_some_and(|o| !o.is_empty()))
}

/// Looks for the first of `keys` at the top level, then in nested objects. Some
/// loggers write "Message" rather than "message", so capitals don't matter.
fn lookup<'a>(json: &'a Value, keys: &[&str], depth: u8) -> Option<&'a Value> {
    let object = json.as_object()?;
    let present = |v: &&Value| match v {
        Value::Null => false,
        Value::String(s) => !s.trim().is_empty(),
        Value::Array(a) => !a.is_empty(),
        _ => true,
    };
    if let Some(value) = keys.iter().flat_map(|k| object.iter().filter(move |(name, _)| name.eq_ignore_ascii_case(k)).map(|(_, v)| v)).find(present) {
        return Some(value);
    }
    if depth == 0 {
        return None;
    }
    object.values().find_map(|v| lookup(v, keys, depth - 1))
}

fn as_text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(normalize(s)),
        Value::Array(items) => {
            let lines: Vec<_> = items
                .iter()
                .map(|i| i.as_str().map(|s| s.trim_end().to_string()).unwrap_or_else(|| i.to_string()))
                .collect();
            (!lines.is_empty()).then(|| lines.join("\n"))
        }
        _ => None,
    }
}

pub fn stack_trace(message: &str, json: Option<&Value>) -> Option<String> {
    if let Some(json) = json {
        let keys = ["stackTrace", "stack_trace", "stacktrace", "stack", "traceback", "exc_info", "exception"];
        if let Some(trace) = lookup(json, &keys, 3).and_then(as_text) {
            return Some(trace);
        }
        if let Some(text) = lookup(json, &["message", "msg"], 1).and_then(Value::as_str) {
            return text_trace(&normalize(text));
        }
        return None;
    }
    text_trace(message)
}

fn text_trace(message: &str) -> Option<String> {
    if let Some(start) = message.find("Traceback (most recent call last)") {
        return Some(message[start..].to_string());
    }
    if !FRAME.is_match(message) {
        return None;
    }
    let start = HEADER.find(message).map_or(0, |m| m.end());
    Some(message[start..].to_string())
}

pub fn request_id(message: &str) -> Option<String> {
    REQUEST_ID
        .captures(message)
        .or_else(|| HEADER_ID.captures(message))
        .map(|c| c[1].to_ascii_lowercase())
}

pub fn error_type(message: &str, json: Option<&Value>) -> Option<String> {
    if let Some(json) = json {
        let keys = ["errorType", "error_type", "exception_type", "exc_type"];
        if let Some(kind) = lookup(json, &keys, 3).and_then(Value::as_str) {
            return Some(kind.to_string());
        }
    }
    if message.contains("Task timed out after") {
        return Some("Task timed out".into());
    }
    // In a Python traceback the exception is on the last line, not the first.
    if message.contains("Traceback (most recent call last)") {
        let last = message.lines().rev().find(|l| !l.trim().is_empty() && !l.starts_with(' '));
        if let Some(found) = last.and_then(|l| ERROR_TYPE.captures(l)) {
            return Some(found[1].to_string());
        }
    }
    ERROR_TYPE.captures(message).map(|c| c[1].to_string())
}

/// What a JSON log line says, without its other fields.
pub fn json_message(json: &Value) -> Option<String> {
    let text = ["errorMessage", "message", "msg", "error", "err"]
        .iter()
        .find_map(|k| lookup(json, &[k], 2).and_then(Value::as_str))?;
    let kind = lookup(json, &["errorType"], 1).and_then(Value::as_str);
    Some(match kind {
        Some(kind) if !text.contains(kind) => format!("{kind}: {text}"),
        _ => text.to_string(),
    })
}

/// What a message with JSON in it says, keeping any text in front of the JSON.
pub fn message_text(message: &str, json: &Value) -> Option<String> {
    Some(with_prefix(message, " ", &json_message(json)?))
}

/// Every field of the JSON in a message, one to a line.
pub fn json_fields(message: &str, json: &Value) -> Option<String> {
    Some(with_prefix(message, "\n", &serde_json::to_string_pretty(json).ok()?))
}

fn with_prefix(message: &str, gap: &str, text: &str) -> String {
    let before = message.find('{').map_or("", |start| &message[..start]);
    match HEADER.replace(before, "").trim() {
        // The Node.js runtime's own labels add nothing to the error after them.
        "" | "Invoke Error" | "Uncaught Exception" | "Unhandled Promise Rejection" => text.to_string(),
        prefix => format!("{prefix}{gap}{text}"),
    }
}

/// One line for the results table, without the timestamp and request ID header.
pub fn summary(message: &str, json: Option<&Value>) -> String {
    let text = json.and_then(|j| message_text(message, j)).unwrap_or_else(|| {
        let mut lines = message.lines().filter(|l| !l.trim().is_empty());
        let first = lines.next().unwrap_or("");
        // "Traceback (most recent call last):" says nothing; the last line does.
        if first.contains("Traceback (most recent call last)") {
            return lines.next_back().unwrap_or(first).to_string();
        }
        let stripped = HEADER.replace(first, "");
        if stripped.trim().is_empty() { first.to_string() } else { stripped.into_owned() }
    });
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim().replace('\t', "  ");
    if line.chars().count() > 400 {
        line.chars().take(400).chain(['…']).collect()
    } else {
        line
    }
}

/// The whole message without the timestamp, request ID and level in front of it.
pub fn body(message: &str) -> String {
    let body = &message[HEADER.find(message).map_or(0, |m| m.end())..];
    if body.trim().is_empty() { message.to_string() } else { body.to_string() }
}

pub fn lambda_function(log_group: &str) -> Option<String> {
    log_group.strip_prefix("/aws/lambda/").map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "8f5070b0-1111-4222-8333-abcdefabcdef";

    #[test]
    fn python_lambda_error() {
        let raw = "[ERROR] KeyError: 'id'\rTraceback (most recent call last):\r  File \"/var/task/app.py\", line 4, in handler\r    event['id']";
        let message = normalize(raw);
        assert_eq!(summary(&message, None), "[ERROR] KeyError: 'id'");
        assert_eq!(error_type(&message, None).as_deref(), Some("KeyError"));
        assert!(stack_trace(&message, None).unwrap().lines().count() == 3);
    }

    #[test]
    fn bare_traceback_uses_its_last_line() {
        let message = "Traceback (most recent call last):\n  File \"a.py\", line 1, in <module>\n    raise app.DataError('x')\napp.DataError: x";
        assert_eq!(summary(message, None), "app.DataError: x");
        assert_eq!(error_type(message, None).as_deref(), Some("app.DataError"));
    }

    #[test]
    fn node_lambda_error_with_json_after_a_header() {
        let message = format!(
            "2026-01-01T00:00:00.000Z\t{ID}\tERROR\tInvoke Error \t{{\"errorType\":\"TypeError\",\"errorMessage\":\"x is undefined\",\"stack\":[\"TypeError: x is undefined\",\"    at handler (/var/task/i.js:1:1)\"]}}"
        );
        let json = find_json(&message);
        assert_eq!(summary(&message, json.as_ref()), "TypeError: x is undefined");
        assert_eq!(request_id(&message).as_deref(), Some(ID));
        assert!(stack_trace(&message, json.as_ref()).unwrap().contains("\n    at handler"));
    }

    #[test]
    fn java_stack_drops_the_header() {
        let message = format!("2026-01-01T00:00:00.000Z {ID} ERROR java.io.IOException: gone\n\tat com.App.run(App.java:1)");
        assert!(stack_trace(&message, None).unwrap().starts_with("java.io.IOException: gone\n"));
        assert_eq!(error_type(&message, None).as_deref(), Some("java.io.IOException"));
    }

    #[test]
    fn nested_json_fields() {
        let message = r#"{"level":"error","msg":"failed","err":{"stack":"Error: no\n    at x"}}"#;
        let json = find_json(message);
        assert_eq!(summary(message, json.as_ref()), "failed");
        assert_eq!(stack_trace(message, json.as_ref()).as_deref(), Some("Error: no\n    at x"));
    }

    #[test]
    fn text_before_json_is_kept() {
        let message = r#"[ERROR]	2026-01-01T10:00:00.000Z	3f2b8c1e-0000-4000-8000-000000000000	Could not save order: {"message":"denied"}"#;
        assert_eq!(summary(message, find_json(message).as_ref()), "Could not save order: denied");
    }

    #[test]
    fn capitalized_json_fields() {
        let message = r#"{"Message":"starting token creation","Service":"App","Level":"INFO","Line":142}"#;
        let json = find_json(message);
        assert_eq!(json_message(json.as_ref().unwrap()).as_deref(), Some("starting token creation"));
        assert_eq!(summary(message, json.as_ref()), "starting token creation");
    }

    #[test]
    fn plain_text_is_left_alone() {
        assert!(find_json("ERROR set {a, b}").is_none());
        assert!(stack_trace("ERROR nothing more", None).is_none());
        assert!(request_id("ERROR nothing more").is_none());
        assert_eq!(request_id(&format!("START RequestId: {ID} Version: 1")).as_deref(), Some(ID));
    }
}
