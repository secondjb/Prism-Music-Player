# GPUI (`prism_gpui`) vs WebView2 (`ed4df12`) — 4K @ 239 Hz Benchmark Gate

**Date:** 2026-12-06  
**Worktree / Branch:** `prism-windows-rust-ui` (`exp/gpui-lyrics-poc`)  
**Binary:** `src-tauri/target/release/prism_gpui.exe` (`10.42 MB`, `gpui = "0.2.2"` Apache-2.0, DirectX 11 + DirectWrite)  
**Test Environment:** 16 logical cores, Windows 11, 4K @ 239 Hz display, Fullscreen (`--fullscreen --autoplay`, opaque `WindowBackgroundAppearance::Opaque`).  
**Measurement Method:** 15s `PrivateMemorySize64` / `WorkingSet64` / `CPU` delta; 8s `\GPU Engine(*engtype_3D)\Utilization Percentage` for `prism_gpui.exe` and `dwm.exe`.

---

## Side-by-Side Comparison

| Metric | WebView2 `ed4df12` (24 FPS Wavy) | `prism_gpui` Idle (Paused) | `prism_gpui` Wavy ON (239 Hz) | `prism_gpui` Wavy OFF (10 Hz tick) |
|---|---:|---:|---:|---:|
| **Private RAM** | `348 MB` | `117.93 MB` | **`236.04 MB`** (-32%) | **`239.14 MB`** (-31%) |
| **Working Set** | `~560 MB` | `75.02 MB` | **`63.25 MB`** (-89%) | **`63.49 MB`** (-89%) |
| **CPU %** | `1.96%` | `0.00%` | **`1.61%`** (at 239 Hz) | **`0.06%`** |
| **Prism GPU 3D %** | `6.77%` (Wavy ON) / `0.55%` (Wavy OFF) | `0.00%` | `41.39%` | `10.06%` |
| **DWM GPU 3D %** | `14.80%` (Wavy ON) / `6.15%` (Wavy OFF) | `0.00%` | **`0.00%`** (-100%) | **`0.00%`** (-100%) |

---

## Key Findings & Root Causes

### Wins
1. **DWM Composition Eliminated (`0.00%` vs `14.80%` / `6.15%`):** Opaque DX11 swapchain (`WindowBackgroundAppearance::Opaque`) + DirectFlip/MPO completely eliminated DWM GPU overhead at 4K @ 239 Hz.
2. **Memory Footprint Slashed (`63 MB` WS vs `~560 MB` WS, `236 MB` Private vs `348 MB`):** Eliminating WebView2/Chromium processes cut Working Set by ~89% and Private RAM by ~32%, with a `10.42 MB` standalone release binary.
3. **CPU Lower Even at 239 Hz (`1.61%` vs `1.96%` at 24 FPS):** Rust + GPUI uses less CPU at 239 FPS than WebView2 uses at 24 FPS, and drops to `0.06%` when Wavy is OFF.

### Gaps / Action Items Before Extending to Full App
1. **High `Prism GPU 3D %` (`41.39%` Wavy ON, `10.06%` Wavy OFF):**
   - **239 Hz vs 24 FPS:** `window.request_animation_frame()` redraws the entire 4K window 239 times/sec (~10× `ed4df12`'s 24 FPS Wavy cap). Throttling `WavyAudioSlider` to 24–30 FPS (like `ed4df12`) would cut Wavy ON GPU ~8–10×.
   - **Full-Screen Oklab Gradient + Blurred Backdrop Repaints:** Even with Wavy OFF (10 Hz timer), `cx.notify()` repaints the full-screen 4K `img(blurred_bg)` + **two** full-screen 4K `linear_gradient(...).color_space(ColorSpace::Oklab)` quads + dark scrim every 100 ms. Pre-baking the 6-stop ambient gradient and scrim directly into the `128×128` CPU backdrop image once per track change (instead of 2 full-screen 4K Oklab shader passes per frame) and only notifying `LyricsView` on active-line/syllable transitions would bring `Wavy OFF` GPU down toward `<1%`.
2. **Text Shaping & Visual Parity:**
   - DirectWrite mixed-script shaping (`Latin + Kanji/Kana + Hangul + Hanzi + Emoji`) compiled and passed UTF-8 `TextRun` alignment tests (`20 passed, 0 failed` in `prism_gpui`).
   - `WavyAudioSlider` ported cleanly to `PathBuilder::stroke` + `linear_gradient` (`ColorSpace::Oklab`) + `smootherstep` end-tapering.
   - Visual inspection of live 4K rendering and syllable glow smoothness on a physical monitor is recommended before committing to full-app migration.
