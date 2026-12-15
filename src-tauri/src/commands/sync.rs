use crate::events::TauriEventSink;
use prism_core::stats::{fetch_synced_events_internal, DbState};
use prism_core::sync::{self, AdbReverseResult, P2pSyncInfo, SyncFrame, SyncState};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

#[tauri::command]
pub async fn setup_adb_reverse() -> AdbReverseResult {
    tokio::task::spawn_blocking(sync::setup_adb_reverse)
        .await
        .unwrap_or_else(|e| AdbReverseResult {
            success: false,
            message: format!("ADB reverse task failed: {}", e),
            device_found: false,
        })
}

#[tauri::command]
pub async fn get_p2p_sync_info(sync_state: State<'_, Arc<SyncState>>) -> Result<P2pSyncInfo, String> {
    let state = Arc::clone(&*sync_state);
    tokio::task::spawn_blocking(move || {
        state.refresh_local_ip();
        state.get_info()
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))
}

#[tauri::command]
pub async fn regenerate_p2p_pairing_token(
    sync_state: State<'_, Arc<SyncState>>,
) -> Result<P2pSyncInfo, String> {
    let state = Arc::clone(&*sync_state);
    tokio::task::spawn_blocking(move || {
        let new_token = sync::generate_token();
        sync::save_persistent_token(&new_token);
        *state.token.write() = new_token;
        state.refresh_local_ip();
        state.update_mdns_token();
        state.session_generation.send_modify(|v| *v += 1);
        state.get_info()
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))
}

#[tauri::command]
pub async fn broadcast_p2p_frame(
    sync_state: State<'_, Arc<SyncState>>,
    frame_json: String,
) -> Result<(), String> {
    let _ = sync_state.broadcast_tx.send(frame_json);
    Ok(())
}

#[tauri::command]
pub async fn send_p2p_stats_sync(
    app_handle: AppHandle,
    sync_state: State<'_, Arc<SyncState>>,
) -> Result<usize, String> {
    let db_state = app_handle
        .try_state::<Arc<DbState>>()
        .ok_or("Database state missing")?
        .inner()
        .clone();
    let state = Arc::clone(&*sync_state);

    tokio::task::spawn_blocking(move || {
        let lock = db_state.db.lock().map_err(|_| "Failed to acquire db lock")?;
        let conn = lock.as_ref().ok_or("Database not initialized")?;

        let events = fetch_synced_events_internal(conn)?;
        let count = events.len();
        let frame = SyncFrame::StatsSync { events };
        let json = serde_json::to_string(&frame).map_err(|e| e.to_string())?;

        let _ = state.broadcast_tx.send(json);
        Ok(count)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn set_p2p_active_device(
    sync_state: State<'_, Arc<SyncState>>,
    device_id: String,
) -> Result<(), String> {
    *sync_state.active_device_id.write() = device_id.clone();
    let frame = SyncFrame::SwapDevice {
        target_device_id: device_id,
    };
    if let Ok(json) = serde_json::to_string(&frame) {
        let _ = sync_state.broadcast_tx.send(json);
    }
    Ok(())
}

#[tauri::command]
pub async fn send_p2p_file(
    sync_state: State<'_, Arc<SyncState>>,
    file_path: String,
    file_id: String,
) -> Result<(), String> {
    sync::send_p2p_file(&sync_state, file_path, file_id).await
}

#[tauri::command]
pub async fn unpair_p2p_device(
    sync_state: State<'_, Arc<SyncState>>,
    app_handle: AppHandle,
    device_name: String,
) -> Result<(), String> {
    let sink = TauriEventSink(app_handle);
    sync::unpair_p2p_device(&sync_state, &sink, &device_name);
    Ok(())
}
