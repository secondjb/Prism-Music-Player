use prism_core::audio_analysis;
use prism_core::library_db;
use prism_core::metadata::{load_library_from_disk, TrackMetadata};
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, serde::Serialize)]
pub struct AudioAnalysisProgress {
    pub current: usize,
    pub total: usize,
    pub track_id: String,
    pub bpm: Option<u32>,
    pub key: Option<String>,
}

#[tauri::command]
pub async fn analyze_track_audio(path: String) -> Result<audio_analysis::AudioAnalysisResult, String> {
    let path_buf = std::path::PathBuf::from(path);

    let result = tokio::task::spawn_blocking(move || {
        audio_analysis::analyze_audio_waveform(&path_buf)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?;

    Ok(result)
}

#[tauri::command]
pub fn cancel_library_audio_analysis() {
    audio_analysis::cancel_audio_analysis();
}

#[tauri::command]
pub async fn analyze_library_audio(app_handle: AppHandle, paths: Vec<String>) -> Result<(), String> {
    use rayon::prelude::*;

    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    let handle = app_handle.clone();
    let generation = audio_analysis::begin_audio_analysis();

    let completed_tracks = tokio::task::spawn_blocking(move || -> Result<Option<Vec<TrackMetadata>>, String> {
        if audio_analysis::is_audio_analysis_cancelled(generation) {
            return Ok(None);
        }

        let mut tracks = load_library_from_disk(&app_data_dir).unwrap_or_default();

        let path_to_idx: HashMap<&str, usize> = tracks
            .iter()
            .enumerate()
            .map(|(idx, t)| (t.path.as_str(), idx))
            .collect();

        let tasks: Vec<(usize, String, String)> = paths
            .into_iter()
            .filter_map(|path| {
                path_to_idx.get(path.as_str()).copied().and_then(|idx| {
                    let t = &tracks[idx];
                    // Only process tracks missing BPM or Key
                    if t.bpm.is_none() || t.key.is_none() {
                        Some((idx, path, t.id.clone()))
                    } else {
                        None
                    }
                })
            })
            .collect();

        let total = tasks.len();
        if total == 0 {
            return Ok(Some(tracks));
        }

        let processed_count = std::sync::atomic::AtomicUsize::new(0);
        let emit_handle = handle.clone();

        // Run on dedicated low-priority, concurrency-capped background pool so audio playback never lags
        let results: Vec<(usize, String, Option<u32>, Option<String>)> =
            audio_analysis::background_analysis_pool().install(|| {
                tasks
                    .into_par_iter()
                    .filter_map(|(idx, path, track_id)| {
                        if audio_analysis::is_audio_analysis_cancelled(generation) {
                            return None;
                        }

                        let path_buf = std::path::PathBuf::from(&path);
                        let analysis = if path_buf.exists() {
                            audio_analysis::analyze_audio_waveform(&path_buf)
                        } else {
                            audio_analysis::AudioAnalysisResult { bpm: None, key: None }
                        };

                        if audio_analysis::is_audio_analysis_cancelled(generation) {
                            return None;
                        }

                        let c = processed_count.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                        let _ = emit_handle.emit(
                            "audio_analysis_progress",
                            AudioAnalysisProgress {
                                current: c,
                                total,
                                track_id,
                                bpm: analysis.bpm,
                                key: analysis.key.clone(),
                            },
                        );

                        Some((idx, path, analysis.bpm, analysis.key))
                    })
                    .collect()
            });

        if audio_analysis::is_audio_analysis_cancelled(generation) {
            return Ok(None);
        }

        let mut db_updates: Vec<(String, Option<u32>, Option<String>)> =
            Vec::with_capacity(results.len());
        for (idx, path, bpm, key) in results {
            if let Some(track) = tracks.get_mut(idx) {
                if let Some(b) = bpm {
                    track.bpm = Some(b);
                }
                if let Some(ref k) = key {
                    track.key = Some(k.clone());
                }
            }
            if bpm.is_some() || key.is_some() {
                db_updates.push((path, bpm, key));
            }
        }

        let _ = library_db::update_track_audio_analysis_batch(&app_data_dir, &db_updates);
        Ok(Some(tracks))
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))??;

    if let Some(tracks) = completed_tracks {
        if !audio_analysis::is_audio_analysis_cancelled(generation) {
            let _ = app_handle.emit("audio_analysis_completed", tracks);
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn clear_library_audio_analysis(app_handle: AppHandle) -> Result<Vec<TrackMetadata>, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || {
        library_db::clear_track_audio_analysis(&app_data_dir)?;
        load_library_from_disk(&app_data_dir)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[derive(Clone, serde::Serialize)]
pub struct TurboAnalysisProgressPayload {
    pub path: String,
    pub bpm: Option<u32>,
    pub key: Option<String>,
}

#[tauri::command]
pub async fn analyze_library_batch_turbo(
    paths: Vec<String>,
    window: tauri::Window,
) -> Result<(), String> {
    use rayon::prelude::*;

    if paths.is_empty() {
        return Ok(());
    }

    tokio::task::spawn_blocking(move || {
        paths.into_par_iter().for_each(|path_str| {
            let path_buf = std::path::PathBuf::from(&path_str);
            let result = if path_buf.exists() {
                audio_analysis::analyze_audio_waveform(&path_buf)
            } else {
                audio_analysis::AudioAnalysisResult { bpm: None, key: None }
            };

            let _ = window.emit(
                "analysis-progress",
                TurboAnalysisProgressPayload {
                    path: path_str,
                    bpm: result.bpm,
                    key: result.key,
                },
            );
        });
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?;

    Ok(())
}
