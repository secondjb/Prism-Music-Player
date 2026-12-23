# Technical Overview & Engineering Notes

How Prism Desktop works under the hood, why key choices were made, and the major improvements implemented along the way. *(For AI-agent/contributor file maps, see [ARCHITECTURE.md](ARCHITECTURE.md).)*

---

## Architecture

Prism splits responsibilities strictly: **all audio, DSP, storage, and networking run in native Rust**, while **React 19 handles UI inside Tauri v2's WebView2**.

```text
React 19 Frontend (RevoGrid, Zustand, Adaptive OKLCH Theming)
        │  Tauri v2 IPC + Lock-Free Atomic Position Reads
        ▼
Rust Native Core (src-tauri/)
  ├── Audio Engine: Symphonia decode -> bounded ring buffer -> CPAL/WASAPI output
  ├── DSP & Loudness: EBU R128 (ebur128), Rubato sinc resampler, Stratum-DSP + RustFFT
  ├── Persistence: SQLite WAL (library.db, playback_state.db, listening_stats.db)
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
- **Artwork stays out of the DB:** Cover art is resolved on demand from tags or folder art (`cover.jpg`, `folder.png`), cached as disk JPEG thumbnails (`art_thumbs/`) plus a 32-entry in-memory LRU.
- **SQLite WAL:** Separates `library.db`, `playback_state.db`, and `listening_stats.db`. Romanization caches and 6-stop album palettes are persisted so repeated loads avoid recomputation.
- **Virtualized grid:** `@revolist/react-datagrid` renders only visible rows so 50,000+ track libraries stay responsive.

### Lyrics Engine & Pop-Out Overlay
- **Multi-provider cascade:** Queries local tags/sidecars first, then Unison, NetEase, LRCLIB, and SyncLRC with rate-limit retries and direct `SYNCEDLYRICS` tag embedding.
- **Syllable sync & interludes:** Supports LRC/TTML word-level timing, 8 animation modes, 2-phase instrumental indicators (notes → 3-2-1 countdown), translations, and CJK romanization.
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
| **Playback CPU/jank** | React re-renders competing with progress polling and lyrics animation | Isolated `TrackProgressBar` and direct `requestAnimationFrame` DOM updates backed by atomic Rust position state. |
| **RAM & startup** | Embedded cover art bloating serialized library state | Stripped artwork from library JSON/DB; added disk thumbnails and a bounded LRU cache. |
| **Color extraction** | Stale async art reads overwriting the active track's palette; poor contrast | Switched to OKLCH perceptual scoring with race guards and persistent 6-stop album palettes. |
| **Gapless EOF** | Short tails cutting off right before track transitions | Drained the EOF ring buffer and synchronized next-track state immediately after `play_audio`. |
| **Search & Curator** | Broad prompts returning noisy matches | Added weighted title/artist/album/lyric ranking, AND/OR match toggles, and streaming lyric metrics. |
| **Build times** | Slow clean/incremental Rust builds | Enabled `sccache` + `rust-lld` locally and `sccache-action` in CI (see [docs/dev/BUILD_BENCHMARKS.md](dev/BUILD_BENCHMARKS.md)). |

## Tech Stack

- **Frontend:** React 19, TypeScript 5.8, Vite 7, Tailwind CSS v4, Zustand 5, RevoGrid, Framer Motion, Chart.js
- **Backend:** Tauri v2, Rust, `cpal`, `symphonia`, `rubato`, `ebur128`, `stratum-dsp`, `rustfft`, `metaflac`, `lofty`, `rusqlite`, `rayon`, `tokio`, `souvlaki`
