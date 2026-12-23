use std::path::PathBuf;
use std::time::Duration;

use prism_core::sync::{
    resolve_bridge_data_dir, resolve_bridge_port, BRIDGE_TOKEN_FILE,
};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const DEFAULT_CLIENT_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Debug, Clone)]
pub struct PrismMcpConfig {
    pub data_dir: PathBuf,
    pub bridge_port: u16,
    pub auth_token: Option<String>,
    pub curate_only: bool,
}

impl PrismMcpConfig {
    pub fn from_env(curate_only: bool) -> Self {
        let data_dir = resolve_bridge_data_dir();
        let bridge_port = resolve_bridge_port();
        let env_token = std::env::var("PRISM_AUTH_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        Self {
            data_dir,
            bridge_port,
            auth_token: env_token,
            curate_only,
        }
    }

    pub fn resolve_auth_token(&self) -> Result<String, String> {
        if let Some(ref tok) = self.auth_token {
            if !tok.is_empty() {
                return Ok(tok.clone());
            }
        }
        let token_path = self.data_dir.join(BRIDGE_TOKEN_FILE);
        let content = std::fs::read_to_string(&token_path).map_err(|_| {
            format!(
                "Prism Desktop bridge token not found at '{}'. Is Prism Desktop running?",
                token_path.display()
            )
        })?;
        let trimmed = content.trim().to_string();
        if trimmed.is_empty() {
            return Err(format!(
                "Prism Desktop bridge token file '{}' is empty.",
                token_path.display()
            ));
        }
        Ok(trimmed)
    }
}

/// Calls a JSON POST endpoint on the local `127.0.0.1:<port>` loopback bridge
/// using the `X-Prism-Auth-Token` header.
pub async fn post_bridge_json(
    config: &PrismMcpConfig,
    path: &str,
    payload: &Value,
) -> Result<Value, String> {
    let token = config.resolve_auth_token()?;
    let body_bytes = serde_json::to_vec(payload).map_err(|e| format!("JSON encode error: {e}"))?;
    let request = format!(
        "POST {path} HTTP/1.1\r\n\
         Host: 127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\n\
         X-Prism-Auth-Token: {token}\r\n\
         Content-Length: {len}\r\n\
         Connection: close\r\n\r\n",
        port = config.bridge_port,
        len = body_bytes.len(),
    );

    let fut = async {
        let mut stream = TcpStream::connect(("127.0.0.1", config.bridge_port))
            .await
            .map_err(|e| {
                format!(
                    "Prism Desktop bridge offline at 127.0.0.1:{} ({e}). Open Prism Desktop and try again.",
                    config.bridge_port
                )
            })?;
        stream
            .write_all(request.as_bytes())
            .await
            .map_err(|e| format!("Failed writing bridge request: {e}"))?;
        stream
            .write_all(&body_bytes)
            .await
            .map_err(|e| format!("Failed writing bridge body: {e}"))?;
        stream
            .flush()
            .await
            .map_err(|e| format!("Failed flushing bridge request: {e}"))?;

        let mut resp_bytes = Vec::with_capacity(4096);
        stream
            .read_to_end(&mut resp_bytes)
            .await
            .map_err(|e| format!("Failed reading bridge response: {e}"))?;
        Ok::<Vec<u8>, String>(resp_bytes)
    };

    let raw = tokio::time::timeout(DEFAULT_CLIENT_TIMEOUT, fut)
        .await
        .map_err(|_| {
            format!(
                "Prism Desktop bridge RPC timed out after {}s on {}",
                DEFAULT_CLIENT_TIMEOUT.as_secs(),
                path
            )
        })??;

    let text = String::from_utf8_lossy(&raw);
    let (headers, body) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| "Malformed HTTP response from Prism Desktop bridge".to_string())?;

    let status = headers
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| "Missing HTTP status code from Prism Desktop bridge".to_string())?;

    let parsed: Value = serde_json::from_str(body)
        .unwrap_or_else(|_| serde_json::json!({ "raw": body.trim() }));

    if (200..300).contains(&status) {
        Ok(parsed)
    } else {
        let err_msg = parsed
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Bridge returned an error");
        Err(format!("Bridge HTTP {status}: {err_msg}"))
    }
}

/// Best-effort ping to notify the running Desktop app that curated tags were updated.
/// Errors are ignored (logged to stderr only) so offline tag curation always succeeds.
pub async fn notify_tags_updated_best_effort(config: &PrismMcpConfig) {
    if let Err(e) = post_bridge_json(config, "/notify/tags_updated", &serde_json::json!({})).await {
        eprintln!("[prism_mcp] Best-effort tags_updated notify skipped: {e}");
    }
}
