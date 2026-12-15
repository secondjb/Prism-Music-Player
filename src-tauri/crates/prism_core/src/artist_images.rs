use crate::library_db::{
    clear_artist_image_records, get_artist_image_record, upsert_artist_image_record,
    ArtistImageCacheRecord,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use parking_lot::Mutex;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_ARTIST_MEM_CACHE: usize = 256;
const MAX_IMAGE_DIM: u32 = 512;
const NOT_FOUND_TTL_SECS: i64 = 7 * 24 * 60 * 60;
const BASE_ERROR_BACKOFF_SECS: i64 = 5 * 60;
const MAX_ERROR_BACKOFF_SECS: i64 = 24 * 60 * 60;
const MIN_OUTBOUND_INTERVAL: Duration = Duration::from_millis(350);

struct BoundedArtistMemCache {
    map: HashMap<String, String>,
    order: VecDeque<String>,
    max_entries: usize,
}

impl BoundedArtistMemCache {
    fn new(max_entries: usize) -> Self {
        Self {
            map: HashMap::with_capacity(max_entries),
            order: VecDeque::with_capacity(max_entries),
            max_entries,
        }
    }

    fn get(&self, key: &str) -> Option<&String> {
        self.map.get(key)
    }

    fn insert(&mut self, key: String, value: String) {
        if !self.map.contains_key(&key) {
            if self.map.len() >= self.max_entries {
                if let Some(oldest) = self.order.pop_front() {
                    self.map.remove(&oldest);
                }
            }
            self.order.push_back(key.clone());
        }
        self.map.insert(key, value);
    }

    fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
    }
}

static ARTIST_MEM_CACHE: OnceLock<Mutex<BoundedArtistMemCache>> = OnceLock::new();
static RATE_LIMIT_STATE: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn mem_cache() -> &'static Mutex<BoundedArtistMemCache> {
    ARTIST_MEM_CACHE.get_or_init(|| Mutex::new(BoundedArtistMemCache::new(MAX_ARTIST_MEM_CACHE)))
}

fn rate_limit_gate() -> &'static Mutex<Option<Instant>> {
    RATE_LIMIT_STATE.get_or_init(|| Mutex::new(None))
}

pub fn normalize_artist_key(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub fn is_invalid_artist_name(name: &str) -> bool {
    let key = normalize_artist_key(name);
    key.is_empty()
        || key == "unknown"
        || key == "<unknown>"
        || key == "unknown artist"
        || key == "various artists"
}

fn fnv1a_64_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", hash)
}

fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn compute_error_backoff_secs(failure_count: u32) -> i64 {
    let shift = failure_count.saturating_sub(1).min(10);
    let backoff = BASE_ERROR_BACKOFF_SECS.saturating_mul(1i64 << shift);
    backoff.min(MAX_ERROR_BACKOFF_SECS)
}

fn artist_image_disk_path(app_data_dir: &Path, artist_key: &str) -> PathBuf {
    app_data_dir
        .join("artist_images")
        .join(format!("{}.jpg", fnv1a_64_hex(artist_key)))
}

fn encode_jpeg_data_url(bytes: &[u8]) -> Option<String> {
    let img = image::load_from_memory(bytes).ok()?;
    let resized = if img.width() > MAX_IMAGE_DIM || img.height() > MAX_IMAGE_DIM {
        img.resize(
            MAX_IMAGE_DIM,
            MAX_IMAGE_DIM,
            image::imageops::FilterType::Triangle,
        )
    } else {
        img
    };
    let rgb = resized.to_rgb8();
    let mut jpeg_buf = Vec::with_capacity(16384);
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_buf, 84);
    encoder
        .encode(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            image::ExtendedColorType::Rgb8,
        )
        .ok()?;
    Some(format!(
        "data:image/jpeg;base64,{}",
        STANDARD.encode(&jpeg_buf)
    ))
}

fn encode_validated_jpeg_bytes(bytes: &[u8]) -> Option<Vec<u8>> {
    let img = image::load_from_memory(bytes).ok()?;
    let resized = if img.width() > MAX_IMAGE_DIM || img.height() > MAX_IMAGE_DIM {
        img.resize(
            MAX_IMAGE_DIM,
            MAX_IMAGE_DIM,
            image::imageops::FilterType::Triangle,
        )
    } else {
        img
    };
    let rgb = resized.to_rgb8();
    let mut jpeg_buf = Vec::with_capacity(16384);
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_buf, 84);
    encoder
        .encode(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            image::ExtendedColorType::Rgb8,
        )
        .ok()?;
    Some(jpeg_buf)
}

fn write_atomic_bytes(dest: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dest.with_extension(format!("jpg.tmp.{}", seq));
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&tmp, dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            b' ' => out.push_str("%20"),
            other => {
                out.push('%');
                out.push_str(&format!("{:02X}", other));
            }
        }
    }
    out
}

fn parse_https_url(url: &str) -> Option<(bool, String, u16, String)> {
    let (is_https, rest) = if let Some(r) = url.strip_prefix("https://") {
        (true, r)
    } else if let Some(r) = url.strip_prefix("http://") {
        (false, r)
    } else {
        return None;
    };

    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };

    let (host, port) = if let Some(colon) = host_port.rfind(':') {
        let p = host_port[colon + 1..].parse::<u16>().ok()?;
        (&host_port[..colon], p)
    } else {
        (host_port, if is_https { 443 } else { 80 })
    };

    if host.is_empty() {
        return None;
    }

    Some((is_https, host.to_string(), port, path.to_string()))
}

#[cfg(target_os = "windows")]
fn http_get_bytes(url: &str, timeout_ms: i32) -> Result<(u16, Vec<u8>), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Networking::WinHttp::{
        WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable,
        WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
        WinHttpSetTimeouts, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE,
        WINHTTP_OPEN_REQUEST_FLAGS, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
    };

    let (is_https, host, port, path) =
        parse_https_url(url).ok_or_else(|| "Invalid URL".to_string())?;

    let ua_w: Vec<u16> = "PrismMusicPlayer/0.4.0\0".encode_utf16().collect();
    let host_w: Vec<u16> = format!("{}\0", host).encode_utf16().collect();
    let method_w: Vec<u16> = "GET\0".encode_utf16().collect();
    let path_w: Vec<u16> = format!("{}\0", path).encode_utf16().collect();

    unsafe {
        let session = WinHttpOpen(
            PCWSTR(ua_w.as_ptr()),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        );
        if session.is_null() {
            return Err("WinHttpOpen failed".to_string());
        }
        let _ = WinHttpSetTimeouts(session, timeout_ms, timeout_ms, timeout_ms, timeout_ms);

        let connect = WinHttpConnect(session, PCWSTR(host_w.as_ptr()), port, 0);
        if connect.is_null() {
            let _ = WinHttpCloseHandle(session);
            return Err("WinHttpConnect failed".to_string());
        }

        let flags = if is_https {
            WINHTTP_FLAG_SECURE
        } else {
            WINHTTP_OPEN_REQUEST_FLAGS(0)
        };
        let request = WinHttpOpenRequest(
            connect,
            PCWSTR(method_w.as_ptr()),
            PCWSTR(path_w.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            flags,
        );
        if request.is_null() {
            let _ = WinHttpCloseHandle(connect);
            let _ = WinHttpCloseHandle(session);
            return Err("WinHttpOpenRequest failed".to_string());
        }

        let sent = WinHttpSendRequest(request, None, None, 0, 0, 0);
        if sent.is_err() {
            let _ = WinHttpCloseHandle(request);
            let _ = WinHttpCloseHandle(connect);
            let _ = WinHttpCloseHandle(session);
            return Err("WinHttpSendRequest failed".to_string());
        }

        if WinHttpReceiveResponse(request, std::ptr::null_mut()).is_err() {
            let _ = WinHttpCloseHandle(request);
            let _ = WinHttpCloseHandle(connect);
            let _ = WinHttpCloseHandle(session);
            return Err("WinHttpReceiveResponse failed".to_string());
        }

        let mut status_code: u32 = 0;
        let mut status_len: u32 = std::mem::size_of::<u32>() as u32;
        let _ = WinHttpQueryHeaders(
            request,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some(&mut status_code as *mut u32 as *mut std::ffi::c_void),
            &mut status_len,
            std::ptr::null_mut(),
        );

        let mut body: Vec<u8> = Vec::with_capacity(8192);
        const MAX_BODY_BYTES: usize = 6 * 1024 * 1024;
        loop {
            let mut avail: u32 = 0;
            if WinHttpQueryDataAvailable(request, &mut avail).is_err() || avail == 0 {
                break;
            }
            if body.len() + avail as usize > MAX_BODY_BYTES {
                break;
            }
            let mut chunk = vec![0u8; avail as usize];
            let mut read: u32 = 0;
            if WinHttpReadData(
                request,
                chunk.as_mut_ptr() as *mut std::ffi::c_void,
                avail,
                &mut read,
            )
            .is_err()
                || read == 0
            {
                break;
            }
            body.extend_from_slice(&chunk[..read as usize]);
        }

        let _ = WinHttpCloseHandle(request);
        let _ = WinHttpCloseHandle(connect);
        let _ = WinHttpCloseHandle(session);
        Ok((status_code as u16, body))
    }
}

#[cfg(not(target_os = "windows"))]
fn http_get_bytes(_url: &str, _timeout_ms: i32) -> Result<(u16, Vec<u8>), String> {
    Err("HTTP client unavailable on this target".to_string())
}

fn pace_outbound_request() {
    let mut guard = rate_limit_gate().lock();
    if let Some(last) = *guard {
        let elapsed = last.elapsed();
        if elapsed < MIN_OUTBOUND_INTERVAL {
            std::thread::sleep(MIN_OUTBOUND_INTERVAL - elapsed);
        }
    }
    *guard = Some(Instant::now());
}

enum FetchOutcome {
    Found { jpeg_bytes: Vec<u8>, source: &'static str },
    NotFound,
    TransientError,
}

fn is_deezer_placeholder_url(url: &str) -> bool {
    // Deezer uses `/images/artist//` (empty md5 hash) when no artist photo exists
    url.contains("/images/artist//") || url.trim().is_empty()
}

fn fetch_from_deezer(artist_name: &str) -> FetchOutcome {
    pace_outbound_request();
    let url = format!(
        "https://api.deezer.com/search/artist?q={}&limit=5",
        url_encode(artist_name)
    );
    let Ok((status, body)) = http_get_bytes(&url, 5500) else {
        return FetchOutcome::TransientError;
    };
    if status == 429 || status >= 500 {
        return FetchOutcome::TransientError;
    }
    if status != 200 {
        return FetchOutcome::NotFound;
    }

    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return FetchOutcome::NotFound;
    };
    let Some(items) = json.get("data").and_then(|d| d.as_array()) else {
        return FetchOutcome::NotFound;
    };
    if items.is_empty() {
        return FetchOutcome::NotFound;
    }

    let target_key = normalize_artist_key(artist_name);
    let chosen = items
        .iter()
        .find(|item| {
            item.get("name")
                .and_then(|n| n.as_str())
                .map(|s| normalize_artist_key(s) == target_key)
                .unwrap_or(false)
        })
        .unwrap_or(&items[0]);

    let img_url = chosen
        .get("picture_big")
        .or_else(|| chosen.get("picture_medium"))
        .and_then(|v| v.as_str())
        .filter(|u| !is_deezer_placeholder_url(u));

    let Some(img_url) = img_url else {
        return FetchOutcome::NotFound;
    };

    let Ok((img_status, img_bytes)) = http_get_bytes(img_url, 7000) else {
        return FetchOutcome::TransientError;
    };
    if img_status == 429 || img_status >= 500 {
        return FetchOutcome::TransientError;
    }
    if img_status != 200 || img_bytes.is_empty() {
        return FetchOutcome::NotFound;
    }

    if let Some(jpeg) = encode_validated_jpeg_bytes(&img_bytes) {
        FetchOutcome::Found {
            jpeg_bytes: jpeg,
            source: "deezer",
        }
    } else {
        FetchOutcome::NotFound
    }
}

fn fetch_from_wikipedia(artist_name: &str) -> FetchOutcome {
    let base_slug = artist_name.trim().replace(' ', "_");
    let candidates = [
        base_slug.clone(),
        format!("{}_(musician)", base_slug),
        format!("{}_(band)", base_slug),
        format!("{}_(singer)", base_slug),
    ];

    for (idx, slug) in candidates.iter().enumerate() {
        pace_outbound_request();
        let url = format!(
            "https://en.wikipedia.org/api/rest_v1/page/summary/{}",
            url_encode(slug)
        );
        let Ok((status, body)) = http_get_bytes(&url, 5500) else {
            return FetchOutcome::TransientError;
        };
        if status == 429 || status >= 500 {
            return FetchOutcome::TransientError;
        }
        if status != 200 {
            continue;
        }
        let Ok(json) = serde_json::from_slice::<serde_json::Value>(&body) else {
            continue;
        };
        if json.get("type").and_then(|v| v.as_str()) == Some("disambiguation") {
            continue;
        }
        if idx == 0 {
            let desc = format!(
                "{} {}",
                json.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                json.get("extract").and_then(|v| v.as_str()).unwrap_or("")
            )
            .to_lowercase();
            let music_hints = [
                "singer",
                "rapper",
                "musician",
                "band",
                "duo",
                "group",
                "dj",
                "producer",
                "songwriter",
                "composer",
                "vocalist",
                "musical",
                "discography",
            ];
            if !desc.trim().is_empty() && !music_hints.iter().any(|h| desc.contains(h)) {
                continue;
            }
        }
        let Some(thumb_url) = json
            .get("thumbnail")
            .and_then(|t| t.get("source"))
            .and_then(|s| s.as_str())
        else {
            continue;
        };
        if let Ok((img_status, img_bytes)) = http_get_bytes(thumb_url, 7000) {
            if img_status == 200 {
                if let Some(jpeg) = encode_validated_jpeg_bytes(&img_bytes) {
                    return FetchOutcome::Found {
                        jpeg_bytes: jpeg,
                        source: "wikipedia",
                    };
                }
            }
        }
    }

    FetchOutcome::NotFound
}

pub fn get_or_fetch_artist_image(
    app_data_dir: &Path,
    artist_name: &str,
    force_refresh: bool,
    allow_network: bool,
) -> Option<String> {
    if is_invalid_artist_name(artist_name) {
        return None;
    }

    let trimmed = artist_name.trim();
    let key = normalize_artist_key(trimmed);

    if !force_refresh {
        if let Some(cached) = mem_cache().lock().get(&key).cloned() {
            return Some(cached);
        }

        if let Ok(Some(record)) = get_artist_image_record(app_data_dir, &key) {
            if record.status == "found" {
                if let Some(ref fp) = record.file_path {
                    let disk_path = Path::new(fp);
                    if let Ok(bytes) = std::fs::read(disk_path) {
                        if let Some(data_url) = encode_jpeg_data_url(&bytes).or_else(|| {
                            Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(&bytes)))
                        }) {
                            mem_cache().lock().insert(key.clone(), data_url.clone());
                            return Some(data_url);
                        }
                    }
                }
            } else if now_unix_secs() < record.retry_after {
                return None;
            }
        }
    }

    if !allow_network {
        return None;
    }

    let prev_failures = get_artist_image_record(app_data_dir, &key)
        .ok()
        .flatten()
        .map(|r| r.failure_count)
        .unwrap_or(0);

    let outcome = match fetch_from_deezer(trimmed) {
        FetchOutcome::Found { jpeg_bytes, source } => FetchOutcome::Found { jpeg_bytes, source },
        FetchOutcome::NotFound => fetch_from_wikipedia(trimmed),
        FetchOutcome::TransientError => FetchOutcome::TransientError,
    };

    let now = now_unix_secs();
    match outcome {
        FetchOutcome::Found { jpeg_bytes, source } => {
            let dest = artist_image_disk_path(app_data_dir, &key);
            if write_atomic_bytes(&dest, &jpeg_bytes).is_ok() {
                let _ = upsert_artist_image_record(
                    app_data_dir,
                    &ArtistImageCacheRecord {
                        artist_key: key.clone(),
                        artist_name: trimmed.to_string(),
                        file_path: Some(dest.to_string_lossy().to_string()),
                        source: Some(source.to_string()),
                        status: "found".to_string(),
                        checked_at: now,
                        retry_after: now + NOT_FOUND_TTL_SECS,
                        failure_count: 0,
                    },
                );
            }
            let data_url = format!("data:image/jpeg;base64,{}", STANDARD.encode(&jpeg_bytes));
            mem_cache().lock().insert(key, data_url.clone());
            Some(data_url)
        }
        FetchOutcome::NotFound => {
            let _ = upsert_artist_image_record(
                app_data_dir,
                &ArtistImageCacheRecord {
                    artist_key: key,
                    artist_name: trimmed.to_string(),
                    file_path: None,
                    source: None,
                    status: "not_found".to_string(),
                    checked_at: now,
                    retry_after: now + NOT_FOUND_TTL_SECS,
                    failure_count: 0,
                },
            );
            None
        }
        FetchOutcome::TransientError => {
            let next_failures = prev_failures.saturating_add(1);
            let backoff = compute_error_backoff_secs(next_failures);
            let _ = upsert_artist_image_record(
                app_data_dir,
                &ArtistImageCacheRecord {
                    artist_key: key,
                    artist_name: trimmed.to_string(),
                    file_path: None,
                    source: None,
                    status: "error".to_string(),
                    checked_at: now,
                    retry_after: now + backoff,
                    failure_count: next_failures,
                },
            );
            None
        }
    }
}

pub fn clear_artist_image_cache(app_data_dir: &Path) -> Result<(), String> {
    mem_cache().lock().clear();
    let dir = app_data_dir.join("artist_images");
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    clear_artist_image_records(app_data_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, ImageFormat, Rgba};
    use std::io::Cursor;

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("prism_artist_img_{}_{}", name, nanos));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_test_png(w: u32, h: u32) -> Vec<u8> {
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_pixel(w, h, Rgba([64, 128, 240, 255]));
        let mut bytes = Vec::new();
        img.write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        bytes
    }

    #[test]
    fn test_invalid_artist_names_rejected() {
        assert!(is_invalid_artist_name(""));
        assert!(is_invalid_artist_name("   "));
        assert!(is_invalid_artist_name("Unknown Artist"));
        assert!(is_invalid_artist_name("<unknown>"));
        assert!(is_invalid_artist_name("Various Artists"));
        assert!(!is_invalid_artist_name("Tyler, The Creator"));
    }

    #[test]
    fn test_exponential_backoff_bounds() {
        assert_eq!(compute_error_backoff_secs(1), 300);
        assert_eq!(compute_error_backoff_secs(2), 600);
        assert_eq!(compute_error_backoff_secs(3), 1200);
        assert_eq!(compute_error_backoff_secs(20), MAX_ERROR_BACKOFF_SECS);
    }

    #[test]
    fn test_disk_and_db_cached_artist_image_served_offline() {
        let dir = temp_dir("offline_cache");
        let png = make_test_png(300, 300);
        let jpeg = encode_validated_jpeg_bytes(&png).unwrap();
        let key = normalize_artist_key("Daft Punk");
        let dest = artist_image_disk_path(&dir, &key);
        write_atomic_bytes(&dest, &jpeg).unwrap();

        let now = now_unix_secs();
        upsert_artist_image_record(
            &dir,
            &ArtistImageCacheRecord {
                artist_key: key.clone(),
                artist_name: "Daft Punk".into(),
                file_path: Some(dest.to_string_lossy().to_string()),
                source: Some("deezer".into()),
                status: "found".into(),
                checked_at: now,
                retry_after: now + 3600,
                failure_count: 0,
            },
        )
        .unwrap();

        // Clear mem cache so it must load from SQLite + disk
        mem_cache().lock().clear();
        let res = get_or_fetch_artist_image(&dir, "  daft   punk ", false, false);
        assert!(res.is_some());
        assert!(res.unwrap().starts_with("data:image/jpeg;base64,"));

        clear_artist_image_cache(&dir).unwrap();
        assert!(!dest.exists());
        assert!(get_or_fetch_artist_image(&dir, "Daft Punk", false, false).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_negative_cache_respects_retry_window() {
        let dir = temp_dir("neg_cache");
        let key = normalize_artist_key("Obscure Local Artist");
        let now = now_unix_secs();
        upsert_artist_image_record(
            &dir,
            &ArtistImageCacheRecord {
                artist_key: key.clone(),
                artist_name: "Obscure Local Artist".into(),
                file_path: None,
                source: None,
                status: "not_found".into(),
                checked_at: now,
                retry_after: now + 3600,
                failure_count: 0,
            },
        )
        .unwrap();

        mem_cache().lock().clear();
        assert!(get_or_fetch_artist_image(&dir, "Obscure Local Artist", false, true).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
