use crate::library_db::{compute_track_key, track_key_candidates, with_connection};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use unicode_normalization::UnicodeNormalization;

pub const LYRIC_METRICS_ALGO_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimingQuality {
    Word,
    Line,
    Unsynced,
    Placeholder,
    Missing,
    Suspect,
}

impl TimingQuality {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Word => "word",
            Self::Line => "line",
            Self::Unsynced => "unsynced",
            Self::Placeholder => "placeholder",
            Self::Missing => "missing",
            Self::Suspect => "suspect",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "word" => Self::Word,
            "line" => Self::Line,
            "unsynced" => Self::Unsynced,
            "placeholder" => Self::Placeholder,
            "suspect" => Self::Suspect,
            _ => Self::Missing,
        }
    }

    pub fn is_timed(self) -> bool {
        matches!(self, Self::Word | Self::Line)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExplicitStatus {
    Explicit,
    Mild,
    NoMatch,
    Unknown,
}

impl ExplicitStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Explicit => "explicit",
            Self::Mild => "mild",
            Self::NoMatch => "no_match",
            Self::Unknown => "unknown",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "explicit" => Self::Explicit,
            "mild" => Self::Mild,
            "no_match" => Self::NoMatch,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TimedWord {
    pub start_secs: f32,
    pub end_secs: Option<f32>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedLyricLine {
    pub start_secs: Option<f32>,
    pub end_secs: Option<f32>,
    pub text: String,
    pub words: Vec<TimedWord>,
    pub is_boundary_only: bool,
}

#[derive(Debug, Clone)]
pub struct ParsedLyrics {
    pub quality: TimingQuality,
    pub lines: Vec<ParsedLyricLine>,
    pub timed_line_ratio: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptProfile {
    pub primary_script: String,
    pub dominant_language_hint: Option<String>,
    pub latin_ratio: f32,
    pub hangul_ratio: f32,
    pub kana_ratio: f32,
    pub han_ratio: f32,
    pub code_switch_rate: f32,
    pub script_is_romanized: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TimingMetrics {
    pub vocal_ratio: Option<f32>,
    pub intro_vocal_onset_secs: Option<f32>,
    pub outro_instrumental_secs: Option<f32>,
    pub longest_internal_gap_secs: Option<f32>,
    pub longest_vocal_run_secs: Option<f32>,
    pub units_per_sec_median: Option<f32>,
    pub units_per_sec_p90: Option<f32>,
    pub fast_section_secs: Option<f32>,
    pub held_unit_ratio: Option<f32>,
    pub cadence_volatility: Option<f32>,
    pub vocal_density_slope: Option<f32>,
    pub bpm_octave_suspect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackLyricMetrics {
    pub track_key: String,
    pub lyrics_hash: String,
    pub algo_version: u32,
    pub timing_quality: TimingQuality,
    pub timed_line_ratio: f32,
    pub line_count: usize,
    pub token_count: usize,
    pub vocal_ratio: Option<f32>,
    pub intro_vocal_onset_secs: Option<f32>,
    pub outro_instrumental_secs: Option<f32>,
    pub longest_internal_gap_secs: Option<f32>,
    pub longest_vocal_run_secs: Option<f32>,
    pub units_per_sec_median: Option<f32>,
    pub units_per_sec_p90: Option<f32>,
    pub fast_section_secs: Option<f32>,
    pub held_unit_ratio: Option<f32>,
    pub cadence_volatility: Option<f32>,
    pub vocal_density_slope: Option<f32>,
    pub bpm_octave_suspect: bool,
    pub repetition_ratio: Option<f32>,
    pub first_hook_ratio: Option<f32>,
    pub lexical_diversity_mattr: Option<f32>,
    pub vocable_ratio: Option<f32>,
    pub primary_script: Option<String>,
    pub dominant_language_hint: Option<String>,
    pub latin_ratio: f32,
    pub hangul_ratio: f32,
    pub kana_ratio: f32,
    pub han_ratio: f32,
    pub code_switch_rate: f32,
    pub script_is_romanized: bool,
    pub explicit_status: ExplicitStatus,
    pub explicit_hit_count: u32,
    pub computed_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LyricMetricsStats {
    pub total_tracks: usize,
    pub analyzed_tracks: usize,
    pub word_synced_tracks: usize,
    pub line_synced_tracks: usize,
    pub unsynced_tracks: usize,
    pub missing_tracks: usize,
    pub suspect_tracks: usize,
    pub placeholder_tracks: usize,
}

fn unix_now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn compute_lyrics_hash(raw: Option<&str>, duration_secs: f64) -> String {
    let mut hasher = Sha256::new();
    hasher.update(LYRIC_METRICS_ALGO_VERSION.to_le_bytes());
    hasher.update((duration_secs.round() as i64).to_le_bytes());
    if let Some(text) = raw {
        hasher.update(text.as_bytes());
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(16);
    for b in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{:02x}", b);
    }
    hex
}

fn is_credit_or_section_line(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_lowercase();
    for prefix in [
        "作词",
        "作詞",
        "作曲",
        "编曲",
        "編曲",
        "制作人",
        "製作人",
        "混音",
        "母带",
        "작사",
        "작곡",
        "편곡",
        "lyrics by",
        "lyric by",
        "composed by",
        "arranged by",
        "produced by",
        "written by",
        "music by",
    ] {
        if lower.starts_with(prefix) {
            return true;
        }
    }
    // Section headers like [Verse 1], [Chorus], (Verse), etc.
    if (trimmed.starts_with('[') && trimmed.ends_with(']'))
        || (trimmed.starts_with('(') && trimmed.ends_with(')') && trimmed.len() <= 20)
    {
        let inner = trimmed[1..trimmed.len() - 1].trim().to_lowercase();
        for sec in [
            "verse", "chorus", "bridge", "intro", "outro", "pre-chorus", "hook", "interlude",
            "refrain", "rap", "break", "solo",
        ] {
            if inner.starts_with(sec) {
                return true;
            }
        }
    }
    false
}

fn is_placeholder_instrumental(text: &str) -> bool {
    let lower = text.trim().to_lowercase();
    if lower.is_empty() {
        return false;
    }
    for marker in [
        "纯音乐，请欣赏",
        "纯音乐,请欣赏",
        "純音樂，請欣賞",
        "此歌曲为没有填词的纯音乐",
        "no lyrics",
        "instrumental only",
        "instrumental track",
    ] {
        if lower.contains(marker) {
            return true;
        }
    }
    matches!(lower.as_str(), "instrumental" | "inst." | "inst" | "music")
}

fn is_boundary_only_text(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    trimmed
        .chars()
        .all(|c| c.is_whitespace() || c == '♪' || c == '♫' || c == '🎵' || c == '🎶' || c == '…' || c == '.' || c == '-')
}

fn parse_timestamp_str(s: &str) -> Option<f32> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Support TTML "12.34s" or "1234ms"
    if let Some(ms) = trimmed.strip_suffix("ms") {
        return ms.trim().parse::<f32>().ok().map(|v| v / 1000.0);
    }
    if let Some(sec) = trimmed.strip_suffix('s') {
        if !sec.contains(':') {
            return sec.trim().parse::<f32>().ok();
        }
    }
    let parts: Vec<&str> = trimmed.split(':').collect();
    match parts.len() {
        2 => {
            let mins = parts[0].parse::<f32>().ok()?;
            let secs = parts[1].parse::<f32>().ok()?;
            if mins < 0.0 || secs < 0.0 {
                return None;
            }
            Some(mins * 60.0 + secs)
        }
        3 => {
            // Could be hh:mm:ss.fff OR non-standard mm:ss:xx (centiseconds)
            if parts[2].contains('.') {
                let hrs = parts[0].parse::<f32>().ok()?;
                let mins = parts[1].parse::<f32>().ok()?;
                let secs = parts[2].parse::<f32>().ok()?;
                Some(hrs * 3600.0 + mins * 60.0 + secs)
            } else {
                let a = parts[0].parse::<f32>().ok()?;
                let b = parts[1].parse::<f32>().ok()?;
                let c = parts[2].parse::<f32>().ok()?;
                if parts[2].len() <= 2 && a < 20.0 {
                    // Treat mm:ss:xx as centiseconds when no dot present and plausible song length
                    Some(a * 60.0 + b + c / 100.0)
                } else {
                    Some(a * 3600.0 + b * 60.0 + c)
                }
            }
        }
        1 => trimmed.parse::<f32>().ok(),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScriptFamily {
    Latin,
    Hangul,
    Kana,
    Han,
    Other,
}

fn char_script_family(ch: char) -> Option<ScriptFamily> {
    if !ch.is_alphabetic() {
        return None;
    }
    let cp = ch as u32;
    if (0xAC00..=0xD7A3).contains(&cp) || (0x3130..=0x318F).contains(&cp) {
        Some(ScriptFamily::Hangul)
    } else if (0x3040..=0x309F).contains(&cp) || (0x30A0..=0x30FF).contains(&cp) {
        Some(ScriptFamily::Kana)
    } else if (0x4E00..=0x9FFF).contains(&cp) || (0x3400..=0x4DBF).contains(&cp) {
        Some(ScriptFamily::Han)
    } else if ch.is_ascii_alphabetic() || (0x00C0..=0x024F).contains(&cp) {
        Some(ScriptFamily::Latin)
    } else {
        Some(ScriptFamily::Other)
    }
}

fn dominant_script_of_text(text: &str) -> Option<ScriptFamily> {
    let (mut lat, mut ko, mut kana, mut han, mut oth) = (0usize, 0usize, 0usize, 0usize, 0usize);
    for ch in text.chars() {
        match char_script_family(ch) {
            Some(ScriptFamily::Latin) => lat += 1,
            Some(ScriptFamily::Hangul) => ko += 1,
            Some(ScriptFamily::Kana) => kana += 1,
            Some(ScriptFamily::Han) => han += 1,
            Some(ScriptFamily::Other) => oth += 1,
            None => {}
        }
    }
    let max_c = lat.max(ko).max(kana).max(han).max(oth);
    if max_c == 0 {
        return None;
    }
    if ko == max_c {
        Some(ScriptFamily::Hangul)
    } else if kana > 0 && kana + han >= lat {
        Some(ScriptFamily::Kana)
    } else if han == max_c {
        Some(ScriptFamily::Han)
    } else if lat == max_c {
        Some(ScriptFamily::Latin)
    } else {
        Some(ScriptFamily::Other)
    }
}

fn strip_inline_translation(text: &str) -> String {
    for sep in [" // ", " | "] {
        if let Some((left, right)) = text.split_once(sep) {
            let ls = dominant_script_of_text(left);
            let rs = dominant_script_of_text(right);
            if ls.is_some() && rs.is_some() && ls != rs {
                // Keep non-Latin original when paired with Latin translation.
                if ls == Some(ScriptFamily::Latin) && rs != Some(ScriptFamily::Latin) {
                    return right.trim().to_string();
                }
                return left.trim().to_string();
            }
        }
    }
    text.trim().to_string()
}

fn extract_xml_attr(tag: &str, attr_name: &str) -> Option<String> {
    let needle = format!("{}=", attr_name);
    let pos = tag.find(&needle)?;
    let after = &tag[pos + needle.len()..];
    let quote = after.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let rest = &after[1..];
    let end = rest.find(quote)?;
    Some(rest[..end].to_string())
}

fn unescape_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
}

/// Lightweight, zero-allocation-heavy TTML parser handling `<p begin end>` and `<span begin end>`
/// word-synced cues while skipping `ttm:role="translation"` / `"transliteration"` tracks.
fn parse_ttml(raw: &str, duration_secs: f64) -> ParsedLyrics {
    let mut lines = Vec::new();
    let mut word_synced_lines = 0usize;
    let mut pos = 0usize;

    while let Some(rel_p) = raw[pos..].find("<p") {
        let p_start = pos + rel_p;
        let after_p = p_start + 2;
        if let Some(ch) = raw[after_p..].chars().next() {
            if !ch.is_whitespace() && ch != '>' {
                pos = after_p;
                continue;
            }
        }
        let Some(rel_gt) = raw[p_start..].find('>') else {
            break;
        };
        let open_end = p_start + rel_gt;
        let open_tag = &raw[p_start..open_end];
        let Some(rel_close) = raw[open_end + 1..].find("</p>") else {
            break;
        };
        let body = &raw[open_end + 1..open_end + 1 + rel_close];
        pos = open_end + 1 + rel_close + 4;

        // Skip translation / transliteration roles
        if let Some(role) = extract_xml_attr(open_tag, "ttm:role") {
            let r = role.to_lowercase();
            if r.contains("translation") || r.contains("transliteration") || r.contains("roman") {
                continue;
            }
        }

        let p_begin = extract_xml_attr(open_tag, "begin").and_then(|v| parse_timestamp_str(&v));
        let p_end = extract_xml_attr(open_tag, "end").and_then(|v| parse_timestamp_str(&v));

        // Parse <span> children for word/syllable timing.
        let mut words = Vec::new();
        let mut full_text = String::new();
        let mut spos = 0usize;
        while let Some(rel_s) = body[spos..].find("<span") {
            let s_start = spos + rel_s;
            let Some(rel_sgt) = body[s_start..].find('>') else {
                break;
            };
            let s_open_end = s_start + rel_sgt;
            let s_tag = &body[s_start..s_open_end];
            let Some(rel_sclose) = body[s_open_end + 1..].find("</span>") else {
                break;
            };
            let inner = unescape_xml_entities(&body[s_open_end + 1..s_open_end + 1 + rel_sclose]);
            spos = s_open_end + 1 + rel_sclose + 7;

            if let Some(role) = extract_xml_attr(s_tag, "ttm:role") {
                let r = role.to_lowercase();
                if r.contains("translation") || r.contains("transliteration") {
                    continue;
                }
            }

            let wb = extract_xml_attr(s_tag, "begin").and_then(|v| parse_timestamp_str(&v));
            let we = extract_xml_attr(s_tag, "end").and_then(|v| parse_timestamp_str(&v));
            let clean = inner.trim().to_string();
            if !clean.is_empty() {
                if !full_text.is_empty() {
                    full_text.push(' ');
                }
                full_text.push_str(&clean);
                if let Some(ws) = wb {
                    words.push(TimedWord {
                        start_secs: ws,
                        end_secs: we,
                        text: clean,
                    });
                }
            }
        }

        if full_text.is_empty() {
            // Strip any remaining XML tags inside <p>
            let mut plain = String::new();
            let mut in_tag = false;
            for ch in body.chars() {
                if ch == '<' {
                    in_tag = true;
                } else if ch == '>' {
                    in_tag = false;
                } else if !in_tag {
                    plain.push(ch);
                }
            }
            full_text = unescape_xml_entities(&plain).trim().to_string();
        }

        if full_text.is_empty() || is_credit_or_section_line(&full_text) {
            continue;
        }
        let is_boundary_only = is_boundary_only_text(&full_text);
        if !words.is_empty() && !is_boundary_only {
            word_synced_lines += 1;
        }
        let start_secs = p_begin.or_else(|| words.first().map(|w| w.start_secs));
        let end_secs = p_end.or_else(|| words.last().and_then(|w| w.end_secs));

        lines.push(ParsedLyricLine {
            start_secs,
            end_secs,
            text: strip_inline_translation(&full_text),
            words,
            is_boundary_only,
        });
    }

    finalize_parsed_lines(lines, word_synced_lines, 0, duration_secs)
}

/// Parses inline enhanced LRC word tags (`<mm:ss.xx>word <mm:ss.xx>word2 <mm:ss.xx>`).
fn parse_inline_elrc_words(raw: &str, offset_secs: f32) -> (String, Vec<TimedWord>) {
    let mut words: Vec<TimedWord> = Vec::new();
    let mut plain = String::new();
    let mut pending_ts: Option<f32> = None;
    let mut rest = raw;

    while let Some(open) = rest.find('<') {
        let before = &rest[..open];
        if !before.is_empty() {
            plain.push_str(before);
            if let Some(ts) = pending_ts.take() {
                let txt = before.trim();
                if !txt.is_empty() {
                    words.push(TimedWord {
                        start_secs: ts,
                        end_secs: None,
                        text: txt.to_string(),
                    });
                }
            }
        }
        let Some(close_rel) = rest[open + 1..].find('>') else {
            plain.push_str(&rest[open..]);
            rest = "";
            break;
        };
        let inside = &rest[open + 1..open + 1 + close_rel];
        if let Some(ts) = parse_timestamp_str(inside) {
            let adj = (ts + offset_secs).max(0.0);
            if let Some(prev) = words.last_mut() {
                if prev.end_secs.is_none() {
                    prev.end_secs = Some(adj);
                }
            }
            pending_ts = Some(adj);
        } else {
            plain.push_str(&rest[open..open + 1 + close_rel + 1]);
        }
        rest = &rest[open + 1 + close_rel + 1..];
    }
    if !rest.is_empty() {
        plain.push_str(rest);
        if let Some(ts) = pending_ts.take() {
            let txt = rest.trim();
            if !txt.is_empty() {
                words.push(TimedWord {
                    start_secs: ts,
                    end_secs: None,
                    text: txt.to_string(),
                });
            }
        }
    }
    (plain.trim().to_string(), words)
}

fn finalize_parsed_lines(
    mut lines: Vec<ParsedLyricLine>,
    word_synced_lines: usize,
    untimed_non_empty: usize,
    duration_secs: f64,
) -> ParsedLyrics {
    let non_boundary: Vec<&ParsedLyricLine> = lines.iter().filter(|l| !l.is_boundary_only).collect();
    if non_boundary.is_empty() {
        return ParsedLyrics {
            quality: TimingQuality::Missing,
            lines: Vec::new(),
            timed_line_ratio: 0.0,
        };
    }
    if non_boundary.len() <= 2
        && non_boundary.iter().all(|l| is_placeholder_instrumental(&l.text))
    {
        return ParsedLyrics {
            quality: TimingQuality::Placeholder,
            lines: Vec::new(),
            timed_line_ratio: 0.0,
        };
    }

    let timed_count = non_boundary.iter().filter(|l| l.start_secs.is_some()).count();
    let total_for_ratio = timed_count + untimed_non_empty;
    let timed_line_ratio = if total_for_ratio > 0 {
        timed_count as f32 / total_for_ratio as f32
    } else {
        0.0
    };

    if timed_count == 0 {
        return ParsedLyrics {
            quality: TimingQuality::Unsynced,
            lines,
            timed_line_ratio: 0.0,
        };
    }

    // Sort timed cues chronologically.
    lines.sort_by(|a, b| {
        a.start_secs
            .unwrap_or(f32::MAX)
            .partial_cmp(&b.start_secs.unwrap_or(f32::MAX))
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // Deduplicate stacked dual-script translation lines (|t2 - t1| <= 0.20s and different dominant script).
    let mut deduped: Vec<ParsedLyricLine> = Vec::with_capacity(lines.len());
    for line in lines {
        if let (Some(prev), Some(t2)) = (deduped.last_mut(), line.start_secs) {
            if let Some(t1) = prev.start_secs {
                if !prev.is_boundary_only
                    && !line.is_boundary_only
                    && (t2 - t1).abs() <= 0.20
                {
                    let s1 = dominant_script_of_text(&prev.text);
                    let s2 = dominant_script_of_text(&line.text);
                    if s1.is_some() && s2.is_some() && s1 != s2 {
                        // Prefer keeping the non-Latin original line.
                        if s1 == Some(ScriptFamily::Latin) && s2 != Some(ScriptFamily::Latin) {
                            *prev = line;
                        }
                        continue;
                    }
                }
            }
        }
        deduped.push(line);
    }

    // Flag suspect if any timed cue exceeds track duration + 5.0s (e.g., sped-up/slowed mismatch).
    if duration_secs > 10.0 {
        let max_allowed = (duration_secs as f32) + 5.0;
        let has_overflow = deduped.iter().any(|l| {
            !l.is_boundary_only && l.start_secs.is_some_and(|t| t > max_allowed)
        });
        if has_overflow {
            return ParsedLyrics {
                quality: TimingQuality::Suspect,
                lines: deduped,
                timed_line_ratio,
            };
        }
    }

    let non_boundary_timed = deduped
        .iter()
        .filter(|l| !l.is_boundary_only && l.start_secs.is_some())
        .count()
        .max(1);
    let quality = if word_synced_lines * 10 >= non_boundary_timed * 3 {
        TimingQuality::Word
    } else {
        TimingQuality::Line
    };

    ParsedLyrics {
        quality,
        lines: deduped,
        timed_line_ratio,
    }
}

/// Canonical hygiene parser supporting TTML, enhanced word-synced LRC, standard LRC, and plain lyrics.
pub fn parse_lyrics_canonical(raw: Option<&str>, duration_secs: f64) -> ParsedLyrics {
    let Some(raw_text) = raw else {
        return ParsedLyrics {
            quality: TimingQuality::Missing,
            lines: Vec::new(),
            timed_line_ratio: 0.0,
        };
    };

    let cleaned = raw_text.trim_start_matches('\u{FEFF}').replace("\r\n", "\n");
    if cleaned.trim().is_empty() {
        return ParsedLyrics {
            quality: TimingQuality::Missing,
            lines: Vec::new(),
            timed_line_ratio: 0.0,
        };
    }

    // Detect TTML XML format.
    if cleaned.contains("<tt") && cleaned.contains("<p ") && cleaned.contains("</p>") {
        return parse_ttml(&cleaned, duration_secs);
    }

    // First pass for [offset:±ms]
    let mut offset_secs = 0.0f32;
    for line in cleaned.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("[offset:").or_else(|| t.strip_prefix("[OFFSET:")) {
            if let Some(val_str) = rest.strip_suffix(']') {
                if let Ok(ms) = val_str.trim().parse::<f32>() {
                    offset_secs = ms / 1000.0;
                }
            }
        }
    }

    let mut lines = Vec::new();
    let mut word_synced_lines = 0usize;
    let mut untimed_non_empty = 0usize;

    for raw_line in cleaned.lines() {
        let mut rest = raw_line.trim();
        if rest.is_empty() {
            continue;
        }

        // Skip metadata tags like [ti:...], [ar:...], [al:...], [by:...], [re:...], [ve:...], [offset:...]
        if rest.starts_with('[') {
            if let Some(close) = rest.find(']') {
                let tag = &rest[1..close].trim().to_lowercase();
                if ["ti:", "ar:", "al:", "by:", "re:", "ve:", "offset:", "length:"]
                    .iter()
                    .any(|p| tag.starts_with(p))
                {
                    continue;
                }
            }
        }

        // Extract one or more leading [mm:ss.xx] timestamps (multi-timestamp chorus expansion).
        let mut timestamps: Vec<f32> = Vec::new();
        while rest.starts_with('[') {
            let Some(close) = rest.find(']') else {
                break;
            };
            let inside = &rest[1..close];
            if let Some(ts) = parse_timestamp_str(inside) {
                timestamps.push((ts + offset_secs).max(0.0));
                rest = rest[close + 1..].trim_start();
            } else {
                break;
            }
        }

        if timestamps.is_empty() {
            let txt = strip_inline_translation(rest);
            if !txt.is_empty() && !is_credit_or_section_line(&txt) && !is_boundary_only_text(&txt) {
                untimed_non_empty += 1;
                lines.push(ParsedLyricLine {
                    start_secs: None,
                    end_secs: None,
                    text: txt,
                    words: Vec::new(),
                    is_boundary_only: false,
                });
            }
            continue;
        }

        let (plain, words) = parse_inline_elrc_words(rest, offset_secs);
        let cleaned_text = strip_inline_translation(&plain);
        if !cleaned_text.is_empty() && is_credit_or_section_line(&cleaned_text) {
            continue;
        }
        let is_boundary_only = is_boundary_only_text(&cleaned_text);
        if !words.is_empty() && !is_boundary_only {
            word_synced_lines += 1;
        }
        for ts in timestamps {
            lines.push(ParsedLyricLine {
                start_secs: Some(ts),
                end_secs: words.last().and_then(|w| w.end_secs),
                text: cleaned_text.clone(),
                words: words.clone(),
                is_boundary_only,
            });
        }
    }

    finalize_parsed_lines(lines, word_synced_lines, untimed_non_empty, duration_secs)
}

fn count_english_word_syllables(word: &str) -> u32 {
    let clean: String = word
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if clean.is_empty() {
        return 0;
    }
    if clean.len() <= 3 {
        return 1;
    }
    let bytes = clean.as_bytes();
    let is_vowel = |b: u8| matches!(b, b'a' | b'e' | b'i' | b'o' | b'u' | b'y');
    let mut count = 0u32;
    let mut prev_vowel = false;
    for &b in bytes {
        let v = is_vowel(b);
        if v && !prev_vowel {
            count += 1;
        }
        prev_vowel = v;
    }
    // Silent trailing 'e' unless preceded by consonant + 'l' (e.g., "little").
    if clean.ends_with('e') && count > 1 {
        let ends_le = clean.len() >= 3
            && bytes[bytes.len() - 2] == b'l'
            && !is_vowel(bytes[bytes.len() - 3]);
        if !ends_le {
            count -= 1;
        }
    }
    count.max(1)
}

/// Multilingual speech-unit counter (syllables / normalized Japanese morae).
pub fn count_speech_units(text: &str, treat_han_as_japanese: bool) -> f32 {
    let nfc: String = text.nfc().collect();
    let mut units = 0.0f32;
    let mut latin_word = String::new();
    let mut jp_morae = 0.0f32;

    let flush_latin = |buf: &mut String, out: &mut f32| {
        if !buf.is_empty() {
            *out += count_english_word_syllables(buf) as f32;
            buf.clear();
        }
    };

    for ch in nfc.chars() {
        let cp = ch as u32;
        if ch.is_ascii_alphabetic() || ch == '\'' {
            if ch != '\'' {
                latin_word.push(ch);
            }
            continue;
        }
        flush_latin(&mut latin_word, &mut units);

        if (0xAC00..=0xD7A3).contains(&cp) {
            // Korean Hangul syllable block = exactly 1 syllable.
            units += 1.0;
        } else if (0x3040..=0x309F).contains(&cp) || (0x30A0..=0x30FF).contains(&cp) {
            // Small Japanese glides add 0 morae.
            if matches!(
                ch,
                'ゃ' | 'ゅ' | 'ょ' | 'ぁ' | 'ぃ' | 'ぅ' | 'ぇ' | 'ぉ' | 'ゎ'
                    | 'ャ' | 'ュ' | 'ョ' | 'ァ' | 'ィ' | 'ゥ' | 'ェ' | 'ォ' | 'ヮ'
            ) {
                continue;
            }
            if ch == 'っ' || ch == 'ッ' || ch == 'ー' {
                jp_morae += 0.5;
            } else {
                jp_morae += 1.0;
            }
        } else if (0x4E00..=0x9FFF).contains(&cp) || (0x3400..=0x4DBF).contains(&cp) {
            if treat_han_as_japanese {
                jp_morae += 1.8;
            } else {
                units += 1.0;
            }
        }
    }
    flush_latin(&mut latin_word, &mut units);
    units + jp_morae * 0.85
}

pub fn analyze_scripts(lines: &[ParsedLyricLine]) -> ScriptProfile {
    let (mut lat, mut ko, mut kana, mut han, mut total) = (0usize, 0usize, 0usize, 0usize, 0usize);
    let mut mixed_or_switch = 0usize;
    let mut prev_dom: Option<ScriptFamily> = None;
    let mut non_boundary_count = 0usize;
    let mut latin_tokens: Vec<String> = Vec::new();

    for line in lines {
        if line.is_boundary_only {
            continue;
        }
        non_boundary_count += 1;
        let (mut l_lat, mut l_ko, mut l_cjk, mut l_tot) = (0usize, 0usize, 0usize, 0usize);
        for ch in line.text.chars() {
            match char_script_family(ch) {
                Some(ScriptFamily::Latin) => {
                    lat += 1;
                    l_lat += 1;
                    total += 1;
                    l_tot += 1;
                }
                Some(ScriptFamily::Hangul) => {
                    ko += 1;
                    l_ko += 1;
                    total += 1;
                    l_tot += 1;
                }
                Some(ScriptFamily::Kana) => {
                    kana += 1;
                    l_cjk += 1;
                    total += 1;
                    l_tot += 1;
                }
                Some(ScriptFamily::Han) => {
                    han += 1;
                    l_cjk += 1;
                    total += 1;
                    l_tot += 1;
                }
                Some(ScriptFamily::Other) => {
                    total += 1;
                    l_tot += 1;
                }
                None => {}
            }
        }
        for w in line.text.split(|c: char| !c.is_ascii_alphabetic()) {
            if !w.is_empty() {
                latin_tokens.push(w.to_ascii_lowercase());
            }
        }
        let families_present = [l_lat > 0, l_ko > 0, l_cjk > 0]
            .iter()
            .filter(|&&b| b)
            .count();
        let line_dom = dominant_script_of_text(&line.text);
        let is_mixed_line = families_present >= 2
            && l_tot > 0
            && (l_lat as f32 / l_tot as f32 >= 0.20
                || l_ko as f32 / l_tot as f32 >= 0.20
                || l_cjk as f32 / l_tot as f32 >= 0.20);
        let is_switch = match (prev_dom, line_dom) {
            (Some(p), Some(c)) => p != c && !(matches!((p, c), (ScriptFamily::Kana, ScriptFamily::Han) | (ScriptFamily::Han, ScriptFamily::Kana))),
            _ => false,
        };
        if is_mixed_line || is_switch {
            mixed_or_switch += 1;
        }
        if line_dom.is_some() {
            prev_dom = line_dom;
        }
    }

    let denom = total.max(1) as f32;
    let latin_ratio = lat as f32 / denom;
    let hangul_ratio = ko as f32 / denom;
    let kana_ratio = kana as f32 / denom;
    let han_ratio = han as f32 / denom;
    let cjk_total = kana + han;

    let mut script_is_romanized = false;
    let mut dominant_language_hint = None;

    let primary_script = if total == 0 {
        "none".to_string()
    } else if hangul_ratio >= 0.25 {
        dominant_language_hint = Some("ko".to_string());
        "hangul".to_string()
    } else if cjk_total > 0 && (kana as f32 / cjk_total as f32) >= 0.05 {
        dominant_language_hint = Some("ja".to_string());
        "kana".to_string()
    } else if han_ratio >= 0.35 {
        dominant_language_hint = Some("zh".to_string());
        "han".to_string()
    } else if latin_ratio >= 0.50 {
        // Check for romanized K-pop / J-pop in pure ASCII LRC.
        if latin_ratio >= 0.85 && latin_tokens.len() >= 4 {
            let en_stop: HashSet<&str> = [
                "the", "and", "you", "to", "is", "in", "of", "it", "that", "my", "me", "we", "on",
                "for", "with", "be", "are", "this", "don't", "your", "all", "can", "just", "love",
                "know", "like", "what", "when", "so", "but",
            ]
            .into_iter()
            .collect();
            let ko_rom: HashSet<&str> = [
                "na", "neo", "geu", "sarang", "saranghae", "uri", "hae", "neol", "naneun", "neoreul",
                "gajima", "mianhae", "jigeum", "eotteoke", "johahae",
            ]
            .into_iter()
            .collect();
            let ja_rom: HashSet<&str> = [
                "wa", "no", "ga", "wo", "kimi", "boku", "sore", "kore", "daisuki", "arigatou",
                "sekai", "yume", "kokoro", "aisuru", "mata", "kono",
            ]
            .into_iter()
            .collect();

            let en_hits = latin_tokens.iter().filter(|t| en_stop.contains(t.as_str())).count();
            let ko_hits = latin_tokens.iter().filter(|t| ko_rom.contains(t.as_str())).count();
            let ja_hits = latin_tokens.iter().filter(|t| ja_rom.contains(t.as_str())).count();
            let en_rate = en_hits as f32 / latin_tokens.len() as f32;

            if en_rate < 0.06 && (ko_hits >= 2 || ja_hits >= 2) {
                script_is_romanized = true;
                dominant_language_hint = Some(if ko_hits >= ja_hits {
                    "ko".to_string()
                } else {
                    "ja".to_string()
                });
            } else {
                dominant_language_hint = Some("en".to_string());
            }
        } else {
            dominant_language_hint = Some("en".to_string());
        }
        "latin".to_string()
    } else {
        "mixed".to_string()
    };

    let code_switch_rate = if non_boundary_count > 0 {
        (mixed_or_switch as f32 / non_boundary_count as f32).min(1.0)
    } else {
        0.0
    };

    ScriptProfile {
        primary_script,
        dominant_language_hint,
        latin_ratio,
        hangul_ratio,
        kana_ratio,
        han_ratio,
        code_switch_rate,
        script_is_romanized,
    }
}

fn percentile(sorted: &[f32], p: f32) -> f32 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() - 1) as f32 * p.clamp(0.0, 1.0)).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

fn merge_intervals(mut intervals: Vec<(f32, f32)>) -> Vec<(f32, f32)> {
    if intervals.is_empty() {
        return Vec::new();
    }
    intervals.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut merged: Vec<(f32, f32)> = vec![intervals[0]];
    for (s, e) in intervals.into_iter().skip(1) {
        let last = merged.last_mut().unwrap();
        if s <= last.1 {
            if e > last.1 {
                last.1 = e;
            }
        } else {
            merged.push((s, e));
        }
    }
    merged
}

pub fn compute_timing_metrics(
    parsed: &ParsedLyrics,
    duration_secs: f64,
    bpm: Option<u32>,
    treat_han_as_japanese: bool,
) -> TimingMetrics {
    if !parsed.quality.is_timed() || duration_secs <= 0.0 {
        return TimingMetrics::default();
    }
    let dur = duration_secs as f32;
    let lines = &parsed.lines;

    let mut intervals: Vec<(f32, f32)> = Vec::new();
    let mut line_rates: Vec<f32> = Vec::new();
    let mut quarter_units = [0.0f32; 4];

    for (i, line) in lines.iter().enumerate() {
        if line.is_boundary_only {
            continue;
        }
        let Some(start) = line.start_secs else {
            continue;
        };
        if start >= dur {
            continue;
        }
        let units = count_speech_units(&line.text, treat_han_as_japanese);
        let next_any = lines
            .get(i + 1)
            .and_then(|nl| nl.start_secs)
            .unwrap_or(dur);

        // End estimation: explicit end -> next boundary -> capped syllable fallback.
        let end = if let Some(explicit) = line.end_secs {
            explicit.max(start + 0.2).min(dur)
        } else if lines.get(i + 1).is_some_and(|nl| nl.is_boundary_only) {
            next_any.max(start + 0.2).min(dur)
        } else {
            let est_dur = (units / 2.2).clamp(1.2, 8.0);
            (start + est_dur).min(next_any).min(dur)
        };

        let line_dur = (end - start).max(0.0);
        if line_dur > 0.05 {
            intervals.push((start, end));
        }
        if line_dur >= 0.6 && units >= 3.0 {
            let rate = (units / line_dur).clamp(0.0, 12.0);
            line_rates.push(rate);
        }

        let q = (((start / dur) * 4.0) as usize).min(3);
        quarter_units[q] += units;
    }

    if intervals.is_empty() {
        return TimingMetrics::default();
    }

    let merged = merge_intervals(intervals);
    let total_vocal_secs: f32 = merged.iter().map(|(s, e)| (e - s).max(0.0)).sum();
    let vocal_ratio = (total_vocal_secs / dur).clamp(0.0, 1.0);
    let first_onset = merged.first().unwrap().0.max(0.0);
    let last_end = merged.last().unwrap().1.min(dur);
    let outro_instrumental_secs = (dur - last_end).max(0.0);

    let mut longest_internal_gap = 0.0f32;
    for pair in merged.windows(2) {
        let gap = (pair[1].0 - pair[0].1).max(0.0);
        if gap > longest_internal_gap {
            longest_internal_gap = gap;
        }
    }

    // Merge gaps < 1.5s for longest sustained vocal run.
    let mut run_merged: Vec<(f32, f32)> = vec![merged[0]];
    for &(s, e) in merged.iter().skip(1) {
        let last = run_merged.last_mut().unwrap();
        if s - last.1 < 1.5 {
            last.1 = e;
        } else {
            run_merged.push((s, e));
        }
    }
    let longest_vocal_run_secs = run_merged
        .iter()
        .map(|(s, e)| (e - s).max(0.0))
        .fold(0.0f32, f32::max);

    line_rates.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let (units_per_sec_median, units_per_sec_p90, cadence_volatility) = if !line_rates.is_empty() {
        let p10 = percentile(&line_rates, 0.10);
        let p50 = percentile(&line_rates, 0.50);
        let p90 = percentile(&line_rates, 0.90);
        let vol = (p90 - p10) / p50.max(0.5);
        (Some(p50), Some(p90), Some(vol))
    } else {
        (None, None, None)
    };

    // Word-sync / TTML exclusives: held_unit_ratio & sliding 4s fast_section_secs.
    let (held_unit_ratio, fast_section_secs) = if parsed.quality == TimingQuality::Word {
        let mut total_timed_words = 0usize;
        let mut held_words = 0usize;
        let mut word_events: Vec<(f32, f32)> = Vec::new();
        for line in lines {
            if line.is_boundary_only || line.words.is_empty() {
                continue;
            }
            for (wi, w) in line.words.iter().enumerate() {
                let is_last = wi + 1 == line.words.len();
                let u = count_speech_units(&w.text, treat_han_as_japanese).max(1.0);
                word_events.push((w.start_secs, u));
                if let Some(we) = w.end_secs {
                    if !is_last || line.end_secs.is_some() {
                        total_timed_words += 1;
                        if we - w.start_secs >= 1.0 {
                            held_words += 1;
                        }
                    }
                }
            }
        }
        let held = if total_timed_words > 0 {
            Some(held_words as f32 / total_timed_words as f32)
        } else {
            None
        };

        let mut fast_secs = 0.0f32;
        if word_events.len() >= 4 {
            word_events.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            let mut cur_run = 0.0f32;
            let mut t = first_onset;
            while t + 4.0 <= last_end + 0.01 {
                let window_units: f32 = word_events
                    .iter()
                    .filter(|(ws, _)| *ws >= t && *ws < t + 4.0)
                    .map(|(_, u)| *u)
                    .sum();
                if window_units / 4.0 >= 4.8 {
                    cur_run += 1.0;
                    if cur_run > fast_secs {
                        fast_secs = cur_run;
                    }
                } else {
                    cur_run = 0.0;
                }
                t += 1.0;
            }
            if fast_secs > 0.0 {
                fast_secs += 3.0; // account for 4s window span
            }
        }
        (held, if fast_secs > 0.0 { Some(fast_secs) } else { None })
    } else {
        (None, None)
    };

    // Normalized linear slope across 4 time quarters (-1..1).
    let mean_q = quarter_units.iter().sum::<f32>() / 4.0;
    let vocal_density_slope = if mean_q > 1.0 {
        let slope = (-1.5 * quarter_units[0] - 0.5 * quarter_units[1]
            + 0.5 * quarter_units[2]
            + 1.5 * quarter_units[3])
            / 5.0;
        Some((slope / mean_q).clamp(-1.0, 1.0))
    } else {
        None
    };

    let bpm_octave_suspect = match (bpm, units_per_sec_median) {
        (Some(b), Some(p50)) => (b < 75 && p50 > 3.8) || (b > 170 && p50 < 2.0),
        _ => false,
    };

    TimingMetrics {
        vocal_ratio: Some(vocal_ratio),
        intro_vocal_onset_secs: Some(first_onset),
        outro_instrumental_secs: Some(outro_instrumental_secs),
        longest_internal_gap_secs: Some(longest_internal_gap),
        longest_vocal_run_secs: Some(longest_vocal_run_secs),
        units_per_sec_median,
        units_per_sec_p90,
        fast_section_secs,
        held_unit_ratio,
        cadence_volatility,
        vocal_density_slope,
        bpm_octave_suspect,
    }
}

fn normalize_lyric_line(text: &str) -> String {
    text.nfkc()
        .collect::<String>()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn tokenize_for_diversity(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut word = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let flush_cjk = |run: &mut Vec<char>, out: &mut Vec<String>| {
        if run.len() == 1 {
            out.push(run[0].to_string());
        } else if run.len() >= 2 {
            for pair in run.windows(2) {
                let mut s = String::with_capacity(8);
                s.push(pair[0]);
                s.push(pair[1]);
                out.push(s);
            }
        }
        run.clear();
    };

    for ch in text.nfkc().collect::<String>().to_lowercase().chars() {
        let cp = ch as u32;
        if (0x4E00..=0x9FFF).contains(&cp) || (0x3040..=0x30FF).contains(&cp) {
            if !word.is_empty() {
                tokens.push(std::mem::take(&mut word));
            }
            cjk_run.push(ch);
        } else if ch.is_alphanumeric() {
            flush_cjk(&mut cjk_run, &mut tokens);
            word.push(ch);
        } else {
            flush_cjk(&mut cjk_run, &mut tokens);
            if !word.is_empty() {
                tokens.push(std::mem::take(&mut word));
            }
        }
    }
    flush_cjk(&mut cjk_run, &mut tokens);
    if !word.is_empty() {
        tokens.push(word);
    }
    tokens
}

fn is_vocable_token(tok: &str) -> bool {
    let clean = tok.to_lowercase();
    if matches!(
        clean.as_str(),
        "oh" | "ooh" | "oooh" | "ah" | "aah" | "la" | "na" | "woah" | "whoa" | "yeah" | "yea"
            | "ayy" | "hey" | "uh" | "mm" | "mmm" | "hmm" | "da" | "do" | "sha" | "ba"
            | "ララ" | "ああ" | "오오" | "라라" | "啦啦"
    ) {
        return true;
    }
    // Elongated single-vowel filler like "ohhh", "ahhh", "laaa"
    clean.len() >= 3
        && clean.chars().all(|c| matches!(c, 'o' | 'a' | 'h' | 'e' | 'u' | 'm'))
}

fn check_explicit(lines: &[ParsedLyricLine], token_count: usize) -> (ExplicitStatus, u32) {
    let explicit_latin: HashSet<&str> = [
        "fuck", "fucked", "fucking", "fucker", "motherfucker", "fck", "f*ck", "f**k", "f***",
        "shit", "shitty", "bullshit", "sh*t", "s**t", "bitch", "bitches", "b*tch", "b**ch",
        "asshole", "cunt", "nigga", "nigger", "slut", "whore", "dickhead",
    ]
    .into_iter()
    .collect();
    let mild_latin: HashSet<&str> = [
        "damn", "damned", "hell", "crap", "ass", "bastard", "piss", "pissed",
    ]
    .into_iter()
    .collect();
    let explicit_cjk: &[&str] = &["씨발", "시발", "개새끼", "병신", "존나", "ファック", "ぶっ殺す", "クソ"];
    let allowlist_cjk: &[&str] = &["시발점", "시발역"];

    let mut explicit_hits = 0u32;
    let mut mild_hits = 0u32;

    for line in lines {
        if line.is_boundary_only {
            continue;
        }
        let lower = line.text.to_lowercase();
        let mut scrubbed = lower.clone();
        for safe in allowlist_cjk {
            if scrubbed.contains(safe) {
                scrubbed = scrubbed.replace(safe, "");
            }
        }
        for bad in explicit_cjk {
            if scrubbed.contains(bad) {
                explicit_hits += 1;
            }
        }

        // Split on whitespace & outer punctuation (preserving '*' for censored forms like f*ck).
        for raw_tok in lower.split_whitespace() {
            let tok = raw_tok.trim_matches(|c: char| !c.is_alphanumeric() && c != '*');
            if explicit_latin.contains(tok) {
                explicit_hits += 1;
            } else if mild_latin.contains(tok) {
                mild_hits += 1;
            }
        }
    }

    if explicit_hits > 0 {
        (ExplicitStatus::Explicit, explicit_hits)
    } else if mild_hits > 0 {
        (ExplicitStatus::Mild, mild_hits)
    } else if token_count < 10 {
        (ExplicitStatus::Unknown, 0)
    } else {
        (ExplicitStatus::NoMatch, 0)
    }
}

pub fn analyze_track_lyrics(
    track_key: &str,
    raw_lyrics: Option<&str>,
    duration_secs: f64,
    bpm: Option<u32>,
    _title: &str,
) -> TrackLyricMetrics {
    let lyrics_hash = compute_lyrics_hash(raw_lyrics, duration_secs);
    let parsed = parse_lyrics_canonical(raw_lyrics, duration_secs);
    let scripts = analyze_scripts(&parsed.lines);
    let treat_han_as_jp = scripts.dominant_language_hint.as_deref() == Some("ja");
    let timing = compute_timing_metrics(&parsed, duration_secs, bpm, treat_han_as_jp);

    let sung_lines: Vec<&ParsedLyricLine> = parsed
        .lines
        .iter()
        .filter(|l| !l.is_boundary_only && !l.text.trim().is_empty())
        .collect();
    let line_count = sung_lines.len();

    let mut all_tokens: Vec<String> = Vec::new();
    let mut norm_lines: Vec<(Option<f32>, String)> = Vec::with_capacity(line_count);
    let mut vocable_count = 0usize;

    for l in &sung_lines {
        let toks = tokenize_for_diversity(&l.text);
        for t in &toks {
            if is_vocable_token(t) {
                vocable_count += 1;
            }
        }
        all_tokens.extend(toks);
        let nl = normalize_lyric_line(&l.text);
        if !nl.is_empty() {
            norm_lines.push((l.start_secs, nl));
        }
    }
    let token_count = all_tokens.len();

    let vocable_ratio = if token_count > 0 {
        Some(vocable_count as f32 / token_count as f32)
    } else {
        None
    };

    // Repetition ratio (1 - unique/total) for tracks with >= 4 lines.
    let repetition_ratio = if norm_lines.len() >= 4 {
        let unique: HashSet<&str> = norm_lines.iter().map(|(_, s)| s.as_str()).collect();
        Some(1.0 - (unique.len() as f32 / norm_lines.len() as f32))
    } else {
        None
    };

    // Earliest repeated 2-line block (separated by >= 15s when timed) or 1-line >= 3 repeats.
    let first_hook_ratio = if parsed.quality.is_timed() && duration_secs > 0.0 && norm_lines.len() >= 4 {
        let mut blocks: HashMap<(&str, &str), Vec<f32>> = HashMap::new();
        for w in norm_lines.windows(2) {
            if let Some(ts) = w[0].0 {
                let entry = blocks.entry((w[0].1.as_str(), w[1].1.as_str())).or_default();
                if entry.last().is_none_or(|prev| ts - *prev >= 15.0) {
                    entry.push(ts);
                }
            }
        }
        let best_two = blocks
            .values()
            .filter(|v| v.len() >= 2)
            .map(|v| v[0])
            .fold(None::<f32>, |acc, t| Some(acc.map_or(t, |a| a.min(t))));
        let hook_ts = best_two.or_else(|| {
            let mut single: HashMap<&str, Vec<f32>> = HashMap::new();
            for (opt_ts, s) in &norm_lines {
                if let Some(ts) = opt_ts {
                    if s.split_whitespace().count() >= 3 || s.chars().count() >= 6 {
                        single.entry(s.as_str()).or_default().push(*ts);
                    }
                }
            }
            single
                .values()
                .filter(|v| v.len() >= 3)
                .map(|v| v[0])
                .fold(None::<f32>, |acc, t| Some(acc.map_or(t, |a| a.min(t))))
        });
        hook_ts.map(|t| (t / duration_secs as f32).clamp(0.0, 1.0))
    } else {
        None
    };

    // MATTR (window = 50 tokens; fallback raw TTR for 20..50 tokens).
    let lexical_diversity_mattr = if token_count >= 50 {
        let w = 50usize;
        let mut sum = 0.0f32;
        let mut count = 0usize;
        for slice in all_tokens.windows(w) {
            let uniq: HashSet<&str> = slice.iter().map(|s| s.as_str()).collect();
            sum += uniq.len() as f32 / w as f32;
            count += 1;
        }
        Some(sum / count.max(1) as f32)
    } else if token_count >= 20 {
        let uniq: HashSet<&str> = all_tokens.iter().map(|s| s.as_str()).collect();
        Some(uniq.len() as f32 / token_count as f32)
    } else {
        None
    };

    let (explicit_status, explicit_hit_count) = check_explicit(&parsed.lines, token_count);

    TrackLyricMetrics {
        track_key: track_key.to_string(),
        lyrics_hash,
        algo_version: LYRIC_METRICS_ALGO_VERSION,
        timing_quality: parsed.quality,
        timed_line_ratio: parsed.timed_line_ratio,
        line_count,
        token_count,
        vocal_ratio: timing.vocal_ratio,
        intro_vocal_onset_secs: timing.intro_vocal_onset_secs,
        outro_instrumental_secs: timing.outro_instrumental_secs,
        longest_internal_gap_secs: timing.longest_internal_gap_secs,
        longest_vocal_run_secs: timing.longest_vocal_run_secs,
        units_per_sec_median: timing.units_per_sec_median,
        units_per_sec_p90: timing.units_per_sec_p90,
        fast_section_secs: timing.fast_section_secs,
        held_unit_ratio: timing.held_unit_ratio,
        cadence_volatility: timing.cadence_volatility,
        vocal_density_slope: timing.vocal_density_slope,
        bpm_octave_suspect: timing.bpm_octave_suspect,
        repetition_ratio,
        first_hook_ratio,
        lexical_diversity_mattr,
        vocable_ratio,
        primary_script: if line_count > 0 {
            Some(scripts.primary_script)
        } else {
            None
        },
        dominant_language_hint: scripts.dominant_language_hint,
        latin_ratio: scripts.latin_ratio,
        hangul_ratio: scripts.hangul_ratio,
        kana_ratio: scripts.kana_ratio,
        han_ratio: scripts.han_ratio,
        code_switch_rate: scripts.code_switch_rate,
        script_is_romanized: scripts.script_is_romanized,
        explicit_status,
        explicit_hit_count,
        computed_at: unix_now_secs(),
    }
}

pub fn ensure_lyric_metrics_table(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS track_lyric_metrics (
             track_key                 TEXT PRIMARY KEY,
             lyrics_hash               TEXT NOT NULL,
             algo_version              INTEGER NOT NULL,
             timing_quality            TEXT NOT NULL,
             timed_line_ratio          REAL NOT NULL DEFAULT 0.0,
             line_count                INTEGER NOT NULL DEFAULT 0,
             token_count               INTEGER NOT NULL DEFAULT 0,
             vocal_ratio               REAL,
             intro_vocal_onset_secs    REAL,
             outro_instrumental_secs   REAL,
             longest_internal_gap_secs REAL,
             longest_vocal_run_secs    REAL,
             units_per_sec_median      REAL,
             units_per_sec_p90         REAL,
             fast_section_secs         REAL,
             held_unit_ratio           REAL,
             cadence_volatility        REAL,
             vocal_density_slope       REAL,
             bpm_octave_suspect        INTEGER NOT NULL DEFAULT 0,
             repetition_ratio          REAL,
             first_hook_ratio          REAL,
             lexical_diversity_mattr   REAL,
             vocable_ratio             REAL,
             primary_script            TEXT,
             dominant_language_hint    TEXT,
             latin_ratio               REAL NOT NULL DEFAULT 0.0,
             hangul_ratio              REAL NOT NULL DEFAULT 0.0,
             kana_ratio                REAL NOT NULL DEFAULT 0.0,
             han_ratio                 REAL NOT NULL DEFAULT 0.0,
             code_switch_rate          REAL NOT NULL DEFAULT 0.0,
             script_is_romanized       INTEGER NOT NULL DEFAULT 0,
             explicit_status           TEXT NOT NULL DEFAULT 'unknown',
             explicit_hit_count        INTEGER NOT NULL DEFAULT 0,
             computed_at               INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_lyric_metrics_quality ON track_lyric_metrics(timing_quality);
         CREATE INDEX IF NOT EXISTS idx_lyric_metrics_explicit ON track_lyric_metrics(explicit_status);
         CREATE INDEX IF NOT EXISTS idx_lyric_metrics_speed ON track_lyric_metrics(units_per_sec_p90);",
    )
    .map_err(|e| format!("Failed to initialize track_lyric_metrics table: {}", e))
}

/// Streams tracks row-by-row from SQLite (never loading all lyrics into memory at once),
/// skips unchanged `(lyrics_hash, algo_version)` rows, and commits updated metrics in a single transaction.
pub fn analyze_library_lyric_metrics(app_data_path: &Path) -> Result<LyricMetricsStats, String> {
    with_connection(app_data_path, |conn| {
        ensure_lyric_metrics_table(conn)?;

        let mut existing: HashMap<String, (String, u32)> = HashMap::new();
        {
            let mut stmt = conn
                .prepare("SELECT track_key, lyrics_hash, algo_version FROM track_lyric_metrics")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)? as u32,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                existing.insert(row.0, (row.1, row.2));
            }
        }

        // Stream one row at a time — raw lyrics String is dropped immediately after metrics extraction.
        let mut updates: Vec<TrackLyricMetrics> = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT title, artist, duration_secs, bpm, unsynced_lyrics
                     FROM tracks
                     ORDER BY position ASC",
                )
                .map_err(|e| e.to_string())?;
            let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                let title: String = row.get(0).map_err(|e| e.to_string())?;
                let artist: String = row.get(1).map_err(|e| e.to_string())?;
                let duration_secs: f64 = row.get(2).map_err(|e| e.to_string())?;
                let bpm: Option<u32> = row
                    .get::<_, Option<i64>>(3)
                    .map_err(|e| e.to_string())?
                    .map(|v| v as u32);
                let raw_lyrics: Option<String> = row.get(4).map_err(|e| e.to_string())?;

                let track_key = compute_track_key(&artist, &title, duration_secs);
                let hash = compute_lyrics_hash(raw_lyrics.as_deref(), duration_secs);
                if let Some((prev_hash, prev_ver)) = existing.get(&track_key) {
                    if prev_hash == &hash && *prev_ver == LYRIC_METRICS_ALGO_VERSION {
                        continue;
                    }
                }
                let metrics = analyze_track_lyrics(
                    &track_key,
                    raw_lyrics.as_deref(),
                    duration_secs,
                    bpm,
                    &title,
                );
                // `raw_lyrics` drops at end of loop iteration.
                updates.push(metrics);
            }
        }

        if !updates.is_empty() {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            {
                let mut upsert = tx
                    .prepare(
                        "INSERT INTO track_lyric_metrics (
                            track_key, lyrics_hash, algo_version, timing_quality, timed_line_ratio,
                            line_count, token_count, vocal_ratio, intro_vocal_onset_secs,
                            outro_instrumental_secs, longest_internal_gap_secs, longest_vocal_run_secs,
                            units_per_sec_median, units_per_sec_p90, fast_section_secs, held_unit_ratio,
                            cadence_volatility, vocal_density_slope, bpm_octave_suspect,
                            repetition_ratio, first_hook_ratio, lexical_diversity_mattr, vocable_ratio,
                            primary_script, dominant_language_hint, latin_ratio, hangul_ratio,
                            kana_ratio, han_ratio, code_switch_rate, script_is_romanized,
                            explicit_status, explicit_hit_count, computed_at
                        ) VALUES (
                            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
                            ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34
                        )
                        ON CONFLICT(track_key) DO UPDATE SET
                            lyrics_hash=excluded.lyrics_hash,
                            algo_version=excluded.algo_version,
                            timing_quality=excluded.timing_quality,
                            timed_line_ratio=excluded.timed_line_ratio,
                            line_count=excluded.line_count,
                            token_count=excluded.token_count,
                            vocal_ratio=excluded.vocal_ratio,
                            intro_vocal_onset_secs=excluded.intro_vocal_onset_secs,
                            outro_instrumental_secs=excluded.outro_instrumental_secs,
                            longest_internal_gap_secs=excluded.longest_internal_gap_secs,
                            longest_vocal_run_secs=excluded.longest_vocal_run_secs,
                            units_per_sec_median=excluded.units_per_sec_median,
                            units_per_sec_p90=excluded.units_per_sec_p90,
                            fast_section_secs=excluded.fast_section_secs,
                            held_unit_ratio=excluded.held_unit_ratio,
                            cadence_volatility=excluded.cadence_volatility,
                            vocal_density_slope=excluded.vocal_density_slope,
                            bpm_octave_suspect=excluded.bpm_octave_suspect,
                            repetition_ratio=excluded.repetition_ratio,
                            first_hook_ratio=excluded.first_hook_ratio,
                            lexical_diversity_mattr=excluded.lexical_diversity_mattr,
                            vocable_ratio=excluded.vocable_ratio,
                            primary_script=excluded.primary_script,
                            dominant_language_hint=excluded.dominant_language_hint,
                            latin_ratio=excluded.latin_ratio,
                            hangul_ratio=excluded.hangul_ratio,
                            kana_ratio=excluded.kana_ratio,
                            han_ratio=excluded.han_ratio,
                            code_switch_rate=excluded.code_switch_rate,
                            script_is_romanized=excluded.script_is_romanized,
                            explicit_status=excluded.explicit_status,
                            explicit_hit_count=excluded.explicit_hit_count,
                            computed_at=excluded.computed_at",
                    )
                    .map_err(|e| e.to_string())?;
                for m in &updates {
                    upsert
                        .execute(params![
                            m.track_key,
                            m.lyrics_hash,
                            m.algo_version as i64,
                            m.timing_quality.as_str(),
                            m.timed_line_ratio,
                            m.line_count as i64,
                            m.token_count as i64,
                            m.vocal_ratio,
                            m.intro_vocal_onset_secs,
                            m.outro_instrumental_secs,
                            m.longest_internal_gap_secs,
                            m.longest_vocal_run_secs,
                            m.units_per_sec_median,
                            m.units_per_sec_p90,
                            m.fast_section_secs,
                            m.held_unit_ratio,
                            m.cadence_volatility,
                            m.vocal_density_slope,
                            m.bpm_octave_suspect as i64,
                            m.repetition_ratio,
                            m.first_hook_ratio,
                            m.lexical_diversity_mattr,
                            m.vocable_ratio,
                            m.primary_script,
                            m.dominant_language_hint,
                            m.latin_ratio,
                            m.hangul_ratio,
                            m.kana_ratio,
                            m.han_ratio,
                            m.code_switch_rate,
                            m.script_is_romanized as i64,
                            m.explicit_status.as_str(),
                            m.explicit_hit_count as i64,
                            m.computed_at,
                        ])
                        .map_err(|e| e.to_string())?;
                }
            }
            tx.commit().map_err(|e| e.to_string())?;
        }

        read_stats_with_conn(conn)
    })
}

fn read_stats_with_conn(conn: &Connection) -> Result<LyricMetricsStats, String> {
    let total_tracks: i64 = conn
        .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
        .unwrap_or(0);
    let mut stats = LyricMetricsStats {
        total_tracks: total_tracks.max(0) as usize,
        ..Default::default()
    };
    let mut stmt = conn
        .prepare("SELECT timing_quality, COUNT(*) FROM track_lyric_metrics GROUP BY timing_quality")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    for row in rows.flatten() {
        let count = row.1.max(0) as usize;
        stats.analyzed_tracks += count;
        match TimingQuality::from_db_str(&row.0) {
            TimingQuality::Word => stats.word_synced_tracks += count,
            TimingQuality::Line => stats.line_synced_tracks += count,
            TimingQuality::Unsynced => stats.unsynced_tracks += count,
            TimingQuality::Missing => stats.missing_tracks += count,
            TimingQuality::Suspect => stats.suspect_tracks += count,
            TimingQuality::Placeholder => stats.placeholder_tracks += count,
        }
    }
    Ok(stats)
}

pub fn get_lyric_metrics_stats(app_data_path: &Path) -> Result<LyricMetricsStats, String> {
    with_connection(app_data_path, |conn| {
        ensure_lyric_metrics_table(conn)?;
        read_stats_with_conn(conn)
    })
}

pub fn load_all_lyric_metrics(
    app_data_path: &Path,
) -> Result<HashMap<String, TrackLyricMetrics>, String> {
    with_connection(app_data_path, |conn| {
        ensure_lyric_metrics_table(conn)?;
        let mut map = HashMap::new();
        let mut stmt = conn
            .prepare(
                "SELECT track_key, lyrics_hash, algo_version, timing_quality, timed_line_ratio,
                        line_count, token_count, vocal_ratio, intro_vocal_onset_secs,
                        outro_instrumental_secs, longest_internal_gap_secs, longest_vocal_run_secs,
                        units_per_sec_median, units_per_sec_p90, fast_section_secs, held_unit_ratio,
                        cadence_volatility, vocal_density_slope, bpm_octave_suspect,
                        repetition_ratio, first_hook_ratio, lexical_diversity_mattr, vocable_ratio,
                        primary_script, dominant_language_hint, latin_ratio, hangul_ratio,
                        kana_ratio, han_ratio, code_switch_rate, script_is_romanized,
                        explicit_status, explicit_hit_count, computed_at
                 FROM track_lyric_metrics",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(TrackLyricMetrics {
                    track_key: r.get(0)?,
                    lyrics_hash: r.get(1)?,
                    algo_version: r.get::<_, i64>(2)? as u32,
                    timing_quality: TimingQuality::from_db_str(&r.get::<_, String>(3)?),
                    timed_line_ratio: r.get(4)?,
                    line_count: r.get::<_, i64>(5)? as usize,
                    token_count: r.get::<_, i64>(6)? as usize,
                    vocal_ratio: r.get(7)?,
                    intro_vocal_onset_secs: r.get(8)?,
                    outro_instrumental_secs: r.get(9)?,
                    longest_internal_gap_secs: r.get(10)?,
                    longest_vocal_run_secs: r.get(11)?,
                    units_per_sec_median: r.get(12)?,
                    units_per_sec_p90: r.get(13)?,
                    fast_section_secs: r.get(14)?,
                    held_unit_ratio: r.get(15)?,
                    cadence_volatility: r.get(16)?,
                    vocal_density_slope: r.get(17)?,
                    bpm_octave_suspect: r.get::<_, i64>(18)? != 0,
                    repetition_ratio: r.get(19)?,
                    first_hook_ratio: r.get(20)?,
                    lexical_diversity_mattr: r.get(21)?,
                    vocable_ratio: r.get(22)?,
                    primary_script: r.get(23)?,
                    dominant_language_hint: r.get(24)?,
                    latin_ratio: r.get(25)?,
                    hangul_ratio: r.get(26)?,
                    kana_ratio: r.get(27)?,
                    han_ratio: r.get(28)?,
                    code_switch_rate: r.get(29)?,
                    script_is_romanized: r.get::<_, i64>(30)? != 0,
                    explicit_status: ExplicitStatus::from_db_str(&r.get::<_, String>(31)?),
                    explicit_hit_count: r.get::<_, i64>(32)? as u32,
                    computed_at: r.get(33)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            map.insert(row.track_key.clone(), row);
        }
        Ok(map)
    })
}

pub fn lookup_lyric_metrics_in_map<'a>(
    map: &'a HashMap<String, TrackLyricMetrics>,
    track_key: &str,
) -> Option<&'a TrackLyricMetrics> {
    for cand in track_key_candidates(track_key) {
        if let Some(m) = map.get(&cand) {
            return Some(m);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(prefix: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("{}_{}_{}", prefix, std::process::id(), nanos))
    }

    #[test]
    fn parser_extracts_word_synced_elrc_and_offset() {
        let raw = "[offset:500]\n[00:10.00]<00:10.00>Hello <00:10.60>world <00:11.20>";
        let parsed = parse_lyrics_canonical(Some(raw), 180.0);
        assert_eq!(parsed.quality, TimingQuality::Word);
        assert_eq!(parsed.lines.len(), 1);
        assert_eq!(parsed.lines[0].words.len(), 2);
        assert!((parsed.lines[0].words[0].start_secs - 10.5).abs() < 0.05);
        assert!((parsed.lines[0].words[0].end_secs.unwrap() - 11.1).abs() < 0.05);
        assert!((parsed.lines[0].words[1].end_secs.unwrap() - 11.7).abs() < 0.05);
    }

    #[test]
    fn parser_extracts_ttml_word_sync_and_skips_translations() {
        let ttml = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
            <body><div>
                <p begin="00:05.000" end="00:07.500">
                    <span begin="00:05.000" end="00:06.100">Dream</span>
                    <span begin="00:06.200" end="00:07.500">on</span>
                </p>
                <p begin="00:05.000" end="00:07.500" ttm:role="translation">꿈을 꿔</p>
            </div></body>
        </tt>"#;
        let parsed = parse_lyrics_canonical(Some(ttml), 180.0);
        assert_eq!(parsed.quality, TimingQuality::Word);
        assert_eq!(parsed.lines.len(), 1);
        assert_eq!(parsed.lines[0].text, "Dream on");
        assert_eq!(parsed.lines[0].words.len(), 2);
        assert!((parsed.lines[0].words[0].end_secs.unwrap() - 6.1).abs() < 0.05);
    }

    #[test]
    fn parser_deduplicates_dual_script_translations_and_expands_multi_timestamps() {
        let raw = "[00:00.50]作词: Test Author\n\
                   [00:12.00][01:02.00]사랑해\n\
                   [00:12.10]I love you\n\
                   [00:20.00]안녕 // Hello\n";
        let parsed = parse_lyrics_canonical(Some(raw), 180.0);
        assert_eq!(parsed.quality, TimingQuality::Line);
        assert_eq!(parsed.lines.len(), 3);
        assert_eq!(parsed.lines[0].text, "사랑해");
        assert_eq!(parsed.lines[1].text, "안녕");
        assert_eq!(parsed.lines[2].text, "사랑해");
        assert!((parsed.lines[2].start_secs.unwrap() - 62.0).abs() < 0.01);
    }

    #[test]
    fn parser_flags_suspect_timestamps_and_placeholders() {
        let suspect = "[00:10.00]Hello\n[04:10.00]Too late";
        assert_eq!(
            parse_lyrics_canonical(Some(suspect), 180.0).quality,
            TimingQuality::Suspect
        );
        assert_eq!(
            parse_lyrics_canonical(Some("纯音乐，请欣赏"), 180.0).quality,
            TimingQuality::Placeholder
        );
        assert_eq!(
            parse_lyrics_canonical(Some("[00:00.00]Instrumental"), 180.0).quality,
            TimingQuality::Placeholder
        );
        assert_eq!(parse_lyrics_canonical(None, 180.0).quality, TimingQuality::Missing);
        assert_eq!(
            parse_lyrics_canonical(Some("line one\nline two"), 180.0).quality,
            TimingQuality::Unsynced
        );
    }

    #[test]
    fn unit_counter_handles_en_ko_ja_zh() {
        assert!((count_speech_units("beautiful little world", false) - 6.0).abs() <= 1.0);
        assert!((count_speech_units("사랑해요", false) - 4.0).abs() < 0.01);
        let ja = count_speech_units("きょうの東京", true);
        assert!(ja > 4.0 && ja < 8.0, "ja units={}", ja);
        assert!((count_speech_units("我爱音乐", false) - 4.0).abs() < 0.01);
    }

    #[test]
    fn script_detector_handles_ko_ja_zh_bilingual_and_romanized() {
        let bi = parse_lyrics_canonical(Some("사랑해 baby tonight\nwe fly high"), 180.0);
        let bp = analyze_scripts(&bi.lines);
        assert!(bp.code_switch_rate >= 0.25, "rate={}", bp.code_switch_rate);

        let jp = parse_lyrics_canonical(Some("きょうの東京の夜\n夢をみる"), 180.0);
        assert_eq!(analyze_scripts(&jp.lines).dominant_language_hint.as_deref(), Some("ja"));

        let rom = parse_lyrics_canonical(
            Some("saranghae neo uri hae geu\nnaneun neoreul johahae"),
            180.0,
        );
        let rp = analyze_scripts(&rom.lines);
        assert!(rp.script_is_romanized);
        assert_eq!(rp.dominant_language_hint.as_deref(), Some("ko"));
    }

    #[test]
    fn line_sync_end_estimation_preserves_guitar_solo_gap() {
        let raw = "[00:10.00]First line singing here\n\
                   [00:15.00]Second line keeps going\n\
                   [00:25.00]Third line before solo\n\
                   [01:25.00]Back after guitar solo\n\
                   [01:35.00]Closing line of song\n";
        let parsed = parse_lyrics_canonical(Some(raw), 180.0);
        let tm = compute_timing_metrics(&parsed, 180.0, Some(120), false);
        assert!(tm.longest_internal_gap_secs.unwrap() >= 35.0);
        assert!((tm.intro_vocal_onset_secs.unwrap() - 10.0).abs() < 0.1);
        assert!(tm.outro_instrumental_secs.unwrap() >= 30.0);
        assert!(tm.vocal_ratio.unwrap() < 0.65);
        assert!(tm.held_unit_ratio.is_none());
    }

    #[test]
    fn word_sync_unlocks_held_unit_ratio_and_fast_rap_p90() {
        let raw = "[00:10.00]<00:10.00>Whoa <00:11.40>stay <00:12.80>\n\
                   [00:15.00]<00:15.00>running <00:15.25>faster <00:15.50>breaking <00:15.75>every <00:16.00>limit <00:16.25>chasing <00:16.50>every <00:16.75>moment <00:17.00>never <00:17.25>stopping <00:17.50>rising <00:17.75>higher <00:18.00>moving <00:18.25>quicker <00:18.50>louder <00:18.75>stronger <00:19.00>\n";
        let parsed = parse_lyrics_canonical(Some(raw), 60.0);
        assert_eq!(parsed.quality, TimingQuality::Word);
        let tm = compute_timing_metrics(&parsed, 60.0, Some(90), false);
        assert!(tm.held_unit_ratio.unwrap() > 0.05);
        assert!(tm.units_per_sec_p90.unwrap() >= 5.0);
        assert!(tm.fast_section_secs.unwrap() >= 4.0);
    }

    #[test]
    fn structure_metrics_separate_hooky_pop_from_storytelling() {
        let hooky = "[00:10.00]dance under neon lights tonight\n\
                     [00:15.00]we never stop the music playing\n\
                     [00:40.00]dance under neon lights tonight\n\
                     [00:45.00]we never stop the music playing\n\
                     [01:10.00]dance under neon lights tonight\n\
                     [01:15.00]we never stop the music playing\n";
        let m = analyze_track_lyrics("a|b|100", Some(hooky), 100.0, Some(124), "b");
        assert!(m.repetition_ratio.unwrap() >= 0.45);
        assert!(m.first_hook_ratio.unwrap() < 0.35);

        let voc = analyze_track_lyrics("a|c|100", Some("oh oh la la na na oh la"), 100.0, None, "c");
        assert!(voc.vocable_ratio.unwrap() >= 0.75);
    }

    #[test]
    fn explicit_filter_avoids_false_positives_and_uses_tristate() {
        let clean = analyze_track_lyrics(
            "a|clean|100",
            Some("classic hello assassin 시발점 wonderful sunny morning walk home together"),
            100.0,
            None,
            "clean",
        );
        assert_eq!(clean.explicit_status, ExplicitStatus::NoMatch);

        let mild = analyze_track_lyrics(
            "a|mild|100",
            Some("damn this hell storm keeps pouring down outside my window tonight"),
            100.0,
            None,
            "mild",
        );
        assert_eq!(mild.explicit_status, ExplicitStatus::Mild);

        let exp = analyze_track_lyrics(
            "a|exp|100",
            Some("f*ck that shit 씨발 going crazy tonight in the dark alley"),
            100.0,
            None,
            "exp",
        );
        assert_eq!(exp.explicit_status, ExplicitStatus::Explicit);

        let missing = analyze_track_lyrics("a|m|100", None, 100.0, None, "m");
        assert_eq!(missing.explicit_status, ExplicitStatus::Unknown);
    }

    #[test]
    fn analyze_library_lyric_metrics_is_hash_gated_and_rescan_safe() {
        let dir = unique_temp_dir("prism_lyric_metrics_db");
        std::fs::create_dir_all(&dir).unwrap();
        with_connection(&dir, |conn| {
            conn.execute(
                "INSERT INTO tracks (position, id, path, title, artist, album, duration_secs, sample_rate, bit_depth, channels, unsynced_lyrics, bpm)
                 VALUES (0, '1', '/music/1.mp3', 'Word', 'Test', 'Album', 120.0, 44100, 16, 2, ?1, 120),
                        (1, '2', '/music/2.mp3', 'Line', 'Test', 'Album', 120.0, 44100, 16, 2, ?2, 120),
                        (2, '3', '/music/3.mp3', 'None', 'Test', 'Album', 120.0, 44100, 16, 2, NULL, 120)",
                params![
                    "[00:05.00]<00:05.00>Hello <00:05.50>world <00:06.00>",
                    "[00:05.00]Hello line one\n[00:10.00]Hello line two"
                ],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

        let stats = analyze_library_lyric_metrics(&dir).unwrap();
        assert_eq!(stats.total_tracks, 3);
        assert_eq!(stats.analyzed_tracks, 3);
        assert_eq!(stats.word_synced_tracks, 1);
        assert_eq!(stats.line_synced_tracks, 1);
        assert_eq!(stats.missing_tracks, 1);

        // Second run skips unchanged rows cleanly.
        let stats2 = analyze_library_lyric_metrics(&dir).unwrap();
        assert_eq!(stats2.analyzed_tracks, 3);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "Benchmarks against live %APPDATA%\\com.prism.musicplayer\\library.db"]
    fn live_library_lyric_metrics_benchmark() {
        let app_data = std::path::PathBuf::from(std::env::var("APPDATA").unwrap())
            .join("com.prism.musicplayer");
        let start = std::time::Instant::now();
        let stats = analyze_library_lyric_metrics(&app_data).unwrap();
        println!(
            "analyzed in {:?} -> {:?}",
            start.elapsed(),
            stats
        );
    }
}
