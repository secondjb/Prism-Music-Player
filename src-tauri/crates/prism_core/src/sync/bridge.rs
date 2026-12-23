use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::discovery::generate_uuid_v4;
use super::constant_time_eq;

pub const DEFAULT_BRIDGE_PORT: u16 = 9877;
pub const BRIDGE_TOKEN_FILE: &str = "bridge_token";
pub const BRIDGE_AUTH_HEADER: &str = "x-prism-auth-token";
pub const BRIDGE_RPC_TIMEOUT: Duration = Duration::from_secs(3);

const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(5);

/// Resolves the Prism Desktop data directory (`PRISM_DATA_DIR` or `%APPDATA%\com.prism.musicplayer`).
pub fn resolve_bridge_data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("PRISM_DATA_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let trimmed = appdata.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("com.prism.musicplayer");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(".local")
                .join("share")
                .join("com.prism.musicplayer");
        }
    }
    PathBuf::from(".").join("com.prism.musicplayer")
}

/// Resolves the loopback bridge port (`PRISM_BRIDGE_PORT` or `9877`).
pub fn resolve_bridge_port() -> u16 {
    std::env::var("PRISM_BRIDGE_PORT")
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|&p| p > 0)
        .unwrap_or(DEFAULT_BRIDGE_PORT)
}

/// Generates a fresh 48-character random bridge secret.
/// Intentionally separate from the `:9876` LAN pairing token generator.
pub fn generate_bridge_token() -> String {
    use rand::Rng;
    const CHARSET: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let mut rng = rand::thread_rng();
    (0..48)
        .map(|_| CHARSET[rng.gen_range(0..CHARSET.len())] as char)
        .collect()
}

/// Reads `<data_dir>/bridge_token`, creating a new dedicated random secret if missing or too short.
/// Never reuses the `:9876` LAN pairing token.
pub fn get_or_create_bridge_token_at(data_dir: &Path) -> Result<String, String> {
    let token_path = data_dir.join(BRIDGE_TOKEN_FILE);
    if let Ok(existing) = std::fs::read_to_string(&token_path) {
        let trimmed = existing.trim().to_string();
        if trimmed.len() >= 32 {
            return Ok(trimmed);
        }
    }
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let token = generate_bridge_token();
    let tmp_path = data_dir.join(format!("{}.tmp", BRIDGE_TOKEN_FILE));
    std::fs::write(&tmp_path, &token).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp_path, &token_path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        e.to_string()
    })?;
    Ok(token)
}

/// Validates the HTTP `Origin` header for the loopback bridge.
/// Allows missing `Origin` (non-browser CLI/MCP clients), `tauri://localhost`,
/// `http(s)://127.0.0.1[:port]`, and `http(s)://localhost[:port]`.
/// Rejects all other browser origins (preventing cross-site loopback requests).
pub fn is_allowed_origin(origin: Option<&str>) -> bool {
    let Some(raw) = origin else {
        return true;
    };
    let origin = raw.trim().to_ascii_lowercase();
    if origin.is_empty() {
        return true;
    }

    if origin == "tauri://localhost"
        || origin == "https://tauri.localhost"
        || origin == "http://tauri.localhost"
    {
        return true;
    }

    for prefix in [
        "http://127.0.0.1",
        "https://127.0.0.1",
        "http://localhost",
        "https://localhost",
    ] {
        if let Some(rest) = origin.strip_prefix(prefix) {
            if rest.is_empty() || rest.starts_with('/') {
                return true;
            }
            if let Some(port_and_rest) = rest.strip_prefix(':') {
                let port_str: String = port_and_rest
                    .chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect();
                if !port_str.is_empty() && port_str.parse::<u16>().is_ok() {
                    let after_port = &port_and_rest[port_str.len()..];
                    if after_port.is_empty() || after_port.starts_with('/') {
                        return true;
                    }
                }
            }
        }
    }

    false
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BridgeRpcRequest {
    pub id: String,
    pub method: String,
    pub params: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeRpcError {
    Timeout,
    NoHandler,
    Cancelled,
    Remote(String),
}

impl std::fmt::Display for BridgeRpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Timeout => write!(f, "Bridge RPC timed out"),
            Self::NoHandler => write!(f, "Desktop frontend bridge handler is not attached"),
            Self::Cancelled => write!(f, "Bridge RPC channel was closed before responding"),
            Self::Remote(msg) => write!(f, "{}", msg),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BridgePlaylistTracksReq {
    pub playlist_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BridgeQueueTracksReq {
    pub track_keys: Vec<String>,
    #[serde(default = "default_queue_mode")]
    pub mode: String,
}

fn default_queue_mode() -> String {
    "append".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BridgeCreatePlaylistReq {
    pub name: String,
    #[serde(default)]
    pub track_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BridgeControlPlaybackReq {
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<serde_json::Value>,
}

pub struct BridgeState {
    pub token: String,
    pub port: u16,
    pub rpc_timeout: Duration,
    pending: Mutex<HashMap<String, tokio::sync::oneshot::Sender<Result<serde_json::Value, String>>>>,
    rpc_tx: RwLock<Option<tokio::sync::mpsc::UnboundedSender<BridgeRpcRequest>>>,
    tags_updated_tx: tokio::sync::broadcast::Sender<()>,
}

impl BridgeState {
    pub fn new(port: u16, token: String) -> Self {
        let (tags_updated_tx, _) = tokio::sync::broadcast::channel(32);
        Self {
            token,
            port,
            rpc_timeout: BRIDGE_RPC_TIMEOUT,
            pending: Mutex::new(HashMap::new()),
            rpc_tx: RwLock::new(None),
            tags_updated_tx,
        }
    }

    pub fn with_rpc_timeout(mut self, timeout: Duration) -> Self {
        self.rpc_timeout = timeout;
        self
    }

    /// Attaches the outgoing RPC channel that forwards UUID-keyed requests to the Desktop WebView.
    pub fn set_rpc_channel(&self, tx: tokio::sync::mpsc::UnboundedSender<BridgeRpcRequest>) {
        *self.rpc_tx.write() = Some(tx);
    }

    /// Clears the outgoing RPC channel (e.g., when WebView shuts down).
    pub fn clear_rpc_channel(&self) {
        *self.rpc_tx.write() = None;
    }

    /// Subscribes to best-effort notifications triggered after `prism_upsert_track_tags`.
    pub fn subscribe_tags_updated(&self) -> tokio::sync::broadcast::Receiver<()> {
        self.tags_updated_tx.subscribe()
    }

    /// Broadcasts a best-effort refresh ping that curated tags were updated.
    pub fn notify_tags_updated(&self) {
        let _ = self.tags_updated_tx.send(());
    }

    /// Resolves a pending UUID-keyed RPC call from the Desktop frontend.
    pub fn resolve_rpc(
        &self,
        request_id: &str,
        result: Result<serde_json::Value, String>,
    ) -> bool {
        let sender = self
            .pending
            .lock()
            .ok()
            .and_then(|mut map| map.remove(request_id));
        if let Some(tx) = sender {
            let _ = tx.send(result);
            true
        } else {
            false
        }
    }

    /// Dispatches a UUID-keyed RPC call with a hard timeout (default 3s).
    pub async fn call_rpc(
        &self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, BridgeRpcError> {
        let tx_opt = self.rpc_tx.read().clone();
        let Some(rpc_tx) = tx_opt else {
            return Err(BridgeRpcError::NoHandler);
        };

        let id = generate_uuid_v4();
        let (resp_tx, resp_rx) = tokio::sync::oneshot::channel();
        {
            let mut map = self
                .pending
                .lock()
                .map_err(|_| BridgeRpcError::Cancelled)?;
            map.insert(id.clone(), resp_tx);
        }

        let req = BridgeRpcRequest {
            id: id.clone(),
            method: method.to_string(),
            params,
        };
        if rpc_tx.send(req).is_err() {
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&id);
            }
            return Err(BridgeRpcError::NoHandler);
        }

        match tokio::time::timeout(self.rpc_timeout, resp_rx).await {
            Ok(Ok(Ok(val))) => Ok(val),
            Ok(Ok(Err(msg))) => Err(BridgeRpcError::Remote(msg)),
            Ok(Err(_)) => Err(BridgeRpcError::Cancelled),
            Err(_) => {
                if let Ok(mut map) = self.pending.lock() {
                    map.remove(&id);
                }
                Err(BridgeRpcError::Timeout)
            }
        }
    }
}

/// Binds strictly to `127.0.0.1:<port>` (never `0.0.0.0`).
pub async fn bind_loopback_bridge(port: u16) -> Result<(TcpListener, u16), String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind loopback bridge on 127.0.0.1:{}: {}", port, e))?;
    let bound_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    Ok((listener, bound_port))
}

/// Accepts and serves HTTP/1.1 JSON requests on the loopback bridge listener.
pub async fn run_loopback_bridge(listener: TcpListener, state: Arc<BridgeState>) {
    loop {
        match listener.accept().await {
            Ok((stream, _peer)) => {
                let _ = stream.set_nodelay(true);
                let s = state.clone();
                tokio::spawn(async move {
                    handle_bridge_connection(stream, s).await;
                });
            }
            Err(e) => {
                eprintln!("[Loopback Bridge] Transient accept error: {}", e);
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }
}

/// Spawns the `127.0.0.1:9877` loopback bridge on a dedicated background thread.
pub fn start_loopback_bridge(state: Arc<BridgeState>) {
    std::thread::spawn(move || {
        let rt = match tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .thread_name("prism-loopback-bridge")
            .build()
        {
            Ok(r) => r,
            Err(e) => {
                eprintln!("[Loopback Bridge] Failed to build Tokio runtime: {}", e);
                return;
            }
        };

        rt.block_on(async move {
            match bind_loopback_bridge(state.port).await {
                Ok((listener, port)) => {
                    eprintln!(
                        "[Loopback Bridge] Listening strictly on http://127.0.0.1:{}",
                        port
                    );
                    run_loopback_bridge(listener, state).await;
                }
                Err(e) => {
                    eprintln!("[Loopback Bridge] {}", e);
                }
            }
        });
    });
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    query: Option<String>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, (u16, &'static str)> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err((431, "Request header fields too large"));
        }
        let n = tokio::time::timeout(HEADER_READ_TIMEOUT, stream.read(&mut tmp))
            .await
            .map_err(|_| (408, "Request timeout"))?
            .map_err(|_| (400, "Failed reading request"))?;
        if n == 0 {
            return Err((400, "Empty request"));
        }
        buf.extend_from_slice(&tmp[..n]);
    };

    let header_bytes = &buf[..header_end];
    let header_str = std::str::from_utf8(header_bytes).map_err(|_| (400, "Invalid UTF-8 headers"))?;
    let mut lines = header_str.split("\r\n");
    let request_line = lines.next().ok_or((400, "Missing request line"))?;
    let mut req_parts = request_line.split_whitespace();
    let method = req_parts.next().ok_or((400, "Missing method"))?.to_string();
    let raw_target = req_parts.next().ok_or((400, "Missing target"))?;

    let (path, query) = match raw_target.split_once('?') {
        Some((p, q)) => (p.to_string(), Some(q.to_string())),
        None => (raw_target.to_string(), None),
    };

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        return Err((413, "Request body too large"));
    }

    let body_start = header_end + 4;
    let mut body = if buf.len() > body_start {
        buf[body_start..].to_vec()
    } else {
        Vec::new()
    };

    while body.len() < content_length {
        let to_read = (content_length - body.len()).min(tmp.len());
        let n = tokio::time::timeout(HEADER_READ_TIMEOUT, stream.read(&mut tmp[..to_read]))
            .await
            .map_err(|_| (408, "Body read timeout"))?
            .map_err(|_| (400, "Failed reading body"))?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(content_length);

    Ok(ParsedHttpRequest {
        method,
        path,
        query,
        headers,
        body,
    })
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

async fn write_json_response(stream: &mut TcpStream, status: u16, reason: &str, body: &serde_json::Value) {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let resp = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
        status,
        reason,
        payload.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.write_all(&payload).await;
    let _ = stream.flush().await;
}

fn query_has_token_param(query: Option<&str>) -> bool {
    let Some(q) = query else {
        return false;
    };
    q.split('&').any(|pair| {
        let key = pair.split('=').next().unwrap_or("");
        key.eq_ignore_ascii_case("token")
            || key.eq_ignore_ascii_case("auth_token")
            || key.eq_ignore_ascii_case("x-prism-auth-token")
    })
}

async fn handle_bridge_connection(mut stream: TcpStream, state: Arc<BridgeState>) {
    let req = match read_http_request(&mut stream).await {
        Ok(r) => r,
        Err((status, msg)) => {
            write_json_response(
                &mut stream,
                status,
                "Bad Request",
                &serde_json::json!({ "error": msg }),
            )
            .await;
            return;
        }
    };

    // 1. Validate Origin header strictly.
    let origin = req.headers.get("origin").map(String::as_str);
    if !is_allowed_origin(origin) {
        write_json_response(
            &mut stream,
            403,
            "Forbidden",
            &serde_json::json!({ "error": "Origin not allowed on Prism loopback bridge" }),
        )
        .await;
        return;
    }

    // 2. Reject query-parameter tokens explicitly (must use X-Prism-Auth-Token header).
    if query_has_token_param(req.query.as_deref()) {
        write_json_response(
            &mut stream,
            401,
            "Unauthorized",
            &serde_json::json!({ "error": "Query parameter tokens are rejected; use X-Prism-Auth-Token header" }),
        )
        .await;
        return;
    }

    // 3. Authenticate strictly via X-Prism-Auth-Token header (constant-time compare).
    let Some(token) = req.headers.get(BRIDGE_AUTH_HEADER) else {
        write_json_response(
            &mut stream,
            401,
            "Unauthorized",
            &serde_json::json!({ "error": "Missing X-Prism-Auth-Token header" }),
        )
        .await;
        return;
    };
    if !constant_time_eq(token, &state.token) {
        write_json_response(
            &mut stream,
            401,
            "Unauthorized",
            &serde_json::json!({ "error": "Invalid X-Prism-Auth-Token header" }),
        )
        .await;
        return;
    }

    // 4. Route authenticated request.
    let body_json: serde_json::Value = if req.body.is_empty() {
        serde_json::json!({})
    } else {
        match serde_json::from_slice(&req.body) {
            Ok(v) => v,
            Err(e) => {
                write_json_response(
                    &mut stream,
                    400,
                    "Bad Request",
                    &serde_json::json!({ "error": format!("Invalid JSON body: {}", e) }),
                )
                .await;
                return;
            }
        }
    };

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/health") => {
            write_json_response(
                &mut stream,
                200,
                "OK",
                &serde_json::json!({ "status": "ok", "port": state.port }),
            )
            .await;
        }
        ("POST", "/notify/tags_updated") => {
            state.notify_tags_updated();
            write_json_response(
                &mut stream,
                200,
                "OK",
                &serde_json::json!({ "notified": true }),
            )
            .await;
        }
        ("POST", "/rpc/list_playlists")
        | ("POST", "/rpc/get_playlist_tracks")
        | ("POST", "/rpc/get_playback_state")
        | ("POST", "/rpc/queue_tracks")
        | ("POST", "/rpc/create_playlist")
        | ("POST", "/rpc/control_playback") => {
            let rpc_method = req.path.trim_start_matches("/rpc/");
            match state.call_rpc(rpc_method, body_json).await {
                Ok(val) => {
                    write_json_response(&mut stream, 200, "OK", &val).await;
                }
                Err(BridgeRpcError::Timeout) => {
                    write_json_response(
                        &mut stream,
                        504,
                        "Gateway Timeout",
                        &serde_json::json!({ "error": "RPC timed out" }),
                    )
                    .await;
                }
                Err(BridgeRpcError::NoHandler) => {
                    write_json_response(
                        &mut stream,
                        503,
                        "Service Unavailable",
                        &serde_json::json!({ "error": "Desktop frontend bridge handler is not attached" }),
                    )
                    .await;
                }
                Err(BridgeRpcError::Cancelled) => {
                    write_json_response(
                        &mut stream,
                        502,
                        "Bad Gateway",
                        &serde_json::json!({ "error": "RPC cancelled" }),
                    )
                    .await;
                }
                Err(BridgeRpcError::Remote(msg)) => {
                    write_json_response(
                        &mut stream,
                        500,
                        "Internal Server Error",
                        &serde_json::json!({ "error": msg }),
                    )
                    .await;
                }
            }
        }
        _ => {
            write_json_response(
                &mut stream,
                404,
                "Not Found",
                &serde_json::json!({ "error": format!("Unknown endpoint: {} {}", req.method, req.path) }),
            )
            .await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    async fn send_raw_http(port: u16, request: &str) -> (u16, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.unwrap();
        let text = String::from_utf8_lossy(&buf).to_string();
        let status = text
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        let body = text.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
        (status, body)
    }

    #[test]
    fn test_bridge_token_generation_is_independent_and_persistent() {
        let dir = std::env::temp_dir().join(format!("prism_bridge_tok_{}", rand::random::<u32>()));
        let _ = std::fs::create_dir_all(&dir);
        std::fs::write(dir.join("p2p_pairing_token.txt"), "lan-token-must-never-be-reused-123456").unwrap();

        let tok1 = get_or_create_bridge_token_at(&dir).unwrap();
        let tok2 = get_or_create_bridge_token_at(&dir).unwrap();

        assert_eq!(tok1, tok2);
        assert!(tok1.len() >= 32);
        assert_ne!(tok1, "lan-token-must-never-be-reused-123456");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_is_allowed_origin() {
        assert!(is_allowed_origin(None));
        assert!(is_allowed_origin(Some("http://127.0.0.1:1420")));
        assert!(is_allowed_origin(Some("http://localhost:5173")));
        assert!(is_allowed_origin(Some("tauri://localhost")));
        assert!(!is_allowed_origin(Some("https://evil.example.com")));
        assert!(!is_allowed_origin(Some("http://localhost.evil.com")));
        assert!(!is_allowed_origin(Some("http://127.0.0.1.attacker.test")));
    }

    #[tokio::test]
    async fn test_bridge_auth_and_origin_enforcement() {
        let token = "bridge-secret-token-0123456789abcdef0123456789ab".to_string();
        let state = Arc::new(BridgeState::new(0, token.clone()));
        let (listener, port) = bind_loopback_bridge(0).await.unwrap();
        tokio::spawn(run_loopback_bridge(listener, state.clone()));

        // Missing token -> 401
        let (status, _) = send_raw_http(
            port,
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await;
        assert_eq!(status, 401);

        // Wrong token -> 401
        let (status, _) = send_raw_http(
            port,
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Prism-Auth-Token: wrong\r\n\r\n",
        )
        .await;
        assert_eq!(status, 401);

        // Query-param token rejected -> 401 (even if token matches!)
        let req = format!(
            "GET /health?token={} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Prism-Auth-Token: {}\r\n\r\n",
            token, token
        );
        let (status, _) = send_raw_http(port, &req).await;
        assert_eq!(status, 401);

        // Bad Origin -> 403
        let req = format!(
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://evil.example\r\nX-Prism-Auth-Token: {}\r\n\r\n",
            token
        );
        let (status, _) = send_raw_http(port, &req).await;
        assert_eq!(status, 403);

        // Valid X-Prism-Auth-Token -> 200
        let req = format!(
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Prism-Auth-Token: {}\r\n\r\n",
            token
        );
        let (status, body) = send_raw_http(port, &req).await;
        assert_eq!(status, 200);
        assert!(body.contains("\"ok\""));

        // Notify tags updated -> 200 and fires broadcast
        let mut rx = state.subscribe_tags_updated();
        let req = format!(
            "POST /notify/tags_updated HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Prism-Auth-Token: {}\r\nContent-Length: 2\r\n\r\n{{}}",
            token
        );
        let (status, _) = send_raw_http(port, &req).await;
        assert_eq!(status, 200);
        assert!(tokio::time::timeout(Duration::from_millis(500), rx.recv())
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn test_bridge_rpc_roundtrip_and_3s_timeout() {
        let token = "bridge-rpc-token-0123456789abcdef0123456789abcd".to_string();
        let state = Arc::new(BridgeState::new(0, token.clone()));
        let (rpc_tx, mut rpc_rx) = tokio::sync::mpsc::unbounded_channel();
        state.set_rpc_channel(rpc_tx);

        let (listener, port) = bind_loopback_bridge(0).await.unwrap();
        tokio::spawn(run_loopback_bridge(listener, state.clone()));

        // Spawn fake frontend handler that responds to list_playlists and ignores get_playback_state
        let state_for_handler = state.clone();
        tokio::spawn(async move {
            while let Some(req) = rpc_rx.recv().await {
                if req.method == "list_playlists" {
                    state_for_handler.resolve_rpc(
                        &req.id,
                        Ok(serde_json::json!({ "playlists": [{ "id": "p1", "name": "Favorites" }] })),
                    );
                }
                // Intentionally drop get_playback_state to test hard 3s timeout.
            }
        });

        let ok_req = format!(
            "POST /rpc/list_playlists HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Prism-Auth-Token: {}\r\nContent-Length: 2\r\n\r\n{{}}",
            token
        );
        let (status, body) = send_raw_http(port, &ok_req).await;
        assert_eq!(status, 200);
        assert!(body.contains("Favorites"));

        let start = Instant::now();
        let timeout_req = format!(
            "POST /rpc/get_playback_state HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Prism-Auth-Token: {}\r\nContent-Length: 2\r\n\r\n{{}}",
            token
        );
        let (status, _) = send_raw_http(port, &timeout_req).await;
        let elapsed = start.elapsed();
        assert_eq!(status, 504);
        assert!(elapsed >= Duration::from_secs(2) && elapsed <= Duration::from_secs(5),
            "expected ~3s timeout, got {:?}", elapsed);
    }
}
