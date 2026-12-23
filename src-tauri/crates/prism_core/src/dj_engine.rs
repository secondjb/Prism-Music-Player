use crate::library_db::{
    compute_track_key, load_all_curated_tags, lookup_curated_tags_in_map, replay_gain_to_lufs,
    with_connection, CuratedTrackTags,
};
use crate::lyric_metrics::{
    load_all_lyric_metrics, lookup_lyric_metrics_in_map, ExplicitStatus, TrackLyricMetrics,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

const DJ_RULES_JSON: &str = include_str!("../assets/dj_rules.json");

static DJ_RULES: OnceLock<DjRules> = OnceLock::new();

/// Loads and caches the embedded shared DJ rules (`assets/dj_rules.json`).
pub fn load_dj_rules() -> &'static DjRules {
    DJ_RULES.get_or_init(|| {
        serde_json::from_str(DJ_RULES_JSON).expect("embedded assets/dj_rules.json must be valid")
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenEndedPreset {
    pub phrases: Vec<String>,
    #[serde(default)]
    pub moods: Vec<String>,
    #[serde(default)]
    pub vocal_types: Vec<String>,
    #[serde(default)]
    pub energy_min: Option<u8>,
    #[serde(default)]
    pub energy_max: Option<u8>,
    #[serde(default)]
    pub bpm_min: Option<u32>,
    #[serde(default)]
    pub bpm_max: Option<u32>,
    #[serde(default)]
    pub fts_terms: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoudnessPatterns {
    pub quiet_phrases: Vec<String>,
    pub quiet_max_lufs_db: f32,
    pub loud_phrases: Vec<String>,
    pub loud_min_lufs_db: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackControlRule {
    pub phrases: Vec<String>,
    pub cmd: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjRules {
    pub version: u32,
    pub moods: Vec<String>,
    pub activities: Vec<String>,
    pub vocal_types: Vec<String>,
    pub track_versions: Vec<String>,
    pub languages: Vec<String>,
    pub genres: Vec<String>,
    pub genre_aliases: BTreeMap<String, String>,
    pub mood_aliases: BTreeMap<String, String>,
    pub activity_aliases: BTreeMap<String, String>,
    pub language_aliases: BTreeMap<String, String>,
    pub vocal_aliases: BTreeMap<String, String>,
    pub version_aliases: BTreeMap<String, String>,
    #[serde(default)]
    pub open_ended_presets: Vec<OpenEndedPreset>,
    #[serde(default)]
    pub default_auto_excludes: BTreeMap<String, Vec<String>>,
    pub loudness_patterns: LoudnessPatterns,
    #[serde(default)]
    pub playback_controls: Vec<PlaybackControlRule>,
    #[serde(default)]
    pub replace_triggers: Vec<String>,
    #[serde(default)]
    pub append_triggers: Vec<String>,
    #[serde(default)]
    pub subtract_triggers: Vec<String>,
    #[serde(default)]
    pub stop_words: Vec<String>,
    #[serde(default)]
    pub similar_to_active_phrases: Vec<String>,
    #[serde(default)]
    pub instrumental_title_regex: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DjQuery {
    pub genres: Vec<String>,
    pub genre_match_all: Option<bool>,
    pub exclude_genres: Vec<String>,
    pub moods: Vec<String>,
    pub mood_match_all: Option<bool>,
    pub exclude_moods: Vec<String>,
    pub activities: Vec<String>,
    pub languages: Vec<String>,
    pub lang_match_all: Option<bool>,
    pub exclude_languages: Vec<String>,
    pub vocal_types: Vec<String>,
    pub exclude_versions: Vec<String>,
    pub bpm_min: Option<u32>,
    pub bpm_max: Option<u32>,
    pub energy_min: Option<u8>,
    pub energy_max: Option<u8>,
    pub max_lufs_db: Option<f32>,
    pub min_lufs_db: Option<f32>,
    pub year_min: Option<u32>,
    pub year_max: Option<u32>,
    pub seed_track_key: Option<String>,
    pub fts_terms: Vec<String>,
    pub target_duration_mins: Option<u32>,
    pub sort_by: Option<String>,
    pub limit: Option<usize>,
    // Deterministic lyric-metric filters (from `track_lyric_metrics`)
    pub clean_only: Option<bool>,
    pub min_vocal_speed: Option<f32>,
    pub max_vocal_speed: Option<f32>,
    pub max_vocal_ratio: Option<f32>,
    pub min_vocal_ratio: Option<f32>,
    pub max_intro_secs: Option<f32>,
    pub min_intro_secs: Option<f32>,
    pub min_hook_repetition: Option<f32>,
    pub min_lexical_diversity: Option<f32>,
    pub bilingual_only: Option<bool>,
    pub soaring_vocals: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DjAction {
    PlayNow,
    QueueNext,
    AddToQueue,
    CreatePlaylist { name: String },
    SetSleepTimer { minutes: u32 },
    PlaybackControl { cmd: String },
    QueryOnly,
}

impl Default for DjAction {
    fn default() -> Self {
        Self::QueryOnly
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjTrackMatch {
    pub track_key: String,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: f64,
    pub bpm: Option<u32>,
    pub key_sig: Option<String>,
    pub integrated_lufs: Option<f32>,
    pub score: f32,
    pub match_reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjQueryResult {
    pub tracks: Vec<DjTrackMatch>,
    pub total_matched: usize,
    pub relaxed_filters: Vec<String>,
    pub applied_query: DjQuery,
    pub fallback_notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DjRuleParseResult {
    pub query: DjQuery,
    pub action: DjAction,
    pub unrecognized_terms: Vec<String>,
    pub used_fallback_chips: Vec<String>,
}

/// ReplayGain 2.0 target is -18.0 LUFS (`integrated_lufs = -18.0 - replay_gain_db`).
/// So filtering `integrated_lufs <= max_lufs_db` requires `replay_gain_db >= -18.0 - max_lufs_db`.
pub fn max_lufs_to_min_replay_gain(max_lufs_db: f32) -> f32 {
    -18.0 - max_lufs_db
}

/// Inverse bound: filtering `integrated_lufs >= min_lufs_db` requires `replay_gain_db <= -18.0 - min_lufs_db`.
pub fn min_lufs_to_max_replay_gain(min_lufs_db: f32) -> f32 {
    -18.0 - min_lufs_db
}

/// Builds a sanitized, double-quoted FTS5 MATCH query string.
/// Embedded quotes are escaped (`""`) and raw user punctuation is never passed unquoted to FTS5.
pub fn sanitize_fts_query(terms: &[String]) -> Option<String> {
    let mut quoted = Vec::new();
    let mut seen = HashSet::new();
    for raw in terms {
        let cleaned = raw
            .nfc()
            .collect::<String>()
            .replace('\0', " ")
            .trim()
            .to_string();
        if cleaned.is_empty() {
            continue;
        }
        // Strip outer punctuation while preserving inner apostrophes/hyphens/word characters.
        let trimmed = cleaned
            .trim_matches(|c: char| !c.is_alphanumeric() && c != '\'' && c != '-')
            .to_string();
        if trimmed.is_empty() {
            continue;
        }
        let dedup_key = trimmed.to_lowercase();
        if seen.insert(dedup_key) {
            let escaped = trimmed.replace('"', "\"\"");
            quoted.push(format!("\"{}\"", escaped));
        }
    }
    if quoted.is_empty() {
        None
    } else {
        Some(quoted.join(" OR "))
    }
}

/// Converts a musical key signature (e.g. `"Am"`, `"F#m"`, `"C"`, `"Db"`) or Camelot code (`"8A"`)
/// to `(wheel_number: 1..=12, letter: 'A' | 'B')`.
pub fn key_to_camelot(raw: &str) -> Option<(u8, char)> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }

    // Direct Camelot notation (e.g. "8A", "12B").
    let upper = s.to_uppercase();
    if let Some(last) = upper.chars().last() {
        if last == 'A' || last == 'B' {
            let num_part = &upper[..upper.len() - 1];
            if let Ok(n) = num_part.parse::<u8>() {
                if (1..=12).contains(&n) {
                    return Some((n, last));
                }
            }
        }
    }

    // Standard musical key parsing.
    let norm = s
        .replace('♯', "#")
        .replace('♭', "b")
        .replace("minor", "m")
        .replace("min", "m")
        .replace("major", "")
        .replace("maj", "");
    let compact: String = norm.split_whitespace().collect();
    if compact.is_empty() {
        return None;
    }

    let mut chars = compact.chars();
    let root = chars.next()?.to_ascii_uppercase();
    if !('A'..='G').contains(&root) {
        return None;
    }
    let rest: String = chars.collect();

    let (accidental, mode_part) = if let Some(after) = rest.strip_prefix('#') {
        ("#", after)
    } else if let Some(after) = rest.strip_prefix('b') {
        ("b", after)
    } else {
        ("", rest.as_str())
    };

    let is_minor = mode_part.eq_ignore_ascii_case("m");
    let pitch = format!("{}{}", root, accidental);

    // Map to semitone pitch class 0..=11 (C = 0).
    let pc: u8 = match pitch.as_str() {
        "C" | "B#" => 0,
        "C#" | "Db" => 1,
        "D" => 2,
        "D#" | "Eb" => 3,
        "E" | "Fb" => 4,
        "F" | "E#" => 5,
        "F#" | "Gb" => 6,
        "G" => 7,
        "G#" | "Ab" => 8,
        "A" => 9,
        "A#" | "Bb" => 10,
        "B" | "Cb" => 11,
        _ => return None,
    };

    if is_minor {
        // Minor keys -> Camelot 'A'
        let num = match pc {
            9 => 8,  // Am
            4 => 9,  // Em
            11 => 10, // Bm
            6 => 11, // F#m
            1 => 12, // C#m / Dbm
            8 => 1,  // G#m / Abm
            3 => 2,  // D#m / Ebm
            10 => 3, // Bbm / A#m
            5 => 4,  // Fm
            0 => 5,  // Cm
            7 => 6,  // Gm
            2 => 7,  // Dm
            _ => return None,
        };
        Some((num, 'A'))
    } else {
        // Major keys -> Camelot 'B'
        let num = match pc {
            0 => 8,  // C
            7 => 9,  // G
            2 => 10, // D
            9 => 11, // A
            4 => 12, // E
            11 => 1, // B
            6 => 2,  // F# / Gb
            1 => 3,  // Db / C#
            8 => 4,  // Ab / G#
            3 => 5,  // Eb / D#
            10 => 6, // Bb / A#
            5 => 7,  // F
            _ => return None,
        };
        Some((num, 'B'))
    }
}

/// Returns true when two Camelot positions are harmonically compatible:
/// identical, relative major/minor (same number, A↔B), or adjacent wheel step (±1 wrapping 12↔1).
pub fn camelot_compatible(seed: (u8, char), candidate: (u8, char)) -> bool {
    if seed.0 == candidate.0 {
        return true;
    }
    if seed.1 != candidate.1 {
        return false;
    }
    let diff = seed.0.abs_diff(candidate.0);
    diff == 1 || diff == 11
}

fn push_unique(target: &mut Vec<String>, value: &str) {
    let norm = value.trim().to_lowercase();
    if !norm.is_empty() && !target.iter().any(|x| x == &norm) {
        target.push(norm);
    }
}

fn remove_item(target: &mut Vec<String>, value: &str) {
    let norm = value.trim().to_lowercase();
    target.retain(|x| x != &norm);
}

fn normalize_prompt_text(prompt: &str) -> String {
    prompt
        .nfc()
        .collect::<String>()
        .to_lowercase()
        .replace('\u{2019}', "'")
        .replace('\u{2018}', "'")
}

/// Returns true if `haystack` contains a word-bounded occurrence of `needle` that has not yet been consumed.
fn has_unconsumed_phrase(haystack: &str, needle: &str, consumed: &[bool]) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs_start = start + pos;
        let abs_end = abs_start + needle.len();
        let before_ok = haystack[..abs_start]
            .chars()
            .next_back()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        let after_ok = haystack[abs_end..]
            .chars()
            .next()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        if before_ok && after_ok && !consumed[abs_start..abs_end].iter().any(|&b| b) {
            return true;
        }
        start = abs_start + needle.chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        if start >= haystack.len() {
            break;
        }
    }
    false
}

/// Checks if `haystack` contains `needle` at word boundaries (alphanumeric boundaries).
fn contains_phrase_bounded(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs_start = start + pos;
        let abs_end = abs_start + needle.len();
        let before_ok = haystack[..abs_start]
            .chars()
            .next_back()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        let after_ok = haystack[abs_end..]
            .chars()
            .next()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        if before_ok && after_ok {
            return true;
        }
        start = abs_start + needle.chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        if start >= haystack.len() {
            break;
        }
    }
    false
}

/// Marks character spans in `consumed` corresponding to matched phrase occurrences.
fn mark_phrase_consumed(haystack: &str, needle: &str, consumed: &mut [bool]) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut matched = false;
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs_start = start + pos;
        let abs_end = abs_start + needle.len();
        let before_ok = haystack[..abs_start]
            .chars()
            .next_back()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        let after_ok = haystack[abs_end..]
            .chars()
            .next()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        if before_ok && after_ok {
            for flag in &mut consumed[abs_start..abs_end] {
                *flag = true;
            }
            matched = true;
        }
        start = abs_start + needle.chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        if start >= haystack.len() {
            break;
        }
    }
    matched
}

fn parse_save_playlist_name(prompt: &str) -> Option<String> {
    let lower = normalize_prompt_text(prompt);
    for prefix in [
        "save as playlist ",
        "save playlist as ",
        "save as ",
        "save to playlist ",
        "create playlist named ",
        "create playlist ",
        "make a playlist called ",
        "make playlist called ",
    ] {
        if let Some(pos) = lower.find(prefix) {
            let after_byte = pos + prefix.len();
            // Slice original prompt cleanly by finding the matching prefix offset via chars.
            let char_offset = lower[..after_byte].chars().count();
            let raw_name: String = prompt.chars().skip(char_offset).collect();
            let cleaned = raw_name
                .trim()
                .trim_matches(|c| c == '"' || c == '\'' || c == '.' || c == '!')
                .trim();
            if !cleaned.is_empty() {
                return Some(cleaned.to_string());
            }
        }
    }
    None
}

fn parse_sleep_timer_minutes(lower: &str) -> Option<u32> {
    if !lower.contains("sleep timer") && !lower.contains("stop playing in") && !lower.contains("timer for") {
        return None;
    }
    if lower.contains("half an hour") || lower.contains("half hour") {
        return Some(30);
    }
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    for (i, tok) in tokens.iter().enumerate() {
        if let Ok(n) = tok.parse::<u32>() {
            if n == 0 {
                continue;
            }
            if let Some(next) = tokens.get(i + 1) {
                if next.starts_with("hr") || next.starts_with("hour") {
                    return Some(n.saturating_mul(60));
                }
                if next.starts_with("min") {
                    return Some(n);
                }
            }
        }
    }
    if lower.contains("an hour") || lower.contains("1 hour") {
        return Some(60);
    }
    None
}

fn parse_compact_duration_token(tok: &str) -> Option<u32> {
    if let Some(num) = tok.strip_suffix('m') {
        if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
            let n = num.parse::<u32>().ok()?;
            if (1..=600).contains(&n) {
                return Some(n);
            }
        }
    }
    if let Some(num) = tok.strip_suffix('h') {
        if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit() || c == '.') {
            let h = num.parse::<f32>().ok()?;
            let mins = (h * 60.0).round() as u32;
            if (1..=600).contains(&mins) {
                return Some(mins);
            }
        }
    }
    None
}

fn parse_target_duration_mins(lower: &str, consumed: &mut [bool]) -> Option<u32> {
    if lower.contains("half an hour") || lower.contains("half hour") {
        mark_phrase_consumed(lower, "half an hour", consumed);
        mark_phrase_consumed(lower, "half hour", consumed);
        return Some(30);
    }
    let mut tokens: Vec<(usize, usize, &str)> = Vec::new();
    let mut idx = 0;
    while idx < lower.len() {
        let ch = lower[idx..].chars().next().unwrap();
        if ch.is_alphanumeric() {
            let start = idx;
            while idx < lower.len() {
                let c = lower[idx..].chars().next().unwrap();
                if c.is_alphanumeric() || c == '.' {
                    idx += c.len_utf8();
                } else {
                    break;
                }
            }
            tokens.push((start, idx, &lower[start..idx]));
        } else {
            idx += ch.len_utf8();
        }
    }
    for (i, &(start, end, tok)) in tokens.iter().enumerate() {
        if let Some(mins) = parse_compact_duration_token(tok) {
            for flag in &mut consumed[start..end] {
                *flag = true;
            }
            return Some(mins);
        }
        if tok == "an" || tok == "a" || tok == "one" {
            if let Some(&(n_start, n_end, next)) = tokens.get(i + 1) {
                if next == "hour" || next == "hr" {
                    for flag in &mut consumed[start..end] {
                        *flag = true;
                    }
                    for flag in &mut consumed[n_start..n_end] {
                        *flag = true;
                    }
                    return Some(60);
                }
            }
        }
        if let Ok(n) = tok.parse::<u32>() {
            if n == 0 || n > 600 {
                continue;
            }
            if let Some(&(n_start, n_end, next)) = tokens.get(i + 1) {
                if next.starts_with("min") {
                    for flag in &mut consumed[start..end] {
                        *flag = true;
                    }
                    for flag in &mut consumed[n_start..n_end] {
                        *flag = true;
                    }
                    return Some(n);
                }
                if next.starts_with("hr") || next.starts_with("hour") {
                    for flag in &mut consumed[start..end] {
                        *flag = true;
                    }
                    for flag in &mut consumed[n_start..n_end] {
                        *flag = true;
                    }
                    return Some(n.saturating_mul(60));
                }
            }
        }
    }
    None
}

fn parse_decade_range(lower: &str, consumed: &mut [bool]) -> Option<(u32, u32)> {
    // Check explicit patterns: "1990s", "90s", "90's", "2000s", "2010s", "2020s", "80's", "70s", etc.
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            let digits = &lower[start..i];
            let mut end = i;
            let has_apostrophe_s = lower[i..].starts_with("'s");
            let has_s = lower[i..].starts_with('s');
            if has_apostrophe_s {
                end += 2;
            } else if has_s {
                end += 1;
            }
            let after_ok = lower[end..]
                .chars()
                .next()
                .map(|c| !c.is_alphanumeric())
                .unwrap_or(true);
            let before_ok = lower[..start]
                .chars()
                .next_back()
                .map(|c| !c.is_alphanumeric())
                .unwrap_or(true);

            if before_ok && after_ok && (has_s || has_apostrophe_s) {
                if digits.len() == 2 && digits.ends_with('0') {
                    if let Ok(short) = digits.parse::<u32>() {
                        let base = if short <= 30 { 2000 + short } else { 1900 + short };
                        for flag in &mut consumed[start..end] {
                            *flag = true;
                        }
                        return Some((base, base + 9));
                    }
                } else if digits.len() == 4 && digits.ends_with('0') {
                    if let Ok(base) = digits.parse::<u32>() {
                        if (1920..=2030).contains(&base) {
                            for flag in &mut consumed[start..end] {
                                *flag = true;
                            }
                            return Some((base, base + 9));
                        }
                    }
                }
            }
            i = end.max(i + 1);
        } else {
            i += 1;
        }
    }
    None
}

fn parse_limit(lower: &str, consumed: &mut [bool]) -> Option<usize> {
    let tokens: Vec<(usize, &str)> = lower
        .split_whitespace()
        .scan(0usize, |pos, w| {
            let found = lower[*pos..].find(w).unwrap_or(0) + *pos;
            *pos = found + w.len();
            Some((found, w))
        })
        .collect();

    for (idx, (byte_pos, raw_w)) in tokens.iter().enumerate() {
        let w = raw_w.trim_matches(|c: char| !c.is_alphanumeric());
        if let Ok(n) = w.parse::<usize>() {
            if n == 0 || n > 200 {
                continue;
            }
            if let Some((_, next_raw)) = tokens.get(idx + 1) {
                let next = next_raw.trim_matches(|c: char| !c.is_alphanumeric());
                if matches!(next, "song" | "songs" | "track" | "tracks") {
                    let end = (*byte_pos + raw_w.len()).min(consumed.len());
                    for flag in &mut consumed[*byte_pos..end] {
                        *flag = true;
                    }
                    return Some(n);
                }
            }
        }
    }
    None
}

fn detect_playback_control(lower: &str, rules: &DjRules) -> Option<String> {
    // Only short-circuit as playback control when it's not a playlist/query prompt
    let trimmed = lower.trim().trim_matches(|c: char| c == '.' || c == '!' || c == '?');
    let word_count = trimmed.split_whitespace().count();
    if word_count > 6 {
        return None;
    }
    for rule in &rules.playback_controls {
        for phrase in &rule.phrases {
            if contains_phrase_bounded(trimmed, phrase) {
                // Avoid stealing "play chill lo-fi" as resume control
                if rule.cmd == "play" && word_count > 2 && !trimmed.starts_with("resume") && !trimmed.starts_with("unpause") {
                    continue;
                }
                return Some(rule.cmd.clone());
            }
        }
    }
    None
}

fn detect_action_intent(prompt: &str, lower: &str, rules: &DjRules) -> DjAction {
    if let Some(minutes) = parse_sleep_timer_minutes(lower) {
        return DjAction::SetSleepTimer { minutes };
    }
    if let Some(name) = parse_save_playlist_name(prompt) {
        return DjAction::CreatePlaylist { name };
    }
    if let Some(cmd) = detect_playback_control(lower, rules) {
        return DjAction::PlaybackControl { cmd };
    }
    if contains_phrase_bounded(lower, "queue next") || contains_phrase_bounded(lower, "play next") {
        return DjAction::QueueNext;
    }
    if lower.starts_with("queue ") || contains_phrase_bounded(lower, "add to queue") {
        return DjAction::AddToQueue;
    }
    if lower.starts_with("play ") && !contains_phrase_bounded(lower, "like what's playing") && !contains_phrase_bounded(lower, "like whats playing") {
        return DjAction::PlayNow;
    }
    DjAction::QueryOnly
}

/// Checks whether a matched span lies immediately after a negation/subtract trigger.
fn is_negated_span(lower: &str, phrase: &str, rules: &DjRules) -> bool {
    let mut start = 0;
    while let Some(pos) = lower[start..].find(phrase) {
        let abs_start = start + pos;
        let abs_end = abs_start + phrase.len();
        let before_ok = lower[..abs_start]
            .chars()
            .next_back()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        let after_ok = lower[abs_end..]
            .chars()
            .next()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        if before_ok && after_ok {
            let prefix = &lower[..abs_start];
            let trimmed_prefix = prefix.trim_end();
            for trig in &rules.subtract_triggers {
                let t = trig.trim();
                if let Some(rest) = trimmed_prefix.strip_suffix(t) {
                    let trig_before_ok = rest
                        .chars()
                        .next_back()
                        .map(|c| !c.is_alphanumeric())
                        .unwrap_or(true);
                    if trig_before_ok {
                        return true;
                    }
                }
            }
        }
        start = abs_start + phrase.chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        if start >= lower.len() {
            break;
        }
    }
    false
}

fn sorted_aliases_longest_first<'a>(
    canonical: &'a [String],
    aliases: &'a BTreeMap<String, String>,
) -> Vec<(&'a str, &'a str)> {
    let mut pairs: Vec<(&'a str, &'a str)> = Vec::new();
    for item in canonical {
        pairs.push((item.as_str(), item.as_str()));
    }
    for (k, v) in aliases {
        pairs.push((k.as_str(), v.as_str()));
    }
    pairs.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
    pairs
}

/// Parses a natural-language DJ prompt into a structured `DjQuery`, `DjAction`,
/// any `unrecognized_terms`, and any `used_fallback_chips`.
pub fn parse_natural_prompt(prompt: &str, active_track_key: Option<&str>) -> DjRuleParseResult {
    let rules = load_dj_rules();
    let lower = normalize_prompt_text(prompt);
    let mut query = DjQuery::default();
    let mut used_fallback_chips = Vec::new();
    let mut consumed = vec![false; lower.len()];

    let action = detect_action_intent(prompt, &lower, rules);
    match &action {
        DjAction::SetSleepTimer { .. } | DjAction::PlaybackControl { .. } => {
            return DjRuleParseResult {
                query,
                action,
                unrecognized_terms: Vec::new(),
                used_fallback_chips,
            };
        }
        DjAction::CreatePlaylist { .. } => {
            return DjRuleParseResult {
                query,
                action,
                unrecognized_terms: Vec::new(),
                used_fallback_chips,
            };
        }
        _ => {}
    }

    // 1. Seed similarity ("like what's playing")
    for phrase in &rules.similar_to_active_phrases {
        if mark_phrase_consumed(&lower, phrase, &mut consumed) {
            if let Some(key) = active_track_key {
                query.seed_track_key = Some(key.to_string());
            } else {
                used_fallback_chips.push("no_active_track_for_similarity".to_string());
            }
        }
    }

    // 2. Loudness patterns ("quiet", "not loud", "loud", etc.) before generic mood aliases
    // Check "not loud" first because it contains "loud".
    let mut quiet_matched = false;
    for phrase in &rules.loudness_patterns.quiet_phrases {
        if mark_phrase_consumed(&lower, phrase, &mut consumed) {
            quiet_matched = true;
            query.max_lufs_db = Some(rules.loudness_patterns.quiet_max_lufs_db);
        }
    }
    if !quiet_matched {
        for phrase in &rules.loudness_patterns.loud_phrases {
            if contains_phrase_bounded(&lower, phrase) && !is_negated_span(&lower, phrase, rules) {
                mark_phrase_consumed(&lower, phrase, &mut consumed);
                query.min_lufs_db = Some(rules.loudness_patterns.loud_min_lufs_db);
            }
        }
    }

    // 3. Decade/era ("90's", "1990s", "2000s")
    if let Some((ymin, ymax)) = parse_decade_range(&lower, &mut consumed) {
        query.year_min = Some(ymin);
        query.year_max = Some(ymax);
    }

    // 4. Target duration ("30 mins", "30m", "an hour", "1.5h")
    if let Some(mins) = parse_target_duration_mins(&lower, &mut consumed) {
        query.target_duration_mins = Some(mins);
    }

    // 5. Explicit count limit ("queue 10 songs ...")
    if let Some(lim) = parse_limit(&lower, &mut consumed) {
        query.limit = Some(lim);
    }

    // 6. Vocal types (match longest first, skip if negated like "no vocals" which IS an alias)
    for (phrase, canon) in sorted_aliases_longest_first(&rules.vocal_types, &rules.vocal_aliases) {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            let negated = !phrase.starts_with("no ")
                && !phrase.starts_with("without ")
                && is_negated_span(&lower, phrase, rules);
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            if negated && canon == "vocal" {
                push_unique(&mut query.vocal_types, "instrumental");
            } else if !negated {
                push_unique(&mut query.vocal_types, canon);
            }
        }
    }
    if query.vocal_types.iter().any(|v| v == "instrumental") {
        used_fallback_chips.push("instrumental_title_fallback".to_string());
    }

    // 7. Genres
    for (phrase, canon) in sorted_aliases_longest_first(&rules.genres, &rules.genre_aliases) {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            let negated = is_negated_span(&lower, phrase, rules);
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            if negated {
                push_unique(&mut query.exclude_genres, canon);
            } else {
                push_unique(&mut query.genres, canon);
            }
        }
    }

    // 8. Activities (allow activity keyword even if it also triggered loudness quiet_phrases, e.g. "sleep")
    for (phrase, canon) in sorted_aliases_longest_first(&rules.activities, &rules.activity_aliases)
    {
        if contains_phrase_bounded(&lower, phrase) {
            let negated = is_negated_span(&lower, phrase, rules);
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            if !negated {
                push_unique(&mut query.activities, canon);
                // Auto-exclude versions for sleep/focus/study/coding
                if let Some(excludes) = rules.default_auto_excludes.get(canon) {
                    for ex in excludes {
                        push_unique(&mut query.exclude_versions, ex);
                    }
                }
            }
        }
    }

    // 9. Moods
    for (phrase, canon) in sorted_aliases_longest_first(&rules.moods, &rules.mood_aliases) {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            let negated = is_negated_span(&lower, phrase, rules);
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            if negated {
                push_unique(&mut query.exclude_moods, canon);
            } else {
                push_unique(&mut query.moods, canon);
            }
        }
    }

    // 10. Languages (skip already-consumed tokens so "instrumental" isn't double-matched as a language filter)
    for (phrase, canon) in sorted_aliases_longest_first(&rules.languages, &rules.language_aliases) {
        if phrase.len() < 2 {
            continue;
        }
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            let negated = is_negated_span(&lower, phrase, rules);
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            if negated {
                push_unique(&mut query.exclude_languages, canon);
            } else {
                push_unique(&mut query.languages, canon);
            }
        }
    }

    // 11. Track versions (e.g., "no live", "no sped-up")
    for (phrase, canon) in
        sorted_aliases_longest_first(&rules.track_versions, &rules.version_aliases)
    {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            let negated = is_negated_span(&lower, phrase, rules);
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            if negated {
                push_unique(&mut query.exclude_versions, canon);
            }
        }
    }

    // 12. Open-ended presets (map vibe phrases outside hardset activities to moods/energy/bpm/fts_terms)
    for preset in &rules.open_ended_presets {
        for phrase in &preset.phrases {
            if mark_phrase_consumed(&lower, phrase, &mut consumed) {
                for m in &preset.moods {
                    push_unique(&mut query.moods, m);
                }
                for v in &preset.vocal_types {
                    push_unique(&mut query.vocal_types, v);
                }
                if query.energy_min.is_none() {
                    query.energy_min = preset.energy_min;
                }
                if query.energy_max.is_none() {
                    query.energy_max = preset.energy_max;
                }
                if query.bpm_min.is_none() {
                    query.bpm_min = preset.bpm_min;
                }
                if query.bpm_max.is_none() {
                    query.bpm_max = preset.bpm_max;
                }
                for term in &preset.fts_terms {
                    push_unique(&mut query.fts_terms, term);
                }
            }
        }
    }

    // 13. Deterministic lyric-metric phrases (`track_lyric_metrics`)
    for phrase in ["family friendly", "no explicit", "clean only", "clean", "sfw"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.clean_only = Some(true);
        }
    }
    for phrase in ["fast rap", "fast flow", "rapid vocals", "fast vocals"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.min_vocal_speed = Some(4.5);
            if phrase.contains("rap") {
                push_unique(&mut query.genres, "rap");
            }
        }
    }
    for phrase in ["minimal vocals", "sparse vocals", "few vocals"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.max_vocal_ratio = Some(0.35);
        }
    }
    for phrase in ["no long intro", "immediate vocals", "starts fast", "straight to vocals"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.max_intro_secs = Some(10.0);
        }
    }
    for phrase in ["long intro", "slow intro", "long ambient intro"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.min_intro_secs = Some(20.0);
        }
    }
    for phrase in ["bilingual", "code-switching", "code switching"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.bilingual_only = Some(true);
        }
    }
    for phrase in ["catchy hooks", "repetitive hooks", "big hooks"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.min_hook_repetition = Some(0.45);
        }
    }
    for phrase in ["storytelling", "lyrical", "narrative"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.min_lexical_diversity = Some(0.72);
        }
    }
    for phrase in ["soaring vocals", "sustained vocals"] {
        if has_unconsumed_phrase(&lower, phrase, &consumed) {
            mark_phrase_consumed(&lower, phrase, &mut consumed);
            query.soaring_vocals = Some(true);
        }
    }

    // Collect unrecognized residual words (ignoring stop words & digits).
    let stop_set: HashSet<&str> = rules.stop_words.iter().map(|s| s.as_str()).collect();
    let mut unrecognized_terms = Vec::new();
    let mut idx = 0;
    while idx < lower.len() {
        let ch = lower[idx..].chars().next().unwrap();
        let ch_len = ch.len_utf8();
        if ch.is_alphanumeric() {
            let start = idx;
            while idx < lower.len() {
                let c = lower[idx..].chars().next().unwrap();
                if c.is_alphanumeric() || c == '\'' || c == '-' {
                    idx += c.len_utf8();
                } else {
                    break;
                }
            }
            let any_consumed = consumed[start..idx].iter().any(|&b| b);
            if !any_consumed {
                let token = lower[start..idx].trim_matches(|c: char| !c.is_alphanumeric());
                if token.len() >= 2
                    && !token.chars().all(|c| c.is_ascii_digit())
                    && !stop_set.contains(token)
                {
                    push_unique(&mut unrecognized_terms, token);
                }
            }
        } else {
            idx += ch_len;
        }
    }

    DjRuleParseResult {
        query,
        action,
        unrecognized_terms,
        used_fallback_chips,
    }
}

/// Refines a previous `DjQuery` using a follow-up message:
/// - Handles save/playlist, sleep timer, and playback control actions directly.
/// - Explicit replacement triggers (`"instead"`, `"only"`, `"switch to"`, `"actually"`, ...) replace the previous query.
/// - Subtract triggers (`"no ballads"`) add exclusions and remove conflicting inclusions.
/// - Append triggers (`"also add jpop"`) and duration refinements merge into `prev`.
pub fn refine_query(
    prev: &DjQuery,
    message: &str,
    active_track_key: Option<&str>,
) -> DjRuleParseResult {
    let rules = load_dj_rules();
    let lower = normalize_prompt_text(message);
    let parsed = parse_natural_prompt(message, active_track_key);

    // Save/playlist, sleep timer, and playback controls preserve the previous query.
    match parsed.action {
        DjAction::CreatePlaylist { .. }
        | DjAction::SetSleepTimer { .. }
        | DjAction::PlaybackControl { .. } => {
            return DjRuleParseResult {
                query: prev.clone(),
                action: parsed.action,
                unrecognized_terms: Vec::new(),
                used_fallback_chips: parsed.used_fallback_chips,
            };
        }
        _ => {}
    }

    // Check explicit replacement triggers ("instead", "only", "switch to", "actually", ...).
    let is_replace = rules
        .replace_triggers
        .iter()
        .any(|trig| contains_phrase_bounded(&lower, trig));

    if is_replace {
        return parsed;
    }

    // Detect whether this message is actually a refinement vs. a brand-new standalone query.
    // A message is treated as a refinement if it uses append/subtract triggers, starts with
    // a comparative modifier ("shorter", "longer", "quieter", "louder", "more", "less"),
    // or sets only duration/limit/exclusions without introducing a completely new genre/activity set.
    let has_append_or_subtract = rules
        .append_triggers
        .iter()
        .any(|trig| contains_phrase_bounded(&lower, trig))
        || rules
            .subtract_triggers
            .iter()
            .any(|trig| contains_phrase_bounded(&lower, trig.trim()))
        || matches!(
            lower.split_whitespace().next(),
            Some("shorter" | "longer" | "quieter" | "louder" | "faster" | "slower" | "more" | "less" | "and" | "also" | "plus")
        );

    let delta = &parsed.query;
    let has_only_constraints = delta.genres.is_empty()
        && delta.activities.is_empty()
        && delta.languages.is_empty()
        && delta.seed_track_key.is_none()
        && delta.fts_terms.is_empty()
        && (delta.target_duration_mins.is_some()
            || delta.limit.is_some()
            || !delta.exclude_genres.is_empty()
            || !delta.exclude_moods.is_empty()
            || !delta.exclude_languages.is_empty()
            || !delta.exclude_versions.is_empty()
            || delta.max_lufs_db.is_some()
            || delta.min_lufs_db.is_some()
            || delta.bpm_min.is_some()
            || delta.bpm_max.is_some()
            || delta.energy_min.is_some()
            || delta.energy_max.is_some());

    if !has_append_or_subtract && !has_only_constraints {
        return parsed;
    }

    // Track whether this refinement explicitly appended peer genres (e.g. "also add jpop").
    let appended_genres = has_append_or_subtract && !parsed.query.genres.is_empty();
    let prev_had_genres = !prev.genres.is_empty();

    // Otherwise merge (append/subtract/duration/limit) onto `prev`.
    let mut merged = prev.clone();
    let delta = parsed.query;

    if appended_genres && prev_had_genres {
        merged.genre_match_all = Some(false);
    }

    for g in delta.genres {
        remove_item(&mut merged.exclude_genres, &g);
        push_unique(&mut merged.genres, &g);
    }
    for g in delta.exclude_genres {
        remove_item(&mut merged.genres, &g);
        push_unique(&mut merged.exclude_genres, &g);
    }
    for m in delta.moods {
        remove_item(&mut merged.exclude_moods, &m);
        push_unique(&mut merged.moods, &m);
    }
    for m in delta.exclude_moods {
        remove_item(&mut merged.moods, &m);
        push_unique(&mut merged.exclude_moods, &m);
    }
    for a in delta.activities {
        push_unique(&mut merged.activities, &a);
    }
    for l in delta.languages {
        remove_item(&mut merged.exclude_languages, &l);
        push_unique(&mut merged.languages, &l);
    }
    for l in delta.exclude_languages {
        remove_item(&mut merged.languages, &l);
        push_unique(&mut merged.exclude_languages, &l);
    }
    for v in delta.vocal_types {
        push_unique(&mut merged.vocal_types, &v);
    }
    for ex in delta.exclude_versions {
        push_unique(&mut merged.exclude_versions, &ex);
    }
    for f in delta.fts_terms {
        push_unique(&mut merged.fts_terms, &f);
    }
    if delta.bpm_min.is_some() {
        merged.bpm_min = delta.bpm_min;
    }
    if delta.bpm_max.is_some() {
        merged.bpm_max = delta.bpm_max;
    }
    if delta.energy_min.is_some() {
        merged.energy_min = delta.energy_min;
    }
    if delta.energy_max.is_some() {
        merged.energy_max = delta.energy_max;
    }
    if delta.max_lufs_db.is_some() {
        merged.max_lufs_db = delta.max_lufs_db;
    }
    if delta.min_lufs_db.is_some() {
        merged.min_lufs_db = delta.min_lufs_db;
    }
    if delta.year_min.is_some() {
        merged.year_min = delta.year_min;
    }
    if delta.year_max.is_some() {
        merged.year_max = delta.year_max;
    }
    if delta.seed_track_key.is_some() {
        merged.seed_track_key = delta.seed_track_key;
    }
    if delta.target_duration_mins.is_some() {
        merged.target_duration_mins = delta.target_duration_mins;
    }
    if delta.sort_by.is_some() {
        merged.sort_by = delta.sort_by;
    }
    if delta.limit.is_some() {
        merged.limit = delta.limit;
    }
    if delta.clean_only.is_some() {
        merged.clean_only = delta.clean_only;
    }
    if delta.min_vocal_speed.is_some() {
        merged.min_vocal_speed = delta.min_vocal_speed;
    }
    if delta.max_vocal_speed.is_some() {
        merged.max_vocal_speed = delta.max_vocal_speed;
    }
    if delta.max_vocal_ratio.is_some() {
        merged.max_vocal_ratio = delta.max_vocal_ratio;
    }
    if delta.min_vocal_ratio.is_some() {
        merged.min_vocal_ratio = delta.min_vocal_ratio;
    }
    if delta.max_intro_secs.is_some() {
        merged.max_intro_secs = delta.max_intro_secs;
    }
    if delta.min_intro_secs.is_some() {
        merged.min_intro_secs = delta.min_intro_secs;
    }
    if delta.min_hook_repetition.is_some() {
        merged.min_hook_repetition = delta.min_hook_repetition;
    }
    if delta.min_lexical_diversity.is_some() {
        merged.min_lexical_diversity = delta.min_lexical_diversity;
    }
    if delta.bilingual_only.is_some() {
        merged.bilingual_only = delta.bilingual_only;
    }
    if delta.soaring_vocals.is_some() {
        merged.soaring_vocals = delta.soaring_vocals;
    }

    DjRuleParseResult {
        query: merged,
        action: parsed.action,
        unrecognized_terms: parsed.unrecognized_terms,
        used_fallback_chips: parsed.used_fallback_chips,
    }
}

struct DbTrackRow {
    id: String,
    title: String,
    artist: String,
    album: String,
    duration_secs: f64,
    genre: Option<String>,
    year: Option<u32>,
    bpm: Option<u32>,
    key_sig: Option<String>,
    replay_gain_db: Option<f32>,
    track_key: String,
}

fn title_looks_instrumental(title: &str) -> bool {
    let lower = title.to_lowercase();
    for marker in [
        "(inst",
        "[inst",
        "inst.",
        "instrumental",
        "minus one",
        "karaoke",
        "off vocal",
        "ver. inst",
        "ver inst",
    ] {
        if lower.contains(marker) {
            return true;
        }
    }
    lower
        .split(|c: char| !c.is_alphanumeric())
        .any(|tok| tok == "inst")
}

fn title_looks_version(title: &str, version: &str) -> bool {
    let lower = title.to_lowercase();
    match version {
        "live" => lower.contains("(live") || lower.contains("[live") || lower.contains("live ver") || lower.contains("live at"),
        "sped-up" => lower.contains("sped up") || lower.contains("sped-up") || lower.contains("speed up") || lower.contains("nightcore"),
        "slowed" => lower.contains("slowed") || lower.contains("reverb"),
        "remix" => lower.contains("remix"),
        "acoustic" => lower.contains("acoustic") || lower.contains("unplugged"),
        "cover" => lower.contains("cover"),
        _ => false,
    }
}

fn normalize_dedup_key(artist: &str, title: &str) -> String {
    let a: String = artist.nfc().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let t: String = title.nfc().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    format!("{}|{}", a, t)
}

fn score_and_filter(
    tracks: &[DbTrackRow],
    curated_map: &HashMap<String, CuratedTrackTags>,
    lyric_metrics_map: &HashMap<String, TrackLyricMetrics>,
    fts_hits: &HashSet<String>,
    seed_bpm: Option<u32>,
    seed_camelot: Option<(u8, char)>,
    query: &DjQuery,
    fallback_notes: &mut Vec<String>,
) -> Vec<DjTrackMatch> {
    let mut matches = Vec::new();
    let want_instrumental = query.vocal_types.iter().any(|v| v == "instrumental");
    let mut used_title_inst_fallback = false;

    for t in tracks {
        let curated = lookup_curated_tags_in_map(curated_map, &t.track_key);
        let lmetrics = lookup_lyric_metrics_in_map(lyric_metrics_map, &t.track_key);
        let eff_bpm = curated.and_then(|c| c.corrected_bpm).or(t.bpm);
        let eff_key = curated
            .and_then(|c| c.corrected_key.as_deref())
            .or(t.key_sig.as_deref());
        let integrated_lufs = t.replay_gain_db.map(replay_gain_to_lufs);

        // Exclude seed track itself
        if let Some(seed_key) = query.seed_track_key.as_deref() {
            if t.track_key == seed_key {
                continue;
            }
        }

        // Loudness bounds (ReplayGain inversion: integrated_lufs <= max_lufs_db <=> replay_gain_db >= -18.0 - max_lufs_db)
        if let Some(max_lufs) = query.max_lufs_db {
            let min_rg = max_lufs_to_min_replay_gain(max_lufs);
            match t.replay_gain_db {
                Some(rg) if rg + 0.001 >= min_rg => {}
                _ => continue,
            }
        }
        if let Some(min_lufs) = query.min_lufs_db {
            let max_rg = min_lufs_to_max_replay_gain(min_lufs);
            match t.replay_gain_db {
                Some(rg) if rg - 0.001 <= max_rg => {}
                _ => continue,
            }
        }

        // Year bounds
        if let Some(ymin) = query.year_min {
            match t.year {
                Some(y) if y >= ymin => {}
                _ => continue,
            }
        }
        if let Some(ymax) = query.year_max {
            match t.year {
                Some(y) if y <= ymax => {}
                _ => continue,
            }
        }

        // BPM bounds (handle double-time FFT BPM on calm/low-energy tracks when filtering bpm_max)
        let eff_energy = curated.and_then(|c| c.energy);
        if let Some(bmin) = query.bpm_min {
            match eff_bpm {
                Some(b) if b >= bmin => {}
                _ => continue,
            }
        }
        if let Some(bmax) = query.bpm_max {
            let bpm_matches = match eff_bpm {
                Some(b) if b <= bmax => true,
                Some(b) if b >= 120 && eff_energy.is_some_and(|e| e <= 6) => {
                    (b as f32 / 2.0) <= bmax as f32
                }
                _ => false,
            };
            if !bpm_matches {
                continue;
            }
        }

        // Energy bounds
        if let Some(emin) = query.energy_min {
            if let Some(e) = curated.and_then(|c| c.energy) {
                if e < emin {
                    continue;
                }
            }
        }
        if let Some(emax) = query.energy_max {
            if let Some(e) = curated.and_then(|c| c.energy) {
                if e > emax {
                    continue;
                }
            }
        }

        // Excluded versions (check curated track_version AND title heuristics)
        if !query.exclude_versions.is_empty() {
            let excluded_by_tag = curated
                .and_then(|c| c.track_version.as_deref())
                .map(|v| query.exclude_versions.iter().any(|ex| ex == v))
                .unwrap_or(false);
            let excluded_by_title = query
                .exclude_versions
                .iter()
                .any(|ex| title_looks_version(&t.title, ex));
            if excluded_by_tag || excluded_by_title {
                continue;
            }
        }

        // Genres (AND when genre_match_all is enabled/default for multi-genre single prompts; OR when appended)
        let track_genres_lower: Vec<String> = {
            let mut v = Vec::new();
            if let Some(c) = curated {
                for g in &c.genres {
                    v.push(g.to_lowercase());
                }
            }
            if let Some(g) = t.genre.as_deref() {
                for part in g.split(&[',', '/', ';'][..]) {
                    let norm = part.trim().to_lowercase();
                    if !norm.is_empty() && !v.contains(&norm) {
                        v.push(norm);
                    }
                }
            }
            v
        };
        if !query.exclude_genres.is_empty()
            && track_genres_lower
                .iter()
                .any(|g| query.exclude_genres.iter().any(|ex| g.contains(ex)))
        {
            continue;
        }
        let matched_genre_count = if !query.genres.is_empty() {
            let count = query
                .genres
                .iter()
                .filter(|inc| {
                    track_genres_lower
                        .iter()
                        .any(|g| g == *inc || g.contains(inc.as_str()))
                })
                .count();
            let require_all = query.genre_match_all.unwrap_or(query.genres.len() > 1);
            if require_all && count < query.genres.len() {
                continue;
            }
            if !require_all && count == 0 {
                continue;
            }
            count
        } else {
            0
        };

        // Moods
        if !query.exclude_moods.is_empty() {
            if let Some(c) = curated {
                if c.moods.iter().any(|m| query.exclude_moods.contains(m)) {
                    continue;
                }
            }
        }
        if !query.moods.is_empty() {
            let require_all_moods = query.mood_match_all.unwrap_or(false);
            let has_mood = curated
                .map(|c| {
                    if require_all_moods {
                        query.moods.iter().all(|m| c.moods.contains(m))
                    } else {
                        c.moods.iter().any(|m| query.moods.contains(m))
                    }
                })
                .unwrap_or(false);
            if !has_mood {
                continue;
            }
        }

        // Activities
        if !query.activities.is_empty() {
            let has_act = curated
                .map(|c| c.activities.iter().any(|a| query.activities.contains(a)))
                .unwrap_or(false);
            if !has_act {
                continue;
            }
        }

        // Languages
        if !query.exclude_languages.is_empty() {
            if let Some(lang) = curated.and_then(|c| c.language.as_deref()) {
                if query.exclude_languages.iter().any(|ex| ex == lang) {
                    continue;
                }
            }
        }
        if !query.languages.is_empty() {
            let require_all_langs = query.lang_match_all.unwrap_or(false);
            let has_lang = if require_all_langs && query.languages.len() > 1 {
                // Bilingual / multi-language AND: check lyric script ratios when available.
                lmetrics
                    .map(|lm| {
                        query.languages.iter().all(|req| match req.as_str() {
                            "ko" => lm.hangul_ratio >= 0.08,
                            "en" | "es" | "fr" => lm.latin_ratio >= 0.08,
                            "ja" => lm.kana_ratio >= 0.05,
                            "zh" => lm.han_ratio >= 0.08 && lm.kana_ratio < 0.05,
                            other => curated
                                .and_then(|c| c.language.as_deref())
                                .is_some_and(|l| l == other),
                        })
                    })
                    .unwrap_or(false)
            } else {
                curated
                    .and_then(|c| c.language.as_deref())
                    .map(|l| query.languages.iter().any(|inc| inc == l))
                    .unwrap_or(false)
            };
            if !has_lang {
                continue;
            }
        }

        // Vocal type (with title-regex fallback for uncurated instrumental tracks)
        if !query.vocal_types.is_empty() {
            let matched_curated = curated
                .and_then(|c| c.vocal_type.as_deref())
                .map(|v| query.vocal_types.iter().any(|inc| inc == v))
                .unwrap_or(false);
            let matched_title_fallback =
                !matched_curated && want_instrumental && curated.is_none() && title_looks_instrumental(&t.title);
            if matched_title_fallback {
                used_title_inst_fallback = true;
            }
            if !matched_curated && !matched_title_fallback {
                continue;
            }
        }

        // Deterministic lyric-metric filters (from `track_lyric_metrics`)
        if query.clean_only == Some(true) {
            match lmetrics.map(|m| m.explicit_status) {
                Some(ExplicitStatus::NoMatch | ExplicitStatus::Mild) => {}
                _ => continue,
            }
        }
        if let Some(min_spd) = query.min_vocal_speed {
            let speed = lmetrics.and_then(|m| m.units_per_sec_p90.or(m.units_per_sec_median));
            match speed {
                Some(s) if s >= min_spd => {}
                _ => continue,
            }
        }
        if let Some(max_spd) = query.max_vocal_speed {
            let speed = lmetrics.and_then(|m| m.units_per_sec_median);
            match speed {
                Some(s) if s <= max_spd => {}
                _ => continue,
            }
        }
        if let Some(max_vr) = query.max_vocal_ratio {
            match lmetrics.and_then(|m| m.vocal_ratio) {
                Some(vr) if vr <= max_vr => {}
                _ => continue,
            }
        }
        if let Some(min_vr) = query.min_vocal_ratio {
            match lmetrics.and_then(|m| m.vocal_ratio) {
                Some(vr) if vr >= min_vr => {}
                _ => continue,
            }
        }
        if let Some(max_intro) = query.max_intro_secs {
            match lmetrics.and_then(|m| m.intro_vocal_onset_secs) {
                Some(sec) if sec <= max_intro => {}
                _ => continue,
            }
        }
        if let Some(min_intro) = query.min_intro_secs {
            match lmetrics.and_then(|m| m.intro_vocal_onset_secs) {
                Some(sec) if sec >= min_intro => {}
                _ => continue,
            }
        }
        if let Some(min_rep) = query.min_hook_repetition {
            match lmetrics.and_then(|m| m.repetition_ratio) {
                Some(r) if r >= min_rep => {}
                _ => continue,
            }
        }
        if let Some(min_mattr) = query.min_lexical_diversity {
            match lmetrics.and_then(|m| m.lexical_diversity_mattr) {
                Some(d) if d >= min_mattr => {}
                _ => continue,
            }
        }
        if query.bilingual_only == Some(true) {
            match lmetrics.map(|m| m.code_switch_rate) {
                Some(r) if r >= 0.15 => {}
                _ => continue,
            }
        }
        if query.soaring_vocals == Some(true) {
            match lmetrics.and_then(|m| m.held_unit_ratio) {
                Some(r) if r >= 0.15 => {}
                _ => continue,
            }
        }

        // Seed track harmonic + ±15% BPM filter
        let mut score = 1.0f32 + (matched_genre_count as f32) * 10.0;
        let mut match_reasons = Vec::new();
        if query.clean_only == Some(true) {
            match_reasons.push("clean lyrics".to_string());
        }
        if query.min_vocal_speed.is_some() {
            match_reasons.push("fast flow".to_string());
        }
        if query.max_vocal_ratio.is_some() {
            match_reasons.push("minimal vocals".to_string());
        }
        if query.max_intro_secs.is_some() {
            match_reasons.push("immediate vocals".to_string());
        }
        if query.bilingual_only == Some(true) {
            match_reasons.push("bilingual".to_string());
        }
        if query.soaring_vocals == Some(true) {
            match_reasons.push("soaring vocals".to_string());
        }

        if query.seed_track_key.is_some() {
            let bpm_ok = match (seed_bpm, eff_bpm) {
                (Some(sb), Some(cb)) if sb > 0 => {
                    let ratio = cb as f32 / sb as f32;
                    (0.85..=1.15).contains(&ratio)
                }
                _ => true,
            };
            let key_ok = match (seed_camelot, eff_key.and_then(key_to_camelot)) {
                (Some(sc), Some(cc)) => camelot_compatible(sc, cc),
                _ => true,
            };
            if !bpm_ok || !key_ok {
                continue;
            }
            if seed_camelot.is_some() && eff_key.and_then(key_to_camelot).is_some() {
                score += 2.0;
                match_reasons.push("harmonic key match".to_string());
            }
            if let (Some(sb), Some(cb)) = (seed_bpm, eff_bpm) {
                let diff = (cb as f32 - sb as f32).abs() / (sb.max(1) as f32);
                score += (1.0 - diff).max(0.0) * 1.5;
                match_reasons.push("similar BPM".to_string());
            }
        }

        if !query.fts_terms.is_empty() && fts_hits.contains(&t.track_key) {
            score += 2.0;
            match_reasons.push("vibe/text match".to_string());
        }
        if !query.genres.is_empty() {
            score += 1.0;
            match_reasons.push("genre match".to_string());
        }
        if !query.moods.is_empty() {
            score += 1.0;
            match_reasons.push("mood match".to_string());
        }
        if !query.activities.is_empty() {
            score += 1.0;
            match_reasons.push("activity match".to_string());
        }
        if query.max_lufs_db.is_some() {
            if let Some(lufs) = integrated_lufs {
                score += ((-lufs - 15.0) * 0.1).clamp(0.0, 1.0);
                match_reasons.push("quiet loudness".to_string());
            }
        }
        if want_instrumental && curated.is_none() && title_looks_instrumental(&t.title) {
            match_reasons.push("instrumental title fallback".to_string());
        }

        matches.push(DjTrackMatch {
            track_key: t.track_key.clone(),
            id: t.id.clone(),
            title: t.title.clone(),
            artist: t.artist.clone(),
            album: t.album.clone(),
            duration_secs: t.duration_secs,
            bpm: eff_bpm,
            key_sig: eff_key.map(|s| s.to_string()),
            integrated_lufs,
            score,
            match_reasons,
        });
    }

    if used_title_inst_fallback {
        let note = "Used title-based instrumental fallback for uncurated tracks".to_string();
        if !fallback_notes.contains(&note) {
            fallback_notes.push(note);
        }
    }

    // Sort by score descending, then deterministic title/artist order.
    match query.sort_by.as_deref() {
        Some("bpm_asc") => matches.sort_by(|a, b| a.bpm.cmp(&b.bpm).then_with(|| a.title.cmp(&b.title))),
        Some("bpm_desc") => matches.sort_by(|a, b| b.bpm.cmp(&a.bpm).then_with(|| a.title.cmp(&b.title))),
        Some("lufs_asc") => matches.sort_by(|a, b| {
            a.integrated_lufs
                .unwrap_or(0.0)
                .partial_cmp(&b.integrated_lufs.unwrap_or(0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
        }),
        _ => matches.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.artist.cmp(&b.artist))
                .then_with(|| a.title.cmp(&b.title))
        }),
    }

    // Duplicate-recording deduplication using normalized NFC artist|title (keep highest scored).
    let mut seen_dedup = HashSet::new();
    matches.retain(|m| seen_dedup.insert(normalize_dedup_key(&m.artist, &m.title)));

    matches
}

/// Executes a structured `DjQuery` against `library.db` (FTS5 + curated tags + ReplayGain +
/// Camelot wheel/BPM similarity + duplicate deduplication + graceful constraint relaxation).
pub fn execute_dj_query(app_data_path: &Path, query: &DjQuery) -> Result<DjQueryResult, String> {
    let all_curated = load_all_curated_tags(app_data_path)?;
    let curated_map: HashMap<String, CuratedTrackTags> = all_curated
        .into_iter()
        .map(|c| (c.track_key.clone(), c))
        .collect();
    let lyric_metrics_map = load_all_lyric_metrics(app_data_path).unwrap_or_default();

    let (tracks, fts_hits) = with_connection(app_data_path, |conn| {
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, title, artist, album, duration_secs, genre, year, bpm, key_sig, replay_gain_db
                 FROM tracks
                 ORDER BY position ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let title: String = r.get(1)?;
                let artist: String = r.get(2)?;
                let dur: f64 = r.get(4)?;
                let track_key = compute_track_key(&artist, &title, dur);
                Ok(DbTrackRow {
                    id: r.get(0)?,
                    title,
                    artist,
                    album: r.get(3)?,
                    duration_secs: dur,
                    genre: r.get(5)?,
                    year: r.get::<_, Option<i64>>(6)?.map(|v| v as u32),
                    bpm: r.get::<_, Option<i64>>(7)?.map(|v| v as u32),
                    key_sig: r.get(8)?,
                    replay_gain_db: r.get::<_, Option<f64>>(9)?.map(|v| v as f32),
                    track_key,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }

        let mut hits = HashSet::new();
        if let Some(fts_q) = sanitize_fts_query(&query.fts_terms) {
            if let Ok(mut fts_stmt) =
                conn.prepare("SELECT track_key FROM tracks_fts WHERE tracks_fts MATCH ?1")
            {
                if let Ok(fts_rows) = fts_stmt.query_map([&fts_q], |r| r.get::<_, String>(0)) {
                    for r in fts_rows.flatten() {
                        hits.insert(r);
                    }
                }
            }
        }

        Ok((list, hits))
    })?;

    // Resolve seed track BPM & Camelot key if present.
    let (seed_bpm, seed_camelot) = if let Some(seed_key) = query.seed_track_key.as_deref() {
        let found = tracks.iter().find(|t| t.track_key == seed_key);
        let curated = lookup_curated_tags_in_map(&curated_map, seed_key);
        let bpm = curated
            .and_then(|c| c.corrected_bpm)
            .or_else(|| found.and_then(|t| t.bpm));
        let key = curated
            .and_then(|c| c.corrected_key.as_deref())
            .or_else(|| found.and_then(|t| t.key_sig.as_deref()))
            .and_then(key_to_camelot);
        (bpm, key)
    } else {
        (None, None)
    };

    let mut applied_query = query.clone();
    let mut relaxed_filters = Vec::new();
    let mut fallback_notes = Vec::new();

    let mut matches = score_and_filter(
        &tracks,
        &curated_map,
        &lyric_metrics_map,
        &fts_hits,
        seed_bpm,
        seed_camelot,
        &applied_query,
        &mut fallback_notes,
    );

    // Graceful constraint relaxation order when 0 tracks match strict filters.
    if matches.is_empty() && !applied_query.fts_terms.is_empty() {
        applied_query.fts_terms.clear();
        relaxed_filters.push("fts_terms".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }
    if matches.is_empty() && !applied_query.activities.is_empty() {
        applied_query.activities.clear();
        relaxed_filters.push("activities".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }
    // Note: Never silently relax `clean_only = Some(true)` for safety.
    if matches.is_empty()
        && (applied_query.min_vocal_speed.is_some()
            || applied_query.max_vocal_speed.is_some()
            || applied_query.max_vocal_ratio.is_some()
            || applied_query.min_vocal_ratio.is_some()
            || applied_query.max_intro_secs.is_some()
            || applied_query.min_intro_secs.is_some()
            || applied_query.min_hook_repetition.is_some()
            || applied_query.min_lexical_diversity.is_some()
            || applied_query.bilingual_only.is_some()
            || applied_query.soaring_vocals.is_some())
    {
        applied_query.min_vocal_speed = None;
        applied_query.max_vocal_speed = None;
        applied_query.max_vocal_ratio = None;
        applied_query.min_vocal_ratio = None;
        applied_query.max_intro_secs = None;
        applied_query.min_intro_secs = None;
        applied_query.min_hook_repetition = None;
        applied_query.min_lexical_diversity = None;
        applied_query.bilingual_only = None;
        applied_query.soaring_vocals = None;
        relaxed_filters.push("lyric_metrics".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }
    if matches.is_empty() && (applied_query.bpm_min.is_some() || applied_query.bpm_max.is_some()) {
        applied_query.bpm_min = None;
        applied_query.bpm_max = None;
        relaxed_filters.push("bpm".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }
    if matches.is_empty() && (applied_query.energy_min.is_some() || applied_query.energy_max.is_some()) {
        applied_query.energy_min = None;
        applied_query.energy_max = None;
        relaxed_filters.push("energy".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }
    if matches.is_empty() && !applied_query.moods.is_empty() {
        applied_query.moods.clear();
        relaxed_filters.push("moods".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }
    if matches.is_empty() && (applied_query.max_lufs_db.is_some() || applied_query.min_lufs_db.is_some()) {
        applied_query.max_lufs_db = None;
        applied_query.min_lufs_db = None;
        relaxed_filters.push("loudness".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }
    if matches.is_empty() && (applied_query.year_min.is_some() || applied_query.year_max.is_some()) {
        applied_query.year_min = None;
        applied_query.year_max = None;
        relaxed_filters.push("year".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }
    if matches.is_empty()
        && applied_query.genres.len() > 1
        && applied_query.genre_match_all.unwrap_or(true)
    {
        applied_query.genre_match_all = Some(false);
        relaxed_filters.push("genre (partial match)".to_string());
        matches = score_and_filter(
            &tracks,
            &curated_map,
            &lyric_metrics_map,
            &fts_hits,
            seed_bpm,
            seed_camelot,
            &applied_query,
            &mut fallback_notes,
        );
    }

    let total_matched = matches.len();

    // Trim to target_duration_mins if requested.
    if let Some(target_mins) = query.target_duration_mins {
        let target_secs = (target_mins as f64) * 60.0;
        let mut total_secs = 0.0;
        let mut selected = Vec::new();
        for m in matches {
            if !selected.is_empty() && total_secs + m.duration_secs > target_secs * 1.15 {
                continue;
            }
            total_secs += m.duration_secs;
            selected.push(m);
            if total_secs >= target_secs {
                break;
            }
        }
        matches = selected;
    }

    // Apply explicit limit (default 50, cap raised to 5000 so "Save all" works on large libraries).
    let limit = query.limit.unwrap_or(50).min(5000);
    if matches.len() > limit {
        matches.truncate(limit);
    }

    Ok(DjQueryResult {
        tracks: matches,
        total_matched,
        relaxed_filters,
        applied_query,
        fallback_notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library_db::{save_all_tracks, upsert_curated_tags, CuratedTrackTags};
    use crate::metadata::TrackMetadata;
    use std::time::{SystemTime, UNIX_EPOCH};

    const GOLDEN_TESTS_JSON: &str = include_str!("../assets/dj_golden_tests.json");

    #[derive(Debug, Deserialize)]
    struct GoldenTurn {
        message: String,
        #[serde(default)]
        expect_action: Option<String>,
        #[serde(default)]
        expect_playlist_name: Option<String>,
        #[serde(default)]
        expect_genres: Vec<String>,
        #[serde(default)]
        expect_not_genres: Vec<String>,
        #[serde(default)]
        expect_exclude_genres: Vec<String>,
        #[serde(default)]
        expect_moods: Vec<String>,
        #[serde(default)]
        expect_activities: Vec<String>,
        #[serde(default)]
        expect_target_duration_mins: Option<u32>,
    }

    #[derive(Debug, Deserialize)]
    struct GoldenCase {
        name: String,
        prompt: String,
        #[serde(default)]
        active_track_key: Option<String>,
        #[serde(default)]
        expect_action: Option<String>,
        #[serde(default)]
        expect_genres: Vec<String>,
        #[serde(default)]
        expect_exclude_genres: Vec<String>,
        #[serde(default)]
        expect_moods: Vec<String>,
        #[serde(default)]
        expect_activities: Vec<String>,
        #[serde(default)]
        expect_vocal_types: Vec<String>,
        #[serde(default)]
        expect_exclude_versions: Vec<String>,
        #[serde(default)]
        expect_max_lufs_db: Option<f32>,
        #[serde(default)]
        expect_year_min: Option<u32>,
        #[serde(default)]
        expect_year_max: Option<u32>,
        #[serde(default)]
        expect_limit: Option<usize>,
        #[serde(default)]
        expect_seed_track_key: Option<String>,
        #[serde(default)]
        expect_sleep_minutes: Option<u32>,
        #[serde(default)]
        expect_playback_cmd: Option<String>,
        #[serde(default)]
        expect_playlist_name: Option<String>,
        #[serde(default)]
        expect_unrecognized_empty: Option<bool>,
        #[serde(default)]
        turns: Vec<GoldenTurn>,
    }

    fn action_kind(action: &DjAction) -> &'static str {
        match action {
            DjAction::PlayNow => "play_now",
            DjAction::QueueNext => "queue_next",
            DjAction::AddToQueue => "add_to_queue",
            DjAction::CreatePlaylist { .. } => "create_playlist",
            DjAction::SetSleepTimer { .. } => "set_sleep_timer",
            DjAction::PlaybackControl { .. } => "playback_control",
            DjAction::QueryOnly => "query_only",
        }
    }

    #[test]
    fn golden_tests_all_pass() {
        let cases: Vec<GoldenCase> =
            serde_json::from_str(GOLDEN_TESTS_JSON).expect("golden tests JSON must be valid");
        assert!(cases.len() >= 10);

        for case in cases {
            let mut state =
                parse_natural_prompt(&case.prompt, case.active_track_key.as_deref());

            if let Some(exp_act) = case.expect_action.as_deref() {
                assert_eq!(
                    action_kind(&state.action),
                    exp_act,
                    "case '{}' action mismatch",
                    case.name
                );
            }
            for g in &case.expect_genres {
                assert!(
                    state.query.genres.contains(g),
                    "case '{}' missing genre '{}' in {:?}",
                    case.name,
                    g,
                    state.query.genres
                );
            }
            for g in &case.expect_exclude_genres {
                assert!(
                    state.query.exclude_genres.contains(g),
                    "case '{}' missing exclude_genre '{}' in {:?}",
                    case.name,
                    g,
                    state.query.exclude_genres
                );
            }
            for m in &case.expect_moods {
                assert!(
                    state.query.moods.contains(m),
                    "case '{}' missing mood '{}' in {:?}",
                    case.name,
                    m,
                    state.query.moods
                );
            }
            for a in &case.expect_activities {
                assert!(
                    state.query.activities.contains(a),
                    "case '{}' missing activity '{}' in {:?}",
                    case.name,
                    a,
                    state.query.activities
                );
            }
            for v in &case.expect_vocal_types {
                assert!(
                    state.query.vocal_types.contains(v),
                    "case '{}' missing vocal_type '{}' in {:?}",
                    case.name,
                    v,
                    state.query.vocal_types
                );
            }
            for ev in &case.expect_exclude_versions {
                assert!(
                    state.query.exclude_versions.contains(ev),
                    "case '{}' missing exclude_version '{}' in {:?}",
                    case.name,
                    ev,
                    state.query.exclude_versions
                );
            }
            if let Some(max_lufs) = case.expect_max_lufs_db {
                assert_eq!(state.query.max_lufs_db, Some(max_lufs), "case '{}'", case.name);
            }
            if let Some(ymin) = case.expect_year_min {
                assert_eq!(state.query.year_min, Some(ymin), "case '{}'", case.name);
            }
            if let Some(ymax) = case.expect_year_max {
                assert_eq!(state.query.year_max, Some(ymax), "case '{}'", case.name);
            }
            if let Some(lim) = case.expect_limit {
                assert_eq!(state.query.limit, Some(lim), "case '{}'", case.name);
            }
            if let Some(seed) = case.expect_seed_track_key.as_deref() {
                assert_eq!(state.query.seed_track_key.as_deref(), Some(seed), "case '{}'", case.name);
            }
            if let Some(mins) = case.expect_sleep_minutes {
                assert_eq!(state.action, DjAction::SetSleepTimer { minutes: mins }, "case '{}'", case.name);
            }
            if let Some(cmd) = case.expect_playback_cmd.as_deref() {
                assert_eq!(state.action, DjAction::PlaybackControl { cmd: cmd.to_string() }, "case '{}'", case.name);
            }
            if let Some(name) = case.expect_playlist_name.as_deref() {
                assert_eq!(state.action, DjAction::CreatePlaylist { name: name.to_string() }, "case '{}'", case.name);
            }
            if case.expect_unrecognized_empty == Some(true) {
                assert!(
                    state.unrecognized_terms.is_empty(),
                    "case '{}' unexpected unrecognized_terms: {:?}",
                    case.name,
                    state.unrecognized_terms
                );
            }

            for (idx, turn) in case.turns.iter().enumerate() {
                state = refine_query(&state.query, &turn.message, case.active_track_key.as_deref());
                if let Some(exp_act) = turn.expect_action.as_deref() {
                    assert_eq!(action_kind(&state.action), exp_act, "case '{}' turn {}", case.name, idx);
                }
                if let Some(name) = turn.expect_playlist_name.as_deref() {
                    assert_eq!(
                        state.action,
                        DjAction::CreatePlaylist { name: name.to_string() },
                        "case '{}' turn {}",
                        case.name,
                        idx
                    );
                }
                for g in &turn.expect_genres {
                    assert!(
                        state.query.genres.contains(g),
                        "case '{}' turn {} missing genre '{}' in {:?}",
                        case.name,
                        idx,
                        g,
                        state.query.genres
                    );
                }
                for ng in &turn.expect_not_genres {
                    assert!(
                        !state.query.genres.contains(ng),
                        "case '{}' turn {} should NOT contain genre '{}' in {:?}",
                        case.name,
                        idx,
                        ng,
                        state.query.genres
                    );
                }
                for eg in &turn.expect_exclude_genres {
                    assert!(
                        state.query.exclude_genres.contains(eg),
                        "case '{}' turn {} missing exclude_genre '{}' in {:?}",
                        case.name,
                        idx,
                        eg,
                        state.query.exclude_genres
                    );
                }
                for m in &turn.expect_moods {
                    assert!(
                        state.query.moods.contains(m),
                        "case '{}' turn {} missing mood '{}' in {:?}",
                        case.name,
                        idx,
                        m,
                        state.query.moods
                    );
                }
                for a in &turn.expect_activities {
                    assert!(
                        state.query.activities.contains(a),
                        "case '{}' turn {} missing activity '{}' in {:?}",
                        case.name,
                        idx,
                        a,
                        state.query.activities
                    );
                }
                if let Some(dur) = turn.expect_target_duration_mins {
                    assert_eq!(state.query.target_duration_mins, Some(dur), "case '{}' turn {}", case.name, idx);
                }
            }
        }
    }

    #[test]
    fn replay_gain_inversion_and_fts5_sanitization() {
        // integrated_lufs = -18.0 - replay_gain_db
        // max_lufs_db = -15.0 => replay_gain_db >= -3.0
        assert!((max_lufs_to_min_replay_gain(-15.0) - (-3.0)).abs() < 0.001);
        assert!((min_lufs_to_max_replay_gain(-10.0) - (-8.0)).abs() < 0.001);

        let sanitized = sanitize_fts_query(&[
            "k-pop".into(),
            "\"night\" AND DROP".into(),
            "   ".into(),
            "!!!".into(),
        ])
        .unwrap();
        assert_eq!(sanitized, "\"k-pop\" OR \"night\"\" AND DROP\"");
        assert!(sanitize_fts_query(&["...".into(), "   ".into()]).is_none());
    }

    #[test]
    fn camelot_wheel_adjacency() {
        assert_eq!(key_to_camelot("Am"), Some((8, 'A')));
        assert_eq!(key_to_camelot("C"), Some((8, 'B')));
        assert_eq!(key_to_camelot("F#m"), Some((11, 'A')));
        assert_eq!(key_to_camelot("C#m"), Some((12, 'A')));
        assert_eq!(key_to_camelot("G#m"), Some((1, 'A')));
        assert!(camelot_compatible((8, 'A'), (8, 'B'))); // relative major/minor
        assert!(camelot_compatible((12, 'A'), (1, 'A'))); // wrap 12 <-> 1
        assert!(camelot_compatible((8, 'A'), (7, 'A')));
        assert!(!camelot_compatible((8, 'A'), (3, 'A')));
        assert!(!camelot_compatible((8, 'A'), (7, 'B')));
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("prism_dj_engine_{}_{}", name, nanos));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn mk_track(id: &str, artist: &str, title: &str, dur: f64, rg: Option<f32>, bpm: Option<u32>, key: Option<&str>) -> TrackMetadata {
        TrackMetadata {
            id: id.into(),
            path: format!("C:/Music/{}.flac", id),
            title: title.into(),
            artist: artist.into(),
            artists: None,
            album: "Test Album".into(),
            duration_secs: dur,
            sample_rate: 48000,
            bit_depth: 24,
            channels: 2,
            bit_rate_kbps: Some(1411),
            replay_gain_db: rg,
            replay_gain_peak: Some(0.9),
            replay_gain_album_db: None,
            replay_gain_album_peak: None,
            embedded_art_base64: None,
            unsynced_lyrics: None,
            genre: Some("K-Pop".into()),
            year: Some(2023),
            date: None,
            key: key.map(|s| s.to_string()),
            bpm,
            missing_since: None,
        }
    }

    #[test]
    fn execute_dj_query_sleep_lufs_dedup_instrumental_and_relaxation() {
        let dir = temp_dir("exec");
        let quiet_sleep = mk_track("1", "IU", "Through the Night", 253.0, Some(-2.0), Some(82), Some("C")); // -16.0 LUFS
        let loud_pop = mk_track("2", "AESPA", "Supernova", 178.0, Some(-8.0), Some(120), Some("Am")); // -10.0 LUFS
        let quiet_live = mk_track("3", "IU", "Through the Night (Live)", 260.0, Some(-1.0), Some(80), Some("C")); // excluded by sleep auto-exclude
        let dup_recording = mk_track("4", "IU", "Through the Night", 253.2, Some(-2.5), Some(82), Some("C")); // duplicate NFC artist|title
        let uncurated_inst = mk_track("5", "NewJeans", "Ditto (Inst.)", 186.0, Some(-4.0), Some(134), Some("Em"));

        save_all_tracks(&dir, &[quiet_sleep, loud_pop, quiet_live, dup_recording, uncurated_inst]).unwrap();

        let k1 = compute_track_key("IU", "Through the Night", 253.0);
        let k2 = compute_track_key("AESPA", "Supernova", 178.0);
        upsert_curated_tags(
            &dir,
            &[
                CuratedTrackTags {
                    track_key: k1.clone(),
                    genres: vec!["k-pop".into(), "ballad".into()],
                    moods: vec!["calm".into(), "cozy".into()],
                    activities: vec!["sleep".into()],
                    language: Some("ko".into()),
                    vocal_type: Some("vocal".into()),
                    track_version: Some("original".into()),
                    aliases: vec!["아이유".into()],
                    energy: Some(2),
                    corrected_bpm: None,
                    corrected_key: None,
                    vibe_summary: "Warm gentle acoustic lullaby.".into(),
                    confidence: "high".into(),
                    source: "ai_batch".into(),
                    updated_at: 0,
                },
                CuratedTrackTags {
                    track_key: k2.clone(),
                    genres: vec!["k-pop".into()],
                    moods: vec!["energetic".into()],
                    activities: vec!["workout".into()],
                    language: Some("ko".into()),
                    vocal_type: Some("vocal".into()),
                    track_version: Some("original".into()),
                    aliases: vec![],
                    energy: Some(9),
                    corrected_bpm: None,
                    corrected_key: None,
                    vibe_summary: "Punchy futuristic club anthem.".into(),
                    confidence: "high".into(),
                    source: "ai_batch".into(),
                    updated_at: 0,
                },
            ],
            false,
        )
        .unwrap();

        // 1. Quiet sleep query: keeps quiet_sleep, excludes loud_pop (-10 LUFS), excludes quiet_live, dedups dup_recording.
        let sleep_parsed = parse_natural_prompt("quiet songs to help me sleep", None);
        let sleep_res = execute_dj_query(&dir, &sleep_parsed.query).unwrap();
        assert_eq!(sleep_res.tracks.len(), 1);
        assert_eq!(sleep_res.tracks[0].id, "1");
        assert!(sleep_res.relaxed_filters.is_empty());

        // 2. Instrumental fallback on uncurated track.
        let inst_parsed = parse_natural_prompt("instrumental only", None);
        assert!(inst_parsed.used_fallback_chips.contains(&"instrumental_title_fallback".to_string()));
        let inst_res = execute_dj_query(&dir, &inst_parsed.query).unwrap();
        assert_eq!(inst_res.tracks.len(), 1);
        assert_eq!(inst_res.tracks[0].id, "5");
        assert!(!inst_res.fallback_notes.is_empty());

        // 3. Constraint relaxation when nothing matches strict mood + activity.
        let mut impossible = DjQuery::default();
        impossible.genres = vec!["k-pop".into()];
        impossible.moods = vec!["aggressive".into()];
        let relaxed_res = execute_dj_query(&dir, &impossible).unwrap();
        assert!(!relaxed_res.tracks.is_empty());
        assert!(relaxed_res.relaxed_filters.contains(&"moods".to_string()));

        // 4. Camelot + ±15% BPM seed query.
        let mut seed_q = DjQuery::default();
        seed_q.seed_track_key = Some(k1);
        let seed_res = execute_dj_query(&dir, &seed_q).unwrap();
        // AESPA is 120 BPM vs IU 82 BPM (>15% diff), so it must be excluded.
        assert!(!seed_res.tracks.iter().any(|t| t.id == "2"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn slow_kpop_ballads_intersects_genres_and_handles_double_time_bpm() {
        let dir = temp_dir("slow_kpop_ballad");
        let mut t3 = mk_track("3", "Ed Sheeran", "Happier", 207.0, Some(-9.5), Some(90), Some("C"));
        t3.genre = Some("Pop".into());
        let tracks = vec![
            // Double-time FFT ballad (154 BPM -> 77 BPM half-time, energy 5, k-pop + ballad): MUST match.
            mk_track("1", "IU", "Love wins all", 271.0, Some(-9.0), Some(154), Some("C")),
            // True slow k-pop ballad (88 BPM, energy 5, k-pop + ballad): MUST match.
            mk_track("2", "LE SSERAFIM", "Crazier", 190.0, Some(-10.0), Some(88), Some("G")),
            // Non-K-pop ballad (90 BPM, energy 3, ballad only): MUST NOT match.
            t3,
            // High-energy upbeat K-pop (154 BPM, energy 9, k-pop + ballad): MUST NOT match.
            mk_track("4", "Group", "Loud Anthem", 200.0, Some(-12.0), Some(154), Some("A")),
        ];
        let k1 = compute_track_key("IU", "Love wins all", 271.0);
        let k2 = compute_track_key("LE SSERAFIM", "Crazier", 190.0);
        let k3 = compute_track_key("Ed Sheeran", "Happier", 207.0);
        let k4 = compute_track_key("Group", "Loud Anthem", 200.0);

        save_all_tracks(&dir, &tracks).unwrap();
        upsert_curated_tags(
            &dir,
            &[
                CuratedTrackTags {
                    track_key: k1,
                    genres: vec!["k-pop".into(), "ballad".into()],
                    moods: vec!["calm".into(), "melancholic".into()],
                    activities: vec!["relax".into()],
                    language: Some("ko".into()),
                    vocal_type: Some("vocal".into()),
                    track_version: Some("original".into()),
                    aliases: vec![],
                    energy: Some(5),
                    corrected_bpm: None,
                    corrected_key: None,
                    vibe_summary: "Tender piano ballad with soaring vocals.".into(),
                    confidence: "high".into(),
                    source: "ai_batch".into(),
                    updated_at: 0,
                },
                CuratedTrackTags {
                    track_key: k2,
                    genres: vec!["k-pop".into(), "ballad".into()],
                    moods: vec!["calm".into(), "nostalgic".into()],
                    activities: vec!["relax".into()],
                    language: Some("ko".into()),
                    vocal_type: Some("vocal".into()),
                    track_version: Some("original".into()),
                    aliases: vec![],
                    energy: Some(5),
                    corrected_bpm: None,
                    corrected_key: None,
                    vibe_summary: "Warm slow ballad.".into(),
                    confidence: "high".into(),
                    source: "ai_batch".into(),
                    updated_at: 0,
                },
                CuratedTrackTags {
                    track_key: k3,
                    genres: vec!["pop".into(), "ballad".into()],
                    moods: vec!["calm".into(), "sad".into()],
                    activities: vec!["relax".into()],
                    language: Some("en".into()),
                    vocal_type: Some("vocal".into()),
                    track_version: Some("original".into()),
                    aliases: vec![],
                    energy: Some(3),
                    corrected_bpm: None,
                    corrected_key: None,
                    vibe_summary: "Soft acoustic pop ballad.".into(),
                    confidence: "high".into(),
                    source: "ai_batch".into(),
                    updated_at: 0,
                },
                CuratedTrackTags {
                    track_key: k4,
                    genres: vec!["k-pop".into(), "ballad".into()],
                    moods: vec!["calm".into()],
                    activities: vec![],
                    language: Some("ko".into()),
                    vocal_type: Some("vocal".into()),
                    track_version: Some("original".into()),
                    aliases: vec![],
                    energy: Some(9),
                    corrected_bpm: None,
                    corrected_key: None,
                    vibe_summary: "Intense energetic track.".into(),
                    confidence: "high".into(),
                    source: "ai_batch".into(),
                    updated_at: 0,
                },
            ],
            false,
        )
        .unwrap();

        let parsed = parse_natural_prompt("slow kpop ballads", None);
        let res = execute_dj_query(&dir, &parsed.query).unwrap();
        let ids: Vec<&str> = res.tracks.iter().map(|t| t.id.as_str()).collect();
        assert!(ids.contains(&"1"), "expected double-time IU ballad in {:?}", ids);
        assert!(ids.contains(&"2"), "expected slow LE SSERAFIM ballad in {:?}", ids);
        assert!(!ids.contains(&"3"), "non-kpop ballad must not match in {:?}", ids);
        assert!(!ids.contains(&"4"), "high-energy track must not match in {:?}", ids);
        assert!(res.relaxed_filters.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
