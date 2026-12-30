# Prism Music Player — Feature Tour

A visual walkthrough of Prism Music Player on Windows. Back to [README](../README.md).

**Jump to:** [Library & Customization](#library--customization) • [Synced Lyrics & CJK Support](#synced-lyrics--cjk-support) • [Audio Output, Metadata & Suites](#audio-output-metadata--suites) • [Ray Curator](#ray-curator) • [Listening Stats](#listening-stats) • [Companion Sync](#companion-sync) • [Settings & Batch Scanners](#settings--batch-scanners)

---

## Library & Customization

### Main Library
Frameless desktop shell with dynamic album-art theming, a collapsible sidebar, a native virtualized track table built for large libraries, live audio quality badges (`FLAC 44.1–192 kHz / 24-bit`), and a floating playback dock.

![Main Music Library](screenshots/music-library.webp)

### Table Customization
Adjust row density (`Compact` through `Massive`), toggle artist subtitles under track titles, and show, hide, resize, or reorder any metadata and action column.

![Table Customization](screenshots/grid-customization.webp)

### Advanced Filter
Combine text search with decade chips, sample rate filters (`44.1–192 kHz`), lyric sync status, year/bitrate/BPM sliders, and curated genre, mood, activity, and language tags—then play the results or save them as a playlist.

![Advanced Filter](screenshots/advanced-filter.webp)

### Playlists
Organize custom playlists with artwork collages, drag-and-drop track ordering, sorting, and per-view column customization.

![Playlist Detail](screenshots/playlist-detail.webp)

---

## Synced Lyrics & CJK Support

Prism supports word- and syllable-level karaoke highlighting, automatic romanization, and dual-language translations across Japanese, Korean, Chinese, and Latin scripts.

### Word-Synced Korean — Romanization + English Translation
Highlights every syllable in real time with romanized lyrics on top and translated lines underneath, tinted to match the active album art.

![Word-Synced Korean Romanized with Translation](screenshots/lyrics-korean-romanized-translation.webp)

### Word-Synced Korean — Native Hangul + English Translation
Keep native script visible with word-by-word highlight and English translations underneath.

![Word-Synced Korean Native with Translation](screenshots/lyrics-korean-native-translation.webp)

### Word-Synced Chinese — Pinyin Romanization
Displays tone-marked Pinyin syllable sync alongside mixed-language English lines.

![Word-Synced Chinese Pinyin](screenshots/lyrics-chinese-pinyin-romanized.webp)

### Split & Centered Layouts
Switch between a side-by-side split view (large artwork + controls on the left, lyrics on the right) and a distraction-free centered layout with a floating bottom bar.

| Split Layout | Centered Layout |
| :---: | :---: |
| ![Split Word-Synced Lyrics](screenshots/synced-lyrics.webp) | ![Centered Word-Synced Lyrics](screenshots/lyrics-centered-word-sync.webp) |

### Prism Mini (Pop-Out Lyrics Overlay)
An always-on-top floating mini player synced to the main playback engine with album art, active lyric lines, seekbar, transport controls, and selectable glass/dark/tinted themes.

![Prism Mini Pop-Out Player](screenshots/mini-player-lyrics.webp)

---

## Audio Output, Metadata & Suites

### Live Audio Signal Path & Hi-Res Output
Inspect the exact source format (`kHz`, bit depth, channels) alongside the live WASAPI output stream, see when resampling occurs, switch DACs/outputs on the fly (up to `192 kHz` Hi-Res), and route audio between your PC and companion phone.

![Audio Output Signal Path](screenshots/audio-output-signal-path.webp)

### Track Metadata & Info
View file specs, musical key, BPM, ReplayGain status, per-track gapless overrides, file path, and listening history for any song—with one-click loudness scanning.

![Track Metadata and Info](screenshots/track-metadata-info.webp)

### Linked Song Suites
Chain multi-part tracks (such as concept album movements or seamless intros) into a single gapless sequence that stays together even when shuffling.

![Linked Song Suite](screenshots/linked-song-suite.webp)

### Sleep Timer
Stop playback automatically after a set number of minutes or tracks using a draggable slider with snap stops, or tap the readout to type any custom value.

| By Time | By Track Count |
| :---: | :---: |
| ![Sleep Timer Minutes](screenshots/sleep-timer-minutes.webp) | ![Sleep Timer Tracks](screenshots/sleep-timer-tracks.webp) |

---

## Ray Curator

Describe a mood, activity, or rule set in plain language. Ray filters your local library using tags, BPM, musical key, lyric metrics, and optional offline semantic search—then lets you refine results with one-click chips or save them as a playlist.

| Prompt & Quick Suggestions | Curated Results & Refinements |
| :---: | :---: |
| ![Ray Curator Prompt](screenshots/ray-curator-prompt.webp) | ![Ray Curator Results](screenshots/ray-curator-results.webp) |

---

## Listening Stats

All analytics stay strictly local in SQLite, with an anonymize toggle for sharing screenshots.

### Listening Dashboard
Track total hours, daily averages, library reach, streaks, 24-hour listening clocks, a 52-week activity heatmap, listening history trends, day-of-week rhythm, and top genres across selectable time ranges (`Today` to `All Time`).

![Listening Stats Dashboard](screenshots/stats-dashboard.webp)

### Leaderboards
Rank your top tracks, artists, and albums by listening time or play count.

![Listening Stats Leaderboards](screenshots/stats-leaderboards.webp)

---

## Companion Sync

Pair with [Prism Android](https://github.com/secondjb/Prism-Android-Music-Player) over local Wi-Fi (QR code or manual pairing code) or USB cable (1-click ADB reverse) for remote control, playback handoff, multi-room audio routing, and listening stats sync.

![Companion Sync QR Pairing](screenshots/companion-sync-qr.webp)

---

## Settings & Batch Scanners

### Library Management & EBU R128 ReplayGain Scanner
Monitor tag health (Genre, Year, Key & BPM, ReplayGain coverage), manage watched folders, detect BPM/key in parallel, and scan untagged tracks for EBU R128 loudness normalization.

![Library Settings and ReplayGain Scanner](screenshots/settings-library-replaygain.webp)

### Word-Synced Lyrics & Translation Finder
Batch-scan your library for word-synced lyrics and translations with configurable provider fallback strategies (`Apple Music + Fallback`, `Fast Cascade`), rate-limit circle-back retries, and parallel workers (`2x`–`12x`).

![Word-Synced Lyrics and Translation Finder](screenshots/lyrics-finder-settings.webp)
