//! The only module that talks to AWS. Every client carries `ReadOnlyGuard`, which
//! stops any operation outside the allowlist before a request is built.

use crate::{
    detect::{Detector, Severity},
    machines::{self, Machine},
    parse, profiles,
    request::{self, Raw, RequestLogs},
};
use aws_config::{SdkConfig, profile::ProfileFileCredentialsProvider, provider_config::ProviderConfig, Region};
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
use futures_util::{lock::Mutex, stream, StreamExt};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    future::Future,
    sync::LazyLock,
    time::{Duration, Instant, SystemTime},
};

/// These calls are read-only and have no per-GB scan charge. Logs Insights
/// (StartQuery) does, so it is deliberately left out.
const ALLOWED: [&str; 4] = ["DescribeLogGroups", "FilterLogEvents", "ListStateMachines", "DescribeStateMachine"];
const LOGS_ACCESS: &str = "logs:DescribeLogGroups and logs:FilterLogEvents";
const STATES_ACCESS: &str = "states:ListStateMachines and states:DescribeStateMachine";
const MAX_LISTED_GROUPS: usize = 1000;
/// Each search call returns after about this long, so results appear as they are
/// found and the search can be stopped between calls.
const STEP: Duration = Duration::from_millis(1200);
const STEP_EVENTS: usize = 1000;
/// The longest a Lambda request can run.
const MAX_REQUEST_MS: i64 = 15 * 60 * 1000;
/// Limits for finding one end of a request in a busy stream.
const REQUEST_LINES: usize = 2000;
const REQUEST_WAIT: Duration = Duration::from_secs(8);
const MAX_MACHINES: usize = 500;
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

async fn config(profile: &str, region: &str) -> SdkConfig {
    let region = Region::new(region.to_string());
    // Named explicitly because the default chain prefers AWS_* environment
    // variables, which could silently query a different account.
    let credentials = ProfileFileCredentialsProvider::builder()
        .configure(&ProviderConfig::default().with_region(Some(region.clone())))
        .profile_name(profile)
        .build();
    aws_config::from_env()
        .profile_name(profile)
        .region(region)
        .credentials_provider(credentials)
        .load()
        .await
}

/// How long an unused connection is kept. A short time, as one left open while the
/// computer slept looks fine but never answers.
const KEEP_OPEN: Duration = Duration::from_secs(60);

type AwsFiles = [Option<SystemTime>; 2];

/// A client holds its connections and credentials, so reusing it saves setting up
/// both again for every step of a search.
struct Open {
    client: Client,
    files: AwsFiles,
    used: SystemTime,
}

impl Open {
    /// An edited profile may point to another account, so its client isn't reused.
    fn usable(&self, files: &AwsFiles, now: SystemTime) -> bool {
        self.files == *files && now.duration_since(self.used).is_ok_and(|idle| idle < KEEP_OPEN)
    }
}

static OPEN: LazyLock<Mutex<HashMap<(String, String), Open>>> = LazyLock::new(Mutex::default);

/// Runs a read with the open client for this profile and region. If that client's
/// sign-in has stopped working, it tries once more with a new one, as the user may
/// have signed in again since.
async fn with_client<T, F: Future<Output = Result<T, String>>>(profile: &str, region: &str, read: impl Fn(Client) -> F) -> Result<T, String> {
    let key = (profile.to_string(), region.to_string());
    loop {
        let (client, reused) = {
            let mut open = OPEN.lock().await;
            let (files, now) = (profiles::changed(), SystemTime::now());
            open.retain(|_, o| o.usable(&files, now));
            let reused = open.contains_key(&key);
            if !reused {
                open.insert(key.clone(), Open { client: client(profile, region).await, files, used: now });
            }
            let entry = open.get_mut(&key).expect("just added");
            entry.used = now;
            (entry.client.clone(), reused)
        };
        let result = read(client).await;
        if result.is_err() {
            OPEN.lock().await.remove(&key);
        }
        match result {
            Err(error) if reused && is_sign_in_error(&error) => {}
            result => return result,
        }
    }
}

/// FilterLogEvents calls to start each second, a little under what AWS allows. The
/// limits are 25 in us-east-1, 5 in a few other regions and 10 in the rest.
fn calls_per_second(region: &str) -> u32 {
    match region {
        "us-east-1" => 20,
        "ap-northeast-3" | "ap-southeast-3" | "ca-west-1" | "eu-central-1" | "il-central-1" => 4,
        _ => 8,
    }
}

/// When the next call to each account and region may start.
static NEXT_CALL: LazyLock<Mutex<HashMap<(String, String), Instant>>> = LazyLock::new(Mutex::default);

/// Waits until another search call is allowed. After a quiet moment, half a second's
/// worth may start together.
async fn wait_for_turn(profile: &str, region: &str) {
    let gap = Duration::from_secs(1) / calls_per_second(region);
    let at = {
        let mut next = NEXT_CALL.lock().await;
        let now = Instant::now();
        let earliest = now.checked_sub(Duration::from_millis(500)).unwrap_or(now);
        let at = next.entry((profile.to_string(), region.to_string())).or_insert(earliest);
        *at = (*at).max(earliest) + gap;
        *at
    };
    tokio::time::sleep(at.saturating_duration_since(Instant::now())).await;
}

async fn client(profile: &str, region: &str) -> Client {
    let shared = config(profile, region).await;
    Client::from_conf(
        aws_sdk_cloudwatchlogs::config::Builder::from(&shared)
            .interceptor(ReadOnlyGuard)
            // Others using the account share its limit, so a call can still be refused.
            .retry_config(RetryConfig::standard().with_max_attempts(8))
            .build(),
    )
}

/// Matches the messages `explain` gives when the credentials are the problem.
fn is_sign_in_error(message: &str) -> bool {
    ["The sign-in for", "isn't allowed to do this", "AWS rejected the credentials", "No usable credentials"].iter().any(|m| message.contains(m))
}

fn explain<E: std::error::Error>(error: E, profile: &str, needs: &str) -> String {
    let detail = DisplayErrorContext(&error).to_string();
    let has = |words: &[&str]| words.iter().any(|w| detail.contains(w));
    if has(&["ExpiredToken", "UnauthorizedException", "token has expired", "token is expired", "InvalidGrant", "SourceExpired", "SSO token", "sso login"]) {
        return format!("The sign-in for \"{profile}\" has expired. If it uses SSO, run: aws sso login --profile {profile}");
    }
    if has(&["AccessDenied", "not authorized"]) {
        return format!(
            "\"{profile}\" isn't allowed to do this. It needs {needs}."
        );
    }
    if has(&["UnrecognizedClient", "InvalidClientTokenId", "InvalidSignature"]) {
        return format!("AWS rejected the credentials for \"{profile}\". Check the profile, or that this region is enabled.");
    }
    if has(&["CredentialsNotLoaded", "ProviderError", "InvalidConfiguration", "no credentials"]) {
        return format!("No usable credentials were found for \"{profile}\". Check ~/.aws/config and ~/.aws/credentials.");
    }
    if has(&["ResourceNotFoundException"]) {
        return "This log group or stream no longer exists in this region.".into();
    }
    if has(&["LimitExceeded", "Throttling"]) {
        return "AWS is limiting requests for this account. Wait a moment and try again.".into();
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
    with_client(profile, region, |client| list_log_groups_with(client, profile, pattern.clone())).await
}

async fn list_log_groups_with(client: Client, profile: &str, pattern: Option<String>) -> Result<LogGroups, String> {
    let mut pages = client
        .describe_log_groups()
        .set_log_group_name_pattern(pattern.filter(|p| !p.trim().is_empty()))
        .into_paginator()
        .send();
    let mut names = Vec::new();
    let mut truncated = false;
    let mut account_id = None;
    while let Some(page) = pages.next().await {
        let page = page.map_err(|e| explain(e, profile, LOGS_ACCESS))?;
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

#[derive(Clone, Deserialize)]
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
    #[serde(default)]
    keep: crate::detect::Keep,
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
    /// The log group no longer exists.
    missing: bool,
    /// How long AWS took to answer, without the wait for our turn.
    took_ms: u64,
}

/// Searches one log group for a short while, newest events first.
pub async fn search(request: SearchRequest) -> Result<SearchStep, String> {
    if request.start_ms >= request.end_ms {
        return Err("The start time must be before the end time.".into());
    }
    with_client(&request.profile, &request.region, |client| {
        let request = request.clone();
        async move { search_with(&client, request).await }
    })
    .await
}

async fn search_with(client: &Client, request: SearchRequest) -> Result<SearchStep, String> {
    let detector = Detector::new(&request.rules)?.keep(request.keep);
    let needle = request.search.trim().to_lowercase();
    let began = Instant::now();
    let mut token = request.token.clone();
    let mut events = Vec::new();
    let mut took = Duration::ZERO;
    loop {
        wait_for_turn(&request.profile, &request.region).await;
        let sent = Instant::now();
        let page = client
            .filter_log_events()
            .log_group_name(&request.log_group)
            .start_time(request.start_ms)
            .end_time(request.end_ms)
            .set_filter_pattern(detector.aws_filter.clone())
            .set_start_from_head((request.start_ms >= NEWEST_FIRST_SINCE_MS).then_some(false))
            .set_next_token(token.clone())
            .send()
            .await;
        took += sent.elapsed();
        let took_ms = took.as_millis() as u64;
        let page = match page {
            Ok(page) => page,
            // One deleted log group shouldn't stop the search of the others.
            Err(e) if e.as_service_error().is_some_and(|e| e.is_resource_not_found_exception()) => {
                return Ok(SearchStep { events, token: None, missing: true, took_ms });
            }
            Err(e) => return Err(explain(e, &request.profile, LOGS_ACCESS)),
        };
        events.extend(page.events().iter().filter_map(|e| read_event(e, &request, &needle, &detector)));
        // A repeated token would loop forever.
        let next = page.next_token.filter(|t| token.as_ref() != Some(t));
        token = next;
        if token.is_none() || began.elapsed() >= STEP || events.len() >= STEP_EVENTS {
            return Ok(SearchStep { events, token, missing: false, took_ms });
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

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinesRequest {
    profile: String,
    region: String,
    log_group: String,
    log_stream: String,
    /// The error's ID and time.
    id: String,
    timestamp_ms: i64,
    rules: Vec<crate::detect::Rule>,
    #[serde(default)]
    keep: crate::detect::Keep,
}

/// Every log line of the Lambda request that logged this error.
pub async fn request_logs(request: LinesRequest) -> Result<RequestLogs, String> {
    with_client(&request.profile, &request.region, |client| {
        let request = request.clone();
        async move { request_logs_with(&client, request).await }
    })
    .await
}

async fn request_logs_with(client: &Client, request: LinesRequest) -> Result<RequestLogs, String> {
    let detector = Detector::new(&request.rules)?.keep(request.keep);
    let event_id = request.id.rsplit(' ').next().unwrap_or("");
    let at = request.timestamp_ms;

    // Oldest first from the error's own millisecond, so lines that share it stay in order.
    let mut lines = read_lines(client, &request, at, at + MAX_REQUEST_MS, true, |found| {
        found.iter().position(|l| l.id == event_id).is_some_and(|i| found[i + 1..].iter().any(|l| request::is_end(&l.raw)))
    })
    .await?;
    let mut current = lines.iter().position(|l| l.id == event_id).ok_or("This error is no longer in CloudWatch.")?;

    if !lines[..=current].iter().any(|l| request::is_start(&l.raw)) {
        let mut before = read_lines(client, &request, at - MAX_REQUEST_MS, at - 1, false, |found| {
            found.iter().any(|l| request::is_start(&l.raw))
        })
        .await?;
        if newest_first(at - MAX_REQUEST_MS) {
            before.reverse();
        }
        current += before.len();
        before.append(&mut lines);
        lines = before;
    }
    Ok(request::assemble(&lines, current, &detector))
}

fn newest_first(start_ms: i64) -> bool {
    start_ms >= NEWEST_FIRST_SINCE_MS
}

/// Reads one log stream until `done`, the end of the range or a limit.
async fn read_lines(
    client: &Client,
    request: &LinesRequest,
    start_ms: i64,
    end_ms: i64,
    from_head: bool,
    done: impl Fn(&[Raw]) -> bool,
) -> Result<Vec<Raw>, String> {
    let began = Instant::now();
    let mut lines = Vec::new();
    let mut token: Option<String> = None;
    loop {
        let page = client
            .filter_log_events()
            .log_group_name(&request.log_group)
            .log_stream_names(&request.log_stream)
            .start_time(start_ms)
            .end_time(end_ms)
            .set_start_from_head((!from_head && newest_first(start_ms)).then_some(false))
            .set_next_token(token.clone())
            .send()
            .await
            .map_err(|e| explain(e, &request.profile, LOGS_ACCESS))?;
        lines.extend(page.events().iter().filter_map(|e| {
            Some(Raw { id: e.event_id()?.to_string(), timestamp_ms: e.timestamp()?, raw: parse::normalize(e.message()?) })
        }));
        let next = page.next_token.filter(|t| token.as_ref() != Some(t));
        token = next;
        if token.is_none() || done(&lines) || lines.len() >= REQUEST_LINES || began.elapsed() >= REQUEST_WAIT {
            return Ok(lines);
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Machines {
    /// Those with a step that runs a Lambda function.
    machines: Vec<Machine>,
    /// Machines that may run a function this couldn't see.
    unchecked: usize,
}

/// Reads the definition of every state machine in the region.
pub async fn state_machines(profile: &str, region: &str) -> Result<Machines, String> {
    let shared = config(profile, region).await;
    let client = aws_sdk_sfn::Client::from_conf(
        aws_sdk_sfn::config::Builder::from(&shared)
            .interceptor(ReadOnlyGuard)
            .retry_config(aws_sdk_sfn::config::retry::RetryConfig::standard().with_max_attempts(8))
            .build(),
    );
    state_machines_with(&client, profile).await
}

async fn state_machines_with(client: &aws_sdk_sfn::Client, profile: &str) -> Result<Machines, String> {
    let mut pages = client.list_state_machines().into_paginator().send();
    let mut listed = Vec::new();
    while let Some(page) = pages.next().await {
        let page = page.map_err(|e| explain(e, profile, STATES_ACCESS))?;
        listed.extend(page.state_machines().iter().map(|m| (m.name().to_string(), m.state_machine_arn().to_string())));
    }
    let mut unchecked = listed.len().saturating_sub(MAX_MACHINES);
    listed.truncate(MAX_MACHINES);

    let described: Vec<_> = stream::iter(listed)
        .map(|(name, arn)| async move {
            let result = client.describe_state_machine().state_machine_arn(&arn).send().await;
            (name, arn, result)
        })
        .buffer_unordered(5)
        .collect()
        .await;

    let total = described.len();
    let mut machines = Vec::new();
    let (mut failed, mut failure) = (0, None);
    for (name, arn, result) in described {
        match result {
            Err(e) => {
                failed += 1;
                failure.get_or_insert_with(|| explain(e, profile, STATES_ACCESS));
            }
            Ok(machine) => match machines::lambda_steps(machine.definition()) {
                None => unchecked += 1,
                Some(found) => {
                    unchecked += usize::from(found.dynamic);
                    if !found.steps.is_empty() {
                        machines.push(Machine { name, arn, steps: found.steps });
                    }
                }
            },
        }
    }
    if let Some(failure) = failure.filter(|_| failed == total) {
        return Err(failure);
    }
    machines.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Machines { machines, unchecked: unchecked + failed })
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

    #[test]
    fn an_open_client_is_dropped_when_idle_or_its_profile_changes() {
        let now = SystemTime::now();
        let files = [Some(now), None];
        let open = Open { client: offline(), files, used: now };
        assert!(open.usable(&files, now + Duration::from_secs(59)));
        assert!(!open.usable(&files, now + Duration::from_secs(60)));
        assert!(!open.usable(&files, now - Duration::from_secs(1)), "the clock went back");
        assert!(!open.usable(&[Some(now + Duration::from_secs(1)), None], now));
    }

    #[test]
    fn only_sign_in_problems_reconnect() {
        let explained = |detail: &str| explain(std::io::Error::other(detail.to_string()), "test", LOGS_ACCESS);
        for detail in ["ExpiredTokenException", "AccessDeniedException", "UnrecognizedClientException", "CredentialsNotLoaded"] {
            assert!(is_sign_in_error(&explained(detail)), "{detail}");
        }
        for detail in ["ThrottlingException", "dispatch failure", "something else"] {
            assert!(!is_sign_in_error(&explained(detail)), "{detail}");
        }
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

    #[tokio::test]
    async fn guard_blocks_running_and_changing_state_machines() {
        let blocked = |e: &dyn std::error::Error| DisplayErrorContext(e).to_string().contains("read-only and blocked");
        let client = offline_states("http://127.0.0.1:1");
        let arn = "arn:aws:states:us-east-1:123456789012:stateMachine:x";
        assert!(blocked(&client.start_execution().state_machine_arn(arn).send().await.unwrap_err()));
        assert!(blocked(&client.delete_state_machine().state_machine_arn(arn).send().await.unwrap_err()));
        assert!(blocked(&client.update_state_machine().state_machine_arn(arn).send().await.unwrap_err()));
        assert!(!blocked(&client.list_state_machines().send().await.unwrap_err()));
    }

    fn offline_states(url: &str) -> aws_sdk_sfn::Client {
        aws_sdk_sfn::Client::from_conf(
            aws_sdk_sfn::Config::builder()
                .behavior_version(aws_sdk_sfn::config::BehaviorVersion::latest())
                .region(aws_sdk_sfn::config::Region::new("us-east-1"))
                .credentials_provider(Credentials::new("test", "test", None, None, "test"))
                .retry_config(aws_sdk_sfn::config::retry::RetryConfig::disabled())
                .endpoint_url(url)
                .interceptor(ReadOnlyGuard)
                .build(),
        )
    }

    #[tokio::test]
    async fn finds_the_machine_that_runs_a_function() {
        let (url, server) = stub(vec![
            r#"{"stateMachines":[{"stateMachineArn":"arn:aws:states:us-east-1:123456789012:stateMachine:sync","name":"sync","type":"STANDARD","creationDate":1.0}]}"#,
            r#"{"stateMachineArn":"arn:aws:states:us-east-1:123456789012:stateMachine:sync","name":"sync","roleArn":"r","type":"STANDARD","creationDate":1.0,"definition":"{\"StartAt\":\"Pay\",\"States\":{\"Pay\":{\"Type\":\"Task\",\"Resource\":\"arn:aws:lambda:us-east-1:123456789012:function:pay\",\"End\":true}}}"}"#,
        ]);
        let found = state_machines_with(&offline_states(&url), "test").await.unwrap();
        assert_eq!((found.machines[0].name.as_str(), found.machines[0].steps[0].function.as_str()), ("sync", "pay"));
        assert_eq!(found.unchecked, 0);
        server.join().unwrap();
    }

    #[tokio::test]
    async fn loads_the_whole_request_around_an_error() {
        let (url, server) = stub(vec![
            // From the error onwards. The first line shares its millisecond.
            r#"{"events":[{"eventId":"4","timestamp":1767225600300,"message":"INFO same time"},{"eventId":"5","timestamp":1767225600300,"message":"ERROR boom"}],"nextToken":"n"}"#,
            r#"{"events":[{"eventId":"6","timestamp":1767225600400,"message":"REPORT RequestId: x\tDuration: 400.00 ms"},{"eventId":"7","timestamp":1767225600500,"message":"START RequestId: y"}],"nextToken":"more"}"#,
            // Before it, newest first.
            r#"{"events":[{"eventId":"3","timestamp":1767225600100,"message":"INFO loading"},{"eventId":"2","timestamp":1767225600000,"message":"START RequestId: x"},{"eventId":"1","timestamp":1767225590000,"message":"ERROR old"}],"nextToken":"older"}"#,
        ]);
        let client = Client::from_conf(offline().config().to_builder().endpoint_url(url).build());
        let request = LinesRequest {
            profile: "test".into(),
            region: "us-east-1".into(),
            log_group: "/aws/lambda/pay".into(),
            log_stream: "s".into(),
            id: "/aws/lambda/pay 5".into(),
            timestamp_ms: 1_767_225_600_300,
            rules: default_rules(),
            keep: Default::default(),
        };
        let logs = serde_json::to_value(request_logs_with(&client, request).await.unwrap()).unwrap();
        let ids: Vec<_> = logs["lines"].as_array().unwrap().iter().map(|l| l["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["2", "3", "4", "5", "6"]);
        assert_eq!(logs["lines"][3]["current"], true);
        assert_eq!(logs["report"]["durationMs"], 400.0);
        let requests = server.join().unwrap();
        assert_eq!(requests[0]["logStreamNames"][0], "s");
        assert!(requests[0].get("filterPattern").is_none());
        assert_eq!(requests[2]["startFromHead"], false);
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
                    let status = if response.contains("\"__type\"") { "400 Bad Request" } else { "200 OK" };
                    write!(
                        reader.get_mut(),
                        "HTTP/1.1 {status}\r\nContent-Type: application/x-amz-json-1.1\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{response}",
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
    async fn a_deleted_log_group_is_reported_not_an_error() {
        let (url, server) = stub(vec![r#"{"__type":"ResourceNotFoundException","message":"The specified log group does not exist."}"#]);
        let client = Client::from_conf(offline().config().to_builder().endpoint_url(url).build());
        let request = SearchRequest {
            profile: "test".into(),
            region: "us-east-1".into(),
            log_group: "/aws/lambda/gone".into(),
            start_ms: 1_767_225_000_000,
            end_ms: 1_767_226_000_000,
            search: String::new(),
            rules: default_rules(),
            keep: Default::default(),
            token: None,
        };
        let step = search_with(&client, request).await.unwrap();
        assert!(step.missing && step.token.is_none() && step.events.is_empty());
        server.join().unwrap();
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
            keep: Default::default(),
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
