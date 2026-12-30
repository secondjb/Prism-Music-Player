# Prism Music Player — Architectural Specification & System Guide

> **Audience**: AI Agents and Core Contributors.
> **Purpose**: Authoritative reference for subsystem design, data flow, IPC contracts, and performance constraints across the Rust backend and React frontend.

---

## 1. System Overview

Prism Music Player is built on **Tauri v2**, combining a high-performance, low-latency **Rust backend** with a responsive **React 18 / TypeScript frontend**.

```
+-----------------------------------------------------------------------------------+
|                                React 18 Frontend                                  |
|                                                                                   |
|  [App.tsx] Router, Desktop Shell (Recessed Frame + Elevated Main Panel) & Backdrop |
|     ├── [Header.tsx] Frameless Drag Region (`data-tauri-drag-region`), Search & [WindowControls.tsx] |
|     ├── [Sidebar.tsx] Coordinator -> [sidebar/{Nav, Playlists, ContextMenu}]      |
|     ├── [BottomBar.tsx] Floating Dock -> [player/{TrackInfo, Controls, Volume, ...}]|
|     ├── [QueueDrawer.tsx] Base UI Drawer -> [queue/{ItemRow, ContextMenu}]        |
|     ├── [TrackTableView.tsx] Native React Fixed-Height Virtualized Table          |
|     ├── [LyricsView.tsx] Split/Centered Lyrics (`previousTab` restore) -> [lyrics/*]|
|     ├── [CompanionSyncView.tsx] Dedicated Sync View (`activeTab: 'sync'`)         |
|     ├── [SettingsView.tsx] Coordinator -> [settings/{Library, Audio, Lyrics, ...}]|
|     ├── [AlbumGrid / AlbumView] Virtualized Grid/Grouped -> [albums/*]            |
|     ├── [ArtistsGrid / ArtistView] Virtualized Grid/Grouped -> [artists/*]        |
|     ├── [PlaylistView] Coordinator -> [playlist/*]                                |
|     ├── [StatsView] Pure-SVG Analytics (`useListeningStats` cache) -> [stats/*]   |
|     └── [FilterView] Tag & Frequency Filter (reuses `TrackTableView`)             |
|                                                                                   |
|  UI System: [src/components/ui/] (@base-ui/react + Tailwind CSS v4 + --color-accent)
|  Tests: Vitest 5 (`unit` Node + `ui` happy-dom/RTL projects)                      |
|  State: [usePlayerStore] (Zustand + Persist)                                      |
|  Lifecycle: [useAudioPlayback] (Sync loop, MediaSession, Web Audio Taskbar sync)  |
+-----------------------------------------▲-----------------------------------------+
                                          │ Tauri IPC (invoke, emit, listen)
+-----------------------------------------▼-----------------------------------------+
|                                 Rust Backend (Tauri v2 + `prism_core`)                |
|                                                                                   |
|  [src-tauri/src/lib.rs] Tauri Shell & Win32 Integration                           |
|     ├── [events.rs] TauriEventSink(AppHandle) -> CoreEventSink                    |
|     ├── Thread Pools (Rayon throttled to N-2 cores for UI responsiveness)         |
|     ├── Taskbar Toolbar (Windows HWND thumbnail controls)                         |
|     └── MediaControls (Souvlaki SMTC / DBus)                                      |
|                                                                                   |
|  Core Crate ([src-tauri/crates/prism_core], zero `tauri` deps):                   |
|     ├── [events.rs] CoreEvent + CoreEventSink                                     |
|     ├── [audio.rs] GlobalAudioEngine (CPAL + Symphonia + Rubato + AtomicU64)      |
|     ├── [library_db.rs] SQLite Library, Curated Tags, FTS5 & Palette Cache          |
|     ├── [dj_engine.rs] Shared DJ Rules, Golden Tests & SQLite/Camelot Query Engine|
|     ├── [local_ai.rs] Loopback-Only OpenAI-Compat Local AI Probe & Validator      |
|     ├── [semantic_index.rs] Opt-In ONNX Smart Match Embeddings & WordPiece        |
|     ├── [playback_state.rs] SQLite Queue & Position Persistence                   |
|     ├── [metadata.rs] ID3 / Vorbis / MP4 Parser & Lyric Embedding                 |
|     ├── [loudness.rs] EBU R128 ReplayGain 2.0 Scanner (BS.1770 LUFS)              |
|     ├── [audio_analysis.rs] BPM & Key Analysis Engine                             |
|     ├── [stats.rs] SQLite Listening History (`listening_stats.db`)                |
|     └── [sync/{mod.rs,bridge.rs}] LAN Sync (:9876) & Loopback Bridge (:9877)      |
|                                                                                   |
|  MCP Server ([src-tauri/crates/prism_mcp], `rmcp` stdio transport):               |
|     └── 11 tools (`--mode curate` exposes taxonomy/uncurated/upsert only)         |
+-----------------------------------------------------------------------------------+
```

---

## 2. Audio Engine Deep Dive (`src-tauri/src/audio.rs`)

### 2.1 Audio Pipeline & Real-Time Threading
Playback is managed by `GlobalAudioEngine`:
1. **Output Stream (`cpal`)**:
   - Opens an exclusive output stream on the active audio endpoint.
   - Devices and capabilities are cached with pre-warming on startup (`pre-warm audio devices cache asynchronously <1ms`).
2. **Decoder (`symphonia`)**:
   - Streams audio directly from disk (`File` + `MediaSourceStream`) for MP3, FLAC, WAV, AAC, ALAC, Vorbis, and Opus without buffering entire files into RAM, dynamically growing `SampleBuffer` for variable-blocksize codecs and tracking per-packet channel counts.
   - Reads samples into planar format and normalizes channel interleaving.
3. **Resampler (`rubato::SincFixedIn`)**:
   - Automatically resamples non-native sample rates (e.g. 44.1 kHz, 96 kHz, 192 kHz) to match the hardware device's sample rate using high-precision cubic sinc interpolation (`sinc_len: 128`, `oversampling_factor: 256`, `BlackmanHarris2`) with zero per-chunk heap allocations, resetting on seeks and flushing tail frames cleanly on EOF.
   - Pauses the underlying CPAL/WASAPI stream (`stream.pause()`) non-destructively when playback is paused (preserving buffered ring/decoder samples for sample-exact resume), and uses an atomic `flush_counter` / `flush_ack` handshake on `Play`/`Seek`/`Stop` with bulk `rtrb` slice transfers.
4. **Volume & ReplayGain Normalization**:
   - Software gain is applied as linear amplitude: `amplitude = volume * 10^(replay_gain_db / 20)` (guarding `is_finite()` and clamping dB bounds).
   - Equal-power crossfading uses standard trigonometric curve `(cos(t), sin(t))` or smooth exponential curve to eliminate volume dips during transitions.
5. **Gapless Playback**:
   - A next-track buffer is preloaded before the current track reaches EOF via `AudioCommand::SetNextTrack` (invalidating stale preloads when the next track changes and clearing failed/consumed `pending_next` entries).
   - Transition executes seamlessly without closing/reopening the CPAL stream.
   - Because `AudioCommand::Play` clears `pending_next` and `incoming_track`, frontend callers (`playTrack`, `playIndex`, `nextTrack` from user queue, `resume`, `replayCurrentTrack`, `QueueDrawer`) must call `syncNextTrackToBackend()` *after* `invoke('play_audio', ...)` resolves so the store subscriber's earlier `set_next_track` IPC is not wiped out.
   - When a track reaches decoder EOF with no preloaded `incoming_track`, the engine enters `draining_eof` (keeping the CPAL stream running until the `rtrb` ring buffer drains, capped at 750 ms) before pausing the stream and emitting `CoreEvent::TrackFinished`, preventing the final ~500 ms of buffered audio from being cut off.
6. **Automatic Output Device Migration & Error Recovery**:
   - The CPAL stream error callback tracks hardware disconnections via `device_changed: Arc<AtomicBool>` and wakes the engine via `cmd_tx`.
   - In default device mode, `IMMNotificationClient` filters `OnDefaultDeviceChanged` to `eRender` + `eMultimedia` and migrates streams seamlessly on unplug/plug events (with 250ms retry recovery when `producer` is offline while playing).
   - Buffer stall detection triggers stream recovery if an audio endpoint ceases consuming frames for >1.5s.
   - `set_output_device` explicitly targets the requested device and immediately updates the active stream without dropping requests.

### 2.2 Lock-Free IPC Position Tracking
- **The Problem**: Querying playback position frequently via Tauri IPC can cause UI micro-stutters if the audio render thread locks mutexes.
- **The Solution**:
  - `current_position_ms: Arc<AtomicU64>` and `seek_target_ms: Arc<AtomicU64>` provide lock-free atomic read/writes.
  - The frontend polls `get_playback_position` at ~250ms intervals for UI sync, while smooth 60fps seekbars use client-side linear extrapolation.

---

## 3. Frontend Architecture (`src/`)

### 3.1 State Management (`src/store/usePlayerStore.ts`)
The entire application state is stored in a single Zustand store:
- **Tracks & Library**: `tracks: Track[]`, `trackMap: Map<string, Track>`, `libraryDirectories: string[]`.
- **Playback**: `currentTrack`, `queue`, `queueIndex`, `isPlaying`, `volume`, `currentTime`, `duration`, `shuffleEnabled`, `repeatMode` (`'off' | 'all' | 'one'`), `isPlayingFromUserQueue`, and `pendingNextCycleQueue`.
- **Shuffle & Cycle-Wrap Integrity**: `buildReshuffledCycle` reshuffles linked-track clusters when wrapping past the final track under `repeatMode === 'all'` and `shuffleEnabled === true`, avoiding consecutive duplicate playback across the repeat boundary. On the final track, `syncNextTrackToBackend()` lazily precomputes `pendingNextCycleQueue` so Rust gapless preloading (`set_next_track`) and `onTrackTransitioned()` / `nextTrack()` land on the exact same next-cycle track. `reshuffleUpcomingContext()` and `playPlaylistNext()` preserve linked song chains, `toggleShuffle()` isolates transient `userQueue` playback (`isPlayingFromUserQueue`), and `reorderContextQueue()` guards negative offsets.
- **Settings & Preferences**: Persisted to `localStorage` under `prism-music-player-store` using Zustand's `partialize` (lightweight user preferences only), guarded by a shallow `Object.is` persist wrapper that skips serialization/writes on non-persisted ticks (`currentTime`, `selectedTrackIds`, scan progress) and debounces `volume` writes.
- **Queue & Playback Position Persistence (`src-tauri/src/playback_state.rs` + `src/utils/playbackPersistence.ts`)**: Queue (`queue`, `userQueue`), `currentTrack`, `currentIndex`, `currentTime`, `duration`, `shuffleEnabled`, and `repeatMode` are persisted to `playback_state.db` (SQLite in WAL mode via `rusqlite`) rather than `localStorage`, avoiding WebView2's 5 MB quota and 4–13 Hz JSON serialization overhead. Position is flushed every 5s during playback, immediately on pause, and atomically from `GlobalAudioEngine` on `WindowEvent::CloseRequested`. On startup (`App.tsx`), `hydratePlaybackFromDb` restores the queue/position (with one-time migration from legacy `localStorage`) and calls `syncNextTrackToBackend()`.

#### Performance Rules for Selectors:
```typescript
// ❌ WRONG: Causes component to re-render on every state change (including currentTime ticks)
const store = usePlayerStore();

// ✅ CORRECT: Select single primitive
const isPlaying = usePlayerStore((s) => s.isPlaying);

// ✅ CORRECT: Select multiple items with useShallow
import { useShallow } from 'zustand/react/shallow';
const { volume, setVolume } = usePlayerStore(
  useShallow((s) => ({ volume: s.volume, setVolume: s.setVolume }))
);
```

### 3.2 Centralized Audio Lifecycle Hook (`src/hooks/useAudioPlayback.ts`) & Minimized Throttling
- Bridges Zustand store events to Rust Tauri commands (`play_audio`, `pause_audio`, `resume_audio`, `stop_audio`, `seek_audio`, `set_volume`).
- Synchronizes Windows SMTC (`souvlaki`) and Taskbar Thumbnail Toolbar (`taskbar.rs`) natively without any hidden `<audio>` element, allowing WebView2 to suspend when minimized.
- [`src/utils/windowVisibility.ts`](src/utils/windowVisibility.ts) combines `document.hidden` with Tauri's native `window-minimized-changed` event (`WindowEvent::Resized` -> `window.is_minimized()`) so `useAudioPlayback.ts`, `WavyAudioSlider.tsx`, `InterludeIndicator.tsx`, and `App.tsx` immediately clear polling intervals, cancel `requestAnimationFrame` loops, unmount heavy blur/overlay layers, and evict `useListeningStats` module caches while minimized. The main window runs frameless (`decorations: false`) with custom `WindowControls.tsx` in `Header.tsx`.
- Contains the auto-advance logic (`nextTrack()`) when tracks finish.
- `togglePlay()` cleanly delegates to `pause()` and `resume()`, ensuring already loaded Symphonia audio streams remain active in memory without closing/re-opening the audio file from scratch.
- `stop_audio` command explicitly flushes audio buffers, clears `current_track`, `pending_next`, and resets hardware playback position to 0 (used on `clearQueue`).

### 3.3 UI Component System & Material 3 Architecture
- **Component Preference**: Always prefer **Material 3 (MUI / Material Design 3)** UI components, controls, and scaffolding over raw/native custom CSS implementations wherever feasible.
- **Theme Integration**: Centralized in [`src/theme/prismTheme.ts`](src/theme/prismTheme.ts) via `prismDarkTheme`, providing an accessible base dark palette with concrete hex colors (`primary.main: '#6366f1'`) required by MUI internal color math (`augmentColor`, `getContrastText`), while binding components (Buttons, Sliders, Menus, Modals, Drawers, ToggleButtons) to dynamic album-derived CSS variables (`--color-stop-1` through `--color-stop-6`) via `sx` and `styleOverrides`. Album-derived color stops are persisted across restarts so `WavyAudioSlider` and theme accents restore immediately without a default blue flash. Includes full `MuiSlider` theming with custom non-teardrop rounded glass tooltips (`&::before: { display: 'none' }`). An early startup error trap in `index.html` prevents silent black-screen failures on fatal module crashes.
- **Sidebar & Responsiveness**:
  - Left navigation sidebar is collapsible/hideable via `isSidebarVisible` (persisted in store), featuring a one-click collapse button in the sidebar header and an unhide button in the header when collapsed.
  - Bottom player bar employs responsive flex-shrink, `overflow: 'hidden'`, and automatic collapsing of auxiliary controls (`Shuffle`, `Repeat`, sleep timer, speaker) on thin window sizes to prevent element collision.
- **Playlist Grid & Batch Actions**:
  - Playlist view (`PlaylistView.tsx`) passes `playlistId` into `TrackTableView.tsx`, isolating sort states and scoping `originalIndexMap` to relative track positions (1–N, e.g. 1–40) rather than whole-library indices.
  - Multi-selection pill (`BatchActionPill.tsx`) utilizes theme-reactive primary button styling, inline removal strictly when actively viewing playlists (`activeTab === 'playlists' && activePlaylistId`), and a click-toggled glassmorphic playlist dropdown menu styled consistently with the right-click context menu (avoiding blocking backdrops and portal coordinate miscalculations).
- **Modular Directory Structure**: All high-complexity monolithic views are refactored into coordinator containers with dedicated subcomponent directories:
  - [`src/components/player/`](src/components/player/): `PlayerTrackInfo.tsx`, `PlayerControls.tsx`, `PlayerVolumeControl.tsx`, `PlayerActions.tsx`, `PlayerContextMenu.tsx` (replaces fragile `clamp()` dynamic sizing with responsive flex-shrink & M3 typography).
  - [`src/components/sidebar/`](src/components/sidebar/): `SidebarNav.tsx`, `SidebarPlaylists.tsx`, `SidebarContextMenu.tsx`.
  - [`src/components/common/`](src/components/common/): `ViewHeaderControls.tsx` (shared view controls: M3 menu sort & ToggleButtonGroup grid/list toggle).
  - [`src/components/albums/`](src/components/albums/): `AlbumCard.tsx`, `AlbumListRow.tsx`, `AlbumDetailHeader.tsx`.
  - [`src/components/artists/`](src/components/artists/): `ArtistCard.tsx`, `ArtistListRow.tsx`, `ArtistDetailHeader.tsx`, `ArtistAlbumSection.tsx`.
  - [`src/components/playlist/`](src/components/playlist/): `PlaylistCard.tsx`, `PlaylistListRow.tsx`, `PlaylistDetailHeader.tsx`, `PlaylistAddSongsPanel.tsx`, `PlaylistContextMenu.tsx`.
  - [`src/components/queue/`](src/components/queue/): `QueueItemRow.tsx`, `QueueContextMenu.tsx` (M3 `Drawer` with glassmorphic paper background).
  - [`src/components/stats/`](src/components/stats/): Pure-SVG analytics (`ListeningClockSvg`, `ListeningHeatmapSvg`, `StatsCustomizePopover`, `StatsSummaryCards.tsx`, `StatsLeaderboards.tsx`) with zero Chart.js runtime dependency in `StatsView`, backed by `useListeningStats` module-cached $O(N)$ aggregation and automatic minimize eviction.
  - [`src/components/settings/`](src/components/settings/): `LibrarySettingsSection.tsx`, `AudioSettingsSection.tsx`, `LyricsBackgroundSection.tsx`, `LyricsTypographySection.tsx`, `StatsSettingsSection.tsx`, `SystemSettingsSection.tsx`.
- **Resource & Performance Constraints**:
  - Keep component hierarchies shallow and avoid excessive DOM nesting to conserve CPU/memory.
  - Rely on theme overrides or lightweight Tailwind utility classes rather than heavy runtime style computations.
  - Ensure controls remain snappy, low-latency, and fluid across high-refresh displays.

---

## 4. Track Table & Virtualized Grid (`src/components/TrackTableView.tsx`)

Prism utilizes a zero-dependency **native React fixed-height virtualized table** for smooth 60fps scrolling over 50,000+ tracks inside the desktop shell's elevated rounded main panel (framed by the recessed sidebar/header chrome).

### 4.1 Virtualization & Direct Interaction
- **Fixed-Height Windowing**: Computes the visible row slice directly from scroll offset, viewport height (`ResizeObserver` live window reflow), and `DENSITY_ROW_HEIGHTS`, rendering only the active window plus overscan.
- **Column & Row Interactions**: Supports pointer-capture column resizing, drag-and-drop column reordering, and row drag-to-playlist natively in React without external grid wrappers or Stencil cell templates.
- `TrackTableView` avoids passing heavy `unsynced_lyrics` or `embedded_art_base64` payloads into row props, unmounts while `isLyricsActive || isMinimized`, and preserves vertical scroll position in `lastScrollTopMap`.

### 4.2 React-Owned Sorting & State Persistence
- **Single Source of Truth**: Sorting is handled strictly by React via `sortedTracks` and interactive column header click handlers, eliminating any mismatch between grid state and `usePlayerStore`.
- **Smooth Re-ordering**: Sort updates re-slice the virtualized rows in place without remounting the table container.
- **Reset Grid Defaults**: Invoking `resetGrid()` resets custom column widths, density, visibility, order (persisted via `useTrackTableState`), and resets `sortState` (`mainGridSortState` and `localSortState`) to `null` to return to the natural track sequence.

### 4.3 Album Art & Thumbnail High-Performance Pipeline
- **Strict Per-Track Keying**: To prevent cross-track artwork pollution across tracks sharing flat directories or unknown albums, artwork and thumbnails are keyed strictly by each audio file's canonical `track.path`.
- **Rust Disk + In-Memory Tiered Art Caching**: `extract_track_art_with_dir(app_data_dir, path, max_size)` in `src-tauri/crates/prism_core/src/metadata.rs` downscales grid/table/ambient thumbnails (`max_size = Some(...)`) in Rust via the `image` crate to compact JPEGs/PNGs persisted atomically (temp-file + rename, bounded to 4,000 files) in `art_thumbs/` on disk and cached in `THUMB_ART_CACHE` (`256` entries), while `max_size = None` preserves full-resolution original artwork for `LyricsView`, `LyricsPopoutView`, and detail headers in `FULL_ART_CACHE` (`32` entries). During `refresh_configured_directories`, any track whose cached `(mtime, size)` fingerprint changed triggers `invalidate_art_cache_for_paths`, clearing its entries from both in-memory caches and removing its matching `art_thumbs/` files in a single pass.
- **Frontend Blob Art & Palette Caches**: `useTrackArt` stores full-res covers as reference-counted `Blob` ObjectURLs (`MAX_FULL_ART_CACHE = 4`, MRU-promoted and deferred-revoked while mounted) and clears `thumbnailCache` (`MAX_THUMB_CACHE = 500`) on minimize; `colorExtractor.ts` caches extracted album palettes in `library.db` (`album_palette_cache`).

---

## 5. Lyrics Engine (`src/components/LyricsView.tsx` & `src/components/lyrics/`)

### 5.1 Format Support & Parsing (`src/utils/lyricsParser.ts`)
- **Standard LRC**: Line timestamps `[mm:ss.xx] Line text`.
- **Modular Strategy Pattern Provider Architecture (`src/utils/lyricsProviders/`)**:
  - Each lyric provider is an isolated component implementing the `LyricsProvider` interface with its own `fetch(query)` and health `ping()` methods:
    - **Apple Music (`appleMusicProvider.ts`)**: iTunes Search API resolving `trackId` -> Paxsenix/Lyrically aggregator for Apple Music word/syllable TTML (`<span begin end>`). Supports extracting both `.content` and `.ttml` payloads. Features a lock-free token bucket request serializer (`acquireItunesSlot`) pacing calls to ~2.5s and smart rate-limit bypassing for interactive queries.
    - **BetterLyrics (`betterLyricsProvider.ts`)**: Cached TTML syllable-synced lyrics (`lyrics-api.boidu.dev`) with standard LRC fallback support.
    - **Kugou Music (`kugouProvider.ts`)**: Real-time decryption of Kugou `.krc` XOR-encrypted and zlib-compressed (`DecompressionStream`) karaoke syllable streams into `<mm:ss.xx>` enhanced word-sync.
    - **Unison (`unisonProvider.ts`)**: Community-backed TTML word-sync and romanizations (`unison.boidu.dev`).
    - **SyncLRC (`syncLrcProvider.ts`)**: Multi-source karaoke word-sync API.
    - **NetEase Cloud Music (`neteaseProvider.ts`)**: CloudSearch + lyric endpoints with timestamp-aligned original lyric + CJK translation merging.
    - **LRCLIB (`lrclibProvider.ts`)**: Millisecond line-synced and plain text fallback with rapid error recovery.
  - Providers are orchestrated by `src/utils/lyricsProviders/index.ts` with backward-compatible facades re-exported through `src/utils/lrclibFetcher.ts`, including `searchAllLyricSources` for multi-provider parallel searches.
  - **Online Lyrics Search & Modal (`LyricsSearchModal.tsx`)**:
    - Interactive Material 3 search dialog accessible from `LyricsSettingsModal` (modal header icon & Sync & Lang action card), empty lyric state buttons, and linked from `SettingsView`.
    - Enables manual query refinement (custom song title and artist) with live results from all available providers, provider badges, sync-type chips (Word Synced, Line Synced, Translation), full lyric expander preview, and one-click application to the current track.
  - **Online Priority (`preferOnlineLyrics`)**:
    - Prioritizes online synchronized sources across both `LyricsView` and `LyricsPopoutView` over embedded unsynced tags when enabled.
  - **Provider Search Strategies (`ProviderStrategy`)**:
    - `patient-fallback` (Default/Recommended): Guarantees every track attempts Apple Music syllable sync first, pacing requests and waiting out Akamai rate limit cooldowns before falling back to Kugou, BetterLyrics, and LRCLIB if not in Apple's catalog.
    - `apple-only`: Exclusively queries Apple Music for studio-grade syllable TTML. Patiently waits out rate limit windows and never falls back to community or line-synced providers.
    - `fast-cascade`: High-speed scan that immediately bypasses Apple Music during rate-limit cooldown windows to query secondary providers without waiting.

### 5.2 Compact Romanization Storage & Ephemeral Worker (`src/utils/japaneseRomanizer.ts` & `src/workers/romanizer.worker.ts`)
- **Compact Overlay Schema (`CompactRomanizationV1`)**: Instead of caching full `ParsedLyricLine[]` graphs in SQLite, `lyrics_romanization_cache` stores only romanization diffs keyed by content-only `v2:<length>:<fnv1a32>` hash (independent of `trackId` and `inferWordSync`). Tuple form stores `[lineRom, syllableRoms]` for explicit word-synced lines and plain `string` for line-synced lines (`null` for Latin/unchanged). Pure rehydration (`applyCompactRomanization`) validates both line count (`n`) and explicit syllable count before applying `romanizedText`.
- **Ephemeral Self-Destructing Web Worker (`src/workers/romanizer.worker.ts`)**: All dynamic imports of `@sglkc/kuroshiro`, `@sglkc/kuroshiro-analyzer-kuromoji`, `lyric-romanizer`, and `transliteration` are isolated inside the worker (with a `globalThis.window` shim for Kuromoji and main-thread-resolved `dictPath` via `new URL('./dict', window.location.href).href`). Japanese-only tracks skip loading `lyric-romanizer`. `vite.config.ts` excludes romanizer packages from `manualChunks` so main-thread entry chunks stay free of romanizer code.
- **Deterministic Teardown & Coordination**: `terminateRomanizerWorker()` calls `worker.terminate()` to deterministically return OS RAM and immediately rejects pending requests in `pendingRequests` (callers degrade cleanly). Triggered after 15s idle (suppressed only during active `WordSyncedLyricsFinder` batch scans and always cleared on unmount), or immediately when `isRomanizationEnabled` toggles off. Concurrent requests for the same hash are deduplicated via `inFlightByHash`; `LyricsPopoutView` yields briefly (`deferMs: 250`) and re-checks SQLite to avoid dual-worker races; `WordSyncedLyricsFinder` and `LyricsView` pre-romanize and persist compact overlays at embed/save time.
- **Inferred Word-Sync Parity**: In `LyricLineRow.tsx` (`renderSubRomGroups`) and `WordSyncedLyricsFinder.tsx` preview, when `hasSylRom` is false on inferred word-sync lines, `line.romanized` words are distributed proportionally across `line.durationMs` in `below` mode (matching `replace` mode and translation sublines) rather than falling back to original CJK text.
- Supports modes:
  - `below` / `side_by_side`: Displays original script with romanized pronunciation below.
  - `replace`: Replaces script directly with romanized text (both full line and syllable view).

### 5.3 Rendering, Direct-DOM `rAF` Syllable Animation & Smooth Auto-Scrolling
- Pre-calculates interlude breaks (>4 seconds of instrumental) with animated countdown dots (`InterludeIndicator.tsx`).
- Smooth centering scroll runs with custom CSS `transform: translateY(...)` or virtual scroll offsets.
- Fast seek jumps are debounced to prevent scroll bounce glitches.
- **Deterministic Syllable Scheduler (`src/utils/syllableAnimator.ts` + `LyricLineRow.tsx`)**: Active lines never subscribe to `currentTime` in React. To guarantee zero line re-wrapping or layout jumps on active↔inactive transitions (**invariant-layout + compositor-scale**), all synced `LyricLineRow` instances render with constant `fontSize` (`activeFontSize`), constant `font-bold` weight (unsynced lines stay `font-medium`), explicit `transformOrigin: 'center center'`, and the exact same `inline-flex flex-wrap` word-group DOM tree for main text, romanization sublines, and translation sublines across both active and inactive states (only active lines mount the `Active*` wrapper that subscribes to `isPlaying` and runs `attachSyllableTimeline`). Active emphasis uses compositor-only `transform: scale(...)`, opacity, color, and glow/shadow; `will-change: transform, opacity` is scoped to `isActive || distance <= 1` (without per-syllable `will-change` layer thrashing). Trailing `0.28em` right margins are omitted from the final word in word-split syllable/romanization/translation layouts. `attachSyllableTimeline` schedules a single `setTimeout` to the next upcoming syllable boundary (`computeNextSyllableTransitionMs`) and re-syncs immediately on Rust IPC ticks, seeks, play/pause, or visibility changes (`isAppHidden()`), eliminating continuous `rAF` polling.
- **Pre-Baked Background Blur, 30 FPS Seekbar & Stepped Scroll (`src/utils/usePrebakedBlur.ts`, `src/utils/smoothScroll.ts`, `WavyAudioSlider.tsx`, `InterludeIndicator.tsx`, `LyricsSeekbar.tsx`, `TrackProgressBar.tsx`)**: `usePrebakedBlur` synchronously pre-renders `album_art_blur`, `custom_photo`, and `dynamic_glow` backgrounds once per track/blur change onto a 128×128 offscreen canvas (`toDataURL`) and holds the previous blurred URL during rapid skips so unblurred artwork never flashes. `WavyAudioSlider` (when not dragging), `InterludeIndicator`, and `smoothScrollTo30Fps` cap `rAF` rendering to 30 FPS so high-refresh (120–240 Hz) displays do not flood DWM/WebView2 with 4K swap-chain frames. `buildLyricTimingIndex` precomputes line end timestamps and `insertIndex` interlude maps for $O(N)$ `computeActiveLyricState` evaluation and $O(1)$ layout interlude lookups. `LyricsSeekbar` re-renders at 1 Hz for its timestamp label while `WavyAudioSlider` subscribes directly to `usePlayerStore` and caches parsed theme palettes; hidden `TrackProgressBar` inside `BottomBar` unsubscribes from `currentTime` whenever `isLyricsActive` is true.
- **Event-Driven Layout Re-Sync (`src/utils/lyricsScrollSync.ts`)**: `LyricsView` and `LyricsPopoutView` coalesce layout/typography/fullscreen/resize events via `createCoalescedRafScheduler` (`requestAnimationFrame`), observe container box changes with `ResizeObserver`, listen to `fullscreenchange` and `document.fonts.ready`, and immediately re-center the active line (using `shouldResyncLyricsScroll` to avoid jitter) without continuous polling.

### 5.4 Pop-Out Lyric Viewer & Multi-Window Overlay Architecture (`LyricsPopoutView.tsx`)
- **Secondary Tauri Webview Window (`lyrics-popout`)**:
  - Lazily spawned on demand via **async** Rust IPC commands (`open_lyrics_popout`, `toggle_lyrics_popout` in `src-tauri/src/commands/playback.rs`) so `WebviewWindowBuilder::build()` does not deadlock the Windows WebView2 main thread, with `decorations: false`, `alwaysOnTop: true`, `transparent: true`, and `resizable: true`. Closing via either `close_lyrics_popout` or the pop-out `X` button fully destroys the window (rather than hiding it), releasing WebView2 resources and emitting `lyrics-popout-closed` so the main window stops broadcasting sync updates until reopened.
  - Dedicated entrypoint in `src/main.tsx` (`?window=lyrics-popout`), directly mounting `<LyricsPopoutView />` inside `ThemeProvider (prismDarkTheme)` and completely bypassing the main player scaffolding, `TrackTableView` tables, and audio device polling loops for minimal CPU/GPU overhead. Position polling pauses automatically when `document.hidden` is true.
- **Cross-Window Synchronization Bus (`src/hooks/usePopoutSync.ts`)**:
  - Employs `BroadcastChannel('prism-popout-sync')` (`PopoutSyncPayload`) to synchronize track changes, paused seeks (`currentTime`), volume levels, play/pause states, lyric animation styles, `lyricsFontFamily`, `showVolumeSlider`, and user commands across windows (with the main window acting as the single IPC executor when `BroadcastChannel` is active).
  - The popout window polls `get_playback_position` directly from the Rust CPAL atomic clock at 150ms intervals, deriving active lyric lines via `buildLyricTimingIndex` + `useShallow` and isolating `PopoutSeekbar` so only active line transitions and the seekbar re-render.
  - **Single Source of Truth for Tauri Events**: To prevent multi-window race conditions (where both windows hear a `track-finished` event and attempt to independently advance the queue), global Tauri playback lifecycle events (`track-finished`, `media-next`, `audio_analysis_progress`) are processed **strictly** by the main window via `useAudioPlayback.ts`. The popout window delegates queue mutation via `COMMAND` broadcasts.
- **Component & Typography Unification (`LyricLineRow.tsx`, `InterludeIndicator.tsx` & `src/utils/lyricsTypography.ts`)**:
  - Reuses `<LyricLineRow />` and `<InterludeIndicator />` directly with `compact` mode, unifying word-level synchronized karaoke animations, instrumental break indicators (ambient dancing notes & 3-second countdown balls with auto-scroll centering), selectable `ANIMATION_OPTIONS` (Lossless Glow, Apple Fluid, Karaoke Pulse, etc.), syllable transitions, and dual romanization/translation rows across both full and mini players.
  - Shares the `calculateBalancedFontSize` algorithm (`src/utils/lyricsTypography.ts`) with `LyricsView.tsx`, ensuring balanced font scaling, active/inactive parity, and 3-line visual focus consistency across any window size.
- **Configurable Floating Widgets & Appearance**:
  - Widget toggles persisted in `usePlayerStore` and dedicated `localStorage` (`popoutLyricsSettings` / `prism-popout-lyrics-settings`): Album Art (dynamic 1:1 split or stacked), Seekbar (interactive scrub), Playback Controls (Previous, Play/Pause, Next, Volume), Lyric Animation Style selector, and Word-by-Word karaoke vs plain line highlighting.
  - Appearance styles: *Frosted Glass* (blur), *Solid Dark* (ultra-low GPU), *Album Art Color* (dynamic color-mix matching current album palette), and *Transparent* (clean floating text with readability shadows for gaming/Discord overlays).
  - Window controls: Top drag handle (`data-tauri-drag-region`), Pin/Always-on-top toggle (`setAlwaysOnTop`), minimize, and close.

---

## 6. Library Scanning & Metadata Pipeline

### 6.1 Chunked Library Loading (`src-tauri/src/commands/library.rs`)
- Scanning 100,000 files in a single IPC call will exceed IPC payload limits and freeze the webview.
- Files are scanned recursively with Rayon parallel iterators, persisted in `library.db` (persistent cached SQLite WAL connection with `busy_timeout = 5000` via `src-tauri/crates/prism_core/src/library_db.rs`, with automatic one-time migration from legacy `library.json`), and streamed back to the frontend via keyset pagination (`load_library_chunk`). `library.db` also stores track `(mtime_secs, file_size)` fingerprints for incremental refreshes, a compact `track_order_history(path_key, order_pos)` table (one-time seeded from `tracks` and updated via `INSERT OR IGNORE`, never cleared when folders are unloaded; `apply_preserved_track_order` restores known track order and appends unseen files chronologically by creation/mtime/path during `scan_directory` and `scan_libraries`), a fingerprint-validated `track_analysis_cache` table (persisting BPM, Key, and ReplayGain across folder swaps via `hydrate_cached_analysis` with manual stale-entry cleanup via `prune_stale_library_cache`), `lyrics_romanization_cache` (so repeat plays never load Kuromoji into RAM), `album_palette_cache`, and supports SQL-pushed filtering (`filter_tracks_db`) and batched BPM/key updates. Newly added tracks automatically run EBU R128 ReplayGain scanning alongside Key/BPM analysis during both incremental refreshes (`refresh_configured_directories`) and folder rescans (`rescanConfiguredLibraries`), skipping tracks already hydrated from tags or `track_analysis_cache`. Heavy background Key/BPM and ReplayGain batch analysis executes on a dedicated concurrency-capped, `THREAD_PRIORITY_LOWEST` Rayon pool (`audio_analysis::background_analysis_pool`) while the audio engine decode thread runs at `THREAD_PRIORITY_ABOVE_NORMAL` so playback never stutters; folder removal/modification invokes `cancel_library_operations` and advances scan/analysis generations to immediately interrupt in-flight scans and discard stale updates. Single-track lyric embeds and ReplayGain updates mutate individual SQLite rows without rewriting the entire library. Folder addition/exclusion uses `FolderPickerModal` (`src/components/FolderPickerModal.tsx`) plus an inline path + native Windows `Browse...` row in `LibrarySettingsSection.tsx`, supporting direct path paste (validated via `validate_directory_path`) alongside the native Windows system folder picker.
- Scanning dispatches `.flac` strictly to `metaflac`, configures `lofty` with `read_cover_art(false)`, and skips Symphonia fallback unless lyrics are still missing.

### 6.2 Metadata Reading & Embedding (`src-tauri/src/metadata.rs`)
- **Extracted tags**: Title, Artist, multi-value `artists` (`ARTISTS` / multi-entry Vorbis `ARTIST` / `\0`-separated ID3v2.4 `TPE1`), Album, Year, Date, Genre, Track Number, Bit Depth, Sample Rate, Bitrate, Channels, Embedded Art Base64, and Unsynced Lyrics (`artists_json` persisted in `library.db`).
- **Multi-Artist Splitting & Clickable Links (`src/utils/artistParser.ts` + `src/components/common/ArtistLinks.tsx`)**: Resolves individual artists in priority order: per-track manual override -> raw-string override -> explicit multi-value `track.artists` -> smart delimiter splitting with curated canonical comma-containing artist exceptions (`Tyler, The Creator`, `Earth, Wind & Fire`, `Crosby, Stills, Nash & Young`, `Black Country, New Road`, etc.), suffix/number/slash protection (`Jr.`, `10,000 Maniacs`, `AC/DC`), and rate-limited online verification (iTunes Search `musicArtist` / MusicBrainz) persisted in `artist_split_cache` (`library.db` + `localStorage`). Users can customize splits per track or globally via the inline editor in `SongInfoModal.tsx`. `ArtistsGrid` and `ArtistView` group and match strictly against resolved split artists.
- **Public-API Artist Images & Local Persistence (`src-tauri/crates/prism_core/src/artist_images.rs` + `src/utils/artistImageFetcher.ts`)**: `get_artist_image` queries Deezer Artist Search (matching Prism Android) with Wikipedia REST summary fallback via native WinHTTP, validates/resizes portraits to JPEG on disk (`artist_images/`), caches metadata and negative/backoff windows (`retry_after`) in `library.db` (`artist_image_cache`), enforces outbound rate-limiting and offline safety (`navigator.onLine`), and exposes `useArtistImage` (with local track art fallback) across `ArtistCard`, `ArtistListRow`, `ArtistDetailHeader`, and `StatsLeaderboards`. Cache clearing and auto-fetch/verification toggles live in `LibrarySettingsSection.tsx`.
- **Search Relevance Ranking (`src/utils/searchRelevance.ts`)**: Global search (`App.tsx`), `TrackTableView` (preserving relevance order during active text queries unless explicitly overridden by a column click), `FilterView`, and `SongInfoModal` rank matches strictly by tier: `Title (exact > prefix > word-boundary > substring) > Artist > Album > Multi-token metadata > Lyrics`, ensuring lyric hits never outrank metadata matches.
- Artwork extraction (`extract_track_art`): Extracts embedded artwork across FLAC (`metaflac`) and MP3/M4A/MP4/Vorbis (`lofty`), with fallback to directory cover images (`cover.jpg`, etc.). Results are cached in `ART_CACHE`.
- Cache invalidation: Both backend (`clear_art_cache`) and frontend (`invalidateTrackArtCache` in `useTrackArt.ts`) caches can be cleared dynamically on startup, library refresh, or tag embedding.
- `embed_lyrics`: Modifies ID3v2 USLT / Vorbis `LYRICS` tags directly on disk when user edits or saves fetched lyrics.

---

## 7. ReplayGain & Audio Analysis

### 7.1 ReplayGain 2.0 (`src-tauri/src/loudness.rs`)
- Complies with ITU-R BS.1770-4 / EBU R128 standards.
- Computes integrated loudness (LUFS) and true peak across each audio file.
- Calculates target gain offset to normalize playback to -18 LUFS (or user preference).
- **Corrupted / 0.00 dB Tag Handling & Scanning**: Many bad audio encoders write placeholder `0.00 dB` tags. Prism detects tracks with missing tags or `0.00 dB` (`Math.abs(replay_gain_db) < 0.001`), supporting an `includeZeroDb` toggle in the batch scanner (`startReplayGainScan`) to recalibrate them.
- **Dedicated Search Directive**: The global search filter recognizes `replaygain:0`, `replaygain:0.00`, `replaygain:missing`, `replaygain:none`, `replaygain:untagged`, `rg:0`, `rg:missing`, and `replaygain` to instantly isolate tracks without valid loudness tags in the library.
- **Song Info Modal Integration**: `SongInfoModal` highlights unanalyzed or `0.00 dB` tags with status badges and provides inline single-track calibration via `scanTrackReplayGain` as well as a one-click shortcut to search untagged tracks in the library.

### 7.2 BPM & Key Analysis (`src-tauri/crates/prism_core/src/audio_analysis.rs`)
- Fast Fourier Transform (FFT) and peak tracking to estimate musical key (Camelot / standard notation) and BPM, seeking past the intro and resampling in 4096-frame chunks to keep per-thread memory minimal.
- Supports background multi-threaded batch scanning (`analyze_library_batch_turbo`) on the global throttled Rayon pool.

---

## 8. Peer-to-Peer (P2P) LAN Synchronization Subsystem

Prism features a native LAN peer-to-peer synchronization engine enabling bi-directional pairing with the **Prism Android** companion mobile application.

```
┌──────────────────────────────────────┐             ┌────────────────────────────────────────┐
│            PRISM WINDOWS             │             │             PRISM ANDROID              │
│  - Tokio WebSocket Server (:9876)    │  WebSocket  │  - OkHttp WebSocket Client             │
│  - mDNS Beacon (_prism-sync._tcp)    │ ◄─────────► │  - NsdManager / QR Code Scanner        │
│  - Bi-directional State Sync         │  (LAN/WiFi) │  - Remote Controller                   │
│  - Listening History (SQLite)        │             │  - Listening History (SQLite)          │
└──────────────────────────────────────┘             └────────────────────────────────────────┘
```

### 8.1 Rust Server & Discovery (`src-tauri/crates/prism_core/src/sync/mod.rs` & `discovery.rs`)
- **WebSocket Listener**:
  - Bound on `0.0.0.0:9876` (`ws://<ip>:9876/prism-sync`, with fallback listener on `8765`) with a dedicated multi-threaded Tokio runtime and resilient accept loop (`TCP_NODELAY`, surviving transient sleep/wake socket errors without terminating the listener).
  - Authenticates connections via the `X-Prism-Auth-Token` HTTP header, `?token=` query parameter, or immediate `handshake_req` with `clientToken` against the local cryptographic 32-character pairing secret using constant-time comparison and pruned per-IP brute-force rate limiting. Includes a pre-auth handshake grace window so header-authenticated clients can supply `statsOnly` / `deviceId` before `state_sync` is requested.
  - Enforces `AUTH_READ_TIMEOUT` (12s), `WS_WRITE_TIMEOUT` (5s), and `HEARTBEAT_PING_INTERVAL` (4s) to evict half-open TCP sockets cleanly; evicts older sockets sharing the same `deviceId` on reconnect; gates `broadcast_tx` frames on `is_authenticated`; tracks authenticated sessions accurately; handles `RecvError::Lagged` without dropping connections; terminates active sessions cleanly on unpair/token-rotation via `session_generation`; and offloads `StatsSync` / `FileChunk` / `send_p2p_file` I/O to `spawn_blocking`.
  - Encrypts post-handshake payload frames with a SHA-256 CTR stream cipher keyed by the pairing token.
- **Persistent Identity, Stats-Only Mode & State Enforcement**:
  - Persists a stable UUID v4 `deviceId` (`p2p_device_id.txt`) and `localStatsOnly` preference (`p2p_stats_only.txt`) under `APPDATA\com.prism.musicplayer\`.
  - Tracks per-connection and aggregated `peerStatsOnly` state (`sync_mode_update` / `sync_mode_query` and optional `statsOnly` / `deviceId` handshake fields) and enforces `effectiveStatsOnly = localStatsOnly || peerStatsOnly`, suppressing outbound/inbound `state_sync`, `queue_sync`, `command`, `swap_device`, and `routing_sync` frames while keeping connections and `stats_sync` active.
- **mDNS, UDP LAN Discovery (`45872`) & Sleep/Wake Watchdog (`discovery.rs`)**:
  - Registers `_prism._tcp.local.` (for Android `NsdManager`) and `_prism-sync._tcp.local.` with `.enable_addr_auto()` and non-virtual LAN IPv4 selection (`select_lan_ipv4_candidates`), publishing TXT records (`deviceId`, `deviceName`, `name`, `port`, `platform`, `version`; never broadcasting the pairing token).
  - Runs a lightweight UDP broadcast responder & active probe on port `45872` (`prism-discover-v1`) alongside mDNS browsing, exposed via `discover_p2p_peers` and `resolve_p2p_peer`.
  - Runs `run_network_and_sleep_watchdog` to detect wall-clock sleep/wake jumps, DHCP/NIC IPv4 changes, and `mdns-sd` daemon failures, automatically re-registering mDNS advertisements and emitting `p2p-network-changed` / `p2p-sync-mode-update`.
- **SQLite Stats Sync (`listening_stats.db`)**:
  - Uses WAL mode with `idx_listening_played_at` and `idx_listening_dedup` unique index, inserting companion listening events idempotently inside a single transaction (`insert_synced_events`).
  - Broadcasts local play events to paired companions on request.

### 8.2 Frontend Bridge & Framing Protocol (`src/utils/p2pSync.ts` & `src/utils/remoteP2pClient.ts`)
- **Stats-Only Sync Mode (`effectiveStatsOnly`)**:
  - Persists `statsOnlySync` (default `false`) and tracks `peerStatsOnlySync` in `usePlayerStore`. Uses `computeEffectiveStatsOnly`, `getSyncModeStatusMessage`, `shouldSuppressFrameInStatsOnly`, and `setP2pStatsOnlySync` / `sync_mode_query` to keep playback sharing off whenever either side enables Stats-Only Sync, displaying `"Peer has Stats-Only Sync enabled"` if the user disables local Stats-Only while the companion still has it on.
  - Hides companion routing, device badges, and remote playback controls across `Header.tsx`, `AudioDeviceModal.tsx`, `CompanionPairingModal.tsx`, `CompanionSyncSection.tsx`, `useAudioPlayback.ts`, and `App.tsx` whenever `effectiveStatsOnly` is active, while keeping listening stats synchronization operational.
- **State Sync (`state_sync`)**:
  - Short-circuits when `p2pConnectedClients <= 0` or `isEffectiveStatsOnlyState(...)` is true; otherwise automatically serializes and debounces desktop playback state (`currentTrack`, `isPlaying`, `positionMs`, `durationMs`, `volume`, `repeatMode`, `isShuffled`, and `queue`) to companions.
- **Remote Commands (`command`)**:
  - Ignores incoming playback/queue/volume/routing commands when `effectiveStatsOnly` is active; otherwise executes (`PLAY`, `PAUSE`, `TOGGLE_PLAY_PAUSE`, `SEEK`, `SKIP_NEXT`, `SKIP_PREVIOUS`, `SET_VOLUME`, `TOGGLE_SHUFFLE`, `SET_REPEAT`).
- **Device Hand-off (`swap_device` & `routing_sync`)**:
  - Ignored/suppressed in Stats-Only Sync; otherwise transfers audio output between desktop and companion seamlessly.
- **Resilient Remote Client (`remoteP2pClient.ts`) & Saved Hosts (`p2pSavedHosts`)**:
  - Persists paired remote host entries (`deviceId`, `host`, `port`, `token`, `deviceName`), re-resolves stale/changed DHCP IPs by `deviceId` via `resolve_p2p_peer` (mDNS + UDP `45872`), monitors heartbeat timeouts, and reconnects automatically with bounded backoff.
- **Disconnection & Unpairing Lifecycle (`disconnect`, `unpair_p2p_device`)**:
  - Bi-directional `disconnect` frame terminates WebSocket sessions cleanly and decrements client count to 0 immediately upon client or desktop cutoff.
  - `unpair_p2p_device` Tauri command severs companion connection, emits disconnect frames, and resets paired client state.
- **Per-Device Volume Persistence**:
  - Remembers volume levels per output endpoint name (`deviceVolumes`), enabled by default with toggle in `AudioSettingsSection`.
- **QR Code Pairing Modal (`src/components/CompanionPairingModal.tsx`)**:
  - Generates SVG QR code encoding `prism://pair?host=<ip>&port=9876&token=<token>&name=<name>&deviceId=<uuid>`.
  - Provides direct pairing code fallback string (`<ip>:9876:<token>`), LAN peer scanning (`discover_p2p_peers`), `Stats-Only Sync` toggle, token rotation, manual stats sync, and quick output target handoff.
- **Header & Dedicated Sync View Integration**:
  - Header companion badge indicates live connected companion count (hidden when `effectiveStatsOnly` is active and not actively hosting another non-stats-only peer) and navigates/opens pairing controls with 1 click.
  - `CompanionSyncView` (`activeTab: 'sync'`) provides the dedicated Companion Sync screen alongside `SettingsView.tsx`'s `CompanionSyncSection` for pairing, Stats-Only Sync toggle, LAN discovery, server status, and diagnostics.

---

## 9. Chat DJ, Curated Tags, Pluggable Brains & `prism_mcp`

### 9.1 Portable Curated Tags & FTS5 (`prism_core::library_db`)
- **`track_curated_tags`**: Rescan-safe sidecar table keyed by portable `NFC artist|title|round_2s(duration_secs)` computed from original `tracks` columns, with `bucket ± 2s` fallback lookup for VBR jitter. Stores controlled `genres`, `moods`, `activities`, `language`, `vocal_type`, `track_version`, `aliases`, `energy` (`1..=10`), optional non-LLM `corrected_bpm`/`corrected_key`, English `vibe_summary`, `confidence`, and `source` (`user_edited` rows are never overwritten unless `force = true`).
- **Incremental FTS5 (`tracks_fts` + `tracks_fts_map`)**: `unicode61 remove_diacritics 2` virtual table updated O(1) by rowid during batch upserts and rebuilt with `bucket ± 2s` tag joins on library rescans.
- **Atomic Backup & Keyset Pagination**: Writes `curated_tags_backup.json` atomically once per batch when rows change. `build_compact_curation_page` uses keyset pagination (`after_track_key`), computes `integrated_lufs = -18.0 - replay_gain_db`, derives `script_hint`, and strips lyrics, art, file paths, and nulls.
- **Tauri Commands (`src-tauri/src/commands/library.rs`)**: `export_tracks_for_curation`, `import_curated_tags`, `get_curation_stats`.

### 9.2 DJ Engine & Tiered Pluggable Brains
- **Rules & Engine (`prism_core::dj_engine`)**: Embeds `assets/dj_rules.json` (verified by `assets/dj_golden_tests.json`). Supports `parse_natural_prompt`, multi-turn `refine_query` (append, subtract, replace, duration, save), sanitized double-quoted FTS5 `MATCH`, ReplayGain inversion (`max_lufs_db: -15.0` → `replay_gain_db >= -3.0`), Camelot wheel adjacency + `±15%` BPM, auto-exclude `live`/`sped-up` on sleep/focus queries, duplicate-recording dedup, and graceful constraint relaxation (`relaxed_filters`).
- **Local AI (`prism_core::local_ai`)**: Loopback-only (`127.0.0.1` / `localhost` / `[::1]`) auto-probe for Ollama (`:11434`), LM Studio (`:1234`), llama.cpp (`:8080`), Jan (`:1337`), and optional custom URL. Sends only the user message, previous `DjQuery`, and controlled tag vocabulary with flat `json_schema` output, `enable_thinking: false`, fence/`<think>` stripping, strict validation/clamping, single retry, and Rules fallback.
- **Smart Match ONNX (`prism_core::semantic_index`)**: Uses `ort` (`load-dynamic`) with `ort::init_from(&dylib_path)` and hardcoded SHA-256 verification before loading model files, plus a pure-Rust WordPiece tokenizer. Embeds semantic prose only (never raw numbers) into `track_embeddings(track_key, model_id, vector_blob)` and gracefully defers `onnxruntime.dll` deletion on Windows sharing violations.
- **Tiered Routing (`src-tauri/src/commands/dj.rs`)**: `dj_chat_turn` routes Tier 0 Rules short-circuit → Tier 1 Local AI → Tier 2 Smart Match rerank → Tier 3 Rules fallback. Also exposes `dj_requery`, `detect_local_ai_servers`, `get_smart_match_status`, `delete_smart_match_model`, and `rebuild_smart_match_index`.

### 9.3 Frontend Chat UI & Settings
- **`ChatView.tsx` (`src/components/chat/`)**: Added `'chat'` tab to `ActiveTab` and `SidebarNav.tsx`. Renders active brain badge, removable filter chips (`dj_requery`), track list with BPM/Key/LUFS pills, `[Play]` with in-memory `previousQueueSnapshot` + MUI `Snackbar` Undo, `[Queue]`, `[Save as playlist]`, and quick follow-up chips. `chatHistory` is kept in-memory only to protect `localStorage`'s ~5 MB quota.
- **`ChatSettingsSection.tsx` (`src/components/settings/`)**: Brain selector, Local AI auto-detect, Smart Match status/controls, curation stats & JSON backup/import, and a one-click copyable MCP-only external AI tagging prompt enforcing `25–40` track batches, `force: false`, verbatim `track_key`, and zero file/shell/`sqlite3` access.

### 9.4 Loopback Bridge (`127.0.0.1:9877`) & `prism_mcp`
- **Loopback Bridge (`prism_core::sync::bridge`)**: Completely isolated from the `:9876` LAN sync server. Binds strictly to `127.0.0.1:9877` (`PRISM_BRIDGE_PORT`), uses a dedicated `%APPDATA%\com.prism.musicplayer\bridge_token` authenticated via `X-Prism-Auth-Token` header (never query param), validates `Origin`, and uses UUID-keyed `oneshot::Sender` RPC with a 3-second timeout.
- **MCP Server (`src-tauri/crates/prism_mcp`)**: `rmcp` stdio server with all logs on `stderr` and runtime discovery via `PRISM_DATA_DIR`, `PRISM_BRIDGE_PORT`, and `PRISM_AUTH_TOKEN`. Exposes 11 tools in full mode (`prism_search_library`, `prism_get_library_taxonomy`, `prism_get_uncurated_tracks` hard-capped at `40`, `prism_upsert_track_tags`, `prism_get_listening_stats`, `prism_list_playlists`, `prism_get_playlist_tracks`, `prism_get_playback_state`, `prism_queue_tracks`, `prism_create_playlist`, `prism_control_playback`) and exactly the 3 curation tools under `--mode curate`. Skill rules live in `.agent/skills/prism-tag-curator/SKILL.md`.

### 9.5 Deterministic Lyric Metrics (`prism_core::lyric_metrics`)
- **Streaming, low-memory scan:** `analyze_library_lyric_metrics` streams rows one-by-one from SQLite (`tracks`), dropping each raw lyrics `String` immediately after extracting metrics, and hash-gates recomputation by `(lyrics_hash, algo_version)` inside a single batch transaction.
- **Canonical hygiene parser & `TimingQuality` gate:** Parses **TTML** (`<p>/<span begin end>`, skipping `ttm:role="translation"`/`"transliteration"`), **enhanced word-synced LRC** (`<mm:ss.xx>`), **standard LRC** (multi-timestamp expansion, credit stripping, dual-script translation dedup, capped end-time estimation preserving guitar-solo gaps), and plain unsynced lyrics. Word-synced tracks unlock `held_unit_ratio` and 4s sliding `fast_section_secs`; suspect/missing/unsynced tracks store `NULL` timing fields (never `0.0`, never assuming missing = instrumental/clean).
- **Rescan-safe table (`track_lyric_metrics`):** Keyed by portable `track_key`. Stores vocal coverage/gaps, delivery speed (`units_per_sec_median`/`p90`), structure (`repetition_ratio`, `first_hook_ratio`, `lexical_diversity_mattr`, `vocable_ratio`), multilingual script mix (`code_switch_rate`, `script_is_romanized`), and tri-state `explicit_status` (`explicit | mild | no_match | unknown`). Wired into `dj_engine.rs` (never silently relaxing `clean_only = Some(true)`) and exposed via `analyze_library_lyric_metrics` and `get_lyric_metrics_stats`.

---

## 10. Common Maintenance Workflows for AI Agents

### Adding a New Setting
1. Add property and setter to `usePlayerStore.ts` state interface.
2. If persistent, verify it is included in `partialize` within `usePlayerStore.ts`.
3. Add UI control in `src/components/SettingsView.tsx` under the matching category (`library`, `audio`, `lyrics`, `stats`, or `system`).

### Adding a New Tauri IPC Command
1. Define the command in the appropriate `src-tauri/src/commands/*.rs` file with `#[tauri::command]`.
2. Export the command in `src-tauri/src/commands/mod.rs`.
3. Register the command inside `invoke_handler![...]` in `src-tauri/src/lib.rs`.
4. Define TypeScript request/response types in `src/types/player.ts`.
5. Call via `invoke('command_name', { ... })` in frontend stores or hooks.

### Modifying Audio Engine Behavior
1. Check `src-tauri/src/audio.rs`.
2. Do **not** add blocking locks inside `cpal` audio stream callback.
3. Use atomic types (`AtomicBool`, `AtomicU64`) or bounded crossbeam channels for thread communication.
