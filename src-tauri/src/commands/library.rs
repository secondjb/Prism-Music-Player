use prism_core::metadata::{
    self, extract_track_art_with_dir, extract_track_lyrics, load_library_from_disk,
    save_library_to_disk, scan_configured_directories, scan_directory_for_tracks,
    RefreshLibraryResult, TrackMetadata,
};
use std::env;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager};

static LIBRARY_SCAN_GENERATION: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub fn cancel_library_operations() {
    LIBRARY_SCAN_GENERATION.fetch_add(1, Ordering::SeqCst);
    prism_core::audio_analysis::cancel_audio_analysis();
    prism_core::loudness::cancel_replaygain_scan();
}

fn save_scanned_tracks_with_fingerprints(app_data_dir: &std::path::Path, tracks: &mut [TrackMetadata]) {
    use rayon::prelude::*;
    let _ = prism_core::library_db::apply_preserved_track_order(app_data_dir, tracks);
    let fps: std::collections::HashMap<String, (Option<i64>, Option<i64>)> = tracks
        .par_iter()
        .map(|t| (t.path.clone(), metadata::file_fingerprint(std::path::Path::new(&t.path))))
        .collect();
    let _ = prism_core::library_db::hydrate_cached_analysis(app_data_dir, tracks, &fps);
    let _ = prism_core::library_db::save_all_tracks_with_fingerprints(app_data_dir, tracks, &fps);
}

#[tauri::command]
pub async fn get_stale_library_cache_counts(
    app_handle: AppHandle,
) -> Result<prism_core::library_db::StaleCacheCounts, String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || prism_core::library_db::get_stale_library_cache_counts(&dir))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn prune_stale_library_cache(
    app_handle: AppHandle,
) -> Result<prism_core::library_db::StaleCacheCounts, String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || prism_core::library_db::prune_stale_library_cache(&dir))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn validate_directory_path(path: String) -> Result<String, String> {
    let trimmed = path.trim().trim_matches('"').trim_matches('\'').trim();
    if trimmed.is_empty() {
        return Err("Please enter a folder path.".to_string());
    }
    let pb = PathBuf::from(trimmed);
    if !pb.exists() {
        return Err("Folder does not exist on disk.".to_string());
    }
    if !pb.is_dir() {
        return Err("Path points to a file, not a folder.".to_string());
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
pub async fn scan_directory(app_handle: AppHandle, dir_path: String) -> Result<Vec<TrackMetadata>, String> {
    let app_data_dir = app_handle.path().app_data_dir().ok();
    let gen = LIBRARY_SCAN_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    tokio::task::spawn_blocking(move || {
        let mut tracks = scan_directory_for_tracks(&dir_path);
        if LIBRARY_SCAN_GENERATION.load(Ordering::SeqCst) != gen {
            return Ok(Vec::new());
        }
        if let Some(dir) = app_data_dir {
            save_scanned_tracks_with_fingerprints(&dir, &mut tracks);
        }
        Ok(tracks)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn scan_libraries(
    app_handle: AppHandle,
    included_dirs: Vec<String>,
    excluded_dirs: Vec<String>,
) -> Result<Vec<TrackMetadata>, String> {
    let app_data_dir = app_handle.path().app_data_dir().ok();
    let gen = LIBRARY_SCAN_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    tokio::task::spawn_blocking(move || {
        let mut tracks = scan_configured_directories(&included_dirs, &excluded_dirs);
        if LIBRARY_SCAN_GENERATION.load(Ordering::SeqCst) != gen {
            return Ok(Vec::new());
        }
        if let Some(dir) = app_data_dir {
            save_scanned_tracks_with_fingerprints(&dir, &mut tracks);
        }
        Ok(tracks)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn refresh_libraries(
    app_handle: AppHandle,
    included_dirs: Vec<String>,
    excluded_dirs: Vec<String>,
) -> Result<RefreshLibraryResult, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || {
        metadata::refresh_configured_directories(&app_data_dir, &included_dirs, &excluded_dirs)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn purge_missing_tracks(
    app_handle: AppHandle,
) -> Result<RefreshLibraryResult, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || {
        metadata::purge_missing_from_library(&app_data_dir)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn scan_sample_folder() -> Vec<TrackMetadata> {
    tokio::task::spawn_blocking(move || {
        let mut path = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        path.push("Sample Music Folder");

        if !path.exists() {
            path = PathBuf::from("./Sample Music Folder");
        }

        if path.exists() {
            scan_directory_for_tracks(&path.to_string_lossy())
        } else {
            Vec::new()
        }
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn save_library(app_handle: AppHandle, tracks: Vec<TrackMetadata>) -> Result<(), String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || {
        save_library_to_disk(&app_data_dir, &tracks)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn load_library(app_handle: AppHandle) -> Result<Vec<TrackMetadata>, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || {
        load_library_from_disk(&app_data_dir)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn load_library_chunk(
    app_handle: AppHandle,
    chunk_index: usize,
    chunk_size: Option<usize>,
) -> Result<metadata::LibraryChunkResponse, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;

    let size = chunk_size.unwrap_or(2000);

    tokio::task::spawn_blocking(move || {
        metadata::load_library_chunk_from_disk(&app_data_dir, chunk_index, size)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}


#[tauri::command]
pub async fn get_track_art(
    app_handle: AppHandle,
    path: String,
    max_size: Option<u32>,
) -> Option<String> {
    let dir = app_handle.path().app_data_dir().ok();
    tokio::task::spawn_blocking(move || extract_track_art_with_dir(dir.as_deref(), &path, max_size))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub fn clear_art_cache(app_handle: AppHandle, clear_disk: Option<bool>) {
    metadata::clear_art_cache();
    if clear_disk.unwrap_or(false) {
        if let Ok(dir) = app_handle.path().app_data_dir() {
            metadata::clear_art_disk_cache(&dir);
        }
    }
}

#[tauri::command]
pub async fn get_track_lyrics(path: String) -> Option<String> {
    tokio::task::spawn_blocking(move || extract_track_lyrics(&path))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn embed_lyrics(app_handle: AppHandle, path: String, lyrics: String) -> Result<(), String> {
    let app_data_dir = app_handle.path().app_data_dir().ok();
    tokio::task::spawn_blocking(move || {
        metadata::embed_track_lyrics(&path, &lyrics)?;
        if let Some(dir) = app_data_dir {
            let _ = crate::library_db::update_track_lyrics(&dir, &path, &lyrics);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn get_cached_romanized_lyrics(app_handle: AppHandle, cache_key: String) -> Option<String> {
    let dir = app_handle.path().app_data_dir().ok()?;
    tokio::task::spawn_blocking(move || crate::library_db::get_romanized_lyrics(&dir, &cache_key).ok().flatten())
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn save_cached_romanized_lyrics(
    app_handle: AppHandle,
    cache_key: String,
    payload_json: String,
) -> Result<(), String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || crate::library_db::save_romanized_lyrics(&dir, &cache_key, &payload_json))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn get_cached_album_palette(app_handle: AppHandle, album_key: String) -> Option<String> {
    let dir = app_handle.path().app_data_dir().ok()?;
    tokio::task::spawn_blocking(move || crate::library_db::get_album_palette(&dir, &album_key).ok().flatten())
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn save_cached_album_palette(
    app_handle: AppHandle,
    album_key: String,
    stops_json: String,
) -> Result<(), String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || crate::library_db::save_album_palette(&dir, &album_key, &stops_json))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn search_tracks_by_lyrics(app_handle: AppHandle, query: String) -> Result<Vec<String>, String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || crate::library_db::search_tracks_by_lyrics(&dir, &query))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn get_artist_image(
    app_handle: AppHandle,
    artist_name: String,
    force_refresh: Option<bool>,
    allow_network: Option<bool>,
) -> Option<String> {
    let dir = app_handle.path().app_data_dir().ok()?;
    let force = force_refresh.unwrap_or(false);
    let network = allow_network.unwrap_or(true);
    tokio::task::spawn_blocking(move || {
        prism_core::artist_images::get_or_fetch_artist_image(&dir, &artist_name, force, network)
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub async fn clear_artist_image_cache(app_handle: AppHandle) -> Result<(), String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || prism_core::artist_images::clear_artist_image_cache(&dir))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn get_artist_split_cache(app_handle: AppHandle) -> Option<String> {
    let dir = app_handle.path().app_data_dir().ok()?;
    tokio::task::spawn_blocking(move || crate::library_db::get_artist_split_cache(&dir).ok().flatten())
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn save_artist_split_cache(
    app_handle: AppHandle,
    payload_json: String,
) -> Result<(), String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || crate::library_db::save_artist_split_cache(&dir, &payload_json))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn export_tracks_for_curation(
    app_handle: AppHandle,
    only_uncurated: Option<bool>,
    after_track_key: Option<String>,
    limit: Option<usize>,
) -> Result<prism_core::library_db::CompactCurationPage, String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    let only_uncurated = only_uncurated.unwrap_or(true);
    let limit = limit.unwrap_or(30);
    tokio::task::spawn_blocking(move || {
        prism_core::library_db::build_compact_curation_page(
            &dir,
            only_uncurated,
            after_track_key.as_deref(),
            limit,
        )
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn import_curated_tags(
    app_handle: AppHandle,
    tags: Vec<prism_core::library_db::CuratedTrackTags>,
    force: Option<bool>,
) -> Result<prism_core::library_db::UpsertTagsSummary, String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    let force = force.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        prism_core::library_db::upsert_curated_tags(&dir, &tags, force)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn get_curation_stats(
    app_handle: AppHandle,
) -> Result<prism_core::library_db::CurationStats, String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || prism_core::library_db::get_curation_stats(&dir))
        .await
        .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn analyze_library_lyric_metrics(
    app_handle: AppHandle,
) -> Result<prism_core::lyric_metrics::LyricMetricsStats, String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || {
        prism_core::lyric_metrics::analyze_library_lyric_metrics(&dir)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn get_lyric_metrics_stats(
    app_handle: AppHandle,
) -> Result<prism_core::lyric_metrics::LyricMetricsStats, String> {
    let dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || {
        prism_core::lyric_metrics::get_lyric_metrics_stats(&dir)
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}
