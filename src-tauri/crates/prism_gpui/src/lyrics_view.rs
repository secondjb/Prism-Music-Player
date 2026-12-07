use crate::icons::{icon_svg, PrismIcon};
use crate::lyrics_parser::{
    active_interlude_at, active_line_index, compute_interlude_gaps, is_identical_lyric_text,
    mixed_script_demo_lyrics, parse_lyrics, resolve_font_sizes, InterludeGap, LyricSyllable,
    ParsedLyricLine,
};
use crate::player_state::PlayerState;
use crate::settings::{LyricsAnimationStyle, LyricsSettings, SubLineMode};
use crate::theme::{with_alpha, AlbumThemePalette};
use gpui::{
    div, prelude::*, px, rgb, rgba, App, Entity, Font, FontWeight, Hsla, IntoElement, Rgba,
    ScrollHandle, SharedString, StyledText, TextRun, Window,
};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[derive(Clone, PartialEq, Eq)]
struct LyricsCacheKey {
    track_id: String,
    lyrics_raw: Option<String>,
    romanized_raw: Option<String>,
    translation_raw: Option<String>,
    duration_ms: u64,
}

/// Studio Karaoke (`Lossless Glow`) lyrics view with syllable-level highlight interpolation,
/// dual-line romanization/translation, click-to-seek, and auto-scroll.
pub struct LyricsView {
    scroll_handle: ScrollHandle,
    last_active_line: Option<usize>,
    cache_key: Option<LyricsCacheKey>,
    cached_lines: Vec<ParsedLyricLine>,
    cached_gaps: Vec<InterludeGap>,
    using_demo: bool,
    is_user_scrolled: Arc<AtomicBool>,
    pub show_romanization: bool,
    pub show_translation: bool,
}

impl Default for LyricsView {
    fn default() -> Self {
        Self::new()
    }
}

impl LyricsView {
    pub fn new() -> Self {
        Self {
            scroll_handle: ScrollHandle::new(),
            last_active_line: None,
            cache_key: None,
            cached_lines: Vec::new(),
            cached_gaps: Vec::new(),
            using_demo: false,
            is_user_scrolled: Arc::new(AtomicBool::new(false)),
            show_romanization: true,
            show_translation: true,
        }
    }

    pub fn cached_lines(&self) -> &[ParsedLyricLine] {
        &self.cached_lines
    }

    pub fn cached_gaps(&self) -> &[InterludeGap] {
        &self.cached_gaps
    }

    pub fn is_interlude_active(&self, position_ms: u64) -> bool {
        active_interlude_at(&self.cached_gaps, position_ms).is_some()
    }

    pub fn is_user_scrolled(&self) -> bool {
        self.is_user_scrolled.load(Ordering::Relaxed)
    }

    pub fn reset_user_scroll(&self) {
        self.is_user_scrolled.store(false, Ordering::Relaxed);
    }

    pub fn is_word_synced(&self) -> bool {
        self.cached_lines.iter().any(|l| !l.syllables.is_empty())
    }

    pub fn is_unsynced(&self) -> bool {
        self.cached_lines
            .iter()
            .all(|l| l.time_ms == 0 && l.duration_ms == 0)
    }

    pub fn scroll_handle(&self) -> &ScrollHandle {
        &self.scroll_handle
    }

    pub fn last_active_line(&self) -> Option<usize> {
        self.last_active_line
    }

    /// Render the scrollable Lossless Glow lyrics panel bound to `player` using default settings.
    pub fn render_lyrics(
        &mut self,
        player: &Entity<PlayerState>,
        window: &mut Window,
        cx: &mut App,
    ) -> impl IntoElement {
        let mut settings = LyricsSettings::default();
        if !self.show_romanization {
            settings.romanization_mode = SubLineMode::Off;
        }
        if !self.show_translation {
            settings.translation_mode = SubLineMode::Off;
        }
        self.render_lyrics_with_settings(player, &settings, (600.0, 720.0), window, cx)
    }

    /// Render the scrollable lyrics panel bound to `player` with explicit `settings` and `viewport_size`.
    pub fn render_lyrics_with_settings(
        &mut self,
        player: &Entity<PlayerState>,
        settings: &LyricsSettings,
        viewport_size: (f32, f32),
        window: &mut Window,
        cx: &mut App,
    ) -> impl IntoElement {
        let (position_ms, palette, next_key) = {
            let state = player.read(cx);
            let pos = state.current_position_ms();
            let pal = state.palette.clone();
            let key = state.current_track.as_ref().map(|track| LyricsCacheKey {
                track_id: track.id.clone(),
                lyrics_raw: track.lyrics_raw.clone(),
                romanized_raw: track.romanized_raw.clone(),
                translation_raw: track.translation_raw.clone(),
                duration_ms: track.duration_ms,
            });
            (pos, pal, key)
        };

        self.sync_cache(next_key);

        let lines = &self.cached_lines;
        let is_synced = lines
            .iter()
            .any(|line| line.time_ms > 0 || line.duration_ms > 0);
        let active_idx = active_line_index(lines, position_ms);
        let active_gap = active_interlude_at(&self.cached_gaps, position_ms).cloned();
        let user_scrolled = self.is_user_scrolled.load(Ordering::Relaxed);

        if active_idx != self.last_active_line {
            if !user_scrolled {
                if let Some(idx) = active_idx {
                    let scroll_idx = if active_gap
                        .as_ref()
                        .is_some_and(|gap| gap.insert_index <= idx)
                    {
                        idx + 1
                    } else {
                        idx
                    };
                    self.scroll_handle.scroll_to_item(scroll_idx);
                }
            }
            self.last_active_line = active_idx;
        }

        let (active_px, inactive_px) =
            resolve_font_sizes(lines, viewport_size.0, viewport_size.1, settings);
        let active_line_height = (active_px * 1.32).round();
        let inactive_line_height = (inactive_px * 1.30).round();
        let subline_px = (active_px * 0.44).clamp(13.0, 20.0);
        let subline_height = (subline_px * 1.4).round();

        let base_font = window.text_style().font();
        let primary = palette.primary();
        let secondary = palette.secondary();
        let _ = (primary, self.using_demo);

        let mut children: Vec<gpui::AnyElement> = Vec::with_capacity(lines.len() + 1);

        for (idx, line) in lines.iter().enumerate() {
            if let Some(ref gap) = active_gap {
                if gap.insert_index == idx {
                    children.push(
                        render_interlude_indicator(gap, position_ms, &palette).into_any_element(),
                    );
                }
            }

            let is_active = active_idx == Some(idx);
            let is_past = active_idx.is_some_and(|active| idx < active);

            let (rendered_text, runs) = build_line_text_runs_with_options(
                line,
                position_ms,
                is_active,
                is_past,
                &palette,
                &base_font,
                settings.animation_style,
                settings.romanization_mode,
                settings.translation_mode,
            );

            let seek_ms = line.time_ms;
            let player_for_click = player.clone();

            let mut row = div()
                .id(("lyric-line", idx))
                .w_full()
                .px(px(24.0))
                .py(px(6.0))
                .rounded(px(14.0))
                .flex()
                .flex_col()
                .items_center()
                .text_center()
                .gap(px(6.0))
                .hover(|s| s.bg(rgba(0xffffff08)));

            if is_synced {
                row = row.cursor_pointer().on_click(move |_, _, cx| {
                    player_for_click.update(cx, |p, _| p.seek_ms(seek_ms));
                });
            }

            let primary_size = px(if is_active { active_px } else { inactive_px });
            let primary_line_height = px(if is_active {
                active_line_height
            } else {
                inactive_line_height
            });

            row = row.child(
                div()
                    .w_full()
                    .text_center()
                    .text_size(primary_size)
                    .line_height(primary_line_height)
                    .child(StyledText::new(SharedString::from(rendered_text)).with_runs(runs)),
            );

            let translation_used_as_replace = settings.translation_mode == SubLineMode::Replace
                && line
                    .translation
                    .as_deref()
                    .is_some_and(|t| !t.trim().is_empty() && !is_identical_lyric_text(&line.text, t));

            if settings.romanization_mode == SubLineMode::Below {
                if let Some(ref rom) = line.romanized {
                    if !rom.trim().is_empty() {
                        row = row.child(
                            div()
                                .w_full()
                                .text_center()
                                .text_size(px(subline_px))
                                .line_height(px(subline_height))
                                .text_color(with_alpha(
                                    secondary,
                                    if is_active { 0.92 } else { 0.48 },
                                ))
                                .child(rom.clone()),
                        );
                    }
                }
            }

            if settings.translation_mode == SubLineMode::Below && !translation_used_as_replace {
                if let Some(ref trans) = line.translation {
                    if !trans.trim().is_empty() && !is_identical_lyric_text(&line.text, trans) {
                        row = row.child(
                            div()
                                .w_full()
                                .text_center()
                                .text_size(px(subline_px))
                                .line_height(px(subline_height))
                                .text_color(rgba(if is_active { 0xe2e8f0d9 } else { 0x94a3b870 }))
                                .child(trans.clone()),
                        );
                    }
                }
            }

            children.push(row.into_any_element());
        }

        if let Some(ref gap) = active_gap {
            if gap.insert_index >= lines.len() {
                children
                    .push(render_interlude_indicator(gap, position_ms, &palette).into_any_element());
            }
        }

        let scroll_flag = self.is_user_scrolled.clone();
        let scroll_container = div()
            .id("lyrics-scroll-container")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&self.scroll_handle)
            .on_scroll_wheel(move |_, window, _| {
                scroll_flag.store(true, Ordering::Relaxed);
                window.refresh();
            })
            .pt(px(96.0))
            .pb(px(140.0))
            .px(px(32.0))
            .flex()
            .flex_col()
            .items_center()
            .gap(px(22.0))
            .children(children);

        let mut wrapper = div().relative().size_full().child(scroll_container);

        if user_scrolled {
            let resync_flag = self.is_user_scrolled.clone();
            let scroll_handle = self.scroll_handle.clone();
            let resync_target = active_idx.map(|idx| {
                if active_gap
                    .as_ref()
                    .is_some_and(|gap| gap.insert_index <= idx)
                {
                    idx + 1
                } else {
                    idx
                }
            });

            wrapper = wrapper.child(
                div()
                    .id("resync-to-music-pill")
                    .absolute()
                    .bottom(px(20.0))
                    .right(px(20.0))
                    .px(px(16.0))
                    .py(px(8.0))
                    .rounded_full()
                    .bg(rgba(0x0f172ad9))
                    .border_1()
                    .border_color(rgba(0xffffff24))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.0))
                    .cursor_pointer()
                    .hover(|s| s.bg(rgba(0x1e293bf0)))
                    .on_click(move |_, window, _| {
                        resync_flag.store(false, Ordering::Relaxed);
                        if let Some(idx) = resync_target {
                            scroll_handle.scroll_to_item(idx);
                        }
                        window.refresh();
                    })
                    .child(icon_svg(PrismIcon::Target, 16.0, rgb(0xffffff)))
                    .child(
                        div()
                            .text_size(px(13.0))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xffffff))
                            .child("Re-sync to music"),
                    ),
            );
        }

        wrapper
    }

    fn sync_cache(&mut self, next_key: Option<LyricsCacheKey>) {
        if self.cache_key == next_key && !self.cached_lines.is_empty() {
            return;
        }

        let parsed = match next_key.as_ref() {
            Some(key) => parse_lyrics(
                key.lyrics_raw.as_deref(),
                key.romanized_raw.as_deref(),
                key.translation_raw.as_deref(),
                key.duration_ms,
            ),
            None => Vec::new(),
        };

        if parsed.is_empty() {
            self.cached_lines = mixed_script_demo_lyrics();
            self.using_demo = true;
        } else {
            self.cached_lines = parsed;
            self.using_demo = false;
        }

        self.cached_gaps = compute_interlude_gaps(&self.cached_lines);
        self.cache_key = next_key;
        self.last_active_line = None;
        self.is_user_scrolled.store(false, Ordering::Relaxed);
    }
}

fn render_interlude_indicator(
    gap: &InterludeGap,
    position_ms: u64,
    palette: &AlbumThemePalette,
) -> impl IntoElement {
    let span = gap.end_ms.saturating_sub(gap.start_ms).max(1) as f32;
    let progress = (position_ms.saturating_sub(gap.start_ms) as f32 / span).clamp(0.0, 1.0);

    let dots = (0..3).map(|i| {
        let dot_progress = ((progress * 3.0) - i as f32).clamp(0.0, 1.0);
        let size = 9.0 + 3.0 * dot_progress;
        let dot_color = lerp_rgba(
            with_alpha(palette.secondary(), 0.28),
            with_alpha(palette.primary(), 0.96),
            dot_progress,
        );
        div()
            .w(px(size))
            .h(px(size))
            .rounded_full()
            .bg(dot_color)
    });

    div()
        .id(("interlude-indicator", gap.insert_index))
        .w_full()
        .py(px(14.0))
        .flex()
        .flex_row()
        .items_center()
        .justify_center()
        .gap(px(10.0))
        .children(dots)
}

/// Build single-line text and styled `TextRun`s for a `ParsedLyricLine` using `LosslessGlow` defaults.
///
/// Guarantees that the returned `String` contains no newlines and that the sum of
/// `run.len` equals `text.len()` in UTF-8 bytes.
pub fn build_line_text_runs(
    line: &ParsedLyricLine,
    position_ms: u64,
    is_active: bool,
    is_past: bool,
    palette: &AlbumThemePalette,
    base_font: &Font,
) -> (String, Vec<TextRun>) {
    build_line_text_runs_with_options(
        line,
        position_ms,
        is_active,
        is_past,
        palette,
        base_font,
        LyricsAnimationStyle::LosslessGlow,
        SubLineMode::Below,
        SubLineMode::Below,
    )
}

/// Build single-line text and styled `TextRun`s respecting `LyricsAnimationStyle` and `SubLineMode` (`Replace`).
///
/// Guarantees that the returned `String` contains no newlines and that the sum of
/// `run.len` equals `text.len()` in UTF-8 bytes.
#[allow(clippy::too_many_arguments)]
pub fn build_line_text_runs_with_options(
    line: &ParsedLyricLine,
    position_ms: u64,
    is_active: bool,
    is_past: bool,
    palette: &AlbumThemePalette,
    base_font: &Font,
    animation_style: LyricsAnimationStyle,
    romanization_mode: SubLineMode,
    translation_mode: SubLineMode,
) -> (String, Vec<TextRun>) {
    let mut active_font = base_font.clone();
    active_font.weight = FontWeight::BOLD;

    let mut inactive_font = base_font.clone();
    inactive_font.weight = FontWeight::MEDIUM;

    let replaced_text = resolve_replaced_primary_text(line, romanization_mode, translation_mode);
    let use_syllables = is_active
        && !line.syllables.is_empty()
        && matches!(
            animation_style,
            LyricsAnimationStyle::LosslessGlow | LyricsAnimationStyle::AppleMusic
        );

    if use_syllables {
        let distributed;
        let syllables: &[LyricSyllable] = match replaced_text {
            Some(rep) => {
                distributed = distribute_syllables_for_replaced_text(rep, line);
                &distributed
            }
            None => &line.syllables,
        };

        let mut full_text = String::new();
        let mut runs = Vec::with_capacity(syllables.len());

        for syl in syllables {
            let clean = syl.text.replace(['\r', '\n'], " ");
            if clean.is_empty() {
                continue;
            }

            let progress = syllable_progress(position_ms, syl.time_ms, syl.duration_ms);
            let (color, bg_glow) = if progress <= 0.0 {
                (
                    Hsla::from(Rgba {
                        r: 1.0,
                        g: 1.0,
                        b: 1.0,
                        a: 0.36,
                    }),
                    None,
                )
            } else if progress < 1.0 {
                match animation_style {
                    LyricsAnimationStyle::LosslessGlow => {
                        let fg = lerp_rgba(
                            palette.primary(),
                            Rgba {
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 1.0,
                            },
                            0.45 + 0.55 * progress,
                        );
                        let glow_alpha =
                            (0.24 * (1.0 - (progress - 0.5).abs() * 1.2)).clamp(0.08, 0.24);
                        let bg = Hsla::from(with_alpha(palette.primary(), glow_alpha));
                        (Hsla::from(fg), Some(bg))
                    }
                    LyricsAnimationStyle::AppleMusic => {
                        let alpha = 0.40 + 0.60 * progress;
                        (
                            Hsla::from(Rgba {
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: alpha,
                            }),
                            None,
                        )
                    }
                    LyricsAnimationStyle::Minimal | LyricsAnimationStyle::Static => unreachable!(),
                }
            } else {
                (
                    Hsla::from(Rgba {
                        r: 0.98,
                        g: 0.99,
                        b: 1.0,
                        a: 0.96,
                    }),
                    None,
                )
            };

            let len = clean.len();
            full_text.push_str(&clean);
            runs.push(TextRun {
                len,
                font: active_font.clone(),
                color,
                background_color: bg_glow,
                underline: None,
                strikethrough: None,
            });
        }

        if !full_text.is_empty() {
            return (full_text, runs);
        }
    }

    let raw_display = replaced_text.unwrap_or(line.text.as_str());
    let clean_text = raw_display.replace(['\r', '\n'], " ");
    let display_text = if clean_text.trim().is_empty() {
        "•••".to_string()
    } else {
        clean_text
    };

    let (color, font) = if is_active {
        (
            Hsla::from(Rgba {
                r: 1.0,
                g: 1.0,
                b: 1.0,
                a: 1.0,
            }),
            active_font,
        )
    } else if animation_style == LyricsAnimationStyle::Static {
        (
            Hsla::from(Rgba {
                r: 0.92,
                g: 0.95,
                b: 0.98,
                a: 0.72,
            }),
            inactive_font,
        )
    } else if is_past {
        (
            Hsla::from(Rgba {
                r: 0.89,
                g: 0.92,
                b: 0.96,
                a: 0.40,
            }),
            inactive_font,
        )
    } else {
        (
            Hsla::from(Rgba {
                r: 0.89,
                g: 0.92,
                b: 0.96,
                a: 0.56,
            }),
            inactive_font,
        )
    };

    let len = display_text.len();
    (
        display_text,
        vec![TextRun {
            len,
            font,
            color,
            background_color: None,
            underline: None,
            strikethrough: None,
        }],
    )
}

fn resolve_replaced_primary_text<'a>(
    line: &'a ParsedLyricLine,
    romanization_mode: SubLineMode,
    translation_mode: SubLineMode,
) -> Option<&'a str> {
    if translation_mode == SubLineMode::Replace {
        if let Some(ref trans) = line.translation {
            let t = trans.trim();
            if !t.is_empty() && !is_identical_lyric_text(&line.text, t) {
                return Some(t);
            }
        }
    }
    if romanization_mode == SubLineMode::Replace {
        if let Some(ref rom) = line.romanized {
            let r = rom.trim();
            if !r.is_empty() {
                return Some(r);
            }
        }
    }
    None
}

fn distribute_syllables_for_replaced_text(
    replacement: &str,
    line: &ParsedLyricLine,
) -> Vec<LyricSyllable> {
    let clean = replacement.replace(['\r', '\n'], " ");
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    // Split into word tokens preserving trailing spaces; if no spaces, split per character.
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_space = false;
    for ch in trimmed.chars() {
        if ch.is_whitespace() {
            current.push(ch);
            in_space = true;
        } else {
            if in_space && !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            in_space = false;
            current.push(ch);
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }

    if tokens.len() <= 1 && trimmed.chars().count() > 1 && !trimmed.contains(' ') {
        tokens = trimmed.chars().map(|c| c.to_string()).collect();
    }

    let (start_ms, end_ms) = if let (Some(first), Some(last)) =
        (line.syllables.first(), line.syllables.last())
    {
        let s = first.time_ms;
        let e = last.time_ms.saturating_add(last.duration_ms).max(s);
        (s, e)
    } else {
        let s = line.time_ms;
        let e = line.time_ms.saturating_add(line.duration_ms).max(s);
        (s, e)
    };

    let total_dur = end_ms.saturating_sub(start_ms).max(tokens.len() as u64);
    let total_chars: usize = tokens.iter().map(|t| t.chars().count().max(1)).sum();
    let mut cursor_ms = start_ms;
    let mut out = Vec::with_capacity(tokens.len());

    for (idx, tok) in tokens.iter().enumerate() {
        let dur = if idx + 1 == tokens.len() {
            end_ms.saturating_sub(cursor_ms).max(1)
        } else {
            let weight = tok.chars().count().max(1) as u64;
            ((total_dur * weight) / total_chars.max(1) as u64).max(1)
        };
        out.push(LyricSyllable {
            text: tok.clone(),
            time_ms: cursor_ms,
            duration_ms: dur,
        });
        cursor_ms = cursor_ms.saturating_add(dur);
    }

    out
}

/// Shape the mixed-script demo lyrics through DirectWrite (`window.text_system().shape_line`)
/// to verify Latin, Japanese (Kanji/Kana), Korean (Hangul), Chinese (Hanzi), and Emoji fallback
/// without panicking.
pub fn verify_mixed_script_shaping(window: &mut Window) -> bool {
    let demo = mixed_script_demo_lyrics();
    let palette = AlbumThemePalette::fallback();
    let base_font = window.text_style().font();

    for (idx, line) in demo.iter().enumerate() {
        let mid_ms = line.time_ms + (line.duration_ms / 2);
        let (text, runs) =
            build_line_text_runs(line, mid_ms, idx == 0, false, &palette, &base_font);
        let shaped =
            window
                .text_system()
                .shape_line(SharedString::from(text), px(28.0), &runs, None);
        if shaped.width <= px(0.0) {
            return false;
        }
    }

    true
}

fn syllable_progress(position_ms: u64, start_ms: u64, duration_ms: u64) -> f32 {
    if position_ms < start_ms {
        return 0.0;
    }
    if duration_ms == 0 || position_ms >= start_ms.saturating_add(duration_ms) {
        return 1.0;
    }
    ((position_ms - start_ms) as f32 / duration_ms as f32).clamp(0.0, 1.0)
}

fn lerp_rgba(a: Rgba, b: Rgba, t: f32) -> Rgba {
    let t = t.clamp(0.0, 1.0);
    Rgba {
        r: a.r + (b.r - a.r) * t,
        g: a.g + (b.g - a.g) * t,
        b: a.b + (b.b - a.b) * t,
        a: a.a + (b.a - a.a) * t,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_line_text_runs_matches_utf8_byte_length_for_mixed_scripts() {
        let demo = mixed_script_demo_lyrics();
        let palette = AlbumThemePalette::fallback();
        let font = gpui::font(".SystemUIFont");

        for line in &demo {
            let mid_ms = line.time_ms + 900;
            let (text, runs) = build_line_text_runs(line, mid_ms, true, false, &palette, &font);
            assert!(!text.contains('\n'));
            let total_run_bytes: usize = runs.iter().map(|r| r.len).sum();
            assert_eq!(total_run_bytes, text.len());
            assert!(!runs.is_empty());
        }
    }

    #[test]
    fn test_syllable_progress_interpolation() {
        assert_eq!(syllable_progress(900, 1000, 500), 0.0);
        assert!((syllable_progress(1250, 1000, 500) - 0.5).abs() < 1e-5);
        assert_eq!(syllable_progress(1600, 1000, 500), 1.0);
    }

    #[test]
    fn test_empty_line_falls_back_to_instrumental_dots() {
        let line = ParsedLyricLine {
            id: 0,
            time_ms: 1000,
            duration_ms: 2000,
            text: "   ".to_string(),
            syllables: Vec::new(),
            romanized: None,
            translation: None,
        };
        let palette = AlbumThemePalette::fallback();
        let font = gpui::font(".SystemUIFont");

        let (text, runs) = build_line_text_runs(&line, 1500, true, false, &palette, &font);
        assert_eq!(text, "•••");
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].len, text.len());
    }

    #[test]
    fn test_replace_mode_text_and_distributed_syllable_runs() {
        let line = ParsedLyricLine {
            id: 0,
            time_ms: 1_000,
            duration_ms: 3_000,
            text: "光と影".to_string(),
            syllables: vec![
                LyricSyllable {
                    text: "光".to_string(),
                    time_ms: 1_000,
                    duration_ms: 1_000,
                },
                LyricSyllable {
                    text: "と影".to_string(),
                    time_ms: 2_000,
                    duration_ms: 2_000,
                },
            ],
            romanized: Some("hikari to kage".to_string()),
            translation: Some("Light and shadow".to_string()),
        };
        let palette = AlbumThemePalette::fallback();
        let font = gpui::font(".SystemUIFont");

        let (rom_text, rom_runs) = build_line_text_runs_with_options(
            &line,
            2_100,
            true,
            false,
            &palette,
            &font,
            LyricsAnimationStyle::LosslessGlow,
            SubLineMode::Replace,
            SubLineMode::Off,
        );
        assert_eq!(rom_text, "hikari to kage");
        assert_eq!(rom_runs.len(), 3);
        assert_eq!(rom_runs.iter().map(|r| r.len).sum::<usize>(), rom_text.len());

        let (trans_text, trans_runs) = build_line_text_runs_with_options(
            &line,
            2_100,
            true,
            false,
            &palette,
            &font,
            LyricsAnimationStyle::AppleMusic,
            SubLineMode::Replace,
            SubLineMode::Replace,
        );
        assert_eq!(trans_text, "Light and shadow");
        assert_eq!(trans_runs.len(), 3);
        assert_eq!(
            trans_runs.iter().map(|r| r.len).sum::<usize>(),
            trans_text.len()
        );
        assert!(trans_runs.iter().all(|r| r.background_color.is_none()));

        let (minimal_text, minimal_runs) = build_line_text_runs_with_options(
            &line,
            2_100,
            true,
            false,
            &palette,
            &font,
            LyricsAnimationStyle::Minimal,
            SubLineMode::Off,
            SubLineMode::Replace,
        );
        assert_eq!(minimal_text, "Light and shadow");
        assert_eq!(minimal_runs.len(), 1);
        assert_eq!(minimal_runs[0].len, minimal_text.len());
    }

    #[test]
    fn test_is_interlude_active_tracks_gaps() {
        let mut view = LyricsView::new();
        view.cached_lines = vec![
            ParsedLyricLine {
                id: 0,
                time_ms: 5_000,
                duration_ms: 2_000,
                text: "Line one".to_string(),
                syllables: Vec::new(),
                romanized: None,
                translation: None,
            },
            ParsedLyricLine {
                id: 1,
                time_ms: 13_000,
                duration_ms: 2_000,
                text: "Line two".to_string(),
                syllables: Vec::new(),
                romanized: None,
                translation: None,
            },
        ];
        view.cached_gaps = compute_interlude_gaps(&view.cached_lines);

        assert!(view.is_interlude_active(2_500));
        assert!(!view.is_interlude_active(5_500));
        assert!(view.is_interlude_active(9_000));
        assert!(!view.is_interlude_active(13_500));
    }
}
