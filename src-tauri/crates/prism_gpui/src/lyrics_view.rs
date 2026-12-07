use crate::lyrics_parser::{
    active_line_index, mixed_script_demo_lyrics, parse_lyrics, ParsedLyricLine,
};
use crate::player_state::PlayerState;
use crate::theme::{with_alpha, AlbumThemePalette};
use gpui::{
    div, prelude::*, px, rgba, App, Entity, Font, FontWeight, Hsla, IntoElement, Rgba,
    ScrollHandle, SharedString, StyledText, TextRun, Window,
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
    using_demo: bool,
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
            using_demo: false,
            show_romanization: true,
            show_translation: true,
        }
    }

    pub fn cached_lines(&self) -> &[ParsedLyricLine] {
        &self.cached_lines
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

    /// Render the scrollable Lossless Glow lyrics panel bound to `player`.
    pub fn render_lyrics(
        &mut self,
        player: &Entity<PlayerState>,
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

        if active_idx != self.last_active_line {
            if let Some(idx) = active_idx {
                self.scroll_handle.scroll_to_item(idx);
            }
            self.last_active_line = active_idx;
        }

        let base_font = window.text_style().font();
        let primary = palette.primary();
        let secondary = palette.secondary();
        let using_demo = self.using_demo;
        let show_romanization = self.show_romanization;
        let show_translation = self.show_translation;

        let line_elements: Vec<_> = lines
            .iter()
            .enumerate()
            .map(|(idx, line)| {
                let is_active = active_idx == Some(idx);
                let is_past = active_idx.is_some_and(|active| idx < active);

                let (rendered_text, runs) = build_line_text_runs(
                    line,
                    position_ms,
                    is_active,
                    is_past,
                    &palette,
                    &base_font,
                );

                let seek_ms = line.time_ms;
                let player_for_click = player.clone();

                let mut row = div()
                    .id(("lyric-line", idx))
                    .w_full()
                    .px(px(20.0))
                    .py(px(if is_active { 14.0 } else { 10.0 }))
                    .rounded(px(16.0))
                    .flex()
                    .flex_col()
                    .gap(px(5.0));

                if is_active {
                    row = row
                        .bg(with_alpha(primary, 0.14))
                        .border_1()
                        .border_color(with_alpha(secondary, 0.36));
                } else {
                    row = row.hover(|s| s.bg(rgba(0xffffff0e)));
                }

                if is_synced {
                    row = row.cursor_pointer().on_click(move |_, _, cx| {
                        player_for_click.update(cx, |p, _| p.seek_ms(seek_ms));
                    });
                }

                let primary_size = if is_active { px(30.0) } else { px(23.0) };
                let primary_line_height = if is_active { px(38.0) } else { px(31.0) };

                row = row.child(
                    div()
                        .w_full()
                        .text_size(primary_size)
                        .line_height(primary_line_height)
                        .child(StyledText::new(SharedString::from(rendered_text)).with_runs(runs)),
                );

                if show_romanization {
                    if let Some(ref rom) = line.romanized {
                        row = row.child(
                            div()
                                .w_full()
                                .text_size(px(14.0))
                                .line_height(px(20.0))
                                .text_color(with_alpha(secondary, if is_active { 0.92 } else { 0.48 }))
                                .child(rom.clone()),
                        );
                    }
                }

                if show_translation {
                    if let Some(ref trans) = line.translation {
                        row = row.child(
                            div()
                                .w_full()
                                .text_size(px(14.0))
                                .line_height(px(20.0))
                                .text_color(rgba(if is_active { 0xe2e8f0d9 } else { 0x94a3b870 }))
                                .child(trans.clone()),
                        );
                    }
                }

                row
            })
            .collect();

        div()
            .flex_1()
            .h_full()
            .rounded(px(20.0))
            .bg(rgba(0xffffff0a))
            .border_1()
            .border_color(rgba(0xffffff14))
            .p(px(24.0))
            .flex()
            .flex_col()
            .gap(px(14.0))
            .overflow_hidden()
            .child(
                div()
                    .w_full()
                    .flex()
                    .items_center()
                    .justify_between()
                    .px(px(8.0))
                    .child(
                        div()
                            .text_size(px(12.0))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(with_alpha(secondary, 0.85))
                            .child("LYRICS • LOSSLESS GLOW"),
                    )
                    .when(using_demo, |el| {
                        el.child(
                            div()
                                .px(px(10.0))
                                .py(px(3.0))
                                .rounded(px(999.0))
                                .bg(with_alpha(primary, 0.20))
                                .border_1()
                                .border_color(with_alpha(secondary, 0.35))
                                .text_size(px(11.0))
                                .text_color(rgba(0xf8fafccc))
                                .child("MIXED-SCRIPT DEMO"),
                        )
                    }),
            )
            .child(
                div()
                    .id("lyrics-scroll-container")
                    .flex_1()
                    .w_full()
                    .overflow_y_scroll()
                    .track_scroll(&self.scroll_handle)
                    .flex()
                    .flex_col()
                    .gap(px(6.0))
                    .pr(px(6.0))
                    .children(line_elements),
            )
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

        self.cache_key = next_key;
        self.last_active_line = None;
    }
}

/// Build single-line text and styled `TextRun`s for a `ParsedLyricLine`.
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
    let mut active_font = base_font.clone();
    active_font.weight = FontWeight::BOLD;

    let mut inactive_font = base_font.clone();
    inactive_font.weight = FontWeight::MEDIUM;

    if is_active && !line.syllables.is_empty() {
        let mut full_text = String::new();
        let mut runs = Vec::with_capacity(line.syllables.len());

        for syl in &line.syllables {
            let clean = syl.text.replace(['\r', '\n'], " ");
            if clean.is_empty() {
                continue;
            }

            let progress = syllable_progress(position_ms, syl.time_ms, syl.duration_ms);
            let (color, bg_glow) = if progress <= 0.0 {
                // Upcoming syllable on active line: dimmed white.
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
                // Actively singing syllable: interpolate primary accent -> pure white with soft glow.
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
                let glow_alpha = (0.24 * (1.0 - (progress - 0.5).abs() * 1.2)).clamp(0.08, 0.24);
                let bg = Hsla::from(with_alpha(palette.primary(), glow_alpha));
                (Hsla::from(fg), Some(bg))
            } else {
                // Settled past syllable on active line.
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

    let clean_text = line.text.replace(['\r', '\n'], " ");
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
}
