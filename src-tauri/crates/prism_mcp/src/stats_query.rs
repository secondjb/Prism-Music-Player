use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct StatCountItem {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    pub plays: i64,
    pub total_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListeningStatsSummary {
    pub range: String,
    pub total_plays: i64,
    pub total_listening_mins: f64,
    pub top_tracks: Vec<StatCountItem>,
    pub top_artists: Vec<StatCountItem>,
    pub top_genres: Vec<StatCountItem>,
    pub db_file: String,
}

fn find_stats_db(data_dir: &Path) -> Option<PathBuf> {
    let primary = data_dir.join("listening_stats.db");
    if primary.exists() {
        return Some(primary);
    }
    let fallback = data_dir.join("listening_history.db");
    if fallback.exists() {
        return Some(fallback);
    }
    None
}

fn range_to_sqlite_modifier(range: &str) -> Result<(&'static str, Option<&'static str>), String> {
    match range.trim().to_ascii_lowercase().as_str() {
        "" | "all" | "all_time" | "lifetime" => Ok(("all", None)),
        "7d" | "week" | "last_7_days" => Ok(("7d", Some("-7 days"))),
        "30d" | "month" | "last_30_days" => Ok(("30d", Some("-30 days"))),
        "90d" | "quarter" | "last_90_days" => Ok(("90d", Some("-90 days"))),
        "365d" | "year" | "last_year" => Ok(("365d", Some("-365 days"))),
        "today" | "1d" => Ok(("1d", Some("-1 days"))),
        other => Err(format!(
            "Unsupported range '{other}'. Use one of: 1d, 7d, 30d, 90d, 365d, all."
        )),
    }
}

pub fn query_listening_stats(
    data_dir: &Path,
    range: Option<&str>,
    limit: Option<usize>,
) -> Result<ListeningStatsSummary, String> {
    let (norm_range, modifier) = range_to_sqlite_modifier(range.unwrap_or("30d"))?;
    let eff_limit = limit.unwrap_or(15).clamp(1, 100) as i64;

    let Some(db_path) = find_stats_db(data_dir) else {
        return Err(format!(
            "No listening stats database found in '{}'. Play some music in Prism Desktop first.",
            data_dir.display()
        ));
    };

    let conn = Connection::open(&db_path).map_err(|e| format!("Failed to open stats DB: {e}"))?;
    conn.execute_batch("PRAGMA busy_timeout = 5000;")
        .map_err(|e| format!("Failed to configure busy_timeout on stats DB: {e}"))?;

    let (total_plays, total_ms): (i64, i64) = match modifier {
        Some(m) => conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(duration_ms), 0)
                 FROM listening_events
                 WHERE datetime(played_at) >= datetime('now', ?1)",
                params![m],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| format!("Failed querying stats totals: {e}"))?,
        None => conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(duration_ms), 0) FROM listening_events",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| format!("Failed querying stats totals: {e}"))?,
    };

    let top_tracks = query_top_tracks(&conn, modifier, eff_limit)?;
    let top_artists = query_top_artists(&conn, modifier, eff_limit)?;
    let top_genres = query_top_genres(&conn, modifier, eff_limit)?;

    Ok(ListeningStatsSummary {
        range: norm_range.to_string(),
        total_plays,
        total_listening_mins: ((total_ms as f64 / 60_000.0) * 10.0).round() / 10.0,
        top_tracks,
        top_artists,
        top_genres,
        db_file: db_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("listening_stats.db")
            .to_string(),
    })
}

fn query_top_tracks(
    conn: &Connection,
    modifier: Option<&str>,
    limit: i64,
) -> Result<Vec<StatCountItem>, String> {
    let sql_filtered = "SELECT song_title, artist_name, COUNT(*) AS plays, COALESCE(SUM(duration_ms), 0) AS total_ms
                        FROM listening_events
                        WHERE datetime(played_at) >= datetime('now', ?1)
                        GROUP BY song_title, artist_name
                        ORDER BY plays DESC, total_ms DESC
                        LIMIT ?2";
    let sql_all = "SELECT song_title, artist_name, COUNT(*) AS plays, COALESCE(SUM(duration_ms), 0) AS total_ms
                   FROM listening_events
                   GROUP BY song_title, artist_name
                   ORDER BY plays DESC, total_ms DESC
                   LIMIT ?1";

    let mut out = Vec::new();
    match modifier {
        Some(m) => {
            let mut stmt = conn.prepare(sql_filtered).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![m, limit], |r| {
                    Ok(StatCountItem {
                        name: r.get(0)?,
                        artist: Some(r.get(1)?),
                        plays: r.get(2)?,
                        total_ms: r.get(3)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        None => {
            let mut stmt = conn.prepare(sql_all).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![limit], |r| {
                    Ok(StatCountItem {
                        name: r.get(0)?,
                        artist: Some(r.get(1)?),
                        plays: r.get(2)?,
                        total_ms: r.get(3)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
    }
    Ok(out)
}

fn query_top_artists(
    conn: &Connection,
    modifier: Option<&str>,
    limit: i64,
) -> Result<Vec<StatCountItem>, String> {
    let sql_filtered = "SELECT artist_name, COUNT(*) AS plays, COALESCE(SUM(duration_ms), 0) AS total_ms
                        FROM listening_events
                        WHERE datetime(played_at) >= datetime('now', ?1)
                        GROUP BY artist_name
                        ORDER BY plays DESC, total_ms DESC
                        LIMIT ?2";
    let sql_all = "SELECT artist_name, COUNT(*) AS plays, COALESCE(SUM(duration_ms), 0) AS total_ms
                   FROM listening_events
                   GROUP BY artist_name
                   ORDER BY plays DESC, total_ms DESC
                   LIMIT ?1";

    let mut out = Vec::new();
    match modifier {
        Some(m) => {
            let mut stmt = conn.prepare(sql_filtered).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![m, limit], |r| {
                    Ok(StatCountItem {
                        name: r.get(0)?,
                        artist: None,
                        plays: r.get(1)?,
                        total_ms: r.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        None => {
            let mut stmt = conn.prepare(sql_all).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![limit], |r| {
                    Ok(StatCountItem {
                        name: r.get(0)?,
                        artist: None,
                        plays: r.get(1)?,
                        total_ms: r.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
    }
    Ok(out)
}

fn query_top_genres(
    conn: &Connection,
    modifier: Option<&str>,
    limit: i64,
) -> Result<Vec<StatCountItem>, String> {
    let sql_filtered = "SELECT genre, COUNT(*) AS plays, COALESCE(SUM(duration_ms), 0) AS total_ms
                        FROM listening_events
                        WHERE genre IS NOT NULL AND TRIM(genre) != ''
                          AND datetime(played_at) >= datetime('now', ?1)
                        GROUP BY genre
                        ORDER BY plays DESC, total_ms DESC
                        LIMIT ?2";
    let sql_all = "SELECT genre, COUNT(*) AS plays, COALESCE(SUM(duration_ms), 0) AS total_ms
                   FROM listening_events
                   WHERE genre IS NOT NULL AND TRIM(genre) != ''
                   GROUP BY genre
                   ORDER BY plays DESC, total_ms DESC
                   LIMIT ?1";

    let mut out = Vec::new();
    match modifier {
        Some(m) => {
            let mut stmt = conn.prepare(sql_filtered).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![m, limit], |r| {
                    Ok(StatCountItem {
                        name: r.get(0)?,
                        artist: None,
                        plays: r.get(1)?,
                        total_ms: r.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        None => {
            let mut stmt = conn.prepare(sql_all).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![limit], |r| {
                    Ok(StatCountItem {
                        name: r.get(0)?,
                        artist: None,
                        plays: r.get(1)?,
                        total_ms: r.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
    }
    Ok(out)
}
