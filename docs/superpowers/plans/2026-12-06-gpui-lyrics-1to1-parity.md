# `prism_gpui` 1:1 `LyricsView` Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the standalone `prism_gpui` `LyricsView` binary visually and interactively identical (1:1) to Prism's shipping React `LyricsView` — including all Lucide icons, `LyricsHeader` buttons, `Split`/`Centered` layouts, `Shuffle`/`Repeat`/Volume controls, `calculateBalancedFontSize` scaling, `replace`/`below`/`off` romanization & translation modes, `InterludeIndicator`, `Re-sync to music` pill, and `LyricsSettingsModal` — while preserving the 3 GPU optimizations.

**Architecture:** Modularize `src-tauri/crates/prism_gpui/src/` into focused components (`icons.rs`, `settings.rs`, `header.rs`, `volume_slider.rs`, `settings_modal.rs`, `layouts.rs`) backed by `PlayerState` (`prism_core`), `LyricsView`, and `WavyAudioSlider`. Load embedded MIT Lucide SVGs via a GPUI `AssetSource` so every button and control renders crisp vector icons.

**Tech Stack:** Rust (2021), `gpui = "0.2.2"` (Apache-2.0), `prism_core`, `serde`/`serde_json`, MIT Lucide SVG paths.

**Spec:** User request in session ("make it look IDENTICAL to the actual app lyric page with all the buttons, icons, settings, scaling, animations, etc.").

## Global Constraints

- **Worktree & Branch:** All edits stay in `prism-windows-rust-ui` (`exp/gpui-lyrics-poc`). Do NOT touch `prism-windows` (`master`).
- **License Purity:** `prism_gpui` remains MIT/Apache-2.0 compatible (Lucide icons are ISC/MIT; `gpui = "0.2.2"` is Apache-2.0).
- **Preserve 3 GPU Optimizations:**
  1. Pre-baked `128×128` Oklab gradient + dim opacity scrim in `background.rs` (no full-screen 4K `linear_gradient` shader quads).
  2. `WavyAudioSlider` ON capped at 30 FPS (`33 ms` timer); 239 Hz `request_animation_frame()` only while dragging.
  3. Wavy OFF uses `1 Hz + next-syllable-boundary` wakes (`next_lyric_wake_delay_ms`).

## Review Focus

- **SVG `AssetSource` Path Resolution:** Every Lucide SVG path passed to `gpui::svg().path(...)` must resolve from the in-memory `AssetSource` without hitting disk or returning `None` (black/missing icon).
- **Zero-Duration / Unsynced / No-Track States:** `InterludeIndicator`, `calculateBalancedFontSize`, volume control, and `LyricsSettingsModal` must handle empty lyrics and `duration_ms == 0` without panics or NaN layouts.
- **Volume & Shuffle/Repeat State:** `PlayerState` volume (`0.0..=1.0`), `shuffle_enabled`, and `repeat_mode` (`Off | All | One`) must actually control `GlobalAudioEngine` playback and auto-advance on track end.
- **Contrast & Legibility:** Primary button foreground (`--color-stop-1-text`) must compute luminance against `palette.primary()` so white/light album themes don't produce unreadable white-on-white buttons.
- **Settings Persistence:** `LyricsSettings` changes (blur amount, dim opacity, layout, font preset, romanization/translation mode, wavy toggle) must update the pre-baked backdrop/UI immediately and persist across restarts.

---

### Task 1: Embedded Lucide SVG `AssetSource`, Contrast Tokens & Extended `PlayerState`

**Files:**
- Create: `src-tauri/crates/prism_gpui/src/icons.rs`
- Modify: `src-tauri/crates/prism_gpui/src/theme.rs`
- Modify: `src-tauri/crates/prism_gpui/src/player_state.rs`

- [ ] **Step 1: Create `icons.rs` with in-memory `PrismAssets` (`gpui::AssetSource`) and MIT Lucide SVG strings**

Include exact Lucide 24×24 SVG definitions for: `mic-2`, `languages`, `globe`, `settings-2`, `picture-in-picture-2`, `maximize-2`, `minimize-2`, `x`, `shuffle`, `skip-back`, `play`, `pause`, `skip-forward`, `repeat`, `repeat-1`, `volume-2`, `volume-1`, `volume-x`, `target`, `columns-2`, `chevron-left`, `chevron-right`, `refresh-cw`, `search`, `check`.
**Mandatory check:** Inspect `gpui-0.2.2/src/svg_renderer.rs` (or `elements/svg.rs`) in `~/.cargo` to verify whether `svg().text_color(...)` requires `stroke="white"` / `fill="none"` vs `stroke="currentColor"` so stroke-only Lucide icons never render black or blank.

- [ ] **Step 2: Add `contrast_text_for(color: Rgba) -> Rgba` in `theme.rs` + unit test**

Compute relative luminance (`0.2126*R + 0.7152*G + 0.0722*B`) to return `#09090b` for bright primary stops and `#ffffff` for dark stops (matching `--color-stop-1-text`).

- [ ] **Step 3: Extend `PlayerState` with `volume: f32`, `muted: bool`, `shuffle_enabled: bool`, `repeat_mode: RepeatMode` (`Off | All | One`), `set_volume`, `toggle_mute`, `toggle_shuffle`, `cycle_repeat_mode`, and auto-advance**

Wire `engine.set_volume(...)` directly to `prism_core::audio::GlobalAudioEngine`.

- [ ] **Step 4: Run `cargo test -p prism_gpui` and verify PASS**

---

### Task 2: `LyricsSettings` Persistence & `LyricsSettingsModal` (`settings.rs` & `settings_modal.rs`)

**Files:**
- Create: `src-tauri/crates/prism_gpui/src/settings.rs`
- Create: `src-tauri/crates/prism_gpui/src/settings_modal.rs`
- Modify: `src-tauri/crates/prism_gpui/src/background.rs` (accept `BackgroundType`, `blur_amount`, `dim_opacity`, `custom_bg_color`)

- [ ] **Step 1: Implement `LyricsSettings` struct + JSON load/save (`app_data_dir.join("gpui_lyrics_settings.json")` reusing `PlayerState::app_data_dir` and `--db <dir>`) + unit tests**

Include: `background_type` (`AlbumArtBlur | DynamicGlow | AlbumArtColor | SolidColor | AmoledBlack`), `bg_blur_amount: f32`, `bg_dim_opacity: f32`, `custom_bg_color: String`, `layout_mode` (`Split | Centered`), `animation_style` (`LosslessGlow | AppleMusic | Minimal | Static`), `font_size_preset` (`Balanced | Small | Large | Custom`), `custom_font_size: f32`, `wavy_seekbar_enabled: bool`, `show_audio_specs: bool`, `auto_hide_controls: bool`, `romanization_mode` (`Off | Below | Replace`), `translation_mode` (`Off | Below | Replace`).

- [ ] **Step 2: Parameterize `background.rs` backdrop baker with `LyricsSettings`**

Re-bake `128×128` `blurred_bg` whenever `bg_blur_amount`, `bg_dim_opacity`, or `background_type` changes.

- [ ] **Step 3: Build glassmorphic `LyricsSettingsModal` matching `LyricsSettingsModal.tsx`**

Render modal overlay with categorized sections (Background & Blur/Dim, Layout & Typography, Language & Playback) and instant live updates.

- [ ] **Step 4: Run `cargo test -p prism_gpui` and verify PASS**

---

### Task 3: `LyricsHeader` & `PlayerVolumeControl` (`header.rs` & `volume_slider.rs`)

**Files:**
- Create: `src-tauri/crates/prism_gpui/src/header.rs`
- Create: `src-tauri/crates/prism_gpui/src/volume_slider.rs`

- [ ] **Step 1: Build `LyricsHeader` matching `LyricsHeader.tsx` 1:1**

Left: `40×40` `rounded-[12px]` primary-tinted `Mic2` icon + `"Word Synced Lyrics"` / `"Synced Lyrics"` / `"Unsynced Lyrics"` + optional monospace `{kbps} kb/s • {kHz} kHz` pill.
Right: 6 `40×40` `rounded-[12px]` icon buttons (`Languages`, `Globe`, `Settings2`, `PictureInPicture2` toggles layout/compact, `Maximize2`/`Minimize2` toggles window fullscreen/maximize, `X` resets/closes). Support `auto_hide_controls` fade on mouse inactivity.

- [ ] **Step 2: Build `PlayerVolumeControl` (`volume_slider.rs`)**

Mute/unmute `Volume2`/`Volume1`/`VolumeX` icon button + interactive horizontal slider + `{pct}%` monospace label, matching `PlayerVolumeControl.tsx`.

- [ ] **Step 3: Run `cargo test -p prism_gpui` and verify PASS**

---

### Task 4: Typography Scaling, `Replace`/`Below`/`Off` Modes, `InterludeIndicator` & `Re-sync` Pill

**Files:**
- Modify: `src-tauri/crates/prism_gpui/src/lyrics_parser.rs`
- Modify: `src-tauri/crates/prism_gpui/src/lyrics_view.rs`

- [ ] **Step 1: Port `calculate_balanced_font_size` from `src/utils/lyricsTypography.ts` + unit tests**

Compute viewport-scaled font size (`22.0..=56.0` px) based on `avail_width`, `target_height`, CJK/Latin width heuristics, and preset (`Balanced`, `Small`, `Large`, `Custom`).

- [ ] **Step 2: Support `romanization_mode` & `translation_mode` (`Off | Below | Replace`)**

When `romanization_mode == Replace` (as in the `UP NO MORE` screenshot), replace the primary lyric text with `line.romanized` (and distribute syllable timings across words if syllable-level romanization is absent).

- [ ] **Step 3: Detect instrumental gaps (`> 4000 ms`) & render 3-dot `InterludeIndicator`**

Insert interlude gap markers between distant lines and render the 3 animated progress dots. Cap the 3-dot interlude animation to **30 FPS** (`33 ms` wake cadence) rather than spinning `request_animation_frame()` at 239 Hz.

- [ ] **Step 4: Track manual scroll (`is_user_scrolled`) & render floating `"Re-sync to music"` pill (`Target` icon)**

- [ ] **Step 5: Run `cargo test -p prism_gpui` and verify PASS**

---

### Task 5: `LyricsSplitLayout` & `LyricsCenteredLayout` Integration (`layouts.rs` & `main.rs`)

**Files:**
- Create: `src-tauri/crates/prism_gpui/src/layouts.rs`
- Modify: `src-tauri/crates/prism_gpui/src/main.rs`

- [ ] **Step 1: Implement `LyricsSplitLayout` matching `LyricsSplitLayout.tsx` 1:1**

- Left 50%: `flex-1` responsive `1:1` square album art with hover `"Fullscreen View"` (`Minimize2`) pill overlay; bottom `max-w-[860px]` block with responsive Title (`clamp`), Artist, Album • Year, `LyricsSeekbar` (`size="lg"`), `border-t white/10` separator, left-aligned `Shuffle | Prev | 48px circular Play/Pause | Next | Repeat`, and right-aligned `PlayerVolumeControl`.
- Right 50%: Floating centered `LyricsView` with `"Re-sync to music"` pill.

- [ ] **Step 2: Implement `LyricsCenteredLayout` matching `LyricsCenteredLayout.tsx` 1:1**

Centered lyrics column + compact track/controls bar + `"Split View"` (`Columns2`) toggle.

- [ ] **Step 3: Wire `PrismAssets` (`Application::new().with_assets(PrismAssets)`), `LyricsHeader`, `LyricsSettingsModal`, `layouts.rs`, and frame pacing in `main.rs`**

- [ ] **Step 4: Run `cargo test -p prism_gpui` and verify PASS**

---

### Task 6: Release Build, Visual Inspection & 4K @ 239 Hz Benchmark Gate

- [ ] **Step 1: Build `cargo build --release -p prism_gpui --manifest-path src-tauri/Cargo.toml`**
- [ ] **Step 2: Re-run 15s CPU/RAM + 8s 3D GPU Engine traces (`WAVY_ON_30FPS` & `WAVY_OFF_1HZ_SYL`), ensuring `prism_gpui.exe` is focused and unoccluded in fullscreen (`WindowBackgroundAppearance::Opaque`) to verify DirectFlip (`0.00%` DWM)**
- [ ] **Step 3: Update `BENCHMARK_REPORT.md` and commit all work on `exp/gpui-lyrics-poc`**
