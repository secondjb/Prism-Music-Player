use crate::theme::{with_alpha, AlbumThemePalette};
use gpui::{
    canvas, div, linear_color_stop, linear_gradient, point, prelude::*, px, quad, rgb, rgba,
    size, App, BorderStyle, Bounds, ColorSpace, Corners, Edges, IntoElement, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, PathBuilder, Pixels, Rgba, Window,
};
use std::f32::consts::PI;
use std::sync::{Arc, Mutex};
use std::time::Instant;

const THUMB_RADIUS: f32 = 6.0;
const THUMB_RADIUS_ACTIVE: f32 = 7.0;
const PADDING_X: f32 = THUMB_RADIUS + 4.0;
const TRACK_THICKNESS: f32 = 4.0;
const TAPER_WINDOW_PX: f32 = 24.0;
const WAVE_STEP_PX: f32 = 4.0;
const PHASE_WRAP_MS: f32 = 561_600.0; // LCM-aligned multiple of 2400, 1800, 1300 ms

/// Smooth quintic Hermite interpolation in `[0.0, 1.0]`.
pub fn smootherstep(t: f32) -> f32 {
    let c = t.clamp(0.0, 1.0);
    c * c * c * (c * (c * 6.0 - 15.0) + 10.0)
}

/// Convert RGB `[0.0, 1.0]` to HSV `(h_deg in 0..360, s in 0..1, v in 0..1)`.
fn rgb_to_hsv(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let d = max - min;
    let s = if max == 0.0 { 0.0 } else { d / max };
    let v = max;

    let h = if (max - min).abs() < f32::EPSILON {
        0.0
    } else {
        let raw = if (max - r).abs() < f32::EPSILON {
            (g - b) / d + if g < b { 6.0 } else { 0.0 }
        } else if (max - g).abs() < f32::EPSILON {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        };
        raw / 6.0
    };

    (h * 360.0, s, v)
}

/// Convert HSV `(h_deg, s, v)` back to RGB `[0.0, 1.0]`.
fn hsv_to_rgb(h_deg: f32, s: f32, v: f32) -> (f32, f32, f32) {
    let h60 = h_deg / 60.0;
    let i = (h60.floor() as i32).rem_euclid(6);
    let f = h60 - h60.floor();
    let p = v * (1.0 - s);
    let q = v * (1.0 - f * s);
    let t = v * (1.0 - (1.0 - f) * s);

    match i {
        0 => (v, t, p),
        1 => (q, v, p),
        2 => (p, v, t),
        3 => (p, q, v),
        4 => (t, p, v),
        _ => (v, p, q),
    }
}

/// Shift a color's HSV saturation/value and apply `alpha` (matching `WavyAudioSlider.tsx`).
pub fn shift_tonal_rgba(
    color: Rgba,
    lightness_delta: f32,
    saturation_scale: f32,
    alpha: f32,
) -> Rgba {
    let (h, s, v) = rgb_to_hsv(color.r, color.g, color.b);
    let new_s = (s * saturation_scale).clamp(0.15, 1.0);
    let new_v = (v + lightness_delta).clamp(0.15, 1.0);
    let (r, g, b) = hsv_to_rgb(h, new_s, new_v);
    Rgba {
        r,
        g,
        b,
        a: alpha.clamp(0.0, 1.0),
    }
}

/// Map a horizontal pointer position to a clamped seek timestamp in milliseconds.
/// Safely handles `duration_ms == 0`, `track_width <= 0.0`, and non-finite inputs without `NaN`.
pub fn clamp_seek_ms(
    pointer_x: f32,
    track_left: f32,
    track_width: f32,
    duration_ms: u64,
) -> u64 {
    if duration_ms == 0
        || track_width <= 0.0
        || !pointer_x.is_finite()
        || !track_left.is_finite()
        || !track_width.is_finite()
    {
        return 0;
    }

    let ratio = ((pointer_x - track_left) / track_width).clamp(0.0, 1.0) as f64;
    let raw = (ratio * duration_ms as f64).round();
    raw.clamp(0.0, duration_ms as f64) as u64
}

/// Format milliseconds as `m:ss` (e.g. `"2:05"`).
pub fn format_time_mm_ss(ms: u64) -> String {
    let total_secs = ms / 1000;
    let mins = total_secs / 60;
    let secs = total_secs % 60;
    format!("{mins}:{secs:02}")
}

#[derive(Debug, Default)]
struct SliderInteractionState {
    is_hovered: bool,
    is_dragging: bool,
    /// Pointer X offset relative to the slider container's left edge.
    hover_x: Option<f32>,
    /// Last painted container bounds in window coordinates.
    last_bounds: Option<Bounds<Pixels>>,
    /// Accumulated wave phase clock in milliseconds.
    phase_ms: f32,
    last_tick: Option<Instant>,
}

/// Interactive triple-wave audio progress slider for GPUI.
pub struct WavyAudioSlider {
    state: Arc<Mutex<SliderInteractionState>>,
}

impl Default for WavyAudioSlider {
    fn default() -> Self {
        Self::new()
    }
}

impl WavyAudioSlider {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(SliderInteractionState::default())),
        }
    }

    /// True while the user is actively dragging the seekbar thumb.
    pub fn is_dragging(&self) -> bool {
        self.state.lock().map(|g| g.is_dragging).unwrap_or(false)
    }

    /// Render the slider element with triple-wave animation (or flat bar when `wavy_enabled == false`).
    pub fn render(
        &mut self,
        position_ms: u64,
        duration_ms: u64,
        is_playing: bool,
        wavy_enabled: bool,
        palette: &AlbumThemePalette,
        on_seek: Arc<dyn Fn(u64, &mut Window, &mut App) + Send + Sync>,
        _window: &mut Window,
        _cx: &mut App,
    ) -> impl IntoElement {
        let (is_hovered, is_dragging, hover_x, last_bounds, phase_ms) = {
            let mut guard = self.state.lock().unwrap();
            if is_playing && !guard.is_dragging && wavy_enabled {
                let now = Instant::now();
                let dt_ms = guard
                    .last_tick
                    .map(|prev| (now.duration_since(prev).as_secs_f32() * 1000.0).clamp(0.0, 100.0))
                    .unwrap_or(0.0);
                guard.last_tick = Some(now);
                guard.phase_ms = (guard.phase_ms + dt_ms) % PHASE_WRAP_MS;
            } else {
                guard.last_tick = None;
            }
            (
                guard.is_hovered,
                guard.is_dragging,
                guard.hover_x,
                guard.last_bounds,
                guard.phase_ms,
            )
        };

        let percent = if duration_ms == 0 {
            0.0_f32
        } else {
            (position_ms as f64 / duration_ms as f64).clamp(0.0, 1.0) as f32
        };

        let primary = palette.primary();
        let secondary = palette.secondary();

        let layer1_light = shift_tonal_rgba(secondary, 0.18, 0.85, 0.42);
        let layer1_dark = shift_tonal_rgba(secondary, -0.15, 1.30, 0.30);
        let layer2_dark = shift_tonal_rgba(secondary, -0.16, 1.30, 0.68);
        let layer2_light = shift_tonal_rgba(secondary, 0.18, 0.85, 0.58);
        let layer3_light = shift_tonal_rgba(primary, 0.20, 0.90, 0.98);
        let layer3_dark = shift_tonal_rgba(primary, -0.14, 1.35, 0.90);
        let thumb_glow_color = shift_tonal_rgba(primary, -0.10, 1.25, 0.32);
        let thumb_solid_color = shift_tonal_rgba(primary, 0.15, 0.95, 1.0);
        let inactive_track_color = with_alpha(rgb(0xffffff), 0.20);

        let tooltip_info = if (is_hovered || is_dragging) && hover_x.is_some() {
            let hx = hover_x.unwrap_or(0.0);
            let (bounds_left, bounds_width) = last_bounds
                .map(|b| (f32::from(b.origin.x), f32::from(b.size.width)))
                .unwrap_or((0.0, 300.0));
            let track_left = bounds_left + PADDING_X;
            let track_width = (bounds_width - 2.0 * PADDING_X).max(1.0);
            let hover_ms = clamp_seek_ms(bounds_left + hx, track_left, track_width, duration_ms);
            Some((hx, format_time_mm_ss(hover_ms)))
        } else {
            None
        };

        let state_for_paint = Arc::clone(&self.state);
        let state_for_hover = Arc::clone(&self.state);
        let state_for_down = Arc::clone(&self.state);
        let state_for_move = Arc::clone(&self.state);
        let state_for_up = Arc::clone(&self.state);
        let state_for_up_out = Arc::clone(&self.state);

        let seek_on_down = Arc::clone(&on_seek);
        let seek_on_move = Arc::clone(&on_seek);
        let seek_on_up = Arc::clone(&on_seek);
        let seek_on_up_out = on_seek;

        let thumb_radius = if is_hovered || is_dragging {
            THUMB_RADIUS_ACTIVE
        } else {
            THUMB_RADIUS
        };

        div()
            .id("wavy-audio-slider")
            .relative()
            .w_full()
            .h(px(36.0))
            .flex()
            .items_center()
            .cursor_pointer()
            .on_hover(move |hovered, window, _cx| {
                let mut guard = state_for_hover.lock().unwrap();
                guard.is_hovered = *hovered;
                if !*hovered && !guard.is_dragging {
                    guard.hover_x = None;
                }
                drop(guard);
                window.refresh();
            })
            .on_mouse_down(
                MouseButton::Left,
                move |event: &MouseDownEvent, window, cx| {
                    let seek_ms = {
                        let mut guard = state_for_down.lock().unwrap();
                        guard.is_dragging = true;
                        let (bounds_left, bounds_width) = guard
                            .last_bounds
                            .map(|b| (f32::from(b.origin.x), f32::from(b.size.width)))
                            .unwrap_or((0.0, 300.0));
                        let pointer_x = f32::from(event.position.x);
                        guard.hover_x =
                            Some((pointer_x - bounds_left).clamp(0.0, bounds_width));
                        let track_left = bounds_left + PADDING_X;
                        let track_width = (bounds_width - 2.0 * PADDING_X).max(1.0);
                        clamp_seek_ms(pointer_x, track_left, track_width, duration_ms)
                    };
                    seek_on_down(seek_ms, window, cx);
                    window.refresh();
                },
            )
            .on_mouse_move(move |event: &MouseMoveEvent, window, cx| {
                let maybe_seek = {
                    let mut guard = state_for_move.lock().unwrap();
                    let (bounds_left, bounds_width) = guard
                        .last_bounds
                        .map(|b| (f32::from(b.origin.x), f32::from(b.size.width)))
                        .unwrap_or((0.0, 300.0));
                    let pointer_x = f32::from(event.position.x);
                    guard.hover_x =
                        Some((pointer_x - bounds_left).clamp(0.0, bounds_width));
                    if guard.is_dragging {
                        let track_left = bounds_left + PADDING_X;
                        let track_width = (bounds_width - 2.0 * PADDING_X).max(1.0);
                        Some(clamp_seek_ms(
                            pointer_x,
                            track_left,
                            track_width,
                            duration_ms,
                        ))
                    } else {
                        None
                    }
                };
                if let Some(seek_ms) = maybe_seek {
                    seek_on_move(seek_ms, window, cx);
                }
                window.refresh();
            })
            .on_mouse_up(
                MouseButton::Left,
                move |event: &MouseUpEvent, window, cx| {
                    let maybe_seek = {
                        let mut guard = state_for_up.lock().unwrap();
                        if guard.is_dragging {
                            guard.is_dragging = false;
                            let (bounds_left, bounds_width) = guard
                                .last_bounds
                                .map(|b| (f32::from(b.origin.x), f32::from(b.size.width)))
                                .unwrap_or((0.0, 300.0));
                            let track_left = bounds_left + PADDING_X;
                            let track_width = (bounds_width - 2.0 * PADDING_X).max(1.0);
                            Some(clamp_seek_ms(
                                f32::from(event.position.x),
                                track_left,
                                track_width,
                                duration_ms,
                            ))
                        } else {
                            None
                        }
                    };
                    if let Some(seek_ms) = maybe_seek {
                        seek_on_up(seek_ms, window, cx);
                        window.refresh();
                    }
                },
            )
            .on_mouse_up_out(
                MouseButton::Left,
                move |event: &MouseUpEvent, window, cx| {
                    let maybe_seek = {
                        let mut guard = state_for_up_out.lock().unwrap();
                        if guard.is_dragging {
                            guard.is_dragging = false;
                            guard.hover_x = None;
                            let (bounds_left, bounds_width) = guard
                                .last_bounds
                                .map(|b| (f32::from(b.origin.x), f32::from(b.size.width)))
                                .unwrap_or((0.0, 300.0));
                            let track_left = bounds_left + PADDING_X;
                            let track_width = (bounds_width - 2.0 * PADDING_X).max(1.0);
                            Some(clamp_seek_ms(
                                f32::from(event.position.x),
                                track_left,
                                track_width,
                                duration_ms,
                            ))
                        } else {
                            None
                        }
                    };
                    if let Some(seek_ms) = maybe_seek {
                        seek_on_up_out(seek_ms, window, cx);
                        window.refresh();
                    }
                },
            )
            .when_some(tooltip_info, |el, (hx, label)| {
                el.child(
                    div()
                        .absolute()
                        .top(px(-26.0))
                        .left(px((hx - 18.0).max(0.0)))
                        .px(px(8.0))
                        .py(px(2.0))
                        .rounded(px(6.0))
                        .bg(with_alpha(primary, 0.94))
                        .border_1()
                        .border_color(rgba(0xffffff28))
                        .shadow_md()
                        .text_size(px(11.0))
                        .text_color(rgb(0xffffff))
                        .child(label),
                )
            })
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
                        if width <= 2.0 * PADDING_X {
                            return;
                        }

                        let center_y = top + height * 0.5;
                        let track_left = left + PADDING_X;
                        let track_right = left + width - PADDING_X;
                        let active_track_width = (track_right - track_left).max(1.0);
                        let thumb_x = track_left + percent * active_track_width;

                        // 1. Inactive track from thumb_x to right end
                        if thumb_x < track_right {
                            let mut inactive = PathBuilder::stroke(px(TRACK_THICKNESS));
                            inactive.move_to(point(px(thumb_x), px(center_y)));
                            inactive.line_to(point(px(track_right), px(center_y)));
                            if let Ok(path) = inactive.build() {
                                window.paint_path(path, inactive_track_color);
                            }
                        }

                        // 2. Active segment (triple-wave or flat progress bar)
                        let active_span = thumb_x - track_left;
                        if active_span > 0.5 {
                            if wavy_enabled {
                                let phase1 =
                                    ((phase_ms % 2400.0) / 2400.0) * 2.0 * PI + 2.2;
                                let phase2 =
                                    ((phase_ms % 1800.0) / 1800.0) * 2.0 * PI + 1.2;
                                let phase3 = ((phase_ms % 1300.0) / 1300.0) * 2.0 * PI;

                                let amp1 = if is_dragging { 1.5 } else { 9.5 };
                                let amp2 = if is_dragging { 1.5 } else { 7.0 };
                                let amp3 = if is_dragging { 1.5 } else { 5.0 };

                                paint_wave_layer(
                                    window,
                                    track_left,
                                    thumb_x,
                                    center_y,
                                    160.0,
                                    amp1,
                                    phase1,
                                    1.2,
                                    layer1_light,
                                    layer1_dark,
                                );
                                paint_wave_layer(
                                    window,
                                    track_left,
                                    thumb_x,
                                    center_y,
                                    125.0,
                                    amp2,
                                    phase2,
                                    1.5,
                                    layer2_dark,
                                    layer2_light,
                                );
                                paint_wave_layer(
                                    window,
                                    track_left,
                                    thumb_x,
                                    center_y,
                                    95.0,
                                    amp3,
                                    phase3,
                                    2.0,
                                    layer3_light,
                                    layer3_dark,
                                );
                            }

                            // Crisp baseline bar (also serves as the flat bar when wavy_enabled == false)
                            let mut base = PathBuilder::stroke(px(TRACK_THICKNESS));
                            base.move_to(point(px(track_left), px(center_y)));
                            base.line_to(point(px(thumb_x), px(center_y)));
                            if let Ok(path) = base.build() {
                                window.paint_path(
                                    path,
                                    linear_gradient(
                                        90.0,
                                        linear_color_stop(layer3_light, 0.0),
                                        linear_color_stop(layer3_dark, 1.0),
                                    )
                                    .color_space(ColorSpace::Oklab),
                                );
                            }
                        }

                        // 3. Leading thumb indicator (outer glow + solid inner circle)
                        let glow_r = thumb_radius + 3.5;
                        window.paint_quad(quad(
                            Bounds::new(
                                point(px(thumb_x - glow_r), px(center_y - glow_r)),
                                size(px(glow_r * 2.0), px(glow_r * 2.0)),
                            ),
                            Corners::all(px(glow_r)),
                            thumb_glow_color,
                            Edges::default(),
                            rgba(0x00000000),
                            BorderStyle::default(),
                        ));

                        window.paint_quad(quad(
                            Bounds::new(
                                point(px(thumb_x - thumb_radius), px(center_y - thumb_radius)),
                                size(px(thumb_radius * 2.0), px(thumb_radius * 2.0)),
                            ),
                            Corners::all(px(thumb_radius)),
                            thumb_solid_color,
                            Edges::default(),
                            rgba(0x00000000),
                            BorderStyle::default(),
                        ));
                    },
                )
                .w_full()
                .h_full(),
            )
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_wave_layer(
    window: &mut Window,
    track_left: f32,
    thumb_x: f32,
    center_y: f32,
    wavelength: f32,
    amplitude: f32,
    phase: f32,
    stroke_width: f32,
    color_start: Rgba,
    color_end: Rgba,
) {
    let active_span = thumb_x - track_left;
    if active_span <= 0.5 {
        return;
    }

    let transition_len = TAPER_WINDOW_PX.min(active_span * 0.48);
    let inv_transition = if transition_len > 0.0 {
        1.0 / transition_len
    } else {
        0.0
    };
    let inv_wavelength_2pi = (2.0 * PI) / wavelength;

    let mut builder = PathBuilder::stroke(px(stroke_width));
    builder.move_to(point(px(track_left), px(center_y)));

    let mut x = track_left + WAVE_STEP_PX;
    while x < thumb_x {
        let rel_x = x - track_left;
        let start_env = if inv_transition > 0.0 {
            smootherstep(rel_x * inv_transition)
        } else {
            1.0
        };
        let end_env = if inv_transition > 0.0 {
            smootherstep((active_span - rel_x) * inv_transition)
        } else {
            1.0
        };
        let envelope = start_env * end_env;
        let angle = rel_x * inv_wavelength_2pi - phase;
        let wave_height = (0.5 + 0.5 * angle.sin()) * amplitude * envelope;
        builder.line_to(point(px(x), px(center_y - wave_height)));
        x += WAVE_STEP_PX;
    }

    builder.line_to(point(px(thumb_x), px(center_y)));

    if let Ok(path) = builder.build() {
        window.paint_path(
            path,
            linear_gradient(
                90.0,
                linear_color_stop(color_start, 0.0),
                linear_color_stop(color_end, 1.0),
            )
            .color_space(ColorSpace::Oklab),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_smootherstep_boundaries_and_midpoint() {
        assert_eq!(smootherstep(-0.5), 0.0);
        assert_eq!(smootherstep(0.0), 0.0);
        assert!((smootherstep(0.5) - 0.5).abs() < 1e-6);
        assert_eq!(smootherstep(1.0), 1.0);
        assert_eq!(smootherstep(1.8), 1.0);
    }

    #[test]
    fn test_shift_tonal_rgba_preserves_clamped_alpha_and_shifts_tonality() {
        let indigo = rgb(0x6366f1);
        let brighter = shift_tonal_rgba(indigo, 0.20, 0.90, 0.98);
        let darker = shift_tonal_rgba(indigo, -0.14, 1.35, 0.90);

        assert!((brighter.a - 0.98).abs() < 1e-6);
        assert!((darker.a - 0.90).abs() < 1e-6);
        assert!(brighter.r > darker.r || brighter.g > darker.g || brighter.b > darker.b);

        let clamped_alpha = shift_tonal_rgba(indigo, 0.0, 1.0, 1.5);
        assert_eq!(clamped_alpha.a, 1.0);
    }

    #[test]
    fn test_clamp_seek_ms_handles_zero_and_bounds() {
        assert_eq!(clamp_seek_ms(150.0, 10.0, 200.0, 0), 0);
        assert_eq!(clamp_seek_ms(150.0, 10.0, 0.0, 120_000), 0);
        assert_eq!(clamp_seek_ms(150.0, 10.0, -5.0, 120_000), 0);
        assert_eq!(clamp_seek_ms(f32::NAN, 10.0, 200.0, 120_000), 0);

        assert_eq!(clamp_seek_ms(0.0, 10.0, 200.0, 120_000), 0);
        assert_eq!(clamp_seek_ms(110.0, 10.0, 200.0, 120_000), 60_000);
        assert_eq!(clamp_seek_ms(500.0, 10.0, 200.0, 120_000), 120_000);
    }

    #[test]
    fn test_format_time_mm_ss() {
        assert_eq!(format_time_mm_ss(0), "0:00");
        assert_eq!(format_time_mm_ss(5_900), "0:05");
        assert_eq!(format_time_mm_ss(125_000), "2:05");
        assert_eq!(format_time_mm_ss(3_605_000), "60:05");
    }
}
