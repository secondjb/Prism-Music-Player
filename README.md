# Prism Music Player

<div align="center">

[![Rust](https://img.shields.io/badge/rust-1.77%2B-orange.svg?style=flat-square&logo=rust)](https://www.rust-lang.org/)
[![Tauri](https://img.shields.io/badge/tauri-v2.0-blue.svg?style=flat-square&logo=tauri)](https://tauri.app/)
[![React](https://img.shields.io/badge/react-19-61dafb.svg?style=flat-square&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/typescript-5.8-3178c6.svg?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey.svg?style=flat-square)](#download--install)

**A fast, local desktop music player built with Tauri v2, Rust, and React 19.**

Bit-perfect playback • Gapless audio • ReplayGain • Synced lyrics • Ray Curator • Android P2P sync

</div>

---

## Download & Install

Grab the latest Windows installer or portable build from **[GitHub Releases](https://github.com/secondjb/Prism-Music-Player/releases)**.

## Features

- **Bit-perfect & gapless playback** — Native Rust audio engine (`cpal` + `symphonia`) streams FLAC, MP3, AAC, ALAC, Opus, Vorbis, WAV, and AIFF up to 192 kHz with live output device switching.
- **EBU R128 ReplayGain** — Built-in loudness scanner with real-time track/album normalization and SQLite fallback when tags aren't embedded.
- **Virtualized 50k+ track library** — RevoGrid table with custom columns, row density presets, batch multi-select, drag-to-playlist, and song linking for multi-part suites.
- **Synced lyrics & pop-out overlay** — Multi-provider cascade (embedded tags, local files, LRCLIB, NetEase, Unison, SyncLRC) with word/syllable karaoke, 8 animation styles, CJK romanization/translations, instrumental interlude indicators, lyric search, and an always-on-top mini player.
- **Ray Curator (local smart search)** — Prompt-based playlist & track filtering using metadata, BPM/key, lyric metrics, and optional offline ONNX semantic search (**[Smart Match Setup](docs/SMART_MATCH_SETUP.md)**).
- **Advanced filtering & DSP** — Filter by artist, album, genre, decade, year, format, bitrate, sample rate, BPM, and musical key.
- **P2P companion sync** — Pair with [Prism Android](https://github.com/secondjb/Prism-Android-Music-Player) over LAN (mDNS, QR code, pairing code) or USB ADB reverse for handoff, multi-room routing, and queue/playlist/stats sync.
- **Local listening stats** — Private SQLite analytics (play counts, listening time, top artists/tracks/genres) with an anonymize toggle for screenshots.
- **Adaptive theming & Windows integration** — Dynamic album-art color palettes, SMTC media keys, taskbar thumbnail controls, and sleep timer.

## Screenshots

| Library View | Table Customization |
| :---: | :---: |
| ![Main Music Library](docs/screenshots/music-library.jpg) | ![Table Customization](docs/screenshots/grid-customization.png) |

| Advanced Filter | Synced Lyrics |
| :---: | :---: |
| ![Advanced Filter](docs/screenshots/advanced-filter.png) | ![Synchronized Lyrics](docs/screenshots/synced-lyrics.png) |

| Listening Stats | Preferences |
| :---: | :---: |
| ![Listening Stats Dashboard](docs/screenshots/listening-stats.png) | ![Playback Preferences](docs/screenshots/playback-preferences.png) |

## Quick Start

1. **Add music** — Open **Settings** and point Prism at your local music folder(s).
2. **Play & organize** — Double-click any track to play. Use `Ctrl`/`Shift`-click to multi-select and drag songs into playlists or the queue.
3. **Optional setup**:
   - **Offline semantic search:** See [Smart Match Setup](docs/SMART_MATCH_SETUP.md).
   - **Pair Prism Android:** Open the Companion modal and scan the QR code from the Android app (or enter the pairing string).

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

- **[Technical Overview & Engineering Notes](docs/TECHNICAL_OVERVIEW.md)** — Architecture, audio/DSP pipeline, performance improvements, and methodology.
- **[Smart Match Setup](docs/SMART_MATCH_SETUP.md)** — Optional offline ONNX model installation for Ray Curator.
- **[P2P Sync & Pairing Protocol](docs/P2P_SYNC_AND_PAIRING.md)** — Companion transport and security details.
- **[Changelog](CHANGELOG.md)** — Release history.

*Internal/agent docs:* [ARCHITECTURE.md](docs/ARCHITECTURE.md) • [RELEASE_GUIDE.md](docs/RELEASE_GUIDE.md) • [docs/dev/](docs/dev/)

## Related

- [Prism Android Music Player](https://github.com/secondjb/Prism-Android-Music-Player) — Android companion app.
