use crate::metadata::{LibraryChunkResponse, TrackMetadata};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, Row};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use unicode_normalization::UnicodeNormalization;

const DB_FILE_NAME: &str = "library.db";
const LEGACY_JSON_NAME: &str = "library.json";
pub const CURATED_TAGS_BACKUP_FILE: &str = "curated_tags_backup.json";

static DB_CONN: OnceLock<Mutex<Option<(PathBuf, Connection)>>> = OnceLock::new();
static LEGACY_MIGRATION_CHECKED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, serde::Deserialize)]
pub struct FilterParams {
    pub artist: Option<String>,
    pub genre: Option<String>,
    pub min_year: Option<u32>,
    pub max_year: Option<u32>,
    pub decades: Option<Vec<String>>,
    pub min_bitrate_kbps: Option<u32>,
    pub max_bitrate_kbps: Option<u32>,
    pub sample_rate: Option<u32>,
    pub sample_rates: Option<Vec<u32>>,
    pub key: Option<String>,
    pub min_bpm: Option<u32>,
    pub max_bpm: Option<u32>,
    pub query: Option<String>,
    pub lyrics_types: Option<Vec<String>>,
    pub lyrics_match_mode: Option<String>,
}

fn open_connection(app_data_path: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(app_data_path).map_err(|e| e.to_string())?;
    let db_path = app_data_path.join(DB_FILE_NAME);
    let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS tracks (
             position INTEGER NOT NULL,
             id TEXT NOT NULL,
             path TEXT NOT NULL UNIQUE,
             title TEXT NOT NULL,
             artist TEXT NOT NULL,
             album TEXT NOT NULL,
             duration_secs REAL NOT NULL,
             sample_rate INTEGER NOT NULL,
             bit_depth INTEGER NOT NULL,
             channels INTEGER NOT NULL,
             bit_rate_kbps INTEGER,
             replay_gain_db REAL,
             replay_gain_peak REAL,
             replay_gain_album_db REAL,
             replay_gain_album_peak REAL,
             unsynced_lyrics TEXT,
             genre TEXT,
             year INTEGER,
             date TEXT,
             key_sig TEXT,
             bpm INTEGER,
             missing_since INTEGER,
             mtime_secs INTEGER,
             file_size INTEGER,
             artists_json TEXT
         );
         CREATE INDEX IF NOT EXISTS idx_tracks_position ON tracks(position);
         CREATE INDEX IF NOT EXISTS idx_tracks_id ON tracks(id);
         CREATE TABLE IF NOT EXISTS lyrics_romanization_cache (
             cache_key TEXT PRIMARY KEY,
             payload_json TEXT NOT NULL,
             updated_at INTEGER NOT NULL
         );
         DELETE FROM lyrics_romanization_cache WHERE cache_key NOT LIKE 'v2:%';
         CREATE TABLE IF NOT EXISTS album_palette_cache (
             album_key TEXT PRIMARY KEY,
             stops_json TEXT NOT NULL,
             updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS artist_split_cache (
             cache_key TEXT PRIMARY KEY,
             payload_json TEXT NOT NULL,
             updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS artist_image_cache (
             artist_key TEXT PRIMARY KEY,
             artist_name TEXT NOT NULL,
             file_path TEXT,
             source TEXT,
             status TEXT NOT NULL,
             checked_at INTEGER NOT NULL,
             retry_after INTEGER NOT NULL,
             failure_count INTEGER NOT NULL DEFAULT 0
         );
         CREATE TABLE IF NOT EXISTS track_curated_tags (
             track_key TEXT PRIMARY KEY,
             genres_json TEXT NOT NULL DEFAULT '[]',
             moods_json TEXT NOT NULL DEFAULT '[]',
             activities_json TEXT NOT NULL DEFAULT '[]',
             language TEXT,
             vocal_type TEXT,
             track_version TEXT,
             aliases_json TEXT NOT NULL DEFAULT '[]',
             energy INTEGER,
             corrected_bpm INTEGER,
             corrected_key TEXT,
             vibe_summary TEXT NOT NULL DEFAULT '',
             confidence TEXT NOT NULL DEFAULT 'medium',
             source TEXT NOT NULL DEFAULT 'ai_batch',
             updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS tracks_fts_map (
             track_key TEXT PRIMARY KEY,
             fts_rowid INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS track_order_history (
             path_key TEXT PRIMARY KEY,
             order_pos INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS track_analysis_cache (
             path_key TEXT PRIMARY KEY,
             mtime_secs INTEGER,
             file_size INTEGER,
             bpm INTEGER,
             key_sig TEXT,
             replay_gain_db REAL,
             replay_gain_peak REAL,
             replay_gain_album_db REAL,
             replay_gain_album_peak REAL,
             updated_at INTEGER NOT NULL
         );
         CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
             track_key UNINDEXED,
             title,
             artist,
             album,
             aliases,
             genres,
             moods,
             activities,
             vibe_summary,
             tokenize = 'unicode61 remove_diacritics 2'
         );",
    )
    .map_err(|e| e.to_string())?;

    for alter_sql in [
        "ALTER TABLE tracks ADD COLUMN mtime_secs INTEGER",
        "ALTER TABLE tracks ADD COLUMN file_size INTEGER",
        "ALTER TABLE tracks ADD COLUMN artists_json TEXT",
    ] {
        if let Err(e) = conn.execute(alter_sql, []) {
            let msg = e.to_string().to_lowercase();
            if !msg.contains("duplicate column name") {
                return Err(e.to_string());
            }
        }
    }

    // One-time seed of persistent track order history from existing tracks table.
    let history_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM track_order_history", [], |r| r.get(0))
        .unwrap_or(0);
    if history_count == 0 {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO track_order_history (path_key, order_pos)
             SELECT LOWER(REPLACE(path, '\\', '/')), position
             FROM tracks
             ORDER BY position ASC",
            [],
        );
    }

    // One-time seed of persistent analysis cache (BPM, Key, ReplayGain) from existing tracks table.
    let analysis_cache_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM track_analysis_cache", [], |r| r.get(0))
        .unwrap_or(0);
    if analysis_cache_count == 0 {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let _ = conn.execute(
            "INSERT OR IGNORE INTO track_analysis_cache (
                 path_key, mtime_secs, file_size, bpm, key_sig,
                 replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak, updated_at
             )
             SELECT LOWER(REPLACE(path, '\\', '/')), mtime_secs, file_size, bpm, key_sig,
                    replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak, ?1
             FROM tracks
             WHERE bpm IS NOT NULL
                OR key_sig IS NOT NULL
                OR replay_gain_db IS NOT NULL
                OR replay_gain_album_db IS NOT NULL",
            params![now],
        );
    }

    // Reclaim stale freelist pages left by folder swaps or large re-scans (> 2 MB wasted and >= 20% of DB).
    let page_size: i64 = conn
        .query_row("PRAGMA page_size", [], |r| r.get(0))
        .unwrap_or(4096);
    let page_count: i64 = conn
        .query_row("PRAGMA page_count", [], |r| r.get(0))
        .unwrap_or(0);
    let freelist_count: i64 = conn
        .query_row("PRAGMA freelist_count", [], |r| r.get(0))
        .unwrap_or(0);
    if freelist_count * page_size > 2 * 1024 * 1024 && freelist_count * 5 >= page_count {
        let _ = conn.execute_batch("VACUUM;");
    }

    Ok(conn)
}

pub fn with_connection<F, T>(app_data_path: &Path, f: F) -> Result<T, String>
where
    F: FnOnce(&mut Connection) -> Result<T, String>,
{
    let cell = DB_CONN.get_or_init(|| Mutex::new(None));
    let mut guard = cell
        .lock()
        .map_err(|_| "Failed to acquire library_db connection lock".to_string())?;

    let needs_reopen = match guard.as_ref() {
        Some((cached_path, _)) => cached_path != app_data_path,
        None => true,
    };

    if needs_reopen {
        *guard = None;
        let conn = open_connection(app_data_path)?;
        LEGACY_MIGRATION_CHECKED.store(false, Ordering::SeqCst);
        *guard = Some((app_data_path.to_path_buf(), conn));
    }

    let (_, conn) = guard
        .as_mut()
        .ok_or_else(|| "library_db connection unavailable".to_string())?;
    f(conn)
}

pub fn checkpoint_wal(app_data_path: &Path) {
    let cell = DB_CONN.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = cell.lock() {
        if let Some((cached_path, conn)) = guard.as_mut() {
            if cached_path == app_data_path {
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                return;
            }
        }
    }
    if app_data_path.join(DB_FILE_NAME).exists() {
        let _ = with_connection(app_data_path, |conn| {
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|e| e.to_string())
        });
    }
}

fn row_to_track(row: &Row<'_>) -> rusqlite::Result<TrackMetadata> {
    let bit_rate_kbps: Option<i64> = row.get(9)?;
    let replay_gain_db: Option<f64> = row.get(10)?;
    let replay_gain_peak: Option<f64> = row.get(11)?;
    let replay_gain_album_db: Option<f64> = row.get(12)?;
    let replay_gain_album_peak: Option<f64> = row.get(13)?;
    let year: Option<i64> = row.get(16)?;
    let bpm: Option<i64> = row.get(19)?;
    let missing_since: Option<i64> = row.get(20)?;
    let artists_json: Option<String> = row.get(21)?;
    let artists: Option<Vec<String>> = artists_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
        .filter(|v| !v.is_empty());

    Ok(TrackMetadata {
        id: row.get(0)?,
        path: row.get(1)?,
        title: row.get(2)?,
        artist: row.get(3)?,
        artists,
        album: row.get(4)?,
        duration_secs: row.get(5)?,
        sample_rate: row.get::<_, i64>(6)? as u32,
        bit_depth: row.get::<_, i64>(7)? as u32,
        channels: row.get::<_, i64>(8)? as u16,
        bit_rate_kbps: bit_rate_kbps.map(|v| v as u32),
        replay_gain_db: replay_gain_db.map(|v| v as f32),
        replay_gain_peak: replay_gain_peak.map(|v| v as f32),
        replay_gain_album_db: replay_gain_album_db.map(|v| v as f32),
        replay_gain_album_peak: replay_gain_album_peak.map(|v| v as f32),
        embedded_art_base64: None,
        unsynced_lyrics: row.get(14)?,
        genre: row.get(15)?,
        year: year.map(|v| v as u32),
        date: row.get(17)?,
        key: row.get(18)?,
        bpm: bpm.map(|v| v as u32),
        missing_since: missing_since.map(|v| v as u64),
    })
}

fn load_track_fingerprints_tx(
    conn: &Connection,
) -> Result<HashMap<String, (Option<i64>, Option<i64>)>, String> {
    let mut stmt = conn
        .prepare_cached("SELECT path, mtime_secs, file_size FROM tracks")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (r.get::<_, Option<i64>>(1)?, r.get::<_, Option<i64>>(2)?),
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    for r in rows {
        let (path, fp) = r.map_err(|e| e.to_string())?;
        map.insert(path, fp);
    }
    Ok(map)
}

pub fn load_track_fingerprints(
    app_data_path: &Path,
) -> Result<HashMap<String, (Option<i64>, Option<i64>)>, String> {
    with_connection(app_data_path, |conn| load_track_fingerprints_tx(conn))
}

pub fn normalize_order_key(path: &str) -> String {
    path.replace('\\', "/").to_lowercase()
}

fn load_track_order_map_tx(conn: &Connection) -> Result<HashMap<String, i64>, String> {
    let mut stmt = conn
        .prepare_cached("SELECT path_key, order_pos FROM track_order_history")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    for r in rows {
        let (key, pos) = r.map_err(|e| e.to_string())?;
        map.insert(key, pos);
    }
    Ok(map)
}

fn file_creation_sort_key(path: &str) -> (u64, u64) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (u64::MAX, u64::MAX);
    };
    let created = meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(u64::MAX);
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(u64::MAX);
    (created, modified)
}

/// Sorts `tracks` in place so any previously seen track restores its original
/// persistent `order_pos` from `track_order_history`, while newly seen tracks
/// are appended deterministically after all known tracks (by file creation
/// time, then modified time, then normalized path).
pub fn apply_preserved_track_order(
    app_data_path: &Path,
    tracks: &mut [TrackMetadata],
) -> Result<(), String> {
    if tracks.len() <= 1 {
        return Ok(());
    }
    let order_map = with_connection(app_data_path, |conn| load_track_order_map_tx(conn))?;

    // Cache file timestamps only for unseen tracks to avoid unnecessary syscalls.
    let mut unseen_times: HashMap<String, (u64, u64)> = HashMap::new();
    for t in tracks.iter() {
        let key = normalize_order_key(&t.path);
        if !order_map.contains_key(&key) {
            unseen_times
                .entry(key)
                .or_insert_with(|| file_creation_sort_key(&t.path));
        }
    }

    tracks.sort_by(|a, b| {
        let ka = normalize_order_key(&a.path);
        let kb = normalize_order_key(&b.path);
        match (order_map.get(&ka), order_map.get(&kb)) {
            (Some(pa), Some(pb)) => pa.cmp(pb).then_with(|| ka.cmp(&kb)),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => {
                let ta = unseen_times.get(&ka).copied().unwrap_or((u64::MAX, u64::MAX));
                let tb = unseen_times.get(&kb).copied().unwrap_or((u64::MAX, u64::MAX));
                ta.cmp(&tb).then_with(|| ka.cmp(&kb))
            }
        }
    });
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct StaleCacheCounts {
    pub analysis: usize,
    pub order: usize,
}

#[derive(Debug, Clone)]
struct CachedTrackAnalysis {
    mtime_secs: Option<i64>,
    file_size: Option<i64>,
    bpm: Option<u32>,
    key_sig: Option<String>,
    replay_gain_db: Option<f32>,
    replay_gain_peak: Option<f32>,
    replay_gain_album_db: Option<f32>,
    replay_gain_album_peak: Option<f32>,
}

/// Hydrates missing BPM, Key, and ReplayGain fields on freshly scanned tracks
/// from `track_analysis_cache` whenever the file fingerprint still matches.
pub fn hydrate_cached_analysis(
    app_data_path: &Path,
    tracks: &mut [TrackMetadata],
    fingerprints: &HashMap<String, (Option<i64>, Option<i64>)>,
) -> Result<usize, String> {
    if tracks.is_empty() {
        return Ok(0);
    }
    let cache_map: HashMap<String, CachedTrackAnalysis> = with_connection(app_data_path, |conn| {
        let mut stmt = conn
            .prepare_cached(
                "SELECT path_key, mtime_secs, file_size, bpm, key_sig,
                        replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak
                 FROM track_analysis_cache",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    CachedTrackAnalysis {
                        mtime_secs: r.get::<_, Option<i64>>(1)?,
                        file_size: r.get::<_, Option<i64>>(2)?,
                        bpm: r.get::<_, Option<i64>>(3)?.map(|v| v as u32),
                        key_sig: r.get::<_, Option<String>>(4)?,
                        replay_gain_db: r.get::<_, Option<f64>>(5)?.map(|v| v as f32),
                        replay_gain_peak: r.get::<_, Option<f64>>(6)?.map(|v| v as f32),
                        replay_gain_album_db: r.get::<_, Option<f64>>(7)?.map(|v| v as f32),
                        replay_gain_album_peak: r.get::<_, Option<f64>>(8)?.map(|v| v as f32),
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut map = HashMap::new();
        for r in rows {
            let (k, v) = r.map_err(|e| e.to_string())?;
            map.insert(k, v);
        }
        Ok(map)
    })?;

    if cache_map.is_empty() {
        return Ok(0);
    }

    let mut hydrated = 0usize;
    for t in tracks.iter_mut() {
        let key = normalize_order_key(&t.path);
        let Some(cached) = cache_map.get(&key) else {
            continue;
        };

        // If both cached and current fingerprints are known and differ, the file changed on disk.
        if let Some(&(cur_m, cur_s)) = fingerprints.get(&t.path) {
            if let (Some(cm), Some(cs), Some(dm), Some(ds)) =
                (cached.mtime_secs, cached.file_size, cur_m, cur_s)
            {
                if cm != dm || cs != ds {
                    continue;
                }
            }
        }

        let mut changed = false;
        if t.bpm.is_none() && cached.bpm.is_some() {
            t.bpm = cached.bpm;
            changed = true;
        }
        if t.key.is_none() && cached.key_sig.is_some() {
            t.key = cached.key_sig.clone();
            changed = true;
        }
        let rg_missing_or_zero = t.replay_gain_db.map(|v| v.abs() < 0.001).unwrap_or(true);
        if rg_missing_or_zero {
            if let Some(cg) = cached.replay_gain_db {
                if cg.abs() >= 0.001 || t.replay_gain_db.is_none() {
                    t.replay_gain_db = Some(cg);
                    if t.replay_gain_peak.is_none() {
                        t.replay_gain_peak = cached.replay_gain_peak;
                    }
                    changed = true;
                }
            }
        }
        if t.replay_gain_album_db.is_none() && cached.replay_gain_album_db.is_some() {
            t.replay_gain_album_db = cached.replay_gain_album_db;
            if t.replay_gain_album_peak.is_none() {
                t.replay_gain_album_peak = cached.replay_gain_album_peak;
            }
            changed = true;
        }
        if changed {
            hydrated += 1;
        }
    }

    Ok(hydrated)
}

pub fn get_stale_library_cache_counts(app_data_path: &Path) -> Result<StaleCacheCounts, String> {
    with_connection(app_data_path, |conn| {
        let analysis: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM track_analysis_cache
                 WHERE path_key NOT IN (SELECT LOWER(REPLACE(path, '\\', '/')) FROM tracks)",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let order: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM track_order_history
                 WHERE path_key NOT IN (SELECT LOWER(REPLACE(path, '\\', '/')) FROM tracks)",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(StaleCacheCounts {
            analysis: analysis.max(0) as usize,
            order: order.max(0) as usize,
        })
    })
}

pub fn prune_stale_library_cache(app_data_path: &Path) -> Result<StaleCacheCounts, String> {
    with_connection(app_data_path, |conn| {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let removed_analysis = tx
            .execute(
                "DELETE FROM track_analysis_cache
                 WHERE path_key NOT IN (SELECT LOWER(REPLACE(path, '\\', '/')) FROM tracks)",
                [],
            )
            .map_err(|e| e.to_string())?;
        let removed_order = tx
            .execute(
                "DELETE FROM track_order_history
                 WHERE path_key NOT IN (SELECT LOWER(REPLACE(path, '\\', '/')) FROM tracks)",
                [],
            )
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(StaleCacheCounts {
            analysis: removed_analysis,
            order: removed_order,
        })
    })
}

fn insert_tracks_tx(
    conn: &mut Connection,
    tracks: &[TrackMetadata],
    fingerprints_override: Option<&HashMap<String, (Option<i64>, Option<i64>)>>,
) -> Result<(), String> {
    let existing_fps = load_track_fingerprints_tx(conn).unwrap_or_default();
    let curated_map = load_all_curated_tags_map(conn).unwrap_or_default();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut next_order_pos: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(order_pos), -1) + 1 FROM track_order_history",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let mut existing_order_keys: HashSet<String> = {
        let mut stmt = tx
            .prepare_cached("SELECT path_key FROM track_order_history")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut set = HashSet::new();
        for r in rows {
            set.insert(r.map_err(|e| e.to_string())?);
        }
        set
    };
    tx.execute("DELETE FROM tracks", []).map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM tracks_fts", []).map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM tracks_fts_map", []).map_err(|e| e.to_string())?;
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    {
        let mut order_stmt = tx
            .prepare_cached(
                "INSERT OR IGNORE INTO track_order_history (path_key, order_pos) VALUES (?1, ?2)",
            )
            .map_err(|e| e.to_string())?;
        let mut analysis_cache_stmt = tx
            .prepare_cached(
                "INSERT INTO track_analysis_cache (
                    path_key, mtime_secs, file_size, bpm, key_sig,
                    replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                ON CONFLICT(path_key) DO UPDATE SET
                    mtime_secs = COALESCE(excluded.mtime_secs, track_analysis_cache.mtime_secs),
                    file_size = COALESCE(excluded.file_size, track_analysis_cache.file_size),
                    bpm = COALESCE(excluded.bpm, track_analysis_cache.bpm),
                    key_sig = COALESCE(excluded.key_sig, track_analysis_cache.key_sig),
                    replay_gain_db = COALESCE(excluded.replay_gain_db, track_analysis_cache.replay_gain_db),
                    replay_gain_peak = COALESCE(excluded.replay_gain_peak, track_analysis_cache.replay_gain_peak),
                    replay_gain_album_db = COALESCE(excluded.replay_gain_album_db, track_analysis_cache.replay_gain_album_db),
                    replay_gain_album_peak = COALESCE(excluded.replay_gain_album_peak, track_analysis_cache.replay_gain_album_peak),
                    updated_at = excluded.updated_at",
            )
            .map_err(|e| e.to_string())?;
        let mut stmt = tx
            .prepare_cached(
                "INSERT OR REPLACE INTO tracks (
                    position, id, path, title, artist, album,
                    duration_secs, sample_rate, bit_depth, channels, bit_rate_kbps,
                    replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak,
                    unsynced_lyrics, genre, year, date, key_sig, bpm, missing_since,
                    mtime_secs, file_size, artists_json
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
            )
            .map_err(|e| e.to_string())?;
        let mut fts_stmt = tx
            .prepare_cached(
                "INSERT INTO tracks_fts (
                    track_key, title, artist, album, aliases, genres, moods, activities, vibe_summary
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )
            .map_err(|e| e.to_string())?;
        let mut map_stmt = tx
            .prepare_cached(
                "INSERT OR REPLACE INTO tracks_fts_map (track_key, fts_rowid) VALUES (?1, ?2)",
            )
            .map_err(|e| e.to_string())?;
        let mut seen_fts_keys = HashSet::with_capacity(tracks.len());

        for (idx, t) in tracks.iter().enumerate() {
            let order_key = normalize_order_key(&t.path);
            if existing_order_keys.insert(order_key.clone()) {
                order_stmt
                    .execute(params![order_key, next_order_pos])
                    .map_err(|e| e.to_string())?;
                next_order_pos += 1;
            }

            let (mtime_secs, file_size) = fingerprints_override
                .and_then(|m| m.get(&t.path).copied())
                .or_else(|| existing_fps.get(&t.path).copied())
                .unwrap_or((None, None));
            if t.bpm.is_some()
                || t.key.is_some()
                || t.replay_gain_db.is_some()
                || t.replay_gain_album_db.is_some()
            {
                analysis_cache_stmt
                    .execute(params![
                        order_key,
                        mtime_secs,
                        file_size,
                        t.bpm.map(|v| v as i64),
                        t.key,
                        t.replay_gain_db.map(|v| v as f64),
                        t.replay_gain_peak.map(|v| v as f64),
                        t.replay_gain_album_db.map(|v| v as f64),
                        t.replay_gain_album_peak.map(|v| v as f64),
                        now_secs,
                    ])
                    .map_err(|e| e.to_string())?;
            }
            let artists_json = t
                .artists
                .as_ref()
                .filter(|v| !v.is_empty())
                .and_then(|v| serde_json::to_string(v).ok());

            stmt.execute(params![
                idx as i64,
                t.id,
                t.path,
                t.title,
                t.artist,
                t.album,
                t.duration_secs,
                t.sample_rate as i64,
                t.bit_depth as i64,
                t.channels as i64,
                t.bit_rate_kbps.map(|v| v as i64),
                t.replay_gain_db.map(|v| v as f64),
                t.replay_gain_peak.map(|v| v as f64),
                t.replay_gain_album_db.map(|v| v as f64),
                t.replay_gain_album_peak.map(|v| v as f64),
                t.unsynced_lyrics,
                t.genre,
                t.year.map(|v| v as i64),
                t.date,
                t.key,
                t.bpm.map(|v| v as i64),
                t.missing_since.map(|v| v as i64),
                mtime_secs,
                file_size,
                artists_json,
            ])
            .map_err(|e| e.to_string())?;

            let track_key = compute_track_key(&t.artist, &t.title, t.duration_secs);
            if seen_fts_keys.insert(track_key.clone()) {
                let curated = lookup_curated_tags_in_map(&curated_map, &track_key);
                let (aliases, genres, moods, activities, vibe_summary) = if let Some(c) = curated {
                    let genre_text = if c.genres.is_empty() {
                        t.genre.clone().unwrap_or_default()
                    } else {
                        c.genres.join(" ")
                    };
                    (
                        c.aliases.join(" "),
                        genre_text,
                        c.moods.join(" "),
                        c.activities.join(" "),
                        c.vibe_summary.clone(),
                    )
                } else {
                    (
                        String::new(),
                        t.genre.clone().unwrap_or_default(),
                        String::new(),
                        String::new(),
                        String::new(),
                    )
                };

                fts_stmt
                    .execute(params![
                        track_key,
                        t.title,
                        t.artist,
                        t.album,
                        aliases,
                        genres,
                        moods,
                        activities,
                        vibe_summary,
                    ])
                    .map_err(|e| e.to_string())?;
                let rowid = tx.last_insert_rowid();
                map_stmt
                    .execute(params![track_key, rowid])
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn migrate_legacy_json_if_needed(conn: &mut Connection, app_data_path: &Path) -> Result<(), String> {
    let legacy_path = app_data_path.join(LEGACY_JSON_NAME);
    if !legacy_path.exists() {
        return Ok(());
    }

    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if count > 0 {
        return Ok(());
    }

    let json = std::fs::read_to_string(&legacy_path).map_err(|e| e.to_string())?;
    let tracks: Vec<TrackMetadata> = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    if !tracks.is_empty() {
        insert_tracks_tx(conn, &tracks, None)?;
    }

    let migrated_path = app_data_path.join("library.json.migrated");
    let _ = std::fs::rename(&legacy_path, migrated_path);
    Ok(())
}

fn ensure_legacy_migrated(conn: &mut Connection, app_data_path: &Path) -> Result<(), String> {
    if LEGACY_MIGRATION_CHECKED.load(Ordering::Acquire) {
        return Ok(());
    }
    migrate_legacy_json_if_needed(conn, app_data_path)?;
    LEGACY_MIGRATION_CHECKED.store(true, Ordering::Release);
    Ok(())
}

pub fn save_all_tracks(app_data_path: &Path, tracks: &[TrackMetadata]) -> Result<(), String> {
    with_connection(app_data_path, |conn| insert_tracks_tx(conn, tracks, None))
}

pub fn save_all_tracks_with_fingerprints(
    app_data_path: &Path,
    tracks: &[TrackMetadata],
    fingerprints: &HashMap<String, (Option<i64>, Option<i64>)>,
) -> Result<(), String> {
    with_connection(app_data_path, |conn| {
        insert_tracks_tx(conn, tracks, Some(fingerprints))
    })
}

pub fn load_all_tracks(app_data_path: &Path) -> Result<Vec<TrackMetadata>, String> {
    with_connection(app_data_path, |conn| {
        ensure_legacy_migrated(conn, app_data_path)?;

        let mut stmt = conn
            .prepare_cached(
                "SELECT id, path, title, artist, album,
                        duration_secs, sample_rate, bit_depth, channels, bit_rate_kbps,
                        replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak,
                        unsynced_lyrics, genre, year, date, key_sig, bpm, missing_since, artists_json
                 FROM tracks
                 ORDER BY position ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], row_to_track)
            .map_err(|e| e.to_string())?;

        let mut tracks = Vec::new();
        for r in rows {
            tracks.push(r.map_err(|e| e.to_string())?);
        }
        Ok(tracks)
    })
}

pub fn load_tracks_chunk(
    app_data_path: &Path,
    chunk_index: usize,
    chunk_size: usize,
) -> Result<LibraryChunkResponse, String> {
    with_connection(app_data_path, |conn| {
        ensure_legacy_migrated(conn, app_data_path)?;

        let total_tracks: usize = conn
            .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())? as usize;

        if total_tracks == 0 {
            return Ok(LibraryChunkResponse {
                tracks: Vec::new(),
                chunk_index: 0,
                total_chunks: 0,
                total_tracks: 0,
                is_last: true,
            });
        }

        let effective_chunk_size = chunk_size.max(1);
        let total_chunks = (total_tracks + effective_chunk_size - 1) / effective_chunk_size;
        let start_position = chunk_index * effective_chunk_size;

        let mut stmt = conn
            .prepare_cached(
                "SELECT id, path, title, artist, album,
                        duration_secs, sample_rate, bit_depth, channels, bit_rate_kbps,
                        replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak,
                        unsynced_lyrics, genre, year, date, key_sig, bpm, missing_since, artists_json
                 FROM tracks
                 WHERE position >= ?1
                 ORDER BY position ASC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(
                params![start_position as i64, effective_chunk_size as i64],
                row_to_track,
            )
            .map_err(|e| e.to_string())?;

        let mut chunk_tracks = Vec::new();
        for r in rows {
            chunk_tracks.push(r.map_err(|e| e.to_string())?);
        }

        Ok(LibraryChunkResponse {
            tracks: chunk_tracks,
            chunk_index,
            total_chunks,
            total_tracks,
            is_last: chunk_index + 1 >= total_chunks,
        })
    })
}

pub fn update_track_lyrics(app_data_path: &Path, path: &str, lyrics: &str) -> Result<bool, String> {
    with_connection(app_data_path, |conn| {
        let updated = conn
            .execute(
                "UPDATE tracks SET unsynced_lyrics = ?1 WHERE path = ?2",
                params![lyrics, path],
            )
            .map_err(|e| e.to_string())?;
        Ok(updated > 0)
    })
}

pub fn update_replaygain_batch(
    app_data_path: &Path,
    results: &[crate::loudness::TrackLoudnessResult],
) -> Result<(), String> {
    if results.is_empty() {
        return Ok(());
    }
    with_connection(app_data_path, |conn| {
        ensure_legacy_migrated(conn, app_data_path)?;
        let now_secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare_cached("UPDATE tracks SET replay_gain_db = ?1, replay_gain_peak = ?2 WHERE path = ?3")
                .map_err(|e| e.to_string())?;
            let mut cache_stmt = tx
                .prepare_cached(
                    "INSERT INTO track_analysis_cache (
                        path_key, mtime_secs, file_size, replay_gain_db, replay_gain_peak, updated_at
                    )
                    SELECT ?1, t.mtime_secs, t.file_size, ?2, ?3, ?4
                    FROM (SELECT 1) AS dummy
                    LEFT JOIN tracks t ON t.path = ?5
                    ON CONFLICT(path_key) DO UPDATE SET
                        mtime_secs = COALESCE(excluded.mtime_secs, track_analysis_cache.mtime_secs),
                        file_size = COALESCE(excluded.file_size, track_analysis_cache.file_size),
                        replay_gain_db = COALESCE(excluded.replay_gain_db, track_analysis_cache.replay_gain_db),
                        replay_gain_peak = COALESCE(excluded.replay_gain_peak, track_analysis_cache.replay_gain_peak),
                        updated_at = excluded.updated_at",
                )
                .map_err(|e| e.to_string())?;
            for r in results {
                if r.replay_gain_db.is_some() {
                    stmt.execute(params![
                        r.replay_gain_db.map(|v| v as f64),
                        r.replay_gain_peak.map(|v| v as f64),
                        r.path,
                    ])
                    .map_err(|e| e.to_string())?;
                    cache_stmt
                        .execute(params![
                            normalize_order_key(&r.path),
                            r.replay_gain_db.map(|v| v as f64),
                            r.replay_gain_peak.map(|v| v as f64),
                            now_secs,
                            r.path,
                        ])
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn update_track_audio_analysis_batch(
    app_data_path: &Path,
    updates: &[(String, Option<u32>, Option<String>)],
) -> Result<usize, String> {
    if updates.is_empty() {
        return Ok(0);
    }
    with_connection(app_data_path, |conn| {
        let now_secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated_rows = 0usize;
        {
            let mut stmt = tx
                .prepare_cached(
                    "UPDATE tracks
                     SET bpm = COALESCE(?1, bpm),
                         key_sig = COALESCE(?2, key_sig)
                     WHERE path = ?3",
                )
                .map_err(|e| e.to_string())?;
            let mut cache_stmt = tx
                .prepare_cached(
                    "INSERT INTO track_analysis_cache (
                        path_key, mtime_secs, file_size, bpm, key_sig, updated_at
                    )
                    SELECT ?1, t.mtime_secs, t.file_size, ?2, ?3, ?4
                    FROM (SELECT 1) AS dummy
                    LEFT JOIN tracks t ON t.path = ?5
                    ON CONFLICT(path_key) DO UPDATE SET
                        mtime_secs = COALESCE(excluded.mtime_secs, track_analysis_cache.mtime_secs),
                        file_size = COALESCE(excluded.file_size, track_analysis_cache.file_size),
                        bpm = COALESCE(excluded.bpm, track_analysis_cache.bpm),
                        key_sig = COALESCE(excluded.key_sig, track_analysis_cache.key_sig),
                        updated_at = excluded.updated_at",
                )
                .map_err(|e| e.to_string())?;
            for (path, bpm, key) in updates {
                if bpm.is_none() && key.is_none() {
                    continue;
                }
                let changed = stmt
                    .execute(params![
                        bpm.map(|v| v as i64),
                        key.as_deref(),
                        path.as_str(),
                    ])
                    .map_err(|e| e.to_string())?;
                cache_stmt
                    .execute(params![
                        normalize_order_key(path),
                        bpm.map(|v| v as i64),
                        key.as_deref(),
                        now_secs,
                        path.as_str(),
                    ])
                    .map_err(|e| e.to_string())?;
                updated_rows += changed;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated_rows)
    })
}

pub fn clear_track_audio_analysis(app_data_path: &Path) -> Result<(), String> {
    with_connection(app_data_path, |conn| {
        conn.execute("UPDATE tracks SET bpm = NULL, key_sig = NULL", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn get_romanized_lyrics(app_data_path: &Path, cache_key: &str) -> Result<Option<String>, String> {
    with_connection(app_data_path, |conn| {
        match conn.query_row(
            "SELECT payload_json FROM lyrics_romanization_cache WHERE cache_key = ?1",
            params![cache_key],
            |r| r.get::<_, String>(0),
        ) {
            Ok(json) => Ok(Some(json)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    })
}

pub fn save_romanized_lyrics(app_data_path: &Path, cache_key: &str, payload_json: &str) -> Result<(), String> {
    with_connection(app_data_path, |conn| {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT OR REPLACE INTO lyrics_romanization_cache (cache_key, payload_json, updated_at) VALUES (?1, ?2, ?3)",
            params![cache_key, payload_json, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn get_album_palette(app_data_path: &Path, album_key: &str) -> Result<Option<String>, String> {
    with_connection(app_data_path, |conn| {
        match conn.query_row(
            "SELECT stops_json FROM album_palette_cache WHERE album_key = ?1",
            params![album_key],
            |r| r.get::<_, String>(0),
        ) {
            Ok(json) => Ok(Some(json)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    })
}

pub fn save_album_palette(app_data_path: &Path, album_key: &str, stops_json: &str) -> Result<(), String> {
    with_connection(app_data_path, |conn| {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT OR REPLACE INTO album_palette_cache (album_key, stops_json, updated_at) VALUES (?1, ?2, ?3)",
            params![album_key, stops_json, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn get_artist_split_cache(app_data_path: &Path) -> Result<Option<String>, String> {
    with_connection(app_data_path, |conn| {
        match conn.query_row(
            "SELECT payload_json FROM artist_split_cache WHERE cache_key = 'global'",
            [],
            |r| r.get::<_, String>(0),
        ) {
            Ok(json) => Ok(Some(json)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    })
}

pub fn save_artist_split_cache(app_data_path: &Path, payload_json: &str) -> Result<(), String> {
    with_connection(app_data_path, |conn| {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT OR REPLACE INTO artist_split_cache (cache_key, payload_json, updated_at) VALUES ('global', ?1, ?2)",
            params![payload_json, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[derive(Debug, Clone)]
pub struct ArtistImageCacheRecord {
    pub artist_key: String,
    pub artist_name: String,
    pub file_path: Option<String>,
    pub source: Option<String>,
    pub status: String,
    pub checked_at: i64,
    pub retry_after: i64,
    pub failure_count: u32,
}

pub fn get_artist_image_record(
    app_data_path: &Path,
    artist_key: &str,
) -> Result<Option<ArtistImageCacheRecord>, String> {
    with_connection(app_data_path, |conn| {
        match conn.query_row(
            "SELECT artist_key, artist_name, file_path, source, status, checked_at, retry_after, failure_count
             FROM artist_image_cache WHERE artist_key = ?1",
            params![artist_key],
            |r| {
                let fail_i64: i64 = r.get(7)?;
                Ok(ArtistImageCacheRecord {
                    artist_key: r.get(0)?,
                    artist_name: r.get(1)?,
                    file_path: r.get(2)?,
                    source: r.get(3)?,
                    status: r.get(4)?,
                    checked_at: r.get(5)?,
                    retry_after: r.get(6)?,
                    failure_count: fail_i64.max(0) as u32,
                })
            },
        ) {
            Ok(rec) => Ok(Some(rec)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    })
}

pub fn upsert_artist_image_record(
    app_data_path: &Path,
    rec: &ArtistImageCacheRecord,
) -> Result<(), String> {
    with_connection(app_data_path, |conn| {
        conn.execute(
            "INSERT OR REPLACE INTO artist_image_cache
             (artist_key, artist_name, file_path, source, status, checked_at, retry_after, failure_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                rec.artist_key,
                rec.artist_name,
                rec.file_path,
                rec.source,
                rec.status,
                rec.checked_at,
                rec.retry_after,
                rec.failure_count as i64,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn clear_artist_image_records(app_data_path: &Path) -> Result<(), String> {
    with_connection(app_data_path, |conn| {
        conn.execute("DELETE FROM artist_image_cache", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn search_tracks_by_lyrics(app_data_path: &Path, query: &str) -> Result<Vec<String>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    with_connection(app_data_path, |conn| {
        let pattern = format!("%{}%", q);
        let mut stmt = conn
            .prepare_cached("SELECT id FROM tracks WHERE unsynced_lyrics IS NOT NULL AND unsynced_lyrics LIKE ?1 COLLATE NOCASE")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![pattern], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut ids = Vec::new();
        for r in rows {
            ids.push(r.map_err(|e| e.to_string())?);
        }
        Ok(ids)
    })
}

fn escape_like_pattern(q: &str) -> String {
    let mut out = String::with_capacity(q.len() + 4);
    out.push('%');
    for ch in q.chars() {
        match ch {
            '%' | '_' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out.push('%');
    out
}

fn matches_lyrics_types(lyrics: &str, types: &[String], match_mode: Option<&str>) -> bool {
    let has_synced = lyrics.contains('[')
        && lyrics.lines().any(|l| {
            let trimmed = l.trim_start();
            trimmed.starts_with('[')
                && trimmed
                    .chars()
                    .skip(1)
                    .take(2)
                    .all(|c| c.is_ascii_digit())
        });
    let has_word_sync = lyrics.contains('<')
        && lyrics
            .lines()
            .any(|l| l.contains('<') && l.contains('>'));
    let has_translation =
        lyrics.contains(" // ") || lyrics.contains(" / ") || lyrics.contains(" | ");
    let has_unsynced = !lyrics.trim().is_empty() && !has_synced;

    let is_match = |typ: &str| -> bool {
        match typ {
            "translation" => has_translation,
            "wordSynced" => has_word_sync,
            "synced" => has_synced,
            "unsynced" => has_unsynced,
            _ => true,
        }
    };

    let match_all = match_mode.unwrap_or("all") == "all";
    if match_all {
        types.iter().all(|typ| is_match(typ))
    } else {
        types.iter().any(|typ| is_match(typ))
    }
}

pub fn filter_tracks_db(app_data_path: &Path, params: &FilterParams) -> Result<Vec<String>, String> {
    let artist_query = params
        .artist
        .as_ref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let genre_query = params
        .genre
        .as_ref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let key_query = params
        .key
        .as_ref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let text_query = params
        .query
        .as_ref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let mut conditions: Vec<String> = Vec::new();
    let mut sql_params: Vec<SqlValue> = Vec::new();
    let mut push_param = |val: SqlValue| -> String {
        sql_params.push(val);
        format!("?{}", sql_params.len())
    };

    let mut rust_artist: Option<String> = None;
    if let Some(aq) = artist_query {
        if aq.is_ascii() {
            let p = push_param(SqlValue::Text(escape_like_pattern(&aq)));
            conditions.push(format!("LOWER(artist) LIKE {} ESCAPE '\\'", p));
        } else {
            rust_artist = Some(aq);
        }
    }

    let mut rust_genre: Option<String> = None;
    if let Some(gq) = genre_query {
        if gq.is_ascii() {
            let p = push_param(SqlValue::Text(escape_like_pattern(&gq)));
            conditions.push(format!("genre IS NOT NULL AND LOWER(genre) LIKE {} ESCAPE '\\'", p));
        } else {
            rust_genre = Some(gq);
        }
    }

    if let Some(ref dec_list) = params.decades {
        if !dec_list.is_empty() {
            let mut decade_clauses = Vec::new();
            for d in dec_list {
                match d.as_str() {
                    "1970s" => decade_clauses.push("(year BETWEEN 1970 AND 1979)"),
                    "1980s" => decade_clauses.push("(year BETWEEN 1980 AND 1989)"),
                    "1990s" => decade_clauses.push("(year BETWEEN 1990 AND 1999)"),
                    "2000s" => decade_clauses.push("(year BETWEEN 2000 AND 2009)"),
                    "2010s" => decade_clauses.push("(year BETWEEN 2010 AND 2019)"),
                    "2020s" => decade_clauses.push("(year BETWEEN 2020 AND 2029)"),
                    _ => {}
                }
            }
            if decade_clauses.is_empty() {
                return Ok(Vec::new());
            }
            conditions.push(format!("year IS NOT NULL AND ({})", decade_clauses.join(" OR ")));
        }
    }

    if let Some(min_y) = params.min_year {
        let p = push_param(SqlValue::Integer(min_y as i64));
        conditions.push(format!("year IS NOT NULL AND year >= {}", p));
    }
    if let Some(max_y) = params.max_year {
        let p = push_param(SqlValue::Integer(max_y as i64));
        conditions.push(format!("year IS NOT NULL AND year <= {}", p));
    }

    if let Some(min_b) = params.min_bitrate_kbps {
        let p = push_param(SqlValue::Integer(min_b as i64));
        conditions.push(format!("bit_rate_kbps IS NOT NULL AND bit_rate_kbps >= {}", p));
    }
    if let Some(max_b) = params.max_bitrate_kbps {
        let p = push_param(SqlValue::Integer(max_b as i64));
        conditions.push(format!("bit_rate_kbps IS NOT NULL AND bit_rate_kbps <= {}", p));
    }

    if let Some(ref sr_list) = params.sample_rates {
        if !sr_list.is_empty() {
            let placeholders: Vec<String> = sr_list
                .iter()
                .map(|&sr| push_param(SqlValue::Integer(sr as i64)))
                .collect();
            conditions.push(format!("sample_rate IN ({})", placeholders.join(", ")));
        }
    }
    if let Some(sr) = params.sample_rate {
        let p = push_param(SqlValue::Integer(sr as i64));
        conditions.push(format!("sample_rate = {}", p));
    }

    let mut rust_key: Option<String> = None;
    if let Some(kq) = key_query {
        if kq.is_ascii() {
            let p = push_param(SqlValue::Text(escape_like_pattern(&kq)));
            conditions.push(format!("key_sig IS NOT NULL AND LOWER(key_sig) LIKE {} ESCAPE '\\'", p));
        } else {
            rust_key = Some(kq);
        }
    }

    if let Some(min_bpm) = params.min_bpm {
        let p = push_param(SqlValue::Integer(min_bpm as i64));
        conditions.push(format!("bpm IS NOT NULL AND bpm >= {}", p));
    }
    if let Some(max_bpm) = params.max_bpm {
        let p = push_param(SqlValue::Integer(max_bpm as i64));
        conditions.push(format!("bpm IS NOT NULL AND bpm <= {}", p));
    }

    let mut rust_query: Option<String> = None;
    if let Some(tq) = text_query {
        if tq.is_ascii() {
            let p = push_param(SqlValue::Text(escape_like_pattern(&tq)));
            conditions.push(format!(
                "(LOWER(title) LIKE {p} ESCAPE '\\' OR LOWER(artist) LIKE {p} ESCAPE '\\' OR LOWER(album) LIKE {p} ESCAPE '\\' OR (genre IS NOT NULL AND LOWER(genre) LIKE {p} ESCAPE '\\'))"
            ));
        } else {
            rust_query = Some(tq);
        }
    }

    let lyrics_types = params.lyrics_types.as_deref().filter(|v| !v.is_empty());
    let need_lyrics = lyrics_types.is_some();
    let need_text_cols = rust_artist.is_some()
        || rust_genre.is_some()
        || rust_key.is_some()
        || rust_query.is_some();

    let select_cols = match (need_lyrics, need_text_cols) {
        (false, false) => "id",
        (true, false) => "id, unsynced_lyrics",
        (false, true) => "id, title, artist, album, genre, key_sig",
        (true, true) => "id, unsynced_lyrics, title, artist, album, genre, key_sig",
    };

    let where_clause = if conditions.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", conditions.join(" AND "))
    };
    let sql = format!("SELECT {} FROM tracks{} ORDER BY position ASC", select_cols, where_clause);

    with_connection(app_data_path, |conn| {
        ensure_legacy_migrated(conn, app_data_path)?;
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut ids = Vec::new();

        if !need_lyrics && !need_text_cols {
            let rows = stmt
                .query_map(params_from_iter(sql_params.iter()), |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for r in rows {
                ids.push(r.map_err(|e| e.to_string())?);
            }
            return Ok(ids);
        }

        if need_lyrics && !need_text_cols {
            let types = lyrics_types.unwrap();
            let mode = params.lyrics_match_mode.as_deref();
            let rows = stmt
                .query_map(params_from_iter(sql_params.iter()), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (id, lyrics_opt) = r.map_err(|e| e.to_string())?;
                if matches_lyrics_types(lyrics_opt.as_deref().unwrap_or(""), types, mode) {
                    ids.push(id);
                }
            }
            return Ok(ids);
        }

        let rows = stmt
            .query_map(params_from_iter(sql_params.iter()), |r| {
                let id: String = r.get(0)?;
                let mut col_idx = 1;
                let lyrics_opt: Option<String> = if need_lyrics {
                    let v = r.get(col_idx)?;
                    col_idx += 1;
                    v
                } else {
                    None
                };
                let title: String = r.get(col_idx)?;
                let artist: String = r.get(col_idx + 1)?;
                let album: String = r.get(col_idx + 2)?;
                let genre: Option<String> = r.get(col_idx + 3)?;
                let key_sig: Option<String> = r.get(col_idx + 4)?;
                Ok((id, lyrics_opt, title, artist, album, genre, key_sig))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, lyrics_opt, title, artist, album, genre, key_sig) =
                r.map_err(|e| e.to_string())?;

            if let Some(ref aq) = rust_artist {
                if !artist.to_lowercase().contains(aq) {
                    continue;
                }
            }
            if let Some(ref gq) = rust_genre {
                match &genre {
                    Some(g) if g.to_lowercase().contains(gq) => {}
                    _ => continue,
                }
            }
            if let Some(ref kq) = rust_key {
                match &key_sig {
                    Some(k) if k.to_lowercase().contains(kq) => {}
                    _ => continue,
                }
            }
            if let Some(ref tq) = rust_query {
                let in_title = title.to_lowercase().contains(tq);
                let in_artist = artist.to_lowercase().contains(tq);
                let in_album = album.to_lowercase().contains(tq);
                let in_genre = genre
                    .as_ref()
                    .map(|g| g.to_lowercase().contains(tq))
                    .unwrap_or(false);
                if !in_title && !in_artist && !in_album && !in_genre {
                    continue;
                }
            }
            if let Some(types) = lyrics_types {
                if !matches_lyrics_types(
                    lyrics_opt.as_deref().unwrap_or(""),
                    types,
                    params.lyrics_match_mode.as_deref(),
                ) {
                    continue;
                }
            }
            ids.push(id);
        }

        Ok(ids)
    })
}

// ---------------------------------------------------------------------------
// Portable Curated Tags, FTS5 Index, Compact Curation Pagination & Backup
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CuratedTrackTags {
    pub track_key: String,
    #[serde(default)]
    pub genres: Vec<String>,
    #[serde(default)]
    pub moods: Vec<String>,
    #[serde(default)]
    pub activities: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vocal_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_version: Option<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub energy: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrected_bpm: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrected_key: Option<String>,
    #[serde(default)]
    pub vibe_summary: String,
    #[serde(default = "default_curation_confidence")]
    pub confidence: String,
    #[serde(default = "default_curation_source")]
    pub source: String,
    #[serde(default)]
    pub updated_at: i64,
}

fn default_curation_confidence() -> String {
    "medium".to_string()
}

fn default_curation_source() -> String {
    "ai_batch".to_string()
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct UpsertTagsSummary {
    pub updated: usize,
    pub skipped_user_edited: usize,
    pub rejected_keys: Vec<String>,
    pub remaining_uncurated: usize,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CompactCurationTrack {
    pub track_key: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bpm: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integrated_lufs: Option<f32>,
    pub script_hint: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CompactCurationPage {
    pub tracks: Vec<CompactCurationTrack>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_after_track_key: Option<String>,
    pub remaining_uncurated: usize,
    pub total_tracks: usize,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CurationStats {
    pub total_tracks: usize,
    pub curated_tracks: usize,
    pub uncurated_tracks: usize,
    pub user_edited_tracks: usize,
    pub last_backup_at: Option<i64>,
    pub backup_exists: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TaxonomyCount {
    pub tag: String,
    pub count: usize,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct LibraryTaxonomy {
    pub genres: Vec<TaxonomyCount>,
    pub moods: Vec<TaxonomyCount>,
    pub activities: Vec<TaxonomyCount>,
    pub languages: Vec<TaxonomyCount>,
    pub vocal_types: Vec<TaxonomyCount>,
    pub track_versions: Vec<TaxonomyCount>,
    pub total_tracks: usize,
    pub curated_tracks: usize,
    pub uncurated_tracks: usize,
}

fn unix_now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn normalize_key_part(s: &str) -> String {
    let nfc: String = s.nfc().collect();
    nfc.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Rounds duration in seconds to the nearest 2-second bucket (clamped >= 0).
pub fn duration_bucket_2s(duration_secs: f64) -> i64 {
    if !duration_secs.is_finite() || duration_secs <= 0.0 {
        return 0;
    }
    ((duration_secs / 2.0).round() as i64) * 2
}

/// Computes the portable key: Unicode NFC, collapsed whitespace, lowercase
/// `artist|title|round_2s(duration_secs)`.
pub fn compute_track_key(artist: &str, title: &str, duration_secs: f64) -> String {
    format!(
        "{}|{}|{}",
        normalize_key_part(artist),
        normalize_key_part(title),
        duration_bucket_2s(duration_secs)
    )
}

/// Returns candidate keys `[bucket, bucket - 2, bucket + 2]` for VBR jitter lookup.
pub fn track_key_candidates(track_key: &str) -> Vec<String> {
    if let Some((prefix, bucket_str)) = track_key.rsplit_once('|') {
        if let Ok(bucket) = bucket_str.trim().parse::<i64>() {
            let norm_prefix = prefix
                .split('|')
                .map(normalize_key_part)
                .collect::<Vec<_>>()
                .join("|");
            let mut out = Vec::with_capacity(3);
            out.push(format!("{}|{}", norm_prefix, bucket));
            if bucket >= 2 {
                out.push(format!("{}|{}", norm_prefix, bucket - 2));
            }
            out.push(format!("{}|{}", norm_prefix, bucket + 2));
            return out;
        }
    }
    vec![normalize_key_part(track_key)]
}

/// Computes a script hint (`"ko" | "ja" | "zh" | "latin" | "mixed"`) from metadata strings.
pub fn compute_script_hint(artist: &str, title: &str, album: &str) -> String {
    let mut has_ko = false;
    let mut has_kana = false;
    let mut has_han = false;
    let mut has_latin = false;

    for ch in artist.chars().chain(title.chars()).chain(album.chars()) {
        let cp = ch as u32;
        if (0xAC00..=0xD7AF).contains(&cp)
            || (0x1100..=0x11FF).contains(&cp)
            || (0x3130..=0x318F).contains(&cp)
        {
            has_ko = true;
        } else if (0x3040..=0x309F).contains(&cp) || (0x30A0..=0x30FF).contains(&cp) {
            has_kana = true;
        } else if (0x4E00..=0x9FFF).contains(&cp) || (0x3400..=0x4DBF).contains(&cp) {
            has_han = true;
        } else if ch.is_ascii_alphabetic() || (0x00C0..=0x024F).contains(&cp) {
            has_latin = true;
        }
    }

    if has_ko && has_kana {
        "mixed".to_string()
    } else if has_ko {
        "ko".to_string()
    } else if has_kana {
        "ja".to_string()
    } else if has_han {
        "zh".to_string()
    } else if has_latin {
        "latin".to_string()
    } else {
        "mixed".to_string()
    }
}

/// Converts ReplayGain track gain (dB) to integrated loudness (LUFS).
/// ReplayGain 2.0 target is -18.0 LUFS, so `integrated_lufs = -18.0 - replay_gain_db`.
pub fn replay_gain_to_lufs(replay_gain_db: f32) -> f32 {
    ((-18.0 - replay_gain_db) * 100.0).round() / 100.0
}

fn normalize_tag_list(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in tags {
        let norm: String = raw
            .nfc()
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if !norm.is_empty() && seen.insert(norm.clone()) {
            out.push(norm);
        }
    }
    out
}

fn normalize_aliases(aliases: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in aliases {
        let trimmed: String = raw
            .nfc()
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let dedup_key = trimmed.to_lowercase();
        if !trimmed.is_empty() && seen.insert(dedup_key) {
            out.push(trimmed);
        }
    }
    out
}

fn normalize_opt_lower(s: &Option<String>) -> Option<String> {
    s.as_ref()
        .map(|v| v.nfc().collect::<String>().trim().to_lowercase())
        .filter(|v| !v.is_empty())
}

fn load_all_curated_tags_conn(conn: &Connection) -> Result<Vec<CuratedTrackTags>, String> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT track_key, genres_json, moods_json, activities_json,
                    language, vocal_type, track_version, aliases_json,
                    energy, corrected_bpm, corrected_key, vibe_summary,
                    confidence, source, updated_at
             FROM track_curated_tags
             ORDER BY track_key ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let genres_json: String = r.get(1)?;
            let moods_json: String = r.get(2)?;
            let activities_json: String = r.get(3)?;
            let aliases_json: String = r.get(7)?;
            let energy_i64: Option<i64> = r.get(8)?;
            let corrected_bpm_i64: Option<i64> = r.get(9)?;
            Ok(CuratedTrackTags {
                track_key: r.get(0)?,
                genres: serde_json::from_str(&genres_json).unwrap_or_default(),
                moods: serde_json::from_str(&moods_json).unwrap_or_default(),
                activities: serde_json::from_str(&activities_json).unwrap_or_default(),
                language: r.get(4)?,
                vocal_type: r.get(5)?,
                track_version: r.get(6)?,
                aliases: serde_json::from_str(&aliases_json).unwrap_or_default(),
                energy: energy_i64.map(|v| v.clamp(1, 10) as u8),
                corrected_bpm: corrected_bpm_i64.map(|v| v.max(0) as u32),
                corrected_key: r.get(10)?,
                vibe_summary: r.get(11)?,
                confidence: r.get(12)?,
                source: r.get(13)?,
                updated_at: r.get(14)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn load_all_curated_tags_map(
    conn: &Connection,
) -> Result<HashMap<String, CuratedTrackTags>, String> {
    let mut map = HashMap::new();
    for item in load_all_curated_tags_conn(conn)? {
        map.insert(item.track_key.clone(), item);
    }
    Ok(map)
}

pub fn lookup_curated_tags_in_map<'a>(
    map: &'a HashMap<String, CuratedTrackTags>,
    track_key: &str,
) -> Option<&'a CuratedTrackTags> {
    for candidate in track_key_candidates(track_key) {
        if let Some(found) = map.get(&candidate) {
            return Some(found);
        }
    }
    None
}

fn has_curated_key(set: &HashSet<String>, track_key: &str) -> bool {
    track_key_candidates(track_key)
        .iter()
        .any(|c| set.contains(c))
}

fn upsert_fts_row_tx(
    tx: &rusqlite::Transaction<'_>,
    track_key: &str,
    title: &str,
    artist: &str,
    album: &str,
    tags: &CuratedTrackTags,
) -> Result<(), String> {
    let old_rowid: Option<i64> = tx
        .query_row(
            "SELECT fts_rowid FROM tracks_fts_map WHERE track_key = ?1",
            params![track_key],
            |r| r.get(0),
        )
        .ok();
    if let Some(rid) = old_rowid {
        tx.execute("DELETE FROM tracks_fts WHERE rowid = ?1", params![rid])
            .map_err(|e| e.to_string())?;
    }

    let aliases = tags.aliases.join(" ");
    let genres = tags.genres.join(" ");
    let moods = tags.moods.join(" ");
    let activities = tags.activities.join(" ");

    tx.execute(
        "INSERT INTO tracks_fts (
            track_key, title, artist, album, aliases, genres, moods, activities, vibe_summary
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            track_key,
            title,
            artist,
            album,
            aliases,
            genres,
            moods,
            activities,
            tags.vibe_summary,
        ],
    )
    .map_err(|e| e.to_string())?;
    let new_rowid = tx.last_insert_rowid();
    tx.execute(
        "INSERT OR REPLACE INTO tracks_fts_map (track_key, fts_rowid) VALUES (?1, ?2)",
        params![track_key, new_rowid],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn write_curated_tags_backup_atomic(
    app_data_path: &Path,
    conn: &Connection,
) -> Result<(), String> {
    let all_tags = load_all_curated_tags_conn(conn)?;
    let json = serde_json::to_string_pretty(&all_tags).map_err(|e| e.to_string())?;
    let backup_path = app_data_path.join(CURATED_TAGS_BACKUP_FILE);
    let tmp_path = app_data_path.join(format!("{}.tmp", CURATED_TAGS_BACKUP_FILE));
    std::fs::write(&tmp_path, json).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&tmp_path, &backup_path) {
        let _ = std::fs::remove_file(&backup_path);
        std::fs::rename(&tmp_path, &backup_path).map_err(|_| e.to_string())?;
    }
    Ok(())
}

pub fn load_all_curated_tags(app_data_path: &Path) -> Result<Vec<CuratedTrackTags>, String> {
    with_connection(app_data_path, |conn| load_all_curated_tags_conn(conn))
}

/// Validates submitted keys against `tracks` using `bucket / bucket - 2 / bucket + 2`,
/// normalizes matched keys to the canonical key in `tracks`, lowercases/normalizes tags,
/// protects `user_edited` rows unless `force == true`, updates FTS5 only for affected rows
/// by rowid in a single transaction, and writes `curated_tags_backup.json` atomically once.
pub fn upsert_curated_tags(
    app_data_path: &Path,
    tags: &[CuratedTrackTags],
    force: bool,
) -> Result<UpsertTagsSummary, String> {
    with_connection(app_data_path, |conn| {
        ensure_legacy_migrated(conn, app_data_path)?;

        // Build canonical track index: canonical_key -> (title, artist, album)
        let mut track_index: HashMap<String, (String, String, String)> = HashMap::new();
        {
            let mut stmt = conn
                .prepare_cached("SELECT title, artist, album, duration_secs FROM tracks ORDER BY position ASC")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, f64>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (title, artist, album, dur) = r.map_err(|e| e.to_string())?;
                let key = compute_track_key(&artist, &title, dur);
                track_index.entry(key).or_insert((title, artist, album));
            }
        }

        // Track existing sources so we protect user_edited even across ±2s VBR drift.
        let mut existing_sources: HashMap<String, String> = HashMap::new();
        {
            let mut stmt = conn
                .prepare_cached("SELECT track_key, source FROM track_curated_tags")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (k, src) = r.map_err(|e| e.to_string())?;
                existing_sources.insert(k, src);
            }
        }

        let now = unix_now_secs();
        let mut updated = 0usize;
        let mut skipped_user_edited = 0usize;
        let mut rejected_keys = Vec::new();

        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut upsert_stmt = tx
                .prepare_cached(
                    "INSERT OR REPLACE INTO track_curated_tags (
                        track_key, genres_json, moods_json, activities_json,
                        language, vocal_type, track_version, aliases_json,
                        energy, corrected_bpm, corrected_key, vibe_summary,
                        confidence, source, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                )
                .map_err(|e| e.to_string())?;

            for item in tags {
                let matched_canonical = track_key_candidates(&item.track_key)
                    .into_iter()
                    .find(|cand| track_index.contains_key(cand));

                let Some(canonical_key) = matched_canonical else {
                    rejected_keys.push(item.track_key.clone());
                    continue;
                };

                let existing_is_user_edited = track_key_candidates(&canonical_key)
                    .iter()
                    .filter_map(|cand| existing_sources.get(cand))
                    .any(|src| src == "user_edited");

                if existing_is_user_edited && !force {
                    skipped_user_edited += 1;
                    continue;
                }

                let normalized_source = {
                    let s = item.source.trim().to_lowercase();
                    if s.is_empty() {
                        "ai_batch".to_string()
                    } else {
                        s
                    }
                };
                let normalized_confidence = {
                    let c = item.confidence.trim().to_lowercase();
                    match c.as_str() {
                        "high" | "medium" | "low" => c,
                        _ => "medium".to_string(),
                    }
                };

                let normalized = CuratedTrackTags {
                    track_key: canonical_key.clone(),
                    genres: normalize_tag_list(&item.genres),
                    moods: normalize_tag_list(&item.moods),
                    activities: normalize_tag_list(&item.activities),
                    language: normalize_opt_lower(&item.language),
                    vocal_type: normalize_opt_lower(&item.vocal_type),
                    track_version: normalize_opt_lower(&item.track_version),
                    aliases: normalize_aliases(&item.aliases),
                    energy: item.energy.map(|e| e.clamp(1, 10)),
                    corrected_bpm: item.corrected_bpm,
                    corrected_key: item
                        .corrected_key
                        .as_ref()
                        .map(|k| k.trim().to_string())
                        .filter(|k| !k.is_empty()),
                    vibe_summary: item.vibe_summary.nfc().collect::<String>().trim().to_string(),
                    confidence: normalized_confidence,
                    source: normalized_source.clone(),
                    updated_at: if item.updated_at > 0 {
                        item.updated_at
                    } else {
                        now
                    },
                };

                let genres_json =
                    serde_json::to_string(&normalized.genres).map_err(|e| e.to_string())?;
                let moods_json =
                    serde_json::to_string(&normalized.moods).map_err(|e| e.to_string())?;
                let activities_json =
                    serde_json::to_string(&normalized.activities).map_err(|e| e.to_string())?;
                let aliases_json =
                    serde_json::to_string(&normalized.aliases).map_err(|e| e.to_string())?;

                upsert_stmt
                    .execute(params![
                        normalized.track_key,
                        genres_json,
                        moods_json,
                        activities_json,
                        normalized.language,
                        normalized.vocal_type,
                        normalized.track_version,
                        aliases_json,
                        normalized.energy.map(|e| e as i64),
                        normalized.corrected_bpm.map(|b| b as i64),
                        normalized.corrected_key,
                        normalized.vibe_summary,
                        normalized.confidence,
                        normalized.source,
                        normalized.updated_at,
                    ])
                    .map_err(|e| e.to_string())?;

                let (title, artist, album) = &track_index[&canonical_key];
                upsert_fts_row_tx(&tx, &canonical_key, title, artist, album, &normalized)?;
                existing_sources.insert(canonical_key, normalized_source);
                updated += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;

        if updated > 0 {
            write_curated_tags_backup_atomic(app_data_path, conn)?;
        }

        let curated_keys: HashSet<String> = existing_sources.into_keys().collect();
        let remaining_uncurated = track_index
            .keys()
            .filter(|k| !has_curated_key(&curated_keys, k))
            .count();

        Ok(UpsertTagsSummary {
            updated,
            skipped_user_edited,
            rejected_keys,
            remaining_uncurated,
        })
    })
}

/// Restores curated tags from `curated_tags_backup.json` into SQLite and updates FTS5.
pub fn restore_curated_tags_from_backup(
    app_data_path: &Path,
    force: bool,
) -> Result<UpsertTagsSummary, String> {
    let backup_path = app_data_path.join(CURATED_TAGS_BACKUP_FILE);
    let json = std::fs::read_to_string(&backup_path)
        .map_err(|e| format!("Failed to read {}: {}", backup_path.display(), e))?;
    let tags: Vec<CuratedTrackTags> = serde_json::from_str(&json)
        .map_err(|e| format!("Invalid curated tags backup JSON: {}", e))?;
    upsert_curated_tags(app_data_path, &tags, force)
}

/// Builds a compact, keyset-paginated export of tracks for LLM/MCP curation.
/// Strips `unsynced_lyrics`, `embedded_art_base64`, `path`, and null fields.
pub fn build_compact_curation_page(
    app_data_path: &Path,
    only_uncurated: bool,
    after_track_key: Option<&str>,
    limit: usize,
) -> Result<CompactCurationPage, String> {
    let effective_limit = if limit == 0 { 30 } else { limit.min(200) };

    with_connection(app_data_path, |conn| {
        ensure_legacy_migrated(conn, app_data_path)?;

        let mut curated_keys = HashSet::new();
        {
            let mut stmt = conn
                .prepare_cached("SELECT track_key FROM track_curated_tags")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for r in rows {
                curated_keys.insert(r.map_err(|e| e.to_string())?);
            }
        }

        // Collect unique tracks ordered deterministically by canonical track_key.
        let mut by_key: BTreeMap<String, CompactCurationTrack> = BTreeMap::new();
        {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT title, artist, album, duration_secs, genre, year, bpm, key_sig, replay_gain_db
                     FROM tracks
                     ORDER BY position ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let title: String = r.get(0)?;
                    let artist: String = r.get(1)?;
                    let album: String = r.get(2)?;
                    let duration_secs: f64 = r.get(3)?;
                    let genre: Option<String> = r.get(4)?;
                    let year: Option<i64> = r.get(5)?;
                    let bpm: Option<i64> = r.get(6)?;
                    let key: Option<String> = r.get(7)?;
                    let replay_gain_db: Option<f64> = r.get(8)?;
                    Ok((
                        title,
                        artist,
                        album,
                        duration_secs,
                        genre,
                        year.map(|v| v as u32),
                        bpm.map(|v| v as u32),
                        key,
                        replay_gain_db.map(|v| v as f32),
                    ))
                })
                .map_err(|e| e.to_string())?;

            for r in rows {
                let (title, artist, album, duration_secs, genre, year, bpm, key, rg_db) =
                    r.map_err(|e| e.to_string())?;
                let track_key = compute_track_key(&artist, &title, duration_secs);
                if by_key.contains_key(&track_key) {
                    continue;
                }
                let script_hint = compute_script_hint(&artist, &title, &album);
                let integrated_lufs = rg_db.map(replay_gain_to_lufs);
                by_key.insert(
                    track_key.clone(),
                    CompactCurationTrack {
                        track_key,
                        title,
                        artist,
                        album,
                        duration_secs: (duration_secs * 100.0).round() / 100.0,
                        genre: genre.filter(|g| !g.trim().is_empty()),
                        year,
                        bpm,
                        key: key.filter(|k| !k.trim().is_empty()),
                        integrated_lufs,
                        script_hint,
                    },
                );
            }
        }

        let total_tracks = by_key.len();
        let remaining_uncurated = by_key
            .keys()
            .filter(|k| !has_curated_key(&curated_keys, k))
            .count();

        let after_clean = after_track_key.map(|s| s.trim()).filter(|s| !s.is_empty());

        let mut matching: Vec<CompactCurationTrack> = by_key
            .into_iter()
            .filter(|(k, _)| {
                if let Some(after) = after_clean {
                    if k.as_str() <= after {
                        return false;
                    }
                }
                if only_uncurated && has_curated_key(&curated_keys, k) {
                    return false;
                }
                true
            })
            .map(|(_, v)| v)
            .take(effective_limit + 1)
            .collect();

        let has_more = matching.len() > effective_limit;
        if has_more {
            matching.truncate(effective_limit);
        }
        let next_after_track_key = if has_more {
            matching.last().map(|t| t.track_key.clone())
        } else {
            None
        };

        Ok(CompactCurationPage {
            tracks: matching,
            next_after_track_key,
            remaining_uncurated,
            total_tracks,
        })
    })
}

pub fn get_curation_stats(app_data_path: &Path) -> Result<CurationStats, String> {
    with_connection(app_data_path, |conn| {
        ensure_legacy_migrated(conn, app_data_path)?;

        let mut track_keys = HashSet::new();
        {
            let mut stmt = conn
                .prepare_cached("SELECT artist, title, duration_secs FROM tracks")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, f64>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (artist, title, dur) = r.map_err(|e| e.to_string())?;
                track_keys.insert(compute_track_key(&artist, &title, dur));
            }
        }

        let mut curated_keys = HashSet::new();
        let mut user_edited_tracks = 0usize;
        {
            let mut stmt = conn
                .prepare_cached("SELECT track_key, source FROM track_curated_tags")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (k, src) = r.map_err(|e| e.to_string())?;
                if src == "user_edited" {
                    user_edited_tracks += 1;
                }
                curated_keys.insert(k);
            }
        }

        let total_tracks = track_keys.len();
        let curated_tracks = track_keys
            .iter()
            .filter(|k| has_curated_key(&curated_keys, k))
            .count();
        let uncurated_tracks = total_tracks.saturating_sub(curated_tracks);

        let backup_path = app_data_path.join(CURATED_TAGS_BACKUP_FILE);
        let (backup_exists, last_backup_at) = match std::fs::metadata(&backup_path) {
            Ok(meta) => {
                let ts = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64);
                (true, ts)
            }
            Err(_) => (false, None),
        };

        Ok(CurationStats {
            total_tracks,
            curated_tracks,
            uncurated_tracks,
            user_edited_tracks,
            last_backup_at,
            backup_exists,
        })
    })
}

fn sorted_counts(map: HashMap<String, usize>) -> Vec<TaxonomyCount> {
    let mut out: Vec<TaxonomyCount> = map
        .into_iter()
        .map(|(tag, count)| TaxonomyCount { tag, count })
        .collect();
    out.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
    out
}

pub fn get_library_taxonomy(app_data_path: &Path) -> Result<LibraryTaxonomy, String> {
    with_connection(app_data_path, |conn| {
        ensure_legacy_migrated(conn, app_data_path)?;

        let mut track_keys = HashSet::new();
        {
            let mut stmt = conn
                .prepare_cached("SELECT artist, title, duration_secs FROM tracks")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, f64>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (artist, title, dur) = r.map_err(|e| e.to_string())?;
                track_keys.insert(compute_track_key(&artist, &title, dur));
            }
        }

        let all_curated = load_all_curated_tags_conn(conn)?;
        let mut curated_keys = HashSet::new();
        let mut genres = HashMap::new();
        let mut moods = HashMap::new();
        let mut activities = HashMap::new();
        let mut languages = HashMap::new();
        let mut vocal_types = HashMap::new();
        let mut track_versions = HashMap::new();

        for row in all_curated {
            curated_keys.insert(row.track_key);
            for g in row.genres {
                *genres.entry(g).or_insert(0) += 1;
            }
            for m in row.moods {
                *moods.entry(m).or_insert(0) += 1;
            }
            for a in row.activities {
                *activities.entry(a).or_insert(0) += 1;
            }
            if let Some(l) = row.language {
                *languages.entry(l).or_insert(0) += 1;
            }
            if let Some(v) = row.vocal_type {
                *vocal_types.entry(v).or_insert(0) += 1;
            }
            if let Some(tv) = row.track_version {
                *track_versions.entry(tv).or_insert(0) += 1;
            }
        }

        let total_tracks = track_keys.len();
        let curated_tracks = track_keys
            .iter()
            .filter(|k| has_curated_key(&curated_keys, k))
            .count();

        Ok(LibraryTaxonomy {
            genres: sorted_counts(genres),
            moods: sorted_counts(moods),
            activities: sorted_counts(activities),
            languages: sorted_counts(languages),
            vocal_types: sorted_counts(vocal_types),
            track_versions: sorted_counts(track_versions),
            total_tracks,
            curated_tracks,
            uncurated_tracks: total_tracks.saturating_sub(curated_tracks),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loudness::TrackLoudnessResult;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("prism_lib_db_{}_{}", name, nanos));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_track(id: &str, path: &str) -> TrackMetadata {
        TrackMetadata {
            id: id.into(),
            path: path.into(),
            title: format!("Title {}", id),
            artist: "Artist".into(),
            artists: None,
            album: "Album".into(),
            duration_secs: 180.5,
            sample_rate: 48000,
            bit_depth: 24,
            channels: 2,
            bit_rate_kbps: Some(1411),
            replay_gain_db: Some(-4.2),
            replay_gain_peak: Some(0.95),
            replay_gain_album_db: None,
            replay_gain_album_peak: None,
            embedded_art_base64: Some("should-not-persist".into()),
            unsynced_lyrics: Some("[00:01.00] Hello".into()),
            genre: Some("Electronic".into()),
            year: Some(2025),
            date: Some("2025-01-01".into()),
            key: Some("Am".into()),
            bpm: Some(128),
            missing_since: None,
        }
    }

    #[test]
    fn test_save_load_chunk_and_partial_updates() {
        let dir = temp_dir("roundtrip");
        let tracks = vec![
            sample_track("1", "C:/Music/1.flac"),
            sample_track("2", "C:/Music/2.flac"),
            sample_track("3", "C:/Music/3.flac"),
        ];
        save_all_tracks(&dir, &tracks).unwrap();

        let loaded = load_all_tracks(&dir).unwrap();
        assert_eq!(loaded.len(), 3);
        assert_eq!(loaded[0].title, "Title 1");
        assert!(loaded[0].embedded_art_base64.is_none());

        let chunk = load_tracks_chunk(&dir, 1, 2).unwrap();
        assert_eq!(chunk.total_tracks, 3);
        assert_eq!(chunk.total_chunks, 2);
        assert!(chunk.is_last);
        assert_eq!(chunk.tracks.len(), 1);
        assert_eq!(chunk.tracks[0].id, "3");

        assert!(update_track_lyrics(&dir, "C:/Music/2.flac", "[00:02.00] Updated").unwrap());
        update_replaygain_batch(
            &dir,
            &[TrackLoudnessResult {
                path: "C:/Music/2.flac".into(),
                replay_gain_db: Some(-6.5),
                replay_gain_peak: Some(0.88),
                error: None,
            }],
        )
        .unwrap();

        let after = load_all_tracks(&dir).unwrap();
        assert_eq!(after[1].unsynced_lyrics.as_deref(), Some("[00:02.00] Updated"));
        assert!((after[1].replay_gain_db.unwrap() - (-6.5)).abs() < 0.001);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_migrates_legacy_library_json() {
        let dir = temp_dir("migrate");
        let tracks = vec![sample_track("m1", "C:/Music/m1.flac")];
        let json = serde_json::to_string(&tracks).unwrap();
        std::fs::write(dir.join(LEGACY_JSON_NAME), json).unwrap();

        let loaded = load_all_tracks(&dir).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "m1");
        assert!(!dir.join(LEGACY_JSON_NAME).exists());
        assert!(dir.join("library.json.migrated").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_romanization_palette_and_lyrics_search_caches() {
        let dir = temp_dir("caches");
        save_all_tracks(&dir, &[sample_track("1", "C:/Music/1.flac")]).unwrap();

        assert!(get_romanized_lyrics(&dir, "v2:k1").unwrap().is_none());
        save_romanized_lyrics(&dir, "v2:k1", "[{\"content\":\"夢\",\"romanized\":\"yume\"}]").unwrap();
        assert_eq!(
            get_romanized_lyrics(&dir, "v2:k1").unwrap().as_deref(),
            Some("[{\"content\":\"夢\",\"romanized\":\"yume\"}]")
        );

        assert!(get_album_palette(&dir, "Artist::Album").unwrap().is_none());
        save_album_palette(&dir, "Artist::Album", "[\"#111111\"]").unwrap();
        assert_eq!(
            get_album_palette(&dir, "Artist::Album").unwrap().as_deref(),
            Some("[\"#111111\"]")
        );

        let hits = search_tracks_by_lyrics(&dir, "hello").unwrap();
        assert_eq!(hits, vec!["1".to_string()]);

        assert!(get_artist_split_cache(&dir).unwrap().is_none());
        save_artist_split_cache(&dir, "{\"knownCommaArtists\":[\"Tyler, The Creator\"]}").unwrap();
        assert_eq!(
            get_artist_split_cache(&dir).unwrap().as_deref(),
            Some("{\"knownCommaArtists\":[\"Tyler, The Creator\"]}")
        );

        let mut multi_track = sample_track("2", "C:/Music/2.flac");
        multi_track.artist = "Tyler, The Creator, Kali Uchis".into();
        multi_track.artists = Some(vec!["Tyler, The Creator".into(), "Kali Uchis".into()]);
        save_all_tracks(&dir, &[multi_track]).unwrap();
        let reloaded = load_all_tracks(&dir).unwrap();
        assert_eq!(
            reloaded[0].artists,
            Some(vec!["Tyler, The Creator".to_string(), "Kali Uchis".to_string()])
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_legacy_romanization_cache_eviction_on_init() {
        let dir = temp_dir("romanization_evict");
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join(DB_FILE_NAME);

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS lyrics_romanization_cache (
                     cache_key TEXT PRIMARY KEY,
                     payload_json TEXT NOT NULL,
                     updated_at INTEGER NOT NULL
                 );",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO lyrics_romanization_cache (cache_key, payload_json, updated_at) VALUES (?1, ?2, ?3)",
                params!["track-1:0:12:abcd1234", "[{\"content\":\"old\"}]", 100i64],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO lyrics_romanization_cache (cache_key, payload_json, updated_at) VALUES (?1, ?2, ?3)",
                params!["v2:track-1:0:12:abcd1234", "[{\"content\":\"new\"}]", 200i64],
            )
            .unwrap();
        }

        let conn = open_connection(&dir).unwrap();
        let legacy: Option<String> = match conn.query_row(
            "SELECT payload_json FROM lyrics_romanization_cache WHERE cache_key = ?1",
            params!["track-1:0:12:abcd1234"],
            |r| r.get(0),
        ) {
            Ok(v) => Some(v),
            Err(rusqlite::Error::QueryReturnedNoRows) => None,
            Err(e) => panic!("unexpected error: {e}"),
        };
        let current: Option<String> = match conn.query_row(
            "SELECT payload_json FROM lyrics_romanization_cache WHERE cache_key = ?1",
            params!["v2:track-1:0:12:abcd1234"],
            |r| r.get(0),
        ) {
            Ok(v) => Some(v),
            Err(rusqlite::Error::QueryReturnedNoRows) => None,
            Err(e) => panic!("unexpected error: {e}"),
        };

        assert!(legacy.is_none());
        assert_eq!(current.as_deref(), Some("[{\"content\":\"new\"}]"));
        drop(conn);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_fingerprints_batch_analysis_and_filter_tracks_db() {
        let dir = temp_dir("filter_fp");
        let mut t1 = sample_track("1", "C:/Music/1.flac");
        t1.artist = "Daft Punk".into();
        t1.genre = Some("Electronic".into());
        t1.year = Some(2013);
        t1.bpm = Some(120);
        t1.key = Some("F#m".into());

        let mut t2 = sample_track("2", "C:/Music/2.flac");
        t2.artist = "宇多田ヒカル".into();
        t2.genre = Some("J-Pop".into());
        t2.year = Some(1999);
        t2.bpm = None;
        t2.key = None;
        t2.unsynced_lyrics = Some("Plain lyrics only".into());

        let mut fps = HashMap::new();
        fps.insert("C:/Music/1.flac".to_string(), (Some(1000), Some(2048)));
        save_all_tracks_with_fingerprints(&dir, &[t1, t2], &fps).unwrap();

        let loaded_fps = load_track_fingerprints(&dir).unwrap();
        assert_eq!(loaded_fps.get("C:/Music/1.flac"), Some(&(Some(1000), Some(2048))));
        assert_eq!(loaded_fps.get("C:/Music/2.flac"), Some(&(None, None)));

        let updated = update_track_audio_analysis_batch(
            &dir,
            &[("C:/Music/2.flac".to_string(), Some(95), Some("Cm".to_string()))],
        )
        .unwrap();
        assert_eq!(updated, 1);

        let all = load_all_tracks(&dir).unwrap();
        assert_eq!(all[1].bpm, Some(95));
        assert_eq!(all[1].key.as_deref(), Some("Cm"));

        let params_ascii = FilterParams {
            artist: Some("daft".into()),
            genre: None,
            min_year: Some(2010),
            max_year: None,
            decades: Some(vec!["2010s".into()]),
            min_bitrate_kbps: None,
            max_bitrate_kbps: None,
            sample_rate: None,
            sample_rates: Some(vec![48000]),
            key: Some("f#".into()),
            min_bpm: Some(110),
            max_bpm: Some(130),
            query: None,
            lyrics_types: Some(vec!["synced".into()]),
            lyrics_match_mode: Some("all".into()),
        };
        assert_eq!(filter_tracks_db(&dir, &params_ascii).unwrap(), vec!["1".to_string()]);

        let params_non_ascii = FilterParams {
            artist: Some("宇多田".into()),
            genre: None,
            min_year: None,
            max_year: None,
            decades: None,
            min_bitrate_kbps: None,
            max_bitrate_kbps: None,
            sample_rate: None,
            sample_rates: None,
            key: None,
            min_bpm: None,
            max_bpm: None,
            query: None,
            lyrics_types: Some(vec!["unsynced".into()]),
            lyrics_match_mode: Some("any".into()),
        };
        assert_eq!(filter_tracks_db(&dir, &params_non_ascii).unwrap(), vec!["2".to_string()]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    fn make_curated_tag(track_key: &str, source: &str, vibe: &str) -> CuratedTrackTags {
        CuratedTrackTags {
            track_key: track_key.to_string(),
            genres: vec!["K-Pop".into(), "Synth-Pop".into()],
            moods: vec!["Upbeat".into()],
            activities: vec!["Gaming".into()],
            language: Some("KO".into()),
            vocal_type: Some("Vocal".into()),
            track_version: Some("Original".into()),
            aliases: vec!["IU".into(), "아이유".into()],
            energy: Some(8),
            corrected_bpm: None,
            corrected_key: None,
            vibe_summary: vibe.to_string(),
            confidence: "HIGH".into(),
            source: source.to_string(),
            updated_at: 0,
        }
    }

    #[test]
    fn curated_tags_survive_rescan_and_protect_user_edited() {
        let dir = temp_dir("curated_rescan");
        let mut t1 = sample_track("1", "C:/Music/1.flac");
        t1.artist = "IU".into();
        t1.title = "Lilac".into();
        t1.duration_secs = 214.0;
        let mut t2 = sample_track("2", "C:/Music/2.flac");
        t2.artist = "IU".into();
        t2.title = "Palette".into();
        t2.duration_secs = 218.0;
        save_all_tracks(&dir, &[t1.clone(), t2.clone()]).unwrap();

        let k1 = compute_track_key(&t1.artist, &t1.title, t1.duration_secs);
        let k2 = compute_track_key(&t2.artist, &t2.title, t2.duration_secs);

        let sum1 = upsert_curated_tags(
            &dir,
            &[
                make_curated_tag(&k1, "user_edited", "Bright nostalgic city pop opener."),
                make_curated_tag(&k2, "ai_batch", "Warm reflective mid-tempo pop."),
            ],
            false,
        )
        .unwrap();
        assert_eq!(sum1.updated, 2);
        assert_eq!(sum1.skipped_user_edited, 0);
        assert!(sum1.rejected_keys.is_empty());
        assert_eq!(sum1.remaining_uncurated, 0);
        assert!(dir.join(CURATED_TAGS_BACKUP_FILE).exists());

        // Attempt overwrite without force: user_edited must be skipped, ai_batch updated.
        let sum2 = upsert_curated_tags(
            &dir,
            &[
                make_curated_tag(&k1, "ai_batch", "Should not overwrite user edit."),
                make_curated_tag(&k2, "ai_batch", "Updated reflective mid-tempo pop."),
            ],
            false,
        )
        .unwrap();
        assert_eq!(sum2.updated, 1);
        assert_eq!(sum2.skipped_user_edited, 1);

        // Rescan with slightly VBR-shifted duration on t1 (+1.4s -> next 2s bucket).
        let mut t1_rescanned = t1.clone();
        t1_rescanned.duration_secs = 215.4; // bucket 216 instead of 214
        save_all_tracks(&dir, &[t1_rescanned, t2.clone()]).unwrap();

        // Tags still exist in track_curated_tags and FTS5 matched via bucket ± 2s!
        let fts_hits: Vec<String> = with_connection(&dir, |conn| {
            let mut stmt = conn
                .prepare("SELECT track_key FROM tracks_fts WHERE tracks_fts MATCH '\"nostalgic\"'")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
        .unwrap();
        assert_eq!(fts_hits.len(), 1);
        assert!(fts_hits[0].starts_with("iu|lilac|"));

        // Overwrite with force = true succeeds.
        let sum3 = upsert_curated_tags(
            &dir,
            &[make_curated_tag(&k1, "ai_batch", "Force updated vibe.")],
            true,
        )
        .unwrap();
        assert_eq!(sum3.updated, 1);
        assert_eq!(sum3.skipped_user_edited, 0);

        let stats = get_curation_stats(&dir).unwrap();
        assert_eq!(stats.total_tracks, 2);
        assert_eq!(stats.curated_tracks, 2);
        assert!(stats.backup_exists);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn portable_key_handles_nfc_nfd_and_vbr_boundary() {
        // NFD "é" = 'e' + '\u{0301}', NFC "é" = '\u{00E9}'
        let nfc_artist = "Beyonc\u{00E9}";
        let nfd_artist = "Beyonce\u{0301}";
        let key_nfc = compute_track_key(nfc_artist, "  Crazy   In Love ", 235.1);
        let key_nfd = compute_track_key(nfd_artist, "crazy in love", 236.0);
        assert_eq!(key_nfc, "beyonc\u{00E9}|crazy in love|236");
        assert_eq!(key_nfc, key_nfd);

        let cands = track_key_candidates(&key_nfc);
        assert_eq!(
            cands,
            vec![
                "beyonc\u{00E9}|crazy in love|236",
                "beyonc\u{00E9}|crazy in love|234",
                "beyonc\u{00E9}|crazy in love|238",
            ]
        );

        // Zero bucket does not emit negative candidate.
        let zero_cands = track_key_candidates("a|b|0");
        assert_eq!(zero_cands, vec!["a|b|0", "a|b|2"]);
    }

    #[test]
    fn script_hint_separates_ko_ja_zh_latin() {
        assert_eq!(compute_script_hint("아이유", "Love Dive", ""), "ko");
        assert_eq!(compute_script_hint("宇多田ヒカル", "First Love", ""), "ja");
        assert_eq!(compute_script_hint("周杰倫", "晴天", ""), "zh");
        assert_eq!(compute_script_hint("Daft Punk", "Get Lucky", "RAM"), "latin");
        assert_eq!(compute_script_hint("아이유", "さくら", ""), "mixed");
    }

    #[test]
    fn export_compact_computes_lufs_and_skips_curated() {
        let dir = temp_dir("compact_export");
        let mut t1 = sample_track("1", "C:/Music/secret_path_1.flac");
        t1.artist = "Alpha".into();
        t1.title = "First".into();
        t1.replay_gain_db = Some(-3.0); // -18.0 - (-3.0) = -15.0 LUFS
        t1.unsynced_lyrics = Some("VERY LONG LYRICS SHOULD BE STRIPPED".into());
        t1.genre = None;
        t1.year = None;

        let mut t2 = sample_track("2", "C:/Music/secret_path_2.flac");
        t2.artist = "Beta".into();
        t2.title = "Second".into();
        t2.replay_gain_db = Some(2.5); // -18.0 - 2.5 = -20.5 LUFS

        let mut t3 = sample_track("3", "C:/Music/secret_path_3.flac");
        t3.artist = "Gamma".into();
        t3.title = "Third".into();
        t3.replay_gain_db = Some(-6.0); // -12.0 LUFS

        save_all_tracks(&dir, &[t1.clone(), t2.clone(), t3.clone()]).unwrap();

        // Curate t2
        let k2 = compute_track_key(&t2.artist, &t2.title, t2.duration_secs);
        upsert_curated_tags(&dir, &[make_curated_tag(&k2, "ai_batch", "Calm.")], false).unwrap();

        let page1 = build_compact_curation_page(&dir, true, None, 1).unwrap();
        assert_eq!(page1.total_tracks, 3);
        assert_eq!(page1.remaining_uncurated, 2);
        assert_eq!(page1.tracks.len(), 1);
        assert_eq!(page1.tracks[0].title, "First");
        assert_eq!(page1.tracks[0].integrated_lufs, Some(-15.0));
        assert!(page1.next_after_track_key.is_some());

        // Verify sensitive/bloated/null fields are stripped from serialized JSON.
        let json = serde_json::to_string(&page1.tracks[0]).unwrap();
        assert!(!json.contains("unsynced_lyrics"));
        assert!(!json.contains("embedded_art_base64"));
        assert!(!json.contains("path"));
        assert!(!json.contains("\"genre\":null"));
        assert!(!json.contains("\"year\":null"));

        let page2 = build_compact_curation_page(
            &dir,
            true,
            page1.next_after_track_key.as_deref(),
            10,
        )
        .unwrap();
        assert_eq!(page2.tracks.len(), 1);
        assert_eq!(page2.tracks[0].title, "Third"); // skipped curated Beta|Second
        assert_eq!(page2.tracks[0].integrated_lufs, Some(-12.0));
        assert!(page2.next_after_track_key.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upsert_validates_vbr_shifted_keys_and_updates_fts_by_rowid() {
        let dir = temp_dir("vbr_fts");
        let mut t1 = sample_track("1", "C:/Music/1.flac");
        t1.artist = "NewJeans".into();
        t1.title = "Ditto".into();
        t1.duration_secs = 186.0;
        save_all_tracks(&dir, &[t1.clone()]).unwrap();

        let canonical_key = compute_track_key("NewJeans", "Ditto", 186.0);
        let shifted_key = "newjeans|ditto|188".to_string(); // +2s VBR drift
        let bogus_key = "nobody|nonexistent|200".to_string();

        let sum = upsert_curated_tags(
            &dir,
            &[
                make_curated_tag(&shifted_key, "ai_batch", "Dreamy winter garage pop."),
                make_curated_tag(&bogus_key, "ai_batch", "Should be rejected."),
            ],
            false,
        )
        .unwrap();
        assert_eq!(sum.updated, 1);
        assert_eq!(sum.rejected_keys, vec![bogus_key]);
        assert_eq!(sum.remaining_uncurated, 0);

        // Stored key must be normalized to the canonical key from `tracks`.
        let stored = load_all_curated_tags(&dir).unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].track_key, canonical_key);
        assert_eq!(stored[0].genres, vec!["k-pop", "synth-pop"]);
        assert_eq!(stored[0].moods, vec!["upbeat"]);
        assert_eq!(stored[0].confidence, "high");

        // Second upsert replaces the existing FTS5 row by rowid (no duplicate FTS rows).
        upsert_curated_tags(
            &dir,
            &[make_curated_tag(&canonical_key, "ai_batch", "Crisp nocturnal synth groove.")],
            false,
        )
        .unwrap();

        let (fts_count, old_hits, new_hits): (i64, i64, i64) = with_connection(&dir, |conn| {
            let cnt: i64 = conn
                .query_row("SELECT COUNT(*) FROM tracks_fts", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            let old: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM tracks_fts WHERE tracks_fts MATCH '\"winter\"'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let new: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM tracks_fts WHERE tracks_fts MATCH '\"nocturnal\"'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            Ok((cnt, old, new))
        })
        .unwrap();
        assert_eq!(fts_count, 1);
        assert_eq!(old_hits, 0);
        assert_eq!(new_hits, 1);

        let tax = get_library_taxonomy(&dir).unwrap();
        assert_eq!(tax.total_tracks, 1);
        assert_eq!(tax.curated_tracks, 1);
        assert_eq!(tax.uncurated_tracks, 0);
        assert!(tax.genres.iter().any(|g| g.tag == "k-pop" && g.count == 1));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn track_order_history_preserves_order_across_folder_swap() {
        let dir = temp_dir("order_history_swap");
        let t1 = sample_track("1", "C:\\Music\\First.flac");
        let t2 = sample_track("2", "C:\\Music\\Second.flac");
        let t3 = sample_track("3", "C:\\Music\\Third.flac");

        // Initial library load records order 0, 1, 2.
        save_all_tracks(&dir, &[t1.clone(), t2.clone(), t3.clone()]).unwrap();

        // Unload main folder and load a completely different folder.
        let o1 = sample_track("o1", "C:\\Other\\ScreenshotA.flac");
        let o2 = sample_track("o2", "C:\\Other\\ScreenshotB.flac");
        save_all_tracks(&dir, &[o1, o2]).unwrap();

        // Reload main folder in scrambled scan order plus one brand-new track (mixed slashes/case).
        let t2_alt = sample_track("2", "c:/music/second.flac");
        let t_new = sample_track("4", "C:\\Music\\Fourth.flac");
        let mut rescanned = vec![t3.clone(), t_new.clone(), t2_alt, t1.clone()];
        apply_preserved_track_order(&dir, &mut rescanned).unwrap();
        save_all_tracks(&dir, &rescanned).unwrap();

        let loaded = load_all_tracks(&dir).unwrap();
        let ids: Vec<&str> = loaded.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["1", "2", "3", "4"]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn analysis_cache_hydrates_across_folder_swap_and_prunes_stale_entries() {
        let dir = temp_dir("analysis_cache_swap");
        let mut t1 = sample_track("1", "C:\\Music\\TrackOne.flac");
        t1.bpm = Some(128);
        t1.key = Some("Am".to_string());
        t1.replay_gain_db = Some(-6.4);
        t1.replay_gain_peak = Some(0.95);

        let mut fps1 = HashMap::new();
        fps1.insert(t1.path.clone(), (Some(1000), Some(5000)));
        save_all_tracks_with_fingerprints(&dir, &[t1.clone()], &fps1).unwrap();

        // Swap to another folder.
        let mut other = sample_track("o1", "C:\\Other\\Temp.flac");
        other.bpm = Some(96);
        let mut fps_other = HashMap::new();
        fps_other.insert(other.path.clone(), (Some(3000), Some(4000)));
        save_all_tracks_with_fingerprints(&dir, &[other.clone()], &fps_other).unwrap();

        let stale = get_stale_library_cache_counts(&dir).unwrap();
        assert_eq!(stale.analysis, 1);
        assert_eq!(stale.order, 1);

        // Reload original track freshly scanned (no BPM/Key/RG) with same fingerprint.
        let mut fresh_t1 = sample_track("1", "c:/music/trackone.flac");
        fresh_t1.bpm = None;
        fresh_t1.key = None;
        fresh_t1.replay_gain_db = None;
        fresh_t1.replay_gain_peak = None;
        let mut rescanned = vec![fresh_t1];
        let mut fps_rescan = HashMap::new();
        fps_rescan.insert(rescanned[0].path.clone(), (Some(1000), Some(5000)));
        let hydrated = hydrate_cached_analysis(&dir, &mut rescanned, &fps_rescan).unwrap();
        assert_eq!(hydrated, 1);
        assert_eq!(rescanned[0].bpm, Some(128));
        assert_eq!(rescanned[0].key.as_deref(), Some("Am"));
        assert!((rescanned[0].replay_gain_db.unwrap() - (-6.4)).abs() < 0.01);

        // Modified fingerprint should NOT hydrate stale analysis.
        let mut mod_t1 = sample_track("1", "C:\\Music\\TrackOne.flac");
        mod_t1.bpm = None;
        mod_t1.key = None;
        mod_t1.replay_gain_db = None;
        mod_t1.replay_gain_peak = None;
        let mut modified = vec![mod_t1];
        let mut fps_mod = HashMap::new();
        fps_mod.insert(modified[0].path.clone(), (Some(2000), Some(6000)));
        let hydrated_mod = hydrate_cached_analysis(&dir, &mut modified, &fps_mod).unwrap();
        assert_eq!(hydrated_mod, 0);
        assert_eq!(modified[0].bpm, None);

        // Save rescanned tracks, then prune stale entries (`other` should be removed).
        save_all_tracks_with_fingerprints(&dir, &rescanned, &fps_rescan).unwrap();
        let pruned = prune_stale_library_cache(&dir).unwrap();
        assert_eq!(pruned.analysis, 1);
        assert_eq!(pruned.order, 1);

        let after_prune = get_stale_library_cache_counts(&dir).unwrap();
        assert_eq!(after_prune.analysis, 0);
        assert_eq!(after_prune.order, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
