# Lyrics GPU/DWM Experiment & `prism_core` Extraction Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the remaining non-composited CSS repaints in `LyricsView` and idle `lyrics-popout` overhead, re-benchmark the 4K @ 239 Hz active-lyrics GPU/DWM trace, and define the `prism_core` event-sink abstraction.

**Architecture:** First verify that the main window is already opaque (confirmed: `tauri.conf.json` has no `transparent: true`, Mica, or DWM frame extensions; only `lyrics-popout` in `commands/playback.rs:139` is transparent). Then fix the three remaining WebView2 repaint/reflow triggers (`font-weight: 700` on sub-lines, live `text-shadow` toggling on `lossless_glow`, and `backdropFilter` on `card_pop`), gate `useMainWindowPopoutBridge`, and re-measure GPU/DWM before deciding on a GPUI Phase 0 prototype.

**Tech Stack:** React 19, CSS (`App.css`), TypeScript, Rust, Tauri v2.

## Global Constraints

- Follow `prism-windows/AGENTS.md`: update `prism-windows/docs/ARCHITECTURE.md` if behavior/architecture changes.
- Preserve visual fidelity of `Lossless Glow`, romanization/translation sub-lines, and `card_pop`.

---

### Task 1: Eliminate Syllable Reflows, Live `text-shadow` Toggling & `card_pop` Backdrop Blur

**Files:**
- Modify: `prism-windows/src/App.css:687-750`
- Modify: `prism-windows/src/components/lyrics/LyricLineRow.tsx:418-447,538-550`

- [ ] **Step 1: Remove `font-weight: 700` from active romanization/translation spans in `App.css`**

In `src/App.css`, remove `font-weight: 700;` from `.prism-syl-sub[data-syl-state='active']` and `.prism-syl-trans[data-syl-state='active']`, keeping constant font weight and relying on `color` + `opacity` + `transform: translate3d(0, -1px, 0) scale(1.06)` so syllable ticks never trigger layout reflows.

- [ ] **Step 2: Restrict `.prism-syl` CSS transitions to `transform, opacity` only & remove `backdropFilter` on `card_pop`**

In `src/App.css` and `LyricLineRow.tsx`:
- Ensure `.prism-syl`, `.prism-syl-sub`, and `.prism-syl-trans` have `transition: transform ..., opacity ...` **only** (never `transition: all` or interpolating `color` / `text-shadow` at 240 Hz).
- If using a dual-layer/static glow, scope it strictly to the active line only (never allocate `::after` / `will-change` compositor layers for every syllable in the song).
- In `LyricLineRow.tsx:544`, remove `backdropFilter: 'blur(20px)'` from the moving `isCardPopActive` card (use a rich translucent dark surface `rgba(24, 24, 32, 0.72)` + border/shadow) so DWM doesn't sample a 4K backdrop every frame during the 280 ms `transform` transition.

- [ ] **Step 3: Run frontend tests & build**

Run: `npm --prefix prism-windows test` and `npm --prefix prism-windows run build`
Expected: PASS.

---

### Task 2: Gate `useMainWindowPopoutBridge` & Destroy Popout on Close

**Files:**
- Modify: `prism-windows/src/hooks/usePopoutSync.ts:33-155`
- Modify: `prism-windows/src-tauri/src/commands/playback.rs:149-165`

- [ ] **Step 1: Gate `STATE_CHANGE` broadcasts in `useMainWindowPopoutBridge`**

In `src/hooks/usePopoutSync.ts`, track `popoutConnectedRef = useRef(false)`. Set it `true` when `REQUEST_SYNC` or `COMMAND` arrives from the popout, and reset to `false` when `POPOUT_CLOSED` arrives. Skip `bc.postMessage({ type: 'STATE_CHANGE', ... })` whenever `!popoutConnectedRef.current`.

- [ ] **Step 2: Close (destroy) `lyrics-popout` instead of hiding it**

In `src-tauri/src/commands/playback.rs`, update `close_lyrics_popout` (and the hide branch of `toggle_lyrics_popout`) to call `let _ = window.close();` instead of `window.hide()`, and hook `WindowEvent::Destroyed` in `lib.rs` (plus `beforeunload` in `usePopoutSync.ts`) to emit `"lyrics-popout-closed"` / `POPOUT_CLOSED` so `popoutConnectedRef` resets even on OS-initiated closes (`Alt+F4` / taskbar).

- [ ] **Step 3: Run Rust & frontend tests**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml` and `npm --prefix prism-windows test`
Expected: PASS.

---

### Task 3: Re-Benchmark 8s Active Lyrics Trace (Go/No-Go Gate)

- [ ] **Step 1: Rebuild release binary via `Build-And-Replace.bat`**
- [ ] **Step 2: Run 8s Windows 3D GPU Engine + 15s CPU/RAM trace during active `Lossless Glow` fullscreen lyrics at 4K @ 239 Hz, plus an 8s A/B trace with `WavyAudioSlider` paused/hidden (to separate 30 FPS canvas DWM cost from 240 Hz `LyricLineRow` CSS transitions)**
- [ ] **Step 3: Compare against `10.06% Prism / 16.09% DWM / 26.32% Total`**
  - If GPU/DWM drops to `~4–8%`, WebView2's remaining cost is purely RAM (~353 MB Private).
  - If DWM remains `>12–15%`, Chromium's 4K @ 239 Hz windowed swapchain compositing is the ceiling, justifying a Phase 0 GPUI prototype.

---

### Task 4: `prism_core` Extraction Architecture (`CoreEvent` + `EventSink`)

**Files (Target Workspace Split):**
- Create: `prism-windows/src-tauri/crates/prism_core/` (pure Rust library, **zero `tauri` dependency**)
  - `src/events.rs`: `CoreEvent` enum + `pub trait CoreEventSink: Send + Sync { fn emit(&self, event: CoreEvent); }`
  - Move `audio.rs`, `library_db.rs`, `playback_state.rs`, `stats.rs`, `metadata.rs`, `loudness.rs`, `audio_analysis.rs`, and `sync/mod.rs` into `prism_core`.
- Keep in `src-tauri/src/`:
  - `TauriEventSink(AppHandle)` implementing `CoreEventSink` (maps the 31 `CoreEvent` variants to `app_handle.emit(...)`).
  - `taskbar.rs` (HWND Win32 integration) and thin `#[tauri::command]` wrappers in `commands/*.rs`.

**`CoreEvent` Variants Covering All 31 Current `.emit(...)` Sites:**
- Audio (`6` sites in `audio.rs`): `AudioDeviceChanged(String)`, `TrackTransitioned`, `TrackFinished`
- P2P Sync (`15` sites in `sync/mod.rs`): `P2pClientCountChanged(usize)`, `P2pRequestStateSync`, `P2pClientPaired { ... }`, `P2pCommand { ... }`, `P2pRemoteStateSync(serde_json::Value)`, `P2pSwapDevice { ... }`, `P2pRoutingSync { ... }`, `P2pStatsSynced(usize)`, `P2pPlaylistSync { ... }`, `P2pManifestReq`, `P2pManifestResp(serde_json::Value)`, `P2pTrackNotFound { ... }`, `P2pFileReceived(String)`
- Analysis & Loudness (`5` sites in `analysis.rs`, `loudness.rs`): `AudioAnalysisProgress { ... }`, `AudioAnalysisCompleted(Vec<TrackMetadata>)`, `ReplayGainProgress { ... }`
*(Shell/window events such as `WindowMinimizedChanged`, `MediaControl`, `MediaPrev`, `MediaToggle`, `MediaNext` stay in the Tauri/OS shell layer, outside `prism_core::CoreEvent`.)*
