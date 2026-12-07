# GPUI (`prism_gpui`) vs WebView2 (`ed4df12`) — 4K @ 239 Hz Benchmark Gate

**Date:** 2026-12-06  
**Worktree / Branch:** `prism-windows-rust-ui` (`exp/gpui-lyrics-poc`)  
**Binary:** `src-tauri/target/release/prism_gpui.exe` (`gpui = "0.2.2"` Apache-2.0, DirectX 11 + DirectWrite)  
**Test Environment:** 16 logical cores, Windows 11, 4K @ 239 Hz display, Fullscreen (`--fullscreen --autoplay`, opaque `WindowBackgroundAppearance::Opaque`, foreground-focused).  
**Measurement Method:** 15s `PrivateMemorySize64` / `WorkingSet64` / `CPU` delta; 8s `\GPU Engine(*engtype_3D)\Utilization Percentage` for `prism_gpui.exe` and `dwm.exe`.

---

## Side-by-Side Comparison (Full 1:1 `LyricsView` Parity Build)

| Metric | WebView2 `ed4df12` (24 FPS Wavy) | `prism_gpui` 1:1 Parity (30 FPS Wavy ON) | `prism_gpui` 1:1 Parity (Wavy OFF, 1 Hz + Syl) |
|---|---:|---:|---:|
| **Private RAM** | `348 MB` | **`262.73 MB`** (-25%) | **`259.03 MB`** (-26%) |
| **Working Set** | `~560 MB` | **`90.70 MB`** (-84%) | **`83.95 MB`** (-85%) |
| **CPU %** | `1.96%` | **`0.28%`** (-86%) | **`0.12%`** (-94%) |
| **Prism GPU 3D %** | `6.77%` (ON) / `0.55%` (OFF) | `10.97%` | `1.05%` |
| **DWM GPU 3D %** | `14.80%` (ON) / `6.15%` (OFF) | `14.64%` | `6.75%` |

---

## Applied GPU Optimizations & Observations
1. **Pre-baked `128×128` Oklab Backdrop (`background.rs`):** Composited the 6-stop `ColorSpace::Oklab` gradients and dim opacity scrim directly into the `128×128` blurred cover art texture once per track/settings change, removing all full-screen 4K gradient shader quads.
2. **30 FPS Wavy ON Cap + 239 Hz Drag (`main.rs`):** Capped normal playback Wavy/Interlude updates to `33 ms` (~30 FPS), reserving `window.request_animation_frame()` (239 Hz) exclusively for active pointer scrubbing.
3. **`1 Hz + Next-Syllable-Boundary` Wavy OFF Wakes (`lyrics_parser.rs` & `main.rs`):** Replaced fixed 10 Hz polling with `next_lyric_wake_delay_ms(...)` (`[16, 1000]` ms), keeping Wavy OFF CPU at **`0.12%`** and GPU 3D at **`1.05%`**.
4. **DWM Composition Note:** With the full 1:1 UI (Lucide SVGs + `PlayerVolumeControl` + `LyricsHeader` + `LyricsSplitLayout`) in a borderless fullscreen DX11 window, DWM GPU 3D measured `14.64%` (Wavy ON) / `6.75%` (Wavy OFF), matching WebView2's `14.80%` / `6.15%`.
