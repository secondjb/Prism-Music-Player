use crate::metadata::{LibraryChunkResponse, TrackMetadata};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, Row};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

const DB_FILE_NAME: &str = "library.db";
const LEGACY_JSON_NAME: &str = "library.json";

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

fn insert_tracks_tx(
    conn: &mut Connection,
    tracks: &[TrackMetadata],
    fingerprints_override: Option<&HashMap<String, (Option<i64>, Option<i64>)>>,
) -> Result<(), String> {
    let existing_fps = load_track_fingerprints_tx(conn).unwrap_or_default();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM tracks", []).map_err(|e| e.to_string())?;
    {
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

        for (idx, t) in tracks.iter().enumerate() {
            let (mtime_secs, file_size) = fingerprints_override
                .and_then(|m| m.get(&t.path).copied())
                .or_else(|| existing_fps.get(&t.path).copied())
                .unwrap_or((None, None));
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
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare_cached("UPDATE tracks SET replay_gain_db = ?1, replay_gain_peak = ?2 WHERE path = ?3")
                .map_err(|e| e.to_string())?;
            for r in results {
                if r.replay_gain_db.is_some() {
                    stmt.execute(params![
                        r.replay_gain_db.map(|v| v as f64),
                        r.replay_gain_peak.map(|v| v as f64),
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

        assert!(get_romanized_lyrics(&dir, "k1").unwrap().is_none());
        save_romanized_lyrics(&dir, "k1", "[{\"content\":\"夢\",\"romanized\":\"yume\"}]").unwrap();
        assert_eq!(
            get_romanized_lyrics(&dir, "k1").unwrap().as_deref(),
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
}
