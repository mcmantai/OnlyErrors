mod aws;
mod detect;
mod machines;
mod parse;
mod profiles;
mod request;
mod store;
mod update;

use detect::{Detector, Keep, Rule, Verdict};
use std::sync::{Mutex, MutexGuard};
use store::{SavedQuery, Settings, Store};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

type Db<'a> = State<'a, Mutex<Store>>;

fn lock<'a>(db: &'a Db<'_>) -> MutexGuard<'a, Store> {
    db.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tauri::command]
fn list_profiles() -> Vec<profiles::Profile> {
    profiles::list()
}

#[tauri::command]
async fn list_log_groups(profile: String, region: String, pattern: Option<String>) -> Result<aws::LogGroups, String> {
    aws::list_log_groups(&profile, &region, pattern).await
}

#[tauri::command]
async fn search(request: aws::SearchRequest) -> Result<aws::SearchStep, String> {
    aws::search(request).await
}

#[tauri::command]
async fn request_logs(request: aws::LinesRequest) -> Result<request::RequestLogs, String> {
    aws::request_logs(request).await
}

#[tauri::command]
async fn state_machines(profile: String, region: String) -> Result<aws::Machines, String> {
    aws::state_machines(&profile, &region).await
}

/// Opens a state machine in the AWS console. Only a well-formed ARN is accepted,
/// so the address is always the console's.
#[tauri::command]
fn open_state_machine(app: AppHandle, arn: String) -> Result<(), String> {
    let parts: Vec<_> = arn.split(':').collect();
    let plain = |s: &str, extra: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c));
    let url = match parts[..] {
        ["arn", "aws", "states", region, account, "stateMachine", name]
            if plain(region, "-") && plain(account, "") && plain(name, "-_.+=@!") =>
        {
            format!("https://{region}.console.aws.amazon.com/states/home?region={region}#/statemachines/view/{arn}")
        }
        _ => return Err("This state machine can't be opened from here.".into()),
    };
    app.opener().open_url(url, None::<&str>).map_err(|_| "Couldn't open your browser.".into())
}

/// True when AWS can't pre-filter with these rules, so every log line in the
/// range would have to be downloaded and checked here.
#[tauri::command]
fn needs_full_download(rules: Vec<Rule>) -> Result<bool, String> {
    Ok(Detector::new(&rules)?.aws_filter.is_none())
}

/// Says what the rules make of one line, the way a search would.
#[tauri::command]
fn check_line(line: String, rules: Vec<Rule>, keep: Keep) -> Result<Verdict, String> {
    let line = parse::normalize(&line);
    Ok(Detector::new(&rules)?.keep(keep).explain(&rules, &line, parse::find_json(&line).as_ref()))
}

#[tauri::command]
fn get_settings(db: Db) -> Result<Settings, String> {
    lock(&db).settings()
}

#[tauri::command]
fn save_settings(db: Db, settings: Settings) -> Result<(), String> {
    Detector::new(&settings.rules)?;
    lock(&db).save_settings(&settings)
}

#[tauri::command]
fn default_rules() -> Vec<Rule> {
    detect::default_rules()
}

#[tauri::command]
fn standard_leave_out() -> Vec<store::LeaveOut> {
    store::standard_leave_out()
}

#[tauri::command]
fn list_saved_queries(db: Db) -> Result<Vec<SavedQuery>, String> {
    lock(&db).queries()
}

#[tauri::command]
fn save_query(db: Db, query: SavedQuery) -> Result<(), String> {
    Detector::new(&query.rules)?;
    lock(&db).save_query(&query)
}

#[tauri::command]
fn delete_saved_query(db: Db, id: i64) -> Result<(), String> {
    lock(&db).delete_query(id)
}

/// Writes an export where the user chooses. The path comes from the system
/// dialog, so the web view can never pick one. Returns false if cancelled.
#[tauri::command]
async fn export_file(app: AppHandle, name: String, contents: String) -> Result<bool, String> {
    let Some(target) = app.dialog().file().set_file_name(name).blocking_save_file() else {
        return Ok(false);
    };
    let path = target.into_path().map_err(|e| e.to_string())?;
    std::fs::write(path, contents).map_err(|e| format!("Couldn't save the file: {e}"))?;
    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Found::default())
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            std::fs::create_dir_all(&folder)?;
            app.manage(Mutex::new(Store::open(&folder.join("only-errors.db"))?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_profiles,
            list_log_groups,
            search,
            request_logs,
            state_machines,
            open_state_machine,
            needs_full_download,
            check_line,
            get_settings,
            save_settings,
            default_rules,
            standard_leave_out,
            list_saved_queries,
            save_query,
            delete_saved_query,
            export_file,
            update::check_for_update,
            update::install_update,
            update::open_downloads
        ])
        .run(tauri::generate_context!())
        .expect("OnlyErrors could not start");
}
