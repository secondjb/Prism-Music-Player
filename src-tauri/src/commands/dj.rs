use prism_core::dj_engine::{
    execute_dj_query, parse_natural_prompt, refine_query, DjAction, DjQuery, DjQueryResult,
};
use prism_core::local_ai::{
    detect_local_ai_servers as core_detect_local_ai_servers, parse_with_local_ai, LocalAiConfig,
    LocalAiServerInfo,
};
use prism_core::semantic_index::{
    delete_smart_match_model as core_delete_smart_match_model,
    download_smart_match_model as core_download_smart_match_model,
    get_smart_match_status as core_get_smart_match_status,
    rebuild_smart_match_index as core_rebuild_smart_match_index, rerank_query_with_smart_match,
    DeleteModelResult, SmartMatchStatus,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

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

impl From<&LocalAiConfigDto> for LocalAiConfig {
    fn from(dto: &LocalAiConfigDto) -> Self {
        Self {
            enabled: dto.enabled,
            base_url: dto.base_url.clone(),
            model: dto.model.clone(),
            timeout_ms: dto.timeout_ms,
        }
    }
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

fn is_tier0_short_circuit(action: &DjAction, unrecognized_terms: &[String]) -> bool {
    matches!(
        action,
        DjAction::PlaybackControl { .. }
            | DjAction::SetSleepTimer { .. }
            | DjAction::CreatePlaylist { .. }
    ) || unrecognized_terms.is_empty()
}

fn has_usable_local_ai(cfg: Option<&LocalAiConfigDto>) -> bool {
    cfg.is_some_and(|c| c.enabled && !c.model.trim().is_empty() && !c.base_url.trim().is_empty())
}

fn empty_result(query: &DjQuery) -> DjQueryResult {
    DjQueryResult {
        tracks: Vec::new(),
        total_matched: 0,
        relaxed_filters: Vec::new(),
        applied_query: query.clone(),
        fallback_notes: Vec::new(),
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

    let mode = brain_mode.unwrap_or_else(|| "auto".to_string());

    // Step 1: Always parse with Rules first (sub-10ms, zero dependencies) for Tier 0 short-circuit & fallback.
    let parsed_rules = {
        let trimmed_clone = trimmed.clone();
        let prev_clone = previous_query.clone();
        let active_clone = active_track_key.clone();
        tokio::task::spawn_blocking(move || match prev_clone.as_ref() {
            Some(prev) => refine_query(prev, &trimmed_clone, active_clone.as_deref()),
            None => parse_natural_prompt(&trimmed_clone, active_clone.as_deref()),
        })
        .await
        .map_err(|e| format!("DJ rules parse task failed: {}", e))?
    };

    let mut chosen_query = parsed_rules.query.clone();
    let mut chosen_action = parsed_rules.action.clone();
    let mut unrecognized_terms = parsed_rules.unrecognized_terms.clone();
    let used_fallback_chips = parsed_rules.used_fallback_chips.clone();
    let mut brain_used = "rules".to_string();
    let mut fallback_reason: Option<String> = None;
    let mut try_smart_match_rerank = false;

    match mode.as_str() {
        "rules" => {
            // Explicitly pinned to Rules.
        }
        "local_ai" => {
            if let Some(cfg_dto) = local_ai_config.as_ref() {
                if !cfg_dto.enabled {
                    fallback_reason =
                        Some("Local AI is disabled in settings; used Rules.".to_string());
                } else if cfg_dto.model.trim().is_empty() {
                    fallback_reason =
                        Some("No Local AI model selected; used Rules.".to_string());
                } else {
                    let core_cfg: LocalAiConfig = cfg_dto.into();
                    let outcome = parse_with_local_ai(
                        &core_cfg,
                        &trimmed,
                        previous_query.as_ref(),
                        active_track_key.as_deref(),
                    )
                    .await;
                    chosen_query = outcome.query;
                    chosen_action = outcome.action;
                    unrecognized_terms = outcome.unrecognized_terms;
                    if outcome.used_local_ai {
                        brain_used = "local_ai".to_string();
                    } else {
                        fallback_reason = outcome.fallback_reason;
                    }
                }
            } else {
                fallback_reason =
                    Some("Local AI is not configured; used Rules.".to_string());
            }
        }
        "smart_match" => {
            try_smart_match_rerank = true;
        }
        _ => {
            // "auto" — Tiered routing:
            // Tier 0: Rules short-circuit (<10ms)
            if is_tier0_short_circuit(&chosen_action, &unrecognized_terms) {
                brain_used = "rules".to_string();
            } else {
                // Tier 1: Local AI (when enabled and model selected)
                let mut local_ai_succeeded = false;
                if has_usable_local_ai(local_ai_config.as_ref()) {
                    let core_cfg: LocalAiConfig = local_ai_config.as_ref().unwrap().into();
                    let outcome = parse_with_local_ai(
                        &core_cfg,
                        &trimmed,
                        previous_query.as_ref(),
                        active_track_key.as_deref(),
                    )
                    .await;
                    chosen_query = outcome.query;
                    chosen_action = outcome.action;
                    unrecognized_terms = outcome.unrecognized_terms;
                    if outcome.used_local_ai {
                        brain_used = "local_ai".to_string();
                        local_ai_succeeded = true;
                    } else {
                        fallback_reason = outcome.fallback_reason;
                    }
                }

                // Tier 2: Smart Match (ONNX) when Local AI is unavailable or failed
                if !local_ai_succeeded {
                    let sm_dir = app_data_dir.clone();
                    let sm_available = tokio::task::spawn_blocking(move || {
                        core_get_smart_match_status(&sm_dir).available
                    })
                    .await
                    .unwrap_or(false);
                    if sm_available {
                        try_smart_match_rerank = true;
                    }
                }
            }
        }
    }

    let prompt_for_rerank = trimmed;
    let query_for_exec = chosen_query.clone();
    let action_for_exec = chosen_action.clone();
    let explicit_smart_match = mode == "smart_match";

    let (result, rerank_outcome) = tokio::task::spawn_blocking(move || {
        if !should_execute_query(&action_for_exec) {
            return Ok((empty_result(&query_for_exec), None));
        }

        let mut result = execute_dj_query(&app_data_dir, &query_for_exec)?;
        let rerank_outcome = if try_smart_match_rerank {
            Some(rerank_query_with_smart_match(
                &app_data_dir,
                &prompt_for_rerank,
                &mut result.tracks,
            ))
        } else {
            None
        };
        Ok::<_, String>((result, rerank_outcome))
    })
    .await
    .map_err(|e| format!("DJ chat task failed: {}", e))??;

    if let Some(outcome) = rerank_outcome {
        match outcome {
            Ok(matched_count) if matched_count > 0 => {
                brain_used = "smart_match".to_string();
            }
            Ok(_) => {
                if explicit_smart_match {
                    fallback_reason = Some(
                        "Smart Match found no indexed embeddings for candidate tracks; used Rules."
                            .to_string(),
                    );
                }
            }
            Err(err) => {
                if explicit_smart_match || fallback_reason.is_none() {
                    fallback_reason = Some(format!("Smart Match unavailable ({}); used Rules.", err));
                }
            }
        }
    }

    Ok(DjChatTurnResponse {
        query: result.applied_query.clone(),
        action: chosen_action,
        result,
        brain_used,
        fallback_reason,
        unrecognized_terms,
        used_fallback_chips,
    })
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

#[tauri::command]
pub async fn detect_local_ai_servers(
    custom_url: Option<String>,
) -> Result<Vec<LocalAiServerInfo>, String> {
    Ok(core_detect_local_ai_servers(custom_url.as_deref()).await)
}

#[tauri::command]
pub async fn get_smart_match_status(app_handle: AppHandle) -> Result<SmartMatchStatus, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || core_get_smart_match_status(&app_data_dir))
        .await
        .map_err(|e| format!("Smart Match status task failed: {}", e))
}

#[tauri::command]
pub async fn delete_smart_match_model(app_handle: AppHandle) -> Result<DeleteModelResult, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || core_delete_smart_match_model(&app_data_dir))
        .await
        .map_err(|e| format!("Delete Smart Match model task failed: {}", e))?
}

#[tauri::command]
pub async fn download_smart_match_model(app_handle: AppHandle) -> Result<usize, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    let emitter = app_handle.clone();
    tokio::task::spawn_blocking(move || {
        core_download_smart_match_model(&app_data_dir, |progress| {
            let _ = emitter.emit("smart-match-download-progress", progress);
        })
    })
    .await
    .map_err(|e| format!("Download Smart Match model task failed: {}", e))?
}

#[tauri::command]
pub async fn rebuild_smart_match_index(app_handle: AppHandle) -> Result<usize, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || core_rebuild_smart_match_index(&app_data_dir))
        .await
        .map_err(|e| format!("Rebuild Smart Match index task failed: {}", e))?
}
