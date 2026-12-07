use prism_core::playback_state::{PersistedPlaybackState, PersistedQueueItem, PlaybackStateDb};
use tauri::State;

#[tauri::command]
pub fn save_playback_queue(
    db_state: State<'_, PlaybackStateDb>,
    queue: Vec<PersistedQueueItem>,
    user_queue: Vec<PersistedQueueItem>,
    current_index: i64,
    current_track_id: Option<String>,
    current_track_path: Option<String>,
    current_track_json: Option<String>,
    shuffle_enabled: bool,
    repeat_mode: String,
) -> Result<(), String> {
    db_state.save_queue(
        &queue,
        &user_queue,
        current_index,
        current_track_id.as_deref(),
        current_track_path.as_deref(),
        current_track_json.as_deref(),
        shuffle_enabled,
        &repeat_mode,
    )
}

#[tauri::command]
pub fn save_playback_position(
    db_state: State<'_, PlaybackStateDb>,
    position_secs: f64,
    duration_secs: f64,
) -> Result<(), String> {
    db_state.save_position(position_secs, duration_secs)
}

#[tauri::command]
pub fn load_playback_state(
    db_state: State<'_, PlaybackStateDb>,
) -> Result<Option<PersistedPlaybackState>, String> {
    db_state.load_state()
}
