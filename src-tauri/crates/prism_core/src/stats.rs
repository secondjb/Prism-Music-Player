use rusqlite::{Connection, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncListeningEvent {
    pub song_title: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    pub genre: Option<String>,
    pub duration_ms: i64,
    pub played_at: String,
}

pub fn insert_synced_events(conn: &Connection, events: &[SyncListeningEvent]) -> Result<usize, String> {
    if events.is_empty() {
        return Ok(0);
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut inserted = 0;
    {
        let mut stmt = tx
            .prepare_cached(
                "INSERT OR IGNORE INTO listening_events (song_title, artist_name, album_name, genre, duration_ms, played_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|e| e.to_string())?;
        for ev in events {
            let rows = stmt
                .execute(rusqlite::params![
                    ev.song_title,
                    ev.artist_name,
                    ev.album_name,
                    ev.genre,
                    ev.duration_ms,
                    ev.played_at
                ])
                .map_err(|e| e.to_string())?;
            inserted += rows;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(inserted)
}

pub fn fetch_synced_events_internal(conn: &Connection) -> Result<Vec<SyncListeningEvent>, String> {
    let mut stmt = conn.prepare(
        "SELECT song_title, artist_name, album_name, genre, duration_ms, played_at 
         FROM listening_events ORDER BY played_at DESC"
    ).map_err(|e| e.to_string())?;

    let events = stmt.query_map([], |row| {
        Ok(SyncListeningEvent {
            song_title: row.get(0)?,
            artist_name: row.get(1)?,
            album_name: row.get(2)?,
            genre: row.get(3)?,
            duration_ms: row.get(4)?,
            played_at: row.get(5)?,
        })
    }).map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for event in events {
        if let Ok(e) = event {
            result.push(e);
        }
    }
    Ok(result)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ListeningEvent {
    pub id: i64,
    pub song_title: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    pub genre: Option<String>,
    pub duration_ms: i64,
    pub played_at: String, // Stored as string ISO date from SQLite CURRENT_TIMESTAMP
}

pub struct DbState {
    pub db: Mutex<Option<Connection>>,
}

pub fn init_db(app_data_dir: &Path) -> DbState {
    let conn = (|| -> std::result::Result<Connection, Box<dyn std::error::Error>> {
        std::fs::create_dir_all(app_data_dir)?;

        let db_path = app_data_dir.join("listening_stats.db");
        let conn = Connection::open(db_path)?;

        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS listening_events (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 song_title TEXT NOT NULL,
                 artist_name TEXT NOT NULL,
                 album_name TEXT,
                 genre TEXT,
                 duration_ms INTEGER NOT NULL,
                 played_at DATETIME DEFAULT CURRENT_TIMESTAMP
             );",
        )?;

        let has_dedup_idx: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_listening_dedup')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);

        if !has_dedup_idx {
            conn.execute(
                "DELETE FROM listening_events
                 WHERE id NOT IN (
                     SELECT MIN(id)
                     FROM listening_events
                     GROUP BY song_title, artist_name, duration_ms, played_at
                 )",
                [],
            )?;
        }

        conn.execute_batch(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_dedup
                 ON listening_events(song_title, artist_name, duration_ms, played_at);
             CREATE INDEX IF NOT EXISTS idx_listening_played_at
                 ON listening_events(played_at DESC);",
        )?;

        Ok(conn)
    })();

    match conn {
        Ok(c) => DbState {
            db: Mutex::new(Some(c)),
        },
        Err(e) => {
            eprintln!("Warning: Failed to initialize stats database: {}", e);
            DbState {
                db: Mutex::new(None),
            }
        }
    }
}

impl DbState {
    pub fn log_listening_event(
        &self,
        song_title: &str,
        artist_name: &str,
        album_name: Option<&str>,
        genre: Option<&str>,
        duration_ms: i64,
    ) -> std::result::Result<(), String> {
        let lock = self.db.lock().map_err(|_| "Failed to acquire db lock")?;
        let conn = lock.as_ref().ok_or("Database not initialized")?;

        conn.execute(
            "INSERT INTO listening_events (song_title, artist_name, album_name, genre, duration_ms) 
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![song_title, artist_name, album_name, genre, duration_ms],
        )
        .map_err(|e| e.to_string())?;

        Ok(())
    }

    pub fn fetch_listening_events(&self) -> std::result::Result<Vec<ListeningEvent>, String> {
        let lock = self.db.lock().map_err(|_| "Failed to acquire db lock")?;
        let conn = lock.as_ref().ok_or("Database not initialized")?;

        let mut stmt = conn
            .prepare(
                "SELECT id, song_title, artist_name, album_name, genre, duration_ms, played_at 
                 FROM listening_events ORDER BY played_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let events = stmt
            .query_map([], |row| {
                Ok(ListeningEvent {
                    id: row.get(0)?,
                    song_title: row.get(1)?,
                    artist_name: row.get(2)?,
                    album_name: row.get(3)?,
                    genre: row.get(4)?,
                    duration_ms: row.get(5)?,
                    played_at: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut result = Vec::new();
        for event in events {
            match event {
                Ok(e) => result.push(e),
                Err(e) => return Err(e.to_string()),
            }
        }

        Ok(result)
    }

    pub fn delete_listening_history(&self) -> std::result::Result<(), String> {
        let lock = self.db.lock().map_err(|_| "Failed to acquire db lock")?;
        let conn = lock.as_ref().ok_or("Database not initialized")?;

        conn.execute("DELETE FROM listening_events", [])
            .map_err(|e| e.to_string())?;

        Ok(())
    }
}
