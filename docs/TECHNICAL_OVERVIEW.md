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
- **SQLite WAL:** Separates `library.db`, `playback_state.db`, and `listening_history.db`. Compact CJK romanization overlays (`CompactRomanizationV1`) and 6-stop album palettes are persisted so repeated loads avoid recomputation.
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
- **OS & Display:** Windows 11 Home (Build 26300), *4K display (verified during live run)*
- **Library Size:** *Pending live inspection of `library.db`*
- **Active Features:** *Pending live inspection of persisted settings (ReplayGain, CJK romanization/translation, Companion Sync server, ambient art backdrop)*

### Live Runtime Measurements (Full Process Tree: Rust + WebView2)

| State | Private RAM (Actual)¹ | Total Working Set² | Avg CPU | Avg GPU |
| :--- | :---: | :---: | :---: | :---: |
| **Background / Minimized (Playing)** | *Pending live v1.0.0 run* | *Pending* | *Pending* | *Pending* |
| **Foreground — Library (Playing)** | *Pending live v1.0.0 run* | *Pending* | *Pending* | *Pending* |
| **Foreground — Word-Synced Lyrics (Playing)** | *Pending live v1.0.0 run* | *Pending* | *Pending* | *Pending* |

<sub>¹ **Private Working Set:** Memory exclusively used by Prism's Rust backend and WebView2 processes (matches Task Manager's Memory column).<br>² **Total Working Set:** Includes shared OS libraries and Edge WebView2 system DLLs mapped across processes.</sub>

### Disk & Storage Footprint

| Store / Cache | Size | Notes |
| :--- | :---: | :--- |
| `library.db` | *Pending* | Track metadata, tags, palettes, compact romanization cache |
| `listening_history.db` | *Pending* | Local SQLite play logs & stats |
| `art_thumbs/` | *Pending* | On-demand resized JPEG cover art thumbnails |
| Total AppData (`Roaming` + `Local` incl. WebView2) | *Pending* | Includes WebView2 runtime cache |

### Reproducible Benchmark Protocol

Anyone can reproduce these measurements on Windows using [`scripts/benchmark-prism.ps1`](../scripts/benchmark-prism.ps1). It discovers `prism-music-player.exe` plus every child `msedgewebview2.exe` process, samples Private Working Set RAM, normalized CPU %, and GPU Engine utilization over a 15-second steady-state window, and reports AppData disk usage:

```powershell
# 1. Start the installed/built Prism release binary and play a track.
# 2. Run one command per state (15 samples @ 1s interval):
.\scripts\benchmark-prism.ps1 -Label "Background / Minimized (Playing)" -Samples 15
.\scripts\benchmark-prism.ps1 -Label "Foreground - Library (Playing)" -Samples 15
.\scripts\benchmark-prism.ps1 -Label "Foreground - Word-Synced Lyrics (Playing)" -Samples 15
```

---

## Tech Stack

- **Frontend:** React 19, TypeScript 5.8, Vite 7, Tailwind CSS v4, `@base-ui/react`, Zustand 5, Lucide icons, native virtualized tables/grids, pure-SVG stats
- **Backend:** Tauri v2, Rust, `cpal`, `symphonia`, `rubato`, `ebur128`, `stratum-dsp`, `rustfft`, `metaflac`, `lofty`, `rusqlite`, `rayon`, `tokio`, `souvlaki`
