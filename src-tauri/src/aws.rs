//! The only module that talks to AWS. Every client carries `ReadOnlyGuard`, which
//! stops any operation outside the allowlist before a request is built.

use crate::{
    detect::{Detector, Severity},
    parse,
};
use aws_config::{profile::ProfileFileCredentialsProvider, provider_config::ProviderConfig, Region};
use aws_sdk_cloudwatchlogs::{
    config::{retry::RetryConfig, Intercept},
    error::DisplayErrorContext,
    types::FilteredLogEvent,
    Client,
};
use aws_smithy_runtime_api::{
    box_error::BoxError,
    client::{
        interceptors::context::BeforeSerializationInterceptorContextRef, orchestrator::Metadata,
        runtime_components::RuntimeComponents,
    },
};
use aws_smithy_types::config_bag::ConfigBag;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

/// Both calls are read-only and have no per-GB scan charge. Logs Insights
/// (StartQuery) does, so it is deliberately left out.
const ALLOWED: [&str; 2] = ["DescribeLogGroups", "FilterLogEvents"];
const MAX_LISTED_GROUPS: usize = 1000;
/// Each search call returns after about this long, so results appear as they are
/// found and the search can be stopped between calls.
const STEP: Duration = Duration::from_millis(1200);
const STEP_EVENTS: usize = 1000;
/// AWS can only return newest events first for ranges starting in 2024 or later.
const NEWEST_FIRST_SINCE_MS: i64 = 1_704_067_200_000;

#[derive(Debug)]
struct ReadOnlyGuard;

impl Intercept for ReadOnlyGuard {
    fn name(&self) -> &'static str {
        "ReadOnlyGuard"
    }

    // The operation name is not known yet in `read_before_execution`.
    fn read_before_serialization(
        &self,
        _: &BeforeSerializationInterceptorContextRef<'_>,
        _: &RuntimeComponents,
        cfg: &mut ConfigBag,
    ) -> Result<(), BoxError> {
        let operation = cfg.load::<Metadata>().map(|m| m.name()).unwrap_or("unknown");
        if ALLOWED.contains(&operation) {
            Ok(())
        } else {
            Err(format!("OnlyErrors is read-only and blocked {operation}").into())
        }
    }
}

async fn client(profile: &str, region: &str) -> Client {
    let region = Region::new(region.to_string());
    // Named explicitly because the default chain prefers AWS_* environment
    // variables, which could silently query a different account.
    let credentials = ProfileFileCredentialsProvider::builder()
        .configure(&ProviderConfig::default().with_region(Some(region.clone())))
        .profile_name(profile)
        .build();
    let shared = aws_config::from_env()
        .profile_name(profile)
        .region(region)
        .credentials_provider(credentials)
        .load()
        .await;
    Client::from_conf(
        aws_sdk_cloudwatchlogs::config::Builder::from(&shared)
            .interceptor(ReadOnlyGuard)
            // Some regions allow only 5 FilterLogEvents calls a second.
            .retry_config(RetryConfig::standard().with_max_attempts(8))
            .build(),
    )
}

fn explain<E: std::error::Error>(error: E, profile: &str) -> String {
    let detail = DisplayErrorContext(&error).to_string();
    let has = |words: &[&str]| words.iter().any(|w| detail.contains(w));
    if has(&["ExpiredToken", "UnauthorizedException", "token has expired", "token is expired", "InvalidGrant", "SourceExpired", "SSO token", "sso login"]) {
        return format!("The sign-in for \"{profile}\" has expired. If it uses SSO, run: aws sso login --profile {profile}");
    }
    if has(&["AccessDenied", "not authorized"]) {
        return format!(
            "\"{profile}\" isn't allowed to do this. It needs logs:DescribeLogGroups and logs:FilterLogEvents."
        );
    }
    if has(&["UnrecognizedClient", "InvalidClientTokenId", "InvalidSignature"]) {
        return format!("AWS rejected the credentials for \"{profile}\". Check the profile, or that this region is enabled.");
    }
    if has(&["CredentialsNotLoaded", "ProviderError", "InvalidConfiguration", "no credentials"]) {
        return format!("No usable credentials were found for \"{profile}\". Check ~/.aws/config and ~/.aws/credentials.");
    }
    if has(&["LimitExceeded", "Throttling"]) {
        return "CloudWatch is limiting requests for this account. Wait a moment and try again.".into();
    }
    if has(&["dispatch failure", "DispatchFailure", "timed out", "TimeoutError"]) {
        return "Couldn't reach AWS. Check your connection and the selected region.".into();
    }
    detail
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogGroups {
    names: Vec<String>,
    account_id: Option<String>,
    truncated: bool,
}

pub async fn list_log_groups(profile: &str, region: &str, pattern: Option<String>) -> Result<LogGroups, String> {
    let client = client(profile, region).await;
    let mut pages = client
        .describe_log_groups()
        .set_log_group_name_pattern(pattern.filter(|p| !p.trim().is_empty()))
        .into_paginator()
        .send();
    let mut names = Vec::new();
    let mut truncated = false;
    let mut account_id = None;
    while let Some(page) = pages.next().await {
        let page = page.map_err(|e| explain(e, profile))?;
        if account_id.is_none() {
            // arn:aws:logs:region:account-id:log-group:name
            account_id = page.log_groups().iter().find_map(|g| g.arn()?.split(':').nth(4).map(str::to_string));
        }
        names.extend(page.log_groups().iter().filter_map(|g| g.log_group_name().map(str::to_string)));
        if names.len() >= MAX_LISTED_GROUPS {
            truncated = page.next_token().is_some();
            break;
        }
    }
    Ok(LogGroups { names, account_id, truncated })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    profile: String,
    region: String,
    log_group: String,
    start_ms: i64,
    end_ms: i64,
    #[serde(default)]
    search: String,
    rules: Vec<crate::detect::Rule>,
    /// Where the previous step stopped. Absent on the first step.
    token: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorEvent {
    id: String,
    timestamp_ms: i64,
    severity: Severity,
    error_type: Option<String>,
    summary: String,
    region: String,
    log_group: String,
    log_stream: String,
    raw: String,
    stack_trace: Option<String>,
    json: Option<String>,
    request_id: Option<String>,
    lambda_function: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchStep {
    events: Vec<ErrorEvent>,
    /// Set while there is more of the time range to search.
    token: Option<String>,
}

/// Searches one log group for a short while, newest events first.
pub async fn search(request: SearchRequest) -> Result<SearchStep, String> {
    if request.start_ms >= request.end_ms {
        return Err("The start time must be before the end time.".into());
    }
    let client = client(&request.profile, &request.region).await;
    search_with(&client, request).await
}

async fn search_with(client: &Client, request: SearchRequest) -> Result<SearchStep, String> {
    let detector = Detector::new(&request.rules)?;
    let needle = request.search.trim().to_lowercase();
    let began = Instant::now();
    let mut token = request.token.clone();
    let mut events = Vec::new();
    loop {
        let page = client
            .filter_log_events()
            .log_group_name(&request.log_group)
            .start_time(request.start_ms)
            .end_time(request.end_ms)
            .set_filter_pattern(detector.aws_filter.clone())
            .set_start_from_head((request.start_ms >= NEWEST_FIRST_SINCE_MS).then_some(false))
            .set_next_token(token.clone())
            .send()
            .await
            .map_err(|e| explain(e, &request.profile))?;
        events.extend(page.events().iter().filter_map(|e| read_event(e, &request, &needle, &detector)));
        // A repeated token would loop forever.
        let next = page.next_token.filter(|t| token.as_ref() != Some(t));
        token = next;
        if token.is_none() || began.elapsed() >= STEP || events.len() >= STEP_EVENTS {
            return Ok(SearchStep { events, token });
        }
    }
}

fn read_event(event: &FilteredLogEvent, request: &SearchRequest, needle: &str, detector: &Detector) -> Option<ErrorEvent> {
    let timestamp_ms = event.timestamp()?;
    let raw = parse::normalize(event.message()?);
    if !needle.is_empty() && !raw.to_lowercase().contains(needle) {
        return None;
    }
    let json = parse::find_json(&raw);
    let severity = detector.classify(&raw, json.as_ref())?;
    Some(ErrorEvent {
        id: format!("{} {}", request.log_group, event.event_id()?),
        timestamp_ms,
        severity,
        error_type: parse::error_type(&raw, json.as_ref()),
        summary: parse::summary(&raw, json.as_ref()),
        region: request.region.clone(),
        log_group: request.log_group.clone(),
        log_stream: event.log_stream_name().unwrap_or("").to_string(),
        stack_trace: parse::stack_trace(&raw, json.as_ref()),
        json: json.as_ref().and_then(|j| serde_json::to_string_pretty(j).ok()),
        request_id: parse::request_id(&raw),
        lambda_function: parse::lambda_function(&request.log_group),
        raw,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detect::default_rules;
    use aws_sdk_cloudwatchlogs::config::{BehaviorVersion, Credentials};

    /// Points at a closed local port, so nothing here can reach AWS.
    fn offline() -> Client {
        Client::from_conf(
            aws_sdk_cloudwatchlogs::Config::builder()
                .behavior_version(BehaviorVersion::latest())
                .region(aws_sdk_cloudwatchlogs::config::Region::new("us-east-1"))
                .credentials_provider(Credentials::new("test", "test", None, None, "test"))
                .retry_config(aws_sdk_cloudwatchlogs::config::retry::RetryConfig::disabled())
                .endpoint_url("http://127.0.0.1:1")
                .interceptor(ReadOnlyGuard)
                .build(),
        )
    }

    #[tokio::test]
    async fn guard_blocks_writes_and_paid_queries() {
        let blocked = |e: &dyn std::error::Error| DisplayErrorContext(e).to_string().contains("read-only and blocked");
        let client = offline();
        let error = client.delete_log_group().log_group_name("x").send().await.unwrap_err();
        assert!(blocked(&error));
        let error = client.put_retention_policy().log_group_name("x").retention_in_days(1).send().await.unwrap_err();
        assert!(blocked(&error));
        let error = client.start_query().start_time(0).end_time(1).query_string("x").send().await.unwrap_err();
        assert!(blocked(&error), "Insights costs money, so it must stay blocked");
        let error = client.describe_log_groups().send().await.unwrap_err();
        assert!(!blocked(&error), "a permitted read must reach the network: {}", DisplayErrorContext(&error));
    }

    /// Serves the given responses in order on a local port and returns the requests.
    fn stub(responses: Vec<&'static str>) -> (String, std::thread::JoinHandle<Vec<serde_json::Value>>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            responses
                .into_iter()
                .map(|response| {
                    let (stream, _) = listener.accept().unwrap();
                    let mut reader = BufReader::new(stream);
                    let mut length = 0;
                    loop {
                        let mut line = String::new();
                        reader.read_line(&mut line).unwrap();
                        if line.trim().is_empty() {
                            break;
                        }
                        if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                            length = value.trim().parse().unwrap();
                        }
                    }
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    write!(
                        reader.get_mut(),
                        "HTTP/1.1 200 OK\r\nContent-Type: application/x-amz-json-1.1\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{response}",
                        response.len()
                    )
                    .unwrap();
                    serde_json::from_slice(&body).unwrap()
                })
                .collect()
        });
        (url, server)
    }

    #[tokio::test]
    async fn searches_every_page_and_keeps_only_matching_errors() {
        let (url, server) = stub(vec![
            r#"{"events":[{"eventId":"1","timestamp":1767225601250,"message":"ERROR Boom","logStreamName":"s"},{"eventId":"2","timestamp":1767225601000,"message":"INFO error handler for boom ready","logStreamName":"s"}],"nextToken":"t1"}"#,
            r#"{"events":[],"nextToken":"t2"}"#,
            r#"{"events":[{"eventId":"3","timestamp":1767225600000,"message":"FATAL boom","logStreamName":"s"},{"eventId":"4","timestamp":1767225600000,"message":"ERROR other","logStreamName":"s"}]}"#,
        ]);
        let client = Client::from_conf(offline().config().to_builder().endpoint_url(url).build());
        let request = SearchRequest {
            profile: "test".into(),
            region: "us-east-1".into(),
            log_group: "/aws/lambda/pay".into(),
            start_ms: 1_767_225_000_000,
            end_ms: 1_767_226_000_000,
            search: " boom ".into(),
            rules: default_rules(),
            token: None,
        };
        let step = search_with(&client, request).await.unwrap();
        let found: Vec<_> = step.events.iter().map(|e| e.raw.as_str()).collect();
        assert_eq!(found, ["ERROR Boom", "FATAL boom"]);
        assert_eq!(step.events[0].lambda_function.as_deref(), Some("pay"));
        assert!(step.token.is_none());

        let requests = server.join().unwrap();
        assert_eq!(requests[0]["startFromHead"], false);
        assert!(requests[0]["filterPattern"].as_str().unwrap().contains("[Ee][Rr][Rr][Oo][Rr]"));
        assert_eq!(requests[2]["nextToken"], "t2");
    }
}
