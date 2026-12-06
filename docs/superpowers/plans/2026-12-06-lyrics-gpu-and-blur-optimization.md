# Fullscreen Lyrics GPU & Pre-Baked Blur Optimization Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the unblurred background flash on rapid track skips and reduce fullscreen lyrics Windows 3D GPU usage (`msedgewebview2.exe` + `dwm.exe`) from ~26–47% down to near-zero while keeping the exact wavy seekbar and `Lossless Glow` experience.

**Architecture:** Pre-bake blurred backgrounds synchronously at `128×128` without ever falling back to unblurred artwork, and replace the per-frame Canvas 2D `WavyAudioSlider` (`clearRect` + `Math.sin` + `createLinearGradient`) with pre-computed SVG wave paths driven by the Web Animations API (`element.animate`) and 150 ms store-synced `transform` progress updates—eliminating `requestAnimationFrame` loops during normal playback.

**Tech Stack:** React 18, TypeScript, SVG + Web Animations API (WAAPI), Offscreen HTML5 Canvas (`128×128`), Vitest.

---

## Global Constraints
- Preserve the exact visual appearance of `WavyAudioSlider` (3 layered sine waves with 2400ms/1800ms/1300ms periods, dynamic `--color-stop-1`/`--color-stop-2` colors, baseline bar, leading thumb + glow, hover/drag tooltip) and `Lossless Glow` lyrics.
- Pause/play, seek, track change, and drag-scrubbing must remain instantaneous and accurate.
- Follow `prism-windows/AGENTS.md`: update `docs/ARCHITECTURE.md`, run `npm test`, `npm run build`, and `cargo test`, commit/push `prism-windows` to `origin/master`, and pull into `../Prism Music Player`.

## Review Focus
- Rapidly skipping 5+ tracks in a row must never flash an unblurred `trackArt` / `bgTrackArt` background.
- Pausing and resuming mid-track must immediately freeze and resume the 3 wavy seekbar layers at their current phase without jumping.
- Dragging the seekbar must track the cursor at full frame rate and commit the exact seek position on mouseup.
- Switching tracks must update the SVG wave colors when `--color-stop-1` / `--color-stop-2` change.
- Minimizing the window (`isAppHidden()`) must pause WAAPI animations cleanly.

---

### Task 1: Fix Rapid-Skip Unblurred Background Flash

**Files:**
- Modify: `src/utils/usePrebakedBlur.ts`
- Modify: `src/components/LyricsView.tsx`
- Test: `src/test/prebakedBlur.test.ts` (pure helper unit tests)

- [ ] **Step 1:** Export a pure helper `computeScaledBlur(blurPx: number): number` and `prebakeBlurDataUrl(...)` from `src/utils/usePrebakedBlur.ts`. Use `CANVAS_SIZE = 128` (4× fewer pixels than `256×256`) and synchronous `canvas.toDataURL('image/jpeg', 0.8)` when `img.complete` so cached thumbnails bake in `<1ms` with zero async gap.
- [ ] **Step 2:** In `usePrebakedBlur`, never initialize or reset `bakedUrl` to the unblurred `src` while `blurPx > 0` and `enabled` is true. Keep the previous `bakedUrl` visible until the new blurred image finishes baking (only clearing if `src` is `null` and stays `null`, or keep last baked URL during transient track switches).
- [ ] **Step 3:** In `src/components/LyricsView.tsx`, remove the unblurred `|| bgTrackArt || trackArt` / `|| customBgPath` fallback on `album_art_blur`, `custom_photo`, and `dynamic_glow` when `bgBlurAmount > 0`, so unblurred artwork is never rendered as the background.
- [ ] **Step 4:** Add unit tests in `src/test/prebakedBlur.test.ts` and run `npm test`.

---

### Task 2: Isolate GPU Baseline (Diagnostic Check)

**Files:**
- None (measurement only)

- [ ] **Step 1:** Before rewriting `WavyAudioSlider`, run a 5-second `\GPU Engine(*)\Utilization Percentage` check while the player is **paused** vs **playing** in `LyricsView` (and/or with `WavyAudioSlider` disabled via Settings -> `Wavy Seekbar` off) to quantify the exact 3D GPU % attributable to `WavyAudioSlider` vs `LyricsView` static compositing / dual-GPU DWM overhead.

---

### Task 3: Replace Canvas 2D `WavyAudioSlider` with Compositor-Driven SVG + WAAPI

**Files:**
- Modify: `src/components/WavyAudioSlider.tsx`
- Test: `src/test/wavySliderPath.test.ts`

- [ ] **Step 1:** Create a pure SVG path generator `buildWaveTilePath(wavelength: number, amplitude: number, totalWidth: number, centerY: number): string` that pre-computes a periodic sine-wave `<path>` (`totalWidth = containerWidth + wavelength`) once per resize/size change.
- [ ] **Step 2:** Render the 3 wave layers as SVG `<path>` elements inside an `<svg>` clipped to `[0 .. thumbX]`, and drive their horizontal phase motion (`translate3d(-wavelength px, 0, 0)`) using the **Web Animations API (`pathEl.animate(...)`)** with durations `2400ms`, `1800ms`, `1300ms` (`iterations: Infinity`).
  - `isPlaying && !isDragging && active && !isHidden` -> `anim.play()`; otherwise `anim.pause()`. This preserves exact phase on pause/play with **0 `requestAnimationFrame` loops** and **0 Canvas 2D draws**.
- [ ] **Step 3:** Update progress clip width and thumb `translate3d(thumbX, 0, 0)` using `usePlayerStore.subscribe` on `currentTime` (with `transition: transform 160ms linear` during playback and `transition: none` during drag), plus `ResizeObserver` for container width.
- [ ] **Step 4:** Keep `subscribeToCurrentTime`, `formatTooltip`, hover/drag tooltip DOM refs, and `--color-stop-1` / `--color-stop-2` reactivity intact.
- [ ] **Step 5:** Add unit tests for `buildWaveTilePath` in `src/test/wavySliderPath.test.ts` and run `npm test`.

---

### Task 4: Audit & Minimize Remaining `LyricsView` GPU Compositing

**Files:**
- Modify: `src/components/lyrics/LyricsCenteredLayout.tsx`
- Modify: `src/components/lyrics/LyricsSplitLayout.tsx`

- [ ] **Step 1:** Ensure `backdrop-blur` is not active on hidden/idle elements when `!controlsVisible` and verify no idle CSS animations or `framer-motion` layers remain active during steady-state playback.

---

### Task 5: Verify, Build, Document, Sync & Re-Measure GPU

**Files:**
- Modify: `docs/ARCHITECTURE.md`

- [ ] **Step 1:** Update `docs/ARCHITECTURE.md` with the SVG/WAAPI `WavyAudioSlider` and synchronous `128×128` `usePrebakedBlur` architecture.
- [ ] **Step 2:** Run `npm test`, `npm run build`, and `cargo test`.
- [ ] **Step 3:** Commit and push `prism-windows` to `origin/master`, then pull into `../Prism Music Player`.
- [ ] **Step 4:** Re-run the Windows GPU Engine + CPU trace on the rebuilt binary and compare against the `2:26:17 PM` baseline (`7.6%` WebView2 GPU, `18.5%` DWM GPU, `1.60%` CPU).
