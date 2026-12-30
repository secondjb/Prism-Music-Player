# Technical Overview & Engineering Notes

How Prism Desktop works under the hood, why key choices were made, and real-world resource benchmarks. *(For AI-agent/contributor file maps, see [ARCHITECTURE.md](ARCHITECTURE.md).)*

---

## Architecture

Prism splits responsibilities strictly: **all audio, DSP, storage, and networking run in native Rust**, while **React 19 handles UI inside Tauri v2's WebView2**.

```text
React 19 Frontend (Native Virtualized TrackTableView, Tailwind v4 + Base UI, Zustand, OKLCH Theming)
        │  Tauri v2 IPC + Lock-Free Atomic Position Reads
        ▼
Rust Native Core (src-tauri/)
  ├── Audio Engine: Symphonia decode -> bounded ring buffer -> CPAL/WASAPI output
  ├── DSP & Loudness: EBU R128 (ebur128), Rubato sinc resampler, Stratum-DSP + RustFFT
  ├── Persistence: SQLite WAL (library.db, playback_state.db, listening_history.db)
  ├── Metadata & Art: metaflac / lofty, on-demand thumbnail cache + LRU
  ├── Curator & Search: prism_core rules, lyric_metrics, optional ONNX semantic index
  └── Companion Sync: Tokio WebSocket server, mDNS-SD, PSK stream cipher
```

## Core Subsystems

### Audio Engine & Bit-Perfect Output
- **Isolated playback thread:** Runs completely outside the WebView/UI event loop so layout work never causes dropouts.
- **Native rate matching:** Queries `cpal` device configs and opens the stream at the track's sample rate (44.1–192 kHz) when supported; otherwise resamples transparently via `rubato` (cubic sinc, 128-tap Blackman-Harris window).
- **Gapless playback:** Preloads the next decoder ahead of EOF and drains the ring buffer before swapping streams.
- **Hot-plug recovery:** Watches Windows audio endpoint changes (`IMMNotificationClient`) and migrates playback without losing position.
- **Lock-free position bus:** Stores playback position and flags in atomics (`AtomicU64`/`AtomicBool`) so 60 FPS progress bars and pop-out lyrics never contend on backend mutexes.

### Loudness & DSP Analysis
- **EBU R128 / ReplayGain 2.0:** Background scanner calculates integrated LUFS and true peak, applies real-time gain scaling ($10^{\text{dB}/20}$) with `[-1.0, 1.0]` limiting, and falls back to SQLite when audio files lack ReplayGain tags.
- **BPM & key detection:** Extracts a 15-second mono slice past the intro, downsamples >48 kHz audio to 44.1 kHz with `rubato`, and computes tempo/key with `stratum-dsp` and `rustfft` in parallel via `rayon`.

### Metadata, Caching & Large Libraries
- **Dual tag parser:** Uses `metaflac` for FLAC Vorbis comments and `lofty` for ID3, MP4/M4A, and OGG.
- **Artwork stays out of the DB:** Cover art is resolved on demand from tags or folder art (`cover.jpg`, `folder.png`), cached as disk JPEG thumbnails (`art_thumbs/`) plus a bounded in-memory LRU.
- **SQLite WAL:** Separates `library.db`, `playback_state.db`, and `listening_stats.db`. Compact CJK romanization overlays (`CompactRomanizationV1`), 6-stop album palettes, and `track_analysis_cache` (BPM/key/ReplayGain) are persisted so folder swaps and restarts avoid recomputation, while background scans auto-cancel on folder change and run at low priority.
- **Native virtualized views:** Zero-dependency fixed-height virtualized `TrackTableView`, `AlbumGrid`, and `ArtistsGrid` render only visible rows/tiles with `ResizeObserver` reflow so large libraries stay responsive with minimal DOM overhead.

### Lyrics Engine & Pop-Out Overlay
- **Multi-provider cascade:** Queries local tags/sidecars first, then Apple Music, BetterLyrics, Unison, NetEase, Kugou, LRCLIB, and SyncLRC with rate-limit circle-back retries and direct `SYNCEDLYRICS` tag embedding.
- **Syllable sync & CJK romanization:** Supports LRC/TTML word-level timing, 8 animation modes, 2-phase instrumental indicators, translations, and an ephemeral self-destructing Web Worker for Japanese/Korean/Chinese romanization that frees dictionary memory immediately after caching.
- **Pop-out mini player:** Always-on-top frameless window synced via `BroadcastChannel` and atomic Rust position polling.

### Ray Curator, Lyric Metrics & Smart Match
- **Tiered local-first design:** Combines deterministic metadata/rule matching, streaming TTML/eLRC `lyric_metrics` analysis, and optional offline ONNX embeddings (`all-MiniLM-L6-v2` INT8, ~33 MB) with pinned SHA-256 verification.
- **Multi-genre & tempo awareness:** Handles intersecting multi-genre prompts and double-time BPM estimation on slow tracks.
- **Local-only privacy:** No cloud LLM calls required; optional `127.0.0.1` loopback bridge for MCP tagging.

### P2P Companion Sync
- Discovers Prism Android via mDNS (`_prism._tcp` / `_prism-sync._tcp`), supports QR/code pairing and 1-click USB ADB reverse tunneling, and encrypts frames with a 32-char PSK cipher.
- Full protocol details: [P2P_SYNC_AND_PAIRING.md](P2P_SYNC_AND_PAIRING.md).

## Key Improvements & Methodology

| Area | Problem | Fix / Methodology |
| :--- | :--- | :--- |
| **UI & bundle weight** | MUI, Emotion, RevoGrid, and Framer Motion bloated JS bundle size and runtime layout cost | Replaced with owned `@base-ui/react` + Tailwind CSS v4 primitives, native virtualized `TrackTableView`, pure-SVG stats visualizations, and native CSS/WAAPI transitions. |
| **Playback CPU/jank** | React re-renders competing with progress polling and lyrics animation | Isolated `TrackProgressBar` and direct `requestAnimationFrame` DOM updates backed by atomic Rust position state. |
| **RAM & CJK worker** | Embedded cover art and long-lived Kuromoji dictionaries inflating memory | Stripped artwork from DB, bounded thumbnail LRU, and isolated CJK romanization in an ephemeral self-destructing worker backed by compact SQLite overlays. |
| **Color extraction** | Stale async art reads overwriting the active track's palette; poor contrast | Switched to OKLCH perceptual scoring with race guards and persistent 6-stop album palettes. |
| **Gapless EOF** | Short tails cutting off right before track transitions | Drained the EOF ring buffer and synchronized next-track state immediately after `play_audio`. |
| **Build times** | Slow clean/incremental Rust builds | Enabled `sccache` + `rust-lld` locally and `sccache-action` in CI (see [docs/dev/BUILD_BENCHMARKS.md](dev/BUILD_BENCHMARKS.md)). |

---

## Benchmarks & Resource Footprint

> **Context & Preface:** Resource usage scales with library size, display resolution, and active visual/network features. All measurements below were captured on a real local library using the `v1.0.0` Windows release build.

### Test Environment & Active Configuration
- **Hardware:** AMD Ryzen 7 7800X3D (8C/16T), NVIDIA GeForce RTX 4070, 32 GB RAM
- **OS & Display:** Windows 11 Home (Build 26300), 4K display (3840×2160 at 150% Windows scaling / 2560×1440 logical)
- **Library Size:** 1,074 tracks (41.6 GB, 62.0 hours) — 1,068 FLAC (99.4% lossless), 4 M4A, 2 MP3; 179 Hi-Res tracks (88.2–192 kHz); 1,074 tracks in the active queue; 9,564 logged listening events
- **Active Features:** 100% ReplayGain loudness normalization, offline ONNX Smart Match embeddings (1,047 tracks indexed), CJK romanization & translation, dynamic album-art backdrop & theming, P2P Companion Sync configured

### Live Runtime Measurements (Full Process Tree: Rust + WebView2, 12 Samples Each)

| State | Private RAM (Actual)¹ | Total Working Set² | Avg CPU | Avg GPU³ |
| :--- | :---: | :---: | :---: | :---: |
| **Background / Minimized (Playing)** | **198.0 MB** *(Rust 6.8 MB + WebView2 191.2 MB)* | 505.9 MB | 0.1% | 0.0% |
| **Foreground — Library (Playing)** | **205.1 MB** *(Rust 10.0 MB + WebView2 195.1 MB)* | 516.9 MB | 0.1% | 0.9% |
| **Foreground — Word-Synced Lyrics (Playing)** | **226.8 MB** *(Rust 18.6 MB + WebView2 208.2 MB)* | 558.1 MB | 1.1% | 10.2% |

<sub>¹ **Private Working Set:** Memory exclusively used by Prism's Rust backend and WebView2 processes (matches Task Manager's Memory column).<br>² **Total Working Set:** Includes shared OS libraries and Edge WebView2 system DLLs mapped across processes.<br>³ **GPU %:** Filtered strictly to Prism's WebView2 GPU child process (`3D` compositor engine). Windows reports GPU utilization relative to the GPU's *current* idle P-state clock, so ~10% on an RTX 4070 compositing 60 FPS word-synced lyrics over a blurred ambient backdrop at 4K represents minimal real wattage/load.</sub>

### Disk & Storage Footprint

| Store / Cache | Size | Notes |
| :--- | :---: | :--- |
| Installed binary (`prism_music_player.exe`) | 11.8 MB | Native Tauri v2 + Rust executable |
| `library.db`⁴ | 23.1 MB | 1,074 tracks, tags, 1,484 palettes, 1,047 semantic embeddings, lyric metrics, analysis cache |
| `listening_stats.db` | 1.7 MB | 9,564 local SQLite listening events (+ WAL) |
| `playback_state.db` | 0.7 MB | 1,074-track active queue and playback resumption state |
| `art_thumbs/` | 23.2 MB | 3,148 on-demand resized JPEG cover art thumbnails |
| `artist_images/` | 28.8 MB | 597 cached artist portraits |
| `models/` *(optional)* | 33.4 MB | Offline ONNX `all-MiniLM-L6-v2` model for Ray Smart Match |
| `EBWebView/`⁵ | 287.1 MB | Windows Edge WebView2 runtime cache (`%LOCALAPPDATA%`) |

<sub>⁴ **Why `library.db` is 23.1 MB:** Roughly half (11.3 MB / 2,899 pages) is un-reclaimed SQLite freelist space left over from past folder swaps and re-scans prior to a `VACUUM`. Actual live data is ~11.8 MB (including 5.8 MB of embedded lyrics text across 1,074 tracks, the FTS5 full-text search index, and 1,047 semantic embedding vectors).<br>⁵ **`EBWebView/` (287.1 MB):** Standard Chromium/Edge WebView2 profile and shader/HTTP cache managed by Windows, not Prism application data.</sub>

### Reproducible Benchmark Protocol

Anyone can reproduce these measurements on Windows using [`scripts/benchmark-prism.ps1`](../scripts/benchmark-prism.ps1). It discovers the running Prism process plus every child `msedgewebview2.exe` process, samples Private Working Set RAM, Total Working Set RAM, normalized CPU %, and GPU Engine utilization across 12 steady-state samples, and reports AppData disk usage:

```powershell
# 1. Start the installed/built Prism release binary and play a track.
# 2. Run one command per state (12 samples @ 1s interval):
.\scripts\benchmark-prism.ps1 -Label "Background / Minimized (Playing)" -Samples 12
.\scripts\benchmark-prism.ps1 -Label "Foreground - Library (Playing)" -Samples 12
.\scripts\benchmark-prism.ps1 -Label "Foreground - Word-Synced Lyrics (Playing)" -Samples 12
```

---

## Tech Stack

- **Frontend:** React 19, TypeScript 5.8, Vite 7, Tailwind CSS v4, `@base-ui/react`, Zustand 5, Lucide icons, native virtualized tables/grids, pure-SVG stats
- **Backend:** Tauri v2, Rust, `cpal`, `symphonia`, `rubato`, `ebur128`, `stratum-dsp`, `rustfft`, `metaflac`, `lofty`, `rusqlite`, `rayon`, `tokio`, `souvlaki`
