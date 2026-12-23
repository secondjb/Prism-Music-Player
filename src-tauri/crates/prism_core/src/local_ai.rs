use crate::dj_engine::{load_dj_rules, parse_natural_prompt, refine_query, DjAction, DjQuery, DjRules};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
const DEFAULT_TIMEOUT_MS: u64 = 5000;
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024; // 2 MiB hard cap

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalAiServerInfo {
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
    pub reachable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalAiConfig {
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

fn default_timeout_ms() -> u64 {
    DEFAULT_TIMEOUT_MS
}

impl Default for LocalAiConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: "http://127.0.0.1:11434/v1".to_string(),
            model: String::new(),
            timeout_ms: DEFAULT_TIMEOUT_MS,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LocalAiParseOutcome {
    pub query: DjQuery,
    pub action: DjAction,
    pub used_local_ai: bool,
    pub fallback_reason: Option<String>,
    pub unrecognized_terms: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedLoopbackUrl {
    host_header: String,
    connect_host: String,
    port: u16,
    base_path: String,
}

/// Validates that a URL uses plain `http://` and targets strictly a loopback host
/// (`127.0.0.1`, `localhost`, or `[::1]`). Any external host, credentials, HTTPS, or
/// malformed URL is rejected.
fn validate_loopback_url(raw: &str) -> Result<ParsedLoopbackUrl, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL must not be empty".to_string());
    }
    let rest = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("HTTP://"))
        .ok_or_else(|| "Only plain http:// loopback URLs are allowed".to_string())?;

    // Reject query strings/fragments in base URLs and split authority from path.
    let (authority, path_part) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, ""),
    };

    if authority.is_empty() || authority.contains('@') || authority.contains('?') || authority.contains('#') {
        return Err("Invalid authority or credentials not allowed in loopback URL".to_string());
    }

    let (connect_host, port, host_header) = if let Some(after_bracket) = authority.strip_prefix('[') {
        let close_idx = after_bracket
            .find(']')
            .ok_or_else(|| "Unclosed IPv6 bracket in URL".to_string())?;
        let ipv6 = &after_bracket[..close_idx];
        if ipv6 != "::1" {
            return Err(format!("Non-loopback IPv6 host rejected: [{}]", ipv6));
        }
        let remainder = &after_bracket[close_idx + 1..];
        let port = if remainder.is_empty() {
            80
        } else if let Some(port_str) = remainder.strip_prefix(':') {
            parse_port(port_str)?
        } else {
            return Err("Invalid characters after IPv6 address".to_string());
        };
        let host_header = if port == 80 {
            "[::1]".to_string()
        } else {
            format!("[::1]:{}", port)
        };
        ("::1".to_string(), port, host_header)
    } else {
        let (host, port) = match authority.rsplit_once(':') {
            Some((h, p)) => (h, parse_port(p)?),
            None => (authority, 80),
        };
        let lower_host = host.to_ascii_lowercase();
        if lower_host != "127.0.0.1" && lower_host != "localhost" {
            return Err(format!("Non-loopback host rejected: {}", host));
        }
        let host_header = if port == 80 {
            lower_host.clone()
        } else {
            format!("{}:{}", lower_host, port)
        };
        (lower_host, port, host_header)
    };

    let clean_path = path_part
        .split('?')
        .next()
        .unwrap_or("")
        .split('#')
        .next()
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();

    Ok(ParsedLoopbackUrl {
        host_header,
        connect_host,
        port,
        base_path: clean_path,
    })
}

fn parse_port(s: &str) -> Result<u16, String> {
    if s.is_empty() || !s.chars().all(|c| c.is_ascii_digit()) {
        return Err(format!("Invalid port: {}", s));
    }
    let port: u16 = s
        .parse()
        .map_err(|_| format!("Port out of range: {}", s))?;
    if port == 0 {
        return Err("Port 0 is not allowed".to_string());
    }
    Ok(port)
}

fn join_path(base_path: &str, suffix: &str) -> String {
    let clean_suffix = if suffix.starts_with('/') {
        suffix.to_string()
    } else {
        format!("/{}", suffix)
    };
    if base_path.is_empty() {
        clean_suffix
    } else {
        format!("{}{}", base_path, clean_suffix)
    }
}

async fn http_request_json(
    parsed: &ParsedLoopbackUrl,
    method: &str,
    path: &str,
    body: Option<&str>,
    timeout: Duration,
) -> Result<(u16, String), String> {
    let connect_target = if parsed.connect_host == "::1" {
        format!("[::1]:{}", parsed.port)
    } else {
        format!("{}:{}", parsed.connect_host, parsed.port)
    };

    let payload = match body {
        Some(b) => format!(
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n{b}",
            method = method,
            path = path,
            host = parsed.host_header,
            len = b.len(),
            b = b
        ),
        None => format!(
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
            method = method,
            path = path,
            host = parsed.host_header
        ),
    };

    let result = tokio::time::timeout(timeout, async {
        let mut stream = TcpStream::connect(&connect_target)
            .await
            .map_err(|e| format!("Connection failed to {}: {}", connect_target, e))?;

        stream
            .write_all(payload.as_bytes())
            .await
            .map_err(|e| format!("Write failed: {}", e))?;

        let mut buf = Vec::with_capacity(4096);
        let mut chunk = [0u8; 4096];
        loop {
            let n = stream
                .read(&mut chunk)
                .await
                .map_err(|e| format!("Read failed: {}", e))?;
            if n == 0 {
                break;
            }
            if buf.len() + n > MAX_RESPONSE_BYTES {
                return Err("Response exceeded maximum allowed size".to_string());
            }
            buf.extend_from_slice(&chunk[..n]);
        }

        parse_http_response(&buf)
    })
    .await;

    match result {
        Ok(inner) => inner,
        Err(_) => Err(format!("Request timed out after {}ms", timeout.as_millis())),
    }
}

fn parse_http_response(raw: &[u8]) -> Result<(u16, String), String> {
    let header_end = find_subsequence(raw, b"\r\n\r\n")
        .ok_or_else(|| "Malformed HTTP response: missing header terminator".to_string())?;
    let header_bytes = &raw[..header_end];
    let body_bytes = &raw[header_end + 4..];

    let header_str = std::str::from_utf8(header_bytes)
        .map_err(|_| "Malformed HTTP response headers (non-UTF-8)".to_string())?;

    let mut lines = header_str.split("\r\n");
    let status_line = lines
        .next()
        .ok_or_else(|| "Malformed HTTP response: empty status line".to_string())?;
    let status_code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .ok_or_else(|| format!("Malformed HTTP status line: {}", status_line))?
        .parse()
        .map_err(|_| format!("Invalid HTTP status code: {}", status_line))?;

    let mut is_chunked = false;
    for line in lines {
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("transfer-encoding")
                && val.to_ascii_lowercase().contains("chunked")
            {
                is_chunked = true;
            }
        }
    }

    let decoded_body = if is_chunked {
        decode_chunked_body(body_bytes)?
    } else {
        body_bytes.to_vec()
    };

    let text = String::from_utf8(decoded_body)
        .map_err(|_| "HTTP response body is not valid UTF-8".to_string())?;

    Ok((status_code, text))
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn decode_chunked_body(mut data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let line_end = find_subsequence(data, b"\r\n")
            .ok_or_else(|| "Malformed chunked encoding: missing size terminator".to_string())?;
        let size_line = std::str::from_utf8(&data[..line_end])
            .map_err(|_| "Malformed chunked encoding: invalid size UTF-8".to_string())?;
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_hex, 16)
            .map_err(|_| format!("Invalid chunk size: {}", size_hex))?;
        data = &data[line_end + 2..];
        if size == 0 {
            break;
        }
        if data.len() < size {
            return Err("Truncated chunked HTTP response".to_string());
        }
        out.extend_from_slice(&data[..size]);
        data = &data[size..];
        if data.starts_with(b"\r\n") {
            data = &data[2..];
        }
    }
    Ok(out)
}

fn parse_ollama_tags_models(body: &str) -> Vec<String> {
    let Ok(val) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };
    val.get("models")
        .and_then(|m| m.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.get("name")
                        .or_else(|| item.get("model"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_openai_models(body: &str) -> Vec<String> {
    let Ok(val) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };
    val.get("data")
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

async fn probe_ollama() -> LocalAiServerInfo {
    let base_url = "http://127.0.0.1:11434/v1".to_string();
    let root = ParsedLoopbackUrl {
        host_header: "127.0.0.1:11434".to_string(),
        connect_host: "127.0.0.1".to_string(),
        port: 11434,
        base_path: String::new(),
    };

    if let Ok((status, body)) = http_request_json(&root, "GET", "/api/tags", None, PROBE_TIMEOUT).await {
        if (200..300).contains(&status) {
            return LocalAiServerInfo {
                name: "Ollama".to_string(),
                base_url,
                models: parse_ollama_tags_models(&body),
                reachable: true,
            };
        }
    }

    if let Ok((status, body)) = http_request_json(&root, "GET", "/v1/models", None, PROBE_TIMEOUT).await {
        if (200..300).contains(&status) {
            return LocalAiServerInfo {
                name: "Ollama".to_string(),
                base_url,
                models: parse_openai_models(&body),
                reachable: true,
            };
        }
    }

    LocalAiServerInfo {
        name: "Ollama".to_string(),
        base_url,
        models: Vec::new(),
        reachable: false,
    }
}

async fn probe_openai_server(name: &str, base_url: &str) -> LocalAiServerInfo {
    let Ok(parsed) = validate_loopback_url(base_url) else {
        return LocalAiServerInfo {
            name: name.to_string(),
            base_url: base_url.to_string(),
            models: Vec::new(),
            reachable: false,
        };
    };

    let models_path = if parsed.base_path.ends_with("/v1") {
        join_path(&parsed.base_path, "/models")
    } else if parsed.base_path.is_empty() {
        "/v1/models".to_string()
    } else {
        join_path(&parsed.base_path, "/models")
    };

    match http_request_json(&parsed, "GET", &models_path, None, PROBE_TIMEOUT).await {
        Ok((status, body)) if (200..300).contains(&status) => LocalAiServerInfo {
            name: name.to_string(),
            base_url: base_url.trim_end_matches('/').to_string(),
            models: parse_openai_models(&body),
            reachable: true,
        },
        _ => LocalAiServerInfo {
            name: name.to_string(),
            base_url: base_url.trim_end_matches('/').to_string(),
            models: Vec::new(),
            reachable: false,
        },
    }
}

/// Probes known loopback-only local AI servers (Ollama, LM Studio, llama.cpp, Jan)
/// plus an optional loopback-validated custom URL. Uses a 1.5s timeout per probe.
pub async fn detect_local_ai_servers(custom_url: Option<&str>) -> Vec<LocalAiServerInfo> {
    let (ollama, lm_studio, llama_cpp, jan) = tokio::join!(
        probe_ollama(),
        probe_openai_server("LM Studio", "http://127.0.0.1:1234/v1"),
        probe_openai_server("llama.cpp", "http://127.0.0.1:8080/v1"),
        probe_openai_server("Jan", "http://127.0.0.1:1337/v1"),
    );

    let mut servers = vec![ollama, lm_studio, llama_cpp, jan];

    if let Some(raw_custom) = custom_url {
        let trimmed = raw_custom.trim();
        if !trimmed.is_empty() {
            if validate_loopback_url(trimmed).is_ok() {
                servers.push(probe_openai_server("Custom", trimmed).await);
            } else {
                servers.push(LocalAiServerInfo {
                    name: "Custom".to_string(),
                    base_url: trimmed.to_string(),
                    models: Vec::new(),
                    reachable: false,
                });
            }
        }
    }

    servers
}

/// Builds a flat JSON Schema (`response_format`) for OpenAI-compatible structured output.
/// Intentionally avoids `$ref`, deep nesting, and float `minimum`/`maximum` constraints.
pub fn build_response_format(rules: &DjRules) -> Value {
    json!({
        "type": "json_schema",
        "json_schema": {
            "name": "dj_query_response",
            "strict": true,
            "schema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "genres": { "type": "array", "items": { "type": "string" } },
                    "exclude_genres": { "type": "array", "items": { "type": "string" } },
                    "moods": { "type": "array", "items": { "type": "string", "enum": rules.moods } },
                    "exclude_moods": { "type": "array", "items": { "type": "string", "enum": rules.moods } },
                    "activities": { "type": "array", "items": { "type": "string", "enum": rules.activities } },
                    "languages": { "type": "array", "items": { "type": "string", "enum": rules.languages } },
                    "exclude_languages": { "type": "array", "items": { "type": "string", "enum": rules.languages } },
                    "vocal_types": { "type": "array", "items": { "type": "string", "enum": rules.vocal_types } },
                    "exclude_versions": { "type": "array", "items": { "type": "string", "enum": rules.track_versions } },
                    "bpm_min": { "type": ["integer", "null"] },
                    "bpm_max": { "type": ["integer", "null"] },
                    "energy_min": { "type": ["integer", "null"] },
                    "energy_max": { "type": ["integer", "null"] },
                    "max_lufs_db": { "type": ["number", "null"] },
                    "min_lufs_db": { "type": ["number", "null"] },
                    "year_min": { "type": ["integer", "null"] },
                    "year_max": { "type": ["integer", "null"] },
                    "fts_terms": { "type": "array", "items": { "type": "string" } },
                    "target_duration_mins": { "type": ["integer", "null"] },
                    "sort_by": { "type": ["string", "null"] },
                    "limit": { "type": ["integer", "null"] },
                    "action_type": {
                        "type": "string",
                        "enum": [
                            "query_only",
                            "play_now",
                            "queue_next",
                            "add_to_queue",
                            "create_playlist",
                            "set_sleep_timer",
                            "playback_control"
                        ]
                    },
                    "action_playlist_name": { "type": ["string", "null"] },
                    "action_sleep_minutes": { "type": ["integer", "null"] },
                    "action_playback_cmd": { "type": ["string", "null"] }
                },
                "required": [
                    "genres",
                    "exclude_genres",
                    "moods",
                    "exclude_moods",
                    "activities",
                    "languages",
                    "exclude_languages",
                    "vocal_types",
                    "exclude_versions",
                    "bpm_min",
                    "bpm_max",
                    "energy_min",
                    "energy_max",
                    "max_lufs_db",
                    "min_lufs_db",
                    "year_min",
                    "year_max",
                    "fts_terms",
                    "target_duration_mins",
                    "sort_by",
                    "limit",
                    "action_type",
                    "action_playlist_name",
                    "action_sleep_minutes",
                    "action_playback_cmd"
                ]
            }
        }
    })
}

fn build_system_prompt(rules: &DjRules) -> String {
    format!(
        "You are Prism's local music DJ query parser. Convert the user's request (and optional previous_query JSON) into ONE JSON object matching the schema below. Return ONLY valid JSON with no markdown, no explanation, and no thinking.\n\
        Controlled vocabularies (use ONLY values from these lists for moods/activities/languages/vocal_types/exclude_versions):\n\
        - moods / exclude_moods: {moods}\n\
        - activities: {activities}\n\
        - languages / exclude_languages: {languages}\n\
        - vocal_types: {vocal_types}\n\
        - exclude_versions: {versions}\n\
        - preferred genres (lowercase): {genres}\n\
        Rules:\n\
        - Energy range is integer 1..10. BPM range is integer 40..260. Limit is integer 1..200.\n\
        - Quiet/sleep requests: set max_lufs_db to -15.0 and exclude_versions to [\"live\", \"sped-up\"].\n\
        - action_type must be one of: query_only, play_now, queue_next, add_to_queue, create_playlist, set_sleep_timer, playback_control.\n\
        - For create_playlist set action_playlist_name; for set_sleep_timer set action_sleep_minutes; for playback_control set action_playback_cmd.\n\
        - Preserve previous_query filters unless the user explicitly replaces or removes them.",
        moods = rules.moods.join(", "),
        activities = rules.activities.join(", "),
        languages = rules.languages.join(", "),
        vocal_types = rules.vocal_types.join(", "),
        versions = rules.track_versions.join(", "),
        genres = rules.genres.join(", "),
    )
}

/// Strips stray `<think>...</think>` blocks (case-insensitive, multiline) and
/// outer markdown code fences (```` ```json ... ``` ```` or ```` ``` ... ``` ````).
pub fn strip_thinking_and_fences(raw: &str) -> String {
    let mut s = raw.to_string();

    // Remove all <think>...</think> blocks case-insensitively.
    loop {
        let lower = s.to_ascii_lowercase();
        let Some(start) = lower.find("<think>") else {
            break;
        };
        if let Some(rel_end) = lower[start + 7..].find("</think>") {
            let end = start + 7 + rel_end + 8;
            s.replace_range(start..end, "");
        } else {
            // Unclosed <think> block: strip from <think> to end.
            s.truncate(start);
            break;
        }
    }

    let trimmed = s.trim();

    // Strip leading/trailing markdown code fences if present.
    if let Some(after_open) = trimmed.strip_prefix("```") {
        let body = match after_open.find('\n') {
            Some(nl) => &after_open[nl + 1..],
            None => after_open,
        };
        let stripped = body
            .trim_end()
            .strip_suffix("```")
            .unwrap_or(body)
            .trim();
        return stripped.to_string();
    }

    trimmed.to_string()
}

#[derive(Debug, Deserialize)]
struct RawLocalAiResponse {
    #[serde(default)]
    genres: Vec<String>,
    #[serde(default)]
    exclude_genres: Vec<String>,
    #[serde(default)]
    moods: Vec<String>,
    #[serde(default)]
    exclude_moods: Vec<String>,
    #[serde(default)]
    activities: Vec<String>,
    #[serde(default)]
    languages: Vec<String>,
    #[serde(default)]
    exclude_languages: Vec<String>,
    #[serde(default)]
    vocal_types: Vec<String>,
    #[serde(default)]
    exclude_versions: Vec<String>,
    bpm_min: Option<i64>,
    bpm_max: Option<i64>,
    energy_min: Option<i64>,
    energy_max: Option<i64>,
    max_lufs_db: Option<f32>,
    min_lufs_db: Option<f32>,
    year_min: Option<u32>,
    year_max: Option<u32>,
    #[serde(default)]
    fts_terms: Vec<String>,
    target_duration_mins: Option<u32>,
    sort_by: Option<String>,
    limit: Option<i64>,
    #[serde(default = "default_action_type")]
    action_type: String,
    action_playlist_name: Option<String>,
    action_sleep_minutes: Option<u32>,
    action_playback_cmd: Option<String>,
}

fn default_action_type() -> String {
    "query_only".to_string()
}

fn filter_controlled(
    values: Vec<String>,
    allowed: &HashSet<&str>,
    field_name: &str,
    warnings: &mut Vec<String>,
) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in values {
        let norm = raw.trim().to_ascii_lowercase();
        if norm.is_empty() {
            continue;
        }
        if allowed.contains(norm.as_str()) {
            if seen.insert(norm.clone()) {
                out.push(norm);
            }
        } else {
            warnings.push(format!("Dropped unknown {}: {}", field_name, norm));
        }
    }
    out
}

fn normalize_free_tags(values: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in values {
        let norm = raw.trim().to_lowercase();
        if !norm.is_empty() && seen.insert(norm.clone()) {
            out.push(norm);
        }
    }
    out
}

/// Validates and clamps a raw JSON string from a local AI model against `load_dj_rules()`.
/// Unknown tags in controlled vocabularies are dropped and recorded as warnings.
/// `energy_min`/`energy_max` are clamped to `1..=10`, `bpm_min`/`bpm_max` to `40..=260`,
/// and `limit` to `1..=200`.
pub fn parse_and_validate_model_output(
    raw_content: &str,
    rules: &DjRules,
    active_track_key: Option<&str>,
) -> Result<(DjQuery, DjAction, Vec<String>), String> {
    let cleaned = strip_thinking_and_fences(raw_content);
    let raw: RawLocalAiResponse = serde_json::from_str(&cleaned)
        .map_err(|e| format!("Invalid JSON response: {}", e))?;

    let allowed_moods: HashSet<&str> = rules.moods.iter().map(|s| s.as_str()).collect();
    let allowed_activities: HashSet<&str> = rules.activities.iter().map(|s| s.as_str()).collect();
    let allowed_languages: HashSet<&str> = rules.languages.iter().map(|s| s.as_str()).collect();
    let allowed_vocals: HashSet<&str> = rules.vocal_types.iter().map(|s| s.as_str()).collect();
    let allowed_versions: HashSet<&str> = rules.track_versions.iter().map(|s| s.as_str()).collect();

    let mut warnings = Vec::new();

    let moods = filter_controlled(raw.moods, &allowed_moods, "mood", &mut warnings);
    let exclude_moods =
        filter_controlled(raw.exclude_moods, &allowed_moods, "exclude_mood", &mut warnings);
    let activities =
        filter_controlled(raw.activities, &allowed_activities, "activity", &mut warnings);
    let languages =
        filter_controlled(raw.languages, &allowed_languages, "language", &mut warnings);
    let exclude_languages = filter_controlled(
        raw.exclude_languages,
        &allowed_languages,
        "exclude_language",
        &mut warnings,
    );
    let vocal_types =
        filter_controlled(raw.vocal_types, &allowed_vocals, "vocal_type", &mut warnings);
    let exclude_versions = filter_controlled(
        raw.exclude_versions,
        &allowed_versions,
        "exclude_version",
        &mut warnings,
    );

    let mut bpm_min = raw.bpm_min.map(|v| v.clamp(40, 260) as u32);
    let mut bpm_max = raw.bpm_max.map(|v| v.clamp(40, 260) as u32);
    if let (Some(min), Some(max)) = (bpm_min, bpm_max) {
        if min > max {
            bpm_min = Some(max);
            bpm_max = Some(min);
        }
    }

    let mut energy_min = raw.energy_min.map(|v| v.clamp(1, 10) as u8);
    let mut energy_max = raw.energy_max.map(|v| v.clamp(1, 10) as u8);
    if let (Some(min), Some(max)) = (energy_min, energy_max) {
        if min > max {
            energy_min = Some(max);
            energy_max = Some(min);
        }
    }

    let limit = raw.limit.map(|v| v.clamp(1, 200) as usize);

    let action = match raw.action_type.trim().to_ascii_lowercase().as_str() {
        "query_only" | "" => DjAction::QueryOnly,
        "play_now" => DjAction::PlayNow,
        "queue_next" => DjAction::QueueNext,
        "add_to_queue" => DjAction::AddToQueue,
        "create_playlist" => {
            let name = raw
                .action_playlist_name
                .unwrap_or_default()
                .trim()
                .to_string();
            if name.is_empty() {
                return Err("action_type 'create_playlist' requires non-empty action_playlist_name".to_string());
            }
            DjAction::CreatePlaylist { name }
        }
        "set_sleep_timer" => {
            let minutes = raw
                .action_sleep_minutes
                .ok_or_else(|| "action_type 'set_sleep_timer' requires action_sleep_minutes".to_string())?;
            if minutes == 0 {
                return Err("action_sleep_minutes must be > 0".to_string());
            }
            DjAction::SetSleepTimer { minutes }
        }
        "playback_control" => {
            let cmd = raw
                .action_playback_cmd
                .unwrap_or_default()
                .trim()
                .to_string();
            if cmd.is_empty() {
                return Err("action_type 'playback_control' requires non-empty action_playback_cmd".to_string());
            }
            DjAction::PlaybackControl { cmd }
        }
        other => {
            return Err(format!("Unsupported action_type: {}", other));
        }
    };

    let query = DjQuery {
        genres: normalize_free_tags(raw.genres),
        exclude_genres: normalize_free_tags(raw.exclude_genres),
        moods,
        exclude_moods,
        activities,
        languages,
        exclude_languages,
        vocal_types,
        exclude_versions,
        bpm_min,
        bpm_max,
        energy_min,
        energy_max,
        max_lufs_db: raw.max_lufs_db.filter(|v| v.is_finite()),
        min_lufs_db: raw.min_lufs_db.filter(|v| v.is_finite()),
        year_min: raw.year_min,
        year_max: raw.year_max,
        seed_track_key: active_track_key
            .filter(|_| raw.sort_by.as_deref() == Some("similar"))
            .map(|s| s.to_string()),
        fts_terms: normalize_free_tags(raw.fts_terms),
        target_duration_mins: raw.target_duration_mins,
        sort_by: raw.sort_by.map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()),
        limit,
        ..Default::default()
    };

    Ok((query, action, warnings))
}

fn fallback_with_rules(
    message: &str,
    previous_query: Option<&DjQuery>,
    active_track_key: Option<&str>,
    reason: String,
) -> LocalAiParseOutcome {
    let parsed = match previous_query {
        Some(prev) => refine_query(prev, message, active_track_key),
        None => parse_natural_prompt(message, active_track_key),
    };
    LocalAiParseOutcome {
        query: parsed.query,
        action: parsed.action,
        used_local_ai: false,
        fallback_reason: Some(reason),
        unrecognized_terms: parsed.unrecognized_terms,
    }
}

fn extract_chat_completion_content(body: &str) -> Result<String, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|e| format!("Failed to parse chat completion envelope: {}", e))?;
    let content = val
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|first| first.get("message"))
        .and_then(|msg| msg.get("content"))
        .and_then(|c| c.as_str())
        .ok_or_else(|| "Missing choices[0].message.content in response".to_string())?;
    Ok(content.to_string())
}

/// Calls a loopback-only OpenAI-compatible local AI endpoint to parse `message` into a
/// structured `DjQuery` + `DjAction`. Sends only the user message, optional previous query JSON,
/// and controlled tag vocabulary (never the full library). Retries once on validation failure,
/// then falls back cleanly to `dj_engine` rules with a descriptive `fallback_reason`.
pub async fn parse_with_local_ai(
    config: &LocalAiConfig,
    message: &str,
    previous_query: Option<&DjQuery>,
    active_track_key: Option<&str>,
) -> LocalAiParseOutcome {
    if !config.enabled {
        return fallback_with_rules(
            message,
            previous_query,
            active_track_key,
            "Local AI is disabled".to_string(),
        );
    }

    if config.model.trim().is_empty() {
        return fallback_with_rules(
            message,
            previous_query,
            active_track_key,
            "No local AI model configured".to_string(),
        );
    }

    let parsed_url = match validate_loopback_url(&config.base_url) {
        Ok(u) => u,
        Err(err) => {
            return fallback_with_rules(
                message,
                previous_query,
                active_track_key,
                format!("Rejected local AI URL: {}", err),
            );
        }
    };

    let completions_path = if parsed_url.base_path.ends_with("/chat/completions") {
        parsed_url.base_path.clone()
    } else if parsed_url.base_path.ends_with("/v1") {
        join_path(&parsed_url.base_path, "/chat/completions")
    } else if parsed_url.base_path.is_empty() {
        "/v1/chat/completions".to_string()
    } else {
        join_path(&parsed_url.base_path, "/chat/completions")
    };

    let timeout = Duration::from_millis(if config.timeout_ms == 0 {
        DEFAULT_TIMEOUT_MS
    } else {
        config.timeout_ms
    });

    let rules = load_dj_rules();
    let system_prompt = build_system_prompt(rules);
    let response_format = build_response_format(rules);

    let user_payload = json!({
        "message": message,
        "previous_query": previous_query,
        "has_active_track": active_track_key.is_some(),
    })
    .to_string();

    let mut messages = vec![
        json!({ "role": "system", "content": system_prompt }),
        json!({ "role": "user", "content": user_payload }),
    ];

    let mut last_error = String::new();

    for attempt in 0..2 {
        let request_body = json!({
            "model": config.model,
            "messages": messages,
            "temperature": 0.0,
            "response_format": response_format,
            "chat_template_kwargs": { "enable_thinking": false }
        })
        .to_string();

        let (status, resp_body) = match http_request_json(
            &parsed_url,
            "POST",
            &completions_path,
            Some(&request_body),
            timeout,
        )
        .await
        {
            Ok(res) => res,
            Err(err) => {
                return fallback_with_rules(
                    message,
                    previous_query,
                    active_track_key,
                    format!("Local AI request failed: {}", err),
                );
            }
        };

        if !(200..300).contains(&status) {
            return fallback_with_rules(
                message,
                previous_query,
                active_track_key,
                format!("Local AI returned HTTP {}", status),
            );
        }

        let content = match extract_chat_completion_content(&resp_body) {
            Ok(c) => c,
            Err(err) => {
                last_error = err;
                if attempt == 0 {
                    messages.push(json!({
                        "role": "user",
                        "content": format!("Previous response was invalid ({}). Return only the valid JSON object.", last_error)
                    }));
                    continue;
                }
                break;
            }
        };

        match parse_and_validate_model_output(&content, rules, active_track_key) {
            Ok((query, action, warnings)) => {
                return LocalAiParseOutcome {
                    query,
                    action,
                    used_local_ai: true,
                    fallback_reason: None,
                    unrecognized_terms: warnings,
                };
            }
            Err(err) => {
                last_error = err;
                if attempt == 0 {
                    messages.push(json!({ "role": "assistant", "content": content }));
                    messages.push(json!({
                        "role": "user",
                        "content": format!("Validation error: {}. Fix this and return ONLY the corrected JSON object.", last_error)
                    }));
                }
            }
        }
    }

    fallback_with_rules(
        message,
        previous_query,
        active_track_key,
        format!("Local AI validation failed after retry: {}", last_error),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tokio::net::TcpListener;

    async fn spawn_mock_server<F>(handler: F) -> (String, tokio::task::JoinHandle<()>)
    where
        F: Fn(usize, String) -> (u16, String) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let counter = Arc::new(AtomicUsize::new(0));
        let handler = Arc::new(handler);

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let idx = counter.fetch_add(1, Ordering::SeqCst);
                let handler = Arc::clone(&handler);
                tokio::spawn(async move {
                    let mut buf = Vec::with_capacity(4096);
                    let mut tmp = [0u8; 4096];
                    let mut expected_len: Option<usize> = None;
                    let mut header_end: Option<usize> = None;
                    loop {
                        let Ok(n) = socket.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if header_end.is_none() {
                            if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
                                header_end = Some(pos + 4);
                                let hdr = String::from_utf8_lossy(&buf[..pos]);
                                for line in hdr.split("\r\n") {
                                    if let Some((k, v)) = line.split_once(':') {
                                        if k.trim().eq_ignore_ascii_case("content-length") {
                                            expected_len = v.trim().parse().ok();
                                        }
                                    }
                                }
                            }
                        }
                        if let Some(h_end) = header_end {
                            let body_len = buf.len() - h_end;
                            if expected_len.map_or(true, |el| body_len >= el) {
                                break;
                            }
                        }
                    }
                    let req_str = String::from_utf8_lossy(&buf).to_string();
                    let (status, resp_body) = handler(idx, req_str);
                    let reason = if status == 200 { "OK" } else { "Error" };
                    let raw = format!(
                        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        status,
                        reason,
                        resp_body.len(),
                        resp_body
                    );
                    let _ = socket.write_all(raw.as_bytes()).await;
                });
            }
        });

        (format!("http://127.0.0.1:{}/v1", addr.port()), handle)
    }

    fn chat_envelope(content: &str) -> String {
        json!({
            "choices": [{
                "message": { "role": "assistant", "content": content }
            }]
        })
        .to_string()
    }

    #[test]
    fn validates_loopback_urls_strictly() {
        assert!(validate_loopback_url("http://127.0.0.1:11434/v1").is_ok());
        assert!(validate_loopback_url("http://localhost:1234/v1").is_ok());
        assert!(validate_loopback_url("http://[::1]:8080/v1").is_ok());
        assert!(validate_loopback_url("http://localhost").is_ok());

        // Must reject external hosts, non-loopback IPs, HTTPS, credentials, spoofing.
        assert!(validate_loopback_url("http://example.com/v1").is_err());
        assert!(validate_loopback_url("http://192.168.1.10:11434/v1").is_err());
        assert!(validate_loopback_url("http://127.0.0.2:11434/v1").is_err());
        assert!(validate_loopback_url("http://0.0.0.0:11434/v1").is_err());
        assert!(validate_loopback_url("https://127.0.0.1:11434/v1").is_err());
        assert!(validate_loopback_url("http://localhost.evil.com/v1").is_err());
        assert!(validate_loopback_url("http://127.0.0.1@evil.com/v1").is_err());
        assert!(validate_loopback_url("http://[::2]:8080/v1").is_err());
    }

    #[test]
    fn strips_thinking_blocks_and_markdown_fences() {
        let raw = "<think>let me analyze this...\n</think>\n```json\n{\"moods\":[\"calm\"]}\n```";
        assert_eq!(strip_thinking_and_fences(raw), "{\"moods\":[\"calm\"]}");

        let raw_upper = "<THINK>internal reasoning</THINK>\n  ```\n{\"action_type\":\"query_only\"}\n```  ";
        assert_eq!(
            strip_thinking_and_fences(raw_upper),
            "{\"action_type\":\"query_only\"}"
        );

        let plain = "  {\"a\": 1}  ";
        assert_eq!(strip_thinking_and_fences(plain), "{\"a\": 1}");
    }

    #[test]
    fn response_schema_is_flat_without_ref_or_float_minimum() {
        let rules = load_dj_rules();
        let format = build_response_format(rules);
        let serialized = format.to_string();

        assert_eq!(format["type"], "json_schema");
        assert!(!serialized.contains("\"$ref\""), "schema must not contain $ref");
        assert!(!serialized.contains("\"minimum\""), "schema must not contain minimum");
        assert!(!serialized.contains("\"maximum\""), "schema must not contain maximum");

        let props = format["json_schema"]["schema"]["properties"]
            .as_object()
            .expect("properties object required");
        assert!(props.contains_key("moods"));
        assert!(props.contains_key("energy_min"));
        assert!(props.contains_key("action_type"));
    }

    #[test]
    fn validation_drops_hallucinated_tags_and_clamps_ranges() {
        let rules = load_dj_rules();
        let raw = json!({
            "genres": ["K-Pop", "Synthwave"],
            "moods": ["upbeat", "sparkly-unicorn"],
            "exclude_moods": ["sad", "fake-mood"],
            "activities": ["gaming", "moon-walking"],
            "languages": ["ko", "klingon"],
            "exclude_languages": ["es", "elvish"],
            "vocal_types": ["vocal", "telepathic"],
            "exclude_versions": ["live", "hologram"],
            "bpm_min": 5,
            "bpm_max": 999,
            "energy_min": 0,
            "energy_max": 42,
            "limit": 500,
            "action_type": "query_only"
        })
        .to_string();

        let (query, action, warnings) =
            parse_and_validate_model_output(&raw, rules, None).expect("should validate");

        assert_eq!(action, DjAction::QueryOnly);
        assert_eq!(query.genres, vec!["k-pop", "synthwave"]);
        assert_eq!(query.moods, vec!["upbeat"]);
        assert_eq!(query.exclude_moods, vec!["sad"]);
        assert_eq!(query.activities, vec!["gaming"]);
        assert_eq!(query.languages, vec!["ko"]);
        assert_eq!(query.exclude_languages, vec!["es"]);
        assert_eq!(query.vocal_types, vec!["vocal"]);
        assert_eq!(query.exclude_versions, vec!["live"]);
        assert_eq!(query.bpm_min, Some(40));
        assert_eq!(query.bpm_max, Some(260));
        assert_eq!(query.energy_min, Some(1));
        assert_eq!(query.energy_max, Some(10));
        assert_eq!(query.limit, Some(200));
        assert_eq!(warnings.len(), 7);
    }

    #[tokio::test]
    async fn mock_server_happy_path() {
        let (base_url, handle) = spawn_mock_server(|_idx, req| {
            assert!(req.contains("\"enable_thinking\":false"));
            let content = "<think>ok</think>```json\n{\"genres\":[\"k-pop\"],\"moods\":[\"upbeat\"],\"activities\":[\"gaming\"],\"limit\":15,\"action_type\":\"play_now\"}\n```";
            (200, chat_envelope(content))
        })
        .await;

        let cfg = LocalAiConfig {
            enabled: true,
            base_url,
            model: "qwen3:1.7b".to_string(),
            timeout_ms: 2000,
        };

        let outcome = parse_with_local_ai(&cfg, "upbeat kpop for gaming", None, None).await;
        handle.abort();

        assert!(outcome.used_local_ai);
        assert!(outcome.fallback_reason.is_none());
        assert_eq!(outcome.action, DjAction::PlayNow);
        assert_eq!(outcome.query.genres, vec!["k-pop"]);
        assert_eq!(outcome.query.moods, vec!["upbeat"]);
        assert_eq!(outcome.query.activities, vec!["gaming"]);
        assert_eq!(outcome.query.limit, Some(15));
    }

    #[tokio::test]
    async fn mock_server_retries_once_on_invalid_then_succeeds() {
        let (base_url, handle) = spawn_mock_server(|idx, req| {
            if idx == 0 {
                // Invalid JSON on first attempt.
                (200, chat_envelope("not valid json at all"))
            } else {
                // Second attempt must include the validation error feedback.
                assert!(req.contains("Validation error:"));
                (
                    200,
                    chat_envelope("{\"moods\":[\"chill\"],\"action_type\":\"query_only\"}"),
                )
            }
        })
        .await;

        let cfg = LocalAiConfig {
            enabled: true,
            base_url,
            model: "qwen2.5:1.5b".to_string(),
            timeout_ms: 2000,
        };

        let outcome = parse_with_local_ai(&cfg, "something chill", None, None).await;
        handle.abort();

        assert!(outcome.used_local_ai);
        assert!(outcome.fallback_reason.is_none());
        assert_eq!(outcome.query.moods, vec!["chill"]);
    }

    #[tokio::test]
    async fn mock_server_falls_back_with_reason_on_persistent_invalid_json() {
        let (base_url, handle) = spawn_mock_server(|_idx, _req| {
            (200, chat_envelope("{broken"))
        })
        .await;

        let cfg = LocalAiConfig {
            enabled: true,
            base_url,
            model: "qwen2.5:1.5b".to_string(),
            timeout_ms: 2000,
        };

        let outcome = parse_with_local_ai(&cfg, "upbeat kpop for gaming", None, None).await;
        handle.abort();

        assert!(!outcome.used_local_ai);
        let reason = outcome.fallback_reason.expect("fallback reason must be set");
        assert!(reason.contains("validation failed after retry"), "got: {}", reason);
        // Fallback still produces a valid Rules query.
        assert!(outcome.query.genres.contains(&"k-pop".to_string()));
    }

    #[tokio::test]
    async fn mock_server_falls_back_on_http_error() {
        let (base_url, handle) = spawn_mock_server(|_idx, _req| {
            (500, "{\"error\":\"boom\"}".to_string())
        })
        .await;

        let cfg = LocalAiConfig {
            enabled: true,
            base_url,
            model: "qwen2.5:1.5b".to_string(),
            timeout_ms: 2000,
        };

        let outcome = parse_with_local_ai(&cfg, "chill music", None, None).await;
        handle.abort();

        assert!(!outcome.used_local_ai);
        assert!(outcome
            .fallback_reason
            .unwrap_or_default()
            .contains("HTTP 500"));
    }

    #[tokio::test]
    async fn rejects_non_loopback_custom_url_without_connecting() {
        let cfg = LocalAiConfig {
            enabled: true,
            base_url: "http://example.com:11434/v1".to_string(),
            model: "qwen2.5:1.5b".to_string(),
            timeout_ms: 500,
        };
        let outcome = parse_with_local_ai(&cfg, "upbeat pop", None, None).await;
        assert!(!outcome.used_local_ai);
        assert!(outcome
            .fallback_reason
            .unwrap_or_default()
            .contains("Rejected local AI URL"));

        let servers = detect_local_ai_servers(Some("http://example.com:11434/v1")).await;
        let custom = servers.iter().find(|s| s.name == "Custom").unwrap();
        assert!(!custom.reachable);
        assert!(custom.models.is_empty());
    }
}
