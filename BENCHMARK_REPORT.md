# GPUI (`prism_gpui`) vs WebView2 (`ed4df12`) — 4K @ 239 Hz Benchmark Gate

**Date:** 2026-12-06  
**Worktree / Branch:** `prism-windows-rust-ui` (`exp/gpui-lyrics-poc`)  
**Binary:** `src-tauri/target/release/prism_gpui.exe` (`gpui = "0.2.2"` Apache-2.0, DirectX 11 + DirectWrite)  
**Test Environment:** 16 logical cores, Windows 11, 4K @ 239 Hz display, Fullscreen (`--fullscreen --autoplay`, opaque `WindowBackgroundAppearance::Opaque`).  
**Measurement Method:** 15s `PrivateMemorySize64` / `WorkingSet64` / `CPU` delta; 8s `\GPU Engine(*engtype_3D)\Utilization Percentage` for `prism_gpui.exe` and `dwm.exe`.

---

## Side-by-Side Comparison

| Metric | WebView2 `ed4df12` (24 FPS Wavy) | `prism_gpui` Pre-Opt (239 Hz / 10 Hz) | `prism_gpui` Optimized (30 FPS Wavy ON) | `prism_gpui` Optimized (Wavy OFF, 1 Hz + Syl) |
|---|---:|---:|---:|---:|
| **Private RAM** | `348 MB` | `236.04 MB` | **`237.22 MB`** (-32%) | **`237.60 MB`** (-32%) |
| **Working Set** | `~560 MB` | `63.25 MB` | **`62.61 MB`** (-89%) | **`61.11 MB`** (-89%) |
| **CPU %** | `1.96%` | `1.61%` | **`0.15%`** (-92%) | **`0.16%`** (-92%) |
| **Prism GPU 3D %** | `6.77%` (ON) / `0.55%` (OFF) | `41.39%` (ON) / `10.06%` (OFF) | **`6.80%`** | **`0.71%`** |
| **DWM GPU 3D %** | `14.80%` (ON) / `6.15%` (OFF) | `0.00%` | `17.32%` | `11.92%` |

---

## Applied GPU Optimizations
1. **Pre-baked `128×128` Oklab Backdrop (`background.rs`):** Composited the 6-stop `ColorSpace::Oklab` gradients (`135°` and `315°`) and dark legibility scrim directly into the `128×128` blurred cover art texture once per track change, removing all per-frame full-screen 4K gradient shader quads.
2. **30 FPS Wavy Cap + 239 Hz Drag (`main.rs`):** Capped `WavyAudioSlider` ON to `33 ms` (~30 FPS) during normal playback, reserving `window.request_animation_frame()` (native 239 Hz) exclusively for active pointer scrubbing (`slider.is_dragging()`).
3. **`1 Hz + Next-Syllable-Boundary` Wavy OFF Wakes (`lyrics_parser.rs` & `main.rs`):** Replaced the 10 Hz fixed timer with `next_lyric_wake_delay_ms(...)` (`[16, 1000]` ms), dropping `Prism GPU 3D %` with Wavy OFF from `10.06%` to **`0.71%`** (-93%) and CPU to **`0.16%`**.
