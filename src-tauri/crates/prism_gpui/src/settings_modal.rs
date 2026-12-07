use crate::icons::{icon_svg, PrismIcon};
use crate::settings::{
    BackgroundType, FontSizePreset, LyricsAnimationStyle, LyricsLayoutMode, LyricsSettings,
    SubLineMode, MAX_BLUR_AMOUNT, MAX_FONT_SIZE, MIN_BLUR_AMOUNT, MIN_FONT_SIZE,
};
use crate::theme::{with_alpha, AlbumThemePalette};
use gpui::{
    div, prelude::*, px, rgb, rgba, AnyElement, App, ElementId, FontWeight, IntoElement, Rgba,
    Window,
};
use std::sync::Arc;

const BLUR_STEPS: &[f32] = &[0.0, 8.0, 18.0, 28.0, 40.0];
const DIM_STEPS: &[f32] = &[0.20, 0.40, 0.56, 0.72, 0.85];

fn render_section_title(title: &'static str) -> impl IntoElement {
    div()
        .text_size(px(11.0))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(rgb(0xa1a1aa))
        .child(title)
}

fn render_pill(
    id: impl Into<ElementId>,
    label: impl Into<gpui::SharedString>,
    active: bool,
    primary: Rgba,
    primary_text: Rgba,
    on_click: impl Fn(&mut Window, &mut App) + 'static,
) -> AnyElement {
    div()
        .id(id)
        .px(px(10.0))
        .py(px(5.0))
        .rounded(px(8.0))
        .cursor_pointer()
        .border_1()
        .bg(if active { primary } else { rgba(0xffffff0d) })
        .border_color(if active {
            with_alpha(primary, 0.75)
        } else {
            rgba(0xffffff1a)
        })
        .hover(|s| {
            if active {
                s
            } else {
                s.bg(rgba(0xffffff1a)).border_color(rgba(0xffffff2e))
            }
        })
        .text_size(px(11.5))
        .font_weight(if active {
            FontWeight::SEMIBOLD
        } else {
            FontWeight::MEDIUM
        })
        .text_color(if active { primary_text } else { rgb(0xd4d4d8) })
        .on_click(move |_, window, cx| on_click(window, cx))
        .child(label.into())
        .into_any_element()
}

fn render_toggle_row(
    id: &'static str,
    label: &'static str,
    checked: bool,
    primary: Rgba,
    primary_text: Rgba,
    on_toggle: impl Fn(&mut Window, &mut App) + 'static,
) -> AnyElement {
    div()
        .id(id)
        .w_full()
        .px(px(10.0))
        .py(px(7.0))
        .rounded(px(10.0))
        .cursor_pointer()
        .bg(rgba(0xffffff08))
        .border_1()
        .border_color(rgba(0xffffff14))
        .hover(|s| s.bg(rgba(0xffffff12)))
        .flex()
        .items_center()
        .justify_between()
        .on_click(move |_, window, cx| on_toggle(window, cx))
        .child(
            div()
                .text_size(px(12.0))
                .font_weight(FontWeight::MEDIUM)
                .text_color(rgb(0xe4e4e7))
                .child(label),
        )
        .child(
            div()
                .w(px(20.0))
                .h(px(20.0))
                .rounded(px(6.0))
                .border_1()
                .bg(if checked { primary } else { rgba(0x00000040) })
                .border_color(if checked { primary } else { rgba(0xffffff2e) })
                .flex()
                .items_center()
                .justify_center()
                .when(checked, |el| el.child(icon_svg(PrismIcon::Check, 13.0, primary_text))),
        )
        .into_any_element()
}

pub fn render_settings_modal(
    settings: &LyricsSettings,
    palette: &AlbumThemePalette,
    on_change: Arc<dyn Fn(LyricsSettings, &mut Window, &mut App) + Send + Sync>,
    on_close: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    _window: &mut Window,
    _cx: &mut App,
) -> impl IntoElement {
    let primary = palette.primary();
    let primary_text = palette.primary_text();

    let close_backdrop = on_close.clone();
    let close_button = on_close;

    // 1. Background Mode Pills
    let mut bg_mode_pills = Vec::with_capacity(BackgroundType::ALL.len());
    for (idx, &mode) in BackgroundType::ALL.iter().enumerate() {
        let active = settings.background_type == mode;
        let next = LyricsSettings {
            background_type: mode,
            ..settings.clone()
        };
        let cb = on_change.clone();
        bg_mode_pills.push(render_pill(
            ("settings-bg-mode", idx),
            mode.label(),
            active,
            primary,
            primary_text,
            move |window, cx| cb(next.clone(), window, cx),
        ));
    }

    // 2. Blur Amount Step Pills + -/+
    let mut blur_pills = Vec::with_capacity(BLUR_STEPS.len());
    for (idx, &step) in BLUR_STEPS.iter().enumerate() {
        let active = (settings.bg_blur_amount - step).abs() < 0.5;
        let next = LyricsSettings {
            bg_blur_amount: step,
            ..settings.clone()
        };
        let cb = on_change.clone();
        blur_pills.push(render_pill(
            ("settings-blur-step", idx),
            format!("{}", step as i32),
            active,
            primary,
            primary_text,
            move |window, cx| cb(next.clone(), window, cx),
        ));
    }

    let blur_dec_next = LyricsSettings {
        bg_blur_amount: (settings.bg_blur_amount - 2.0).clamp(MIN_BLUR_AMOUNT, MAX_BLUR_AMOUNT),
        ..settings.clone()
    };
    let blur_inc_next = LyricsSettings {
        bg_blur_amount: (settings.bg_blur_amount + 2.0).clamp(MIN_BLUR_AMOUNT, MAX_BLUR_AMOUNT),
        ..settings.clone()
    };
    let cb_blur_dec = on_change.clone();
    let cb_blur_inc = on_change.clone();

    // 3. Dim Opacity Step Pills
    let mut dim_pills = Vec::with_capacity(DIM_STEPS.len());
    for (idx, &step) in DIM_STEPS.iter().enumerate() {
        let active = (settings.bg_dim_opacity - step).abs() < 0.03;
        let next = LyricsSettings {
            bg_dim_opacity: step,
            ..settings.clone()
        };
        let cb = on_change.clone();
        dim_pills.push(render_pill(
            ("settings-dim-step", idx),
            format!("{:.0}%", step * 100.0),
            active,
            primary,
            primary_text,
            move |window, cx| cb(next.clone(), window, cx),
        ));
    }

    // 4. Layout Mode Pills
    let mut layout_pills = Vec::with_capacity(LyricsLayoutMode::ALL.len());
    for (idx, &mode) in LyricsLayoutMode::ALL.iter().enumerate() {
        let active = settings.layout_mode == mode;
        let next = LyricsSettings {
            layout_mode: mode,
            ..settings.clone()
        };
        let cb = on_change.clone();
        layout_pills.push(render_pill(
            ("settings-layout", idx),
            mode.label(),
            active,
            primary,
            primary_text,
            move |window, cx| cb(next.clone(), window, cx),
        ));
    }

    // 5. Font Size Preset Pills + Custom -/+
    let mut font_pills = Vec::with_capacity(FontSizePreset::ALL.len());
    for (idx, &preset) in FontSizePreset::ALL.iter().enumerate() {
        let active = settings.font_size_preset == preset;
        let next = LyricsSettings {
            font_size_preset: preset,
            ..settings.clone()
        };
        let cb = on_change.clone();
        font_pills.push(render_pill(
            ("settings-font-preset", idx),
            preset.label(),
            active,
            primary,
            primary_text,
            move |window, cx| cb(next.clone(), window, cx),
        ));
    }

    let font_dec_next = LyricsSettings {
        font_size_preset: FontSizePreset::Custom,
        custom_font_size: (settings.custom_font_size - 2.0).clamp(MIN_FONT_SIZE, MAX_FONT_SIZE),
        ..settings.clone()
    };
    let font_inc_next = LyricsSettings {
        font_size_preset: FontSizePreset::Custom,
        custom_font_size: (settings.custom_font_size + 2.0).clamp(MIN_FONT_SIZE, MAX_FONT_SIZE),
        ..settings.clone()
    };
    let cb_font_dec = on_change.clone();
    let cb_font_inc = on_change.clone();

    // 6. Animation Style Pills
    let mut anim_pills = Vec::with_capacity(LyricsAnimationStyle::ALL.len());
    for (idx, &style) in LyricsAnimationStyle::ALL.iter().enumerate() {
        let active = settings.animation_style == style;
        let next = LyricsSettings {
            animation_style: style,
            ..settings.clone()
        };
        let cb = on_change.clone();
        anim_pills.push(render_pill(
            ("settings-anim-style", idx),
            style.label(),
            active,
            primary,
            primary_text,
            move |window, cx| cb(next.clone(), window, cx),
        ));
    }

    // 7. Romanization & Translation Pills
    let mut rom_pills = Vec::with_capacity(SubLineMode::ALL.len());
    for (idx, &mode) in SubLineMode::ALL.iter().enumerate() {
        let active = settings.romanization_mode == mode;
        let next = LyricsSettings {
            romanization_mode: mode,
            ..settings.clone()
        };
        let cb = on_change.clone();
        rom_pills.push(render_pill(
            ("settings-rom-mode", idx),
            mode.label(),
            active,
            primary,
            primary_text,
            move |window, cx| cb(next.clone(), window, cx),
        ));
    }

    let mut trans_pills = Vec::with_capacity(SubLineMode::ALL.len());
    for (idx, &mode) in SubLineMode::ALL.iter().enumerate() {
        let active = settings.translation_mode == mode;
        let next = LyricsSettings {
            translation_mode: mode,
            ..settings.clone()
        };
        let cb = on_change.clone();
        trans_pills.push(render_pill(
            ("settings-trans-mode", idx),
            mode.label(),
            active,
            primary,
            primary_text,
            move |window, cx| cb(next.clone(), window, cx),
        ));
    }

    // 8. Control Toggles
    let wavy_next = LyricsSettings {
        wavy_seekbar_enabled: !settings.wavy_seekbar_enabled,
        ..settings.clone()
    };
    let specs_next = LyricsSettings {
        show_audio_specs: !settings.show_audio_specs,
        ..settings.clone()
    };
    let autohide_next = LyricsSettings {
        auto_hide_controls: !settings.auto_hide_controls,
        ..settings.clone()
    };
    let cb_wavy = on_change.clone();
    let cb_specs = on_change.clone();
    let cb_autohide = on_change;

    div()
        .id("settings-modal-overlay")
        .absolute()
        .inset_0()
        .bg(rgba(0x00000073))
        .on_click(move |_, window, cx| close_backdrop(window, cx))
        .child(
            div()
                .id("settings-modal-panel")
                .absolute()
                .top(px(72.0))
                .right(px(32.0))
                .w(px(380.0))
                .max_h(px(640.0))
                .rounded(px(16.0))
                .bg(rgba(0x121218eb))
                .border_1()
                .border_color(rgba(0xffffff26))
                .shadow_lg()
                .p(px(14.0))
                .flex()
                .flex_col()
                .gap(px(12.0))
                .text_color(rgb(0xf4f4f5))
                // Prevent clicks inside the modal from closing via backdrop
                .on_click(|_, _, cx| cx.stop_propagation())
                // Header
                .child(
                    div()
                        .w_full()
                        .pb(px(10.0))
                        .border_b_1()
                        .border_color(rgba(0xffffff1a))
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(8.0))
                                .child(icon_svg(PrismIcon::Settings2, 16.0, primary))
                                .child(
                                    div()
                                        .text_size(px(14.0))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(rgb(0xffffff))
                                        .child("Lyrics & Visual Settings"),
                                ),
                        )
                        .child(
                            div()
                                .id("settings-modal-close")
                                .w(px(28.0))
                                .h(px(28.0))
                                .rounded(px(8.0))
                                .cursor_pointer()
                                .flex()
                                .items_center()
                                .justify_center()
                                .hover(|s| s.bg(rgba(0xffffff1a)))
                                .on_click(move |_, window, cx| close_button(window, cx))
                                .child(icon_svg(PrismIcon::X, 16.0, rgb(0xa1a1aa))),
                        ),
                )
                // Section 1: Background
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(8.0))
                        .p(px(10.0))
                        .rounded(px(12.0))
                        .bg(rgba(0xffffff08))
                        .border_1()
                        .border_color(rgba(0xffffff12))
                        .child(render_section_title("Background"))
                        .child(div().flex().flex_wrap().gap(px(6.0)).children(bg_mode_pills))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .pt(px(4.0))
                                .child(
                                    div()
                                        .text_size(px(11.5))
                                        .text_color(rgb(0xd4d4d8))
                                        .child(format!("Blur: {:.0}px", settings.bg_blur_amount)),
                                )
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap(px(4.0))
                                        .child(render_pill(
                                            "settings-blur-dec",
                                            "-",
                                            false,
                                            primary,
                                            primary_text,
                                            move |window, cx| cb_blur_dec(blur_dec_next.clone(), window, cx),
                                        ))
                                        .children(blur_pills)
                                        .child(render_pill(
                                            "settings-blur-inc",
                                            "+",
                                            false,
                                            primary,
                                            primary_text,
                                            move |window, cx| cb_blur_inc(blur_inc_next.clone(), window, cx),
                                        )),
                                ),
                        )
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .pt(px(2.0))
                                .child(
                                    div()
                                        .text_size(px(11.5))
                                        .text_color(rgb(0xd4d4d8))
                                        .child(format!("Dim: {:.0}%", settings.bg_dim_opacity * 100.0)),
                                )
                                .child(div().flex().items_center().gap(px(4.0)).children(dim_pills)),
                        ),
                )
                // Section 2: Layout & Typography
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(8.0))
                        .p(px(10.0))
                        .rounded(px(12.0))
                        .bg(rgba(0xffffff08))
                        .border_1()
                        .border_color(rgba(0xffffff12))
                        .child(render_section_title("Layout & Typography"))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .text_size(px(11.5))
                                        .text_color(rgb(0xd4d4d8))
                                        .child("Layout"),
                                )
                                .child(div().flex().gap(px(6.0)).children(layout_pills)),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(6.0))
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .child(
                                            div()
                                                .text_size(px(11.5))
                                                .text_color(rgb(0xd4d4d8))
                                                .child(format!(
                                                    "Font Size: {:.0}px",
                                                    settings.active_font_size()
                                                )),
                                        )
                                        .child(
                                            div()
                                                .flex()
                                                .items_center()
                                                .gap(px(4.0))
                                                .child(render_pill(
                                                    "settings-font-dec",
                                                    "-",
                                                    false,
                                                    primary,
                                                    primary_text,
                                                    move |window, cx| cb_font_dec(font_dec_next.clone(), window, cx),
                                                ))
                                                .child(render_pill(
                                                    "settings-font-inc",
                                                    "+",
                                                    false,
                                                    primary,
                                                    primary_text,
                                                    move |window, cx| cb_font_inc(font_inc_next.clone(), window, cx),
                                                )),
                                        ),
                                )
                                .child(div().flex().flex_wrap().gap(px(6.0)).children(font_pills)),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(6.0))
                                .child(
                                    div()
                                        .text_size(px(11.5))
                                        .text_color(rgb(0xd4d4d8))
                                        .child("Animation"),
                                )
                                .child(div().flex().flex_wrap().gap(px(6.0)).children(anim_pills)),
                        ),
                )
                // Section 3: Language & Controls
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(8.0))
                        .p(px(10.0))
                        .rounded(px(12.0))
                        .bg(rgba(0xffffff08))
                        .border_1()
                        .border_color(rgba(0xffffff12))
                        .child(render_section_title("Language & Controls"))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .text_size(px(11.5))
                                        .text_color(rgb(0xd4d4d8))
                                        .child("Romanization"),
                                )
                                .child(div().flex().gap(px(6.0)).children(rom_pills)),
                        )
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .text_size(px(11.5))
                                        .text_color(rgb(0xd4d4d8))
                                        .child("Translation"),
                                )
                                .child(div().flex().gap(px(6.0)).children(trans_pills)),
                        )
                        .child(render_toggle_row(
                            "settings-toggle-wavy",
                            "Wavy Seekbar",
                            settings.wavy_seekbar_enabled,
                            primary,
                            primary_text,
                            move |window, cx| cb_wavy(wavy_next.clone(), window, cx),
                        ))
                        .child(render_toggle_row(
                            "settings-toggle-specs",
                            "Audio Specs",
                            settings.show_audio_specs,
                            primary,
                            primary_text,
                            move |window, cx| cb_specs(specs_next.clone(), window, cx),
                        ))
                        .child(render_toggle_row(
                            "settings-toggle-autohide",
                            "Auto-Hide Controls",
                            settings.auto_hide_controls,
                            primary,
                            primary_text,
                            move |window, cx| cb_autohide(autohide_next.clone(), window, cx),
                        )),
                ),
        )
}
