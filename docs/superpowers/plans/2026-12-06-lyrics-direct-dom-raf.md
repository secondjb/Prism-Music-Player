# Direct DOM `rAF` Karaoke Syllable Animation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate per-syllable React re-renders and 150 ms quantization in fullscreen and pop-out karaoke lyrics by driving syllable state transitions (`idle` → `active` → `past`) via a single shared `requestAnimationFrame` loop and direct DOM/CSS attribute updates.

**Architecture:** Extract a pure, testable syllable timing & clock interpolation module (`src/utils/syllableAnimator.ts`) plus CSS state rules (`src/App.css`). When a lyric line is active, `LyricLineRow.tsx` renders its syllable `<span>` elements once with `data-syl-start`, `data-syl-end`, and CSS variables for the selected animation style's lift/scale/glow, and registers the container ref with the `rAF` animator. The animator interpolates playback time at display refresh rate (60–120 FPS) between 150 ms Rust IPC ticks, pauses automatically when paused or minimized (`isAppHidden()`), and only updates `data-syl-state` on `<span>` elements whose state actually changed on that frame.

**Tech Stack:** React 19, TypeScript, Zustand (`usePlayerStore`), CSS Custom Properties / `data-*` selectors, Vitest (`npm test`), Vite (`npm run build`).

## Global Constraints

- Preserve all 8 `lyricsAnimationStyle` presets (`lossless_glow`, `apple_fluid`, `karaoke_pulse`, `card_pop`, `apple_zoom`, `kinetic_slide`, `cinematic_blur`, `minimal_wave`), romanization (`replace` and `sub` modes), and translation (`replace` and `sub` modes).
- Must work in both the main window (`LyricsView.tsx`) and the pop-out window (`LyricsPopoutView.tsx`).
- Must pause `requestAnimationFrame` immediately when paused or minimized/hidden via `isAppHidden()` / `subscribeAppVisibility` in `src/utils/windowVisibility.ts`.
- Never subscribe `LyricLineRow` or its syllable children to `usePlayerStore((s) => s.currentTime)` while playing.
- Update `prism-windows/docs/ARCHITECTURE.md` before concluding implementation.

## Review Focus

- Seeking backward or forward mid-line (both in main window and pop-out): syllables must immediately snap back to `idle` or `past` without stale `active` states.
- Pausing and resuming mid-syllable: interpolated clock must freeze at the exact paused timestamp and not drift forward while paused.
- Minimizing the window while lyrics are open: `rAF` loop must cancel immediately and resume cleanly on restore.
- Track/line change while active: old line's `rAF` registration must clean up without leaking DOM references, and new line must highlight syllable 0 immediately if `currentTimeMs` is already inside it.
- Empty or zero-duration syllables (`durationMs <= 0`) and `isPast === true`: must not get stuck in `active`.

---

### Task 1: Pure Syllable Clock & State Diff Engine (`src/utils/syllableAnimator.ts`)

**Files:**
- Create: `prism-windows/src/utils/syllableAnimator.ts`
- Test: `prism-windows/src/test/syllableAnimator.test.ts`

**Interfaces:**
- Produces:
  - `export type SyllableVisualState = 'idle' | 'active' | 'past';`
  - `export interface SyllableTarget { el: HTMLElement; startMs: number; endMs: number; state: SyllableVisualState; }`
  - `export function computeSyllableState(currentTimeMs: number, startMs: number, endMs: number, isLinePast: boolean): SyllableVisualState`
  - `export function interpolatePlaybackTimeMs(baseTimeMs: number, basePerfMs: number, nowPerfMs: number, isPlaying: boolean): number`
  - `export function getSyllableAnimationMetrics(style: string): { liftPx: number; scale: number; hasLosslessGlow: boolean }`
  - `export function attachSyllableTimeline(container: HTMLElement, options: { isPlaying: boolean; isLinePast: boolean; getBaseClock: () => { baseTimeMs: number; basePerfMs: number } }): () => void`

- [ ] **Step 1: Write the failing unit tests**

Create `prism-windows/src/test/syllableAnimator.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  computeSyllableState,
  interpolatePlaybackTimeMs,
  getSyllableAnimationMetrics,
} from '../utils/syllableAnimator';

describe('syllableAnimator', () => {
  it('computes idle, active, and past states accurately including seeks and line-past override', () => {
    expect(computeSyllableState(500, 1000, 1500, false)).toBe('idle');
    expect(computeSyllableState(1000, 1000, 1500, false)).toBe('active');
    expect(computeSyllableState(1499, 1000, 1500, false)).toBe('active');
    expect(computeSyllableState(1500, 1000, 1500, false)).toBe('past');
    expect(computeSyllableState(500, 1000, 1500, true)).toBe('past');
    expect(computeSyllableState(1000, 1000, 1000, false)).toBe('past');
  });

  it('interpolates playback time only when playing and freezes when paused', () => {
    expect(interpolatePlaybackTimeMs(12000, 1000, 1050, true)).toBe(12050);
    expect(interpolatePlaybackTimeMs(12000, 1000, 1050, false)).toBe(12000);
    expect(interpolatePlaybackTimeMs(12000, 1000, 900, true)).toBe(12000);
  });

  it('returns expected animation metrics for lossless_glow and minimal_wave', () => {
    expect(getSyllableAnimationMetrics('lossless_glow')).toEqual({
      liftPx: -2.5,
      scale: 1.09,
      hasLosslessGlow: true,
    });
    expect(getSyllableAnimationMetrics('minimal_wave')).toEqual({
      liftPx: 0,
      scale: 1.02,
      hasLosslessGlow: false,
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix prism-windows test -- src/test/syllableAnimator.test.ts`
Expected: FAIL because `../utils/syllableAnimator` does not exist.

- [ ] **Step 3: Implement `src/utils/syllableAnimator.ts`**

Implement `computeSyllableState`, `interpolatePlaybackTimeMs`, `getSyllableAnimationMetrics`, and `attachSyllableTimeline`:
- `attachSyllableTimeline` queries `[data-syl-start][data-syl-end]` inside `container` once on mount, caches `{ el, startMs, endMs, state: '' }` in an array, runs a `requestAnimationFrame` loop (guarded by `isAppHidden()` and `subscribeAppVisibility`), computes `nowMs = interpolatePlaybackTimeMs(...)`, and only calls `el.setAttribute('data-syl-state', nextState)` when `nextState !== item.state`.
- When `!options.isPlaying`, perform one synchronous pass to snap states to `baseTimeMs` and do not schedule `rAF`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix prism-windows test -- src/test/syllableAnimator.test.ts`
Expected: PASS (3/3 tests).

- [ ] **Step 5: Commit**

```powershell
git -C prism-windows add src/utils/syllableAnimator.ts src/test/syllableAnimator.test.ts
git -C prism-windows commit -m "feat(lyrics): add direct-DOM rAF syllable timeline animator"
```

---

### Task 2: CSS State Rules for Syllable Transitions (`src/App.css`)

**Files:**
- Modify: `prism-windows/src/App.css` (append karaoke syllable state rules at bottom)

**Interfaces:**
- Consumes: `data-syl-state="idle" | "active" | "past"` and `--syl-lift`, `--syl-scale` CSS custom properties on `.prism-syl` and `.prism-syl-sub` spans.
- Produces: GPU-composited CSS rules in `src/App.css` driving `transform`, `opacity`, `color`, and optional `data-syl-glow="true"` `text-shadow` without React inline style diffing.

- [ ] **Step 1: Add `.prism-syl` and `.prism-syl-sub` state rules to `prism-windows/src/App.css`**

Define rules for:
- `.prism-syl` (`transition: transform 200ms ease-out, opacity 200ms ease-out, color 200ms ease-out;`)
- `.prism-syl[data-syl-state="idle"]` (`opacity: 0.45; color: rgba(255, 255, 255, 0.45); transform: translate3d(0, 0, 0) scale(1);`)
- `.prism-syl[data-syl-state="active"]` (`opacity: 1; color: #ffffff; transform: translate3d(0, var(--syl-lift, -2.5px), 0) scale(var(--syl-scale, 1.09)); will-change: transform; position: relative; z-index: 35;`)
- `.prism-syl[data-syl-state="active"][data-syl-glow="true"]` (`text-shadow: 0 0 12px var(--color-stop-1, #6366f1), 0 0 24px var(--color-stop-2, #818cf8);`)
- `.prism-syl[data-syl-state="past"]` (`opacity: 0.9; color: rgba(255, 255, 255, 0.9); transform: translate3d(0, 0, 0) scale(1);`)
- `.prism-syl-sub` variants for sub-line romanization and translation (`idle`, `active`, `past`).

- [ ] **Step 2: Verify Vite CSS build**

Run: `npm --prefix prism-windows run build`
Expected: PASS with exit code 0.

- [ ] **Step 3: Commit**

```powershell
git -C prism-windows add src/App.css
git -C prism-windows commit -m "style(lyrics): add GPU-composited CSS rules for data-syl-state"
```

---

### Task 3: Migrate `LyricLineRow.tsx` to Direct DOM `rAF` (Zero React Re-Renders Per Tick)

**Files:**
- Modify: `prism-windows/src/components/lyrics/LyricLineRow.tsx`
- Modify: `prism-windows/src/components/lyrics/LyricsPopoutView.tsx` (if pop-out maintains local `currentTimeSecs` ref)

**Interfaces:**
- Consumes: `attachSyllableTimeline`, `getSyllableAnimationMetrics` from `src/utils/syllableAnimator.ts`, and `usePlayerStore` (`isPlaying`, `currentTime` via `useEffect` clock sync ref—NOT reactive render subscription).

- [ ] **Step 1: Remove `usePlayerStore((s) => s.currentTime * 1000)` from `ActiveSyllableWords`, `ActiveSubRomWords`, and `ActiveSubTransWords` in `LyricLineRow.tsx`**

Replace with:
- A `containerRef = useRef<HTMLDivElement | null>(null)` on the active line's syllable/romanization/translation wrapper.
- A shared clock ref synced via `usePlayerStore.subscribe((s) => s.currentTime, ...)` (plus `isPlaying` from `usePlayerStore((s) => s.isPlaying)`), so `currentTime` ticks update `{ baseTimeMs, basePerfMs }` in memory with **zero React re-renders**.
- Call `attachSyllableTimeline(containerRef.current, ...)` inside `useEffect` when `isActive` and `!isUnsynced`.
- Render syllable `<span>` elements once with `className="prism-syl ..."`, `data-syl-start={syl.timeMs}`, `data-syl-end={syl.timeMs + syl.durationMs}`, `data-syl-glow={hasLosslessGlow ? 'true' : undefined}`, and CSS variables `--syl-lift` / `--syl-scale`.

- [ ] **Step 2: Handle `LyricsPopoutView.tsx` local clock sync**

In `LyricsPopoutView.tsx`, ensure `usePlayerStore.setState({ currentTime: pos })` (already called on seek, or update `usePlayerStore.setState({ currentTime: pos })` in `pollPosition` without subscribing `LyricLineRow` to React renders) or pass an optional `getExternalTimeMs` / sync `usePlayerStore` clock ref cleanly so pop-out lyrics animate at 60–120 FPS too.

- [ ] **Step 3: Run tests and production build**

Run: `npm --prefix prism-windows test; if ($?) { npm --prefix prism-windows run build }`
Expected: All Vitest tests pass (`10+` tests) and `tsc && vite build` exits 0.

- [ ] **Step 4: Commit**

```powershell
git -C prism-windows add src/components/lyrics/LyricLineRow.tsx src/components/lyrics/LyricsPopoutView.tsx
git -C prism-windows commit -m "perf(lyrics): drive active syllable highlighting via direct DOM rAF"
```

---

### Task 4: Update Architecture Docs & Verify Runtime Resource Usage

**Files:**
- Modify: `prism-windows/docs/ARCHITECTURE.md`

- [ ] **Step 1: Document the direct DOM `rAF` syllable animation pipeline in `prism-windows/docs/ARCHITECTURE.md` (Section 5.3 / 5.4)**

- [ ] **Step 2: Run full test & build verification**

Run: `npm --prefix prism-windows test; npm --prefix prism-windows run build; cargo test --manifest-path prism-windows/src-tauri/Cargo.toml`
Expected: All frontend tests, TypeScript/Vite build, and Rust tests pass.

- [ ] **Step 3: Commit, push, and sync desktop replica**

```powershell
git -C prism-windows add -A
git -C prism-windows commit -m "docs: document direct DOM rAF syllable animation pipeline"
git -C prism-windows push origin master
git -C "../Prism Music Player" pull origin master
```
