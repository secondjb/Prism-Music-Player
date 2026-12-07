use crate::icons::{icon_svg, PrismIcon};
use crate::theme::AlbumThemePalette;
use gpui::{
    canvas, div, point, prelude::*, px, quad, rgb, rgba, size, App, BorderStyle, Bounds, Corners,
    Edges, IntoElement, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PathBuilder,
    Pixels, Window,
};
use std::sync::{Arc, Mutex};

const TRACK_PADDING_X: f32 = 6.0;
const TRACK_THICKNESS: f32 = 4.0;
const THUMB_RADIUS: f32 = 5.0;
const THUMB_RADIUS_ACTIVE: f32 = 6.5;

/// Map a horizontal pointer position to a clamped `[0.0, 1.0]` volume value.
/// Safely handles `track_width <= 0.0` and non-finite inputs.
pub fn clamp_volume_from_x(pointer_x: f32, track_left: f32, track_width: f32) -> f32 {
    if track_width <= 0.0
        || !pointer_x.is_finite()
        || !track_left.is_finite()
        || !track_width.is_finite()
    {
        return 0.0;
    }
    ((pointer_x - track_left) / track_width).clamp(0.0, 1.0)
}

/// Select the speaker icon matching the current volume and mute state.
pub fn volume_icon(volume: f32, muted: bool) -> PrismIcon {
    if muted || !volume.is_finite() || volume <= 0.0 {
        PrismIcon::VolumeX
    } else if volume < 0.5 {
        PrismIcon::Volume1
    } else {
        PrismIcon::Volume2
    }
}

#[derive(Debug, Default)]
struct VolumeInteractionState {
    is_hovered: bool,
    is_dragging: bool,
    last_bounds: Option<Bounds<Pixels>>,
}

/// Interactive volume control (mute button + horizontal slider + percentage label),
/// matching `src/components/player/PlayerVolumeControl.tsx`.
pub struct PlayerVolumeControl {
    state: Arc<Mutex<VolumeInteractionState>>,
}

impl Default for PlayerVolumeControl {
    fn default() -> Self {
        Self::new()
    }
}

impl PlayerVolumeControl {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(VolumeInteractionState::default())),
        }
    }

    pub fn is_dragging(&self) -> bool {
        self.state.lock().map(|g| g.is_dragging).unwrap_or(false)
    }

    fn volume_from_bounds(pointer_x: f32, bounds: Option<Bounds<Pixels>>) -> f32 {
        let (bounds_left, bounds_width) = bounds
            .map(|b| (f32::from(b.origin.x), f32::from(b.size.width)))
            .unwrap_or((0.0, 120.0));
        let track_left = bounds_left + TRACK_PADDING_X;
        let track_width = (bounds_width - 2.0 * TRACK_PADDING_X).max(1.0);
        clamp_volume_from_x(pointer_x, track_left, track_width)
    }

    pub fn render(
        &mut self,
        volume: f32,
        muted: bool,
        palette: &AlbumThemePalette,
        on_change: Arc<dyn Fn(f32, &mut Window, &mut App) + Send + Sync>,
        on_toggle_mute: Arc<dyn Fn(&mut Window, &mut App) + Send + Sync>,
    ) -> impl IntoElement {
        let (is_hovered, is_dragging) = {
            let guard = self.state.lock().unwrap();
            (guard.is_hovered, guard.is_dragging)
        };

        let effective_vol = if muted { 0.0 } else { volume.clamp(0.0, 1.0) };
        let pct = (effective_vol * 100.0).round() as u32;
        let icon = volume_icon(volume, muted);
        let icon_color = if muted || volume <= 0.0 {
            rgb(0xfb7185)
        } else {
            rgb(0xa1a1aa)
        };

        let primary = palette.primary();
        let inactive_track_color = rgba(0xffffff26);

        let state_for_hover = self.state.clone();
        let state_for_down = self.state.clone();
        let state_for_move = self.state.clone();
        let state_for_up = self.state.clone();
        let state_for_up_out = self.state.clone();
        let state_for_paint = self.state.clone();

        let change_on_down = on_change.clone();
        let change_on_move = on_change.clone();
        let change_on_up = on_change.clone();
        let change_on_up_out = on_change;

        div()
            .flex()
            .items_center()
            .gap(px(8.0))
            .flex_shrink_0()
            .child(
                div()
                    .id("btn-volume-mute")
                    .w(px(28.0))
                    .h(px(28.0))
                    .rounded(px(8.0))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .hover(|s| s.bg(rgba(0xffffff14)))
                    .on_click(move |_, window, cx| on_toggle_mute(window, cx))
                    .child(icon_svg(icon, 18.0, icon_color)),
            )
            .child(
                div()
                    .id("volume-slider-track")
                    .relative()
                    .w(px(120.0))
                    .h(px(24.0))
                    .cursor_pointer()
                    .on_hover(move |hovered, window, _cx| {
                        let mut guard = state_for_hover.lock().unwrap();
                        guard.is_hovered = *hovered;
                        drop(guard);
                        window.refresh();
                    })
                    .on_mouse_down(
                        MouseButton::Left,
                        move |event: &MouseDownEvent, window, cx| {
                            let next_vol = {
                                let mut guard = state_for_down.lock().unwrap();
                                guard.is_dragging = true;
                                Self::volume_from_bounds(
                                    f32::from(event.position.x),
                                    guard.last_bounds,
                                )
                            };
                            change_on_down(next_vol, window, cx);
                            window.refresh();
                        },
                    )
                    .on_mouse_move(move |event: &MouseMoveEvent, window, cx| {
                        let maybe_vol = {
                            let guard = state_for_move.lock().unwrap();
                            if guard.is_dragging {
                                Some(Self::volume_from_bounds(
                                    f32::from(event.position.x),
                                    guard.last_bounds,
                                ))
                            } else {
                                None
                            }
                        };
                        if let Some(next_vol) = maybe_vol {
                            change_on_move(next_vol, window, cx);
                            window.refresh();
                        }
                    })
                    .on_mouse_up(
                        MouseButton::Left,
                        move |event: &MouseUpEvent, window, cx| {
                            let maybe_vol = {
                                let mut guard = state_for_up.lock().unwrap();
                                if guard.is_dragging {
                                    guard.is_dragging = false;
                                    Some(Self::volume_from_bounds(
                                        f32::from(event.position.x),
                                        guard.last_bounds,
                                    ))
                                } else {
                                    None
                                }
                            };
                            if let Some(next_vol) = maybe_vol {
                                change_on_up(next_vol, window, cx);
                                window.refresh();
                            }
                        },
                    )
                    .on_mouse_up_out(
                        MouseButton::Left,
                        move |event: &MouseUpEvent, window, cx| {
                            let maybe_vol = {
                                let mut guard = state_for_up_out.lock().unwrap();
                                if guard.is_dragging {
                                    guard.is_dragging = false;
                                    Some(Self::volume_from_bounds(
                                        f32::from(event.position.x),
                                        guard.last_bounds,
                                    ))
                                } else {
                                    None
                                }
                            };
                            if let Some(next_vol) = maybe_vol {
                                change_on_up_out(next_vol, window, cx);
                                window.refresh();
                            }
                        },
                    )
                    .child(
                        canvas(
                            move |bounds, _window, _cx| {
                                let mut guard = state_for_paint.lock().unwrap();
                                guard.last_bounds = Some(bounds);
                            },
                            move |bounds, _, window, _cx| {
                                let left = f32::from(bounds.origin.x);
                                let top = f32::from(bounds.origin.y);
                                let width = f32::from(bounds.size.width);
                                let height = f32::from(bounds.size.height);
                                if width <= 2.0 * TRACK_PADDING_X {
                                    return;
                                }

                                let center_y = top + height * 0.5;
                                let track_left = left + TRACK_PADDING_X;
                                let track_right = left + width - TRACK_PADDING_X;
                                let track_width = (track_right - track_left).max(1.0);
                                let thumb_x = track_left + effective_vol * track_width;

                                if thumb_x < track_right {
                                    let mut inactive = PathBuilder::stroke(px(TRACK_THICKNESS));
                                    inactive.move_to(point(px(thumb_x), px(center_y)));
                                    inactive.line_to(point(px(track_right), px(center_y)));
                                    if let Ok(path) = inactive.build() {
                                        window.paint_path(path, inactive_track_color);
                                    }
                                }

                                if thumb_x > track_left + 0.5 {
                                    let mut active = PathBuilder::stroke(px(TRACK_THICKNESS));
                                    active.move_to(point(px(track_left), px(center_y)));
                                    active.line_to(point(px(thumb_x), px(center_y)));
                                    if let Ok(path) = active.build() {
                                        window.paint_path(path, primary);
                                    }
                                }

                                let r = if is_hovered || is_dragging {
                                    THUMB_RADIUS_ACTIVE
                                } else {
                                    THUMB_RADIUS
                                };
                                let thumb_bounds = Bounds::new(
                                    point(px(thumb_x - r), px(center_y - r)),
                                    size(px(r * 2.0), px(r * 2.0)),
                                );
                                window.paint_quad(quad(
                                    thumb_bounds,
                                    Corners::all(px(r)),
                                    primary,
                                    Edges::all(px(1.5)),
                                    rgba(0xffffffe6),
                                    BorderStyle::default(),
                                ));
                            },
                        )
                        .w_full()
                        .h_full(),
                    ),
            )
            .child(
                div()
                    .w(px(36.0))
                    .flex_shrink_0()
                    .flex()
                    .justify_end()
                    .font_family("Consolas")
                    .text_size(px(11.0))
                    .text_color(rgb(0xa1a1aa))
                    .child(format!("{pct}%")),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::{clamp_volume_from_x, volume_icon};
    use crate::icons::PrismIcon;

    #[test]
    fn test_clamp_volume_from_x() {
        assert!((clamp_volume_from_x(10.0, 10.0, 100.0) - 0.0).abs() < 1e-6);
        assert!((clamp_volume_from_x(60.0, 10.0, 100.0) - 0.5).abs() < 1e-6);
        assert!((clamp_volume_from_x(110.0, 10.0, 100.0) - 1.0).abs() < 1e-6);
        assert!((clamp_volume_from_x(-20.0, 10.0, 100.0) - 0.0).abs() < 1e-6);
        assert!((clamp_volume_from_x(250.0, 10.0, 100.0) - 1.0).abs() < 1e-6);
        assert_eq!(clamp_volume_from_x(50.0, 10.0, 0.0), 0.0);
        assert_eq!(clamp_volume_from_x(f32::NAN, 10.0, 100.0), 0.0);
    }

    #[test]
    fn test_volume_icon() {
        assert_eq!(volume_icon(0.8, true), PrismIcon::VolumeX);
        assert_eq!(volume_icon(0.0, false), PrismIcon::VolumeX);
        assert_eq!(volume_icon(-0.1, false), PrismIcon::VolumeX);
        assert_eq!(volume_icon(0.25, false), PrismIcon::Volume1);
        assert_eq!(volume_icon(0.49, false), PrismIcon::Volume1);
        assert_eq!(volume_icon(0.5, false), PrismIcon::Volume2);
        assert_eq!(volume_icon(1.0, false), PrismIcon::Volume2);
    }
}
