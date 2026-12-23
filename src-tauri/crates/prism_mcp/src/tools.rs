use std::sync::Arc;

use prism_core::dj_engine::{execute_dj_query, DjQuery};
use prism_core::library_db::{
    build_compact_curation_page, get_library_taxonomy, upsert_curated_tags, CuratedTrackTags,
};
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig,
};
use rmcp::{schemars, tool, tool_handler, tool_router, ErrorData, ServerHandler};
use serde::Deserialize;
use serde_json::Value;

use crate::bridge_client::{notify_tags_updated_best_effort, post_bridge_json, PrismMcpConfig};
use crate::stats_query::query_listening_stats;

pub const DEFAULT_CURATION_LIMIT: usize = 30;
pub const MAX_CURATION_LIMIT: usize = 40;

pub fn clamp_curation_limit(limit: Option<usize>) -> usize {
    match limit {
        None | Some(0) => DEFAULT_CURATION_LIMIT,
        Some(n) => n.min(MAX_CURATION_LIMIT),
    }
}

fn ok_json<T: serde::Serialize>(val: &T) -> Result<CallToolResult, ErrorData> {
    match serde_json::to_string(val) {
        Ok(json) => Ok(CallToolResult::success(vec![ContentBlock::text(json)])),
        Err(e) => Ok(CallToolResult::error(vec![ContentBlock::text(format!(
            "Failed to serialize tool response: {e}"
        ))])),
    }
}

fn tool_err(msg: impl Into<String>) -> Result<CallToolResult, ErrorData> {
    Ok(CallToolResult::error(vec![ContentBlock::text(msg.into())]))
}

// ---------------------------------------------------------------------------
// Tool Parameter Schemas
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct SearchLibraryParams {
    #[schemars(description = "Optional free-text search terms matched via SQLite FTS5 against title, artist, album, aliases, tags, and vibe_summary.")]
    pub query: Option<String>,
    #[schemars(description = "Canonical lowercase genres to include (e.g. [\"k-pop\", \"indie rock\"]).")]
    pub genres: Option<Vec<String>>,
    #[schemars(description = "Canonical lowercase genres to exclude.")]
    pub exclude_genres: Option<Vec<String>>,
    #[schemars(description = "Controlled mood tags to include.")]
    pub moods: Option<Vec<String>>,
    #[schemars(description = "Controlled mood tags to exclude.")]
    pub exclude_moods: Option<Vec<String>>,
    #[schemars(description = "Controlled activity tags to include.")]
    pub activities: Option<Vec<String>>,
    #[schemars(description = "Minimum BPM filter.")]
    pub bpm_min: Option<u32>,
    #[schemars(description = "Maximum BPM filter.")]
    pub bpm_max: Option<u32>,
    #[schemars(description = "Optional portable track_key to find harmonically/BPM compatible tracks around.")]
    pub seed_track_key: Option<String>,
    #[schemars(description = "Optional sort mode (e.g. 'relevance', 'bpm_asc', 'bpm_desc', 'energy_asc', 'energy_desc', 'year_desc', 'random').")]
    pub sort_by: Option<String>,
    #[schemars(description = "Maximum number of tracks to return.")]
    pub limit: Option<usize>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct GetUncuratedTracksParams {
    #[schemars(description = "Optional keyset pagination cursor returned as next_after_track_key from the previous page.")]
    pub after_track_key: Option<String>,
    #[schemars(description = "Page size (default 30, hard-capped at 40).")]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct CuratedTagInput {
    #[schemars(description = "Verbatim portable track_key from prism_get_uncurated_tracks.")]
    pub track_key: String,
    #[serde(default)]
    pub genres: Vec<String>,
    #[serde(default)]
    pub moods: Vec<String>,
    #[serde(default)]
    pub activities: Vec<String>,
    pub language: Option<String>,
    pub vocal_type: Option<String>,
    pub track_version: Option<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub energy: Option<u8>,
    #[schemars(description = "1 concise English sentence describing the track vibe (no raw numbers).")]
    #[serde(default)]
    pub vibe_summary: String,
    #[schemars(description = "One of: high, medium, low.")]
    pub confidence: Option<String>,
    #[schemars(description = "Optional source label; defaults to 'ai_batch'.")]
    pub source: Option<String>,
}

impl From<CuratedTagInput> for CuratedTrackTags {
    fn from(v: CuratedTagInput) -> Self {
        Self {
            track_key: v.track_key,
            genres: v.genres,
            moods: v.moods,
            activities: v.activities,
            language: v.language,
            vocal_type: v.vocal_type,
            track_version: v.track_version,
            aliases: v.aliases,
            energy: v.energy,
            corrected_bpm: None,
            corrected_key: None,
            vibe_summary: v.vibe_summary,
            confidence: v.confidence.unwrap_or_else(|| "medium".to_string()),
            source: v.source.unwrap_or_else(|| "ai_batch".to_string()),
            updated_at: 0,
        }
    }
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct UpsertTrackTagsParams {
    #[schemars(description = "Batch of curated tag objects (25-40 recommended). Never guess corrected_bpm or corrected_key.")]
    pub tags: Vec<CuratedTagInput>,
    #[schemars(description = "If true, overwrite user_edited rows. Default false.")]
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct GetListeningStatsParams {
    #[schemars(description = "Time window: 1d, 7d, 30d, 90d, 365d, or all (default: 30d).")]
    pub range: Option<String>,
    #[schemars(description = "Maximum items per category (default 15, max 100).")]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct GetPlaylistTracksParams {
    #[schemars(description = "Playlist ID returned by prism_list_playlists.")]
    pub playlist_id: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct QueueTracksParams {
    #[schemars(description = "Portable track_keys to queue.")]
    pub track_keys: Vec<String>,
    #[schemars(description = "Queue mode: 'play_now', 'next', or 'append' (default: 'append').")]
    pub mode: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct CreatePlaylistParams {
    #[schemars(description = "Name of the new playlist.")]
    pub name: String,
    #[schemars(description = "Initial portable track_keys for the playlist.")]
    #[serde(default)]
    pub track_keys: Vec<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ControlPlaybackParams {
    #[schemars(description = "Playback command (e.g. play, pause, toggle, next, previous, seek, volume, shuffle, repeat, sleep_timer).")]
    pub command: String,
    #[schemars(description = "Optional command value (e.g. seconds for seek, 0-1 for volume, minutes for sleep_timer).")]
    pub value: Option<Value>,
}

// ---------------------------------------------------------------------------
// Shared Tool Execution Helpers (directly unit-testable)
// ---------------------------------------------------------------------------

pub async fn exec_search_library(
    config: &PrismMcpConfig,
    params: SearchLibraryParams,
) -> Result<CallToolResult, ErrorData> {
    let dj_query = DjQuery {
        genres: params.genres.unwrap_or_default(),
        exclude_genres: params.exclude_genres.unwrap_or_default(),
        moods: params.moods.unwrap_or_default(),
        exclude_moods: params.exclude_moods.unwrap_or_default(),
        activities: params.activities.unwrap_or_default(),
        bpm_min: params.bpm_min,
        bpm_max: params.bpm_max,
        seed_track_key: params.seed_track_key,
        fts_terms: params
            .query
            .map(|q| q.split_whitespace().map(str::to_string).collect())
            .unwrap_or_default(),
        sort_by: params.sort_by,
        limit: params.limit,
        ..DjQuery::default()
    };
    let data_dir = config.data_dir.clone();
    match tokio::task::spawn_blocking(move || execute_dj_query(&data_dir, &dj_query)).await {
        Ok(Ok(res)) => ok_json(&res),
        Ok(Err(e)) => tool_err(e),
        Err(e) => tool_err(format!("Search task failed: {e}")),
    }
}

pub async fn exec_get_library_taxonomy(
    config: &PrismMcpConfig,
) -> Result<CallToolResult, ErrorData> {
    let data_dir = config.data_dir.clone();
    match tokio::task::spawn_blocking(move || get_library_taxonomy(&data_dir)).await {
        Ok(Ok(tax)) => ok_json(&tax),
        Ok(Err(e)) => tool_err(e),
        Err(e) => tool_err(format!("Taxonomy task failed: {e}")),
    }
}

pub async fn exec_get_uncurated_tracks(
    config: &PrismMcpConfig,
    params: GetUncuratedTracksParams,
) -> Result<CallToolResult, ErrorData> {
    let capped_limit = clamp_curation_limit(params.limit);
    let data_dir = config.data_dir.clone();
    let after = params.after_track_key;
    match tokio::task::spawn_blocking(move || {
        build_compact_curation_page(&data_dir, true, after.as_deref(), capped_limit)
    })
    .await
    {
        Ok(Ok(page)) => ok_json(&page),
        Ok(Err(e)) => tool_err(e),
        Err(e) => tool_err(format!("Uncurated tracks task failed: {e}")),
    }
}

pub async fn exec_upsert_track_tags(
    config: &PrismMcpConfig,
    params: UpsertTrackTagsParams,
) -> Result<CallToolResult, ErrorData> {
    if params.tags.is_empty() {
        return tool_err("tags array must not be empty");
    }
    let tags: Vec<CuratedTrackTags> = params.tags.into_iter().map(Into::into).collect();
    let force = params.force;
    let data_dir = config.data_dir.clone();
    let summary = match tokio::task::spawn_blocking(move || {
        upsert_curated_tags(&data_dir, &tags, force)
    })
    .await
    {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return tool_err(e),
        Err(e) => return tool_err(format!("Upsert tags task failed: {e}")),
    };

    // Best-effort refresh ping to live Desktop bridge (never fails the tool call).
    notify_tags_updated_best_effort(config).await;

    ok_json(&summary)
}

pub async fn exec_get_listening_stats(
    config: &PrismMcpConfig,
    params: GetListeningStatsParams,
) -> Result<CallToolResult, ErrorData> {
    let data_dir = config.data_dir.clone();
    match tokio::task::spawn_blocking(move || {
        query_listening_stats(&data_dir, params.range.as_deref(), params.limit)
    })
    .await
    {
        Ok(Ok(summary)) => ok_json(&summary),
        Ok(Err(e)) => tool_err(e),
        Err(e) => tool_err(format!("Listening stats task failed: {e}")),
    }
}

pub async fn exec_bridge_call(
    config: &PrismMcpConfig,
    path: &str,
    payload: &Value,
) -> Result<CallToolResult, ErrorData> {
    match post_bridge_json(config, path, payload).await {
        Ok(val) => ok_json(&val),
        Err(e) => tool_err(e),
    }
}

// ---------------------------------------------------------------------------
// Full MCP Server (11 tools)
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct PrismFullServer {
    config: Arc<PrismMcpConfig>,
    tool_router: ToolRouter<Self>,
}

impl PrismFullServer {
    pub fn new(config: Arc<PrismMcpConfig>) -> Self {
        Self {
            config,
            tool_router: Self::tool_router(),
        }
    }

    pub fn tool_names(&self) -> Vec<String> {
        self.tool_router
            .list_all()
            .into_iter()
            .map(|t| t.name.to_string())
            .collect()
    }
}

#[tool_router]
impl PrismFullServer {
    #[tool(description = "Search the Prism Desktop music library via SQLite FTS5, curated tags, BPM, and Camelot compatibility.")]
    async fn prism_search_library(
        &self,
        Parameters(params): Parameters<SearchLibraryParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_search_library(&self.config, params).await
    }

    #[tool(description = "Return distinct genres, moods, activities, languages, vocal types, track versions, and curation counts.")]
    async fn prism_get_library_taxonomy(&self) -> Result<CallToolResult, ErrorData> {
        exec_get_library_taxonomy(&self.config).await
    }

    #[tool(description = "Fetch a compact, keyset-paginated batch of uncurated tracks (default limit 30, hard cap 40).")]
    async fn prism_get_uncurated_tracks(
        &self,
        Parameters(params): Parameters<GetUncuratedTracksParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_get_uncurated_tracks(&self.config, params).await
    }

    #[tool(description = "Upsert a batch of curated track tags in a single SQLite transaction, update FTS5 by rowid, refresh backup JSON, and ping the live Desktop bridge.")]
    async fn prism_upsert_track_tags(
        &self,
        Parameters(params): Parameters<UpsertTrackTagsParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_upsert_track_tags(&self.config, params).await
    }

    #[tool(description = "Query listening history statistics directly from listening_stats.db (SQLite WAL).")]
    async fn prism_get_listening_stats(
        &self,
        Parameters(params): Parameters<GetListeningStatsParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_get_listening_stats(&self.config, params).await
    }

    #[tool(description = "List all playlists from the running Prism Desktop app via the 127.0.0.1:9877 loopback bridge.")]
    async fn prism_list_playlists(&self) -> Result<CallToolResult, ErrorData> {
        exec_bridge_call(&self.config, "/rpc/list_playlists", &serde_json::json!({})).await
    }

    #[tool(description = "Get tracks inside a playlist from the running Prism Desktop app via the 127.0.0.1:9877 loopback bridge.")]
    async fn prism_get_playlist_tracks(
        &self,
        Parameters(params): Parameters<GetPlaylistTracksParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_bridge_call(
            &self.config,
            "/rpc/get_playlist_tracks",
            &serde_json::json!({ "playlist_id": params.playlist_id }),
        )
        .await
    }

    #[tool(description = "Get current playback state from the running Prism Desktop app via the 127.0.0.1:9877 loopback bridge.")]
    async fn prism_get_playback_state(&self) -> Result<CallToolResult, ErrorData> {
        exec_bridge_call(&self.config, "/rpc/get_playback_state", &serde_json::json!({})).await
    }

    #[tool(description = "Queue tracks in the running Prism Desktop app via the 127.0.0.1:9877 loopback bridge.")]
    async fn prism_queue_tracks(
        &self,
        Parameters(params): Parameters<QueueTracksParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_bridge_call(
            &self.config,
            "/rpc/queue_tracks",
            &serde_json::json!({
                "track_keys": params.track_keys,
                "mode": params.mode.unwrap_or_else(|| "append".to_string())
            }),
        )
        .await
    }

    #[tool(description = "Create a playlist in the running Prism Desktop app via the 127.0.0.1:9877 loopback bridge.")]
    async fn prism_create_playlist(
        &self,
        Parameters(params): Parameters<CreatePlaylistParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_bridge_call(
            &self.config,
            "/rpc/create_playlist",
            &serde_json::json!({
                "name": params.name,
                "track_keys": params.track_keys
            }),
        )
        .await
    }

    #[tool(description = "Control playback in the running Prism Desktop app via the 127.0.0.1:9877 loopback bridge.")]
    async fn prism_control_playback(
        &self,
        Parameters(params): Parameters<ControlPlaybackParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_bridge_call(
            &self.config,
            "/rpc/control_playback",
            &serde_json::json!({
                "command": params.command,
                "value": params.value
            }),
        )
        .await
    }
}

#[tool_handler]
impl ServerHandler for PrismFullServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("prism_mcp", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Prism Desktop MCP server: search library via SQLite WAL, curate tags in batches of 25-40, query listening stats, and control live Desktop playback via 127.0.0.1:9877.",
            )
    }
}

// ---------------------------------------------------------------------------
// Curate-Only MCP Server (3 tools: #2, #3, #4)
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct PrismCurateServer {
    config: Arc<PrismMcpConfig>,
    tool_router: ToolRouter<Self>,
}

impl PrismCurateServer {
    pub fn new(config: Arc<PrismMcpConfig>) -> Self {
        Self {
            config,
            tool_router: Self::tool_router(),
        }
    }

    pub fn tool_names(&self) -> Vec<String> {
        self.tool_router
            .list_all()
            .into_iter()
            .map(|t| t.name.to_string())
            .collect()
    }
}

#[tool_router]
impl PrismCurateServer {
    #[tool(description = "Return distinct genres, moods, activities, languages, vocal types, track versions, and curation counts.")]
    async fn prism_get_library_taxonomy(&self) -> Result<CallToolResult, ErrorData> {
        exec_get_library_taxonomy(&self.config).await
    }

    #[tool(description = "Fetch a compact, keyset-paginated batch of uncurated tracks (default limit 30, hard cap 40).")]
    async fn prism_get_uncurated_tracks(
        &self,
        Parameters(params): Parameters<GetUncuratedTracksParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_get_uncurated_tracks(&self.config, params).await
    }

    #[tool(description = "Upsert a batch of curated track tags in a single SQLite transaction, update FTS5 by rowid, refresh backup JSON, and ping the live Desktop bridge.")]
    async fn prism_upsert_track_tags(
        &self,
        Parameters(params): Parameters<UpsertTrackTagsParams>,
    ) -> Result<CallToolResult, ErrorData> {
        exec_upsert_track_tags(&self.config, params).await
    }
}

#[tool_handler]
impl ServerHandler for PrismCurateServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("prism_mcp", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Prism Desktop MCP server (curate mode): call prism_get_library_taxonomy once, paginate prism_get_uncurated_tracks (25-40/batch), and write tags via prism_upsert_track_tags with force=false.",
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use prism_core::library_db::{compute_track_key, save_all_tracks, CURATED_TAGS_BACKUP_FILE};
    use prism_core::metadata::TrackMetadata;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

    fn temp_data_dir(prefix: &str) -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("{}_{}_{}", prefix, std::process::id(), id));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_track(idx: usize, title: &str, artist: &str, duration_secs: f64) -> TrackMetadata {
        TrackMetadata {
            id: format!("t-{idx}"),
            path: format!("C:\\Music\\{idx}.flac"),
            title: title.to_string(),
            artist: artist.to_string(),
            artists: Some(vec![artist.to_string()]),
            album: "Test Album".to_string(),
            duration_secs,
            sample_rate: 44100,
            bit_depth: 16,
            channels: 2,
            bit_rate_kbps: Some(900),
            replay_gain_db: Some(-4.0),
            replay_gain_peak: Some(0.9),
            replay_gain_album_db: None,
            replay_gain_album_peak: None,
            unsynced_lyrics: Some("secret lyrics should be stripped".to_string()),
            genre: Some("Pop".to_string()),
            year: Some(2024),
            date: Some("2024-01-01".to_string()),
            key: Some("Am".to_string()),
            bpm: Some(120),
            embedded_art_base64: None,
            missing_since: None,
        }
    }

    #[test]
    fn curate_mode_exposes_only_tools_2_3_4() {
        let cfg = Arc::new(PrismMcpConfig {
            data_dir: temp_data_dir("prism_mcp_curate"),
            bridge_port: 9877,
            auth_token: None,
            curate_only: true,
        });
        let curate = PrismCurateServer::new(cfg.clone());
        let mut names = curate.tool_names();
        names.sort();
        assert_eq!(
            names,
            vec![
                "prism_get_library_taxonomy",
                "prism_get_uncurated_tracks",
                "prism_upsert_track_tags",
            ]
        );

        let full = PrismFullServer::new(cfg);
        assert_eq!(full.tool_names().len(), 11);
    }

    #[tokio::test]
    async fn uncurated_tracks_limit_hard_capped_at_40() {
        let dir = temp_data_dir("prism_mcp_cap");
        let tracks: Vec<TrackMetadata> = (0..55)
            .map(|i| make_track(i, &format!("Song {i:02}"), "Artist", 180.0))
            .collect();
        save_all_tracks(&dir, &tracks).unwrap();

        let cfg = PrismMcpConfig {
            data_dir: dir.clone(),
            bridge_port: 59991,
            auth_token: None,
            curate_only: true,
        };

        // Request 100 -> hard-capped at 40
        let res = exec_get_uncurated_tracks(
            &cfg,
            GetUncuratedTracksParams {
                after_track_key: None,
                limit: Some(100),
            },
        )
        .await
        .unwrap();
        assert_ne!(res.is_error, Some(true));
        let text = res.content[0].as_text().unwrap().text.clone();
        let json: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["tracks"].as_array().unwrap().len(), 40);
        assert_eq!(json["remaining_uncurated"].as_u64().unwrap(), 55);

        // Default limit (None) -> 30
        let res_def = exec_get_uncurated_tracks(
            &cfg,
            GetUncuratedTracksParams {
                after_track_key: None,
                limit: None,
            },
        )
        .await
        .unwrap();
        let text_def = res_def.content[0].as_text().unwrap().text.clone();
        let json_def: Value = serde_json::from_str(&text_def).unwrap();
        assert_eq!(json_def["tracks"].as_array().unwrap().len(), 30);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn upsert_track_tags_writes_tags_and_backup_and_returns_summary() {
        let dir = temp_data_dir("prism_mcp_upsert");
        let tracks = vec![
            make_track(1, "Alpha", "Artist A", 200.0),
            make_track(2, "Beta", "Artist B", 210.0),
        ];
        save_all_tracks(&dir, &tracks).unwrap();

        let key1 = compute_track_key("Artist A", "Alpha", 200.0);
        let cfg = PrismMcpConfig {
            data_dir: dir.clone(),
            bridge_port: 59992,
            auth_token: Some("unused-offline-token".to_string()),
            curate_only: true,
        };

        let res = exec_upsert_track_tags(
            &cfg,
            UpsertTrackTagsParams {
                tags: vec![
                    CuratedTagInput {
                        track_key: key1,
                        genres: vec!["k-pop".to_string()],
                        moods: vec!["energetic".to_string()],
                        activities: vec!["workout".to_string()],
                        language: Some("ko".to_string()),
                        vocal_type: Some("vocal".to_string()),
                        track_version: Some("original".to_string()),
                        aliases: vec![],
                        energy: Some(8),
                        vibe_summary: "Bright upbeat synth pop track with driving drums.".to_string(),
                        confidence: Some("high".to_string()),
                        source: Some("ai_batch".to_string()),
                    },
                    CuratedTagInput {
                        track_key: "nonexistent|track|100".to_string(),
                        genres: vec!["pop".to_string()],
                        moods: vec![],
                        activities: vec![],
                        language: None,
                        vocal_type: None,
                        track_version: None,
                        aliases: vec![],
                        energy: None,
                        vibe_summary: "Unknown track.".to_string(),
                        confidence: Some("low".to_string()),
                        source: None,
                    },
                ],
                force: false,
            },
        )
        .await
        .unwrap();

        assert_ne!(res.is_error, Some(true));
        let text = res.content[0].as_text().unwrap().text.clone();
        let json: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["updated"].as_u64().unwrap(), 1);
        assert_eq!(json["skipped_user_edited"].as_u64().unwrap(), 0);
        assert_eq!(json["rejected_keys"].as_array().unwrap().len(), 1);
        assert_eq!(json["remaining_uncurated"].as_u64().unwrap(), 1);

        let backup_path = dir.join(CURATED_TAGS_BACKUP_FILE);
        assert!(backup_path.exists(), "curated_tags_backup.json must be written");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn offline_bridge_returns_tool_level_error() {
        let dir = temp_data_dir("prism_mcp_offline");
        let cfg = PrismMcpConfig {
            data_dir: dir.clone(),
            bridge_port: 59993,
            auth_token: Some("dummy-token-0123456789abcdef0123456789".to_string()),
            curate_only: false,
        };

        let res = exec_bridge_call(&cfg, "/rpc/get_playback_state", &serde_json::json!({}))
            .await
            .expect("must return Ok(CallToolResult::error), not Err(ErrorData)");
        assert_eq!(res.is_error, Some(true));
        let msg = &res.content[0].as_text().unwrap().text;
        assert!(msg.to_lowercase().contains("offline") || msg.to_lowercase().contains("bridge"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
