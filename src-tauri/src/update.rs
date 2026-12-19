//! Looks for a newer release on GitHub and installs it when the user asks. This
//! is the app's only contact with anything other than AWS, and it sends no logs,
//! AWS details or personal information.
//!
//! The address and the public key are in `tauri.conf.json`. An update that was not
//! signed with the matching private key is refused.

use std::sync::Mutex;
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

const DOWNLOADS: &str = "https://github.com/mcmantai/OnlyErrors/releases/latest";

/// The update found by the last check.
#[derive(Default)]
pub struct Found(Mutex<Option<Update>>);

/// The newer version's number, if there is one. Being offline is not worth
/// telling the user about.
#[tauri::command]
pub async fn check_for_update(app: AppHandle, found: State<'_, Found>) -> Result<Option<String>, ()> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(10))
        // Ends a download that stalls. The limit above covers only the check.
        .configure_client(|client| client.read_timeout(Duration::from_secs(30)))
        .build();
    let update = match updater {
        Ok(updater) => updater.check().await.ok().flatten(),
        Err(_) => None,
    };
    let version = update.as_ref().map(|u| u.version.clone());
    *found.0.lock().unwrap_or_else(|e| e.into_inner()) = update;
    Ok(version)
}

/// Downloads and installs the update, then restarts. Reports whole percentages.
/// Returns only if it fails, and then the current version is still in place.
#[tauri::command]
pub async fn install_update(app: AppHandle, found: State<'_, Found>, progress: Channel<u64>) -> Result<(), String> {
    let update = found.0.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let update = update.ok_or("There is no update to install.")?;
    let (mut received, mut shown) = (0, 0);
    update
        .download_and_install(
            |chunk, total| {
                received += chunk as u64;
                let percent = total.filter(|t| *t > 0).map_or(0, |t| (received * 100 / t).min(100));
                if percent > shown {
                    shown = percent;
                    let _ = progress.send(percent);
                }
            },
            || {},
        )
        .await
        .map_err(|e| format!("Couldn't install the update, so nothing was changed. Download it from GitHub instead. ({e})"))?;
    app.restart()
}

/// Opens the download page in the browser. The address is fixed.
#[tauri::command]
pub fn open_downloads(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(DOWNLOADS, None::<&str>)
        .map_err(|_| format!("Couldn't open your browser. Go to {DOWNLOADS}"))
}
