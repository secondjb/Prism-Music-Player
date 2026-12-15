use prism_core::playback_state::{PersistedPlaybackState, PersistedQueueItem, PlaybackStateDb};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn save_playback_queue(
    db_state: State<'_, Arc<PlaybackStateDb>>,
    queue: Vec<PersistedQueueItem>,
    user_queue: Vec<PersistedQueueItem>,
    current_index: i64,
    current_track_id: Option<String>,
    current_track_path: Option<String>,
    current_track_json: Option<String>,
    shuffle_enabled: bool,
    repeat_mode: String,
) -> Result<(), String> {
    let db = Arc::clone(&*db_state);
    tokio::task::spawn_blocking(move || {
        db.save_queue(
            &queue,
            &user_queue,
            current_index,
            current_track_id.as_deref(),
            current_track_path.as_deref(),
            current_track_json.as_deref(),
            shuffle_enabled,
            &repeat_mode,
        )
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn save_playback_position(
    db_state: State<'_, Arc<PlaybackStateDb>>,
    position_secs: f64,
    duration_secs: f64,
) -> Result<(), String> {
    let db = Arc::clone(&*db_state);
    tokio::task::spawn_blocking(move || db.save_position(position_secs, duration_secs))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn load_playback_state(
    db_state: State<'_, Arc<PlaybackStateDb>>,
) -> Result<Option<PersistedPlaybackState>, String> {
    let db = Arc::clone(&*db_state);
    tokio::task::spawn_blocking(move || db.load_state())
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}
