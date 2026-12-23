use prism_core::dj_engine::{
    execute_dj_query, parse_natural_prompt, refine_query, DjAction, DjQuery, DjQueryResult,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiConfigDto {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default, alias = "base_url")]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default = "default_timeout_ms", alias = "timeout_ms")]
    pub timeout_ms: u64,
}

fn default_true() -> bool {
    true
}

fn default_timeout_ms() -> u64 {
    5000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjChatTurnResponse {
    pub query: DjQuery,
    pub action: DjAction,
    pub result: DjQueryResult,
    pub brain_used: String,
    pub fallback_reason: Option<String>,
    pub unrecognized_terms: Vec<String>,
    pub used_fallback_chips: Vec<String>,
}

fn should_execute_query(action: &DjAction) -> bool {
    matches!(
        action,
        DjAction::PlayNow
            | DjAction::QueueNext
            | DjAction::AddToQueue
            | DjAction::CreatePlaylist { .. }
            | DjAction::QueryOnly
    )
}

/// Resolves which brain handled the turn.
/// In Wave 3 this cleanly routes through Rules; Wave 4 plugs `local_ai` and `semantic_index` here.
fn resolve_brain(
    brain_mode: Option<&str>,
    local_ai_config: Option<&LocalAiConfigDto>,
) -> (&'static str, Option<String>) {
    match brain_mode.unwrap_or("auto") {
        "rules" => ("rules", None),
        "local_ai" => {
            let reason = if local_ai_config.is_some_and(|c| !c.enabled) {
                "Local AI is disabled in settings; used Rules."
            } else {
                "Local AI connector is not yet wired into this build; used Rules."
            };
            ("rules", Some(reason.to_string()))
        }
        "smart_match" => (
            "rules",
            Some("Smart Match (ONNX) is not yet wired into this build; used Rules.".to_string()),
        ),
        _ => ("rules", None),
    }
}

#[tauri::command]
pub async fn dj_chat_turn(
    app_handle: AppHandle,
    message: String,
    previous_query: Option<DjQuery>,
    active_track_key: Option<String>,
    brain_mode: Option<String>,
    local_ai_config: Option<LocalAiConfigDto>,
) -> Result<DjChatTurnResponse, String> {
    let trimmed = message.trim().to_string();
    if trimmed.is_empty() {
        return Err("Message cannot be empty.".to_string());
    }

    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || {
        let parsed = match previous_query.as_ref() {
            Some(prev) => refine_query(prev, &trimmed, active_track_key.as_deref()),
            None => parse_natural_prompt(&trimmed, active_track_key.as_deref()),
        };

        let (brain_used, fallback_reason) =
            resolve_brain(brain_mode.as_deref(), local_ai_config.as_ref());

        let result = if should_execute_query(&parsed.action) {
            execute_dj_query(&app_data_dir, &parsed.query)?
        } else {
            DjQueryResult {
                tracks: Vec::new(),
                total_matched: 0,
                relaxed_filters: Vec::new(),
                applied_query: parsed.query.clone(),
                fallback_notes: Vec::new(),
            }
        };

        Ok(DjChatTurnResponse {
            query: result.applied_query.clone(),
            action: parsed.action,
            result,
            brain_used: brain_used.to_string(),
            fallback_reason,
            unrecognized_terms: parsed.unrecognized_terms,
            used_fallback_chips: parsed.used_fallback_chips,
        })
    })
    .await
    .map_err(|e| format!("DJ chat task failed: {}", e))?
}

#[tauri::command]
pub async fn dj_requery(app_handle: AppHandle, query: DjQuery) -> Result<DjQueryResult, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || execute_dj_query(&app_data_dir, &query))
        .await
        .map_err(|e| format!("DJ requery task failed: {}", e))?
}
