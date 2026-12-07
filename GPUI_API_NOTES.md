# GPUI `0.2.2` Verified API Cheatsheet

> **Grounded from:** `C:\Users\b1a7e\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\gpui-0.2.2`
> **License:** `Apache-2.0` (MIT-compatible). Never add Zed's GPL-3.0 `ui` or `workspace` crates.

---

## 1. App & Opaque Window Creation
- Entry point: `Application::new().run(|cx: &mut App| { ... });`
- Opening a window:
  ```rust
  cx.open_window(
      WindowOptions {
          window_bounds: Some(WindowBounds::Windowed(Bounds::centered(None, size(px(1280.), px(800.)), cx))),
          window_background: WindowBackgroundAppearance::Opaque, // Default; required for DirectFlip/MPO on Win11
          ..Default::default()
      },
      |window, cx| cx.new(|cx| MyView::new(window, cx)),
  ).unwrap();
  ```
- `WindowOptions::titlebar`: `Option<TitlebarOptions>`.

## 2. State & Reactivity (`Entity<T>`, no `View<T>`)
- `gpui 0.2.2` uses `Entity<T>` (there is no `View<T>` type).
- Create an entity: `let entity: Entity<MyView> = cx.new(|cx| MyView::new(window, cx));`
- Implement `Render` for `MyView`:
  ```rust
  impl Render for MyView {
      fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement { ... }
  }
  ```
- Trigger re-render from `Context<T>`: `cx.notify();`
- Event listener on elements: `.on_click(cx.listener(|this, event, window, cx| { ... }))`
- Spawn async task on foreground executor: `cx.spawn(async move |this, cx| { ... })` (or `window.spawn(cx, async move |cx| { ... })`).
- Keyboard handling: `.on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| { ... }))` or `cx.bind_keys(...)` + `actions!(...)`. Note: a focusable element needs `.track_focus(&self.focus_handle)` to receive key events.

## 3. Custom Painting (`canvas`, `PathBuilder`, `paint_path`, `linear_gradient`)
- `canvas` signature (`src/elements/canvas.rs`):
  ```rust
  pub fn canvas<T: 'static>(
      prepaint: impl 'static + FnOnce(Bounds<Pixels>, &mut Window, &mut App) -> T,
      paint: impl 'static + FnOnce(Bounds<Pixels>, T, &mut Window, &mut App),
  ) -> Canvas<T>
  ```
  `Canvas` implements `Styled` (so `.w_full().h(px(36.))` works).
- `PathBuilder` (`src/path_builder.rs`) **natively supports both filled and stroked paths** via Lyon tessellation:
  - `PathBuilder::stroke(width: Pixels)`
  - `PathBuilder::fill()`
  - Methods: `.move_to(Point<Pixels>)`, `.line_to(Point<Pixels>)`, `.curve_to(to, ctrl)`, `.arc_to(...)`, `.add_polygon(&[Point<Pixels>], closed: bool)`, `.close()`, `.build() -> anyhow::Result<Path<Pixels>>`
- `window.paint_path(path: Path<Pixels>, color: impl Into<Background>)` **natively accepts `linear_gradient`**!
  ```rust
  linear_gradient(
      90., // angle in degrees
      linear_color_stop(rgb(0x6366f1), 0.0),
      linear_color_stop(rgb(0x818cf8), 1.0),
  )
  .color_space(ColorSpace::Oklab)
  ```
- `window.paint_quad(quad(bounds, corner_radii, background, border_widths, border_color, border_style))`
- **Frame Pacing:** `window.request_animation_frame()` schedules `cx.notify(current_view)` on the next VSync. **Do NOT call `window.request_animation_frame()` unconditionally when `WavyAudioSlider` is OFF and no lyric transition is active** (otherwise it spins at 239 Hz idle).

## 4. Text Shaping & DirectWrite Font Fallback
- On Windows, GPUI uses DirectWrite (`dwrote`) for shaping and automatic system font fallback (Latin + CJK + Emoji).
- Single-line shaping (`src/text_system.rs`):
  ```rust
  window.text_system().shape_line(
      text: SharedString, // MUST NOT contain '\n'
      font_size: Pixels,
      runs: &[TextRun],
      force_width: Option<Pixels>,
  ) -> ShapedLine
  ```
- Multi-line shaping: `window.text_system().shape_text(...)`.
- Standard UI text elements (`div().text_size(px(32.)).text_color(...).child("...")`) also shape through DirectWrite automatically; use `TextRun` / `div().flex().flex_wrap()` for per-syllable `Lossless Glow` color/opacity styling.

## 5. Image Rendering (`RenderImage` for Blurred Cover Art)
- `RenderImage::new(data: impl Into<SmallVec<[image::Frame; 1]>>)`
- Note: `gpui`'s `Frame` expects BGRA pixel order (`image::RgbaImage` converted R<->B in-place or `Frame::new(bgra_buffer)`). Verify channel order when constructing `image::Frame::new(rgba_buf)` (GPUI's DirectX11/Metal upload swaps or expects BGRA8—check `src/assets.rs` if colors look channel-swapped).
- Render via `img(Arc<RenderImage>).size_full().object_fit(ObjectFit::Cover)`.
