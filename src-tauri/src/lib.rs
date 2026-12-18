mod aws;
mod detect;
mod parse;
mod profiles;
mod store;
mod update;

use detect::{Detector, Rule};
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

/// True when AWS can't pre-filter with these rules, so every log line in the
/// range would have to be downloaded and checked here.
#[tauri::command]
fn needs_full_download(rules: Vec<Rule>) -> Result<bool, String> {
    Ok(Detector::new(&rules)?.aws_filter.is_none())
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

/// The newer version's number, if there is one.
#[tauri::command]
async fn check_for_update(app: AppHandle) -> Option<String> {
    update::check(&app.package_info().version.to_string()).await
}

/// Opens the download page in the browser. The address is fixed.
#[tauri::command]
fn open_downloads(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(update::DOWNLOADS, None::<&str>)
        .map_err(|_| format!("Couldn't open your browser. Go to {}", update::DOWNLOADS))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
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
            needs_full_download,
            get_settings,
            save_settings,
            default_rules,
            list_saved_queries,
            save_query,
            delete_saved_query,
            export_file,
            check_for_update,
            open_downloads
        ])
        .run(tauri::generate_context!())
        .expect("OnlyErrors could not start");
}
