//! Local storage for settings and saved queries. Log contents are never written.

use crate::detect::{default_rules, Rule};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub profile: Option<String>,
    pub region: Option<String>,
    pub rules: Vec<Rule>,
    pub check_updates: bool,
    /// How far back the time range reaches when the app opens.
    pub minutes: u32,
    /// Start with the log groups that were searched last.
    pub reopen: bool,
    /// What isn't shown even when a rule matches it.
    pub leave_out: Vec<LeaveOut>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeaveOut {
    pub kind: LeaveOutKind,
    /// What to look for, when the kind is `Text`.
    #[serde(default)]
    pub text: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeaveOutKind {
    Info,
    Warning,
    Negated,
    Metric,
    Text,
}

pub fn standard_leave_out() -> Vec<LeaveOut> {
    use LeaveOutKind::*;
    [Info, Warning, Negated, Metric].map(|kind| LeaveOut { kind, text: String::new(), enabled: true }).into()
}

impl Default for Settings {
    fn default() -> Self {
        Self { profile: None, region: None, rules: default_rules(), check_updates: true, minutes: 60, reopen: true, leave_out: standard_leave_out() }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TimeRange {
    Relative { minutes: u32 },
    #[serde(rename_all = "camelCase")]
    Absolute { start_ms: i64, end_ms: i64 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedQuery {
    /// Absent until the query is first saved.
    pub id: Option<i64>,
    pub name: String,
    pub region: String,
    pub log_groups: Vec<String>,
    pub range: TimeRange,
    pub search: String,
    pub rules: Vec<Rule>,
}

pub struct Store(Connection);

type Result<T> = std::result::Result<T, String>;

fn storage(error: impl std::fmt::Display) -> String {
    format!("Local storage failed: {error}")
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        Self::setup(Connection::open(path).map_err(storage)?)
    }

    fn setup(db: Connection) -> Result<Self> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS saved_queries (id INTEGER PRIMARY KEY, body TEXT NOT NULL);",
        )
        .map_err(storage)?;
        Ok(Self(db))
    }

    pub fn settings(&self) -> Result<Settings> {
        let body: Option<String> = self
            .0
            .query_row("SELECT body FROM settings WHERE id = 1", [], |row| row.get(0))
            .optional()
            .map_err(storage)?;
        body.map_or_else(|| Ok(Settings::default()), |b| serde_json::from_str(&b).map_err(storage))
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<()> {
        let body = serde_json::to_string(settings).map_err(storage)?;
        self.0
            .execute("INSERT INTO settings VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET body = ?1", [body])
            .map_err(storage)?;
        Ok(())
    }

    pub fn queries(&self) -> Result<Vec<SavedQuery>> {
        let mut statement = self.0.prepare("SELECT id, body FROM saved_queries").map_err(storage)?;
        let rows = statement
            .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))
            .map_err(storage)?;
        let mut queries = Vec::new();
        for row in rows {
            let (id, body) = row.map_err(storage)?;
            let mut query: SavedQuery = serde_json::from_str(&body).map_err(storage)?;
            query.id = Some(id);
            queries.push(query);
        }
        queries.sort_by_key(|q| q.name.to_lowercase());
        Ok(queries)
    }

    pub fn save_query(&self, query: &SavedQuery) -> Result<()> {
        if query.name.trim().is_empty() {
            return Err("Give the query a name.".into());
        }
        let body = serde_json::to_string(query).map_err(storage)?;
        // A query that was just deleted can be put back under the same id.
        self.0
            .execute(
                "INSERT INTO saved_queries (id, body) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET body = excluded.body",
                params![query.id, body],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub fn delete_query(&self, id: i64) -> Result<()> {
        self.0.execute("DELETE FROM saved_queries WHERE id = ?1", [id]).map_err(storage)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        let store = Store::setup(Connection::open_in_memory().unwrap()).unwrap();
        assert_eq!(store.settings().unwrap().rules.len(), 8);
        store.save_settings(&Settings { region: Some("eu-west-1".into()), ..Default::default() }).unwrap();
        assert_eq!(store.settings().unwrap().region.as_deref(), Some("eu-west-1"));

        let mut query = SavedQuery {
            id: None,
            name: "Lambda errors".into(),
            region: "us-east-1".into(),
            log_groups: vec!["/aws/lambda/pay".into()],
            range: TimeRange::Relative { minutes: 60 },
            search: String::new(),
            rules: default_rules(),
        };
        store.save_query(&query).unwrap();
        query = store.queries().unwrap().remove(0);
        query.name = "Renamed".into();
        store.save_query(&query).unwrap();
        let all = store.queries().unwrap();
        assert_eq!((all.len(), all[0].name.as_str()), (1, "Renamed"));
        store.delete_query(all[0].id.unwrap()).unwrap();
        assert!(store.queries().unwrap().is_empty());
        store.save_query(&all[0]).unwrap();
        assert_eq!(store.queries().unwrap()[0].id, all[0].id);
    }

    #[test]
    fn settings_saved_by_older_versions_still_load() {
        let settings: Settings = serde_json::from_str(r#"{"profile":"a","region":null,"rules":[]}"#).unwrap();
        assert!(settings.check_updates);
        assert_eq!(settings.minutes, 60);
        assert!(settings.reopen && settings.leave_out.len() == 4);
        assert!(settings.rules.is_empty());
    }

    #[test]
    fn time_range_matches_the_frontend_shape() {
        let json = serde_json::to_string(&TimeRange::Absolute { start_ms: 1, end_ms: 2 }).unwrap();
        assert_eq!(json, r#"{"kind":"absolute","startMs":1,"endMs":2}"#);
    }
}
