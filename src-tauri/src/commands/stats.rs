use prism_core::stats::{DbState, ListeningEvent};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn log_listening_event(
    db_state: State<'_, Arc<DbState>>,
    song_title: String,
    artist_name: String,
    album_name: Option<String>,
    genre: Option<String>,
    duration_ms: i64,
) -> Result<(), String> {
    let db = Arc::clone(&*db_state);
    tokio::task::spawn_blocking(move || {
        db.log_listening_event(
            &song_title,
            &artist_name,
            album_name.as_deref(),
            genre.as_deref(),
            duration_ms,
        )
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn fetch_listening_events(
    db_state: State<'_, Arc<DbState>>,
) -> Result<Vec<ListeningEvent>, String> {
    let db = Arc::clone(&*db_state);
    tokio::task::spawn_blocking(move || db.fetch_listening_events())
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn delete_listening_history(db_state: State<'_, Arc<DbState>>) -> Result<(), String> {
    let db = Arc::clone(&*db_state);
    tokio::task::spawn_blocking(move || db.delete_listening_history())
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}
