# Prism Music Player

<div align="center">

[![Rust](https://img.shields.io/badge/rust-1.77%2B-orange.svg?style=flat-square&logo=rust)](https://www.rust-lang.org/)
[![Tauri](https://img.shields.io/badge/tauri-v2.0-blue.svg?style=flat-square&logo=tauri)](https://tauri.app/)
[![React](https://img.shields.io/badge/react-19-61dafb.svg?style=flat-square&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/typescript-5.8-3178c6.svg?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey.svg?style=flat-square)](#download--install)

**A fast, local desktop music player built with Tauri v2, Rust, and React 19.**

Bit-perfect playback • Gapless audio • ReplayGain • Word-synced CJK lyrics • Ray Curator • Android P2P sync

**[Browse the Full Feature Tour & Screenshots →](docs/FEATURES.md)**

</div>

---

## Download & Install

Grab the latest Windows installer (`.msi` / `.exe`) from **[GitHub Releases](https://github.com/secondjb/Prism-Music-Player/releases)**.

## Features

- **Bit-perfect & gapless playback** — Native Rust audio engine streams FLAC, ALAC, MP3, AAC, Opus, Vorbis, WAV, and AIFF up to 192 kHz / 24-bit with live WASAPI device switching, signal-path inspection, and EBU R128 ReplayGain normalization.
- **Built for huge libraries** — Native virtualized track table, albums/artists grids, custom columns and row densities, batch multi-select, drag-to-playlist, and gapless Linked Song Suites.
- **Word-synced lyrics & CJK support** — Karaoke syllable highlighting, 8 animation styles, Japanese/Korean/Chinese romanization and dual-language translations, a batch lyrics finder, and an always-on-top **Prism Mini** pop-out player.
- **Smart search & deep filtering** — Filter by decade, sample rate, bitrate, BPM, musical key, lyric sync status, mood, or language—or ask **Ray Curator** for a playlist in plain English ([Smart Match Setup](docs/SMART_MATCH_SETUP.md)).
- **Private local stats** — SQLite-backed listening dashboard with 24-hour clocks, a 52-week heatmap, and leaderboards (with a one-click anonymize toggle).
- **Android P2P companion sync** — Pair with [Prism Android](https://github.com/secondjb/Prism-Android-Music-Player) over local Wi-Fi (QR / pairing code) or USB for playback handoff, remote control, multi-room routing, and stats sync.
- **Adaptive design & desktop polish** — Frameless translucent shell tinted from your album art, Windows SMTC media keys, taskbar controls, and a time/track Sleep Timer.

👉 **Want to see every feature up close?** Check out the **[Full Feature Tour (22 Screenshots)](docs/FEATURES.md)**.

## Screenshots

![Main Music Library](docs/screenshots/music-library.webp)

| Word-Synced CJK Lyrics | Audio Signal Path | Advanced Filter |
| :---: | :---: | :---: |
| ![Word-Synced Korean Romanized Lyrics](docs/screenshots/lyrics-korean-romanized-translation.webp) | ![Audio Output Signal Path](docs/screenshots/audio-output-signal-path.webp) | ![Advanced Filter](docs/screenshots/advanced-filter.webp) |

| Listening Stats | Ray Curator | Companion Sync |
| :---: | :---: | :---: |
| ![Listening Stats Dashboard](docs/screenshots/stats-dashboard.webp) | ![Ray Curator Results](docs/screenshots/ray-curator-results.webp) | ![Companion Sync QR Pairing](docs/screenshots/companion-sync-qr.webp) |

> See all 22 screenshots—including **Prism Mini**, **Linked Song Suites**, **Sleep Timer**, **Pinyin & Hangul lyrics**, **Table Customization**, and **Batch Scanners**—in the **[Feature Tour](docs/FEATURES.md)**.

## Performance & Resource Usage

Measured on the `v1.0.0` Windows release build (Ryzen 7 7800X3D, RTX 4070, 32 GB RAM, Windows 11, 4K display at 150% scaling) across 12 samples per state with a **1,074-track / 41.6 GB library (99.4% FLAC, 179 Hi-Res tracks)**, 100% ReplayGain tags, offline ONNX embeddings, Companion Sync, and dynamic album-art theming enabled. Full storage breakdown and reproducible PowerShell script: **[Technical Overview → Benchmarks](docs/TECHNICAL_OVERVIEW.md#benchmarks--resource-footprint)**.

| App State | Private RAM (Actual)¹ | Total Working Set² | Avg CPU | Avg GPU³ |
| :--- | :---: | :---: | :---: | :---: |
| **Background / Minimized (Playing)** | **198.0 MB** *(Rust 6.8 MB + WebView2 191.2 MB)* | 505.9 MB | 0.1% | 0.0% |
| **Foreground — Library (Playing)** | **205.1 MB** *(Rust 10.0 MB + WebView2 195.1 MB)* | 516.9 MB | 0.1% | 0.9% |
| **Foreground — Word-Synced Lyrics** | **226.8 MB** *(Rust 18.6 MB + WebView2 208.2 MB)* | 558.1 MB | 1.1% | 10.2% |

<sub>¹ **Private Working Set:** Memory uniquely allocated by Prism (Rust + WebView2) that isn't shared with other apps — closest to what Windows Task Manager reports.<br>² **Total Working Set:** All resident pages including shared OS and Edge WebView2 system DLLs.<br>³ **GPU %:** Filtered strictly to Prism's WebView2 GPU process (`3D` compositor engine). Windows reports GPU % relative to the GPU's *current* idle clock state, so ~10% on an RTX 4070 animating 60 FPS word-synced lyrics over a blurred ambient backdrop at 4K is minimal actual load/wattage.</sub>

## Quick Start

1. **Add music** — Open **Library & Settings** and point Prism at your local music folder(s).
2. **Play & organize** — Double-click any track to play. Use `Ctrl`/`Shift`-click to multi-select and drag songs into playlists or the queue.
3. **Optional setup**:
   - **Offline semantic search:** See [Smart Match Setup](docs/SMART_MATCH_SETUP.md).
   - **Pair Prism Android:** Open **Companion Sync** and scan the QR code from the Android app (or connect over USB).

## Controls & Shortcuts

| Action | Context | Result |
| :--- | :--- | :--- |
| `Space` | Global | Play / Pause |
| `Double-click` | Track table | Play track |
| `Ctrl` / `Shift` + `Click` | Track table | Multi-select tracks |
| `Click` | Lyrics view | Seek to line |
| `Drag` | Track table / Queue | Add to playlist / reorder queue |
| `Media Keys` | OS / SMTC | Play, pause, next, previous |

## Build from Source

**Prerequisites:** Node.js 18+, Rust (stable), and platform C++ build tools (MSVC on Windows, `build-essential` + `libasound2-dev` + `libudev-dev` + `libssl-dev` on Linux, Xcode CLT on macOS).

```bash
git clone https://github.com/secondjb/Prism-Music-Player.git
cd Prism-Music-Player
npm install
npm run tauri dev      # Development
npm run tauri build    # Production bundle
```

Outputs are written to `src-tauri/target/release/bundle/`.

## Documentation

- **[Feature Tour & Screenshots](docs/FEATURES.md)** — Visual guide to every view and feature.
- **[Benchmarks & Resource Footprint](docs/TECHNICAL_OVERVIEW.md#benchmarks--resource-footprint)** — Real-world RAM, CPU, GPU, and disk measurements with the reproducible PowerShell script.
- **[Technical Overview](docs/TECHNICAL_OVERVIEW.md)** — Architecture and audio/DSP pipeline.
- **[Smart Match Setup](docs/SMART_MATCH_SETUP.md)** — Optional offline ONNX model installation for Ray Curator.
- **[P2P Sync & Pairing Protocol](docs/P2P_SYNC_AND_PAIRING.md)** — Companion transport and security details.
- **[Changelog](CHANGELOG.md)** — Release history.

*Internal/agent docs:* [ARCHITECTURE.md](docs/ARCHITECTURE.md) • [DESIGN.md](docs/DESIGN.md) • [RELEASE_GUIDE.md](docs/RELEASE_GUIDE.md) • [docs/dev/](docs/dev/)

## Related

- [Prism Android Music Player](https://github.com/secondjb/Prism-Android-Music-Player) — Android companion app.
