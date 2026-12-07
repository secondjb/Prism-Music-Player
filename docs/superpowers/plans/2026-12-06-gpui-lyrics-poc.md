# GPUI Native `LyricsView` PoC & `prism_core` Extraction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract a Tauri-free `prism_core` crate from `src-tauri` and build a standalone native Rust **GPUI** `LyricsView` Windows 11 binary (`prism_gpui`) that links `prism_core` directly and passes a 4K @ 239 Hz CPU/RAM/GPU benchmark gate against the WebView2 `ed4df12` baseline.

**Architecture:** Convert `src-tauri/Cargo.toml` into a Cargo workspace with `crates/prism_core` (zero `tauri` dependency, domain events via `CoreEvent` + `CoreEventSink`) and `crates/prism_gpui` (Apache-2.0 `gpui` binary linking `prism_core` directly with `Arc<...>` and `AtomicU64`). Keep `src-tauri/` (`prism_music_player`) intact and compiling/passing `cargo test` via `TauriEventSink(AppHandle)` on branch `exp/gpui-lyrics-poc` in worktree `../prism-windows-rust-ui`, without touching `master`/`main`.

**Tech Stack:** Rust (2021), Cargo Workspace, `gpui` (`0.2.2`, Apache-2.0, DirectX 11 + DirectWrite), `cpal`, `symphonia`, `rubato`, `rusqlite`, `image`, `tokio-tungstenite`.

**Spec:** User request in session (Phase 1 `prism_core` extraction + Phase 2 GPUI `LyricsView` PoC + Benchmark Gate).

## Global Constraints

- **Git Isolation:** All work happens in worktree `../prism-windows-rust-ui` on branch `exp/gpui-lyrics-poc`. Never touch or break the shipping Tauri/WebView2 app on `master`/`main`.
- **License Purity:** `prism_gpui` MUST remain MIT-compatible — depend ONLY on the Apache-2.0 `gpui` crate and MIT/Apache-2.0 crates; NEVER depend on Zed's GPL-3.0 `ui` or `workspace` crates.
- **Zero `tauri` in `prism_core`:** `prism_core` must have zero `tauri` dependencies. Shell/window/Win32 events (`WindowMinimizedChanged`, `taskbar.rs` media buttons) stay in `src-tauri/`.
- **Grounding First:** Before writing any GPUI UI code, inspect the actual pinned `gpui` crate source/examples in `~/.cargo` and write `GPUI_API_NOTES.md` in the worktree root.
- **Audio Thread Safety:** Never acquire blocking mutexes or allocate memory on the CPAL real-time audio render thread; position remains lock-free via `AtomicU64`.
- **Opaque Window for MPO:** The `prism_gpui` Windows 11 window must be opaque (no per-pixel alpha transparency) to preserve DirectFlip/MPO at 4K @ 239 Hz.

## Review Focus

- **Mixed-Script DirectWrite Shaping:** Lyrics containing Latin + Japanese (Kanji/Kana) + Korean (Hangul) + Chinese (Hanzi) + Emoji must shape and wrap without tofu boxes, clipped ascenders, or panicked glyph runs.
- **Zero-Allocation / Lock-Free Playback Position Read:** Reading `current_position_ms` (`AtomicU64`) at 239 Hz in `prism_gpui` must never block on `prism_core` mutexes or stall the audio thread.
- **Missing or Empty `library.db` / `album_palette_cache` / Cover Art:** `prism_gpui` must launch cleanly with fallback 6-stop indigo palette (`#6366f1`, `#818cf8`) and empty/placeholder lyrics state when no DB or active track exists.
- **Zero-Duration or Unsynced Lyrics Seeking:** Scrubbing `WavyAudioSlider` when `duration_ms == 0` or on plain/unsynced lyrics must clamp safely without division-by-zero or NaN coordinates in `canvas`.
- **Tauri Regression Parity:** After extracting `prism_core`, `src-tauri/` must still compile, pass `cargo test`, and emit equivalent Tauri events via `TauriEventSink`.

---

### Task 1: Workspace Setup & Grounding `gpui` API (`GPUI_API_NOTES.md`)

**Files:**
- Modify: `src-tauri/Cargo.toml`
- Create: `src-tauri/crates/prism_gpui/Cargo.toml`
- Create: `src-tauri/crates/prism_gpui/src/main.rs`
- Create: `GPUI_API_NOTES.md`

**Interfaces:**
- Produces: Cargo workspace root in `src-tauri/Cargo.toml` (`members = [".", "crates/prism_core", "crates/prism_gpui"]`, `default-members = ["."]`), `GPUI_API_NOTES.md` with verified `gpui = "0.2.2"` signatures.

- [ ] **Step 1: Add `[workspace]` with `default-members = ["."]` to `src-tauri/Cargo.toml` and scaffold `crates/prism_gpui`**

Create minimal `src-tauri/crates/prism_gpui/Cargo.toml` depending on `gpui = "0.2.2"` (MIT/Apache-2.0) and a placeholder `src/main.rs`. Temporarily omit `prism_core` until Task 2 creates it, or scaffold a minimal `prism_core` stub first.

- [ ] **Step 2: Fetch `gpui = "0.2.2"` and inspect local `~/.cargo` source & examples**

Run: `cargo fetch --manifest-path src-tauri/Cargo.toml`
Locate `~/.cargo/registry/src/*/gpui-0.2.2/` and read its `src/lib.rs`, `examples/`, `canvas` / `PathBuilder` / `paint_path`, `Entity<T>` / `Context<T>`, `Window`, `TextRun` / `ShapedLine`, and `WindowOptions` (opaque background on Windows).

- [ ] **Step 3: Write `GPUI_API_NOTES.md` in the worktree root**

Document exact verified signatures from `gpui-0.2.2` for:
1. App & Window creation (`Application::new().run(...)`, `cx.open_window(WindowOptions { ... }, ...)`).
2. State & Reactivity (`Entity<T>` vs `View<T>`, `cx.new(...)`, `cx.notify()`, `cx.spawn(...)`).
3. Custom Painting (`canvas(...)`, `PathBuilder`, `window.paint_path(...)`, `window.paint_quad(...)`, `window.request_animation_frame()`), explicitly verifying whether `PathBuilder` supports stroked lines and linear gradients natively in `gpui-0.2.2` (or if stroked/gradient waves must use filled ribbons / multi-segment strokes).
4. Text Shaping & Font Fallback (`TextRun`, `Font`, `window.text_system().shape_line(...)`, DirectWrite fallback behavior).
5. Image Rendering (`RenderImage`, `img(...)` / `window.paint_image(...)` for blurred cover art).
6. License check confirming `gpui = "0.2.2"` is Apache-2.0 and no GPL-3.0 crates are in the tree.

- [ ] **Step 4: Verify `prism_gpui` placeholder compiles**

Run: `cargo check -p prism_gpui --manifest-path src-tauri/Cargo.toml`
Expected: PASS (0 errors).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/Cargo.toml src-tauri/crates/prism_gpui GPUI_API_NOTES.md
git commit -m "chore: scaffold Cargo workspace, pin gpui 0.2.2, and document verified API notes"
```

---

### Task 2: Extract `prism_core` Crate & `CoreEvent` / `CoreEventSink` (Agent A)

**Files:**
- Create: `src-tauri/crates/prism_core/Cargo.toml`
- Create: `src-tauri/crates/prism_core/src/lib.rs`
- Create: `src-tauri/crates/prism_core/src/events.rs`
- Move from `src-tauri/src/` to `src-tauri/crates/prism_core/src/`: `audio.rs`, `library_db.rs`, `playback_state.rs`, `stats.rs`, `metadata.rs`, `loudness.rs`, `audio_analysis.rs`, `sync/mod.rs`
- Modify: `src-tauri/src/lib.rs`, `src-tauri/src/commands/*.rs`, `src-tauri/Cargo.toml`

**Interfaces:**
- Produces in `prism_core::events`:
  - `pub enum CoreEvent { AudioError(String), AudioEnded, AudioDeviceChanged(String), LoudnessProgress { ... }, SyncStateUpdated(...), ... }` (covering every event currently emitted via `AppHandle.emit(...)` in the moved modules)
  - `pub trait CoreEventSink: Send + Sync { fn emit(&self, event: CoreEvent); }`
  - `pub struct NoopEventSink;`
- Produces in `prism_core`:
  - `GlobalAudioEngine::new(sink: Arc<dyn CoreEventSink>)` (or `set_event_sink`) + `position_atomic(&self) -> Arc<AtomicU64>`
  - `stats::init_db(app_data_dir: &Path)`, `playback_state::init_db(app_data_dir: &Path)`
  - `sync::start_p2p_sync_server(app_data_dir: PathBuf, sync_state: Arc<SyncState>, sink: Arc<dyn CoreEventSink>)`
- Keeps in `src-tauri/`:
  - `TauriEventSink(tauri::AppHandle)` implementing `CoreEventSink`
  - `#[tauri::command]` wrappers in `src-tauri/src/commands/`
  - `WindowEvent::Resized` (`window-minimized-changed`), `taskbar.rs`, `souvlaki` media controls.

- [ ] **Step 1: Write unit tests in `prism_core` for `CoreEventSink` & `playback_state` / `library_db` without Tauri**

Test that `NoopEventSink` and a mock `RecordingEventSink` receive `CoreEvent` variants, and that `library_db` / `playback_state` initialize against a temp `PathBuf` without `AppHandle`.

- [ ] **Step 2: Create `crates/prism_core/Cargo.toml` (zero `tauri` deps) and move core modules**

Move `audio.rs`, `library_db.rs`, `playback_state.rs`, `stats.rs`, `metadata.rs`, `loudness.rs`, `audio_analysis.rs`, and `sync/` into `crates/prism_core/src/`. Replace `AppHandle` / `Emitter` with `PathBuf` (`app_data_dir`) and `Arc<dyn CoreEventSink>`.

- [ ] **Step 3: Wire `src-tauri/` back to `prism_core` via `TauriEventSink(AppHandle)`**

Update `src-tauri/src/lib.rs` and `src-tauri/src/commands/*.rs` to re-export/wrap `prism_core` types and keep `#[tauri::command]` handlers, `taskbar.rs`, and `window-minimized-changed` in `src-tauri/`.

- [ ] **Step 4: Run `cargo test` for both `prism_core` and `prism_music_player`**

Run:
`cargo test -p prism_core --manifest-path src-tauri/Cargo.toml`
`cargo test -p prism_music_player --manifest-path src-tauri/Cargo.toml`
Expected: PASS (all tests green, zero `tauri` in `cargo tree -p prism_core`).

- [ ] **Step 5: Commit**

```bash
git add src-tauri/
git commit -m "refactor: extract Tauri-free prism_core crate with CoreEventSink"
```

---

### Task 3: `prism_gpui` Shell, Opaque 4K Window, Blurred Background & Playback Controls (Agent B)

**Files:**
- Modify: `src-tauri/crates/prism_gpui/Cargo.toml` (add `prism_core`, `image`, `parking_lot`, `rusqlite`)
- Create: `src-tauri/crates/prism_gpui/src/theme.rs`
- Create: `src-tauri/crates/prism_gpui/src/background.rs`
- Create: `src-tauri/crates/prism_gpui/src/player_state.rs`
- Modify: `src-tauri/crates/prism_gpui/src/main.rs`

**Interfaces:**
- Consumes: `prism_core::{GlobalAudioEngine, CoreEventSink, library_db, playback_state, metadata}` and `GPUI_API_NOTES.md`
- Produces:
  - `AlbumThemePalette { stops: [Rgba; 6] }` loaded from `library.db` (`album_palette_cache`) with `#6366f1`/`#818cf8` fallback
  - `BlurredCoverBackground`: pre-baked blurred full-res `RenderImage` from `metadata::extract_track_art_with_dir`
  - `PlayerStateEntity`: holds `Arc<GlobalAudioEngine>`, `Arc<AtomicU64>` position handle, current track metadata, play/pause/seek/next/prev actions.

- [ ] **Step 1: Write unit tests for `AlbumThemePalette` parsing & fallback (`theme.rs`)**

Test hex/rgb parsing, 6-stop tonal derivation, and fallback when `album_palette_cache` has no entry.

- [ ] **Step 2: Implement `PlayerStateEntity` & `library.db` / `playback_state.db` direct loader**

Resolve Prism's `%APPDATA%/com.secondjb.prism` (or CLI `--track <path>` / `--db <dir>` override for deterministic testing/benchmarking), load active track + queue, and bind `GlobalAudioEngine` + `AtomicU64` position polling.

- [ ] **Step 3: Implement `BlurredCoverBackground` & opaque Windows 11 `WindowOptions`**

Downscale cover art to `128×128` (or `256×256`) before running `image::imageops::fast_blur` into a GPUI `RenderImage` for the background (keeping full-res art strictly for the foreground album card), rendered inside an opaque window (DirectFlip/MPO compatible) with a 6-stop ambient gradient overlay.

- [ ] **Step 4: Build transport controls bar (Play/Pause, Prev, Next, Track Title/Artist/Album) and verify compilation**

Run: `cargo test -p prism_gpui --manifest-path src-tauri/Cargo.toml`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/crates/prism_gpui/
git commit -m "feat(prism_gpui): add opaque window shell, blurred art background, and prism_core playback binding"
```

---

### Task 4: `prism_gpui` Karaoke `LyricsView` & DirectWrite Text Shaping (Agent C)

**Files:**
- Create: `src-tauri/crates/prism_gpui/src/lyrics_parser.rs`
- Create: `src-tauri/crates/prism_gpui/src/lyrics_view.rs`

**Interfaces:**
- Consumes: `PlayerStateEntity` (current `position_ms`, `is_playing`, `AlbumThemePalette`), `GPUI_API_NOTES.md`
- Produces:
  - `ParsedLyricLine`, `LyricSyllable`, `parse_lyrics(raw: &str, romanized: Option<&str>, translation: Option<&str>) -> Vec<ParsedLyricLine>` supporting standard LRC (`[mm:ss.xx]`), enhanced word-level LRC (`<mm:ss.xx>`), and dual-line romanization/translation.
  - `LyricsView` GPUI component with `Lossless Glow` active syllable highlighting, smooth auto-scroll to active line, click-to-seek on any line, and DirectWrite mixed-script shaping verification.

- [ ] **Step 1: Write unit tests for `lyrics_parser.rs` & mixed-script test fixture**

Test standard LRC, enhanced `<mm:ss.xx>` syllable timings, dual-line romanization/translation pairing, and a mixed-script fixture containing Latin + Japanese (Kanji/Kana) + Korean (Hangul) + Chinese (Hanzi) + Emoji (`"Prism ✨ 光と影 빛과 그림자 光影交錯"`).

- [ ] **Step 2: Implement `lyrics_parser.rs`**

Parse timestamps, syllable durations, interlude gaps (>4s), and romanized/translated lines.

- [ ] **Step 3: Implement `LyricsView` in `lyrics_view.rs` with `Lossless Glow` & smooth auto-scroll**

Render active, past, and upcoming lines; interpolate syllable progress from `AtomicU64` position at display refresh rate; apply `Lossless Glow` highlight + scale/opacity transitions; auto-scroll smoothly to center the active line; verify DirectWrite shapes the mixed-script fixture cleanly.

- [ ] **Step 4: Run `cargo test -p prism_gpui` and verify rendering**

Run: `cargo test -p prism_gpui --manifest-path src-tauri/Cargo.toml`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/crates/prism_gpui/src/lyrics_parser.rs src-tauri/crates/prism_gpui/src/lyrics_view.rs
git commit -m "feat(prism_gpui): add karaoke LyricsView with Lossless Glow and mixed-script shaping"
```

---

### Task 5: `prism_gpui` Native Triple-Wave `WavyAudioSlider` (Agent D)

**Files:**
- Create: `src-tauri/crates/prism_gpui/src/wavy_slider.rs`
- Note: Do NOT touch `main.rs` here (Tasks 4 and 5 run in parallel; `main.rs` wiring happens in a dedicated integration step right after both finish).

**Interfaces:**
- Consumes: `AlbumThemePalette` (`stops[0..6]`), `position_ms` (`u64`), `duration_ms` (`u64`), `is_playing` (`bool`), `on_seek: Box<dyn Fn(u64, &mut Window, &mut App)>`
- Produces: `WavyAudioSlider` standalone GPUI component with exact 3-layer sine-wave geometry (wavelengths `160.0`, `125.0`, `95.0` px; `smootherstep` end tapering; 6-stop tonal palette; pointer scrub + hover time tooltip).

- [ ] **Step 1: Write unit tests for `smootherstep`, tonal HSV shift, and scrub-to-ms clamping**

Test `smootherstep(0.0) == 0.0`, `smootherstep(1.0) == 1.0`, `duration_ms == 0` clamping, and pointer X -> `position_ms` conversion.

- [ ] **Step 2: Implement `WavyAudioSlider` using GPUI `canvas` + `PathBuilder`**

Port the 3-layer sine-wave math (wavelengths `160px`, `125px`, `95px`, phase advance when `is_playing && !is_dragging`, `smootherstep` end taper, thumb glow + solid thumb, and hover timestamp tooltip).

- [ ] **Step 3: Add `W` key Wavy ON/OFF toggle & conditional frame pacing in `main.rs` integration step**

Wire `LyricsView` and `WavyAudioSlider` into `main.rs` with a `W` keyboard toggle for Wavy ON/OFF (plus optional 30 FPS vs 239 Hz pacing check), ensuring the app does not unconditionally spin `window.request_animation_frame()` at 239 Hz when Wavy is OFF and no lyric transition is active.
Run: `cargo test -p prism_gpui --manifest-path src-tauri/Cargo.toml`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src-tauri/crates/prism_gpui/src/wavy_slider.rs src-tauri/crates/prism_gpui/src/main.rs
git commit -m "feat(prism_gpui): port triple-wave WavyAudioSlider to GPUI canvas"
```

---

### Task 6: Release Build & 4K @ 239 Hz Benchmark Gate

**Files:**
- Create: `BENCHMARK_REPORT.md` (in worktree root)

- [ ] **Step 1: Build release binary of `prism_gpui` and verify license tree**

Run:
`cargo build --release -p prism_gpui --manifest-path src-tauri/Cargo.toml`
`cargo tree -p prism_gpui --manifest-path src-tauri/Cargo.toml -e normal` (verify no GPL-3.0 crates)

- [ ] **Step 2: Run 15s CPU/RAM + 8s 3D GPU Engine trace at 4K @ 239 Hz**

Launch `prism_gpui.exe` with active `Lossless Glow` lyrics + live `WavyAudioSlider` ON (and also measure Wavy OFF if toggleable), capture 15s Private RAM / Working Set / CPU% and 8s GPU 3D Engine% for `prism_gpui.exe` and `dwm.exe` via Windows performance counters.

- [ ] **Step 3: Write `BENCHMARK_REPORT.md` comparing side-by-side against `ed4df12` WebView2 baseline**

Compare against:
- Private RAM: `348 MB` (WS `~560 MB`)
- CPU: `1.96%`
- GPU (Wavy ON): `6.77% Prism / 14.80% DWM`
- GPU (Wavy OFF): `0.55% Prism / 6.15% DWM`
Include visual/text-shaping observations and any gaps before deciding on full-app migration.

- [ ] **Step 4: Commit**

```bash
git add BENCHMARK_REPORT.md
git commit -m "docs: record 4K 239Hz GPUI vs WebView2 benchmark gate results"
```
