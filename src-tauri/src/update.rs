//! Looks for a newer release on GitHub. This is the app's only request to
//! anything other than AWS, and it sends nothing but the app's name.

use serde::Deserialize;
use std::time::Duration;

const LATEST: &str = "https://api.github.com/repos/mcmantai/OnlyErrors/releases/latest";
pub const DOWNLOADS: &str = "https://github.com/mcmantai/OnlyErrors/releases/latest";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
}

fn parse(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.trim_start_matches('v').split('.').map(|p| p.parse().ok());
    let parsed = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(parsed)
}

/// Returns the release's version if it is newer than this one.
fn newer(tag: &str, current: &str) -> Option<String> {
    (parse(tag)? > parse(current)?).then(|| tag.trim_start_matches('v').to_string())
}

/// Being offline, or having no releases yet, is not worth telling the user about.
pub async fn check(current: &str) -> Option<String> {
    let client = reqwest::Client::builder()
        .user_agent("OnlyErrors")
        .timeout(Duration::from_secs(10))
        .build()
        .ok()?;
    let response = client.get(LATEST).send().await.ok()?.error_for_status().ok()?;
    newer(&response.json::<Release>().await.ok()?.tag_name, current)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offers_only_newer_versions() {
        assert_eq!(newer("v0.10.0", "0.9.9").as_deref(), Some("0.10.0"));
        assert_eq!(newer("1.0.0", "0.9.9").as_deref(), Some("1.0.0"));
        for tag in ["v0.9.9", "v0.9.8", "v1.0.0-beta", "nightly", "", "v1", "1.2.3.4"] {
            assert_eq!(newer(tag, "0.9.9"), None, "{tag}");
        }
    }
}
