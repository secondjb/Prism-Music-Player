# Prism Music Player (Windows) — Native Rust UI Evaluation & Migration Plan

> **Purpose:** Self-contained technical brief describing Prism Music Player's current Tauri v2 + React/WebView2 architecture, measured resource profile, exact UI/UX requirements, and a phased plan for evaluating a migration from WebView2/React to a native Rust UI engine. Designed for architectural review and multi-model evaluation.

---

## 1. Current Architecture & Tech Stack

Prism Music Player (`prism-windows`, MIT license) is a local-first, high-resolution desktop music player for Windows 10/11 built on **Tauri v2**, where **all audio, DSP, database, and networking already run in native Rust**, while the **UI runs in Microsoft Edge WebView2 (React 19 + TypeScript)**.

### 1.1 Backend (`src-tauri/` — Native Rust)
* **Audio Engine (`audio.rs`)**: `cpal` (WASAPI) + `symphonia` (FLAC, MP3, AAC, ALAC, Opus, WAV, Vorbis) + `rubato` (cubic sinc resampling `sinc_len: 128`, `oversampling_factor: 256`, `BlackmanHarris2`) + lock-free `rtrb` ring buffer + `AtomicU64`/`AtomicBool` position tracking + equal-power crossfading + gapless preloading + event-driven Windows `IMMNotificationClient` device hotplug watcher.
* **Persistence (`rusqlite`, WAL mode)**:
  * `library.db`: Track metadata, `lyrics_romanization_cache` (pre-calculated CJK/Hangul/Cyrillic romanizations), `album_palette_cache` (6-stop theme colors), and SQLite `LIKE` lyrics search.
  * `playback_state.db`: Queue, user queue, current track, shuffle/repeat, and playback position.
  * `listening_stats.db`: Play history & analytics.
* **Artwork & DSP**: `image` crate (`art_thumbs/` disk JPEG thumbnail cache + `32`-entry full-res LRU), `ebur128` (ReplayGain 2.0 LUFS), `rustfft` + `stratum-dsp` (BPM & musical key analysis).
* **OS & Companion Integration**: `souvlaki` (Windows SMTC), `taskbar.rs` (HWND thumbnail toolbar buttons), `tokio` + `tokio-tungstenite` + `mdns-sd` (encrypted P2P LAN WebSocket sync with `prism-android`).

### 1.2 Frontend (`src/` — React 19 + WebView2)
* **Core UI**: React 19, TypeScript, Vite, Tailwind CSS v4, MUI (`@mui/material`), Zustand, `framer-motion`.
* **Virtualized Track Grid**: `@revolist/react-datagrid` (RevoGrid / Stencil web components) with native Stencil `h(...)` cell templates.
* **Lyrics & Karaoke**: Word/syllable-level synced lyrics (`LyricsView`, `LyricsPopoutView`), direct-DOM `setTimeout` syllable scheduling (`syllableAnimator.ts`), `128×128` pre-baked canvas blur (`usePrebakedBlur.ts`), 30 FPS canvas wavy seekbar (`WavyAudioSlider.tsx`), and on-demand `kuroshiro`/`kuromoji` + `lyric-romanizer` + `pinyin-pro` (cached to SQLite so repeat plays never load Kuromoji).
* **Other Views**: Album/Artist/Playlist grids & detail views, `Chart.js` listening analytics (`StatsView`), `FilterView` (tag/frequency filter), `SettingsView`, `CompanionPairingModal` (QR code), `WordSyncedLyricsFinder`.

---

## 2. The Problem Statement & Measured Baseline

Even after extensive optimization (moving persistence to SQLite, removing polling loops, converting RevoGrid cells to native Stencil VNodes, unmounting hidden views when minimized/in fullscreen lyrics, caching romanizations/thumbnails/palettes on disk, and passing `--js-flags=--optimize-for-size` to WebView2), **WebView2/Chromium imposes a hard resource and compositor floor**.

### Measured Live Profile (`02baecb` Release Build, Windows 11, 16 Logical Cores, 4K @ 239 Hz + 1080p @ 240 Hz)

| Process | Role | Working Set | Private RAM | Avg CPU |
| :--- | :--- | ---: | ---: | ---: |
| `Prism Music Player.exe` | Rust Core, Audio, SQLite, P2P | **50.9 MB** | **18.6 MB** | **0.10%** |
| `msedgewebview2.exe` | Renderer (V8, Blink, React, Grid) | **176.5 MB** | **104.6 MB** | **1.13%** |
| `msedgewebview2.exe` | GPU Process (ANGLE / D3D11 / Skia) | **118.4 MB** | **168.9 MB** | **0.59%** |
| `msedgewebview2.exe` (×2) | WebView2 Browser Host | **159.0 MB** | **39.9 MB** | ~0.2% |
| `msedgewebview2.exe` (×2) | NetworkService + StorageService | **73.3 MB** | **20.7 MB** | ~0.1% |
| **Total Process Tree** | **7 processes** | **578.1 MB** | **352.7 MB** | **2.14%** |

* **3D GPU Engine (8s active lyrics trace)**: Prism **10.06% avg** (7.11–13.62%), DWM **16.09% avg** (12.85–20.75%), System Total **26.32% avg**. *(Idle/less-active views measure ~5.5% Prism / ~7.7% DWM; paused = 0.0% Prism GPU).*

### Core Pain Points Inherent to WebView2
1. **~334 MB Private RAM Fixed Overhead**: 6 Chromium processes are required before rendering a single pixel of Prism's UI (18.6 MB Rust vs. 334.1 MB WebView2).
2. **Multi-Process 240 Hz Compositing**: Smooth 60–240 Hz lyric scrolling, `Lossless Glow` text shadows, and transparent popout overlays (`lyrics-popout`) must traverse Renderer → GPU Process → DWM swapchains, amplifying DWM GPU usage.
3. **IPC & Serialization Tax**: Artwork (base64 data URLs / Blob ObjectURLs), library chunks, and playback position ticks cross the Rust ↔ WebView2 JSON IPC bridge.
4. **Second WebView2 Instance for Popout**: `lyrics-popout` (always-on-top transparent mini lyrics overlay) spawns an additional WebView2 surface with `BroadcastChannel` sync and separate position polling.

---

## 3. Non-Negotiable UI/UX Parity Requirements

Any Rust UI replacement **must** preserve Prism's visual identity and feature set:
1. **Visual Aesthetic**: Dark glassmorphism, dynamic 6-stop album-art-derived color palette (`--color-stop-1..6`), smooth rounded cards/drawers/modals, and crisp Material 3-inspired controls.
2. **High-Density Virtualized Track Table**: Smooth 60+ FPS scrolling over 50,000+ tracks, resizable/reorderable/toggleable columns, row density presets (`compact` to `massive`), multi-selection (`Shift`/`Ctrl`), drag-and-drop onto playlists/queue, inline badges (`Linked`, `Missing`, `Lyrics match`), and context menus.
3. **Studio-Grade Karaoke Lyrics (Fullscreen + Transparent Popout)**:
   * Word/syllable-level progress highlighting (`Lossless Glow`, `Apple Fluid`, `Karaoke Pulse`).
   * Full-resolution cover art in Lyrics/Detail views; low-res thumbnails in grids/tables.
   * Pre-baked blurred album-art background, 30 FPS wavy seekbar, instrumental countdown dots.
   * **Mixed-script typography**: Seamless fallback across Latin, Japanese (Kanji/Kana), Korean (Hangul), Chinese (Hanzi), Cyrillic, and Emoji, plus dual-line romanization & translation display.
4. **Native Windows Integration**: Frameless/custom drag regions, transparent always-on-top popout overlay (`lyrics-popout`), Windows SMTC, Taskbar thumbnail buttons, and system file dialogs.

---

## 4. Candidate Rust UI Engines to Evaluate

| Engine | Rendering Backend | Strengths for Prism | Risks / Gaps |
| :--- | :--- | :--- | :--- |
| **GPUI** (Zed) | DirectX 11/12 (Windows), Metal (macOS) | Closest to web CSS/Flexbox + Tailwind ergonomics; built for 120–240 Hz GPU rendering; tiny RAM (~40–80 MB); native shaders for glow/blur | Windows support is newer than macOS; smaller ecosystem of off-the-shelf widgets (charts, QR, modals, virtualized table must be built) |
| **Iced** | `wgpu` (DX12/Vulkan) + `tiny-skia` | Mature Rust Elm-architecture GUI; active community; custom shader/canvas widgets (`WavyAudioSlider`, charts) straightforward | No built-in virtualized multi-column resizable data grid; glass blur & text glow require custom `wgpu` pipeline work |
| **Slint** | Skia / FemtoVG / Software | Declarative `.slint` UI DSL; very fast startup & low RAM; clean separation from Rust backend | Licensing (Royalty-free / GPL / commercial considerations for closed-source vs MIT); custom dynamic shader effects less flexible than GPUI/wgpu |
| **Floem** | `vello` / `wgpu` / `tiny-skia` | Fine-grained reactive signals (similar to SolidJS/Zustand); good layout model | Smaller ecosystem and less Windows production hardening than Iced/GPUI |

---

## 5. Phased Evaluation & Migration Plan (Strangler-Fig Approach)

Rather than a risky "big-bang" rewrite, evaluate and migrate incrementally while keeping the shipping Tauri app intact:

### Phase 0: Proof-of-Concept & Benchmark Gate (1–2 Weeks)
* **Target**: Build **only** the `lyrics-popout` transparent always-on-top karaoke overlay (or a 2-screen prototype: Virtualized 50k Track List + Karaoke Lyrics View) in the top 1–2 candidate engines (**GPUI** vs **Iced**).
* **Measure against WebView2 baseline**:
  1. Total Working Set & Private RAM (target: `< 80 MB` total).
  2. 240 Hz GPU % & DWM % during active `Lossless Glow` karaoke + blurred cover background.
  3. Cold-start time (target: `< 250 ms`).
  4. **Text shaping quality**: Verify Japanese + Korean + Chinese + Latin + Emoji rendering and `cosmic-text` / DirectWrite font fallback.
* **Go/No-Go Gate**: Only proceed if the prototype matches visual polish AND achieves ≥3× RAM + ≥2× GPU/DWM reduction without excessive custom shader/text-layout maintenance.

### Phase 1: Decouple `prism_core` from Tauri (`src-tauri/`)
* Extract `audio.rs`, `library_db.rs`, `playback_state.rs`, `stats.rs`, `metadata.rs`, `loudness.rs`, `audio_analysis.rs`, and `sync/` into a standalone `prism_core` crate with **zero `tauri` dependency** (replacing `app_handle.emit(...)` with a generic event trait/channel).
* Both the existing Tauri shell and the new Rust UI binary can link `prism_core`, keeping the production app shippable throughout migration.

### Phase 2: Core Shell, Virtualized Track Table & Grids
* Implement window chrome, sidebar navigation, bottom player bar, wavy seekbar (native GPU path/canvas), `AlbumGrid`, `ArtistsGrid`, and the 50k-track virtualized table (zero IPC serialization — reads directly from `Arc<Vec<TrackMetadata>>` and raw decoded thumbnail textures in Rust).
* Replace JS `kuroshiro`/`kuromoji` with a pure-Rust or lightweight morphological analyzer (e.g. `lindera` + IPADIC, or keep pre-calculated SQLite cache + tiny on-demand helper).

### Phase 3: Fullscreen Lyrics, Popout Overlay, Stats & Modals
* Port `LyricsView`, `LyricsPopoutView` (sharing the same Rust process & GPU context — zero second browser process), `StatsView` charts, `FilterView`, `SettingsView`, and P2P QR pairing modal.

### Phase 4: Cutover & Parity Verification
* Verify Windows SMTC, Taskbar thumbnail buttons, drag-and-drop, ReplayGain/BPM batch scanners, P2P Android sync, and 240 Hz frame pacing; retire WebView2/Tauri UI shell.

---

## 6. Questions for Evaluating Models

When reviewing this brief, please evaluate:
1. Given Prism already achieved **~353 MB Private RAM** (with Renderer at **104.6 MB**) and **0.10% Rust audio CPU**, does the ROI of rewriting ~15,000+ lines of React/MUI/RevoGrid UI in Rust justify the maintenance cost?
2. Which Rust UI engine (**GPUI**, **Iced**, **Slint**, or **WinUI 3 via `windows-rs`**) is best suited on **Windows 11 @ 240 Hz** for: (a) glassmorphism + `Lossless Glow` text shaders, (b) a 50k-row resizable/reorderable virtualized table, and (c) mixed CJK/Latin/Emoji text shaping?
3. Is a **hybrid** approach (keeping the main window in Tauri/WebView2, but moving the always-on-top `lyrics-popout` overlay to native Rust/Direct2D/wgpu) a better middle ground?
