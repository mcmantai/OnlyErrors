//! Reads profile names and regions from the local AWS config files. Keys,
//! secrets and tokens in those files are skipped, never returned.

use serde::Serialize;
use std::{collections::BTreeMap, path::PathBuf, time::SystemTime};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Profile {
    pub name: String,
    pub region: Option<String>,
}

fn path(variable: &str, file: &str) -> Option<PathBuf> {
    std::env::var_os(variable)
        .map(PathBuf::from)
        .or_else(|| Some(dirs::home_dir()?.join(".aws").join(file)))
}

/// When each AWS config file last changed, to notice a profile being edited.
pub fn changed() -> [Option<SystemTime>; 2] {
    [("AWS_CONFIG_FILE", "config"), ("AWS_SHARED_CREDENTIALS_FILE", "credentials")]
        .map(|(variable, file)| std::fs::metadata(path(variable, file)?).ok()?.modified().ok())
}

pub fn list() -> Vec<Profile> {
    let read = |variable, file| {
        path(variable, file)
            .and_then(|p| std::fs::read_to_string(p).ok())
            .unwrap_or_default()
    };
    parse(&read("AWS_CONFIG_FILE", "config"), &read("AWS_SHARED_CREDENTIALS_FILE", "credentials"))
}

fn parse(config: &str, credentials: &str) -> Vec<Profile> {
    let mut found: BTreeMap<String, Option<String>> = BTreeMap::new();
    for (text, is_config) in [(config, true), (credentials, false)] {
        let mut current: Option<String> = None;
        for line in text.lines() {
            let trimmed = line.trim();
            if let Some(section) = trimmed.strip_prefix('[').and_then(|s| s.split(']').next()) {
                let section = section.trim();
                current = match section.strip_prefix("profile ") {
                    Some(name) if is_config => Some(name.trim().trim_matches('"').to_string()),
                    // Other config sections are sso-session or services blocks.
                    _ if is_config && section != "default" => None,
                    _ => Some(section.to_string()),
                };
                if let Some(name) = &current {
                    found.entry(name.clone()).or_default();
                }
            } else if let (Some(name), Some((key, value))) = (&current, line.split_once('=')) {
                // An indented "region" belongs to a nested block, not the profile.
                if key.trim_end() == "region" {
                    found.insert(name.clone(), Some(value.trim().to_string()));
                }
            }
        }
    }
    let mut profiles: Vec<_> = found.into_iter().map(|(name, region)| Profile { name, region }).collect();
    profiles.sort_by_key(|p| p.name != "default");
    profiles
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_files_and_returns_no_secrets() {
        let config = "[default]\nregion = us-east-1\n[profile prod]\nsso_session = corp\nregion=eu-west-1\n[sso-session corp]\nregion = us-west-2\n";
        let credentials = "[default]\naws_access_key_id = AKIA\naws_secret_access_key = hunter2\n[legacy]\naws_access_key_id = AKIB\n";
        let found = parse(config, credentials);
        let names: Vec<_> = found.iter().map(|p| (p.name.as_str(), p.region.as_deref())).collect();
        assert_eq!(names, [("default", Some("us-east-1")), ("legacy", None), ("prod", Some("eu-west-1"))]);
        assert!(!format!("{found:?}").contains("hunter2"));
    }
}
