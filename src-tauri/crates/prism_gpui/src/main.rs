pub mod background;
pub mod lyrics_parser;
pub mod lyrics_view;
pub mod player_state;
pub mod theme;
pub mod wavy_slider;

use crate::lyrics_view::LyricsView;
use crate::player_state::{parse_launch_args, PlayerState};
use crate::theme::with_alpha;
use crate::wavy_slider::WavyAudioSlider;
use gpui::{
    div, img, linear_color_stop, linear_gradient, prelude::*, px, rgb, rgba, size, Application,
    Bounds, ColorSpace, Context, Entity, FocusHandle, IntoElement, KeyDownEvent, ObjectFit,
    Render, Window, WindowBackgroundAppearance, WindowBounds, WindowOptions,
};
use std::sync::Arc;
use std::time::Duration;

struct PrismPlayerShell {
    player: Entity<PlayerState>,
    lyrics_view: LyricsView,
    slider: WavyAudioSlider,
    wavy_enabled: bool,
    wavy_off_timer_active: bool,
    focus_handle: FocusHandle,
}

impl PrismPlayerShell {
    fn new(player: Entity<PlayerState>, wavy_enabled: bool, cx: &mut Context<Self>) -> Self {
        Self {
            player,
            lyrics_view: LyricsView::new(),
            slider: WavyAudioSlider::new(),
            wavy_enabled,
            wavy_off_timer_active: false,
            focus_handle: cx.focus_handle(),
        }
    }
}

impl Render for PrismPlayerShell {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let state = self.player.read(cx);
        let is_playing = state.is_playing;
        let palette = state.palette.clone();
        let cover_art = state.cover_art.clone();
        let blurred_bg = state.blurred_bg.clone();
        let position_ms = state.current_position_ms();

        let (title, artist, album, duration_ms) = match &state.current_track {
            Some(track) => (
                track.title.clone(),
                track.artist.clone(),
                track.album.clone(),
                track.duration_ms,
            ),
            None => (
                "No Track Loaded".to_string(),
                "Pass --track <path> or launch Prism".to_string(),
                "Prism GPUI".to_string(),
                0,
            ),
        };

        // Pace VSync frames only when actively playing AND WavyAudioSlider is ON.
        // When Wavy is OFF, avoid spinning 239 Hz; use a light 100ms timer for lyric/time ticks.
        if is_playing && self.wavy_enabled {
            window.request_animation_frame();
        } else if is_playing && !self.wavy_off_timer_active {
            self.wavy_off_timer_active = true;
            cx.spawn(async move |this, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(100))
                    .await;
                let _ = this.update(cx, |shell, cx| {
                    shell.wavy_off_timer_active = false;
                    cx.notify();
                });
            })
            .detach();
        }

        let player_for_seek = self.player.clone();
        let on_seek: Arc<dyn Fn(u64, &mut Window, &mut gpui::App) + Send + Sync> =
            Arc::new(move |ms, _window, cx| {
                player_for_seek.update(cx, |p, _| p.seek_ms(ms));
            });

        let wavy_enabled = self.wavy_enabled;
        let slider_el = self.slider.render(
            position_ms,
            duration_ms,
            is_playing,
            wavy_enabled,
            &palette,
            on_seek,
            window,
            cx,
        );
        let lyrics_el = self.lyrics_view.render_lyrics(&self.player, window, cx);

        let primary = palette.primary();
        let secondary = palette.secondary();
        let stop_0 = with_alpha(palette.stops[0], 0.86);
        let stop_2 = with_alpha(palette.stops[2], 0.52);
        let stop_3 = with_alpha(palette.stops[3], 0.42);
        let stop_5 = with_alpha(palette.stops[5], 0.30);

        div()
            .id("prism-gpui-shell")
            .track_focus(&self.focus_handle)
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, _window, cx| {
                match event.keystroke.key.as_str() {
                    "w" | "W" => {
                        this.wavy_enabled = !this.wavy_enabled;
                        cx.notify();
                    }
                    "space" => {
                        this.player.update(cx, |p, _| p.toggle_play());
                        cx.notify();
                    }
                    _ => {}
                }
            }))
            .relative()
            .size_full()
            .overflow_hidden()
            .bg(rgb(0x0b0d14))
            .text_color(rgb(0xf8fafc))
            // Layer 1: Downscaled blurred album-art backdrop
            .when_some(blurred_bg, |el, bg| {
                el.child(
                    div()
                        .absolute()
                        .inset_0()
                        .child(img(bg).size_full().object_fit(ObjectFit::Cover)),
                )
            })
            // Layer 2: 6-stop ambient palette gradient overlay + dark legibility scrim
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .bg(linear_gradient(
                        135.0,
                        linear_color_stop(stop_0, 0.0),
                        linear_color_stop(stop_2, 1.0),
                    )
                    .color_space(ColorSpace::Oklab)),
            )
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .bg(linear_gradient(
                        315.0,
                        linear_color_stop(stop_3, 0.0),
                        linear_color_stop(stop_5, 1.0),
                    )
                    .color_space(ColorSpace::Oklab)),
            )
            .child(div().absolute().inset_0().bg(rgba(0x090b1099)))
            // Layer 3: Foreground layout (Left: Art + Metadata + Transport | Right: LyricsView slot)
            .child(
                div()
                    .relative()
                    .size_full()
                    .flex()
                    .flex_row()
                    .gap(px(40.0))
                    .p(px(40.0))
                    // Left column: Album card, metadata, slider placeholder, transport controls
                    .child(
                        div()
                            .w(px(380.0))
                            .h_full()
                            .flex()
                            .flex_col()
                            .justify_center()
                            .gap(px(20.0))
                            // Foreground Album Art Card
                            .child(
                                div()
                                    .w(px(360.0))
                                    .h(px(360.0))
                                    .rounded(px(20.0))
                                    .overflow_hidden()
                                    .bg(with_alpha(palette.stops[1], 0.65))
                                    .border_1()
                                    .border_color(rgba(0xffffff22))
                                    .shadow_lg()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .map(|card| {
                                        if let Some(art) = cover_art {
                                            card.child(
                                                img(art).size_full().object_fit(ObjectFit::Cover),
                                            )
                                        } else {
                                            card.child(
                                                div()
                                                    .text_size(px(16.0))
                                                    .text_color(rgba(0xffffff88))
                                                    .child("No Cover Art"),
                                            )
                                        }
                                    }),
                            )
                            // Track Metadata
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(4.0))
                                    .child(
                                        div()
                                            .text_size(px(24.0))
                                            .font_weight(gpui::FontWeight::BOLD)
                                            .truncate()
                                            .child(title),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(16.0))
                                            .text_color(rgba(0xe2e8f0cc))
                                            .truncate()
                                            .child(artist),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(13.0))
                                            .text_color(rgba(0x94a3b8aa))
                                            .truncate()
                                            .child(album),
                                    ),
                            )
                            // WavyAudioSlider
                            .child(
                                div()
                                    .w_full()
                                    .flex()
                                    .flex_col()
                                    .gap(px(6.0))
                                    .child(slider_el)
                                    .child(
                                        div()
                                            .w_full()
                                            .flex()
                                            .justify_between()
                                            .items_center()
                                            .text_size(px(12.0))
                                            .text_color(rgba(0xcbd5e1aa))
                                            .child(format_duration_ms(position_ms))
                                            .child(
                                                div()
                                                    .id("wavy-toggle-pill")
                                                    .px(px(8.0))
                                                    .py(px(2.0))
                                                    .rounded(px(999.0))
                                                    .bg(rgba(0xffffff12))
                                                    .cursor_pointer()
                                                    .text_size(px(11.0))
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.wavy_enabled = !this.wavy_enabled;
                                                        cx.notify();
                                                    }))
                                                    .child(if wavy_enabled {
                                                        "Wavy: ON (W)"
                                                    } else {
                                                        "Wavy: OFF (W)"
                                                    }),
                                            )
                                            .child(format_duration_ms(duration_ms)),
                                    ),
                            )
                            // Transport Controls (Prev, Play/Pause, Next)
                            .child(
                                div()
                                    .w_full()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .gap(px(16.0))
                                    .child(
                                        div()
                                            .id("btn-prev")
                                            .px(px(18.0))
                                            .py(px(10.0))
                                            .rounded(px(999.0))
                                            .bg(rgba(0xffffff16))
                                            .hover(|s| s.bg(rgba(0xffffff28)))
                                            .cursor_pointer()
                                            .text_size(px(14.0))
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.player.update(cx, |p, _| p.prev_track());
                                                cx.notify();
                                            }))
                                            .child("Prev"),
                                    )
                                    .child(
                                        div()
                                            .id("btn-play-pause")
                                            .px(px(28.0))
                                            .py(px(12.0))
                                            .rounded(px(999.0))
                                            .bg(primary)
                                            .hover(|s| s.bg(secondary))
                                            .cursor_pointer()
                                            .text_size(px(15.0))
                                            .font_weight(gpui::FontWeight::SEMIBOLD)
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.player.update(cx, |p, _| p.toggle_play());
                                                cx.notify();
                                            }))
                                            .child(if is_playing { "Pause" } else { "Play" }),
                                    )
                                    .child(
                                        div()
                                            .id("btn-next")
                                            .px(px(18.0))
                                            .py(px(10.0))
                                            .rounded(px(999.0))
                                            .bg(rgba(0xffffff16))
                                            .hover(|s| s.bg(rgba(0xffffff28)))
                                            .cursor_pointer()
                                            .text_size(px(14.0))
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.player.update(cx, |p, _| p.next_track());
                                                cx.notify();
                                            }))
                                            .child("Next"),
                                    ),
                            ),
                    )
                    // Right column: Karaoke LyricsView
                    .child(
                        div()
                            .flex_1()
                            .h_full()
                            .rounded(px(20.0))
                            .bg(rgba(0xffffff0a))
                            .border_1()
                            .border_color(rgba(0xffffff14))
                            .overflow_hidden()
                            .child(lyrics_el),
                    ),
            )
    }
}

fn format_duration_ms(ms: u64) -> String {
    let total_secs = ms / 1000;
    let mins = total_secs / 60;
    let secs = total_secs % 60;
    format!("{}:{:02}", mins, secs)
}

fn main() {
    let args = parse_launch_args(std::env::args());
    let wavy_enabled = !args.wavy_off;
    let fullscreen = args.fullscreen;

    Application::new().run(move |cx| {
        let player = cx.new(|_| PlayerState::new(args.clone()));
        let window_bounds = if fullscreen {
            WindowBounds::Fullscreen(Bounds::centered(None, size(px(1920.0), px(1080.0)), cx))
        } else {
            WindowBounds::Windowed(Bounds::centered(None, size(px(1280.0), px(800.0)), cx))
        };

        cx.open_window(
            WindowOptions {
                window_bounds: Some(window_bounds),
                window_background: WindowBackgroundAppearance::Opaque,
                ..Default::default()
            },
            |window, cx| {
                let shell = cx.new(|cx| PrismPlayerShell::new(player.clone(), wavy_enabled, cx));
                let focus = shell.read(cx).focus_handle.clone();
                window.focus(&focus);
                shell
            },
        )
        .expect("open prism_gpui window");
    });
}
