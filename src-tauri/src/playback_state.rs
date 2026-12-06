use crate::audio::GlobalAudioEngine;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedQueueItem {
    pub track_id: String,
    pub track_path: String,
    pub fallback_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedPlaybackState {
    pub current_track_id: Option<String>,
    pub current_track_path: Option<String>,
    pub current_track_json: Option<String>,
    pub current_index: i64,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub shuffle_enabled: bool,
    pub repeat_mode: String,
    pub queue: Vec<PersistedQueueItem>,
    pub user_queue: Vec<PersistedQueueItem>,
}

pub struct PlaybackStateDb {
    pub db: Mutex<Option<Connection>>,
}

pub fn init_connection(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         PRAGMA wal_checkpoint(TRUNCATE);
         CREATE TABLE IF NOT EXISTS playback_meta (
             id INTEGER PRIMARY KEY CHECK (id = 1),
             current_track_id TEXT,
             current_track_path TEXT,
             current_track_json TEXT,
             current_index INTEGER NOT NULL DEFAULT -1,
             position_secs REAL NOT NULL DEFAULT 0.0,
             duration_secs REAL NOT NULL DEFAULT 0.0,
             shuffle_enabled INTEGER NOT NULL DEFAULT 0,
             repeat_mode TEXT NOT NULL DEFAULT 'off'
         );
         CREATE TABLE IF NOT EXISTS queue_items (
             queue_type TEXT NOT NULL,
             position INTEGER NOT NULL,
             track_id TEXT NOT NULL,
             track_path TEXT NOT NULL,
             fallback_json TEXT,
             PRIMARY KEY (queue_type, position)
         );",
    )?;
    Ok(())
}

pub fn save_queue_inner(
    conn: &mut Connection,
    queue: &[PersistedQueueItem],
    user_queue: &[PersistedQueueItem],
    current_index: i64,
    current_track_id: Option<&str>,
    current_track_path: Option<&str>,
    current_track_json: Option<&str>,
    shuffle_enabled: bool,
    repeat_mode: &str,
) -> Result<(), rusqlite::Error> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM queue_items", [])?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO queue_items (queue_type, position, track_id, track_path, fallback_json)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for (idx, item) in queue.iter().enumerate() {
            stmt.execute(params![
                "queue",
                idx as i64,
                item.track_id,
                item.track_path,
                item.fallback_json
            ])?;
        }
        for (idx, item) in user_queue.iter().enumerate() {
            stmt.execute(params![
                "user_queue",
                idx as i64,
                item.track_id,
                item.track_path,
                item.fallback_json
            ])?;
        }
    }
    tx.execute(
        "INSERT INTO playback_meta (
             id, current_track_id, current_track_path, current_track_json,
             current_index, shuffle_enabled, repeat_mode
         ) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
             current_track_id = excluded.current_track_id,
             current_track_path = excluded.current_track_path,
             current_track_json = excluded.current_track_json,
             current_index = excluded.current_index,
             shuffle_enabled = excluded.shuffle_enabled,
             repeat_mode = excluded.repeat_mode",
        params![
            current_track_id,
            current_track_path,
            current_track_json,
            current_index,
            if shuffle_enabled { 1i64 } else { 0i64 },
            repeat_mode,
        ],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn save_position_inner(
    conn: &Connection,
    position_secs: f64,
    duration_secs: f64,
) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO playback_meta (id, position_secs, duration_secs)
         VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET
             position_secs = excluded.position_secs,
             duration_secs = CASE WHEN excluded.duration_secs > 0.0 THEN excluded.duration_secs ELSE playback_meta.duration_secs END",
        params![position_secs, duration_secs],
    )?;
    Ok(())
}

pub fn load_state_inner(conn: &Connection) -> Result<Option<PersistedPlaybackState>, rusqlite::Error> {
    let meta_opt = conn
        .query_row(
            "SELECT current_track_id, current_track_path, current_track_json,
                    current_index, position_secs, duration_secs, shuffle_enabled, repeat_mode
             FROM playback_meta WHERE id = 1",
            [],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, f64>(4)?,
                    row.get::<_, f64>(5)?,
                    row.get::<_, i64>(6)? != 0,
                    row.get::<_, String>(7)?,
                ))
            },
        )
        .ok();

    let Some((
        current_track_id,
        current_track_path,
        current_track_json,
        current_index,
        position_secs,
        duration_secs,
        shuffle_enabled,
        repeat_mode,
    )) = meta_opt
    else {
        return Ok(None);
    };

    let mut stmt = conn.prepare(
        "SELECT queue_type, track_id, track_path, fallback_json
         FROM queue_items ORDER BY queue_type ASC, position ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            PersistedQueueItem {
                track_id: row.get(1)?,
                track_path: row.get(2)?,
                fallback_json: row.get(3)?,
            },
        ))
    })?;

    let mut queue = Vec::new();
    let mut user_queue = Vec::new();
    for r in rows {
        let (q_type, item) = r?;
        if q_type == "user_queue" {
            user_queue.push(item);
        } else {
            queue.push(item);
        }
    }

    Ok(Some(PersistedPlaybackState {
        current_track_id,
        current_track_path,
        current_track_json,
        current_index,
        position_secs,
        duration_secs,
        shuffle_enabled,
        repeat_mode,
        queue,
        user_queue,
    }))
}

pub fn init_db(app_handle: &AppHandle) {
    let conn = (|| -> Result<Connection, Box<dyn std::error::Error>> {
        let app_data_dir = app_handle.path().app_data_dir()?;
        std::fs::create_dir_all(&app_data_dir)?;
        let db_path = app_data_dir.join("playback_state.db");
        let conn = Connection::open(db_path)?;
        init_connection(&conn)?;
        Ok(conn)
    })();

    match conn {
        Ok(c) => {
            app_handle.manage(PlaybackStateDb {
                db: Mutex::new(Some(c)),
            });
        }
        Err(e) => {
            eprintln!("Warning: Failed to initialize playback_state database: {}", e);
            app_handle.manage(PlaybackStateDb {
                db: Mutex::new(None),
            });
        }
    }
}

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
    let mut guard = db_state.db.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_mut().ok_or("PlaybackStateDb unavailable")?;
    save_queue_inner(
        conn,
        &queue,
        &user_queue,
        current_index,
        current_track_id.as_deref(),
        current_track_path.as_deref(),
        current_track_json.as_deref(),
        shuffle_enabled,
        &repeat_mode,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_playback_position(
    db_state: State<'_, PlaybackStateDb>,
    position_secs: f64,
    duration_secs: f64,
) -> Result<(), String> {
    let guard = db_state.db.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_ref().ok_or("PlaybackStateDb unavailable")?;
    save_position_inner(conn, position_secs, duration_secs).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_playback_state(
    db_state: State<'_, PlaybackStateDb>,
) -> Result<Option<PersistedPlaybackState>, String> {
    let guard = db_state.db.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_ref().ok_or("PlaybackStateDb unavailable")?;
    load_state_inner(conn).map_err(|e| e.to_string())
}

pub fn flush_engine_position_on_exit(db_state: &PlaybackStateDb, engine: &GlobalAudioEngine) {
    let pos_secs = engine.current_position_ms.load(Ordering::Relaxed) as f64 / 1000.0;
    let dur_secs = engine.current_duration_ms.load(Ordering::Relaxed) as f64 / 1000.0;
    if pos_secs > 0.0 || dur_secs > 0.0 {
        if let Ok(guard) = db_state.db.lock() {
            if let Some(conn) = guard.as_ref() {
                let _ = save_position_inner(conn, pos_secs, dur_secs);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_save_and_load_playback_state_roundtrip() {
        let dir = std::env::temp_dir().join(format!("prism_pb_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("test_roundtrip.db");
        let _ = std::fs::remove_file(&db_path);

        let mut conn = Connection::open(&db_path).unwrap();
        init_connection(&conn).unwrap();

        let queue: Vec<PersistedQueueItem> = (0..5000)
            .map(|i| PersistedQueueItem {
                track_id: format!("id-{}", i),
                track_path: format!("C:/Music/Track_{}.flac", i),
                fallback_json: None,
            })
            .collect();
        let user_queue = vec![PersistedQueueItem {
            track_id: "uq-1".to_string(),
            track_path: "C:/Music/UpNext.mp3".to_string(),
            fallback_json: Some("{\"id\":\"uq-1\"}".to_string()),
        }];

        save_queue_inner(
            &mut conn,
            &queue,
            &user_queue,
            42,
            Some("id-42"),
            Some("C:/Music/Track_42.flac"),
            None,
            true,
            "all",
        )
        .unwrap();
        save_position_inner(&conn, 123.45, 240.0).unwrap();

        let loaded = load_state_inner(&conn).unwrap().unwrap();
        assert_eq!(loaded.queue.len(), 5000);
        assert_eq!(loaded.queue[42].track_id, "id-42");
        assert_eq!(loaded.user_queue.len(), 1);
        assert_eq!(loaded.user_queue[0].track_id, "uq-1");
        assert_eq!(loaded.current_index, 42);
        assert_eq!(loaded.current_track_id.as_deref(), Some("id-42"));
        assert!((loaded.position_secs - 123.45).abs() < 1e-6);
        assert!((loaded.duration_secs - 240.0).abs() < 1e-6);
        assert!(loaded.shuffle_enabled);
        assert_eq!(loaded.repeat_mode, "all");

        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_update_position_preserves_queue() {
        let mut conn = Connection::open_in_memory().unwrap();
        init_connection(&conn).unwrap();

        let queue = vec![
            PersistedQueueItem {
                track_id: "t1".to_string(),
                track_path: "C:/1.mp3".to_string(),
                fallback_json: None,
            },
            PersistedQueueItem {
                track_id: "t2".to_string(),
                track_path: "C:/2.mp3".to_string(),
                fallback_json: None,
            },
        ];

        save_queue_inner(&mut conn, &queue, &[], 1, Some("t2"), Some("C:/2.mp3"), None, false, "off").unwrap();
        save_position_inner(&conn, 55.25, 180.0).unwrap();

        let loaded = load_state_inner(&conn).unwrap().unwrap();
        assert_eq!(loaded.queue.len(), 2);
        assert_eq!(loaded.current_index, 1);
        assert!((loaded.position_secs - 55.25).abs() < 1e-6);
    }
}
