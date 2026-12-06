# Prism Windows Desktop RAM Optimization Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce Prism Windows Renderer (currently ~474 MB WS / 409 MB Private) and GPU/Browser working set RAM without adding lag to fast track skipping, scrolling, or exiting fullscreen lyrics.

**Architecture:** Five targeted memory optimizations: (1) gating romanization/Kuromoji on `isRomanizationEnabled` + non-Latin script detection + persistent SQLite `lyrics_romanization_cache` (in `library.db`, keyed by `lrc_hash` so repeat plays across restarts never load Kuromoji) + idle Kuromoji unload timer (extended during batch searches), (2) tightening JS art caches with `Blob` ObjectURLs for full-res covers while keeping Rust's 1,024-entry thumbnail cache instant, (3) converting `TitleCell` and `TrackArtCell` in `TrackTableView.tsx` to native Stencil VNodes and stripping `unsynced_lyrics` from RevoGrid's cloned `source` rows, (4) unmounting `TrackTableView` when `isLyricsActive || isMinimized` with scroll-position preservation, and (5) configuring WebView2 `--js-flags=--optimize-for-size`, SQLite WAL truncation, and Windows working-set trimming on minimize.

**Tech Stack:** React 19, TypeScript, RevoGrid (Stencil), Zustand, Rust, Tauri v2, `windows` crate (`Win32_System_ProcessStatus`, `Win32_System_Threading`), `rusqlite`.

## Global Constraints

- Follow `prism-windows/AGENTS.md`: update `prism-windows/docs/ARCHITECTURE.md` before concluding.
- Offline behavior must be preserved (all dynamic imports remain local bundled chunks).
- Fast skipping and scrolling must remain smooth: Rust `THUMB_ART_CACHE` (1,024 entries) and `FULL_ART_CACHE` (32 entries) stay hot in Rust; JS `thumbnailCache` keeps 500 entries for instant visible-viewport rendering.
- `MediaMetadata` artwork in `useAudioPlayback.ts` must continue to work cleanly with Windows SMTC.

## Review Focus

- **Romanization idle unload**: After Kuromoji unloads due to inactivity, playing another Japanese track later must transparently re-initialize `getKuroshiro()` without errors; batch mode in `WordSyncedLyricsFinder` must keep Kuromoji warm until the batch finishes.
- **Scroll & skip responsiveness**: Exiting `LyricsView` or restoring from minimize must re-mount `TrackTableView` at the saved `scrollTop` without flashing or losing selection.
- **TitleCell & TrackArtCell parity**: Native Stencil `TitleCell` and `TrackArtCell` must preserve "Lyrics match" subtitle, Linked/Missing badges, sub-artist click navigation, density font scaling, and thumbnail art loading.

---

### Task 1: Persistent Disk Romanization Cache (`library.db`), Script Gating & Idle Kuromoji Unload

**Files:**
- Modify: `prism-windows/src-tauri/src/library_db.rs`
- Modify: `prism-windows/src-tauri/src/commands/library.rs`
- Modify: `prism-windows/src-tauri/src/lib.rs`
- Modify: `prism-windows/src/utils/japaneseRomanizer.ts`
- Modify: `prism-windows/src/components/LyricsView.tsx:505-541`
- Modify: `prism-windows/src/components/lyrics/LyricsPopoutView.tsx:300-336`
- Modify: `prism-windows/src/components/WordSyncedLyricsFinder.tsx:420-445`
- Test: `prism-windows/src/test/japaneseRomanizerCache.test.ts`

**Interfaces:**
- Rust / IPC: `get_cached_romanized_lyrics(cache_key: String) -> Option<String>` and `save_cached_romanized_lyrics(cache_key: String, payload_json: String)` backed by `lyrics_romanization_cache` table in `library.db`.
- Frontend: `hasNonLatinScript(lines: string[]): boolean`, `computeLyricsCacheKey(trackId: string, rawLrc: string, inferWordSync: boolean): string`, `setRomanizerBatchMode(active: boolean): void`, `unloadRomanizerEngines(): void` in `src/utils/japaneseRomanizer.ts`.

- [ ] **Step 1: Add `lyrics_romanization_cache` table & Rust unit test in `library_db.rs`**

Add `CREATE TABLE IF NOT EXISTS lyrics_romanization_cache (cache_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at INTEGER NOT NULL)` and `get_romanized_lyrics` / `save_romanized_lyrics` (with unit test verifying round-trip and overwrite on new lyrics). Register `commands::get_cached_romanized_lyrics` and `commands::save_cached_romanized_lyrics` in `commands/library.rs` and `lib.rs`.

- [ ] **Step 2: Write frontend unit tests for `hasNonLatinScript`, `computeLyricsCacheKey`, and idle unload / batch mode**

Test that ASCII/English lines return `hasNonLatinScript(...) === false`, CJK/Hangul/Cyrillic lines return `true`, `computeLyricsCacheKey` changes when `rawLrc` changes, and `setRomanizerBatchMode(true)` prevents idle unload while `false` schedules cleanup.

- [ ] **Step 3: Implement disk-backed cache lookup, bounded 10-track memory LRU & 45s idle Kuromoji unload in `japaneseRomanizer.ts`**

In `src/utils/japaneseRomanizer.ts`:
- Before loading `lyric-romanizer` or `kuromoji`, check `romanizedLyricsCache` (10-track in-memory LRU) and then `invoke('get_cached_romanized_lyrics', { cacheKey })` from `library.db`. On hit, return the pre-calculated `ParsedLyricLine[]` with **zero** romanizer/Kuromoji loading.
- On miss (e.g., new online lyrics), run `enrichLineWithRomanization`, persist the result via `invoke('save_cached_romanized_lyrics', { cacheKey, payloadJson })`, and schedule a `45_000ms` idle timer (unless `batchMode` is active) that nulls `kuroshiroInstance`, `kuroshiroPromise`, and `sharedRomanizerPromise` so V8 GC reclaims the ~150 MB dictionary heap.

- [ ] **Step 4: Gate `LyricsView.tsx`, `LyricsPopoutView.tsx`, and `WordSyncedLyricsFinder.tsx`**

In `LyricsView.tsx` and `LyricsPopoutView.tsx`, skip romanization completely when `!isRomanizationEnabled` OR `!hasNonLatinScript(allContents)` (and include `isRomanizationEnabled` in the `useEffect` dependency array). Otherwise check the persistent disk cache first; only load Kuromoji on a cache miss (new/changed lyrics). In `WordSyncedLyricsFinder.tsx`, call `setRomanizerBatchMode(true)` during batch scanning and `false` in `finally`.

- [ ] **Step 5: Run Rust & frontend tests**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml library_db` and `npm --prefix prism-windows test -- src/test/japaneseRomanizerCache.test.ts`
Expected: PASS.

---

### Task 2: Persistent Disk Thumbnail Cache (`art_thumbs/`), Cache Bounds & Blob ObjectURLs

**Files:**
- Modify: `prism-windows/src-tauri/src/metadata.rs`
- Modify: `prism-windows/src-tauri/src/commands/library.rs`
- Modify: `prism-windows/src-tauri/src/lib.rs`
- Modify: `prism-windows/src/utils/useTrackArt.ts:10-210`

**Interfaces:**
- Rust: `extract_track_art_with_cache(app_data_dir: Option<&Path>, path_str: &str, max_size: Option<u32>) -> Option<String>` persists ~5 KB JPEG thumbnails in `<app_data_dir>/art_thumbs/<fnv1a_hash>_<dim>.jpg`.

- [ ] **Step 1: Persist downscaled thumbnails to `art_thumbs/` in `metadata.rs` & wire `AppHandle` in `commands/library.rs`**

Store resized JPEG bytes on disk under `art_thumbs/`, read them directly on cache miss in `THUMB_ART_CACHE` (reducing `MAX_THUMB_ART_CACHE_ENTRIES` in Rust from `1024` to `256` since disk reads of 5 KB take `<0.2ms`), and clear `art_thumbs/` on `clear_art_cache`.

- [ ] **Step 2: Tune JS cache bounds & add Blob ObjectURL storage in `useTrackArt.ts`**

Reduce `MAX_FULL_ART_CACHE` from `32` to `4` and `MAX_THUMB_CACHE` from `4000` to `500`, convert full-res `data:` URLs to `URL.createObjectURL(blob)` (revoking on eviction/invalidation), and clear `thumbnailCache` on minimize (`subscribeAppVisibility`).

- [ ] **Step 3: Run Rust & frontend tests**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml` and `npm --prefix prism-windows test`
Expected: PASS.

---

### Task 2B: SQLite Lyrics Search & Per-Album Color Palette Cache

**Files:**
- Modify: `prism-windows/src-tauri/src/library_db.rs`
- Modify: `prism-windows/src-tauri/src/commands/library.rs`
- Modify: `prism-windows/src-tauri/src/lib.rs`
- Modify: `prism-windows/src/App.tsx`
- Modify: `prism-windows/src/utils/colorExtractor.ts`

- [ ] **Step 1: Add `search_tracks_by_lyrics` & `album_palette_cache` to `library_db.rs`**

Add `search_tracks_by_lyrics(app_data_path, query) -> Vec<(String, String)>` (returning `(track_id, matched_snippet)`) and `album_palette_cache` table (`album_key TEXT PRIMARY KEY, stops_json TEXT`). Register `commands::search_tracks_by_lyrics`, `commands::get_cached_album_palette`, and `commands::save_cached_album_palette` in `lib.rs`.

- [ ] **Step 2: Wire SQLite lyrics search in `App.tsx` & palette cache in `colorExtractor.ts`**

When `deferredSearchQuery` has text, query `search_tracks_by_lyrics` asynchronously for lyrics-only matches alongside metadata matches, and cache extracted 6-color CSS stops in `colorExtractor.ts` (in-memory LRU + SQLite `album_palette_cache`) so repeat album plays skip `<canvas>` pixel sampling.

---

### Task 3: Eliminate Remaining `createRoot`s (`TitleCell`, `TrackArtCell`) & Strip `unsynced_lyrics` from RevoGrid `source`

**Files:**
- Modify: `prism-windows/src/components/TrackTableView.tsx:49-98,515-780,1489-1505,1763-1790`

**Interfaces:**
- Produces: Native Stencil `createTrackArtCellTemplate` and `createTitleCellTemplate`, removing `mountedCellRoots` and `createReactCellTemplate` from all row cells.

- [ ] **Step 1: Convert `TrackArtCell` and `TitleCell` to native Stencil `h(...)` templates**

- `createTrackArtCellTemplate`: uses a lightweight module-level thumbnail cache + `invoke('get_track_art', { path, maxSize: 96 })` updating the `<img>` `src` directly on load (zero React Fiber roots).
- `createTitleCellTemplate`: renders title, `Linked` / `Missing` badges, sub-artist link, and `matchedLyricSnippet` (only computed when `searchQuery` is non-empty) as Stencil `h(...)` VNodes.
- Remove `mountedCellRoots`, `schedulePruneDetachedRoots`, and old `TrackArtCell` / `TitleCell` React components.

- [ ] **Step 2: Avoid cloning `unsynced_lyrics` into RevoGrid `source`**

In `TrackTableView.tsx` `source` `useMemo`, omit `unsynced_lyrics` from the cloned row objects unless `searchQuery` is non-empty (or precompute `matchedLyricSnippet: string | null` once when `searchQuery` is active), avoiding thousands of duplicated lyric strings inside RevoGrid's internal data store.

- [ ] **Step 3: Typecheck & test**

Run: `prism-windows\node_modules\.bin\tsc -p prism-windows\tsconfig.json --noEmit` and `npm --prefix prism-windows test`
Expected: PASS with 0 errors.

---

### Task 4: Unmount `TrackTableView` When `isLyricsActive` or `isMinimized` (With Scroll Restore)

**Files:**
- Modify: `prism-windows/src/App.tsx:466-486`
- Modify: `prism-windows/src/components/TrackList.tsx`
- Modify: `prism-windows/src/components/TrackTableView.tsx`

**Interfaces:**
- Preserves scroll offset across unmount/remount via a module-level `lastScrollTopMap` keyed by `playlistId || 'library'`.

- [ ] **Step 1: Save & restore RevoGrid scroll position in `TrackTableView.tsx`**

On scroll / unmount, persist `scrollTop` in `lastScrollTopMap`; on mount, restore scroll position after `source` renders.

- [ ] **Step 2: Unmount main view body when `isLyricsActive || isMinimized` in `App.tsx`**

Condition the main view body (`Sidebar` + `main` content) on `{!isLyricsActive && !isMinimized && (...)}` (keeping `BottomBar` or unmounting it cleanly when `isLyricsActive || isMinimized`), freeing RevoGrid DOM and decoded bitmaps during Fullscreen Lyrics and when minimized.

- [ ] **Step 3: Typecheck & test**

Run: `prism-windows\node_modules\.bin\tsc -p prism-windows\tsconfig.json --noEmit` and `npm --prefix prism-windows test`
Expected: PASS.

---

### Task 5: WebView2 Memory Flags, SQLite WAL Checkpoint & Windows Working-Set Trim

**Files:**
- Modify: `prism-windows/src-tauri/Cargo.toml` (`Win32_System_ProcessStatus`, `Win32_System_Threading`)
- Modify: `prism-windows/src-tauri/src/lib.rs`
- Modify: `prism-windows/src-tauri/src/playback_state.rs`

**Interfaces:**
- Produces: `trim_working_set_on_minimize()` in `lib.rs` and `checkpoint_wal()` in `playback_state.rs`.

- [ ] **Step 1: Configure `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` in `lib.rs`**

Before `tauri::Builder::default()`, if `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` is unset, set it to `--js-flags=--optimize-for-size` so V8 favors compact heap sizing.

- [ ] **Step 2: Checkpoint `playback_state.db` WAL & trim working set on minimize**

1. In `playback_state.rs`, run `PRAGMA wal_checkpoint(TRUNCATE);` in `init_db` and expose `checkpoint_wal(db)` called when the main window minimizes (`WindowEvent::Resized` -> `minimized == true`).
2. Add `Win32_System_ProcessStatus` and `Win32_System_Threading` to `windows` features in `Cargo.toml`, and on Windows when `minimized == true`, call `K32EmptyWorkingSet(GetCurrentProcess())` (and optionally on child `msedgewebview2` processes or let WebView2 trim) so OS working-set pages are reclaimed immediately.

- [ ] **Step 3: Run full Rust & frontend verification + update `docs/ARCHITECTURE.md`**

Run:
- `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml`
- `npm --prefix prism-windows test`
- `npm --prefix prism-windows run build`
Update `prism-windows/docs/ARCHITECTURE.md` with the new RAM optimizations.
