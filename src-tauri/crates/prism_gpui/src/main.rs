pub mod background;
pub mod header;
pub mod icons;
pub mod layouts;
pub mod lyrics_parser;
pub mod lyrics_view;
pub mod player_state;
pub mod settings;
pub mod settings_modal;
pub mod theme;
pub mod volume_slider;
pub mod wavy_slider;

use crate::header::{render_lyrics_header, LyricsHeaderCallbacks, LyricsHeaderProps};
use crate::layouts::{
    render_centered_layout, render_split_layout, LyricsLayoutCallbacks, LyricsLayoutProps,
};
use crate::lyrics_parser::next_lyric_wake_delay_ms;
use crate::lyrics_view::LyricsView;
use crate::player_state::{parse_launch_args, PlayerState};
use crate::settings::{LyricsLayoutMode, LyricsSettings, SubLineMode};
use crate::settings_modal::render_settings_modal;
use crate::volume_slider::PlayerVolumeControl;
use crate::wavy_slider::WavyAudioSlider;
use gpui::{
    div, img, prelude::*, px, rgb, size, Application, Bounds, Context, Entity, FocusHandle,
    IntoElement, KeyDownEvent, ObjectFit, Render, Window, WindowBackgroundAppearance, WindowBounds,
    WindowOptions,
};
use std::sync::Arc;
use std::time::Duration;

struct PrismPlayerShell {
    player: Entity<PlayerState>,
    lyrics_view: LyricsView,
    slider: WavyAudioSlider,
    volume_slider: PlayerVolumeControl,
    settings: LyricsSettings,
    show_settings: bool,
    controls_visible: bool,
    is_fullscreen: bool,
    scheduled_wake_active: bool,
    focus_handle: FocusHandle,
}

impl PrismPlayerShell {
    fn new(
        player: Entity<PlayerState>,
        wavy_off: bool,
        is_fullscreen: bool,
        cx: &mut Context<Self>,
    ) -> Self {
        let app_data_dir = player.read(cx).app_data_dir.clone();
        let mut settings = LyricsSettings::load(&app_data_dir);
        if wavy_off {
            settings.wavy_seekbar_enabled = false;
        }
        player.update(cx, |p, _| p.rebake_backdrop(&settings));

        Self {
            player,
            lyrics_view: LyricsView::new(),
            slider: WavyAudioSlider::new(),
            volume_slider: PlayerVolumeControl::new(),
            settings,
            show_settings: false,
            controls_visible: true,
            is_fullscreen,
            scheduled_wake_active: false,
            focus_handle: cx.focus_handle(),
        }
    }

    fn apply_settings(&mut self, next: LyricsSettings, cx: &mut Context<Self>) {
        let needs_rebake = self.settings.background_type != next.background_type
            || (self.settings.bg_blur_amount - next.bg_blur_amount).abs() > 0.01
            || (self.settings.bg_dim_opacity - next.bg_dim_opacity).abs() > 0.005
            || self.settings.custom_bg_color != next.custom_bg_color;

        self.settings = next.sanitized();
        let app_data_dir = self.player.read(cx).app_data_dir.clone();
        let _ = self.settings.save(&app_data_dir);

        if needs_rebake {
            self.player.update(cx, |p, _| p.rebake_backdrop(&self.settings));
        }
        cx.notify();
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
        if self.player.read(cx).is_playing {
            self.player.update(cx, |p, _| p.check_auto_advance());
        }

        let (
            is_playing,
            palette,
            cover_art,
            blurred_bg,
            position_ms,
            volume,
            muted,
            shuffle_enabled,
            repeat_mode,
            title,
            artist,
            album,
            duration_ms,
            audio_specs,
        ) = {
            let state = self.player.read(cx);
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
            (
                state.is_playing,
                state.palette.clone(),
                state.cover_art.clone(),
                state.blurred_bg.clone(),
                state.current_position_ms(),
                state.volume,
                state.muted,
                state.shuffle_enabled,
                state.repeat_mode,
                title,
                artist,
                album,
                duration_ms,
                audio_specs,
            )
        };

        let viewport = window.viewport_size();
        let viewport_w = f32::from(viewport.width).max(640.0);
        let viewport_h = f32::from(viewport.height).max(480.0);
        let lyrics_viewport = match self.settings.layout_mode {
            LyricsLayoutMode::Split => (viewport_w * 0.5, (viewport_h - 80.0).max(320.0)),
            LyricsLayoutMode::Centered => (viewport_w, (viewport_h - 150.0).max(320.0)),
        };

        let player_for_seek = self.player.clone();
        let on_seek = Arc::new(move |ms: u64, _window: &mut Window, cx: &mut gpui::App| {
            player_for_seek.update(cx, |p, _| p.seek_ms(ms));
        });

        let wavy_enabled = self.settings.wavy_seekbar_enabled;
        let slider_el = self
            .slider
            .render(
                position_ms,
                duration_ms,
                is_playing,
                wavy_enabled,
                &palette,
                on_seek,
                window,
                cx,
            )
            .into_any_element();

        let player_for_vol = self.player.clone();
        let on_vol_change = Arc::new(move |vol: f32, _window: &mut Window, cx: &mut gpui::App| {
            player_for_vol.update(cx, |p, _| p.set_volume(vol));
        });
        let player_for_mute = self.player.clone();
        let on_toggle_mute = Arc::new(move |_window: &mut Window, cx: &mut gpui::App| {
            player_for_mute.update(cx, |p, _| p.toggle_mute());
        });
        let volume_el = self
            .volume_slider
            .render(volume, muted, &palette, on_vol_change, on_toggle_mute)
            .into_any_element();

        let lyrics_el = self
            .lyrics_view
            .render_lyrics_with_settings(&self.player, &self.settings, lyrics_viewport, window, cx)
            .into_any_element();
        let is_word_synced = self.lyrics_view.is_word_synced();
        let is_unsynced = self.lyrics_view.is_unsynced();
        let interlude_active = self.lyrics_view.is_interlude_active(position_ms);

        // GPU frame pacing:
        // - Dragging seekbar or volume slider: native VSync for instant scrub feedback.
        // - Playing + (Wavy ON or Interlude active): capped to 30 FPS (33 ms timer).
        // - Playing + Wavy OFF + no interlude: 1 Hz + next-syllable-boundary wakes.
        if self.slider.is_dragging() || self.volume_slider.is_dragging() {
            window.request_animation_frame();
        } else if is_playing && (wavy_enabled || interlude_active) {
            self.schedule_wake(33, cx);
        } else if is_playing {
            let wake_ms = next_lyric_wake_delay_ms(self.lyrics_view.cached_lines(), position_ms);
            self.schedule_wake(wake_ms, cx);
        }

        let shell_entity = cx.entity().clone();
        let header_callbacks = LyricsHeaderCallbacks {
            on_toggle_romanization: {
                let shell = shell_entity.clone();
                Arc::new(move |_window, cx| {
                    shell.update(cx, |this, cx| {
                        let mut next = this.settings.clone();
                        next.romanization_mode = if next.romanization_mode == SubLineMode::Off {
                            SubLineMode::Below
                        } else {
                            SubLineMode::Off
                        };
                        this.apply_settings(next, cx);
                    });
                })
            },
            on_toggle_translation: {
                let shell = shell_entity.clone();
                Arc::new(move |_window, cx| {
                    shell.update(cx, |this, cx| {
                        let mut next = this.settings.clone();
                        next.translation_mode = if next.translation_mode == SubLineMode::Off {
                            SubLineMode::Below
                        } else {
                            SubLineMode::Off
                        };
                        this.apply_settings(next, cx);
                    });
                })
            },
            on_toggle_settings: {
                let shell = shell_entity.clone();
                Arc::new(move |_window, cx| {
                    shell.update(cx, |this, cx| {
                        this.show_settings = !this.show_settings;
                        cx.notify();
                    });
                })
            },
            on_toggle_layout: {
                let shell = shell_entity.clone();
                Arc::new(move |_window, cx| {
                    shell.update(cx, |this, cx| {
                        let mut next = this.settings.clone();
                        next.layout_mode = match next.layout_mode {
                            LyricsLayoutMode::Split => LyricsLayoutMode::Centered,
                            LyricsLayoutMode::Centered => LyricsLayoutMode::Split,
                        };
                        this.apply_settings(next, cx);
                    });
                })
            },
            on_toggle_fullscreen: {
                let shell = shell_entity.clone();
                Arc::new(move |window, cx| {
                    window.toggle_fullscreen();
                    let next_fs = window.is_fullscreen();
                    shell.update(cx, |this, cx| {
                        this.is_fullscreen = next_fs;
                        cx.notify();
                    });
                })
            },
            on_close: Arc::new(move |_window, cx| {
                cx.quit();
            }),
        };

        let header_el = render_lyrics_header(
            LyricsHeaderProps {
                controls_visible: self.controls_visible,
                is_unsynced,
                is_word_synced,
                show_audio_specs: self.settings.show_audio_specs,
                audio_specs: audio_specs.as_deref(),
                romanization_active: self.settings.romanization_mode != SubLineMode::Off,
                translation_active: self.settings.translation_mode != SubLineMode::Off,
                show_settings: self.show_settings,
                is_fullscreen: self.is_fullscreen,
                is_compact_layout: self.settings.layout_mode == LyricsLayoutMode::Centered,
                palette: &palette,
            },
            header_callbacks,
        );

        let layout_props = LyricsLayoutProps {
            title: &title,
            artist: &artist,
            album: &album,
            cover_art,
            position_ms,
            duration_ms,
            is_playing,
            shuffle_enabled,
            repeat_mode,
            controls_visible: self.controls_visible,
            viewport_w,
            viewport_h,
            palette: &palette,
        };

        let shell_id = shell_entity.entity_id();
        let layout_callbacks = LyricsLayoutCallbacks {
            on_toggle_play: {
                let player = self.player.clone();
                Arc::new(move |_window, cx| {
                    player.update(cx, |p, _| p.toggle_play());
                    cx.notify(shell_id);
                })
            },
            on_prev_track: {
                let player = self.player.clone();
                Arc::new(move |_window, cx| {
                    player.update(cx, |p, _| p.prev_track());
                    cx.notify(shell_id);
                })
            },
            on_next_track: {
                let player = self.player.clone();
                Arc::new(move |_window, cx| {
                    player.update(cx, |p, _| p.next_track());
                    cx.notify(shell_id);
                })
            },
            on_toggle_shuffle: {
                let player = self.player.clone();
                Arc::new(move |_window, cx| {
                    player.update(cx, |p, _| p.toggle_shuffle());
                    cx.notify(shell_id);
                })
            },
            on_cycle_repeat: {
                let player = self.player.clone();
                Arc::new(move |_window, cx| {
                    player.update(cx, |p, _| p.cycle_repeat_mode());
                    cx.notify(shell_id);
                })
            },
            on_switch_to_centered: {
                let shell = shell_entity.clone();
                Arc::new(move |_window, cx| {
                    shell.update(cx, |this, cx| {
                        let mut next = this.settings.clone();
                        next.layout_mode = LyricsLayoutMode::Centered;
                        this.apply_settings(next, cx);
                    });
                })
            },
            on_switch_to_split: {
                let shell = shell_entity.clone();
                Arc::new(move |_window, cx| {
                    shell.update(cx, |this, cx| {
                        let mut next = this.settings.clone();
                        next.layout_mode = LyricsLayoutMode::Split;
                        this.apply_settings(next, cx);
                    });
                })
            },
        };

        let main_layout_el = match self.settings.layout_mode {
            LyricsLayoutMode::Split => {
                render_split_layout(layout_props, layout_callbacks, slider_el, volume_el, lyrics_el)
                    .into_any_element()
            }
            LyricsLayoutMode::Centered => render_centered_layout(
                layout_props,
                layout_callbacks,
                slider_el,
                volume_el,
                lyrics_el,
            )
            .into_any_element(),
        };

        let settings_modal_el = if self.show_settings {
            let shell_change = shell_entity.clone();
            let shell_close = shell_entity;
            Some(
                render_settings_modal(
                    &self.settings,
                    &palette,
                    Arc::new(move |next_settings, _window, cx| {
                        shell_change.update(cx, |this, cx| {
                            this.apply_settings(next_settings, cx);
                        });
                    }),
                    Arc::new(move |_window, cx| {
                        shell_close.update(cx, |this, cx| {
                            this.show_settings = false;
                            cx.notify();
                        });
                    }),
                    window,
                    cx,
                )
                .into_any_element(),
            )
        } else {
            None
        };

        div()
            .id("prism-gpui-shell")
            .track_focus(&self.focus_handle)
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                match event.keystroke.key.as_str() {
                    "w" | "W" => {
                        let mut next = this.settings.clone();
                        next.wavy_seekbar_enabled = !next.wavy_seekbar_enabled;
                        this.apply_settings(next, cx);
                    }
                    "space" => {
                        this.player.update(cx, |p, _| p.toggle_play());
                        cx.notify();
                    }
                    "f11" | "F11" => {
                        window.toggle_fullscreen();
                        this.is_fullscreen = window.is_fullscreen();
                        cx.notify();
                    }
                    "escape" if this.show_settings => {
                        this.show_settings = false;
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
            .child(
                div()
                    .relative()
                    .size_full()
                    .flex()
                    .flex_col()
                    .px(px(32.0))
                    .py(px(24.0))
                    .child(header_el)
                    .child(main_layout_el),
            )
            .when_some(settings_modal_el, |el, modal| el.child(modal))
    }
}

fn main() {
    let args = parse_launch_args(std::env::args());
    let wavy_off = args.wavy_off;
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
                    let shell = cx.new(|cx| {
                        PrismPlayerShell::new(player.clone(), wavy_off, fullscreen, cx)
                    });
                    let focus = shell.read(cx).focus_handle.clone();
                    window.focus(&focus);
                    shell
                },
            )
            .expect("open prism_gpui window");
        });
}
