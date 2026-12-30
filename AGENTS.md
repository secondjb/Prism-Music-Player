# Prism Music Player — Agent Quick Guide & Guidelines

> **Notice for AI Agents**: Always consult this guide before locating files or modifying code.
> When you introduce, remove, or modify core pipelines, components, or store states, you **must update** `docs/ARCHITECTURE.md` (and this file if paths changed) before concluding your task.

---

## 🗺️ Codebase Map & Key Touchpoints

### 1. Frontend (`/src`) — React 18 + Vite + Tailwind + Zustand
* **Main Entry & Root Routing**:
  * [`src/App.tsx`](src/App.tsx): Root view router (`activeTab`), lazy component loading, ambient album-art background glow, global keyboard shortcuts, and startup hydration (`initLoad`).
  * [`src/main.tsx`](src/main.tsx): React root mount point, global CSS.
  * [`src/App.css`](src/App.css): Custom CSS variables, glassmorphism themes, dynamic gradients.
* **Global State & Audio Hook**:
  * [`src/store/usePlayerStore.ts`](src/store/usePlayerStore.ts): Primary Zustand store (library tracks, queue, playback state, settings, ReplayGain mode, sorting state, lyrics configs). Uses `zustand/middleware/persist` with selective partialization.
  * [`src/hooks/useAudioPlayback.ts`](src/hooks/useAudioPlayback.ts): Centralized playback loop. Synchronizes store state with Rust audio engine, polls position, handles MediaSession / Windows SMTC, auto-advances tracks, and handles crossfading.
  * [`src/types/player.ts`](src/types/player.ts): Core TypeScript interfaces (`Track`, `AudioDeviceInfo`, `AudioAnalysisResult`, `LibraryChunkResponse`).
* **Grids & Library Views**:
  * [`src/components/TrackTableView.tsx`](src/components/TrackTableView.tsx): Zero-dependency native React fixed-height virtualized table with `ResizeObserver` live window reflow, pointer-capture column resizing, drag-and-drop column reordering, row drag-to-playlist, sorting persistence, and multi-selection (`BatchActionPill`).
  * [`src/components/AlbumGrid.tsx`](src/components/AlbumGrid.tsx) & [`AlbumView.tsx`](src/components/AlbumView.tsx): Album card grid and album detail drilldown.
  * [`src/components/ArtistsGrid.tsx`](src/components/ArtistsGrid.tsx) & [`ArtistView.tsx`](src/components/ArtistView.tsx): Artist list and artist discography.
  * [`src/components/PlaylistView.tsx`](src/components/PlaylistView.tsx): Custom user playlists and track reordering.
* **Lyrics System**:
  * [`src/components/LyricsView.tsx`](src/components/LyricsView.tsx): Fullscreen & dedicated lyrics view page. Manages active line scroll, layout switching, romanization, and background effects.
  * [`src/components/lyrics/`](src/components/lyrics/): Modular lyrics components (`LyricLineRow.tsx`, `LyricsSplitLayout.tsx`, `LyricsCenteredLayout.tsx`, `LyricsHeader.tsx`, `LyricsSeekbar.tsx`, `LyricsSettingsModal.tsx`).
  * [`src/utils/lyricsParser.ts`](src/utils/lyricsParser.ts): Parses standard LRC, enhanced word-level LRC (`<mm:ss.xx>`), syllable timings, and translations.
  * [`src/utils/lrclibFetcher.ts`](src/utils/lrclibFetcher.ts): LRCLIB API client for online synced/plain lyrics retrieval.
  * [`src/utils/japaneseRomanizer.ts`](src/utils/japaneseRomanizer.ts) & [`src/workers/romanizer.worker.ts`](src/workers/romanizer.worker.ts): Compact overlay (`CompactRomanizationV1`) SQLite-cached romanization coordinator and ephemeral self-destructing Web Worker for Japanese / Korean / Chinese lyrics.
* **Settings & Stats**:
  * [`src/components/SettingsView.tsx`](src/components/SettingsView.tsx): Categorized settings (Library, Audio, Lyrics Typography & Background, Stats, System Reset) built with `src/components/ui` primitives and Tailwind CSS v4.
  * [`src/components/StatsView.tsx`](src/components/StatsView.tsx): Listening analytics, top artists/albums, play count charts.
  * [`src/utils/stats.ts`](src/utils/stats.ts): IPC calls to Rust SQLite stats database.
* **P2P Companion Sync & Multi-Device Protocol**:
  * [`src/components/CompanionPairingModal.tsx`](src/components/CompanionPairingModal.tsx): QR code pairing, direct token pairing, USB ADB reverse tunneling, active client management, and secret rotation.
  * [`src/utils/p2pSync.ts`](src/utils/p2pSync.ts): Client/host DTO mapping, state broadcasting, and stats sync invocation.
  * [`docs/P2P_SYNC_AND_PAIRING.md`](docs/P2P_SYNC_AND_PAIRING.md): Comprehensive reference guide for the multi-device companion protocol, `SyncFrame` schema, track selection matching, and pairing revocation.

---

### 2. Backend (`/src-tauri`) — Rust + Tauri v2
* **Entry & Tauri Setup**:
  * [`src-tauri/src/lib.rs`](src-tauri/src/lib.rs): Tauri builder, Rayon thread pool configuration, SMTC/Souvlaki media controls, Windows Taskbar thumbnail buttons, invoke handler registration.
  * [`src-tauri/src/main.rs`](src-tauri/src/main.rs): Windows executable entry point.
* **Audio Engine & CPAL**:
  * [`src-tauri/src/audio.rs`](src-tauri/src/audio.rs): The core audio playback engine. Uses `cpal` output streams, `symphonia` audio decoding (FLAC, MP3, AAC, ALAC, Opus, WAV, Vorbis), `rubato` high-quality sample-rate conversion, equal-power crossfading, gapless track preloading, and lock-free atomic position tracking (`current_position_ms`).
* **Commands & Subsystems**:
  * [`src-tauri/src/commands/playback.rs`](src-tauri/src/commands/playback.rs): Audio commands (`play_audio`, `pause_audio`, `resume_audio`, `seek_audio`, `set_volume`, `set_replay_gain`, `get_playback_position`, `set_next_track`).
  * [`src-tauri/src/commands/library.rs`](src-tauri/src/commands/library.rs): File scanning (`scan_directory`, `scan_libraries`, `refresh_libraries`), chunked library streaming (`load_library_chunk`), and JSON persistence.
  * [`src-tauri/src/metadata.rs`](src-tauri/src/metadata.rs): Reads ID3, Vorbis, MP4 tags, embedded art, unsynced lyrics, and writes embedded lyrics (`embed_lyrics`).
  * [`src-tauri/src/loudness.rs`](src-tauri/src/loudness.rs): EBU R128 ReplayGain 2.0 loudness scanning (integrated BS.1770 LUFS analysis).
  * [`src-tauri/src/audio_analysis.rs`](src-tauri/src/audio_analysis.rs): Key and BPM musical analysis engine.
  * [`src-tauri/src/stats.rs`](src-tauri/src/stats.rs): Local SQLite listening database (`listening_history.db`).
  * [`src-tauri/src/taskbar.rs`](src-tauri/src/taskbar.rs): Windows Taskbar thumbnail toolbar integration (Play/Pause, Next, Prev buttons).

---

## ⚠️ Critical Architectural Gotchas & Pitfalls

1. **Native Virtualized `TrackTableView`**:
   * `TrackTableView` uses fixed-height virtualization over `DENSITY_ROW_HEIGHTS` with `ResizeObserver` live window reflow—do not reintroduce RevoGrid or Stencil cell templates. Sorting is owned strictly by React via `sortedTracks`, and column sizing/order/visibility/density persistence lives in `useTrackTableState`.
2. **Lyrics View Rendering & Performance**:
   * Lyrics progress runs at 60 FPS. **Never** subscribe components directly to `currentTime` inside `usePlayerStore` if they render large trees. Use `requestAnimationFrame` or localized timer subscriptions (e.g. `LyricsSeekbar` or syllable highlighter memoization).
   * Always use `useShallow` when pulling multiple actions/properties from `usePlayerStore`.
3. **Rust Audio Thread Safety**:
   * The CPAL audio callback runs on a high-priority real-time audio thread. **Never** acquire blocking mutexes or allocate memory on the audio render thread. Position and seek offsets are tracked using `AtomicU64` and `AtomicBool`.
4. **Tauri IPC Command Arguments**:
   * Tauri v2 deserializes camelCase frontend args to snake_case Rust args. Double check parameter names in `src-tauri/src/commands/` when adding or altering `invoke('command_name', { ... })`.
5. **Theme Colors & Gradient Bleed**:
   * Prism dynamically derives CSS variables (`--color-stop-1` through `--color-stop-6`) from the album art using `updateLogoGradientFromImage` in `src/utils/colorExtractor.ts`. Elements using ambient art colors should refer to these CSS variables or `glass-card` styling.
6. **UI System: Tailwind CSS v4 + Owned Base UI Primitives (`src/components/ui/`)**:
   * All UI controls, dialogs, drawers, menus, tooltips, popovers, toasts, sliders, switches, checkboxes, inputs, buttons, and badges live in `src/components/ui/` (built on `@base-ui/react` + Tailwind CSS v4 + `@theme inline` `--color-accent`).
   * Do **not** re-introduce `@mui/*` or `@emotion/*`. Keep components lightweight, accessible, and aligned with Prism's dark glassmorphism aesthetic (`glass-card`, `glass-panel`, and dynamic `--color-stop-1`..`--color-stop-6` album-art CSS variables).

---

## 📋 Rule for Agents: Updating Documentation
Whenever you make changes to:
- Core audio pipelines or playback commands
- Zustand state schemas or persistence keys
- View structures or navigation tabs
- Virtualized `TrackTableView` logic or Lyrics rendering mechanics

👉 **You must update [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) to reflect the new architecture before ending your turn.**

---

## 📦 Rule for Agents: Releasing
Whenever you are asked to prepare, check, or publish a new release, you **must consult and follow** the checklist in [`docs/RELEASE_GUIDE.md`](docs/RELEASE_GUIDE.md).

---

## 🚀 Rule for Agents: Commit & Push
👉 **Whenever you edit anything to do with the Windows app, execute this exact sequence before concluding your response or task:**
In `prism-windows` (or the Windows repo root), stage, commit, and push to remote:
```bash
git add -A
git commit -m "<type>(<scope>): <imperative lowercase summary>"
git push origin master
```
All commit messages must follow **Conventional Commits 1.0.0**:
- Allowed `<type>`: `feat`, `fix`, `perf`, `refactor`, `style`, `docs`, `test`, `build`, `ci`, `chore`
- `<scope>`: short kebab-case subsystem (e.g., `ui`, `shell`, `views`, `audio`, `lyrics`, `stats`, `sync`); omit if spanning 2+ unrelated areas
- Summary: imperative mood, lowercase start, concise (≤72 chars total), no trailing period

