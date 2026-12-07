use crate::icons::{icon_svg, PrismIcon};
use crate::theme::{with_alpha, AlbumThemePalette};
use gpui::{
    div, prelude::*, px, rgb, rgba, AnyElement, App, FontWeight, IntoElement, Rgba, Window,
};
use std::sync::Arc;

/// Props for [`render_lyrics_header`], matching `LyricsHeader.tsx`.
pub struct LyricsHeaderProps<'a> {
    pub controls_visible: bool,
    pub is_unsynced: bool,
    pub is_word_synced: bool,
    pub show_audio_specs: bool,
    pub audio_specs: Option<&'a str>,
    pub romanization_active: bool,
    pub translation_active: bool,
    pub show_settings: bool,
    pub is_fullscreen: bool,
    pub is_compact_layout: bool,
    pub palette: &'a AlbumThemePalette,
}

/// Action callbacks for [`render_lyrics_header`].
pub struct LyricsHeaderCallbacks {
    pub on_toggle_romanization: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_toggle_translation: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_toggle_settings: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_toggle_layout: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_toggle_fullscreen: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    pub on_close: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
}

/// Resolve the header title label from sync mode flags.
pub fn header_title_label(is_unsynced: bool, is_word_synced: bool) -> &'static str {
    if is_unsynced {
        "Unsynced Lyrics"
    } else if is_word_synced {
        "Word Synced Lyrics"
    } else {
        "Synced Lyrics"
    }
}

fn render_header_icon_button(
    id: &'static str,
    icon: PrismIcon,
    active: bool,
    controls_visible: bool,
    primary: Rgba,
    primary_text: Rgba,
    on_click: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
) -> AnyElement {
    let icon_color = if active {
        primary_text
    } else {
        rgb(0xa1a1aa)
    };

    let mut btn = div()
        .id(id)
        .w(px(40.0))
        .h(px(40.0))
        .rounded(px(12.0))
        .border_1()
        .flex()
        .items_center()
        .justify_center()
        .bg(if active {
            primary
        } else {
            rgba(0x00000000)
        })
        .border_color(if active {
            rgba(0x00000000)
        } else {
            rgba(0xffffff1a)
        });

    if active {
        btn = btn.shadow_lg().hover(move |s| s.bg(primary));
    } else {
        btn = btn.hover(|s| s.bg(rgba(0xffffff1a)));
    }

    if controls_visible {
        btn = btn
            .cursor_pointer()
            .on_click(move |_, window, cx| on_click(window, cx));
    }

    btn.child(icon_svg(icon, 20.0, icon_color))
        .into_any_element()
}

/// Render the top lyrics header bar (1:1 with `src/components/lyrics/LyricsHeader.tsx`).
pub fn render_lyrics_header(
    props: LyricsHeaderProps<'_>,
    cb: LyricsHeaderCallbacks,
) -> impl IntoElement {
    let primary = props.palette.primary();
    let primary_text = props.palette.primary_text();
    let title = header_title_label(props.is_unsynced, props.is_word_synced);
    let specs_pill = if props.show_audio_specs {
        props.audio_specs.map(|s| s.to_string())
    } else {
        None
    };

    let fullscreen_icon = if props.is_fullscreen {
        PrismIcon::Minimize2
    } else {
        PrismIcon::Maximize2
    };

    div()
        .w_full()
        .flex()
        .items_center()
        .justify_between()
        .pb(px(12.0))
        .opacity(if props.controls_visible { 1.0 } else { 0.0 })
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(12.0))
                .min_w_0()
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
                        .flex_shrink_0()
                        .child(icon_svg(PrismIcon::Mic2, 20.0, primary)),
                )
                .child(
                    div()
                        .min_w_0()
                        .text_size(px(16.0))
                        .font_weight(FontWeight::BOLD)
                        .text_color(rgb(0xffffff))
                        .child(title),
                )
                .when_some(specs_pill, |el, specs| {
                    el.child(
                        div()
                            .ml(px(8.0))
                            .px(px(12.0))
                            .py(px(4.0))
                            .rounded(px(10.0))
                            .bg(rgba(0xffffff0d))
                            .border_1()
                            .border_color(rgba(0xffffff1a))
                            .font_family("Consolas")
                            .text_size(px(12.0))
                            .text_color(rgb(0xa1a1aa))
                            .flex_shrink_0()
                            .child(specs),
                    )
                }),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(8.0))
                .flex_shrink_0()
                .child(render_header_icon_button(
                    "btn-header-romanization",
                    PrismIcon::Languages,
                    props.romanization_active,
                    props.controls_visible,
                    primary,
                    primary_text,
                    cb.on_toggle_romanization,
                ))
                .child(render_header_icon_button(
                    "btn-header-translation",
                    PrismIcon::Globe,
                    props.translation_active,
                    props.controls_visible,
                    primary,
                    primary_text,
                    cb.on_toggle_translation,
                ))
                .child(render_header_icon_button(
                    "btn-header-settings",
                    PrismIcon::Settings2,
                    props.show_settings,
                    props.controls_visible,
                    primary,
                    primary_text,
                    cb.on_toggle_settings,
                ))
                .child(render_header_icon_button(
                    "btn-header-layout",
                    PrismIcon::PictureInPicture2,
                    props.is_compact_layout,
                    props.controls_visible,
                    primary,
                    primary_text,
                    cb.on_toggle_layout,
                ))
                .child(render_header_icon_button(
                    "btn-header-fullscreen",
                    fullscreen_icon,
                    props.is_fullscreen,
                    props.controls_visible,
                    primary,
                    primary_text,
                    cb.on_toggle_fullscreen,
                ))
                .child(render_header_icon_button(
                    "btn-header-close",
                    PrismIcon::X,
                    false,
                    props.controls_visible,
                    primary,
                    primary_text,
                    cb.on_close,
                )),
        )
}

#[cfg(test)]
mod tests {
    use super::header_title_label;

    #[test]
    fn test_header_title_label() {
        assert_eq!(header_title_label(true, false), "Unsynced Lyrics");
        assert_eq!(header_title_label(true, true), "Unsynced Lyrics");
        assert_eq!(header_title_label(false, true), "Word Synced Lyrics");
        assert_eq!(header_title_label(false, false), "Synced Lyrics");
    }
}
