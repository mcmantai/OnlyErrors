//! Finds which steps of a Step Functions state machine run a Lambda function, from
//! the machine's definition. Only names leave this module.

use serde::Serialize;
use serde_json::{Map, Value};

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub name: String,
    pub function: String,
    /// The Map or Parallel step this one is inside.
    pub parent: Option<String>,
    /// Steps that lead here. Empty when the machine, or the branch, starts here.
    pub before: Vec<String>,
    /// Steps that can follow. Empty when it ends here.
    pub after: Vec<String>,
    /// Where the machine goes if this step fails.
    pub on_failure: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub name: String,
    pub arn: String,
    pub steps: Vec<Step>,
}

/// Steps found, and whether any step picks its function only while running.
#[derive(Debug, Default)]
pub struct Found {
    pub steps: Vec<Step>,
    pub dynamic: bool,
}

pub fn lambda_steps(definition: &str) -> Option<Found> {
    let definition: Value = serde_json::from_str(definition).ok()?;
    let mut found = Found::default();
    walk(&definition, None, &mut found);
    Some(found)
}

/// A function's name from a name, a partial ARN or a full ARN, without its version.
fn function_name(reference: &str) -> Option<String> {
    let name = reference.split_once("function:").map_or(reference, |(_, rest)| rest);
    let name = name.split(':').next()?;
    (!name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then(|| name.to_string())
}

fn target(step: &Value) -> Option<Result<String, ()>> {
    let resource = step["Resource"].as_str()?;
    if resource.contains(":lambda:") && resource.contains(":function:") {
        return Some(function_name(resource).ok_or(()));
    }
    if !resource.to_lowercase().contains(":lambda:invoke") {
        return None;
    }
    let named = ["Parameters", "Arguments"].iter().find_map(|k| step[*k]["FunctionName"].as_str());
    Some(named.and_then(function_name).ok_or(()))
}

/// The steps that can come next, not counting failures.
fn next(step: &Value) -> Vec<String> {
    let mut names = Vec::new();
    let choices = step["Choices"].as_array().into_iter().flatten().map(|c| &c["Next"]);
    for name in [&step["Next"]].into_iter().chain(choices).chain([&step["Default"]]).filter_map(Value::as_str) {
        if !names.iter().any(|n| n == name) {
            names.push(name.to_string());
        }
    }
    names
}

/// The steps that run if this one fails.
fn on_failure(step: &Value) -> Vec<String> {
    let mut names = Vec::new();
    for name in step["Catch"].as_array().into_iter().flatten().filter_map(|c| c["Next"].as_str()) {
        if !names.iter().any(|n| n == name) {
            names.push(name.to_string());
        }
    }
    names
}

fn walk(scope: &Value, parent: Option<&str>, found: &mut Found) {
    let empty = Map::new();
    let states = scope["States"].as_object().unwrap_or(&empty);
    for (name, step) in states {
        match target(step) {
            Some(Ok(function)) => found.steps.push(Step {
                name: name.clone(),
                function,
                parent: parent.map(str::to_string),
                before: states.iter().filter(|(_, s)| next(s).contains(name) || on_failure(s).contains(name)).map(|(n, _)| n.clone()).collect(),
                after: next(step),
                on_failure: on_failure(step),
            }),
            Some(Err(())) => found.dynamic = true,
            None => {}
        }
        for branch in step["Branches"].as_array().into_iter().flatten().chain([&step["Iterator"], &step["ItemProcessor"]]) {
            walk(branch, Some(name), found);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_way_to_name_a_function() {
        for reference in ["pay", "pay:PROD", "123456789012:function:pay", "arn:aws:lambda:us-east-1:123456789012:function:pay:$LATEST"] {
            assert_eq!(function_name(reference).as_deref(), Some("pay"), "{reference}");
        }
        assert!(function_name("{% $states.input.fn %}").is_none());
    }

    #[test]
    fn finds_steps_and_their_neighbours() {
        let found = lambda_steps(
            r#"{"StartAt":"Load","States":{
              "Load":{"Type":"Task","Resource":"arn:aws:lambda:us-east-1:123456789012:function:load","Next":"Any?"},
              "Any?":{"Type":"Choice","Choices":[{"Variable":"$.n","NumericGreaterThan":0,"Next":"Update"}],"Default":"Done"},
              "Update":{"Type":"Task","Resource":"arn:aws:states:::lambda:invoke","Parameters":{"FunctionName":"pay:PROD"},
                "Catch":[{"ErrorEquals":["States.ALL"],"Next":"Alert"},{"ErrorEquals":["X"],"Next":"Alert"}],"Next":"Each"},
              "Each":{"Type":"Map","ItemProcessor":{"StartAt":"One","States":{"One":{"Type":"Task","Resource":"arn:aws:states:::lambda:invoke","Arguments":{"FunctionName":"pay"},"End":true}}},"Next":"Done"},
              "Alert":{"Type":"Task","Resource":"arn:aws:states:::sns:publish","Next":"Done"},
              "Pick":{"Type":"Task","Resource":"arn:aws:states:::lambda:invoke","Parameters":{"FunctionName.$":"$.fn"},"End":true},
              "Done":{"Type":"Succeed"}}}"#,
        )
        .unwrap();
        let strings = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        let pay: Vec<_> = found.steps.iter().filter(|s| s.function == "pay").collect();
        assert_eq!(pay.len(), 2);
        assert_eq!((pay[0].name.as_str(), &pay[0].before, &pay[0].after), ("Update", &strings(&["Any?"]), &strings(&["Each"])));
        assert_eq!(pay[0].on_failure, strings(&["Alert"]));
        assert_eq!((pay[1].name.as_str(), pay[1].parent.as_deref()), ("One", Some("Each")));
        assert!(pay[1].before.is_empty() && pay[1].after.is_empty());
        assert_eq!(found.steps.iter().find(|s| s.function == "load").unwrap().after, strings(&["Any?"]));
        assert!(found.dynamic);
        assert!(lambda_steps("not json").is_none());
    }

    #[test]
    fn a_failure_handler_comes_after_the_step_that_failed() {
        let definition = r#"{"StartAt":"Load","States":{
            "Load":{"Type":"Task","Resource":"arn:aws:lambda:us-east-1:123456789012:function:load","Catch":[{"ErrorEquals":["States.ALL"],"Next":"Alert"}],"End":true},
            "Alert":{"Type":"Task","Resource":"arn:aws:lambda:us-east-1:123456789012:function:alert","End":true}}}"#;
        let found = lambda_steps(definition).unwrap();
        let alert = found.steps.iter().find(|s| s.name == "Alert").unwrap();
        assert_eq!(alert.before, ["Load"]);
    }
}
