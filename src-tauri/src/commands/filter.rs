pub use prism_core::library_db::FilterParams;
use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn filter_tracks(app_handle: AppHandle, params: FilterParams) -> Result<Vec<String>, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || prism_core::library_db::filter_tracks_db(&app_data_dir, &params))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}
