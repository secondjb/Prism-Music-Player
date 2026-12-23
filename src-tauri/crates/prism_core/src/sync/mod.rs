pub mod bridge;
pub mod discovery;

pub use bridge::*;
pub use discovery::*;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use base64::prelude::*;
use futures::{SinkExt, StreamExt};
use mdns_sd::ServiceDaemon;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::accept_hdr_async;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

use crate::events::{CoreEvent, CoreEventSink};
use crate::stats::DbState;

pub use crate::stats::SyncListeningEvent;

const HEARTBEAT_PING_INTERVAL: Duration = Duration::from_secs(4);
const WS_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const AUTH_READ_TIMEOUT: Duration = Duration::from_secs(12);
const PRE_AUTH_HANDSHAKE_GRACE: Duration = Duration::from_millis(250);
const WATCHDOG_INTERVAL: Duration = Duration::from_secs(10);

/// Constant-time string comparison to defend against timing side-channel attacks on tokens.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);
const MAX_RATE_LIMIT_ENTRIES: usize = 1024;

/// In-memory rate limiter tracking failed authentication attempts per IP.
pub struct AuthRateLimiter {
    attempts: RwLock<HashMap<std::net::IpAddr, (u32, Instant)>>,
}

impl AuthRateLimiter {
    pub fn new() -> Self {
        Self {
            attempts: RwLock::new(HashMap::new()),
        }
    }

    pub fn is_ip_blocked(&self, ip: &std::net::IpAddr) -> bool {
        let mut attempts = self.attempts.write();
        attempts.retain(|_, (_, last_attempt)| last_attempt.elapsed() < RATE_LIMIT_WINDOW);
        if let Some(&(count, last_attempt)) = attempts.get(ip) {
            if count >= 5 && last_attempt.elapsed() < RATE_LIMIT_WINDOW {
                return true;
            }
        }
        false
    }

    pub fn record_failure(&self, ip: std::net::IpAddr) {
        let mut attempts = self.attempts.write();
        let now = Instant::now();
        attempts.retain(|_, (_, last_attempt)| last_attempt.elapsed() < RATE_LIMIT_WINDOW);

        if !attempts.contains_key(&ip) && attempts.len() >= MAX_RATE_LIMIT_ENTRIES {
            if let Some(oldest_ip) = attempts
                .iter()
                .min_by_key(|(_, (_, ts))| *ts)
                .map(|(k, _)| *k)
            {
                attempts.remove(&oldest_ip);
            }
        }

        let entry = attempts.entry(ip).or_insert((0, now));
        if entry.1.elapsed() >= RATE_LIMIT_WINDOW {
            *entry = (1, now);
        } else {
            entry.0 += 1;
            entry.1 = now;
        }
    }

    pub fn record_success(&self, ip: &std::net::IpAddr) {
        let mut attempts = self.attempts.write();
        attempts.remove(ip);
    }
}

/// Pre-Shared Key (PSK) Stream Cipher using SHA-256 in counter mode (CTR).
pub fn encrypt_payload(plaintext: &[u8], token: &str) -> (String, String) {
    use rand::RngCore;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let ciphertext = apply_stream_keystream(plaintext, token.as_bytes(), &nonce_bytes);
    let nonce_b64 = BASE64_STANDARD.encode(&nonce_bytes);
    let data_b64 = BASE64_STANDARD.encode(&ciphertext);

    (nonce_b64, data_b64)
}

pub fn decrypt_payload(nonce_b64: &str, data_b64: &str, token: &str) -> Result<Vec<u8>, String> {
    let nonce_bytes = BASE64_STANDARD.decode(nonce_b64).map_err(|e| e.to_string())?;
    let ciphertext = BASE64_STANDARD.decode(data_b64).map_err(|e| e.to_string())?;

    let plaintext = apply_stream_keystream(&ciphertext, token.as_bytes(), &nonce_bytes);
    Ok(plaintext)
}

fn apply_stream_keystream(data: &[u8], token: &[u8], nonce: &[u8]) -> Vec<u8> {
    let mut result = Vec::with_capacity(data.len());
    let mut counter: u32 = 0;
    let mut offset = 0;

    let mut base_hasher = Sha256::new();
    base_hasher.update(token);
    base_hasher.update(nonce);

    while offset < data.len() {
        let mut hasher = base_hasher.clone();
        hasher.update(&counter.to_be_bytes());
        let block = hasher.finalize();

        let chunk_size = std::cmp::min(block.len(), data.len() - offset);
        for i in 0..chunk_size {
            result.push(data[offset + i] ^ block[i]);
        }
        offset += chunk_size;
        counter += 1;
    }

    result
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestTrackEntry {
    pub filename: String,
    pub title: String,
    pub artist: String,
    #[serde(rename = "sizeBytes", default)]
    pub size_bytes: i64,
    #[serde(rename = "durationSecs", default)]
    pub duration_secs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum SyncFrame {
    #[serde(rename = "handshake_req")]
    HandshakeReq {
        #[serde(rename = "clientToken")]
        client_token: String,
        #[serde(rename = "deviceName")]
        device_name: String,
        #[serde(rename = "clientVersion", default = "default_client_version")]
        client_version: String,
        #[serde(rename = "deviceId", default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
        #[serde(rename = "statsOnly", default, skip_serializing_if = "Option::is_none")]
        stats_only: Option<bool>,
    },
    #[serde(rename = "handshake_resp")]
    HandshakeResp {
        #[serde(rename = "isApproved")]
        is_approved: bool,
        #[serde(rename = "serverDeviceName")]
        server_device_name: String,
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "deviceId", default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
        #[serde(rename = "statsOnly", default, skip_serializing_if = "Option::is_none")]
        stats_only: Option<bool>,
    },
    #[serde(rename = "sync_mode_update")]
    SyncModeUpdate {
        #[serde(rename = "statsOnly")]
        stats_only: bool,
        #[serde(rename = "senderDeviceId", default, skip_serializing_if = "Option::is_none")]
        sender_device_id: Option<String>,
    },
    #[serde(rename = "sync_mode_query")]
    SyncModeQuery {
        #[serde(rename = "senderDeviceId", default, skip_serializing_if = "Option::is_none")]
        sender_device_id: Option<String>,
    },
    #[serde(rename = "state_sync")]
    StateSync {
        #[serde(rename = "playbackState")]
        playback_state: serde_json::Value,
    },
    #[serde(rename = "queue_sync")]
    QueueSync {
        queue: Vec<serde_json::Value>,
        #[serde(rename = "currentIndex")]
        current_index: usize,
    },
    #[serde(rename = "command")]
    Command {
        action: String,
        #[serde(rename = "seekPositionMs", default)]
        seek_position_ms: Option<i64>,
        #[serde(default)]
        volume: Option<f32>,
        #[serde(rename = "repeatMode", default)]
        repeat_mode: Option<String>,
        #[serde(rename = "trackTitle", default)]
        track_title: Option<String>,
        #[serde(rename = "trackArtist", default)]
        track_artist: Option<String>,
        #[serde(rename = "trackFilename", default)]
        track_filename: Option<String>,
        #[serde(rename = "trackUri", default)]
        track_uri: Option<String>,
        #[serde(rename = "queueFilenames", default)]
        queue_filenames: Option<Vec<String>>,
        #[serde(rename = "sleepTimerMode", default)]
        sleep_timer_mode: Option<String>,
        #[serde(rename = "sleepTimerValue", default)]
        sleep_timer_value: Option<i64>,
        #[serde(default)]
        index: Option<usize>,
        #[serde(rename = "fromIndex", default)]
        from_index: Option<usize>,
        #[serde(rename = "toIndex", default)]
        to_index: Option<usize>,
    },
    #[serde(rename = "swap_device")]
    SwapDevice {
        #[serde(rename = "targetDeviceId")]
        target_device_id: String,
    },
    #[serde(rename = "stats_sync")]
    StatsSync {
        events: Vec<SyncListeningEvent>,
    },
    #[serde(rename = "track_not_found")]
    TrackNotFound {
        #[serde(rename = "trackTitle")]
        track_title: String,
        #[serde(rename = "trackArtist")]
        track_artist: String,
        #[serde(rename = "trackFilename")]
        track_filename: String,
    },
    #[serde(rename = "manifest_req")]
    ManifestReq {
        #[serde(rename = "clientType", default = "default_client_type")]
        client_type: String,
    },
    #[serde(rename = "manifest_resp")]
    ManifestResp {
        tracks: Vec<ManifestTrackEntry>,
    },
    #[serde(rename = "file_chunk")]
    FileChunk {
        #[serde(rename = "fileId")]
        file_id: String,
        #[serde(rename = "chunkIndex")]
        chunk_index: usize,
        #[serde(rename = "totalChunks")]
        total_chunks: usize,
        #[serde(rename = "dataBase64")]
        data_base64: String,
        #[serde(rename = "sizeBytes")]
        size_bytes: i64,
        #[serde(rename = "isLast")]
        is_last: bool,
    },
    #[serde(rename = "routing_sync")]
    RoutingSync {
        #[serde(rename = "isDesktopEnabled")]
        is_desktop_enabled: bool,
        #[serde(rename = "isCompanionEnabled")]
        is_companion_enabled: bool,
        #[serde(rename = "starredDeviceId", default)]
        starred_device_id: Option<String>,
    },
    #[serde(rename = "playlist_sync")]
    PlaylistSync {
        playlists: Vec<serde_json::Value>,
    },
    #[serde(rename = "enc")]
    Encrypted {
        n: String,
        d: String,
    },
    #[serde(rename = "disconnect")]
    Disconnect {
        #[serde(default)]
        reason: String,
    },
}

fn default_client_type() -> String {
    "desktop".to_string()
}

fn default_client_version() -> String {
    "1.0.0".to_string()
}

#[derive(Deserialize)]
struct FrameTypeProbe<'a> {
    #[serde(rename = "type")]
    frame_type: &'a str,
}

/// Returns true when the frame type belongs to playback/queue/command/routing and must be suppressed in stats-only mode.
pub fn should_suppress_frame_type_in_stats_only(frame_type: &str) -> bool {
    matches!(
        frame_type,
        "state_sync" | "queue_sync" | "command" | "swap_device" | "routing_sync"
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pSyncInfo {
    pub is_running: bool,
    pub host: String,
    pub port: u16,
    pub token: String,
    pub pairing_uri: String,
    pub raw_pairing_string: String,
    pub device_name: String,
    pub device_id: String,
    pub connected_clients: usize,
    pub active_device_id: String,
    pub stats_only_sync: bool,
    pub bound_ports: Vec<u16>,
}

pub struct ActivePeerSession {
    pub device_id: Option<String>,
    pub device_name: String,
    pub peer_ip: std::net::IpAddr,
    pub cancel_tx: Option<tokio::sync::oneshot::Sender<()>>,
}

pub struct SyncState {
    pub token: RwLock<String>,
    pub port: u16,
    pub local_ip: RwLock<String>,
    pub device_name: String,
    pub device_id: String,
    pub config_dir: Option<std::path::PathBuf>,
    pub active_device_id: RwLock<String>,
    pub connected_clients: Arc<AtomicUsize>,
    pub local_stats_only: AtomicBool,
    pub peer_stats_only_map: RwLock<HashMap<u64, bool>>,
    pub active_sessions: RwLock<HashMap<u64, ActivePeerSession>>,
    pub next_conn_seq: AtomicU64,
    pub bound_ports: RwLock<Vec<u16>>,
    pub discovered_peers: RwLock<HashMap<String, DiscoveredPeer>>,
    pub broadcast_tx: tokio::sync::broadcast::Sender<String>,
    pub session_generation: tokio::sync::watch::Sender<u64>,
    pub mdns_daemon: RwLock<Option<ServiceDaemon>>,
    pub rate_limiter: Arc<AuthRateLimiter>,
}

impl SyncState {
    pub fn new(port: u16) -> Self {
        let (broadcast_tx, _) = tokio::sync::broadcast::channel(256);
        let (session_generation, _) = tokio::sync::watch::channel(0u64);
        let hostname = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "Desktop".to_string());
        let device_name = format!("Prism Desktop ({})", hostname);

        let (local_ip, _) = detect_lan_ipv4_and_all();
        let config_dir = get_sync_config_dir();
        let token = get_or_create_persistent_token();
        let device_id = get_or_create_persistent_device_id();
        let local_stats_only = config_dir
            .as_ref()
            .map(|d| load_persistent_stats_only_at(&d.join("p2p_stats_only.txt")))
            .unwrap_or(false);

        Self {
            token: RwLock::new(token),
            port,
            local_ip: RwLock::new(local_ip),
            device_name,
            device_id,
            config_dir,
            active_device_id: RwLock::new("desktop".to_string()),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            local_stats_only: AtomicBool::new(local_stats_only),
            peer_stats_only_map: RwLock::new(HashMap::new()),
            active_sessions: RwLock::new(HashMap::new()),
            next_conn_seq: AtomicU64::new(1),
            bound_ports: RwLock::new(Vec::new()),
            discovered_peers: RwLock::new(HashMap::new()),
            broadcast_tx,
            session_generation,
            mdns_daemon: RwLock::new(None),
            rate_limiter: Arc::new(AuthRateLimiter::new()),
        }
    }

    pub fn new_for_test(port: u16, token: String) -> Self {
        let (broadcast_tx, _) = tokio::sync::broadcast::channel(256);
        let (session_generation, _) = tokio::sync::watch::channel(0u64);
        Self {
            token: RwLock::new(token),
            port,
            local_ip: RwLock::new("127.0.0.1".to_string()),
            device_name: "Prism Test Desktop".to_string(),
            device_id: generate_uuid_v4(),
            config_dir: None,
            active_device_id: RwLock::new("desktop".to_string()),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            local_stats_only: AtomicBool::new(false),
            peer_stats_only_map: RwLock::new(HashMap::new()),
            active_sessions: RwLock::new(HashMap::new()),
            next_conn_seq: AtomicU64::new(1),
            bound_ports: RwLock::new(Vec::new()),
            discovered_peers: RwLock::new(HashMap::new()),
            broadcast_tx,
            session_generation,
            mdns_daemon: RwLock::new(None),
            rate_limiter: Arc::new(AuthRateLimiter::new()),
        }
    }

    pub fn local_stats_only(&self) -> bool {
        self.local_stats_only.load(Ordering::SeqCst)
    }

    pub fn peer_stats_only(&self) -> bool {
        self.peer_stats_only_map.read().values().any(|&v| v)
    }

    pub fn is_effective_stats_only(&self) -> bool {
        self.local_stats_only() || self.peer_stats_only()
    }

    pub fn set_local_stats_only_in_memory(&self, enabled: bool) {
        self.local_stats_only.store(enabled, Ordering::SeqCst);
        if enabled {
            *self.active_device_id.write() = "desktop".to_string();
        }
    }

    pub fn set_local_stats_only(&self, enabled: bool, event_sink: &dyn CoreEventSink) {
        self.set_local_stats_only_in_memory(enabled);
        if let Some(ref dir) = self.config_dir {
            save_persistent_stats_only_at(&dir.join("p2p_stats_only.txt"), enabled);
        }

        let update_frame = SyncFrame::SyncModeUpdate {
            stats_only: enabled,
            sender_device_id: Some(self.device_id.clone()),
        };
        if let Ok(json) = serde_json::to_string(&update_frame) {
            let _ = self.broadcast_tx.send(json);
        }

        if !enabled {
            let query_frame = SyncFrame::SyncModeQuery {
                sender_device_id: Some(self.device_id.clone()),
            };
            if let Ok(json) = serde_json::to_string(&query_frame) {
                let _ = self.broadcast_tx.send(json);
            }
            if !self.is_effective_stats_only() && self.connected_clients.load(Ordering::SeqCst) > 0 {
                event_sink.emit(CoreEvent::P2pRequestStateSync);
            }
        }
    }

    /// Broadcasts a JSON frame while enforcing stats-only isolation on playback/queue/command/routing frames.
    pub fn broadcast_frame_json(&self, frame_json: &str) {
        if self.is_effective_stats_only() {
            if let Ok(probe) = serde_json::from_str::<FrameTypeProbe>(frame_json) {
                if should_suppress_frame_type_in_stats_only(probe.frame_type) {
                    return;
                }
            }
        }
        let _ = self.broadcast_tx.send(frame_json.to_string());
    }

    pub fn record_discovered_peer(&self, peer: DiscoveredPeer) {
        if peer.device_id.is_empty() || peer.device_id == self.device_id {
            return;
        }
        let mut map = self.discovered_peers.write();
        if map.len() > 128 && !map.contains_key(&peer.device_id) {
            if let Some(oldest) = map
                .iter()
                .min_by_key(|(_, p)| p.last_seen_ms)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest);
            }
        }
        map.insert(peer.device_id.clone(), peer);
    }

    pub fn recent_discovered_peers(&self, max_age: Duration) -> Vec<DiscoveredPeer> {
        let cutoff = now_unix_ms().saturating_sub(max_age.as_millis() as u64);
        let mut map = self.discovered_peers.write();
        map.retain(|_, p| p.last_seen_ms >= cutoff);
        map.values().cloned().collect()
    }

    fn register_authenticated_session(
        &self,
        conn_id: u64,
        device_id: Option<String>,
        device_name: String,
        peer_ip: std::net::IpAddr,
        cancel_tx: tokio::sync::oneshot::Sender<()>,
        peer_stats_only: bool,
        event_sink: &dyn CoreEventSink,
    ) -> usize {
        let norm_dev_id = device_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let mut evicted_ids = Vec::new();
        let count = {
            let mut sessions = self.active_sessions.write();
            if let Some(ref did) = norm_dev_id {
                let dup_keys: Vec<u64> = sessions
                    .iter()
                    .filter(|(&k, s)| k != conn_id && s.device_id.as_deref() == Some(did.as_str()))
                    .map(|(&k, _)| k)
                    .collect();
                for k in dup_keys {
                    if let Some(mut old) = sessions.remove(&k) {
                        if let Some(tx) = old.cancel_tx.take() {
                            let _ = tx.send(());
                        }
                        evicted_ids.push(k);
                    }
                }
            }
            sessions.insert(
                conn_id,
                ActivePeerSession {
                    device_id: norm_dev_id,
                    device_name,
                    peer_ip,
                    cancel_tx: Some(cancel_tx),
                },
            );
            sessions.len()
        };

        {
            let mut map = self.peer_stats_only_map.write();
            for old_id in evicted_ids {
                map.remove(&old_id);
            }
            map.insert(conn_id, peer_stats_only);
        }

        let prev = self.connected_clients.swap(count, Ordering::SeqCst);
        if prev != count {
            event_sink.emit(CoreEvent::P2pClientCountChanged(count));
        }
        count
    }

    fn update_session_after_handshake(
        &self,
        conn_id: u64,
        device_id: Option<String>,
        device_name: String,
        peer_stats_only: bool,
        event_sink: &dyn CoreEventSink,
    ) -> usize {
        let norm_dev_id = device_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let mut evicted_ids = Vec::new();
        let count = {
            let mut sessions = self.active_sessions.write();
            if let Some(ref did) = norm_dev_id {
                let dup_keys: Vec<u64> = sessions
                    .iter()
                    .filter(|(&k, s)| k != conn_id && s.device_id.as_deref() == Some(did.as_str()))
                    .map(|(&k, _)| k)
                    .collect();
                for k in dup_keys {
                    if let Some(mut old) = sessions.remove(&k) {
                        if let Some(tx) = old.cancel_tx.take() {
                            let _ = tx.send(());
                        }
                        evicted_ids.push(k);
                    }
                }
            }
            if let Some(session) = sessions.get_mut(&conn_id) {
                if norm_dev_id.is_some() {
                    session.device_id = norm_dev_id;
                }
                if !device_name.trim().is_empty() {
                    session.device_name = device_name;
                }
            }
            sessions.len()
        };

        {
            let mut map = self.peer_stats_only_map.write();
            for old_id in evicted_ids {
                map.remove(&old_id);
            }
            map.insert(conn_id, peer_stats_only);
        }

        let prev = self.connected_clients.swap(count, Ordering::SeqCst);
        if prev != count {
            event_sink.emit(CoreEvent::P2pClientCountChanged(count));
        }
        count
    }

    fn remove_session(&self, conn_id: u64, event_sink: &dyn CoreEventSink) {
        let removed = self.active_sessions.write().remove(&conn_id).is_some();
        let prev_peer_stats_only = self.peer_stats_only();
        self.peer_stats_only_map.write().remove(&conn_id);
        let next_peer_stats_only = self.peer_stats_only();

        if removed {
            let remaining = self.active_sessions.read().len();
            self.connected_clients.store(remaining, Ordering::SeqCst);
            event_sink.emit(CoreEvent::P2pClientCountChanged(remaining));
        }
        if prev_peer_stats_only != next_peer_stats_only {
            event_sink.emit(CoreEvent::P2pSyncModeUpdate {
                stats_only: next_peer_stats_only,
                sender_device_id: None,
            });
        }
    }

    pub fn get_info(&self) -> P2pSyncInfo {
        let token = self.token.read().clone();
        let host = self.local_ip.read().clone();
        let port = self.port;
        let device_name = self.device_name.clone();
        let device_id = self.device_id.clone();
        let bound_ports = self.bound_ports.read().clone();
        let is_running = !bound_ports.is_empty() || self.mdns_daemon.read().is_some();
        let pairing_uri = format!(
            "prism://pair?host={}&port={}&token={}&name={}&deviceId={}",
            host,
            port,
            token,
            urlencoding_simple(&device_name),
            urlencoding_simple(&device_id)
        );
        let raw_pairing_string = format!("{}:{}:{}", host, port, token);

        P2pSyncInfo {
            is_running,
            host,
            port,
            token,
            pairing_uri,
            raw_pairing_string,
            device_name,
            device_id,
            connected_clients: self.connected_clients.load(Ordering::Relaxed),
            active_device_id: self.active_device_id.read().clone(),
            stats_only_sync: self.local_stats_only(),
            bound_ports,
        }
    }

    pub fn refresh_local_ip(&self) -> bool {
        let (new_ip, _) = detect_lan_ipv4_and_all();
        let changed = {
            let mut guard = self.local_ip.write();
            if *guard != new_ip {
                *guard = new_ip;
                true
            } else {
                false
            }
        };
        if changed && self.mdns_daemon.read().is_some() {
            self.register_mdns_services();
        }
        changed
    }

    pub fn shutdown_mdns(&self) {
        if let Some(daemon) = self.mdns_daemon.write().take() {
            let _ = daemon.shutdown();
        }
    }

    pub fn register_mdns_services(&self) {
        self.shutdown_mdns();
        if let Ok(daemon) = ServiceDaemon::new() {
            let _ = daemon.set_ip_check_interval(5);
            let raw_hostname = std::env::var("COMPUTERNAME")
                .or_else(|_| std::env::var("HOSTNAME"))
                .unwrap_or_else(|_| "Desktop".to_string());
            let clean_label = sanitize_mdns_host_label(&raw_hostname);
            let host_name = format!("{}.local.", clean_label);
            let instance_name = format!("Prism-Windows-{}", clean_label);

            let (best_ip_str, lan_ips) = detect_lan_ipv4_and_all();
            *self.local_ip.write() = best_ip_str.clone();
            let primary_ip = lan_ips
                .first()
                .copied()
                .or_else(|| best_ip_str.parse::<std::net::Ipv4Addr>().ok())
                .unwrap_or_else(|| std::net::Ipv4Addr::new(127, 0, 0, 1));

            // 1. Primary service type matching Android NsdManager query "_prism._tcp."
            if let Ok(info_prism) = build_mdns_service_info(
                "_prism._tcp.local.",
                &instance_name,
                &host_name,
                primary_ip,
                self.port,
                &self.device_id,
                &self.device_name,
            ) {
                let _ = daemon.register(info_prism);
            }

            // 2. Secondary service type matching specification "_prism-sync._tcp.local."
            if let Ok(info_prism_sync) = build_mdns_service_info(
                "_prism-sync._tcp.local.",
                &instance_name,
                &host_name,
                primary_ip,
                self.port,
                &self.device_id,
                &self.device_name,
            ) {
                let _ = daemon.register(info_prism_sync);
            }

            *self.mdns_daemon.write() = Some(daemon);
            eprintln!(
                "[mDNS] Advertised _prism._tcp and _prism-sync._tcp on {}:{} (deviceId={}, addr_auto=true, token excluded)",
                primary_ip, self.port, self.device_id
            );
        }
    }

    pub fn update_mdns_token(&self) {
        self.register_mdns_services();
    }
}

fn get_pairing_token_path() -> Option<std::path::PathBuf> {
    get_sync_config_dir().map(|dir| dir.join("p2p_pairing_token.txt"))
}

pub fn get_or_create_persistent_token() -> String {
    if let Some(path) = get_pairing_token_path() {
        if let Ok(token) = std::fs::read_to_string(&path) {
            let trimmed = token.trim().to_string();
            // Upgraded to 32-character high entropy token
            if trimmed.len() >= 32 {
                return trimmed;
            }
        }
        let new_token = generate_token();
        let _ = std::fs::write(&path, &new_token);
        return new_token;
    }
    generate_token()
}

pub fn save_persistent_token(token: &str) {
    if let Some(path) = get_pairing_token_path() {
        let _ = std::fs::write(path, token);
    }
}

pub fn generate_token() -> String {
    use rand::Rng;
    const CHARSET: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let mut rng = rand::thread_rng();
    (0..32)
        .map(|_| {
            let idx = rng.gen_range(0..CHARSET.len());
            CHARSET[idx] as char
        })
        .collect()
}

fn urlencoding_simple(s: &str) -> String {
    let mut encoded = String::new();
    for c in s.chars() {
        if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' || c == '~' {
            encoded.push(c);
        } else {
            for b in c.to_string().as_bytes() {
                encoded.push_str(&format!("%{:02X}", b));
            }
        }
    }
    encoded
}

fn percent_decode_simple(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// Spawns the dedicated WebSocket listener, UDP LAN discovery responder, and sleep/wake watchdog.
pub fn start_p2p_sync_server(
    event_sink: Arc<dyn CoreEventSink>,
    sync_state: Arc<SyncState>,
    stats_db: Option<Arc<DbState>>,
) {
    let state_for_server = sync_state.clone();
    let sink_for_server = event_sink;
    let stats_for_server = stats_db;

    // Advertise on mDNS immediately
    sync_state.register_mdns_services();

    std::thread::spawn(move || {
        let rt = match tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .thread_name("prism-p2p-sync")
            .build()
        {
            Ok(r) => r,
            Err(e) => {
                eprintln!("[P2P Sync] Failed to build Tokio runtime: {}", e);
                return;
            }
        };

        rt.block_on(async move {
            let primary_port = state_for_server.port;
            let ports = if primary_port == 8765 {
                vec![8765, 9876]
            } else {
                vec![primary_port, 8765]
            };

            let mut bound = Vec::new();
            for port in ports {
                let client_state = state_for_server.clone();
                let client_sink = sink_for_server.clone();
                let client_stats = stats_for_server.clone();
                let addr = SocketAddr::from(([0, 0, 0, 0], port));

                match TcpListener::bind(addr).await {
                    Ok(listener) => {
                        bound.push(port);
                        eprintln!(
                            "[P2P Sync] Listening for companion connections on ws://0.0.0.0:{}/prism-sync",
                            port
                        );
                        tokio::spawn(async move {
                            loop {
                                match listener.accept().await {
                                    Ok((stream, peer_addr)) => {
                                        let _ = stream.set_nodelay(true);
                                        let s = client_state.clone();
                                        let sink = client_sink.clone();
                                        let stats = client_stats.clone();
                                        tokio::spawn(async move {
                                            handle_client_connection(stream, peer_addr, s, sink, stats).await;
                                        });
                                    }
                                    Err(e) => {
                                        // Never terminate the accept loop on transient OS network errors (sleep/wake, NIC reset).
                                        eprintln!("[P2P Sync] Transient accept error on port {}: {}", port, e);
                                        tokio::time::sleep(Duration::from_millis(100)).await;
                                    }
                                }
                            }
                        });
                    }
                    Err(e) => {
                        eprintln!("[P2P Sync] Note: could not bind port {}: {}", port, e);
                    }
                }
            }
            *state_for_server.bound_ports.write() = bound;

            // Start UDP discovery responder on port 45872
            let udp_state = state_for_server.clone();
            tokio::spawn(async move {
                if let Some(sock) = bind_udp_discovery_with_retry(UDP_DISCOVERY_PORT).await {
                    run_udp_discovery_loop(sock, udp_state).await;
                }
            });

            // Sleep/wake, DHCP IP change, and mDNS daemon health watchdog
            let watch_state = state_for_server.clone();
            let watch_sink = sink_for_server.clone();
            tokio::spawn(async move {
                run_network_and_sleep_watchdog(watch_state, watch_sink).await;
            });

            futures::future::pending::<()>().await;
        });
    });
}

async fn run_network_and_sleep_watchdog(sync_state: Arc<SyncState>, event_sink: Arc<dyn CoreEventSink>) {
    let mut prev_wall = SystemTime::now();
    let mut prev_mono = Instant::now();
    let (_, mut prev_lan_ips) = detect_lan_ipv4_and_all();

    loop {
        tokio::time::sleep(WATCHDOG_INTERVAL).await;

        let now_wall = SystemTime::now();
        let now_mono = Instant::now();
        let wall_elapsed = now_wall.duration_since(prev_wall).unwrap_or(Duration::ZERO);
        let mono_elapsed = now_mono.saturating_duration_since(prev_mono);
        prev_wall = now_wall;
        prev_mono = now_mono;

        // Large jump in wall clock (or sudden big delta) indicates Windows sleep/hibernate wake
        let sleep_wake_detected = wall_elapsed > mono_elapsed + Duration::from_secs(20)
            || wall_elapsed > WATCHDOG_INTERVAL + Duration::from_secs(25);

        let (best_ip, current_lan_ips) = detect_lan_ipv4_and_all();
        let ip_changed = current_lan_ips != prev_lan_ips;
        if ip_changed {
            prev_lan_ips = current_lan_ips;
        }

        let daemon_unhealthy = {
            let state_clone = sync_state.clone();
            tokio::task::spawn_blocking(move || {
                let guard = state_clone.mdns_daemon.read();
                match guard.as_ref() {
                    Some(d) => !is_mdns_daemon_healthy(d),
                    None => true,
                }
            })
            .await
            .unwrap_or(false)
        };

        if sleep_wake_detected || ip_changed || daemon_unhealthy {
            eprintln!(
                "[P2P Sync Watchdog] Refreshing network/mDNS (sleep_wake={}, ip_changed={}, daemon_unhealthy={}, ip={})",
                sleep_wake_detected, ip_changed, daemon_unhealthy, best_ip
            );
            let old_ip = sync_state.local_ip.read().clone();
            if old_ip != best_ip {
                *sync_state.local_ip.write() = best_ip.clone();
                event_sink.emit(CoreEvent::P2pNetworkChanged(best_ip));
            }
            let state_for_reg = sync_state.clone();
            let _ = tokio::task::spawn_blocking(move || {
                state_for_reg.register_mdns_services();
            })
            .await;
        }
    }
}

fn spawn_initial_stats_dispatch(
    stats_db: Option<Arc<DbState>>,
    outgoing_tx: Option<tokio::sync::mpsc::Sender<String>>,
) {
    let Some(outgoing_tx_for_stats) = outgoing_tx else {
        return;
    };
    tokio::task::spawn(async move {
        let events = tokio::task::spawn_blocking(move || {
            let db_state = stats_db.as_ref()?;
            let lock = db_state.db.lock().ok()?;
            let conn = lock.as_ref()?;
            crate::stats::fetch_synced_events_internal(conn).ok()
        })
        .await
        .unwrap_or(None);

        if let Some(events) = events {
            if !events.is_empty() {
                let stats_frame = SyncFrame::StatsSync { events };
                if let Ok(json) = serde_json::to_string(&stats_frame) {
                    let _ = outgoing_tx_for_stats.send(json).await;
                    eprintln!("[P2P Sync] Dispatched stats sync to connected companion");
                }
            }
        }
    });
}

pub async fn handle_client_connection(
    stream: TcpStream,
    peer_addr: SocketAddr,
    sync_state: Arc<SyncState>,
    event_sink: Arc<dyn CoreEventSink>,
    stats_db: Option<Arc<DbState>>,
) {
    let peer_ip = peer_addr.ip();
    if sync_state.rate_limiter.is_ip_blocked(&peer_ip) {
        eprintln!(
            "[P2P Sync] Security: Blocked connection from {} due to rate-limit lock (excessive failed auth attempts)",
            peer_addr
        );
        return;
    }

    let pre_authenticated = Arc::new(AtomicBool::new(false));
    let pre_auth_for_cb = pre_authenticated.clone();
    let expected_token = sync_state.token.read().clone();
    let rate_limiter_for_cb = sync_state.rate_limiter.clone();

    let callback = move |req: &Request, resp: Response| {
        let path = req.uri().path();
        if path != "/prism-sync" && path != "/" {
            let err_resp = Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Some("Not Found".to_string()))
                .unwrap();
            return Err(err_resp);
        }

        let token_from_header = req
            .headers()
            .get("X-Prism-Auth-Token")
            .and_then(|h| h.to_str().ok())
            .map(str::to_string);

        let token_from_query = req.uri().query().and_then(|q| {
            q.split('&')
                .find(|pair| pair.starts_with("token="))
                .map(|pair| percent_decode_simple(&pair[6..]))
        });

        if let Some(token_cand) = token_from_header.or(token_from_query) {
            if constant_time_eq(&token_cand, &expected_token) {
                pre_auth_for_cb.store(true, Ordering::SeqCst);
                rate_limiter_for_cb.record_success(&peer_ip);
            } else {
                rate_limiter_for_cb.record_failure(peer_ip);
                let err_resp = Response::builder()
                    .status(StatusCode::UNAUTHORIZED)
                    .body(Some("Unauthorized: Invalid token".to_string()))
                    .unwrap();
                return Err(err_resp);
            }
        }
        Ok(resp)
    };

    let ws_stream = match accept_hdr_async(stream, callback).await {
        Ok(ws) => ws,
        Err(e) => {
            eprintln!("[P2P Sync] WebSocket handshake failed from {}: {}", peer_addr, e);
            return;
        }
    };

    let conn_id = sync_state.next_conn_seq.fetch_add(1, Ordering::SeqCst);
    let (cancel_tx, mut cancel_rx) = tokio::sync::oneshot::channel::<()>();
    let mut cancel_tx_opt = Some(cancel_tx);

    let (mut ws_sender, mut ws_receiver) = ws_stream.split();
    let mut broadcast_rx = sync_state.broadcast_tx.subscribe();
    let mut gen_rx = sync_state.session_generation.subscribe();

    let is_authenticated_atomic = pre_authenticated;
    let is_auth_for_writer = is_authenticated_atomic.clone();
    let auth_deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let (outgoing_tx, mut outgoing_rx) = tokio::sync::mpsc::channel::<String>(128);
    let mut outgoing_tx = Some(outgoing_tx);

    let client_prefers_encrypted = Arc::new(AtomicBool::new(false));
    let prefers_enc_for_writer = client_prefers_encrypted.clone();
    let token_for_writer = sync_state.token.read().clone();

    // Outgoing forwarder task with 4-second heartbeat ping, write timeout, and payload encryption
    let mut writer_task = Some(tokio::spawn(async move {
        let mut ping_interval = tokio::time::interval_at(
            tokio::time::Instant::now() + HEARTBEAT_PING_INTERVAL,
            HEARTBEAT_PING_INTERVAL,
        );
        ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = ping_interval.tick() => {
                    match tokio::time::timeout(WS_WRITE_TIMEOUT, ws_sender.send(Message::Ping(vec![]))).await {
                        Ok(Ok(())) => {}
                        _ => break,
                    }
                }
                res = outgoing_rx.recv() => {
                    let Some(direct_msg) = res else {
                        break;
                    };
                    let msg_to_send = if prefers_enc_for_writer.load(Ordering::SeqCst) {
                        let (n, d) = encrypt_payload(direct_msg.as_bytes(), &token_for_writer);
                        format!(r#"{{"type":"enc","n":"{}","d":"{}"}}"#, n, d)
                    } else {
                        direct_msg
                    };
                    match tokio::time::timeout(WS_WRITE_TIMEOUT, ws_sender.send(Message::Text(msg_to_send))).await {
                        Ok(Ok(())) => {}
                        _ => break,
                    }
                }
                res = broadcast_rx.recv() => {
                    let broadcast_msg = match res {
                        Ok(msg) => msg,
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    };
                    if !is_auth_for_writer.load(Ordering::SeqCst) {
                        continue;
                    }
                    let msg_to_send = if prefers_enc_for_writer.load(Ordering::SeqCst) {
                        let (n, d) = encrypt_payload(broadcast_msg.as_bytes(), &token_for_writer);
                        format!(r#"{{"type":"enc","n":"{}","d":"{}"}}"#, n, d)
                    } else {
                        broadcast_msg
                    };
                    match tokio::time::timeout(WS_WRITE_TIMEOUT, ws_sender.send(Message::Text(msg_to_send))).await {
                        Ok(Ok(())) => {}
                        _ => break,
                    }
                }
            }
        }
    }));

    // Register immediately ONLY if pre-authenticated via HTTP header/query; wait briefly for optional HandshakeReq (carrying deviceId & statsOnly) before pushing state_sync.
    let mut registered_session = false;
    let mut handshake_handled = false;
    let mut pending_initial_sync_deadline: Option<tokio::time::Instant> = None;

    if is_authenticated_atomic.load(Ordering::SeqCst) {
        if let Some(tx) = cancel_tx_opt.take() {
            sync_state.register_authenticated_session(
                conn_id,
                None,
                "Companion Device".to_string(),
                peer_ip,
                tx,
                false,
                event_sink.as_ref(),
            );
            registered_session = true;
        }
        pending_initial_sync_deadline = Some(tokio::time::Instant::now() + PRE_AUTH_HANDSHAKE_GRACE);
    }

    let mut active_transfers: HashMap<std::path::PathBuf, u64> = HashMap::new();

    loop {
        let is_authenticated = is_authenticated_atomic.load(Ordering::SeqCst);
        let mut read_timeout_duration = if !is_authenticated {
            let now = tokio::time::Instant::now();
            if now >= auth_deadline {
                eprintln!("[P2P Sync] Security: Client {} timed out without authenticating (dropping)", peer_addr);
                break;
            }
            auth_deadline - now
        } else {
            AUTH_READ_TIMEOUT
        };

        if let Some(grace_deadline) = pending_initial_sync_deadline {
            let now = tokio::time::Instant::now();
            if now >= grace_deadline {
                pending_initial_sync_deadline = None;
                if !sync_state.is_effective_stats_only() {
                    event_sink.emit(CoreEvent::P2pRequestStateSync);
                }
                spawn_initial_stats_dispatch(stats_db.clone(), outgoing_tx.clone());
            } else {
                read_timeout_duration = read_timeout_duration.min(grace_deadline - now);
            }
        }

        let msg_result = tokio::select! {
            _ = gen_rx.changed() => {
                eprintln!("[P2P Sync] Session invalidated for {}, disconnecting cleanly", peer_addr);
                tokio::time::sleep(Duration::from_millis(50)).await;
                break;
            }
            _ = &mut cancel_rx => {
                eprintln!("[P2P Sync] Evicted duplicate/stale session {} for {}", conn_id, peer_addr);
                break;
            }
            res = tokio::time::timeout(read_timeout_duration, ws_receiver.next()) => {
                match res {
                    Ok(Some(msg_res)) => msg_res,
                    Ok(None) => break,
                    Err(_) => {
                        if !is_authenticated {
                            eprintln!("[P2P Sync] Security: Client {} timed out waiting for authentication handshake", peer_addr);
                            break;
                        }
                        if pending_initial_sync_deadline.is_some() {
                            // Grace window elapsed before HandshakeReq arrived; flush initial sync and keep waiting.
                            continue;
                        }
                        eprintln!("[P2P Sync] Activity timeout from {} (companion disconnected/unplugged)", peer_addr);
                        break;
                    }
                }
            }
        };

        let msg = match msg_result {
            Ok(m) => m,
            Err(e) => {
                eprintln!("[P2P Sync] WebSocket read error from {}: {}", peer_addr, e);
                break;
            }
        };

        match msg {
            Message::Text(text) => {
                let effective_text = if let Ok(SyncFrame::Encrypted { n, d }) = serde_json::from_str::<SyncFrame>(&text) {
                    client_prefers_encrypted.store(true, Ordering::SeqCst);
                    let valid_token = sync_state.token.read().clone();
                    match decrypt_payload(&n, &d, &valid_token) {
                        Ok(bytes) => match String::from_utf8(bytes) {
                            Ok(s) => s,
                            Err(_) => {
                                eprintln!("[P2P Sync] Security: Decrypted payload from {} is not valid UTF-8", peer_addr);
                                continue;
                            }
                        },
                        Err(e) => {
                            eprintln!("[P2P Sync] Security: Decryption error from {}: {}", peer_addr, e);
                            continue;
                        }
                    }
                } else {
                    text
                };

                if let Ok(frame) = serde_json::from_str::<SyncFrame>(&effective_text) {
                    match frame {
                        SyncFrame::HandshakeReq {
                            client_token,
                            device_name,
                            client_version,
                            device_id,
                            stats_only,
                        } => {
                            let valid_token = sync_state.token.read().clone();
                            if constant_time_eq(&client_token, &valid_token) {
                                is_authenticated_atomic.store(true, Ordering::SeqCst);
                                sync_state.rate_limiter.record_success(&peer_ip);
                                let peer_stats_flag = stats_only.unwrap_or(false);

                                if !registered_session {
                                    if let Some(tx) = cancel_tx_opt.take() {
                                        sync_state.register_authenticated_session(
                                            conn_id,
                                            device_id.clone(),
                                            device_name.clone(),
                                            peer_ip,
                                            tx,
                                            peer_stats_flag,
                                            event_sink.as_ref(),
                                        );
                                        registered_session = true;
                                    }
                                } else {
                                    sync_state.update_session_after_handshake(
                                        conn_id,
                                        device_id.clone(),
                                        device_name.clone(),
                                        peer_stats_flag,
                                        event_sink.as_ref(),
                                    );
                                }

                                pending_initial_sync_deadline = None;

                                let session_id = format!("sess_{:x}", rand::random::<u32>());
                                let resp = SyncFrame::HandshakeResp {
                                    is_approved: true,
                                    server_device_name: sync_state.device_name.clone(),
                                    session_id,
                                    device_id: Some(sync_state.device_id.clone()),
                                    stats_only: Some(sync_state.local_stats_only()),
                                };
                                if let Ok(resp_json) = serde_json::to_string(&resp) {
                                    if let Some(ref tx) = outgoing_tx {
                                        let _ = tx.send(resp_json).await;
                                    }
                                }

                                event_sink.emit(CoreEvent::P2pSyncModeUpdate {
                                    stats_only: sync_state.peer_stats_only(),
                                    sender_device_id: device_id.clone(),
                                });

                                if !handshake_handled {
                                    handshake_handled = true;
                                    eprintln!(
                                        "[P2P Sync] Handshake approved for device '{}' (id={:?}, v{}, statsOnly={:?}) from {}",
                                        device_name, device_id, client_version, stats_only, peer_addr
                                    );
                                    event_sink.emit(CoreEvent::P2pClientPaired {
                                        device_name,
                                        client_version,
                                        device_id,
                                    });

                                    if !sync_state.is_effective_stats_only() {
                                        event_sink.emit(CoreEvent::P2pRequestStateSync);
                                    }
                                    spawn_initial_stats_dispatch(stats_db.clone(), outgoing_tx.clone());
                                }
                            } else {
                                sync_state.rate_limiter.record_failure(peer_ip);
                                let resp = SyncFrame::HandshakeResp {
                                    is_approved: false,
                                    server_device_name: sync_state.device_name.clone(),
                                    session_id: String::new(),
                                    device_id: None,
                                    stats_only: None,
                                };
                                if let Ok(resp_json) = serde_json::to_string(&resp) {
                                    if let Some(ref tx) = outgoing_tx {
                                        let _ = tx.send(resp_json).await;
                                    }
                                }
                                eprintln!(
                                    "[P2P Sync] Security: Handshake rejected for device '{}' (invalid token) from {}",
                                    device_name, peer_addr
                                );
                                drop(outgoing_tx.take());
                                if let Some(mut wt) = writer_task.take() {
                                    if tokio::time::timeout(Duration::from_millis(250), &mut wt).await.is_err() {
                                        wt.abort();
                                    }
                                }
                                break;
                            }
                        }
                        SyncFrame::SyncModeUpdate {
                            stats_only,
                            sender_device_id,
                        } => {
                            if !is_authenticated {
                                break;
                            }
                            let was_effective = sync_state.is_effective_stats_only();
                            sync_state.peer_stats_only_map.write().insert(conn_id, stats_only);
                            let now_peer_stats_only = sync_state.peer_stats_only();
                            event_sink.emit(CoreEvent::P2pSyncModeUpdate {
                                stats_only: now_peer_stats_only,
                                sender_device_id,
                            });
                            if was_effective && !sync_state.is_effective_stats_only() {
                                event_sink.emit(CoreEvent::P2pRequestStateSync);
                            }
                        }
                        SyncFrame::SyncModeQuery { .. } => {
                            if !is_authenticated {
                                break;
                            }
                            let reply = SyncFrame::SyncModeUpdate {
                                stats_only: sync_state.local_stats_only(),
                                sender_device_id: Some(sync_state.device_id.clone()),
                            };
                            if let Ok(json) = serde_json::to_string(&reply) {
                                if let Some(ref tx) = outgoing_tx {
                                    let _ = tx.send(json).await;
                                }
                            }
                        }
                        SyncFrame::Command {
                            action,
                            seek_position_ms,
                            volume,
                            repeat_mode,
                            track_title,
                            track_artist,
                            track_filename,
                            track_uri,
                            queue_filenames,
                            sleep_timer_mode,
                            sleep_timer_value,
                            index,
                            from_index,
                            to_index,
                        } => {
                            if !is_authenticated {
                                eprintln!("[P2P Sync] Security: Dropping unauthenticated Command frame from {}", peer_addr);
                                break;
                            }
                            if sync_state.is_effective_stats_only() {
                                continue;
                            }

                            const ALLOWED_ACTIONS: &[&str] = &[
                                "PLAY",
                                "PAUSE",
                                "TOGGLE_PLAY_PAUSE",
                                "SEEK",
                                "SKIP_NEXT",
                                "SKIP_PREVIOUS",
                                "SET_VOLUME",
                                "TOGGLE_SHUFFLE",
                                "SET_REPEAT",
                                "PLAY_TRACK",
                                "PLAY_NEXT",
                                "ADD_TO_QUEUE",
                                "REQUEST_FILE_DOWNLOAD",
                                "SET_SLEEP_TIMER",
                                "CANCEL_SLEEP_TIMER",
                                "RESHUFFLE_UPCOMING",
                                "CLEAR_QUEUE",
                                "REMOVE_FROM_QUEUE",
                                "REMOVE_FROM_USER_QUEUE",
                                "REORDER_USER_QUEUE",
                                "REORDER_CONTEXT_QUEUE",
                            ];

                            if !ALLOWED_ACTIONS.contains(&action.as_str()) {
                                eprintln!("[P2P Sync] Security: Disallowed command action '{}' from {}", action, peer_addr);
                                continue;
                            }

                            let sanitized_volume = volume.map(|v| v.clamp(0.0, 1.0));
                            let sanitized_seek = seek_position_ms.map(|s| s.max(0));
                            let sanitized_repeat = repeat_mode.and_then(|r| match r.as_str() {
                                "OFF" | "ALL" | "ONE" => Some(r),
                                _ => None,
                            });

                            event_sink.emit(CoreEvent::P2pCommand(serde_json::json!({
                                "action": action,
                                "seekPositionMs": sanitized_seek,
                                "volume": sanitized_volume,
                                "repeatMode": sanitized_repeat,
                                "trackTitle": track_title,
                                "trackArtist": track_artist,
                                "trackFilename": track_filename,
                                "trackUri": track_uri,
                                "queueFilenames": queue_filenames,
                                "sleepTimerMode": sleep_timer_mode,
                                "sleepTimerValue": sleep_timer_value,
                                "index": index,
                                "fromIndex": from_index,
                                "toIndex": to_index,
                            })));
                        }
                        SyncFrame::StateSync { playback_state } => {
                            if !is_authenticated {
                                break;
                            }
                            if sync_state.is_effective_stats_only() {
                                continue;
                            }
                            event_sink.emit(CoreEvent::P2pRemoteStateSync(playback_state));
                        }
                        SyncFrame::QueueSync { .. } => {
                            if !is_authenticated {
                                break;
                            }
                            if sync_state.is_effective_stats_only() {
                                continue;
                            }
                        }
                        SyncFrame::SwapDevice { target_device_id } => {
                            if !is_authenticated {
                                break;
                            }
                            if sync_state.is_effective_stats_only() {
                                continue;
                            }
                            *sync_state.active_device_id.write() = target_device_id.clone();
                            event_sink.emit(CoreEvent::P2pSwapDevice {
                                target_device_id,
                            });
                        }
                        SyncFrame::RoutingSync {
                            is_desktop_enabled,
                            is_companion_enabled,
                            starred_device_id,
                        } => {
                            if !is_authenticated {
                                break;
                            }
                            if sync_state.is_effective_stats_only() {
                                continue;
                            }
                            event_sink.emit(CoreEvent::P2pRoutingSync {
                                is_desktop_enabled,
                                is_companion_enabled,
                                starred_device_id,
                            });
                        }
                        SyncFrame::StatsSync { events } => {
                            if !is_authenticated {
                                break;
                            }
                            if let Some(db_state) = stats_db.clone() {
                                if let Ok(Some(inserted)) = tokio::task::spawn_blocking(move || {
                                    let lock = db_state.db.lock().ok()?;
                                    let conn = lock.as_ref()?;
                                    crate::stats::insert_synced_events(conn, &events).ok()
                                })
                                .await
                                {
                                    eprintln!("[P2P Sync] Synced {} new listening stats events from companion", inserted);
                                    event_sink.emit(CoreEvent::P2pStatsSynced(inserted));
                                }
                            }
                        }
                        SyncFrame::PlaylistSync { playlists } => {
                            if !is_authenticated {
                                break;
                            }
                            event_sink.emit(CoreEvent::P2pPlaylistSync(serde_json::json!({
                                "playlists": playlists
                            })));
                        }
                        SyncFrame::ManifestReq { client_type } => {
                            if !is_authenticated {
                                break;
                            }
                            eprintln!("[P2P Sync] Received ManifestReq from {}", client_type);
                            event_sink.emit(CoreEvent::P2pManifestReq);
                        }
                        SyncFrame::ManifestResp { tracks } => {
                            if !is_authenticated {
                                break;
                            }
                            event_sink.emit(CoreEvent::P2pManifestResp(
                                serde_json::to_value(&tracks).unwrap_or_default(),
                            ));
                        }
                        SyncFrame::TrackNotFound {
                            track_title,
                            track_artist,
                            track_filename,
                        } => {
                            if !is_authenticated {
                                break;
                            }
                            event_sink.emit(CoreEvent::P2pTrackNotFound {
                                track_title,
                                track_artist,
                                track_filename,
                            });
                        }
                        SyncFrame::Disconnect { reason } => {
                            eprintln!(
                                "[P2P Sync] Client {} sent disconnect (reason: {}), closing connection",
                                peer_addr, reason
                            );
                            break;
                        }
                        SyncFrame::FileChunk {
                            file_id,
                            chunk_index,
                            total_chunks: _,
                            data_base64,
                            size_bytes,
                            is_last,
                        } => {
                            if !is_authenticated {
                                break;
                            }
                            const MAX_TRANSFER_BYTES: u64 = 512 * 1024 * 1024;
                            if size_bytes < 0
                                || (size_bytes as u64) > MAX_TRANSFER_BYTES
                                || data_base64.len() > 4 * 1024 * 1024
                            {
                                eprintln!("[P2P Sync] Security: FileChunk rejected: size exceeds safe threshold (512MB total / 4MB chunk)");
                                continue;
                            }

                            let raw_name = match std::path::Path::new(&file_id).file_name().and_then(|n| n.to_str()) {
                                Some(n) => n.trim().to_string(),
                                None => {
                                    eprintln!("[P2P Sync] Security: Invalid file name in FileChunk: {:?}", file_id);
                                    continue;
                                }
                            };

                            if raw_name.is_empty()
                                || raw_name.contains('/')
                                || raw_name.contains('\\')
                                || raw_name.contains("..")
                                || raw_name.contains('\0')
                                || raw_name.starts_with('.')
                            {
                                eprintln!("[P2P Sync] Security: Rejected FileChunk with illegal path characters: {:?}", file_id);
                                continue;
                            }

                            let ext = std::path::Path::new(&raw_name)
                                .extension()
                                .and_then(|e| e.to_str())
                                .map(|e| e.to_lowercase())
                                .unwrap_or_default();

                            let allowed_audio_exts = [
                                "mp3", "flac", "wav", "m4a", "ogg", "opus", "aac", "alac", "wma", "aiff",
                            ];
                            if !allowed_audio_exts.contains(&ext.as_str()) {
                                eprintln!("[P2P Sync] Security: Rejected non-audio file transfer attempt: {:?}", raw_name);
                                continue;
                            }

                            let music_dir = std::env::var("USERPROFILE")
                                .map(|u| std::path::PathBuf::from(u).join("Music"))
                                .unwrap_or_else(|_| std::path::PathBuf::from("."));
                            let prism_dir = music_dir.join("Prism");
                            let tmp_file = prism_dir.join(format!("{}.tmp", raw_name));
                            let target_file = prism_dir.join(&raw_name);

                            let prior_written = if chunk_index == 0 {
                                0
                            } else {
                                active_transfers.get(&tmp_file).copied().unwrap_or(0)
                            };
                            let tmp_for_task = tmp_file.clone();
                            let target_for_task = target_file.clone();

                            enum ChunkOutcome {
                                Written(u64),
                                Completed(Option<String>),
                                RejectedOrFailed,
                            }

                            let outcome = tokio::task::spawn_blocking(move || -> ChunkOutcome {
                                use std::io::Write;

                                let Ok(bytes) = BASE64_STANDARD.decode(&data_base64) else {
                                    return ChunkOutcome::RejectedOrFailed;
                                };

                                let new_total = prior_written.saturating_add(bytes.len() as u64);
                                if new_total > MAX_TRANSFER_BYTES {
                                    eprintln!("[P2P Sync] Security: FileChunk rejected: actual written bytes exceed 512MB limit");
                                    let _ = std::fs::remove_file(&tmp_for_task);
                                    return ChunkOutcome::RejectedOrFailed;
                                }

                                let _ = std::fs::create_dir_all(&prism_dir);
                                if chunk_index == 0 {
                                    let _ = std::fs::remove_file(&tmp_for_task);
                                }

                                let Ok(mut f) = std::fs::OpenOptions::new()
                                    .create(true)
                                    .append(true)
                                    .open(&tmp_for_task)
                                else {
                                    return ChunkOutcome::RejectedOrFailed;
                                };

                                if f.write_all(&bytes).is_err() {
                                    return ChunkOutcome::RejectedOrFailed;
                                }
                                drop(f);

                                if is_last {
                                    if !target_for_task.exists() {
                                        if std::fs::rename(&tmp_for_task, &target_for_task).is_ok() {
                                            eprintln!("[P2P Sync] Successfully received audio file: {:?}", target_for_task);
                                            return ChunkOutcome::Completed(Some(
                                                target_for_task.to_string_lossy().to_string(),
                                            ));
                                        }
                                    }
                                    let _ = std::fs::remove_file(&tmp_for_task);
                                    return ChunkOutcome::Completed(None);
                                }

                                ChunkOutcome::Written(new_total)
                            })
                            .await
                            .unwrap_or(ChunkOutcome::RejectedOrFailed);

                            match outcome {
                                ChunkOutcome::Written(total) => {
                                    active_transfers.insert(tmp_file, total);
                                }
                                ChunkOutcome::Completed(received_path) => {
                                    active_transfers.remove(&tmp_file);
                                    if let Some(p) = received_path {
                                        event_sink.emit(CoreEvent::P2pFileReceived(p));
                                    }
                                }
                                ChunkOutcome::RejectedOrFailed => {
                                    active_transfers.remove(&tmp_file);
                                }
                            }
                        }
                        _ => {}
                    }
                } else if !is_authenticated {
                    eprintln!("[P2P Sync] Security: Invalid JSON frame from unauthenticated peer {} (terminating)", peer_addr);
                    break;
                }
            }
            Message::Ping(_) => {
                // Tungstenite automatically responds with pong
            }
            Message::Pong(_) => {
                // Heartbeat alive
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    drop(outgoing_tx.take());
    if let Some(wt) = writer_task.take() {
        wt.abort();
    }
    if !active_transfers.is_empty() {
        let leftover: Vec<std::path::PathBuf> = active_transfers.into_keys().collect();
        let _ = tokio::task::spawn_blocking(move || {
            for p in leftover {
                let _ = std::fs::remove_file(p);
            }
        })
        .await;
    }

    sync_state.remove_session(conn_id, event_sink.as_ref());
    let remaining_clients = sync_state.connected_clients.load(Ordering::SeqCst);
    eprintln!(
        "[P2P Sync] Companion disconnected from {} (remaining: {})",
        peer_addr, remaining_clients
    );
}

// ---------------------------------------------------------
// Core Sync Operations (Tauri-free)
// ---------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbReverseResult {
    pub success: bool,
    pub message: String,
    pub device_found: bool,
}

pub fn setup_adb_reverse() -> AdbReverseResult {
    let local_app_data = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let sdk_adb = std::path::PathBuf::from(&local_app_data)
        .join("Android")
        .join("Sdk")
        .join("platform-tools")
        .join("adb.exe");

    let adb_path = if sdk_adb.exists() {
        sdk_adb.to_string_lossy().to_string()
    } else {
        "adb".to_string()
    };

    let check_cmd = std::process::Command::new(&adb_path)
        .arg("devices")
        .output();

    let output = match check_cmd {
        Ok(out) => String::from_utf8_lossy(&out.stdout).to_string(),
        Err(e) => {
            return AdbReverseResult {
                success: false,
                message: format!("ADB executable not found: {}", e),
                device_found: false,
            }
        }
    };

    let has_device = output.lines().any(|l| l.contains("\tdevice"));
    if !has_device {
        return AdbReverseResult {
            success: false,
            message: "No Android device detected over USB. Ensure USB Debugging is enabled.".to_string(),
            device_found: false,
        };
    }

    let _ = std::process::Command::new(&adb_path)
        .args(&["reverse", "tcp:9876", "tcp:9876"])
        .output();

    let _ = std::process::Command::new(&adb_path)
        .args(&["reverse", "tcp:8765", "tcp:8765"])
        .output();

    AdbReverseResult {
        success: true,
        message: "USB reverse proxy active! Port 9876 and 8765 bridged over USB cable.".to_string(),
        device_found: true,
    }
}

pub async fn send_p2p_file(
    sync_state: &SyncState,
    file_path: String,
    file_id: String,
) -> Result<(), String> {
    use std::io::Read;

    const CHUNK_SIZE: usize = 512 * 1024;

    let path = std::path::PathBuf::from(&file_path);
    let (mut file, total_size) = tokio::task::spawn_blocking(move || -> Result<(std::fs::File, u64), String> {
        if !path.exists() {
            return Err(format!("File not found: {}", path.display()));
        }
        let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
        let total_size = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok((file, total_size))
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))??;

    let total_chunks = ((total_size as f64) / (CHUNK_SIZE as f64)).ceil() as usize;
    let total_chunks = if total_chunks == 0 { 1 } else { total_chunks };

    let mut buffer = vec![0u8; CHUNK_SIZE];
    let mut chunk_index = 0;

    loop {
        let fid = file_id.clone();
        let (returned_file, returned_buf, is_last, json_opt) =
            tokio::task::spawn_blocking(move || -> Result<(std::fs::File, Vec<u8>, bool, Option<String>), String> {
                let bytes_read = file.read(&mut buffer).map_err(|e| e.to_string())?;
                if bytes_read == 0 && chunk_index > 0 {
                    return Ok((file, buffer, true, None));
                }

                let is_last = bytes_read < CHUNK_SIZE || chunk_index + 1 >= total_chunks;
                let data_base64 = BASE64_STANDARD.encode(&buffer[..bytes_read]);

                let frame = SyncFrame::FileChunk {
                    file_id: fid,
                    chunk_index,
                    total_chunks,
                    data_base64,
                    size_bytes: total_size as i64,
                    is_last,
                };

                let json_opt = serde_json::to_string(&frame).ok();
                Ok((file, buffer, is_last, json_opt))
            })
            .await
            .map_err(|e| format!("Task execution failed: {}", e))??;

        file = returned_file;
        buffer = returned_buf;

        if let Some(json) = json_opt {
            let _ = sync_state.broadcast_tx.send(json);
        } else if is_last && chunk_index > 0 {
            break;
        }

        chunk_index += 1;
        if is_last {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }

    Ok(())
}

pub fn unpair_p2p_device(
    sync_state: &SyncState,
    _event_sink: &dyn CoreEventSink,
    device_name: &str,
) {
    eprintln!("[P2P Sync] Unpairing device: {}", device_name);
    let disconnect_frame = SyncFrame::Disconnect {
        reason: "host_unpaired".to_string(),
    };
    if let Ok(json_str) = serde_json::to_string(&disconnect_frame) {
        let _ = sync_state.broadcast_tx.send(json_str);
    }
    sync_state.session_generation.send_modify(|v| *v += 1);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;
    use tokio::net::UdpSocket;
    use tokio_tungstenite::{connect_async, tungstenite::Message as ClientMessage};

    #[test]
    fn test_persistent_device_id_is_valid_uuid_and_stable_across_reloads() {
        let dir = std::env::temp_dir().join(format!("prism_sync_test_id_{}", rand::random::<u32>()));
        let _ = std::fs::create_dir_all(&dir);
        let id_path = dir.join("p2p_device_id.txt");

        let first = get_or_create_persistent_device_id_at(&id_path);
        let second = get_or_create_persistent_device_id_at(&id_path);

        assert_eq!(first, second);
        assert_eq!(first.len(), 36);
        let parts: Vec<&str> = first.split('-').collect();
        assert_eq!(parts.len(), 5);
        assert_eq!(parts[0].len(), 8);
        assert_eq!(parts[1].len(), 4);
        assert_eq!(parts[2].len(), 4);
        assert!(parts[2].starts_with('4'));
        assert_eq!(parts[3].len(), 4);
        assert_eq!(parts[4].len(), 12);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_sync_frame_backward_compat_and_sync_mode_serialization() {
        let legacy_req = r#"{"type":"handshake_req","clientToken":"tok123","deviceName":"Pixel 8"}"#;
        let parsed: SyncFrame = serde_json::from_str(legacy_req).expect("legacy handshake_req");
        match parsed {
            SyncFrame::HandshakeReq {
                client_token,
                device_name,
                client_version,
                device_id,
                stats_only,
            } => {
                assert_eq!(client_token, "tok123");
                assert_eq!(device_name, "Pixel 8");
                assert_eq!(client_version, "1.0.0");
                assert_eq!(device_id, None);
                assert_eq!(stats_only, None);
            }
            _ => panic!("expected HandshakeReq"),
        }

        let upd = SyncFrame::SyncModeUpdate {
            stats_only: true,
            sender_device_id: Some("uuid-1".to_string()),
        };
        let upd_json = serde_json::to_string(&upd).unwrap();
        assert!(upd_json.contains(r#""type":"sync_mode_update""#));
        assert!(upd_json.contains(r#""statsOnly":true"#));
        assert!(upd_json.contains(r#""senderDeviceId":"uuid-1""#));

        let qry = SyncFrame::SyncModeQuery {
            sender_device_id: Some("uuid-2".to_string()),
        };
        let qry_json = serde_json::to_string(&qry).unwrap();
        assert!(qry_json.contains(r#""type":"sync_mode_query""#));
        assert!(qry_json.contains(r#""senderDeviceId":"uuid-2""#));
    }

    #[test]
    fn test_select_best_lan_ip_prefers_physical_lan_over_virtual_adapters() {
        let interfaces = vec![
            ("vEthernet (WSL)".to_string(), std::net::IpAddr::V4(Ipv4Addr::new(172, 25, 16, 1))),
            ("Tailscale".to_string(), std::net::IpAddr::V4(Ipv4Addr::new(100, 80, 12, 4))),
            ("Loopback Pseudo-Interface 1".to_string(), std::net::IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))),
            ("Wi-Fi".to_string(), std::net::IpAddr::V4(Ipv4Addr::new(192, 168, 1, 55))),
            ("Ethernet 2".to_string(), std::net::IpAddr::V4(Ipv4Addr::new(169, 254, 10, 20))),
        ];
        let (best, lan_ips) = select_lan_ipv4_candidates(&interfaces);
        assert_eq!(best, Some("192.168.1.55".to_string()));
        assert_eq!(lan_ips, vec![Ipv4Addr::new(192, 168, 1, 55)]);
    }

    #[test]
    fn test_mdns_service_info_contains_device_id_and_excludes_token() {
        let state = SyncState::new_for_test(9876, "test-secret-token-should-not-leak".to_string());
        let info = build_mdns_service_info(
            "_prism._tcp.local.",
            "Prism-Windows-TestPC",
            "TestPC.local.",
            Ipv4Addr::new(192, 168, 1, 50),
            9876,
            &state.device_id,
            &state.device_name,
        )
        .expect("build service info");

        assert!(info.is_addr_auto());
        assert_eq!(info.get_property_val_str("deviceId"), Some(state.device_id.as_str()));
        assert_eq!(info.get_property_val_str("deviceName"), Some(state.device_name.as_str()));
        assert_eq!(info.get_property_val_str("port"), Some("9876"));
        assert_eq!(info.get_property_val_str("platform"), Some("desktop"));
        assert!(info.get_property_val_str("token").is_none());
    }

    async fn recv_next_sync_frame(
        ws: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    ) -> SyncFrame {
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
                .await
                .expect("timed out waiting for expected WebSocket text frame")
                .expect("WebSocket stream closed unexpectedly")
                .expect("WebSocket receive error");
            match msg {
                ClientMessage::Text(txt) => {
                    return serde_json::from_str::<SyncFrame>(&txt)
                        .unwrap_or_else(|e| panic!("failed to parse SyncFrame JSON '{}': {}", txt, e));
                }
                ClientMessage::Ping(_) | ClientMessage::Pong(_) => continue,
                other => panic!("unexpected non-text WebSocket frame: {:?}", other),
            }
        }
    }

    #[tokio::test]
    async fn test_stats_only_handshake_reconciliation_and_frame_filtering() {
        let sink = Arc::new(RecordingSink::default());
        let state = Arc::new(SyncState::new_for_test(0, "valid-test-token-0123456789abcdef".to_string()));
        state.set_local_stats_only_in_memory(true);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let srv_state = state.clone();
        let srv_sink: Arc<dyn CoreEventSink> = sink.clone();
        tokio::spawn(async move {
            while let Ok((stream, peer_addr)) = listener.accept().await {
                let s = srv_state.clone();
                let sk = srv_sink.clone();
                tokio::spawn(async move {
                    handle_client_connection(stream, peer_addr, s, sk, None).await;
                });
            }
        });

        let (mut ws, _) = connect_async(format!("ws://{}/prism-sync", addr)).await.unwrap();
        let req = serde_json::to_string(&SyncFrame::HandshakeReq {
            client_token: "valid-test-token-0123456789abcdef".to_string(),
            device_name: "Test Phone".to_string(),
            client_version: "1.0.0".to_string(),
            device_id: Some("android-uuid-1".to_string()),
            stats_only: Some(false),
        })
        .unwrap();
        ws.send(ClientMessage::Text(req)).await.unwrap();

        let resp = recv_next_sync_frame(&mut ws).await;
        match resp {
            SyncFrame::HandshakeResp {
                is_approved,
                device_id,
                stats_only,
                ..
            } => {
                assert!(is_approved);
                assert_eq!(device_id.as_deref(), Some(state.device_id.as_str()));
                assert_eq!(stats_only, Some(true));
            }
            other => panic!("expected HandshakeResp, got {:?}", other),
        }

        // Send a playback command while effectiveStatsOnly is true
        let cmd = serde_json::to_string(&SyncFrame::Command {
            action: "PLAY".to_string(),
            seek_position_ms: None,
            volume: None,
            repeat_mode: None,
            track_title: None,
            track_artist: None,
            track_filename: None,
            track_uri: None,
            queue_filenames: None,
            sleep_timer_mode: None,
            sleep_timer_value: None,
            index: None,
            from_index: None,
            to_index: None,
        })
        .unwrap();
        ws.send(ClientMessage::Text(cmd)).await.unwrap();

        // Broadcast state_sync from desktop -> MUST be suppressed when effectiveStatsOnly == true
        let state_sync_json = serde_json::json!({
            "type": "state_sync",
            "playbackState": { "isPlaying": true }
        })
        .to_string();
        state.broadcast_frame_json(&state_sync_json);

        // Query mode -> peer must reply with sync_mode_update { statsOnly: true }
        let qry = serde_json::to_string(&SyncFrame::SyncModeQuery {
            sender_device_id: Some("android-uuid-1".to_string()),
        })
        .unwrap();
        ws.send(ClientMessage::Text(qry)).await.unwrap();

        let reply = recv_next_sync_frame(&mut ws).await;
        match reply {
            SyncFrame::SyncModeUpdate { stats_only, sender_device_id } => {
                assert!(stats_only);
                assert_eq!(sender_device_id.as_deref(), Some(state.device_id.as_str()));
            }
            other => panic!("expected SyncModeUpdate, got {:?}", other),
        }

        let events = sink.events.lock().unwrap().clone();
        assert!(!events.iter().any(|e| matches!(e, CoreEvent::P2pCommand(_))));
        assert!(!events.iter().any(|e| matches!(e, CoreEvent::P2pRequestStateSync)));
    }

    #[tokio::test]
    async fn test_authenticated_only_client_count_and_duplicate_device_eviction() {
        let sink = Arc::new(RecordingSink::default());
        let state = Arc::new(SyncState::new_for_test(0, "valid-test-token-0123456789abcdef".to_string()));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let srv_state = state.clone();
        let srv_sink: Arc<dyn CoreEventSink> = sink.clone();
        tokio::spawn(async move {
            while let Ok((stream, peer_addr)) = listener.accept().await {
                let s = srv_state.clone();
                let sk = srv_sink.clone();
                tokio::spawn(async move {
                    handle_client_connection(stream, peer_addr, s, sk, None).await;
                });
            }
        });

        // 1. Unauthenticated connection must NOT increment connected_clients
        let (ws_unauth, _) = connect_async(format!("ws://{}/prism-sync", addr)).await.unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(state.connected_clients.load(Ordering::SeqCst), 0);
        drop(ws_unauth);

        // 2. Authenticate first socket with deviceId = "phone-1"
        let (mut ws1, _) = connect_async(format!("ws://{}/prism-sync", addr)).await.unwrap();
        let req1 = serde_json::to_string(&SyncFrame::HandshakeReq {
            client_token: "valid-test-token-0123456789abcdef".to_string(),
            device_name: "Phone".to_string(),
            client_version: "1.0.0".to_string(),
            device_id: Some("phone-1".to_string()),
            stats_only: Some(false),
        })
        .unwrap();
        ws1.send(ClientMessage::Text(req1)).await.unwrap();
        let _ = ws1.next().await.unwrap().unwrap();
        assert_eq!(state.connected_clients.load(Ordering::SeqCst), 1);

        // 3. Reconnect with SAME deviceId = "phone-1" -> old socket evicted, count stays 1
        let (mut ws2, _) = connect_async(format!("ws://{}/prism-sync", addr)).await.unwrap();
        ws2.send(ClientMessage::Text(
            serde_json::to_string(&SyncFrame::HandshakeReq {
                client_token: "valid-test-token-0123456789abcdef".to_string(),
                device_name: "Phone".to_string(),
                client_version: "1.0.0".to_string(),
                device_id: Some("phone-1".to_string()),
                stats_only: Some(false),
            })
            .unwrap(),
        ))
        .await
        .unwrap();
        let _ = ws2.next().await.unwrap().unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(state.connected_clients.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn test_udp_discovery_probe_and_response() {
        let state = Arc::new(SyncState::new_for_test(9876, "tok".to_string()));
        let responder_sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let responder_port = responder_sock.local_addr().unwrap().port();
        let srv_state = state.clone();
        tokio::spawn(async move {
            run_udp_discovery_loop(Arc::new(responder_sock), srv_state).await;
        });

        let prober_sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let probe = UdpDiscoveryPacket {
            magic: UDP_DISCOVERY_MAGIC.to_string(),
            device_id: "android-probe-uuid".to_string(),
            device_name: "Android Phone".to_string(),
            ws_port: 0,
            platform: "android".to_string(),
            is_response: Some(false),
        };
        let bytes = serde_json::to_vec(&probe).unwrap();
        prober_sock.send_to(&bytes, format!("127.0.0.1:{}", responder_port)).await.unwrap();

        let mut buf = [0u8; 2048];
        let (len, _) = tokio::time::timeout(Duration::from_secs(2), prober_sock.recv_from(&mut buf))
            .await
            .expect("timed out waiting for UDP discovery response")
            .unwrap();
        let resp: UdpDiscoveryPacket = serde_json::from_slice(&buf[..len]).unwrap();
        assert_eq!(resp.magic, UDP_DISCOVERY_MAGIC);
        assert_eq!(resp.device_id, state.device_id);
        assert_eq!(resp.ws_port, 9876);
        assert_eq!(resp.platform, "desktop");
        assert_eq!(resp.is_response, Some(true));
    }

    #[derive(Default)]
    struct RecordingSink {
        events: std::sync::Mutex<Vec<CoreEvent>>,
    }

    impl CoreEventSink for RecordingSink {
        fn emit(&self, event: CoreEvent) {
            self.events.lock().unwrap().push(event);
        }
    }
}
