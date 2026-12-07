use crate::metadata::{LibraryChunkResponse, TrackMetadata};
use rusqlite::{params, Connection, Row};
use std::path::Path;

const DB_FILE_NAME: &str = "library.db";
const LEGACY_JSON_NAME: &str = "library.json";

fn open_connection(app_data_path: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(app_data_path).map_err(|e| e.to_string())?;
    let db_path = app_data_path.join(DB_FILE_NAME);
    let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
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
             missing_since INTEGER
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
         );",
    )
    .map_err(|e| e.to_string())?;
    Ok(conn)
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

    Ok(TrackMetadata {
        id: row.get(0)?,
        path: row.get(1)?,
        title: row.get(2)?,
        artist: row.get(3)?,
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

fn insert_tracks_tx(conn: &mut Connection, tracks: &[TrackMetadata]) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM tracks", []).map_err(|e| e.to_string())?;
    {
        let mut stmt = tx
            .prepare(
                "INSERT OR REPLACE INTO tracks (
                    position, id, path, title, artist, album,
                    duration_secs, sample_rate, bit_depth, channels, bit_rate_kbps,
                    replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak,
                    unsynced_lyrics, genre, year, date, key_sig, bpm, missing_since
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
            )
            .map_err(|e| e.to_string())?;

        for (idx, t) in tracks.iter().enumerate() {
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
            ])
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn migrate_legacy_json_if_needed(conn: &mut Connection, app_data_path: &Path) -> Result<(), String> {
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if count > 0 {
        return Ok(());
    }

    let legacy_path = app_data_path.join(LEGACY_JSON_NAME);
    if !legacy_path.exists() {
        return Ok(());
    }

    let json = std::fs::read_to_string(&legacy_path).map_err(|e| e.to_string())?;
    let tracks: Vec<TrackMetadata> = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    if !tracks.is_empty() {
        insert_tracks_tx(conn, &tracks)?;
    }

    let migrated_path = app_data_path.join("library.json.migrated");
    let _ = std::fs::rename(&legacy_path, migrated_path);
    Ok(())
}

pub fn save_all_tracks(app_data_path: &Path, tracks: &[TrackMetadata]) -> Result<(), String> {
    let mut conn = open_connection(app_data_path)?;
    insert_tracks_tx(&mut conn, tracks)
}

pub fn load_all_tracks(app_data_path: &Path) -> Result<Vec<TrackMetadata>, String> {
    let mut conn = open_connection(app_data_path)?;
    migrate_legacy_json_if_needed(&mut conn, app_data_path)?;

    let mut stmt = conn
        .prepare(
            "SELECT id, path, title, artist, album,
                    duration_secs, sample_rate, bit_depth, channels, bit_rate_kbps,
                    replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak,
                    unsynced_lyrics, genre, year, date, key_sig, bpm, missing_since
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
}

pub fn load_tracks_chunk(
    app_data_path: &Path,
    chunk_index: usize,
    chunk_size: usize,
) -> Result<LibraryChunkResponse, String> {
    let mut conn = open_connection(app_data_path)?;
    migrate_legacy_json_if_needed(&mut conn, app_data_path)?;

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
    let offset = (chunk_index * effective_chunk_size).min(total_tracks);

    let mut stmt = conn
        .prepare(
            "SELECT id, path, title, artist, album,
                    duration_secs, sample_rate, bit_depth, channels, bit_rate_kbps,
                    replay_gain_db, replay_gain_peak, replay_gain_album_db, replay_gain_album_peak,
                    unsynced_lyrics, genre, year, date, key_sig, bpm, missing_since
             FROM tracks
             ORDER BY position ASC
             LIMIT ?1 OFFSET ?2",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![effective_chunk_size as i64, offset as i64], row_to_track)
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
}

pub fn update_track_lyrics(app_data_path: &Path, path: &str, lyrics: &str) -> Result<bool, String> {
    let conn = open_connection(app_data_path)?;
    let updated = conn
        .execute(
            "UPDATE tracks SET unsynced_lyrics = ?1 WHERE path = ?2",
            params![lyrics, path],
        )
        .map_err(|e| e.to_string())?;
    Ok(updated > 0)
}

pub fn update_replaygain_batch(
    app_data_path: &Path,
    results: &[crate::loudness::TrackLoudnessResult],
) -> Result<(), String> {
    if results.is_empty() {
        return Ok(());
    }
    let mut conn = open_connection(app_data_path)?;
    migrate_legacy_json_if_needed(&mut conn, app_data_path)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    {
        let mut stmt = tx
            .prepare("UPDATE tracks SET replay_gain_db = ?1, replay_gain_peak = ?2 WHERE path = ?3")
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
}

pub fn get_romanized_lyrics(app_data_path: &Path, cache_key: &str) -> Result<Option<String>, String> {
    let conn = open_connection(app_data_path)?;
    match conn.query_row(
        "SELECT payload_json FROM lyrics_romanization_cache WHERE cache_key = ?1",
        params![cache_key],
        |r| r.get::<_, String>(0),
    ) {
        Ok(json) => Ok(Some(json)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn save_romanized_lyrics(app_data_path: &Path, cache_key: &str, payload_json: &str) -> Result<(), String> {
    let conn = open_connection(app_data_path)?;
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
}

pub fn get_album_palette(app_data_path: &Path, album_key: &str) -> Result<Option<String>, String> {
    let conn = open_connection(app_data_path)?;
    match conn.query_row(
        "SELECT stops_json FROM album_palette_cache WHERE album_key = ?1",
        params![album_key],
        |r| r.get::<_, String>(0),
    ) {
        Ok(json) => Ok(Some(json)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn save_album_palette(app_data_path: &Path, album_key: &str, stops_json: &str) -> Result<(), String> {
    let conn = open_connection(app_data_path)?;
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
}

pub fn search_tracks_by_lyrics(app_data_path: &Path, query: &str) -> Result<Vec<String>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let conn = open_connection(app_data_path)?;
    let pattern = format!("%{}%", q);
    let mut stmt = conn
        .prepare("SELECT id FROM tracks WHERE unsynced_lyrics IS NOT NULL AND unsynced_lyrics LIKE ?1 COLLATE NOCASE")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![pattern], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut ids = Vec::new();
    for r in rows {
        ids.push(r.map_err(|e| e.to_string())?);
    }
    Ok(ids)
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

        let _ = std::fs::remove_dir_all(&dir);
    }
}
