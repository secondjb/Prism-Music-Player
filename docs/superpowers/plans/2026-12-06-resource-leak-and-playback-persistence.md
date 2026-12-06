# Desktop Resource Optimization & Playback Persistence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate memory leaks and unnecessary CPU/GPU/IPC usage (especially when minimized) and reliably persist and restore the playback queue, current track, and exact playback position across restarts using SQLite.

**Architecture:** Move queue and playback position persistence out of `localStorage` (Zustand `persist`) into a dedicated SQLite database (`playback_state.db` in `app_data_dir`) using `rusqlite` in WAL mode—the industry standard for Tauri desktop apps—with atomic position flushes on pause, track change, periodic 5s intervals, and `WindowEvent::CloseRequested`. On the frontend/backend, lazy-spawn `lyrics-popout`, pause `requestAnimationFrame` and IPC polling when `document.hidden` is true, bound artwork caches, and unmount orphaned RevoGrid `createRoot` instances.

**Tech Stack:** Rust, Tauri v2, `rusqlite` (bundled, WAL mode), React 18, TypeScript, Zustand, Vitest, Cargo test.

## Global Constraints

- **Sub-repo rules (`prism-windows/AGENTS.md`):**
  - Update `prism-windows/docs/ARCHITECTURE.md` before concluding if core pipelines, store schemas, or IPC commands change.
  - Keep RevoGrid headless sorting (`sortable: false`, `sortState` excluded from `gridKey`) intact.
  - Never acquire blocking mutexes or allocate memory inside the CPAL real-time audio callback thread in `src-tauri/src/audio.rs`.
  - Tauri v2 deserializes camelCase frontend args to snake_case Rust args.
  - Commit and push `prism-windows` to `origin/master` and pull into `../Prism Music Player` after implementation.

## Review Focus

- **Large queues (>10,000 tracks) exceeding `localStorage` 5 MB quota:** Must save and restore in SQLite without truncation or `QuotaExceededError`.
- **Minimized playback + abrupt app close (`WindowEvent::CloseRequested`):** `std::process::exit(0)` must flush `GlobalAudioEngine::current_position_ms` to SQLite before exiting so minimized playback position is never lost.
- **User presses Play before `initLoad` finishes `load_library`:** `initLoad` must not overwrite active playback with `initPaused: true` at the old startup position.
- **Tracks in queue that are not in `library.json` (e.g., dragged files or sample tracks):** Must still restore via minimal fallback metadata stored in SQLite, while library tracks enrich from `savedTracks`.
- **RevoGrid cell recycling vs. tab unmounting:** Unmounting `createRoot` instances must not unmount cells that are still actively attached to the DOM during virtual scrolling.

---

### Task 1: SQLite Playback State & Queue Persistence Backend

**Files:**
- Create: `prism-windows/src-tauri/src/playback_state.rs`
- Modify: `prism-windows/src-tauri/src/lib.rs:1-215`

**Interfaces:**
- Produces:
  - `PlaybackStateDb` managed Tauri state initialized via `playback_state::init_db(&app.handle())`
  - `PersistedQueueItem { track_id: String, track_path: String, fallback_json: Option<String> }`
  - `PersistedPlaybackState { current_track_id: Option<String>, current_track_path: Option<String>, current_track_json: Option<String>, current_index: i64, position_secs: f64, duration_secs: f64, shuffle_enabled: bool, repeat_mode: String, queue: Vec<PersistedQueueItem>, user_queue: Vec<PersistedQueueItem> }`
  - Tauri commands:
    - `save_playback_queue(queue: Vec<PersistedQueueItem>, user_queue: Vec<PersistedQueueItem>, current_index: i64, current_track_id: Option<String>, current_track_path: Option<String>, current_track_json: Option<String>, shuffle_enabled: bool, repeat_mode: String)`
    - `save_playback_position(position_secs: f64, duration_secs: f64)`
    - `load_playback_state() -> Result<Option<PersistedPlaybackState>, String>`
  - Helper `flush_engine_position_on_exit(db_state: &PlaybackStateDb, engine: &GlobalAudioEngine)` called in `WindowEvent::CloseRequested` before `std::process::exit(0)`.

- [ ] **Step 1: Write unit tests for `playback_state.rs` (SQLite WAL roundtrip & large queue)**

Create `prism-windows/src-tauri/src/playback_state.rs` with `#[cfg(test)] mod tests` testing:
- `test_save_and_load_playback_state_roundtrip`: saves a 5,000-item queue + `user_queue` + `current_index` + `position_secs` to an in-memory or temp-file SQLite `Connection` with WAL mode, loads it back, and asserts exact counts, order, `current_index`, and `position_secs`.
- `test_update_position_preserves_queue`: updates only `position_secs` and `duration_secs` and verifies the existing queue rows remain untouched.

- [ ] **Step 2: Run Cargo test to verify tests fail before implementation**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml playback_state`
Expected: FAIL (module/functions not yet implemented).

- [ ] **Step 3: Implement `playback_state.rs` with `rusqlite` WAL mode**

In `prism-windows/src-tauri/src/playback_state.rs`:
- Open `app_data_dir.join("playback_state.db")`, set `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;`.
- Create tables:
  - `playback_meta (id INTEGER PRIMARY KEY CHECK (id = 1), current_track_id TEXT, current_track_path TEXT, current_track_json TEXT, current_index INTEGER NOT NULL DEFAULT -1, position_secs REAL NOT NULL DEFAULT 0.0, duration_secs REAL NOT NULL DEFAULT 0.0, shuffle_enabled INTEGER NOT NULL DEFAULT 0, repeat_mode TEXT NOT NULL DEFAULT 'off')`
  - `queue_items (queue_type TEXT NOT NULL, position INTEGER NOT NULL, track_id TEXT NOT NULL, track_path TEXT NOT NULL, fallback_json TEXT, PRIMARY KEY (queue_type, position))`
- Implement `save_playback_queue` using a single SQLite `Transaction` (`DELETE FROM queue_items` + prepared `INSERT` statements + `INSERT OR REPLACE INTO playback_meta`), keeping `position_secs`/`duration_secs` if not overwritten.
- Implement `save_playback_position` updating `position_secs` and `duration_secs` on `id = 1` in <0.1ms.
- Implement `load_playback_state` returning `Option<PersistedPlaybackState>`.
- Implement `flush_engine_position_on_exit` reading `engine.current_position_ms` and `engine.current_duration_ms` atomically and updating `playback_meta` when `current_position_ms > 0` or `current_duration_ms > 0`.

- [ ] **Step 4: Wire `playback_state` into `src-tauri/src/lib.rs`**

In `prism-windows/src-tauri/src/lib.rs`:
- Add `mod playback_state;`
- Call `playback_state::init_db(&app.handle());` in `setup`.
- Register `playback_state::save_playback_queue`, `playback_state::save_playback_position`, `playback_state::load_playback_state` in `invoke_handler!`.
- In `.on_window_event`, on `WindowEvent::CloseRequested` for `"main"`, call `playback_state::flush_engine_position_on_exit(&window.state(), &window.state())` before `std::process::exit(0)`.

- [ ] **Step 5: Run Cargo tests to verify Task 1 passes**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml playback_state`
Expected: PASS.

---

### Task 2: Frontend Playback & Queue Persistence Migration

**Files:**
- Create: `prism-windows/src/utils/playbackPersistence.ts`
- Modify: `prism-windows/src/store/usePlayerStore.ts:2644-2708`
- Modify: `prism-windows/src/hooks/useAudioPlayback.ts:30-66,119-211`
- Modify: `prism-windows/src/App.tsx:108-261,384-392`
- Test: `prism-windows/src/test/playbackPersistence.test.ts`

**Interfaces:**
- Consumes: Tauri commands `save_playback_queue`, `save_playback_position`, `load_playback_state` from Task 1.
- Produces:
  - `scheduleSavePlaybackQueue(state)` (debounced 400ms, serializes minimal `PersistedQueueItem[]` without `embedded_art_base64`/`unsynced_lyrics`)
  - `scheduleSavePlaybackPosition(posSecs, durSecs, immediate?)` (throttled to 5s during playback, immediate on pause/seek/track-change)
  - `hydratePlaybackFromDb(savedTracks)` returning resolved `{ queue, userQueue, currentTrack, currentIndex, currentTime, duration, shuffleEnabled, repeatMode } | null` with one-time migration from legacy `localStorage` `prism-music-player-store` if SQLite is empty.

- [ ] **Step 1: Write failing Vitest tests in `src/test/playbackPersistence.test.ts`**

Test:
- `hydratePlaybackFromDb` resolves `track_id` / `track_path` against `savedTracks` and falls back to `fallback_json` for non-library tracks.
- `hydratePlaybackFromDb` migrates legacy `localStorage` queue/currentTrack/currentTime when SQLite returns `null`.
- `usePlayerStore` `partialize` no longer includes `queue`, `userQueue`, `currentTrack`, `currentIndex`, `currentTime`, `shuffleEnabled`, or `repeatMode`.

- [ ] **Step 2: Run Vitest to verify tests fail**

Run: `npm --prefix prism-windows run test -- src/test/playbackPersistence.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/utils/playbackPersistence.ts` and update `usePlayerStore.ts`**

- Implement `scheduleSavePlaybackQueue`, `scheduleSavePlaybackPosition`, and `hydratePlaybackFromDb` in `src/utils/playbackPersistence.ts`.
- Remove `queue`, `userQueue`, `currentIndex`, `currentTrack`, `currentTime`, `shuffleEnabled`, `repeatMode` from `partialize` in `src/store/usePlayerStore.ts`.
- In `useAudioPlayback.ts`:
  - Subscribe to `queue`, `userQueue`, `currentIndex`, `currentTrack`, `shuffleEnabled`, `repeatMode` changes -> call `scheduleSavePlaybackQueue`.
  - Subscribe to `isPlaying === false` transitions and periodic 5s ticks -> call `scheduleSavePlaybackPosition(pos, dur)`.
  - Remove the `if (!document.hidden)` guard around `currentTime` persistence (keep UI `setState` skipped when hidden, or update a lightweight ref/SQLite position so minimized playback position is always saved).

- [ ] **Step 4: Update `App.tsx` startup hydration (`initLoad`)**

- In `App.tsx`:
  - After loading `savedTracks`, call `hydratePlaybackFromDb(savedTracks)` and apply to `usePlayerStore.setState(...)`.
  - Guard against the race where the user already started playing (`usePlayerStore.getState().isPlaying` is true) before `initLoad` finishes: only call `invoke('play_audio', { ..., initPaused: true, startPositionSecs })` if `!usePlayerStore.getState().isPlaying`.
  - Call `usePlayerStore.getState().syncNextTrackToBackend()` after restoring the track so gapless/next-track is armed immediately.

- [ ] **Step 5: Run Vitest to verify Task 2 passes**

Run: `npm --prefix prism-windows run test`
Expected: PASS (all tests including `playbackPersistence.test.ts` and `p2pSyncAndHandoff.test.ts`).

---

### Task 3: Lazy-Spawn `lyrics-popout` & Stop Hidden Background Polling

**Files:**
- Modify: `prism-windows/src-tauri/tauri.conf.json:13-38`
- Modify: `prism-windows/src/components/lyrics/LyricsPopoutView.tsx:150-185`

**Interfaces:**
- `open_lyrics_popout` / `toggle_lyrics_popout` in `src-tauri/src/commands/playback.rs` already dynamically build `lyrics-popout` when absent; no new IPC commands needed.

- [ ] **Step 1: Remove pre-spawned `lyrics-popout` entry from `src-tauri/tauri.conf.json`**

Remove the second window object (`"label": "lyrics-popout"`) from `app.windows` in `prism-windows/src-tauri/tauri.conf.json` so the second WebView2 process is only spawned when the user actually opens Popout Lyrics.

- [ ] **Step 2: Stop `LyricsPopoutView.tsx` from mutating `usePlayerStore` and pause polling when hidden**

In `prism-windows/src/components/lyrics/LyricsPopoutView.tsx`:
- Remove `usePlayerStore.setState({ currentTime: pos });` from the 75ms interval (use local `setCurrentTimeSecs(pos)` only).
- Track `document.hidden` via `visibilitychange` (and/or window visibility) so the 75ms `get_playback_position` interval pauses when the popout window is hidden/minimized and resumes when visible.

- [ ] **Step 3: Verify build**

Run: `npm --prefix prism-windows run build`
Expected: PASS with 0 TypeScript/Vite errors.

---

### Task 4: Pause Background Loops & Polling When Minimized / Paused

**Files:**
- Modify: `prism-windows/src/hooks/useAudioPlayback.ts:69-211`
- Modify: `prism-windows/src/components/WavyAudioSlider.tsx:514-560`
- Modify: `prism-windows/src/components/InterludeIndicator.tsx:49-66`
- Modify: `prism-windows/src-tauri/src/audio.rs:991-1002,1169-1179`

- [ ] **Step 1: Pause frontend IPC polling when `document.hidden` in `useAudioPlayback.ts`**

- In the `checkDevice` `useEffect`: skip `invoke('get_audio_output_details')` when `document.hidden` is true, and run `checkDevice()` once on `visibilitychange` when becoming visible.
- In the position polling `useEffect`: skip `invoke('get_playback_position')` when `document.hidden` is true (unless P2P companion is connected and needs periodic sync, or throttle hidden P2P sync to 1s), and immediately poll once on `visibilitychange` when becoming visible.

- [ ] **Step 2: Pause `requestAnimationFrame` loops when `document.hidden` in `WavyAudioSlider.tsx` and `InterludeIndicator.tsx`**

- Add a `visibilitychange` listener in both components so `requestAnimationFrame` is cancelled/stopped when `document.hidden` becomes true and restarted via `requestTick()` / `requestAnimationFrame` when `document.hidden` becomes false (if `isPlaying`).

- [ ] **Step 3: Reduce idle WASAPI polling in `src-tauri/src/audio.rs`**

- When `!is_playing || current_track.is_none() || producer.is_none()`, increase `cmd_rx.recv_timeout` from `150ms` to `500ms` and only check `cpal::default_host().default_output_device()` every `750ms` when paused/idle (keeping `150ms` when actively playing).

- [ ] **Step 4: Run tests & build**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml` and `npm --prefix prism-windows run build`
Expected: PASS.

---

### Task 5: Bound Artwork Caches & Unmount Orphaned RevoGrid `createRoot` Instances

**Files:**
- Modify: `prism-windows/src-tauri/src/metadata.rs:48-67,105-130`
- Modify: `prism-windows/src/utils/useTrackArt.ts:15-107`
- Modify: `prism-windows/src/components/TrackTableView.tsx:49-76`

- [ ] **Step 1: Bound `ART_CACHE` in `src-tauri/src/metadata.rs`**

Replace the unbounded `HashMap<String, Option<String>>` with a bounded FIFO/LRU cache (e.g., max `256` entries with a `VecDeque<String>` insertion-order tracker) so memory stays capped even when scrolling through thousands of tracks. Add a Rust unit test verifying eviction at capacity.

- [ ] **Step 2: Bound `thumbPromiseCache` in `src/utils/useTrackArt.ts`**

Delete entries from `thumbPromiseCache` once the promise settles (since `thumbnailCache` already stores up to `4000` resolved thumbnails) or cap `thumbPromiseCache` at `200` in-flight/recent entries.

- [ ] **Step 3: Track and unmount orphaned `createRoot` instances in `TrackTableView.tsx`**

In `prism-windows/src/components/TrackTableView.tsx`:
- Track active `(el, root)` pairs in a `Map<HTMLElement, Root>` (or `Set` of `{ el, root }`).
- In `useEffect` cleanup on `TrackTableView` unmount, unmount all tracked roots asynchronously via `queueMicrotask` / `setTimeout(..., 0)` (avoiding React 18 synchronous unmount-during-render warnings).
- Periodically prune disconnected elements (`!el.isConnected`) when new cells mount so virtual scrolling / sorting never accumulates detached roots.

- [ ] **Step 4: Run tests & build**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml`, `npm --prefix prism-windows run test`, `npm --prefix prism-windows run build`
Expected: PASS.

---

### Task 6: Documentation Update & Final Verification

**Files:**
- Modify: `prism-windows/docs/ARCHITECTURE.md`

- [ ] **Step 1: Update `prism-windows/docs/ARCHITECTURE.md`**

Document `playback_state.db` (SQLite WAL queue & position persistence), lazy `lyrics-popout` window creation, visibility-aware polling/rAF pausing, bounded `ART_CACHE`, and RevoGrid `createRoot` cleanup.

- [ ] **Step 2: Run full verification suite**

Run:
- `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml`
- `npm --prefix prism-windows run test`
- `npm --prefix prism-windows run build`
Expected: All tests and builds pass cleanly.

- [ ] **Step 3: Commit, push, and sync desktop replica (per `prism-windows/AGENTS.md`)**

Run:
```powershell
git -C prism-windows add -A
git -C prism-windows commit -m "perf(windows): fix memory leaks, pause minimized polling, and persist queue/position in SQLite"
git -C prism-windows push origin master
git -C "../Prism Music Player" pull origin master
```
