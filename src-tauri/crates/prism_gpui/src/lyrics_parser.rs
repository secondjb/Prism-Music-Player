use crate::settings::{FontSizePreset, LyricsSettings, SubLineMode};

/// A single timed syllable or word segment within an enhanced LRC lyric line.
#[derive(Clone, Debug, PartialEq)]
pub struct LyricSyllable {
    pub text: String,
    pub time_ms: u64,
    pub duration_ms: u64,
}

/// A parsed lyric line with optional syllable timings, romanization, and translation.
#[derive(Clone, Debug, PartialEq)]
pub struct ParsedLyricLine {
    pub id: usize,
    pub time_ms: u64,
    pub duration_ms: u64,
    pub text: String,
    pub syllables: Vec<LyricSyllable>,
    pub romanized: Option<String>,
    pub translation: Option<String>,
}

/// An instrumental interlude gap (`>= 4000 ms`) before a lyric line.
#[derive(Clone, Debug, PartialEq)]
pub struct InterludeGap {
    pub insert_index: usize,
    pub start_ms: u64,
    pub end_ms: u64,
}

const MIN_INTERLUDE_GAP_MS: u64 = 4000;

/// Detect instrumental gaps `>= 4000 ms` before the first line (intro) or between consecutive lines.
///
/// Uses `time_ms + duration_ms` as the end of a line, or `time_ms + 3000` when `duration_ms == 0`.
pub fn compute_interlude_gaps(lines: &[ParsedLyricLine]) -> Vec<InterludeGap> {
    if lines.is_empty() {
        return Vec::new();
    }

    if lines
        .iter()
        .all(|line| line.time_ms == 0 && line.duration_ms == 0)
    {
        return Vec::new();
    }

    let mut gaps = Vec::new();

    if lines[0].time_ms >= MIN_INTERLUDE_GAP_MS {
        gaps.push(InterludeGap {
            insert_index: 0,
            start_ms: 0,
            end_ms: lines[0].time_ms,
        });
    }

    for i in 0..lines.len().saturating_sub(1) {
        let line_end = if lines[i].duration_ms == 0 {
            lines[i].time_ms.saturating_add(3000)
        } else {
            lines[i].time_ms.saturating_add(lines[i].duration_ms)
        };
        let next_start = lines[i + 1].time_ms;
        if next_start >= line_end.saturating_add(MIN_INTERLUDE_GAP_MS) {
            gaps.push(InterludeGap {
                insert_index: i + 1,
                start_ms: line_end,
                end_ms: next_start,
            });
        }
    }

    gaps
}

/// Return the active [`InterludeGap`] at `position_ms`, if any.
pub fn active_interlude_at<'a>(
    gaps: &'a [InterludeGap],
    position_ms: u64,
) -> Option<&'a InterludeGap> {
    gaps.iter()
        .find(|gap| position_ms >= gap.start_ms && position_ms < gap.end_ms)
}

/// Compare two lyric strings ignoring case, whitespace, and punctuation.
pub(crate) fn is_identical_lyric_text(a: &str, b: &str) -> bool {
    let normalize = |s: &str| -> String {
        s.chars()
            .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation())
            .flat_map(char::to_lowercase)
            .collect()
    };
    normalize(a) == normalize(b)
}

/// Compute the dynamic balanced font size (in px) ported from `src/utils/lyricsTypography.ts`
/// so ~3 lines (active + 1 before + 1 after) fit cleanly inside `avail_width x target_height`.
pub fn calculate_balanced_font_size(
    lines: &[ParsedLyricLine],
    avail_width: f32,
    target_height: f32,
    settings: &LyricsSettings,
) -> f32 {
    let min_candidate = 22.0_f32;
    let max_candidate = 56.0_f32;
    let avail_width = avail_width.max(1.0);
    let target_height = target_height.max(1.0);

    let valid_lines: Vec<&ParsedLyricLine> = lines
        .iter()
        .filter(|l| !l.text.trim().is_empty())
        .collect();

    if valid_lines.is_empty() {
        return (target_height * 0.12)
            .round()
            .clamp(min_candidate, max_candidate);
    }

    fn effective_text<'a>(l: &'a ParsedLyricLine, settings: &LyricsSettings) -> &'a str {
        if settings.translation_mode == SubLineMode::Replace {
            if let Some(ref trans) = l.translation {
                let t = trans.trim();
                if !t.is_empty() && !is_identical_lyric_text(&l.text, t) {
                    return t;
                }
            }
        }
        if settings.romanization_mode == SubLineMode::Replace {
            if let Some(ref rom) = l.romanized {
                let r = rom.trim();
                if !r.is_empty() {
                    return r;
                }
            }
        }
        l.text.trim()
    }

    let mut norm_widths: Vec<f32> = valid_lines
        .iter()
        .map(|l| {
            let text = effective_text(l, settings);
            let mut w = 0.0_f32;
            for ch in text.chars() {
                let code = ch as u32;
                if (0x4E00..=0x9FFF).contains(&code)
                    || (0x3040..=0x30FF).contains(&code)
                    || (0xAC00..=0xD7AF).contains(&code)
                {
                    w += 0.95;
                } else {
                    w += 0.54;
                }
            }
            w.max(1.0)
        })
        .collect();

    norm_widths.sort_by(|a, b| a.total_cmp(b));

    let p90_idx = (norm_widths.len() - 1).min((norm_widths.len() as f32 * 0.9).floor() as usize);
    let p50_idx = (norm_widths.len() as f32 * 0.5).floor() as usize;
    let rep_norm_width = norm_widths[p90_idx];
    let median_norm_width = norm_widths[p50_idx];

    let has_trans = settings.translation_mode == SubLineMode::Below
        && valid_lines.iter().any(|l| {
            l.translation
                .as_deref()
                .is_some_and(|t| !t.trim().is_empty() && !is_identical_lyric_text(&l.text, t))
        });
    let has_rom = settings.romanization_mode == SubLineMode::Below
        && valid_lines
            .iter()
            .any(|l| l.romanized.as_deref().is_some_and(|r| !r.trim().is_empty()));
    let sub_line_count = (u8::from(has_trans) + u8::from(has_rom)) as f32;

    let mut best_size = min_candidate;

    for candidate in (min_candidate as i32..=max_candidate as i32).rev() {
        let cf = candidate as f32;
        let active_wrapped_lines = ((rep_norm_width * cf) / avail_width).ceil().max(1.0);
        let inactive_wrapped_lines = ((median_norm_width * cf) / avail_width).ceil().max(1.0);

        let active_height = active_wrapped_lines * (cf * 1.35)
            + 24.0
            + sub_line_count * ((cf * 0.45).max(12.0) * 1.3 + 8.0);
        let inactive_height = 2.0 * (inactive_wrapped_lines * (cf * 1.35) + 24.0);
        let gaps_height = 48.0;

        if active_height + inactive_height + gaps_height <= target_height
            && active_wrapped_lines <= 2.0
        {
            best_size = cf;
            break;
        }
    }

    if (best_size - min_candidate).abs() < f32::EPSILON {
        for candidate in (min_candidate as i32..=max_candidate as i32).rev() {
            let cf = candidate as f32;
            let active_wrapped_lines = ((rep_norm_width * cf) / avail_width).ceil().max(1.0);
            let inactive_wrapped_lines = ((median_norm_width * cf) / avail_width).ceil().max(1.0);

            let active_height = active_wrapped_lines * (cf * 1.35) + 24.0;
            let inactive_height = 2.0 * (inactive_wrapped_lines * (cf * 1.35) + 24.0);
            if active_height + inactive_height + 48.0 <= target_height {
                best_size = cf;
                break;
            }
        }
    }

    best_size
}

/// Resolve `(active_px, inactive_px)` font sizes for the configured [`FontSizePreset`].
pub fn resolve_font_sizes(
    lines: &[ParsedLyricLine],
    viewport_w: f32,
    viewport_h: f32,
    settings: &LyricsSettings,
) -> (f32, f32) {
    match settings.font_size_preset {
        FontSizePreset::Balanced => {
            let active = calculate_balanced_font_size(lines, viewport_w, viewport_h, settings);
            let inactive = (active * 0.80).max(16.0);
            (active, inactive)
        }
        FontSizePreset::Small => (24.0, 20.0),
        FontSizePreset::Large => (44.0, 34.0),
        FontSizePreset::Custom => {
            let active = settings.custom_font_size.clamp(16.0, 72.0);
            let inactive = (active * 0.80).max(16.0);
            (active, inactive)
        }
    }
}

/// Parse standard LRC, enhanced word/syllable LRC (`<mm:ss.xx>`), or plain unsynced lyrics,
/// and pair optional `romanized` and `translation` tracks by timestamp or line index.
pub fn parse_lyrics(
    raw: Option<&str>,
    romanized: Option<&str>,
    translation: Option<&str>,
    track_duration_ms: u64,
) -> Vec<ParsedLyricLine> {
    let Some(raw_text) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };

    let mut lines = parse_lrc_lines(raw_text);

    if lines.is_empty() {
        lines = parse_plain_lines(raw_text, track_duration_ms);
    } else {
        finalize_synced_durations(&mut lines, track_duration_ms);
    }

    for (idx, line) in lines.iter_mut().enumerate() {
        line.id = idx;
    }

    if let Some(rom_raw) = romanized.map(str::trim).filter(|s| !s.is_empty()) {
        attach_companion_track(&mut lines, rom_raw, |line, text| {
            line.romanized = Some(text);
        });
    }

    if let Some(trans_raw) = translation.map(str::trim).filter(|s| !s.is_empty()) {
        attach_companion_track(&mut lines, trans_raw, |line, text| {
            line.translation = Some(text);
        });
    }

    lines
}

/// Return the index of the currently active lyric line for `position_ms`.
pub fn active_line_index(lines: &[ParsedLyricLine], position_ms: u64) -> Option<usize> {
    if lines.is_empty() {
        return None;
    }

    // Unsynced lyrics with no duration metadata have all-zero timings.
    if lines
        .iter()
        .all(|line| line.time_ms == 0 && line.duration_ms == 0)
    {
        return None;
    }

    if position_ms < lines[0].time_ms {
        return None;
    }

    lines.iter().rposition(|line| line.time_ms <= position_ms)
}

/// Compute the optimal sleep delay (in ms) for Wavy-OFF mode:
/// wakes at `1 Hz` (1000 ms) for clock ticks, or sooner if a lyric line or syllable boundary
/// occurs before then (clamped to `[16, 1000]` ms).
pub fn next_lyric_wake_delay_ms(lines: &[ParsedLyricLine], position_ms: u64) -> u64 {
    let mut next_boundary: Option<u64> = None;

    for line in lines {
        if line.time_ms > position_ms {
            next_boundary = Some(
                next_boundary
                    .map(|b| b.min(line.time_ms))
                    .unwrap_or(line.time_ms),
            );
            break;
        }
        let line_end = line.time_ms.saturating_add(line.duration_ms);
        if line_end > position_ms {
            next_boundary = Some(next_boundary.map(|b| b.min(line_end)).unwrap_or(line_end));
        }
        for syl in &line.syllables {
            if syl.time_ms > position_ms {
                next_boundary = Some(
                    next_boundary
                        .map(|b| b.min(syl.time_ms))
                        .unwrap_or(syl.time_ms),
                );
                break;
            }
            let syl_end = syl.time_ms.saturating_add(syl.duration_ms);
            if syl_end > position_ms {
                next_boundary = Some(next_boundary.map(|b| b.min(syl_end)).unwrap_or(syl_end));
                break;
            }
        }
    }

    match next_boundary {
        Some(target) => target.saturating_sub(position_ms).clamp(16, 1000),
        None => 1000,
    }
}

/// Realistic mixed-script demo fixture (Latin + Japanese + Korean + Chinese + Emoji)
/// for verifying DirectWrite font fallback and Lossless Glow rendering when no track is loaded.
pub fn mixed_script_demo_lyrics() -> Vec<ParsedLyricLine> {
    let raw = "\
[00:00.50]<00:00.50>Prism <00:01.20>✨ <00:01.70>光と影 <00:02.60>빛과 <00:03.20>그림자 <00:04.00>光影交錯
[00:05.20]<00:05.20>Lossless <00:06.10>Glow <00:07.00>響く <00:07.80>メロディ <00:08.70>🎵
[00:09.60]<00:09.60>밤하늘을 <00:10.60>수놓는 <00:11.60>선율과 <00:12.60>星光闪烁 ✨
[00:13.80]<00:13.80>DirectWrite <00:14.90>shaping <00:15.80>across <00:16.50>every <00:17.20>script 🎧";

    let romanized = "\
[00:00.50]Prism ✨ hikari to kage / bitgwa geurimja / guāngyǐng jiāocuò
[00:05.20]Lossless Glow hibiku merodi 🎵
[00:09.60]bamhaneureul sunonneun seonyulgwa xīngguāng shǎnshuò ✨
[00:13.80]DirectWrite shaping across every script 🎧";

    let translation = "\
[00:00.50]Prism ✨ Light and shadow intertwining
[00:05.20]Lossless Glow resonating melody 🎵
[00:09.60]Melodies embroidering the night sky with starlight ✨
[00:13.80]Smooth multi-script rendering in GPUI 🎧";

    parse_lyrics(Some(raw), Some(romanized), Some(translation), 20_000)
}

fn parse_lrc_lines(raw: &str) -> Vec<ParsedLyricLine> {
    let mut parsed = Vec::new();

    for raw_line in raw.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let (timestamps, body) = extract_leading_timestamps(trimmed);
        if timestamps.is_empty() {
            continue;
        }

        let clean_body = body.replace(['\r', '\n'], " ");
        let body_trimmed = clean_body.trim();

        for time_ms in timestamps {
            let syllables = parse_enhanced_syllables(body_trimmed, time_ms);
            let text = if syllables.is_empty() {
                body_trimmed.to_string()
            } else {
                syllables
                    .iter()
                    .map(|s| s.text.as_str())
                    .collect::<String>()
            };

            parsed.push(ParsedLyricLine {
                id: 0,
                time_ms,
                duration_ms: 0,
                text,
                syllables,
                romanized: None,
                translation: None,
            });
        }
    }

    parsed.sort_by_key(|line| line.time_ms);
    parsed
}

fn parse_plain_lines(raw: &str, track_duration_ms: u64) -> Vec<ParsedLyricLine> {
    let raw_lines: Vec<String> = raw
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();

    if raw_lines.is_empty() {
        return Vec::new();
    }

    let count = raw_lines.len() as u64;
    let step_ms = if track_duration_ms > 0 {
        (track_duration_ms / count).max(1)
    } else {
        0
    };

    raw_lines
        .into_iter()
        .enumerate()
        .map(|(idx, text)| ParsedLyricLine {
            id: idx,
            time_ms: if step_ms > 0 {
                idx as u64 * step_ms
            } else {
                0
            },
            duration_ms: step_ms,
            text,
            syllables: Vec::new(),
            romanized: None,
            translation: None,
        })
        .collect()
}

fn finalize_synced_durations(lines: &mut [ParsedLyricLine], track_duration_ms: u64) {
    let len = lines.len();
    for i in 0..len {
        let start = lines[i].time_ms;
        let end = if i + 1 < len {
            lines[i + 1].time_ms.max(start)
        } else if track_duration_ms > start {
            track_duration_ms
        } else {
            start + 4000
        };

        lines[i].duration_ms = end.saturating_sub(start);

        if !lines[i].syllables.is_empty() {
            let syl_len = lines[i].syllables.len();
            for j in 0..syl_len {
                let syl_start = lines[i].syllables[j].time_ms;
                let syl_end = if j + 1 < syl_len {
                    lines[i].syllables[j + 1].time_ms.max(syl_start)
                } else {
                    end.max(syl_start)
                };
                let dur = syl_end.saturating_sub(syl_start);
                lines[i].syllables[j].duration_ms = if dur > 0 { dur } else { 300 };
            }
        }
    }
}

fn extract_leading_timestamps(line: &str) -> (Vec<u64>, &str) {
    let mut rest = line.trim_start();
    let mut timestamps = Vec::new();

    while rest.starts_with('[') {
        let Some(close_idx) = rest.find(']') else {
            break;
        };
        let token = &rest[1..close_idx];
        if let Some(ms) = parse_lrc_timestamp(token) {
            timestamps.push(ms);
            rest = rest[close_idx + 1..].trim_start();
        } else {
            // Metadata tag like [ar:...], [ti:...], etc.
            if timestamps.is_empty() {
                return (Vec::new(), line);
            }
            break;
        }
    }

    (timestamps, rest)
}

fn parse_enhanced_syllables(body: &str, line_time_ms: u64) -> Vec<LyricSyllable> {
    if !body.contains('<') {
        return Vec::new();
    }

    let mut raw_segments: Vec<(u64, String)> = Vec::new();
    let mut cursor = 0;
    let mut current_time = line_time_ms;
    let mut found_tag = false;

    while let Some(rel_open) = body[cursor..].find('<') {
        let open_idx = cursor + rel_open;
        if let Some(rel_close) = body[open_idx + 1..].find('>') {
            let close_idx = open_idx + 1 + rel_close;
            let token = &body[open_idx + 1..close_idx];
            if let Some(tag_ms) = parse_lrc_timestamp(token) {
                let prefix = &body[cursor..open_idx];
                if !prefix.is_empty() && (found_tag || !prefix.trim().is_empty()) {
                    raw_segments.push((current_time, prefix.to_string()));
                }
                current_time = tag_ms;
                found_tag = true;
                cursor = close_idx + 1;
                continue;
            }
        }
        // Not a valid timestamp tag; advance past '<'.
        let next_char_len = body[open_idx..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
        let segment = &body[cursor..open_idx + next_char_len];
        if let Some(last) = raw_segments.last_mut() {
            last.1.push_str(segment);
        } else if !segment.is_empty() {
            raw_segments.push((current_time, segment.to_string()));
        }
        cursor = open_idx + next_char_len;
    }

    if !found_tag {
        return Vec::new();
    }

    if cursor < body.len() {
        let tail = &body[cursor..];
        if !tail.is_empty() {
            raw_segments.push((current_time, tail.to_string()));
        }
    }

    raw_segments
        .into_iter()
        .filter(|(_, text)| !text.is_empty())
        .map(|(time_ms, text)| LyricSyllable {
            text,
            time_ms,
            duration_ms: 0,
        })
        .collect()
}

/// Parse `mm:ss.xx`, `mm:ss.xxx`, `mm:ss:xx`, or `mm:ss` into milliseconds.
pub fn parse_lrc_timestamp(token: &str) -> Option<u64> {
    let trimmed = token.trim();
    let (min_str, sec_part) = trimmed.split_once(':')?;
    if min_str.is_empty() || !min_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let minutes: u64 = min_str.parse().ok()?;

    let (sec_str, frac_str) = if let Some((s, f)) = sec_part.split_once('.') {
        (s, Some(f))
    } else if let Some((s, f)) = sec_part.split_once(':') {
        (s, Some(f))
    } else {
        (sec_part, None)
    };

    if sec_str.is_empty() || !sec_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let seconds: u64 = sec_str.parse().ok()?;

    let millis = match frac_str {
        None => 0,
        Some(frac) => {
            if frac.is_empty() || !frac.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            match frac.len() {
                1 => frac.parse::<u64>().ok()? * 100,
                2 => frac.parse::<u64>().ok()? * 10,
                3 => frac.parse::<u64>().ok()?,
                _ => frac[..3].parse::<u64>().ok()?,
            }
        }
    };

    Some(minutes * 60_000 + seconds * 1000 + millis)
}

fn attach_companion_track<F>(lines: &mut [ParsedLyricLine], companion_raw: &str, mut setter: F)
where
    F: FnMut(&mut ParsedLyricLine, String),
{
    let companion_lrc = parse_lrc_lines(companion_raw);

    if !companion_lrc.is_empty() {
        // Pair by closest timestamp within 600ms tolerance.
        for line in lines.iter_mut() {
            let best = companion_lrc
                .iter()
                .filter(|c| !c.text.trim().is_empty())
                .min_by_key(|c| c.time_ms.abs_diff(line.time_ms));
            if let Some(matched) = best {
                if matched.time_ms.abs_diff(line.time_ms) <= 600 {
                    setter(line, matched.text.clone());
                }
            }
        }
        return;
    }

    // Fallback: pair plain lines by index.
    let plain: Vec<&str> = companion_raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();

    for (line, text) in lines.iter_mut().zip(plain.into_iter()) {
        setter(line, text.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_standard_lrc_centiseconds_and_milliseconds() {
        let raw = "\
[ar:Prism Artist]
[ti:Midnight Signal]
[00:12.34]First line here
[00:15.500]Second line here
[01:02.05]Third line here";

        let lines = parse_lyrics(Some(raw), None, None, 90_000);
        assert_eq!(lines.len(), 3);

        assert_eq!(lines[0].id, 0);
        assert_eq!(lines[0].time_ms, 12_340);
        assert_eq!(lines[0].duration_ms, 3_160);
        assert_eq!(lines[0].text, "First line here");
        assert!(lines[0].syllables.is_empty());

        assert_eq!(lines[1].time_ms, 15_500);
        assert_eq!(lines[1].duration_ms, 46_550);
        assert_eq!(lines[1].text, "Second line here");

        assert_eq!(lines[2].time_ms, 62_050);
        assert_eq!(lines[2].duration_ms, 27_950);
        assert_eq!(lines[2].text, "Third line here");
    }

    #[test]
    fn test_enhanced_lrc_syllable_timings() {
        let raw = "\
[00:10.00]<00:10.00>Hello <00:10.45>world <00:11.10>today
[00:12.50]<00:12.50>Next <00:13.00>line";

        let lines = parse_lyrics(Some(raw), None, None, 20_000);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].text, "Hello world today");
        assert_eq!(lines[0].syllables.len(), 3);

        assert_eq!(
            lines[0].syllables[0],
            LyricSyllable {
                text: "Hello ".to_string(),
                time_ms: 10_000,
                duration_ms: 450,
            }
        );
        assert_eq!(
            lines[0].syllables[1],
            LyricSyllable {
                text: "world ".to_string(),
                time_ms: 10_450,
                duration_ms: 650,
            }
        );
        assert_eq!(
            lines[0].syllables[2],
            LyricSyllable {
                text: "today".to_string(),
                time_ms: 11_100,
                duration_ms: 1_400,
            }
        );
    }

    #[test]
    fn test_dual_line_romanization_and_translation_pairing() {
        let raw = "\
[00:05.00]光と影
[00:10.00]夜のメロディ";
        let rom = "\
[00:05.02]hikari to kage
[00:10.00]yoru no merodi";
        let trans = "Light and shadow\nMelody of the night";

        let lines = parse_lyrics(Some(raw), Some(rom), Some(trans), 20_000);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].romanized.as_deref(), Some("hikari to kage"));
        assert_eq!(lines[0].translation.as_deref(), Some("Light and shadow"));
        assert_eq!(lines[1].romanized.as_deref(), Some("yoru no merodi"));
        assert_eq!(lines[1].translation.as_deref(), Some("Melody of the night"));
    }

    #[test]
    fn test_unsynced_plain_lyrics_fallback() {
        let raw = "Line one\n\nLine two\nLine three";
        let distributed = parse_lyrics(Some(raw), None, None, 9_000);
        assert_eq!(distributed.len(), 3);
        assert_eq!(distributed[0].time_ms, 0);
        assert_eq!(distributed[1].time_ms, 3_000);
        assert_eq!(distributed[2].time_ms, 6_000);

        let zero_dur = parse_lyrics(Some(raw), None, None, 0);
        assert_eq!(zero_dur.len(), 3);
        assert!(zero_dur.iter().all(|l| l.time_ms == 0 && l.duration_ms == 0));
        assert_eq!(active_line_index(&zero_dur, 1_500), None);
    }

    #[test]
    fn test_active_line_index_transitions() {
        let raw = "[00:02.00]A\n[00:05.00]B\n[00:09.00]C";
        let lines = parse_lyrics(Some(raw), None, None, 15_000);

        assert_eq!(active_line_index(&lines, 0), None);
        assert_eq!(active_line_index(&lines, 1_999), None);
        assert_eq!(active_line_index(&lines, 2_000), Some(0));
        assert_eq!(active_line_index(&lines, 4_999), Some(0));
        assert_eq!(active_line_index(&lines, 5_000), Some(1));
        assert_eq!(active_line_index(&lines, 12_000), Some(2));
    }

    #[test]
    fn test_mixed_script_demo_lyrics() {
        let demo = mixed_script_demo_lyrics();
        assert_eq!(demo.len(), 4);
        assert!(demo[0].text.contains("Prism ✨ 光と影 빛과 그림자 光影交錯"));
        assert!(!demo[0].syllables.is_empty());
        assert!(demo[0].romanized.is_some());
        assert!(demo[0].translation.is_some());
    }

    #[test]
    fn test_compute_interlude_gaps_and_active_lookup() {
        let lines = vec![
            ParsedLyricLine {
                id: 0,
                time_ms: 5_000,
                duration_ms: 2_000,
                text: "First".to_string(),
                syllables: Vec::new(),
                romanized: None,
                translation: None,
            },
            ParsedLyricLine {
                id: 1,
                time_ms: 12_500,
                duration_ms: 0, // falls back to +3000 -> ends at 15_500
                text: "Second".to_string(),
                syllables: Vec::new(),
                romanized: None,
                translation: None,
            },
            ParsedLyricLine {
                id: 2,
                time_ms: 18_000, // 18_000 - 15_500 = 2_500 < 4000 -> no gap
                duration_ms: 2_000,
                text: "Third".to_string(),
                syllables: Vec::new(),
                romanized: None,
                translation: None,
            },
            ParsedLyricLine {
                id: 3,
                time_ms: 26_000, // 26_000 - 20_000 = 6_000 >= 4000 -> gap
                duration_ms: 2_000,
                text: "Fourth".to_string(),
                syllables: Vec::new(),
                romanized: None,
                translation: None,
            },
        ];

        let gaps = compute_interlude_gaps(&lines);
        assert_eq!(
            gaps,
            vec![
                InterludeGap {
                    insert_index: 0,
                    start_ms: 0,
                    end_ms: 5_000,
                },
                InterludeGap {
                    insert_index: 1,
                    start_ms: 7_000,
                    end_ms: 12_500,
                },
                InterludeGap {
                    insert_index: 3,
                    start_ms: 20_000,
                    end_ms: 26_000,
                },
            ]
        );

        assert_eq!(active_interlude_at(&gaps, 0), Some(&gaps[0]));
        assert_eq!(active_interlude_at(&gaps, 4_999), Some(&gaps[0]));
        assert_eq!(active_interlude_at(&gaps, 5_000), None);
        assert_eq!(active_interlude_at(&gaps, 9_500), Some(&gaps[1]));
        assert_eq!(active_interlude_at(&gaps, 12_500), None);
        assert_eq!(active_interlude_at(&gaps, 22_000), Some(&gaps[2]));
        assert_eq!(active_interlude_at(&gaps, 26_000), None);
    }

    #[test]
    fn test_calculate_balanced_font_size_and_presets() {
        let lines = vec![
            ParsedLyricLine {
                id: 0,
                time_ms: 1_000,
                duration_ms: 3_000,
                text: "Short lyric line".to_string(),
                syllables: Vec::new(),
                romanized: Some("Short lyric line".to_string()),
                translation: Some("A short translated line".to_string()),
            },
            ParsedLyricLine {
                id: 1,
                time_ms: 4_000,
                duration_ms: 3_000,
                text: "光と影が交差する夜".to_string(),
                syllables: Vec::new(),
                romanized: Some("Hikari to kage ga kousa suru yoru".to_string()),
                translation: Some("The night where light and shadow intersect".to_string()),
            },
        ];

        let mut settings = LyricsSettings::default();
        let large_vp = calculate_balanced_font_size(&lines, 720.0, 640.0, &settings);
        let small_vp = calculate_balanced_font_size(&lines, 320.0, 260.0, &settings);
        assert!((22.0..=56.0).contains(&large_vp));
        assert!((22.0..=56.0).contains(&small_vp));
        assert!(large_vp >= small_vp);

        // Empty lines fallback
        let empty_size = calculate_balanced_font_size(&[], 500.0, 300.0, &settings);
        assert_eq!(empty_size, 36.0);

        settings.font_size_preset = FontSizePreset::Small;
        assert_eq!(resolve_font_sizes(&lines, 600.0, 600.0, &settings), (24.0, 20.0));

        settings.font_size_preset = FontSizePreset::Large;
        assert_eq!(resolve_font_sizes(&lines, 600.0, 600.0, &settings), (44.0, 34.0));

        settings.font_size_preset = FontSizePreset::Custom;
        settings.custom_font_size = 40.0;
        assert_eq!(resolve_font_sizes(&lines, 600.0, 600.0, &settings), (40.0, 32.0));
    }
}
