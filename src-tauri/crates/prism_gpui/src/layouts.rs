use crate::icons::{icon_svg, PrismIcon};
use crate::player_state::RepeatMode;
use crate::theme::{with_alpha, AlbumThemePalette};
use crate::wavy_slider::format_time_mm_ss;
use gpui::{
    div, img, prelude::*, px, rgb, rgba, AnyElement, App, FontWeight, IntoElement, ObjectFit,
    RenderImage, Window,
};
use std::sync::Arc;

/// Clamp `preferred` between `min_val` and `max_val`.
pub fn clamp_px(min_val: f32, preferred: f32, max_val: f32) -> f32 {
    preferred.clamp(min_val, max_val)
}

/// Compute a strictly 1:1 square album art side length for the Split layout's left column
/// so it never overflows vertically or horizontally.
pub fn compute_split_art_size(viewport_w: f32, viewport_h: f32) -> f32 {
    let half_w = (viewport_w * 0.5 - 96.0).max(160.0);
    // Reserve vertical space for header (~64px), outer padding (~48px), and metadata+seekbar+controls (~260px).
    let avail_h = (viewport_h - 372.0).max(160.0);
    half_w.min(avail_h).clamp(160.0, 520.0)
}

/// Shared track/playback state needed by both `render_split_layout` and `render_centered_layout`.
pub struct LyricsLayoutProps<'a> {
    pub title: &'a str,
    pub artist: &'a str,
    pub album: &'a str,
    pub cover_art: Option<Arc<RenderImage>>,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub is_playing: bool,
    pub shuffle_enabled: bool,
    pub repeat_mode: RepeatMode,
    pub controls_visible: bool,
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub palette: &'a AlbumThemePalette,
}

/// Shared action callbacks for both `render_split_layout` and `render_centered_layout`.
pub struct LyricsLayoutCallbacks {
    pub on_toggle_play: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_prev_track: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_next_track: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_toggle_shuffle: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_cycle_repeat: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_switch_to_centered: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_switch_to_split: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
}

fn render_seekbar_row(slider_el: AnyElement, position_ms: u64, duration_ms: u64) -> AnyElement {
    div()
        .w_full()
        .flex()
        .items_center()
        .gap(px(12.0))
        .child(
            div()
                .min_w(px(44.0))
                .font_family("Consolas")
                .text_size(px(13.0))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xa1a1aa))
                .child(format_time_mm_ss(position_ms)),
        )
        .child(div().flex_1().min_w(px(90.0)).child(slider_el))
        .child(
            div()
                .min_w(px(44.0))
                .flex()
                .justify_end()
                .font_family("Consolas")
                .text_size(px(13.0))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(rgb(0xa1a1aa))
                .child(format_time_mm_ss(duration_ms)),
        )
        .into_any_element()
}

fn render_transport_buttons(
    props: &LyricsLayoutProps<'_>,
    cb: &LyricsLayoutCallbacks,
    play_size: f32,
    controls_interactive: bool,
) -> AnyElement {
    let primary = props.palette.primary();
    let secondary = props.palette.secondary();
    let primary_text = props.palette.primary_text();

    let shuffle_color = if props.shuffle_enabled {
        primary
    } else {
        rgb(0xa1a1aa)
    };
    let repeat_active = props.repeat_mode != RepeatMode::Off;
    let repeat_color = if repeat_active {
        primary
    } else {
        rgb(0xa1a1aa)
    };
    let repeat_icon = if props.repeat_mode == RepeatMode::One {
        PrismIcon::Repeat1
    } else {
        PrismIcon::Repeat
    };
    let play_icon = if props.is_playing {
        PrismIcon::Pause
    } else {
        PrismIcon::Play
    };

    let on_shuffle = cb.on_toggle_shuffle.clone();
    let on_prev = cb.on_prev_track.clone();
    let on_play = cb.on_toggle_play.clone();
    let on_next = cb.on_next_track.clone();
    let on_repeat = cb.on_cycle_repeat.clone();

    let mut shuffle_btn = div()
        .id("btn-transport-shuffle")
        .w(px(36.0))
        .h(px(36.0))
        .rounded(px(999.0))
        .bg(if props.shuffle_enabled {
            with_alpha(primary, 0.16)
        } else {
            rgba(0x00000000)
        })
        .hover(|s| s.bg(rgba(0xffffff14)))
        .flex()
        .items_center()
        .justify_center();
    if controls_interactive {
        shuffle_btn = shuffle_btn
            .cursor_pointer()
            .on_click(move |_, window, cx| on_shuffle(window, cx));
    }

    let mut prev_btn = div()
        .id("btn-transport-prev")
        .w(px(38.0))
        .h(px(38.0))
        .rounded(px(999.0))
        .hover(|s| s.bg(rgba(0xffffff14)))
        .flex()
        .items_center()
        .justify_center();
    if controls_interactive {
        prev_btn = prev_btn
            .cursor_pointer()
            .on_click(move |_, window, cx| on_prev(window, cx));
    }

    let mut play_btn = div()
        .id("btn-transport-play")
        .w(px(play_size))
        .h(px(play_size))
        .rounded(px(999.0))
        .bg(primary)
        .hover(move |s| s.bg(secondary))
        .shadow_lg()
        .flex()
        .items_center()
        .justify_center();
    if controls_interactive {
        play_btn = play_btn
            .cursor_pointer()
            .on_click(move |_, window, cx| on_play(window, cx));
    }

    let mut next_btn = div()
        .id("btn-transport-next")
        .w(px(38.0))
        .h(px(38.0))
        .rounded(px(999.0))
        .hover(|s| s.bg(rgba(0xffffff14)))
        .flex()
        .items_center()
        .justify_center();
    if controls_interactive {
        next_btn = next_btn
            .cursor_pointer()
            .on_click(move |_, window, cx| on_next(window, cx));
    }

    let mut repeat_btn = div()
        .id("btn-transport-repeat")
        .w(px(36.0))
        .h(px(36.0))
        .rounded(px(999.0))
        .bg(if repeat_active {
            with_alpha(primary, 0.16)
        } else {
            rgba(0x00000000)
        })
        .hover(|s| s.bg(rgba(0xffffff14)))
        .flex()
        .items_center()
        .justify_center();
    if controls_interactive {
        repeat_btn = repeat_btn
            .cursor_pointer()
            .on_click(move |_, window, cx| on_repeat(window, cx));
    }

    div()
        .flex()
        .items_center()
        .gap(px(10.0))
        .flex_shrink_0()
        .child(shuffle_btn.child(icon_svg(PrismIcon::Shuffle, 17.0, shuffle_color)))
        .child(prev_btn.child(icon_svg(PrismIcon::SkipBack, 20.0, rgb(0xe4e4e7))))
        .child(play_btn.child(icon_svg(play_icon, (play_size * 0.45).round(), primary_text)))
        .child(next_btn.child(icon_svg(PrismIcon::SkipForward, 20.0, rgb(0xe4e4e7))))
        .child(repeat_btn.child(icon_svg(repeat_icon, 17.0, repeat_color)))
        .into_any_element()
}

/// Render the 50% / 50% Split layout matching `src/components/lyrics/LyricsSplitLayout.tsx` 1:1.
pub fn render_split_layout(
    props: LyricsLayoutProps<'_>,
    cb: LyricsLayoutCallbacks,
    slider_el: AnyElement,
    volume_el: AnyElement,
    lyrics_el: AnyElement,
) -> impl IntoElement {
    let primary = props.palette.primary();
    let art_size = compute_split_art_size(props.viewport_w, props.viewport_h);
    let title_size = clamp_px(25.6, props.viewport_w * 0.028, 44.0);
    let artist_size = clamp_px(16.8, props.viewport_w * 0.016, 22.4);
    let album_size = clamp_px(14.4, props.viewport_w * 0.013, 18.4);

    let on_art_click = cb.on_switch_to_centered.clone();
    let on_pill_click = cb.on_switch_to_centered.clone();
    let transport = render_transport_buttons(&props, &cb, 48.0, props.controls_visible);

    div()
        .flex_1()
        .min_h_0()
        .w_full()
        .flex()
        .flex_row()
        .gap(px(24.0))
        // Left Column (50%): 1:1 Album Art + Track Info + Seekbar + Transport/Volume
        .child(
            div()
                .w_1_2()
                .h_full()
                .min_w_0()
                .min_h_0()
                .px(px(32.0))
                .py(px(12.0))
                .flex()
                .flex_col()
                .items_center()
                .justify_between()
                // Top flex_1: strictly 1:1 square album art with hover "Fullscreen View" pill
                .child(
                    div()
                        .flex_1()
                        .min_h_0()
                        .min_w_0()
                        .w_full()
                        .p(px(12.0))
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(
                            div()
                                .id("split-album-art-card")
                                .group("split-art")
                                .relative()
                                .w(px(art_size))
                                .h(px(art_size))
                                .rounded(px(22.0))
                                .overflow_hidden()
                                .cursor_pointer()
                                .flex()
                                .items_center()
                                .justify_center()
                                .on_click(move |_, window, cx| on_art_click(window, cx))
                                .map(|card| {
                                    if let Some(art) = props.cover_art.clone() {
                                        card.child(
                                            img(art).size_full().object_fit(ObjectFit::Cover),
                                        )
                                    } else {
                                        card.bg(rgb(0x18181b)).child(icon_svg(
                                            PrismIcon::Mic2,
                                            56.0,
                                            rgb(0x71717a),
                                        ))
                                    }
                                })
                                .child(
                                    div()
                                        .absolute()
                                        .inset_0()
                                        .bg(rgba(0x00000040))
                                        .opacity(0.0)
                                        .group_hover("split-art", |s| s.opacity(1.0))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .child(
                                            div()
                                                .id("btn-fullscreen-view-pill")
                                                .px(px(16.0))
                                                .py(px(10.0))
                                                .rounded(px(999.0))
                                                .bg(rgba(0x000000cc))
                                                .border_1()
                                                .border_color(rgba(0xffffff40))
                                                .shadow_lg()
                                                .flex()
                                                .items_center()
                                                .gap(px(8.0))
                                                .cursor_pointer()
                                                .on_click(move |_, window, cx| {
                                                    cx.stop_propagation();
                                                    on_pill_click(window, cx);
                                                })
                                                .child(icon_svg(PrismIcon::Minimize2, 16.0, primary))
                                                .child(
                                                    div()
                                                        .text_size(px(12.0))
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(rgb(0xffffff))
                                                        .child("Fullscreen View"),
                                                ),
                                        ),
                                ),
                        ),
                )
                // Bottom flex_shrink_0: Metadata + Seekbar + Separator + Transport & Volume
                .child(
                    div()
                        .flex_shrink_0()
                        .w_full()
                        .max_w(px(860.0))
                        .flex()
                        .flex_col()
                        .gap(px(8.0))
                        .pt(px(8.0))
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(4.0))
                                .min_w_0()
                                .child(
                                    div()
                                        .text_size(px(title_size))
                                        .font_weight(FontWeight::BLACK)
                                        .text_color(rgb(0xffffff))
                                        .truncate()
                                        .child(props.title.to_string()),
                                )
                                .child(
                                    div()
                                        .text_size(px(artist_size))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(rgb(0xe4e4e7))
                                        .truncate()
                                        .child(props.artist.to_string()),
                                )
                                .when(!props.album.is_empty(), |el| {
                                    el.child(
                                        div()
                                            .text_size(px(album_size))
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(rgb(0xa1a1aa))
                                            .truncate()
                                            .child(props.album.to_string()),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .mt(px(8.0))
                                .child(render_seekbar_row(
                                    slider_el,
                                    props.position_ms,
                                    props.duration_ms,
                                )),
                        )
                        .child(
                            div()
                                .w_full()
                                .mt(px(6.0))
                                .pt(px(14.0))
                                .border_t_1()
                                .border_color(rgba(0xffffff1a))
                                .opacity(if props.controls_visible { 1.0 } else { 0.0 })
                                .flex()
                                .items_center()
                                .justify_between()
                                .gap(px(12.0))
                                .child(transport)
                                .child(volume_el),
                        ),
                ),
        )
        // Right Column (50%): Floating Centered Lyrics
        .child(
            div()
                .w_1_2()
                .h_full()
                .min_w_0()
                .min_h_0()
                .overflow_hidden()
                .child(lyrics_el),
        )
}

/// Render the Centered Fullscreen Lyrics layout matching `src/components/lyrics/LyricsCenteredLayout.tsx` 1:1.
pub fn render_centered_layout(
    props: LyricsLayoutProps<'_>,
    cb: LyricsLayoutCallbacks,
    slider_el: AnyElement,
    volume_el: AnyElement,
    lyrics_el: AnyElement,
) -> impl IntoElement {
    let primary = props.palette.primary();
    let on_split = cb.on_switch_to_split.clone();
    let transport = render_transport_buttons(&props, &cb, 42.0, props.controls_visible);

    let mut split_btn = div()
        .id("btn-switch-to-split")
        .px(px(12.0))
        .py(px(8.0))
        .rounded(px(999.0))
        .bg(rgba(0xffffff12))
        .border_1()
        .border_color(rgba(0xffffff1a))
        .hover(|s| s.bg(rgba(0xffffff24)))
        .flex()
        .items_center()
        .gap(px(6.0))
        .flex_shrink_0();
    if props.controls_visible {
        split_btn = split_btn
            .cursor_pointer()
            .on_click(move |_, window, cx| on_split(window, cx));
    }

    div()
        .flex_1()
        .min_h_0()
        .w_full()
        .flex()
        .flex_col()
        // Full-width centered lyrics
        .child(
            div()
                .flex_1()
                .min_h_0()
                .w_full()
                .overflow_hidden()
                .child(lyrics_el),
        )
        // Compact bottom bar: cover art thumbnail + Title/Artist + Seekbar + Transport + Volume + "Split View"
        .child(
            div()
                .flex_shrink_0()
                .w_full()
                .pt(px(10.0))
                .flex()
                .items_center()
                .justify_between()
                .gap(px(16.0))
                // Left: Small square cover art thumbnail + Title / Artist
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(12.0))
                        .min_w(px(180.0))
                        .max_w(px(280.0))
                        .flex_shrink_0()
                        .child(
                            div()
                                .w(px(52.0))
                                .h(px(52.0))
                                .rounded(px(12.0))
                                .overflow_hidden()
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .justify_center()
                                .map(|thumb| {
                                    if let Some(art) = props.cover_art.clone() {
                                        thumb.child(
                                            img(art).size_full().object_fit(ObjectFit::Cover),
                                        )
                                    } else {
                                        thumb.bg(rgb(0x18181b)).child(icon_svg(
                                            PrismIcon::Mic2,
                                            22.0,
                                            rgb(0x71717a),
                                        ))
                                    }
                                }),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .min_w_0()
                                .flex_1()
                                .child(
                                    div()
                                        .text_size(px(14.0))
                                        .font_weight(FontWeight::EXTRA_BOLD)
                                        .text_color(rgb(0xffffff))
                                        .truncate()
                                        .child(props.title.to_string()),
                                )
                                .child(
                                    div()
                                        .text_size(px(12.0))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(rgb(0xd4d4d8))
                                        .truncate()
                                        .child(props.artist.to_string()),
                                ),
                        ),
                )
                // Center/Right: Floating glass pill with Transport + Seekbar + Volume + Split View toggle
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .px(px(18.0))
                        .py(px(8.0))
                        .rounded(px(999.0))
                        .bg(rgba(0x121218cc))
                        .border_1()
                        .border_color(rgba(0xffffff1a))
                        .shadow_lg()
                        .opacity(if props.controls_visible { 1.0 } else { 0.0 })
                        .flex()
                        .items_center()
                        .gap(px(16.0))
                        .child(transport)
                        .child(
                            div()
                                .flex_1()
                                .min_w(px(140.0))
                                .child(render_seekbar_row(
                                    slider_el,
                                    props.position_ms,
                                    props.duration_ms,
                                )),
                        )
                        .child(volume_el)
                        .child(
                            split_btn
                                .child(icon_svg(PrismIcon::Columns2, 16.0, primary))
                                .child(
                                    div()
                                        .text_size(px(12.0))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(rgb(0xffffff))
                                        .child("Split View"),
                                ),
                        ),
                ),
        )
}

#[cfg(test)]
mod tests {
    use super::{clamp_px, compute_split_art_size};

    #[test]
    fn test_clamp_px() {
        assert_eq!(clamp_px(16.0, 10.0, 44.0), 16.0);
        assert_eq!(clamp_px(16.0, 28.0, 44.0), 28.0);
        assert_eq!(clamp_px(16.0, 60.0, 44.0), 44.0);
    }

    #[test]
    fn test_compute_split_art_size_stays_square_and_bounded() {
        let small = compute_split_art_size(800.0, 600.0);
        assert!((160.0..=520.0).contains(&small));

        let desktop = compute_split_art_size(1280.0, 800.0);
        assert!((350.0..=520.0).contains(&desktop));

        let ultrawide_short = compute_split_art_size(2560.0, 650.0);
        assert!(ultrawide_short <= 280.0);
    }
}
