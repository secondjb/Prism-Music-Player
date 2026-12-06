# Prism Windows Desktop Performance & Resource Optimization Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce CPU, GPU, RAM, and startup overhead across the Prism Windows desktop app (`prism-windows`) without sacrificing visual quality (preserving full-resolution album art in Lyrics/Detail views).

**Architecture:** Six independent optimization tracks spanning (1) compositor/GPU blur & observer cleanup, (2) startup bundle & O(1) search optimizations, (3) event-driven Windows `IMMNotificationClient` audio device detection mirroring Android's `AudioDeviceCallback`, (4) Rust-side JPEG thumbnail generation with tiered art caching, (5) native Stencil VNode cell templates in RevoGrid, and (6) SQLite-backed library metadata persistence replacing full-file `library.json` rewrites.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind CSS, MUI, Zustand, RevoGrid (Stencil), Rust, Tauri v2, `windows` crate (`Win32_Media_Audio`), `image` crate, `rusqlite` (WAL mode).

## Global Constraints

- Follow `prism-windows/AGENTS.md`: update `prism-windows/docs/ARCHITECTURE.md` before concluding if core pipelines, stores, or views change.
- Full-quality artwork MUST be preserved for large art surfaces (`LyricsView`, `LyricsPopoutView` cover, `AlbumDetailHeader`, `ArtistDetailHeader`, `SongInfoModal`, `BottomBar`); grids/tables/ambient blurs use downscaled thumbnails (`128px`–`256px`).
- RevoGrid sorting MUST remain headless React (`sortable: false`, `sortState` excluded from `gridKey`).
- CPAL audio render thread MUST remain lock-free and allocation-free.
- All frontend (`npm --prefix prism-windows test`, `npm --prefix prism-windows run build`) and backend (`cargo test --manifest-path prism-windows/src-tauri/Cargo.toml`) checks must pass.

## Review Focus

- **Artwork quality regression**: `useTrackArt(track)` (without `thumbnail: true`) must still return full-resolution art for `LyricsView` and detail headers, while `useTrackArt(track, { thumbnail: true, maxSize })` returns Rust-downscaled thumbnails.
- **Audio device hotplug race**: Unplugging headphones/DACs or changing the Windows default audio device while paused or playing must still trigger `"audio-device-changed"` and migrate the CPAL stream without polling.
- **RevoGrid row interaction parity**: Converting cells to native Stencil `h(...)` templates must preserve single-click selection, Shift/Ctrl multi-select, drag-and-drop to playlists/queue, double-click play, right-click context menu, and Play/Pause/Like state updates.
- **SQLite library migration**: Existing users with `library.json` must migrate seamlessly to `library.db` on first launch with zero track/metadata/ReplayGain loss.
- **Japanese romanization**: Dynamically importing `kuroshiro`/`kuromoji` must still romanize Japanese kanji/kana lyrics when enabled in `LyricsView` and `LyricsPopoutView`.

---

### Task 1: GPU & Compositor Optimization (Pre-baked Blurs, Card Layers, Shared Observer)

**Files:**
- Modify: `prism-windows/src/App.tsx:438-464`
- Modify: `prism-windows/src/components/lyrics/LyricsPopoutView.tsx:530-545`
- Create: `prism-windows/src/utils/sharedIntersectionObserver.ts`
- Modify: `prism-windows/src/components/albums/AlbumCard.tsx:24-60`
- Modify: `prism-windows/src/components/artists/ArtistCard.tsx:21-58`
- Modify: `prism-windows/src/components/playlist/PlaylistCard.tsx:55-60`
- Test: `prism-windows/src/test/prebakedBlur.test.ts`

**Interfaces:**
- Consumes: `usePrebakedBlur(src: string | null, blurPx: number)` from `src/utils/usePrebakedBlur.ts`.
- Produces: `observeVisibility(el: Element, onVisible: () => void): () => void` in `src/utils/sharedIntersectionObserver.ts`.

- [ ] **Step 1: Write unit test for `sharedIntersectionObserver`**

Create `prism-windows/src/test/sharedIntersectionObserver.test.ts` verifying that multiple elements observed with `observeVisibility` share a single underlying `IntersectionObserver` instance and disconnect cleanly on unobserve.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix prism-windows test -- src/test/sharedIntersectionObserver.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/utils/sharedIntersectionObserver.ts`**

Maintain a single module-level `IntersectionObserver` (with `{ rootMargin: '250px' }`) and a `WeakMap<Element, () => void>` callback registry. Once an element intersects, invoke its callback and `unobserve` it immediately (matching current one-shot lazy image loading).

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix prism-windows test -- src/test/sharedIntersectionObserver.test.ts`
Expected: PASS.

- [ ] **Step 5: Replace live CSS blurs and per-card `backdropFilter`s**

1. In `src/App.tsx`, compute `const prebakedAmbientBg = usePrebakedBlur(ambientArt || trackArt, 110);` (only active when `!isLyricsActive && !isMinimized`) and render `prebakedAmbientBg` without `blur-[140px]`.
2. In `src/components/lyrics/LyricsPopoutView.tsx`, replace live `filter: blur(${popoutSettings.bgBlurAmount ?? 80}px)` on the artwork background `<img>` with `usePrebakedBlur`.
3. In `AlbumCard.tsx` and `ArtistCard.tsx`, replace per-card `new IntersectionObserver(...)` with `observeVisibility(...)`, and remove `backdropFilter: 'blur(16px)'` from `AlbumCard.tsx`, `ArtistCard.tsx`, and `PlaylistCard.tsx` (keeping the translucent dark gradient and subtle border).

- [ ] **Step 6: Verify build & tests**

Run: `npm --prefix prism-windows test` and `npm --prefix prism-windows run build`
Expected: All tests pass, TypeScript + Vite build succeeds.

---

### Task 2: Bundle Size, Startup Latency & O(1) Search Optimizations

**Files:**
- Modify: `prism-windows/src/App.tsx:12-15,227-296,485-503`
- Modify: `prism-windows/src/utils/japaneseRomanizer.ts:1-35`
- Modify: `prism-windows/src/components/LyricsView.tsx:21,520`
- Modify: `prism-windows/src/components/lyrics/LyricsPopoutView.tsx`
- Modify: `prism-windows/index.html:7-9`
- Modify: `prism-windows/package.json:39`
- Modify: `prism-windows/src-tauri/tauri.conf.json:19`

**Interfaces:**
- Produces: Lazy-loaded `LyricsView` and `CompanionPairingModal`, lazy `getKuroshiro()` dynamic imports, and `loadLyricsFonts()` helper.

- [ ] **Step 1: Convert `likedTrackIds` lookup to `Set` in `App.tsx`**

In `src/App.tsx`, memoize `const likedTrackIdSet = useMemo(() => new Set(likedTrackIds), [likedTrackIds]);` and use `likedTrackIdSet.has(t.id)` inside `filteredTracks`.

- [ ] **Step 2: Lazy-load `LyricsView` and `CompanionPairingModal` in `App.tsx`**

Convert static imports of `LyricsView` and `CompanionPairingModal` to `lazy(() => import(...))` and wrap `{isLyricsActive && <Suspense fallback={<ViewSuspenseFallback />}><LyricsView /></Suspense>}` and `{isPairingModalOpen && <Suspense fallback={null}><CompanionPairingModal ... /></Suspense>}`.

- [ ] **Step 3: Dynamically import Kuromoji & `lyric-romanizer` only when needed**

In `src/utils/japaneseRomanizer.ts`, remove top-level static imports of `@sglkc/kuroshiro`, `@sglkc/kuroshiro-analyzer-kuromoji`, `transliteration`, and `lyric-romanizer` (keep types only); dynamically `await import(...)` them inside `getKuroshiro()` and `enrichLineWithRomanization()` only when romanization is actually invoked. In `LyricsView.tsx` and `LyricsPopoutView.tsx`, lazily create the `romanizer` instance on demand instead of at module top level.

- [ ] **Step 4: Defer Lyrics Google Fonts & clean up unused config/deps**

1. Move the non-default Google Fonts `<link>` from `index.html` into a one-shot `ensureLyricsFontsLoaded()` utility called when `LyricsView`, `LyricsPopoutView`, or `LyricsSettingsModal` mounts (keeping `Inter` or system UI fonts available immediately).
2. Remove unused `"react-lrc": "^3.2.1"` from `package.json`.
3. Set `"devtools": false` in `src-tauri/tauri.conf.json` (debug builds already open DevTools via `lib.rs` `#[cfg(debug_assertions)]`).

- [ ] **Step 5: Verify build & tests**

Run: `npm --prefix prism-windows test` and `npm --prefix prism-windows run build`
Expected: Smaller initial chunk, all tests pass.

---

### Task 3: Event-Driven Windows Audio Device Notifications (Mirroring Android's `AudioDeviceCallback`)

**Files:**
- Modify: `prism-windows/src-tauri/Cargo.toml:52-59`
- Modify: `prism-windows/src-tauri/src/audio.rs:990-998,1166-1230`
- Modify: `prism-windows/src/hooks/useAudioPlayback.ts:85-132`

**Interfaces:**
- Consumes: `windows::Win32::Media::Audio::{IMMDeviceEnumerator, IMMNotificationClient, IMMNotificationClient_Impl, MMDeviceEnumerator, EDataFlow, ERole, DEVICE_STATE}`.
- Produces: Event-driven `device_changed: Arc<AtomicBool>` + `cached_devices` invalidation + `"audio-device-changed"` Tauri event without 1500ms frontend polling.

- [ ] **Step 1: Add `Win32_Media_Audio` feature to `windows` in `src-tauri/Cargo.toml`**

Enable `"Win32_Media_Audio"` and `"Win32_System_Com_StructuredStorage"` (if needed by `IMMNotificationClient`) in `src-tauri/Cargo.toml`.

- [ ] **Step 2: Implement `IMMNotificationClient` watcher in `src-tauri/src/audio.rs`**

Create a lightweight COM notification client (`AudioDeviceNotificationClient`) implementing `IMMNotificationClient_Impl` that sets `device_changed.store(true, Ordering::SeqCst)`, clears `cached_devices`, and sends a no-op wakeup (e.g. `AudioCommand::CheckDevice` or wakes the audio thread) on `OnDefaultDeviceChanged`, `OnDeviceAdded`, `OnDeviceRemoved`, and `OnDeviceStateChanged`. Register it on a dedicated STA/MTA COM background thread with `IMMDeviceEnumerator::RegisterEndpointNotificationCallback` (with safe fallback to a 10s check if COM registration fails).

- [ ] **Step 3: Eliminate idle wakeups in `audio.rs` and 1500ms polling in `useAudioPlayback.ts`**

1. In `src-tauri/src/audio.rs`, when idle (`!is_playing || current_track.is_none() || producer.is_none()`), block on `cmd_rx.recv()` instead of `recv_timeout(500ms)` (woken immediately by `AudioCommand::DeviceChanged` from the `IMMNotificationClient` callback), and remove the 1000ms/2500ms `cpal::default_host().default_output_device()` polling loop when the notification client is active.
2. In `src/hooks/useAudioPlayback.ts`, keep the `"audio-device-changed"` event listener and a single initial `get_audio_output_details` fetch on mount; remove the `setInterval(checkDevice, 1500)` polling loop.

- [ ] **Step 4: Verify Rust compile & tests**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml`
Expected: Compiles cleanly and all Rust unit tests pass.

---

### Task 4: Rust-Side Thumbnail Generation & Tiered Art Caching

**Files:**
- Modify: `prism-windows/src-tauri/Cargo.toml`
- Modify: `prism-windows/src-tauri/src/metadata.rs:48-205`
- Modify: `prism-windows/src-tauri/src/commands/library.rs:144-155`
- Modify: `prism-windows/src/utils/useTrackArt.ts:10-212`

**Interfaces:**
- Produces:
  - Rust: `extract_track_art(path_str: &str, max_size: Option<u32>) -> Option<String>`
  - Tauri command: `get_track_art(path: String, max_size: Option<u32>) -> Option<String>`
  - Frontend: `useTrackArt(track, { thumbnail: true, maxSize })` requests `maxSize` from Rust; `useTrackArt(track)` (without `thumbnail: true`) requests `maxSize: null` for full-quality artwork.

- [ ] **Step 1: Add `image` crate to `src-tauri/Cargo.toml`**

Add `image = { version = "0.25", default-features = false, features = ["jpeg", "png", "bmp", "gif", "webp"] }`.

- [ ] **Step 2: Write Rust unit tests for `BoundedArtCache` and thumbnail resizing in `metadata.rs`**

Add tests verifying `extract_track_art_bytes` / `downscale_to_jpeg_data_url` resizes a large synthetic PNG to `<= max_size` and returns valid `data:image/jpeg;base64,...`, while `max_size = None` preserves original dimensions/bytes.

- [ ] **Step 3: Implement tiered caching & Rust thumbnail encoding in `metadata.rs` and `commands/library.rs`**

1. Split `ART_CACHE` into `FULL_ART_CACHE` (`MAX_FULL_ART_CACHE = 32`) and `THUMB_ART_CACHE` (`MAX_THUMB_ART_CACHE = 1024`, keyed by `(path, max_size)`).
2. Extract raw image bytes (`&[u8]` + mime) once; if `max_size` is `Some(dim)`, decode with `image::load_from_memory`, resize with `FilterType::Triangle` if `width > dim || height > dim`, encode as JPEG (quality 82), and base64-encode the tiny (~4–8 KB) result. If `max_size` is `None`, base64-encode the original full-quality image.
3. Update `commands::get_track_art(path: String, max_size: Option<u32>)` to pass `max_size`.

- [ ] **Step 4: Update `src/utils/useTrackArt.ts`**

Pass `maxSize: isThumbnail ? maxSize : null` to `invoke('get_track_art', ...)`. Skip client-side `<canvas>` downscaling when Rust already returned a thumbnail; keep `createThumbnail` only for the legacy `track.embedded_art_base64` path.

- [ ] **Step 5: Verify Rust & frontend tests**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml` and `npm --prefix prism-windows test`
Expected: All tests pass.

---

### Task 5: Native Stencil VNode Cell Templates in `TrackTableView.tsx`

**Files:**
- Modify: `prism-windows/src/components/TrackTableView.tsx:246-288,382-960,1489-1505`

**Interfaces:**
- Consumes: `createTextCellTemplate` pattern (Stencil `h(...)` VNodes + `CustomEvent` dispatch).
- Produces: Native Stencil cell templates for `order`, `artist`, `album`, `favorite`, `playNext`, `addToQueue`, `addToPlaylist`, and `actions`, eliminating ~150+ per-cell React `createRoot` instances.

- [ ] **Step 1: Subscribe to row-affecting primitives in `TrackTableView` and refresh grid cleanly**

In `TrackTableView`, pass current `currentTrackId`, `isPlaying`, `likedTrackIdSet`, and `trackGridDensity` via refs or template closure and trigger `gridRef.current?.refresh()` (without changing `gridKey`) when those specific primitives change.

- [ ] **Step 2: Convert `OrderCell`, `ArtistCell`, and `AlbumCell` to native Stencil `h(...)` templates**

Implement `createOrderCellTemplate`, `createArtistCellTemplate`, and `createAlbumCellTemplate` returning Stencil `h(...)` VNodes with the exact same click, double-click (`prism-play-track`), context-menu (`prism-open-context-menu`), drag-start (`handleTrackDragStart`), and artist/album navigation handlers.

- [ ] **Step 3: Convert `FavoriteCell`, `PlayNextCell`, `AddToQueueCell`, `AddToPlaylistCell`, and `ActionsCell` to native Stencil `h(...)` templates**

Render lightweight inline SVG icons via `h('svg', ...)` (or CSS/DOM feedback class toggle on click for `PlayNext`/`AddToQueue` "Added!" state) so zero `createRoot` React Fiber trees are created for action columns.

- [ ] **Step 4: Verify build, tests, and typecheck**

Run: `npm --prefix prism-windows test` and `npm --prefix prism-windows run build`
Expected: Zero TypeScript errors, all tests pass.

---

### Task 6: SQLite Library Metadata Persistence (`library.db`)

**Files:**
- Create: `prism-windows/src-tauri/src/library_db.rs`
- Modify: `prism-windows/src-tauri/src/lib.rs`
- Modify: `prism-windows/src-tauri/src/metadata.rs:1200-1354`
- Modify: `prism-windows/src-tauri/src/commands/library.rs:166-188`

**Interfaces:**
- Produces: `library_db.rs` (`init_or_migrate`, `save_all_tracks`, `load_all_tracks`, `load_tracks_chunk`, `update_track_lyrics`, `update_replaygain_batch`, `update_audio_analysis_batch`) using `rusqlite` in WAL mode.

- [ ] **Step 1: Write Rust unit tests for `library_db` in `src-tauri/src/library_db.rs`**

Test: (a) saving & loading tracks round-trips all `TrackMetadata` fields, (b) `load_tracks_chunk` paginates accurately, (c) `update_track_lyrics` and `update_replaygain_batch` update individual rows without rewriting unrelated rows, and (d) one-time migration imports `library.json` into `library.db` and renames `library.json` to `library.json.migrated`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml library_db`
Expected: FAIL (module not defined).

- [ ] **Step 3: Implement `src-tauri/src/library_db.rs` and wire into `metadata.rs` / `commands/library.rs`**

Create `tracks` table in `library.db` (WAL mode, `synchronous = NORMAL`, `path TEXT UNIQUE`), implement batched transactions for `save_all_tracks` and targeted `UPDATE` statements for `embed_lyrics`, ReplayGain, and audio analysis updates. Keep `load_library` and `load_library_chunk` Tauri command signatures identical.

- [ ] **Step 4: Run full Rust & frontend test suites and update `docs/ARCHITECTURE.md`**

Run:
- `cargo test --manifest-path prism-windows/src-tauri/Cargo.toml`
- `npm --prefix prism-windows test`
- `npm --prefix prism-windows run build`
Update `prism-windows/docs/ARCHITECTURE.md` to document the new art thumbnail pipeline, `IMMNotificationClient` device watcher, native Stencil cells, and `library.db`.

---

## Execution

Plan complete and saved to `prism-windows/docs/superpowers/plans/2026-12-06-desktop-performance-optimization.md`.
