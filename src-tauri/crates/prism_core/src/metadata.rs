use base64::{engine::general_purpose::STANDARD, Engine as _};
use metaflac::Tag;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackMetadata {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artists: Option<Vec<String>>,
    pub album: String,
    pub duration_secs: f64,
    pub sample_rate: u32,
    pub bit_depth: u32,
    pub channels: u16,
    pub bit_rate_kbps: Option<u32>,
    pub replay_gain_db: Option<f32>,
    pub replay_gain_peak: Option<f32>,
    pub replay_gain_album_db: Option<f32>,
    pub replay_gain_album_peak: Option<f32>,
    pub embedded_art_base64: Option<String>,
    pub unsynced_lyrics: Option<String>,
    pub genre: Option<String>,
    pub year: Option<u32>,
    pub date: Option<String>,
    pub key: Option<String>,
    pub bpm: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing_since: Option<u64>,
}


fn parse_replay_gain_db(gain_str: &str) -> Option<f32> {
    let clean = gain_str.trim()
        .replace("dB", "").replace("db", "").replace("DB", "").replace("Db", "")
        .replace(",", ".");
    clean.trim().parse::<f32>().ok()
}

fn parse_replay_gain_peak(peak_str: &str) -> Option<f32> {
    let clean = peak_str.trim().replace(",", ".");
    clean.trim().parse::<f32>().ok()
}

const MAX_FULL_ART_CACHE_ENTRIES: usize = 32;
const MAX_THUMB_ART_CACHE_ENTRIES: usize = 256;

struct BoundedArtCache {
    map: std::collections::HashMap<String, Option<String>>,
    order: std::collections::VecDeque<String>,
    max_entries: usize,
}

impl BoundedArtCache {
    fn new(max_entries: usize) -> Self {
        Self {
            map: std::collections::HashMap::with_capacity(max_entries),
            order: std::collections::VecDeque::with_capacity(max_entries),
            max_entries,
        }
    }

    fn get(&self, key: &str) -> Option<&Option<String>> {
        self.map.get(key)
    }

    fn insert(&mut self, key: String, value: Option<String>) {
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

    fn remove(&mut self, key: &str) {
        if self.map.remove(key).is_some() {
            self.order.retain(|k| k != key);
        }
    }

    fn remove_with_prefix(&mut self, prefix: &str) {
        if self.map.is_empty() {
            return;
        }
        self.map.retain(|k, _| !k.starts_with(prefix));
        self.order.retain(|k| !k.starts_with(prefix));
    }
}

static FULL_ART_CACHE: std::sync::OnceLock<parking_lot::Mutex<BoundedArtCache>> = std::sync::OnceLock::new();
static THUMB_ART_CACHE: std::sync::OnceLock<parking_lot::Mutex<BoundedArtCache>> = std::sync::OnceLock::new();

fn get_full_art_cache() -> &'static parking_lot::Mutex<BoundedArtCache> {
    FULL_ART_CACHE.get_or_init(|| parking_lot::Mutex::new(BoundedArtCache::new(MAX_FULL_ART_CACHE_ENTRIES)))
}

fn get_thumb_art_cache() -> &'static parking_lot::Mutex<BoundedArtCache> {
    THUMB_ART_CACHE.get_or_init(|| parking_lot::Mutex::new(BoundedArtCache::new(MAX_THUMB_ART_CACHE_ENTRIES)))
}

pub fn clear_art_cache() {
    get_full_art_cache().lock().clear();
    get_thumb_art_cache().lock().clear();
}

pub fn clear_art_disk_cache(app_data_dir: &Path) {
    let dir = app_data_dir.join("art_thumbs");
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Invalidates in-memory and on-disk cached artwork for specific modified track paths.
/// Performs a single pass over `art_thumbs` only when `paths` is non-empty.
pub fn invalidate_art_cache_for_paths(app_data_dir: &Path, paths: &[String]) {
    if paths.is_empty() {
        return;
    }

    {
        let mut full = get_full_art_cache().lock();
        let mut thumb = get_thumb_art_cache().lock();
        for p in paths {
            full.remove(p);
            thumb.remove_with_prefix(&format!("{}#", p));
        }
    }

    let thumb_dir = app_data_dir.join("art_thumbs");
    if !thumb_dir.exists() {
        return;
    }

    let hashes: std::collections::HashSet<String> = paths.iter().map(|p| fnv1a_64_hex(p)).collect();
    if let Ok(entries) = std::fs::read_dir(&thumb_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if let Some((hash, _)) = name.to_string_lossy().split_once('_') {
                if hashes.contains(hash) {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
}

fn fnv1a_64_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", hash)
}

const MAX_ART_THUMB_FILES: usize = 4000;
const PRUNE_TARGET_THUMB_FILES: usize = 3500;

static THUMB_TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static THUMB_WRITE_COUNT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

fn art_thumb_disk_path_with_ext(
    app_data_dir: &Path,
    path_str: &str,
    dim: u32,
    ext: &str,
) -> PathBuf {
    app_data_dir
        .join("art_thumbs")
        .join(format!("{}_{}.{}", fnv1a_64_hex(path_str), dim, ext))
}

fn prune_art_thumbs_if_needed(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, std::time::SystemTime)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("tmp") {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
                files.push((path, modified));
            }
        }
    }
    if files.len() > MAX_ART_THUMB_FILES {
        files.sort_by_key(|(_, modified)| *modified);
        let to_remove = files.len().saturating_sub(PRUNE_TARGET_THUMB_FILES);
        for (path, _) in files.into_iter().take(to_remove) {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod art_cache_tests {
    use super::{encode_art_data_url, BoundedArtCache};
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use image::{ImageBuffer, ImageFormat, Rgba};
    use std::io::Cursor;

    #[test]
    fn test_art_cache_eviction() {
        let mut cache = BoundedArtCache::new(3);
        cache.insert("a".into(), Some("1".into()));
        cache.insert("b".into(), Some("2".into()));
        cache.insert("c".into(), Some("3".into()));
        cache.insert("d".into(), Some("4".into()));
        assert!(cache.get("a").is_none());
        assert_eq!(cache.get("d"), Some(&Some("4".to_string())));
    }

    fn make_synthetic_png(width: u32, height: u32) -> Vec<u8> {
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_pixel(width, height, Rgba([120, 80, 220, 255]));
        let mut bytes = Vec::new();
        img.write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        bytes
    }

    #[test]
    fn test_encode_art_data_url_downscales_large_png_to_jpeg() {
        let png_bytes = make_synthetic_png(512, 512);
        let data_url = encode_art_data_url(&png_bytes, "image/png", Some(128)).unwrap();
        assert!(data_url.starts_with("data:image/jpeg;base64,"));
        let b64 = data_url.strip_prefix("data:image/jpeg;base64,").unwrap();
        let decoded_bytes = STANDARD.decode(b64).unwrap();
        let decoded_img = image::load_from_memory(&decoded_bytes).unwrap();
        assert!(decoded_img.width() <= 128 && decoded_img.height() <= 128);
    }

    #[test]
    fn test_encode_art_data_url_preserves_full_quality_when_none() {
        let png_bytes = make_synthetic_png(512, 512);
        let data_url = encode_art_data_url(&png_bytes, "image/png", None).unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));
        let b64 = data_url.strip_prefix("data:image/png;base64,").unwrap();
        let decoded_bytes = STANDARD.decode(b64).unwrap();
        let decoded_img = image::load_from_memory(&decoded_bytes).unwrap();
        assert_eq!((decoded_img.width(), decoded_img.height()), (512, 512));
    }

    #[test]
    fn test_invalidate_art_cache_for_paths_removes_only_target() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "prism_art_invalidation_test_{}",
            std::process::id()
        ));
        let thumb_dir = tmp_dir.join("art_thumbs");
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&thumb_dir).unwrap();

        let target = r"C:\Music\target.flac".to_string();
        let other = r"C:\Music\other.flac".to_string();

        let target_96 = super::art_thumb_disk_path_with_ext(&tmp_dir, &target, 96, "jpg");
        let target_256 = super::art_thumb_disk_path_with_ext(&tmp_dir, &target, 256, "png");
        let other_96 = super::art_thumb_disk_path_with_ext(&tmp_dir, &other, 96, "jpg");

        std::fs::write(&target_96, b"old96").unwrap();
        std::fs::write(&target_256, b"old256").unwrap();
        std::fs::write(&other_96, b"keep").unwrap();

        super::invalidate_art_cache_for_paths(&tmp_dir, std::slice::from_ref(&target));

        assert!(!target_96.exists());
        assert!(!target_256.exists());
        assert!(other_96.exists());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}

fn encode_art_raw<'a>(
    bytes: &'a [u8],
    mime: &'a str,
    max_size: Option<u32>,
) -> (std::borrow::Cow<'a, [u8]>, String) {
    if let Some(dim) = max_size.filter(|&d| d > 0) {
        if let Ok(img) = image::load_from_memory(bytes) {
            if img.width() <= dim && img.height() <= dim && bytes.len() <= 32 * 1024 {
                return (std::borrow::Cow::Borrowed(bytes), mime.to_string());
            }
            let resized = if img.width() > dim || img.height() > dim {
                img.resize(dim, dim, image::imageops::FilterType::Triangle)
            } else {
                img
            };
            let rgb = resized.to_rgb8();
            let mut jpeg_buf = Vec::with_capacity(8192);
            let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_buf, 82);
            if encoder
                .encode(
                    rgb.as_raw(),
                    rgb.width(),
                    rgb.height(),
                    image::ExtendedColorType::Rgb8,
                )
                .is_ok()
            {
                return (std::borrow::Cow::Owned(jpeg_buf), "image/jpeg".to_string());
            }
        }
    }

    (std::borrow::Cow::Borrowed(bytes), mime.to_string())
}

fn encode_art_data_url(bytes: &[u8], mime: &str, max_size: Option<u32>) -> Option<String> {
    let (raw, out_mime) = encode_art_raw(bytes, mime, max_size);
    let encoded = STANDARD.encode(raw.as_ref());
    Some(format!("data:{};base64,{}", out_mime, encoded))
}

fn extract_raw_track_art_bytes(path_str: &str) -> Option<(Vec<u8>, String)> {
    let path = Path::new(path_str);

    let is_flac = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("flac"))
        .unwrap_or(false);

    if is_flac {
        if let Ok(tag) = Tag::read_from_path(path) {
            if let Some(pic) = tag.pictures().next() {
                let mime = if pic.mime_type.is_empty() {
                    "image/jpeg".to_string()
                } else {
                    pic.mime_type.clone()
                };
                return Some((pic.data.clone(), mime));
            }
        }
    }

    // Secondary: Read embedded artwork from MP3, M4A, AAC, OGG, etc. via lofty
    {
        use lofty::file::TaggedFileExt;
        use lofty::probe::Probe;
        if let Ok(tagged_file) = Probe::open(path).and_then(|p| p.read()) {
            for tag in tagged_file.tags() {
                if let Some(pic) = tag.pictures().first() {
                    let mime = match pic.mime_type() {
                        Some(lofty::picture::MimeType::Jpeg) => "image/jpeg".to_string(),
                        Some(lofty::picture::MimeType::Png) => "image/png".to_string(),
                        Some(lofty::picture::MimeType::Bmp) => "image/bmp".to_string(),
                        Some(lofty::picture::MimeType::Gif) => "image/gif".to_string(),
                        _ => "image/jpeg".to_string(),
                    };
                    return Some((pic.data().to_vec(), mime));
                }
            }
        }
    }

    // Fallback: Check folder for cover image only if the file itself has no embedded art
    if let Some(parent) = path.parent() {
        #[cfg(target_os = "windows")]
        const COVER_CANDIDATES: &[&str] = &[
            "cover.jpg",
            "cover.png",
            "folder.jpg",
            "folder.png",
            "album.jpg",
            "album.png",
            "art.jpg",
            "art.png",
        ];
        #[cfg(not(target_os = "windows"))]
        const COVER_CANDIDATES: &[&str] = &[
            "cover.jpg",
            "cover.png",
            "folder.jpg",
            "folder.png",
            "album.jpg",
            "album.png",
            "Cover.jpg",
            "Folder.jpg",
            "Album.jpg",
            "art.jpg",
            "art.png",
        ];

        for name in COVER_CANDIDATES {
            let img_path = parent.join(name);
            if img_path.exists() {
                if let Ok(bytes) = std::fs::read(&img_path) {
                    let mime = if name.to_lowercase().ends_with(".png") {
                        "image/png".to_string()
                    } else {
                        "image/jpeg".to_string()
                    };
                    return Some((bytes, mime));
                }
            }
        }
    }

    None
}

pub fn extract_track_art(path_str: &str, max_size: Option<u32>) -> Option<String> {
    extract_track_art_with_dir(None, path_str, max_size)
}

pub fn extract_track_art_with_dir(
    app_data_dir: Option<&Path>,
    path_str: &str,
    max_size: Option<u32>,
) -> Option<String> {
    if let Some(dim) = max_size.filter(|&d| d > 0) {
        let thumb_key = format!("{}#{}", path_str, dim);
        {
            let guard = get_thumb_art_cache().lock();
            if let Some(cached) = guard.get(&thumb_key) {
                return cached.clone();
            }
        }

        if let Some(dir) = app_data_dir {
            for (ext, mime) in [("jpg", "image/jpeg"), ("png", "image/png")] {
                let disk_path = art_thumb_disk_path_with_ext(dir, path_str, dim, ext);
                if let Ok(disk_bytes) = std::fs::read(&disk_path) {
                    if !disk_bytes.is_empty() {
                        let data_url =
                            format!("data:{};base64,{}", mime, STANDARD.encode(&disk_bytes));
                        get_thumb_art_cache()
                            .lock()
                            .insert(thumb_key, Some(data_url.clone()));
                        return Some(data_url);
                    }
                }
            }
        }

        let found = extract_raw_track_art_bytes(path_str).map(|(bytes, mime)| {
            let (raw, out_mime) = encode_art_raw(&bytes, &mime, Some(dim));

            if let Some(dir) = app_data_dir {
                let disk_ext = match out_mime.as_str() {
                    "image/png" => Some("png"),
                    "image/jpeg" => Some("jpg"),
                    _ => None,
                };
                if let Some(ext) = disk_ext {
                    let disk_path = art_thumb_disk_path_with_ext(dir, path_str, dim, ext);
                    if let Some(parent) = disk_path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                        let seq = THUMB_TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let tmp_path = parent.join(format!(
                            "{}_{}.{}.{}.tmp",
                            fnv1a_64_hex(path_str),
                            dim,
                            ext,
                            seq
                        ));
                        if std::fs::write(&tmp_path, raw.as_ref()).is_ok() {
                            if std::fs::rename(&tmp_path, &disk_path).is_err() {
                                let _ = std::fs::remove_file(&tmp_path);
                            } else if THUMB_WRITE_COUNT
                                .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                                % 128
                                == 0
                            {
                                prune_art_thumbs_if_needed(parent);
                            }
                        } else {
                            let _ = std::fs::remove_file(&tmp_path);
                        }
                    }
                }
            }

            format!("data:{};base64,{}", out_mime, STANDARD.encode(raw.as_ref()))
        });

        get_thumb_art_cache().lock().insert(thumb_key, found.clone());
        return found;
    }

    {
        let guard = get_full_art_cache().lock();
        if let Some(cached) = guard.get(path_str) {
            return cached.clone();
        }
    }

    let found = extract_raw_track_art_bytes(path_str)
        .and_then(|(bytes, mime)| encode_art_data_url(&bytes, &mime, None));
    get_full_art_cache()
        .lock()
        .insert(path_str.to_string(), found.clone());
    found
}

/// On-demand lyrics extraction from a FLAC file.
/// Reads directly from disk, bypassing any cached library.json.
pub fn extract_track_lyrics(path_str: &str) -> Option<String> {
    let path = Path::new(path_str);

    // Primary: Read from Vorbis comments via metaflac
    if let Ok(tag) = Tag::read_from_path(path) {
        if let Some(c) = tag.vorbis_comments() {
            let mut best_lyrics = None;
            let mut best_score = 0;

            for (key, values) in &c.comments {
                let key_upper = key.to_uppercase();

                let score = if key_upper == "SYNCEDLYRICS" {
                    10
                } else if key_upper == "LYRICS" {
                    8
                } else if key_upper == "UNSYNCEDLYRICS" {
                    7
                } else if key_upper == "USLT" {
                    5
                } else if key_upper.contains("SYNCED") && !key_upper.contains("UNSYNCED") {
                    9
                } else if key_upper == "TEXT" {
                    1
                } else {
                    0
                };

                if score > best_score {
                    if !values.is_empty() {
                        let l = values.join("\n");
                        let cleaned = l.trim_matches('\0').trim();
                        if !cleaned.is_empty() {
                            best_score = score;
                            best_lyrics = Some(cleaned.to_string());
                        }
                    }
                }
            }
            if best_lyrics.is_some() {
                return best_lyrics;
            }
        }
    }

    // Secondary: Read via Lofty
    let parse_opts = lofty::config::ParseOptions::new().read_cover_art(false);
    if let Ok(tagged_file) = lofty::probe::Probe::open(path)
        .map(|p| p.options(parse_opts))
        .and_then(|p| p.read())
    {
        use lofty::file::TaggedFileExt;
        for tag in tagged_file.tags() {
            if let Some(lyrics) = tag.get_string(&lofty::tag::ItemKey::Lyrics) {
                let cleaned = lyrics.trim_matches('\0').trim();
                if !cleaned.is_empty() {
                    return Some(cleaned.to_string());
                }
            }
        }
    }

    // Fallback: Probe via Symphonia for ID3v2 / embedded metadata
    extract_lyrics_via_symphonia(path)
}

fn extract_lyrics_via_symphonia(path: &Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mss = symphonia::core::io::MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = symphonia::core::probe::Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &Default::default(), &Default::default())
        .ok()?;
    let mut reader = probed.format;
    let metadata_rev = reader.metadata();
    let metadata = metadata_rev.current()?;

    let mut best_lyrics = None;
    let mut best_score = 0;

    for t in metadata.tags() {
        let std_key_str = format!("{:?}", t.std_key).to_uppercase();
        let key_name = t.key.to_uppercase();

        let score = if key_name == "SYNCEDLYRICS" || std_key_str.contains("SYNCED") {
            10
        } else if key_name == "LYRICS" || std_key_str.contains("LYRICS") {
            8
        } else if key_name == "UNSYNCEDLYRICS" {
            7
        } else if key_name == "USLT" {
            5
        } else if key_name.contains("SYNCED") && !key_name.contains("UNSYNCED") {
            9
        } else {
            0
        };

        if score > best_score {
            let val = t.value.to_string();
            let cleaned = val.trim_matches('\0').trim();
            if !cleaned.is_empty() {
                best_score = score;
                best_lyrics = Some(cleaned.to_string());
            }
        }
    }
    best_lyrics
}

pub fn parse_flac_file(path: &Path) -> Option<TrackMetadata> {
    let tag = Tag::read_from_path(path).ok()?;
    let comments = tag.vorbis_comments();

    let path_str = path.to_string_lossy().to_string();
    let filename = path.file_stem()?.to_string_lossy().to_string();

    let title = comments
        .and_then(|c| c.title().map(|t| t.join(", ")))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| filename.clone());

    let raw_vorbis_artists: Vec<String> = comments
        .and_then(|c| c.artist().map(|a| collect_cleaned_artist_values(a.iter().map(|s| s.as_str()))))
        .unwrap_or_default();

    let mut raw_vorbis_artists_plural: Vec<String> = Vec::new();
    if let Some(c) = comments {
        for (k, values) in &c.comments {
            if k.eq_ignore_ascii_case("ARTISTS") {
                raw_vorbis_artists_plural.extend(
                    collect_cleaned_artist_values(values.iter().map(|s| s.as_str())),
                );
            }
        }
    }

    let artists: Option<Vec<String>> = if raw_vorbis_artists_plural.len() > 1 {
        Some(raw_vorbis_artists_plural.clone())
    } else if raw_vorbis_artists.len() > 1 {
        Some(raw_vorbis_artists.clone())
    } else {
        None
    };

    let artist = if !raw_vorbis_artists.is_empty() {
        raw_vorbis_artists.join(", ")
    } else if !raw_vorbis_artists_plural.is_empty() {
        raw_vorbis_artists_plural.join(", ")
    } else {
        "Unknown Artist".to_string()
    };

    let album = comments
        .and_then(|c| c.album().map(|a| a.join(", ")))
        .filter(|a| !a.is_empty())
        .unwrap_or_else(|| "Unknown Album".to_string());

    let mut replay_gain_db = None;
    let mut replay_gain_peak = None;
    let mut replay_gain_album_db = None;
    let mut replay_gain_album_peak = None;
    let mut unsynced_lyrics = None;
    let mut genre = None;
    let mut year = None;
    let mut date = None;
    let mut key = None;
    let mut bpm = None;

    if let Some(c) = comments {
        for (k, v) in c.comments.iter() {
            let key_upper = k.to_ascii_uppercase();
            if let Some(val) = v.first() {
                if replay_gain_db.is_none() && (key_upper == "REPLAYGAIN_TRACK_GAIN" || key_upper == "TRACK_GAIN" || key_upper == "R128_TRACK_GAIN") {
                    replay_gain_db = parse_replay_gain_db(val);
                }
                if replay_gain_peak.is_none() && (key_upper == "REPLAYGAIN_TRACK_PEAK" || key_upper == "TRACK_PEAK") {
                    replay_gain_peak = parse_replay_gain_peak(val);
                }
                if replay_gain_album_db.is_none() && (key_upper == "REPLAYGAIN_ALBUM_GAIN" || key_upper == "ALBUM_GAIN" || key_upper == "R128_ALBUM_GAIN") {
                    replay_gain_album_db = parse_replay_gain_db(val);
                }
                if replay_gain_album_peak.is_none() && (key_upper == "REPLAYGAIN_ALBUM_PEAK" || key_upper == "ALBUM_PEAK") {
                    replay_gain_album_peak = parse_replay_gain_peak(val);
                }
            }
        }

        if let Some(g_list) = c.get("GENRE") {
            if let Some(g) = g_list.first() {
                let cleaned = g.trim();
                if !cleaned.is_empty() {
                    genre = Some(cleaned.to_string());
                }
            }
        }

        if let Some(d_list) = c.get("DATE").or_else(|| c.get("YEAR")) {
            if let Some(d) = d_list.first() {
                let cleaned = d.trim();
                if !cleaned.is_empty() {
                    date = Some(cleaned.to_string());
                    if let Some(y_str) = cleaned.split('-').next().or_else(|| cleaned.split('/').next()) {
                        if let Ok(y_num) = y_str.parse::<u32>() {
                            year = Some(y_num);
                        }
                    }
                }
            }
        }

        // Case-insensitive vorbis tag search for Key and BPM
        for (k_name, values) in &c.comments {
            let key_upper = k_name.to_uppercase();
            if key.is_none() && (key_upper == "INITIALKEY" || key_upper == "KEY" || key_upper == "TKEY") {
                if let Some(k) = values.first() {
                    let cleaned = k.trim();
                    if !cleaned.is_empty() {
                        key = Some(cleaned.to_string());
                    }
                }
            }
            if bpm.is_none() && (key_upper == "BPM" || key_upper == "TBPM" || key_upper == "TEMPO") {
                if let Some(b) = values.first() {
                    let clean = b.to_uppercase().replace("BPM", "").trim().to_string();
                    if let Ok(val) = clean.parse::<f32>() {
                        bpm = Some(val as u32);
                    } else if let Ok(val) = clean.parse::<u32>() {
                        bpm = Some(val);
                    }
                }
            }
        }

        let mut best_lyrics = None;
        let mut best_score = 0;

        for (k_name, values) in &c.comments {
            let key_upper = k_name.to_uppercase();

            let score = if key_upper == "SYNCEDLYRICS" {
                10
            } else if key_upper == "LYRICS" {
                8
            } else if key_upper == "UNSYNCEDLYRICS" {
                7
            } else if key_upper == "USLT" {
                5
            } else if key_upper.contains("SYNCED") && !key_upper.contains("UNSYNCED") {
                9
            } else if key_upper == "TEXT" {
                1
            } else {
                0
            };

            if score > best_score {
                if !values.is_empty() {
                    let l = values.join("\n");
                    let cleaned = l.trim_matches('\0').trim();
                    if !cleaned.is_empty() {
                        best_score = score;
                        best_lyrics = Some(cleaned.to_string());
                    }
                }
            }
        }
        if best_lyrics.is_some() {
            unsynced_lyrics = best_lyrics;
        }
    }

    // Secondary fallback using lofty: only probe when essential tags are missing from Vorbis comments
    let needs_lofty_fallback = comments.is_none()
        || title == filename
        || artist == "Unknown Artist"
        || album == "Unknown Album"
        || genre.is_none()
        || year.is_none();

    if needs_lofty_fallback {
        let parse_opts = lofty::config::ParseOptions::new().read_cover_art(false);
        if let Ok(tagged_file) = lofty::probe::Probe::open(path)
            .map(|p| p.options(parse_opts))
            .and_then(|p| p.read())
        {
            use lofty::file::TaggedFileExt;
            use lofty::tag::Accessor;

            for t in tagged_file.tags() {
                if genre.is_none() {
                    if let Some(g) = t.genre() {
                        genre = Some(g.to_string());
                    }
                }
                if year.is_none() {
                    if let Some(y) = t.year() {
                        year = Some(y);
                    }
                }
                if key.is_none() {
                    if let Some(k_item) = t.get_string(&lofty::tag::ItemKey::InitialKey) {
                        key = Some(k_item.to_string());
                    }
                }
                if bpm.is_none() {
                    if let Some(b_item) = t.get_string(&lofty::tag::ItemKey::Bpm) {
                        let clean = b_item.to_uppercase().replace("BPM", "").trim().to_string();
                        if let Ok(b_val) = clean.parse::<f32>() {
                            bpm = Some(b_val as u32);
                        }
                    }
                }

                for item in t.items() {
                    let k_str = format!("{:?}", item.key()).to_uppercase();
                    if key.is_none() && (k_str.contains("INITIALKEY") || k_str.contains("KEY") || k_str.contains("TKEY")) {
                        if let lofty::tag::ItemValue::Text(val) = item.value() {
                            let cleaned = val.trim();
                            if !cleaned.is_empty() { key = Some(cleaned.to_string()); }
                        }
                    }
                    if bpm.is_none() && (k_str.contains("BPM") || k_str.contains("TEMPO") || k_str.contains("TBPM")) {
                        if let lofty::tag::ItemValue::Text(val) = item.value() {
                            let clean = val.to_uppercase().replace("BPM", "").trim().to_string();
                            if let Ok(b_val) = clean.parse::<f32>() {
                                bpm = Some(b_val as u32);
                            }
                        }
                    }
                }
            }
        }
    }

    // Secondary fallback: Probe via Symphonia for ID3v2 / embedded metadata
    if unsynced_lyrics.is_none() {
        unsynced_lyrics = extract_lyrics_via_symphonia(path);
    }

    let stream_info = tag.get_streaminfo()?;
    let sample_rate = stream_info.sample_rate;
    let bit_depth = stream_info.bits_per_sample as u32;
    let channels = stream_info.num_channels as u16;
    let duration_secs = if sample_rate > 0 {
        stream_info.total_samples as f64 / sample_rate as f64
    } else {
        0.0
    };

    let file_size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let bit_rate_kbps = if duration_secs > 0.0 && file_size > 0 {
        Some((file_size as f64 * 8.0 / duration_secs / 1000.0) as u32)
    } else {
        None
    };

    let id = format!("{:x}", md5_hash(&path_str));

    Some(TrackMetadata {
        id,
        path: path_str,
        title,
        artist,
        artists,
        album,
        duration_secs,
        sample_rate,
        bit_depth,
        channels,
        bit_rate_kbps,
        replay_gain_db,
        replay_gain_peak,
        replay_gain_album_db,
        replay_gain_album_peak,
        embedded_art_base64: None, // On-demand art fetching keeps library tiny and ultra-fast
        unsynced_lyrics,
        genre,
        year,
        date,
        key,
        bpm,
        missing_since: None,
    })

}

pub fn parse_audio_file(path: &Path) -> Option<TrackMetadata> {
    let is_flac = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("flac"))
        .unwrap_or(false);
    if is_flac {
        if let Some(t) = parse_flac_file(path) {
            return Some(t);
        }
    }

    use lofty::file::AudioFile;
    use lofty::file::TaggedFileExt;
    use lofty::probe::Probe;
    use lofty::tag::Accessor;

    let path_str = path.to_string_lossy().to_string();
    let filename = path.file_stem()?.to_string_lossy().to_string();

    let parse_opts = lofty::config::ParseOptions::new().read_cover_art(false);
    let tagged_file = Probe::open(path).ok()?.options(parse_opts).read().ok()?;

    let properties = tagged_file.properties();
    let duration_secs = properties.duration().as_secs_f64();
    let sample_rate = properties.sample_rate().unwrap_or(44100);
    let bit_depth = properties.bit_depth().unwrap_or(16) as u32;
    let channels = properties.channels().unwrap_or(2) as u16;
    let bit_rate_kbps = properties.audio_bitrate();

    let mut title = filename.clone();
    let mut artist = "Unknown Artist".to_string();
    let mut artists: Option<Vec<String>> = None;
    let mut album = "Unknown Album".to_string();
    let mut genre = None;
    let mut year = None;
    let date = None;
    let mut key = None;
    let mut bpm = None;
    let mut replay_gain_db = None;
    let mut replay_gain_peak = None;
    let mut replay_gain_album_db = None;
    let mut replay_gain_album_peak = None;
    let mut unsynced_lyrics = None;

    for tag in tagged_file.tags() {
        if unsynced_lyrics.is_none() {
            if let Some(l) = tag.get_string(&lofty::tag::ItemKey::Lyrics) {
                let cleaned = l.trim_matches('\0').trim();
                if !cleaned.is_empty() {
                    unsynced_lyrics = Some(cleaned.to_string());
                }
            }
        }
        if let Some(t) = tag.title() {
            let cleaned = t.trim();
            if !cleaned.is_empty() { title = cleaned.to_string(); }
        }
        let multi_track_artists = collect_cleaned_artist_values(
            tag.get_strings(&lofty::tag::ItemKey::TrackArtist),
        );
        if !multi_track_artists.is_empty() {
            artist = multi_track_artists.join(", ");
            if multi_track_artists.len() > 1 && artists.is_none() {
                artists = Some(multi_track_artists);
            }
        } else if let Some(a) = tag.artist() {
            let cleaned = a.trim();
            if !cleaned.is_empty() { artist = cleaned.to_string(); }
        }
        if let Some(al) = tag.album() {
            let cleaned = al.trim();
            if !cleaned.is_empty() { album = cleaned.to_string(); }
        }
        if genre.is_none() {
            if let Some(g) = tag.genre() {
                let cleaned = g.trim();
                if !cleaned.is_empty() { genre = Some(cleaned.to_string()); }
            }
        }
        if year.is_none() {
            if let Some(y) = tag.year() {
                year = Some(y);
            }
        }
        if key.is_none() {
            if let Some(k) = tag.get_string(&lofty::tag::ItemKey::InitialKey) {
                let cleaned = k.trim();
                if !cleaned.is_empty() { key = Some(cleaned.to_string()); }
            }
        }
        if bpm.is_none() {
            if let Some(b) = tag.get_string(&lofty::tag::ItemKey::Bpm) {
                let clean = b.to_uppercase().replace("BPM", "").trim().to_string();
                if let Ok(b_val) = clean.parse::<f32>() {
                    bpm = Some(b_val as u32);
                }
            }
        }

        if replay_gain_db.is_none() {
            if let Some(g) = tag.get_string(&lofty::tag::ItemKey::ReplayGainTrackGain) {
                replay_gain_db = parse_replay_gain_db(g);
            }
        }
        if replay_gain_peak.is_none() {
            if let Some(p) = tag.get_string(&lofty::tag::ItemKey::ReplayGainTrackPeak) {
                replay_gain_peak = parse_replay_gain_peak(p);
            }
        }
        if replay_gain_album_db.is_none() {
            if let Some(ag) = tag.get_string(&lofty::tag::ItemKey::ReplayGainAlbumGain) {
                replay_gain_album_db = parse_replay_gain_db(ag);
            }
        }
        if replay_gain_album_peak.is_none() {
            if let Some(ap) = tag.get_string(&lofty::tag::ItemKey::ReplayGainAlbumPeak) {
                replay_gain_album_peak = parse_replay_gain_peak(ap);
            }
        }

        let mut plural_artists_tag: Vec<String> = Vec::new();
        for item in tag.items() {
            let k_str = format!("{:?}", item.key()).to_uppercase();
            if let lofty::tag::ItemValue::Text(val) = item.value() {
                let cleaned = val.trim();
                if matches!(item.key(), lofty::tag::ItemKey::Unknown(k) if k.eq_ignore_ascii_case("ARTISTS"))
                    || (k_str.contains("ARTISTS") && !k_str.contains("ALBUM"))
                {
                    plural_artists_tag.extend(collect_cleaned_artist_values(std::iter::once(val.as_str())));
                }
                if key.is_none() && (k_str.contains("INITIALKEY") || k_str.contains("KEY") || k_str.contains("TKEY")) {
                    if !cleaned.is_empty() { key = Some(cleaned.to_string()); }
                }
                if bpm.is_none() && (k_str.contains("BPM") || k_str.contains("TEMPO") || k_str.contains("TBPM")) {
                    let clean = cleaned.to_uppercase().replace("BPM", "").trim().to_string();
                    if let Ok(b_val) = clean.parse::<f32>() {
                        bpm = Some(b_val as u32);
                    }
                }
                if replay_gain_db.is_none() && (k_str.contains("REPLAYGAIN_TRACK_GAIN") || k_str.contains("REPLAYGAINTRACKGAIN") || k_str.contains("TRACK_GAIN") || k_str.contains("TRACKGAIN")) {
                    replay_gain_db = parse_replay_gain_db(cleaned);
                }
                if replay_gain_peak.is_none() && (k_str.contains("REPLAYGAIN_TRACK_PEAK") || k_str.contains("REPLAYGAINTRACKPEAK") || k_str.contains("TRACK_PEAK") || k_str.contains("TRACKPEAK")) {
                    replay_gain_peak = parse_replay_gain_peak(cleaned);
                }
                if replay_gain_album_db.is_none() && (k_str.contains("REPLAYGAIN_ALBUM_GAIN") || k_str.contains("REPLAYGAINALBUMGAIN") || k_str.contains("ALBUM_GAIN") || k_str.contains("ALBUMGAIN")) {
                    replay_gain_album_db = parse_replay_gain_db(cleaned);
                }
                if replay_gain_album_peak.is_none() && (k_str.contains("REPLAYGAIN_ALBUM_PEAK") || k_str.contains("REPLAYGAINALBUMPEAK") || k_str.contains("ALBUM_PEAK") || k_str.contains("ALBUMPEAK")) {
                    replay_gain_album_peak = parse_replay_gain_peak(cleaned);
                }
            }
        }
        let deduped_plural = collect_cleaned_artist_values(plural_artists_tag.iter().map(|s| s.as_str()));
        if deduped_plural.len() > 1 {
            if artist == "Unknown Artist" {
                artist = deduped_plural.join(", ");
            }
            artists = Some(deduped_plural);
        }
    }

    if unsynced_lyrics.is_none() {
        unsynced_lyrics = extract_lyrics_via_symphonia(path);
    }

    let id = format!("{:x}", md5_hash(&path_str));

    Some(TrackMetadata {
        id,
        path: path_str,
        title,
        artist,
        artists,
        album,
        duration_secs,
        sample_rate,
        bit_depth,
        channels,
        bit_rate_kbps,
        replay_gain_db,
        replay_gain_peak,
        replay_gain_album_db,
        replay_gain_album_peak,
        embedded_art_base64: None,
        unsynced_lyrics,
        genre,
        year,
        date,
        key,
        bpm,
        missing_since: None,
    })
}

fn md5_hash(input: &str) -> u128 {
    let mut hash: u128 = 0xcbf29ce484222325;
    for byte in input.bytes() {
        hash ^= byte as u128;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

pub fn normalize_android_path(dir_path: &str) -> String {
    let mut path = dir_path.to_string();

    path = path.replace("%3A", ":").replace("%3a", ":")
               .replace("%2F", "/").replace("%2f", "/")
               .replace("%20", " ");

    if path.contains("primary:") {
        if let Some(idx) = path.find("primary:") {
            let relative = &path[idx + "primary:".len()..];
            let clean_relative = relative.trim_start_matches('/');
            if clean_relative.is_empty() {
                return "/storage/emulated/0".to_string();
            } else {
                return format!("/storage/emulated/0/{}", clean_relative);
            }
        }
    }

    if path.contains("raw:") {
        if let Some(idx) = path.find("raw:") {
            let raw_path = &path[idx + "raw:".len()..];
            return raw_path.to_string();
        }
    }

    path
}

fn normalize_dir_for_prefix(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let trimmed = s.trim_end_matches('/');
    #[cfg(target_os = "windows")]
    {
        trimmed.to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        trimmed.to_string()
    }
}

fn is_path_excluded(file_path: &Path, excluded_prefixes: &[String]) -> bool {
    if excluded_prefixes.is_empty() {
        return false;
    }
    let file_norm = normalize_dir_for_prefix(file_path);
    excluded_prefixes.iter().any(|exc| {
        if exc.is_empty() {
            return false;
        }
        if file_norm == *exc {
            return true;
        }
        if let Some(rest) = file_norm.strip_prefix(exc.as_str()) {
            rest.starts_with('/')
        } else {
            false
        }
    })
}

pub fn collect_audio_paths(
    included_dirs: &[String],
    excluded_dirs: &[String],
) -> Vec<PathBuf> {
    let mut all_audio_paths: Vec<PathBuf> = Vec::new();
    let excluded_prefixes: Vec<String> = excluded_dirs
        .iter()
        .map(|d| normalize_dir_for_prefix(Path::new(&normalize_android_path(d))))
        .filter(|s| !s.is_empty())
        .collect();

    for raw_dir in included_dirs {
        let normalized = normalize_android_path(raw_dir);
        let mut target_paths = vec![PathBuf::from(&normalized)];

        if !Path::new(&normalized).exists() && normalized.contains("Music") {
            let fallback = PathBuf::from("/storage/emulated/0/Music");
            if fallback.exists() {
                target_paths.push(fallback);
            }
        }

        for p_buf in target_paths {
            if !p_buf.exists() {
                continue;
            }

            let paths: Vec<PathBuf> = WalkDir::new(&p_buf)
                .into_iter()
                .filter_map(|e| e.ok())
                .filter(|e| e.path().is_file())
                .filter(|e| {
                    let is_supported = e
                        .path()
                        .extension()
                        .map(|ext| {
                            let ext_str = ext.to_string_lossy().to_lowercase();
                            matches!(
                                ext_str.as_str(),
                                "flac" | "mp3" | "m4a" | "wav" | "ogg" | "aac" | "aiff" | "alac" | "wma"
                            )
                        })
                        .unwrap_or(false);
                    if !is_supported {
                        return false;
                    }

                    !is_path_excluded(e.path(), &excluded_prefixes)
                })
                .map(|e| e.path().to_path_buf())
                .collect();

            all_audio_paths.extend(paths);
        }
    }

    all_audio_paths.sort();
    all_audio_paths.dedup();
    all_audio_paths
}

pub fn scan_configured_directories(
    included_dirs: &[String],
    excluded_dirs: &[String],
) -> Vec<TrackMetadata> {
    let all_audio_paths = collect_audio_paths(included_dirs, excluded_dirs);
    all_audio_paths
        .into_par_iter()
        .filter_map(|path| parse_audio_file(&path))
        .collect()
}

pub fn scan_directory_for_tracks(dir_path: &str) -> Vec<TrackMetadata> {
    scan_configured_directories(&[dir_path.to_string()], &[])
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefreshLibraryResult {
    pub tracks: Vec<TrackMetadata>,
    pub added_count: usize,
    pub missing_count: usize,
    pub restored_count: usize,
    pub removed_count: usize,
    pub total_count: usize,
    #[serde(default)]
    pub updated_count: usize,
    #[serde(default)]
    pub added_track_names: Vec<String>,
    #[serde(default)]
    pub updated_track_names: Vec<String>,
    #[serde(default)]
    pub removed_track_names: Vec<String>,
}

pub fn file_fingerprint(path: &Path) -> (Option<i64>, Option<i64>) {
    match std::fs::metadata(path) {
        Ok(meta) => {
            let size = Some(meta.len() as i64);
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64);
            (mtime, size)
        }
        Err(_) => (None, None),
    }
}

pub fn refresh_configured_directories(
    app_data_path: &Path,
    included_dirs: &[String],
    excluded_dirs: &[String],
) -> Result<RefreshLibraryResult, String> {
    let existing_tracks = load_library_from_disk(app_data_path).unwrap_or_default();
    let cached_fingerprints =
        crate::library_db::load_track_fingerprints(app_data_path).unwrap_or_default();
    let current_audio_paths = collect_audio_paths(included_dirs, excluded_dirs);

    fn normalize_key(p: &Path) -> String {
        p.to_string_lossy().replace('\\', "/").to_lowercase()
    }

    use std::collections::{HashMap, HashSet};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    use std::time::{SystemTime, UNIX_EPOCH};

    let mut disk_paths_map: HashMap<String, PathBuf> = HashMap::new();
    for p in &current_audio_paths {
        disk_paths_map.insert(normalize_key(p), p.clone());
    }

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    let one_day_secs: u64 = 24 * 60 * 60; // 86400 seconds (1 day)

    let mut updated_tracks: Vec<TrackMetadata> = existing_tracks;
    let updated_count = AtomicUsize::new(0);
    let updated_track_names: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let new_fingerprints: Mutex<HashMap<String, (Option<i64>, Option<i64>)>> =
        Mutex::new(HashMap::new());
    let art_invalidation_paths: Mutex<Vec<String>> = Mutex::new(Vec::new());

    // Update metadata for existing tracks present on disk in parallel (skipping unchanged mtime+size)
    updated_tracks.par_iter_mut().for_each(|track| {
        let key = normalize_key(Path::new(&track.path));
        let exists = disk_paths_map.contains_key(&key) || Path::new(&track.path).exists();
        if exists {
            let p = Path::new(&track.path);
            let disk_fp = file_fingerprint(p);
            let cached_fp = cached_fingerprints
                .get(&track.path)
                .copied()
                .unwrap_or((None, None));
            let is_unchanged = matches!(
                (cached_fp, disk_fp),
                ((Some(cm), Some(cs)), (Some(dm), Some(ds))) if cm == dm && cs == ds
            );
            if is_unchanged {
                return;
            }

            let fp_changed = matches!(
                (cached_fp, disk_fp),
                ((Some(cm), Some(cs)), (Some(dm), Some(ds))) if cm != dm || cs != ds
            );
            if fp_changed {
                if let Ok(mut paths) = art_invalidation_paths.lock() {
                    paths.push(track.path.clone());
                }
            }

            if let Ok(mut fps) = new_fingerprints.lock() {
                fps.insert(track.path.clone(), disk_fp);
            }

            if let Some(parsed) = parse_audio_file(p) {
                let mut changed = false;

                if track.title != parsed.title {
                    track.title = parsed.title;
                    changed = true;
                }
                if track.artist != parsed.artist {
                    track.artist = parsed.artist;
                    changed = true;
                }
                if track.artists != parsed.artists {
                    track.artists = parsed.artists;
                    changed = true;
                }
                if track.album != parsed.album {
                    track.album = parsed.album;
                    changed = true;
                }
                if track.genre != parsed.genre {
                    track.genre = parsed.genre;
                    changed = true;
                }
                if track.year != parsed.year {
                    track.year = parsed.year;
                    changed = true;
                }
                if track.date != parsed.date {
                    track.date = parsed.date;
                    changed = true;
                }
                if (track.duration_secs - parsed.duration_secs).abs() > 0.05 {
                    track.duration_secs = parsed.duration_secs;
                    changed = true;
                }
                if track.sample_rate != parsed.sample_rate {
                    track.sample_rate = parsed.sample_rate;
                    changed = true;
                }
                if track.bit_depth != parsed.bit_depth {
                    track.bit_depth = parsed.bit_depth;
                    changed = true;
                }
                if track.channels != parsed.channels {
                    track.channels = parsed.channels;
                    changed = true;
                }
                if track.bit_rate_kbps != parsed.bit_rate_kbps {
                    track.bit_rate_kbps = parsed.bit_rate_kbps;
                    changed = true;
                }
                if parsed.unsynced_lyrics.is_some() && track.unsynced_lyrics != parsed.unsynced_lyrics {
                    track.unsynced_lyrics = parsed.unsynced_lyrics;
                    changed = true;
                }
                if parsed.replay_gain_db.is_some() && track.replay_gain_db != parsed.replay_gain_db {
                    track.replay_gain_db = parsed.replay_gain_db;
                    changed = true;
                }
                if parsed.replay_gain_peak.is_some() && track.replay_gain_peak != parsed.replay_gain_peak {
                    track.replay_gain_peak = parsed.replay_gain_peak;
                    changed = true;
                }
                if parsed.replay_gain_album_db.is_some() && track.replay_gain_album_db != parsed.replay_gain_album_db {
                    track.replay_gain_album_db = parsed.replay_gain_album_db;
                    changed = true;
                }
                if parsed.replay_gain_album_peak.is_some() && track.replay_gain_album_peak != parsed.replay_gain_album_peak {
                    track.replay_gain_album_peak = parsed.replay_gain_album_peak;
                    changed = true;
                }
                if parsed.key.is_some() && track.key != parsed.key {
                    track.key = parsed.key;
                    changed = true;
                }
                if parsed.bpm.is_some() && track.bpm != parsed.bpm {
                    track.bpm = parsed.bpm;
                    changed = true;
                }

                if changed {
                    updated_count.fetch_add(1, Ordering::Relaxed);
                    let display_name = if track.artist.is_empty() || track.artist == "Unknown Artist" {
                        track.title.clone()
                    } else {
                        format!("{} - {}", track.artist, track.title)
                    };
                    if let Ok(mut names) = updated_track_names.lock() {
                        names.push(display_name);
                    }
                }
            }
        }
    });

    if let Ok(paths) = art_invalidation_paths.into_inner() {
        invalidate_art_cache_for_paths(app_data_path, &paths);
    }

    let mut final_tracks: Vec<TrackMetadata> = Vec::with_capacity(updated_tracks.len() + 32);
    let mut processed_keys: HashSet<String> = HashSet::new();

    let mut restored_count = 0;
    let mut missing_count = 0;
    let mut removed_count = 0;
    let mut removed_track_names: Vec<String> = Vec::new();

    // Check existing tracks
    for mut track in updated_tracks {
        let key = normalize_key(Path::new(&track.path));
        processed_keys.insert(key.clone());

        if disk_paths_map.contains_key(&key) {
            // File is present on disk!
            if track.missing_since.is_some() {
                track.missing_since = None;
                restored_count += 1;
            }
            final_tracks.push(track);
        } else {
            // File is not in the currently scanned paths
            let file_exists = Path::new(&track.path).exists();
            if file_exists {
                if track.missing_since.is_some() {
                    track.missing_since = None;
                    restored_count += 1;
                }
                final_tracks.push(track);
            } else {
                // File does not exist on disk
                let first_missing = track.missing_since.unwrap_or(now);
                if track.missing_since.is_none() {
                    track.missing_since = Some(now);
                }

                if now.saturating_sub(first_missing) >= one_day_secs {
                    // Has been missing for at least 24 hours -> purge from index
                    removed_count += 1;
                    let display_name = if track.artist.is_empty() || track.artist == "Unknown Artist" {
                        track.title.clone()
                    } else {
                        format!("{} - {}", track.artist, track.title)
                    };
                    removed_track_names.push(display_name);
                } else {
                    // Retain in library for the 24-hour grace period
                    track.missing_since = Some(first_missing);
                    missing_count += 1;
                    final_tracks.push(track);
                }
            }
        }
    }

    // Identify brand new audio files on disk
    let new_paths: Vec<PathBuf> = current_audio_paths
        .into_iter()
        .filter(|p| !processed_keys.contains(&normalize_key(p)))
        .collect();

    // Parse metadata for new files only
    let mut new_tracks: Vec<TrackMetadata> = new_paths
        .into_par_iter()
        .filter_map(|p| parse_audio_file(&p))
        .collect();

    let added_count = new_tracks.len();

    let mut fingerprints_map = new_fingerprints.into_inner().unwrap_or_default();
    for t in &new_tracks {
        fingerprints_map.insert(t.path.clone(), file_fingerprint(Path::new(&t.path)));
    }

    // Hydrate any previously cached BPM, Key, and ReplayGain before running analysis.
    let _ = crate::library_db::hydrate_cached_analysis(
        app_data_path,
        &mut new_tracks,
        &fingerprints_map,
    );

    // Run audio waveform Key, BPM, and ReplayGain analysis exclusively on new tracks
    new_tracks.par_iter_mut().for_each(|track| {
        let p = PathBuf::from(&track.path);
        if track.bpm.is_none() || track.key.is_none() {
            let analysis = crate::audio_analysis::analyze_audio_waveform(&p);
            if track.bpm.is_none() {
                track.bpm = analysis.bpm;
            }
            if track.key.is_none() {
                track.key = analysis.key;
            }
        }
        let needs_rg = track
            .replay_gain_db
            .map(|v| v.abs() < 0.001)
            .unwrap_or(true);
        if needs_rg {
            if let Ok((gain_db, peak)) = crate::loudness::analyze_track_replaygain(&p) {
                track.replay_gain_db = Some(gain_db);
                track.replay_gain_peak = Some(peak);
            }
        }
    });

    let added_track_names: Vec<String> = new_tracks
        .iter()
        .map(|t| {
            if t.artist.is_empty() || t.artist == "Unknown Artist" {
                t.title.clone()
            } else {
                format!("{} - {}", t.artist, t.title)
            }
        })
        .collect();

    final_tracks.extend(new_tracks);

    // Save updated library to disk with fingerprints
    crate::library_db::save_all_tracks_with_fingerprints(
        app_data_path,
        &final_tracks,
        &fingerprints_map,
    )?;

    let total_count = final_tracks.len();
    let updated_count_val = updated_count.load(Ordering::Relaxed);
    let updated_track_names_val = updated_track_names.into_inner().unwrap_or_default();

    Ok(RefreshLibraryResult {
        tracks: final_tracks,
        added_count,
        missing_count,
        restored_count,
        removed_count,
        total_count,
        updated_count: updated_count_val,
        added_track_names,
        updated_track_names: updated_track_names_val,
        removed_track_names,
    })
}

pub fn purge_missing_from_library(app_data_path: &Path) -> Result<RefreshLibraryResult, String> {
    let existing_tracks = load_library_from_disk(app_data_path).unwrap_or_default();
    let before_count = existing_tracks.len();
    let mut removed_track_names: Vec<String> = Vec::new();
    let final_tracks: Vec<TrackMetadata> = existing_tracks
        .into_iter()
        .filter(|t| {
            let is_missing = t.missing_since.is_some() || !Path::new(&t.path).exists();
            if is_missing {
                let display_name = if t.artist.is_empty() || t.artist == "Unknown Artist" {
                    t.title.clone()
                } else {
                    format!("{} - {}", t.artist, t.title)
                };
                removed_track_names.push(display_name);
                false
            } else {
                true
            }
        })
        .collect();
    let total_count = final_tracks.len();
    let removed_count = before_count.saturating_sub(total_count);

    save_library_to_disk(app_data_path, &final_tracks)?;

    Ok(RefreshLibraryResult {
        tracks: final_tracks,
        added_count: 0,
        missing_count: 0,
        restored_count: 0,
        removed_count,
        total_count,
        updated_count: 0,
        added_track_names: Vec::new(),
        updated_track_names: Vec::new(),
        removed_track_names,
    })
}

pub fn save_library_to_disk(app_data_path: &Path, tracks: &[TrackMetadata]) -> Result<(), String> {
    crate::library_db::save_all_tracks(app_data_path, tracks)
}

pub fn load_library_from_disk(app_data_path: &Path) -> Result<Vec<TrackMetadata>, String> {
    crate::library_db::load_all_tracks(app_data_path)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryChunkResponse {
    pub tracks: Vec<TrackMetadata>,
    pub chunk_index: usize,
    pub total_chunks: usize,
    pub total_tracks: usize,
    pub is_last: bool,
}

pub fn load_library_chunk_from_disk(
    app_data_path: &Path,
    chunk_index: usize,
    chunk_size: usize,
) -> Result<LibraryChunkResponse, String> {
    crate::library_db::load_tracks_chunk(app_data_path, chunk_index, chunk_size)
}


pub fn update_replaygain_in_library(
    app_data_path: &Path,
    results: &[crate::loudness::TrackLoudnessResult],
) -> Result<(), String> {
    crate::library_db::update_replaygain_batch(app_data_path, results)
}


pub fn embed_track_lyrics(path_str: &str, lyrics: &str) -> Result<(), String> {
    let path = Path::new(path_str);
    // 1. Try metaflac for FLAC Vorbis comments
    if let Ok(mut tag) = Tag::read_from_path(path) {
        let comments = tag.vorbis_comments_mut();
        comments.comments.remove("SYNCEDLYRICS");
        comments.comments.remove("LYRICS");
        comments.comments.remove("UNSYNCEDLYRICS");
        comments.comments.insert("SYNCEDLYRICS".to_string(), vec![lyrics.to_string()]);
        comments.comments.insert("LYRICS".to_string(), vec![lyrics.to_string()]);
        if tag.save().is_ok() {
            return Ok(());
        }
    }

    // 2. Fallback using lofty for other audio formats (MP3, M4A, OGG, WAV, etc.)
    use lofty::file::TaggedFileExt;
    use lofty::tag::TagExt;
    if let Ok(mut tagged_file) = lofty::probe::Probe::open(path).and_then(|p| p.read()) {
        let tag = match tagged_file.primary_tag_mut() {
            Some(primary_tag) => primary_tag,
            None => {
                if let Some(first_tag) = tagged_file.first_tag_mut() {
                    first_tag
                } else {
                    let tag_type = tagged_file.primary_tag_type();
                    tagged_file.insert_tag(lofty::tag::Tag::new(tag_type));
                    tagged_file.primary_tag_mut().ok_or_else(|| "Failed to create tag in audio file".to_string())?
                }
            }
        };

        tag.remove_key(&lofty::tag::ItemKey::Lyrics);
        tag.insert_text(lofty::tag::ItemKey::Lyrics, lyrics.to_string());
        tag.save_to_path(path, lofty::config::WriteOptions::default()).map_err(|e| e.to_string())?;
        return Ok(());
    }

    Err("Failed to embed lyrics into track file".to_string())
}

pub fn collect_cleaned_artist_values<'a>(
    raw_values: impl Iterator<Item = &'a str>,
) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for raw in raw_values {
        for part in raw.split('\0') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = trimmed.to_lowercase();
            if seen.insert(key) {
                result.push(trimmed.to_string());
            }
        }
    }
    result
}

#[cfg(test)]
mod artist_tag_tests {
    use super::collect_cleaned_artist_values;

    #[test]
    fn test_collect_cleaned_artist_values_preserves_commas_and_splits_nulls() {
        let vals = collect_cleaned_artist_values(
            ["Tyler, The Creator\0Kali Uchis", "  tyler, the creator  ", "Pharrell Williams"].into_iter(),
        );
        assert_eq!(
            vals,
            vec![
                "Tyler, The Creator".to_string(),
                "Kali Uchis".to_string(),
                "Pharrell Williams".to_string(),
            ]
        );
    }
}
