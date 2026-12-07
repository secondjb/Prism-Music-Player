pub mod background;
pub mod icons;
pub mod lyrics_parser;
pub mod lyrics_view;
pub mod player_state;
pub mod settings;
pub mod settings_modal;
pub mod theme;
pub mod wavy_slider;

use crate::lyrics_parser::next_lyric_wake_delay_ms;
use crate::lyrics_view::LyricsView;
use crate::player_state::{parse_launch_args, PlayerState};
use crate::theme::with_alpha;
use crate::wavy_slider::WavyAudioSlider;
use gpui::{
    div, img, prelude::*, px, rgb, rgba, size, Application, Bounds, Context, Entity, FocusHandle,
    IntoElement, KeyDownEvent, ObjectFit, Render, Window, WindowBackgroundAppearance, WindowBounds,
    WindowOptions,
};
use std::sync::Arc;
use std::time::Duration;

struct PrismPlayerShell {
    player: Entity<PlayerState>,
    lyrics_view: LyricsView,
    slider: WavyAudioSlider,
    wavy_enabled: bool,
    scheduled_wake_active: bool,
    focus_handle: FocusHandle,
}

impl PrismPlayerShell {
    fn new(player: Entity<PlayerState>, wavy_enabled: bool, cx: &mut Context<Self>) -> Self {
        Self {
            player,
            lyrics_view: LyricsView::new(),
            slider: WavyAudioSlider::new(),
            wavy_enabled,
            scheduled_wake_active: false,
            focus_handle: cx.focus_handle(),
        }
    }

    fn schedule_wake(&mut self, delay_ms: u64, cx: &mut Context<Self>) {
        if self.scheduled_wake_active {
            return;
        }
        self.scheduled_wake_active = true;
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(delay_ms))
                .await;
            let _ = this.update(cx, |shell, cx| {
                shell.scheduled_wake_active = false;
                cx.notify();
            });
        })
        .detach();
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

        let (title, artist, album, duration_ms, audio_specs) = match &state.current_track {
            Some(track) => {
                let specs = if track.sample_rate > 0 {
                    let khz = format!("{:.1} kHz", track.sample_rate as f64 / 1000.0);
                    match track.bit_rate_kbps {
                        Some(kbps) if kbps > 0 => Some(format!("{} kb/s • {}", kbps, khz)),
                        _ => Some(khz),
                    }
                } else {
                    None
                };
                (
                    track.title.clone(),
                    track.artist.clone(),
                    track.album.clone(),
                    track.duration_ms,
                    specs,
                )
            }
            None => (
                "No Track Loaded".to_string(),
                "Pass --track <path> or launch Prism".to_string(),
                "Prism GPUI".to_string(),
                0,
                None,
            ),
        };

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
        let is_word_synced = self.lyrics_view.is_word_synced();
        let is_unsynced = self.lyrics_view.is_unsynced();
        let show_rom = self.lyrics_view.show_romanization;
        let show_trans = self.lyrics_view.show_translation;

        // Frame pacing:
        // - Dragging seekbar: native VSync (239 Hz) for instant scrub feedback.
        // - Playing + Wavy ON: capped to 30 FPS (33 ms timer).
        // - Playing + Wavy OFF: 1 Hz + next-syllable-boundary wakes.
        if self.slider.is_dragging() {
            window.request_animation_frame();
        } else if is_playing && wavy_enabled {
            self.schedule_wake(33, cx);
        } else if is_playing {
            let wake_ms = next_lyric_wake_delay_ms(self.lyrics_view.cached_lines(), position_ms);
            self.schedule_wake(wake_ms, cx);
        }

        let primary = palette.primary();
        let secondary = palette.secondary();
        let header_badge_text = if is_unsynced {
            "Unsynced Lyrics"
        } else if is_word_synced {
            "Word Synced Lyrics"
        } else {
            "Synced Lyrics"
        };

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
            .bg(rgb(0x09090b))
            .text_color(rgb(0xf8fafc))
            // Single pre-baked 128x128 blurred + 6-stop Oklab gradient + scrim texture (zero 4K gradient quads)
            .when_some(blurred_bg, |el, bg| {
                el.child(
                    div()
                        .absolute()
                        .inset_0()
                        .child(img(bg).size_full().object_fit(ObjectFit::Cover)),
                )
            })
            // Foreground container matching LyricsView.tsx (Header + 50/50 Split Layout)
            .child(
                div()
                    .relative()
                    .size_full()
                    .flex()
                    .flex_col()
                    .px(px(32.0))
                    .py(px(24.0))
                    // 1. Top LyricsHeader bar (1:1 with LyricsHeader.tsx)
                    .child(
                        div()
                            .w_full()
                            .flex()
                            .items_center()
                            .justify_between()
                            .pb(px(12.0))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(12.0))
                                    .child(
                                        div()
                                            .w(px(40.0))
                                            .h(px(40.0))
                                            .rounded(px(12.0))
                                            .bg(with_alpha(primary, 0.20))
                                            .border_1()
                                            .border_color(with_alpha(primary, 0.40))
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .text_size(px(18.0))
                                            .text_color(primary)
                                            .child("♪"),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(16.0))
                                            .font_weight(gpui::FontWeight::BOLD)
                                            .text_color(rgb(0xffffff))
                                            .child(header_badge_text),
                                    )
                                    .when_some(audio_specs, |el, specs| {
                                        el.child(
                                            div()
                                                .ml(px(8.0))
                                                .px(px(12.0))
                                                .py(px(4.0))
                                                .rounded(px(10.0))
                                                .bg(rgba(0xffffff0d))
                                                .border_1()
                                                .border_color(rgba(0xffffff1a))
                                                .text_size(px(12.0))
                                                .text_color(rgb(0xa1a1aa))
                                                .child(specs),
                                        )
                                    }),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(8.0))
                                    .child(
                                        div()
                                            .id("btn-rom-toggle")
                                            .px(px(12.0))
                                            .py(px(7.0))
                                            .rounded(px(10.0))
                                            .bg(if show_rom {
                                                with_alpha(primary, 0.28)
                                            } else {
                                                rgba(0xffffff0d)
                                            })
                                            .border_1()
                                            .border_color(if show_rom {
                                                with_alpha(primary, 0.55)
                                            } else {
                                                rgba(0xffffff1a)
                                            })
                                            .cursor_pointer()
                                            .text_size(px(12.0))
                                            .font_weight(gpui::FontWeight::SEMIBOLD)
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.lyrics_view.show_romanization =
                                                    !this.lyrics_view.show_romanization;
                                                cx.notify();
                                            }))
                                            .child("Rom"),
                                    )
                                    .child(
                                        div()
                                            .id("btn-trans-toggle")
                                            .px(px(12.0))
                                            .py(px(7.0))
                                            .rounded(px(10.0))
                                            .bg(if show_trans {
                                                with_alpha(primary, 0.28)
                                            } else {
                                                rgba(0xffffff0d)
                                            })
                                            .border_1()
                                            .border_color(if show_trans {
                                                with_alpha(primary, 0.55)
                                            } else {
                                                rgba(0xffffff1a)
                                            })
                                            .cursor_pointer()
                                            .text_size(px(12.0))
                                            .font_weight(gpui::FontWeight::SEMIBOLD)
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.lyrics_view.show_translation =
                                                    !this.lyrics_view.show_translation;
                                                cx.notify();
                                            }))
                                            .child("Trans"),
                                    )
                                    .child(
                                        div()
                                            .id("wavy-toggle-pill")
                                            .px(px(12.0))
                                            .py(px(7.0))
                                            .rounded(px(10.0))
                                            .bg(if wavy_enabled {
                                                with_alpha(primary, 0.28)
                                            } else {
                                                rgba(0xffffff0d)
                                            })
                                            .border_1()
                                            .border_color(if wavy_enabled {
                                                with_alpha(primary, 0.55)
                                            } else {
                                                rgba(0xffffff1a)
                                            })
                                            .cursor_pointer()
                                            .text_size(px(12.0))
                                            .font_weight(gpui::FontWeight::SEMIBOLD)
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.wavy_enabled = !this.wavy_enabled;
                                                cx.notify();
                                            }))
                                            .child(if wavy_enabled {
                                                "Wavy: ON (W)"
                                            } else {
                                                "Wavy: OFF (W)"
                                            }),
                                    ),
                            ),
                    )
                    // 2. Main 50% / 50% LyricsSplitLayout (1:1 with LyricsSplitLayout.tsx)
                    .child(
                        div()
                            .flex_1()
                            .min_h_0()
                            .w_full()
                            .flex()
                            .flex_row()
                            .gap(px(24.0))
                            // Left Column (50%): Album Art + Metadata + Inline Seekbar + Transport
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
                                    // Top/Center: 1:1 Album Art (flex-1, no heavy border)
                                    .child(
                                        div()
                                            .flex_1()
                                            .min_h_0()
                                            .w_full()
                                            .p(px(12.0))
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .child(
                                                div()
                                                    .w(px(420.0))
                                                    .h(px(420.0))
                                                    .rounded(px(22.0))
                                                    .overflow_hidden()
                                                    .flex()
                                                    .items_center()
                                                    .justify_center()
                                                    .map(|card| {
                                                        if let Some(art) = cover_art {
                                                            card.child(
                                                                img(art)
                                                                    .size_full()
                                                                    .object_fit(ObjectFit::Cover),
                                                            )
                                                        } else {
                                                            card.bg(rgb(0x18181b)).child(
                                                                div()
                                                                    .text_size(px(36.0))
                                                                    .text_color(rgb(0x71717a))
                                                                    .child("♪"),
                                                            )
                                                        }
                                                    }),
                                            ),
                                    )
                                    // Bottom Area: Track Info + Inline LyricsSeekbar + Controls
                                    .child(
                                        div()
                                            .flex_shrink_0()
                                            .w_full()
                                            .max_w(px(860.0))
                                            .flex()
                                            .flex_col()
                                            .gap(px(10.0))
                                            .pt(px(8.0))
                                            // Title / Artist / Album
                                            .child(
                                                div()
                                                    .flex()
                                                    .flex_col()
                                                    .gap(px(4.0))
                                                    .child(
                                                        div()
                                                            .text_size(px(34.0))
                                                            .font_weight(gpui::FontWeight::BLACK)
                                                            .text_color(rgb(0xffffff))
                                                            .truncate()
                                                            .child(title),
                                                    )
                                                    .child(
                                                        div()
                                                            .text_size(px(19.0))
                                                            .font_weight(gpui::FontWeight::BOLD)
                                                            .text_color(rgb(0xe4e4e7))
                                                            .truncate()
                                                            .child(artist),
                                                    )
                                                    .child(
                                                        div()
                                                            .text_size(px(15.0))
                                                            .font_weight(gpui::FontWeight::MEDIUM)
                                                            .text_color(rgb(0xa1a1aa))
                                                            .truncate()
                                                            .child(album),
                                                    ),
                                            )
                                            // Inline LyricsSeekbar (0:00 — WavyAudioSlider — 3:45)
                                            .child(
                                                div()
                                                    .w_full()
                                                    .mt(px(8.0))
                                                    .flex()
                                                    .items_center()
                                                    .gap(px(14.0))
                                                    .child(
                                                        div()
                                                            .min_w(px(46.0))
                                                            .text_size(px(14.0))
                                                            .font_weight(
                                                                gpui::FontWeight::SEMIBOLD,
                                                            )
                                                            .text_color(rgb(0xa1a1aa))
                                                            .child(format_duration_ms(position_ms)),
                                                    )
                                                    .child(div().flex_1().min_w(px(90.0)).child(slider_el))
                                                    .child(
                                                        div()
                                                            .min_w(px(46.0))
                                                            .flex()
                                                            .justify_end()
                                                            .text_size(px(14.0))
                                                            .font_weight(
                                                                gpui::FontWeight::SEMIBOLD,
                                                            )
                                                            .text_color(rgb(0xa1a1aa))
                                                            .child(format_duration_ms(duration_ms)),
                                                    ),
                                            )
                                            // Transport Controls (separated by 1px border-t white/10%)
                                            .child(
                                                div()
                                                    .w_full()
                                                    .mt(px(6.0))
                                                    .pt(px(14.0))
                                                    .border_t_1()
                                                    .border_color(rgba(0xffffff1a))
                                                    .flex()
                                                    .items_center()
                                                    .justify_center()
                                                    .gap(px(20.0))
                                                    .child(
                                                        div()
                                                            .id("btn-prev")
                                                            .px(px(20.0))
                                                            .py(px(10.0))
                                                            .rounded(px(999.0))
                                                            .bg(rgba(0xffffff12))
                                                            .hover(|s| s.bg(rgba(0xffffff24)))
                                                            .cursor_pointer()
                                                            .text_size(px(14.0))
                                                            .font_weight(
                                                                gpui::FontWeight::SEMIBOLD,
                                                            )
                                                            .on_click(cx.listener(
                                                                |this, _, _, cx| {
                                                                    this.player.update(
                                                                        cx,
                                                                        |p, _| p.prev_track(),
                                                                    );
                                                                    cx.notify();
                                                                },
                                                            ))
                                                            .child("Prev"),
                                                    )
                                                    .child(
                                                        div()
                                                            .id("btn-play-pause")
                                                            .px(px(32.0))
                                                            .py(px(13.0))
                                                            .rounded(px(999.0))
                                                            .bg(primary)
                                                            .hover(|s| s.bg(secondary))
                                                            .cursor_pointer()
                                                            .text_size(px(15.0))
                                                            .font_weight(gpui::FontWeight::BOLD)
                                                            .text_color(rgb(0xffffff))
                                                            .on_click(cx.listener(
                                                                |this, _, _, cx| {
                                                                    this.player.update(
                                                                        cx,
                                                                        |p, _| p.toggle_play(),
                                                                    );
                                                                    cx.notify();
                                                                },
                                                            ))
                                                            .child(if is_playing {
                                                                "Pause"
                                                            } else {
                                                                "Play"
                                                            }),
                                                    )
                                                    .child(
                                                        div()
                                                            .id("btn-next")
                                                            .px(px(20.0))
                                                            .py(px(10.0))
                                                            .rounded(px(999.0))
                                                            .bg(rgba(0xffffff12))
                                                            .hover(|s| s.bg(rgba(0xffffff24)))
                                                            .cursor_pointer()
                                                            .text_size(px(14.0))
                                                            .font_weight(
                                                                gpui::FontWeight::SEMIBOLD,
                                                            )
                                                            .on_click(cx.listener(
                                                                |this, _, _, cx| {
                                                                    this.player.update(
                                                                        cx,
                                                                        |p, _| p.next_track(),
                                                                    );
                                                                    cx.notify();
                                                                },
                                                            ))
                                                            .child("Next"),
                                                    ),
                                            ),
                                    ),
                            )
                            // Right Column (50%): Floating Scrolling Lyrics (no box/border)
                            .child(
                                div()
                                    .w_1_2()
                                    .h_full()
                                    .min_w_0()
                                    .min_h_0()
                                    .overflow_hidden()
                                    .child(lyrics_el),
                            ),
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

    Application::new()
        .with_assets(icons::PrismAssets)
        .run(move |cx| {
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
