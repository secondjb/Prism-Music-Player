use prism_core::stats::{DbState, ListeningEvent};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub fn log_listening_event(
    db_state: State<'_, Arc<DbState>>,
    song_title: String,
    artist_name: String,
    album_name: Option<String>,
    genre: Option<String>,
    duration_ms: i64,
) -> Result<(), String> {
    db_state.log_listening_event(
        &song_title,
        &artist_name,
        album_name.as_deref(),
        genre.as_deref(),
        duration_ms,
    )
}

#[tauri::command]
pub fn fetch_listening_events(
    db_state: State<'_, Arc<DbState>>,
) -> Result<Vec<ListeningEvent>, String> {
    db_state.fetch_listening_events()
}

#[tauri::command]
pub fn delete_listening_history(db_state: State<'_, Arc<DbState>>) -> Result<(), String> {
    db_state.delete_listening_history()
}
