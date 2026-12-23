---
name: prism-tag-curator
description: Curate music library metadata (genres, moods, activities, language, vocal type, track version, aliases, energy, and English vibe summaries) strictly through Prism's MCP tools without modifying audio files or touching SQLite directly.
---

# Prism Tag Curator

Use this skill when asked to tag, curate, enrich, or classify tracks in a user's Prism Music Player library.

## Hard Safety Rules (Non-Negotiable)

1. **MCP-only curation:** Use **only** Prism's MCP tools:
   - `prism_get_library_taxonomy()` — call **once up front** to see existing canonical tags and counts.
   - `prism_get_uncurated_tracks(after_track_key, limit)` — keyset pagination (never offset).
   - `prism_upsert_track_tags(tags, force)` — always pass `force: false` unless the user explicitly asks to overwrite `user_edited` tags.
2. **Never touch files or databases directly:**
   - Do **not** read, edit, rename, move, or delete any audio file.
   - Do **not** run shell commands, Python scripts, or `sqlite3` against `%APPDATA%\com.prism.musicplayer\`.
3. **Verbatim `track_key`:** Echo each track's `track_key` **exactly** as returned by `prism_get_uncurated_tracks`. Never invent or modify keys.
4. **No LLM-guessed BPM or musical key:** Leave `corrected_bpm` and `corrected_key` omitted (`null`) unless backed by a verified deterministic measurement or API—never guess BPM or key from memory.
5. **Honest confidence:** Set `confidence: "low"` when a track is obscure, ambiguous, or has insufficient metadata to be certain. Never fabricate details.

## Batch Workflow

1. Call `prism_get_library_taxonomy()` **once** at the start to align with existing lowercase canonical genre tags.
2. Loop with keyset pagination:
   - Fetch **25–40 tracks per batch** via `prism_get_uncurated_tracks(after_track_key, limit: 30)`.
   - Stop when `tracks` is empty or `next_after_track_key` is absent.
3. For each track in the batch, produce a `CuratedTrackTags` object:
   - `track_key`: verbatim from the input track.
   - `genres`: 1–3 canonical lowercase tags (reuse taxonomy tags whenever possible).
   - `moods`: 1–3 lowercase tags from the controlled list (`upbeat`, `energetic`, `chill`, `calm`, `melancholic`, `sad`, `happy`, `nostalgic`, `romantic`, `dark`, `aggressive`, `dreamy`, `atmospheric`, `uplifting`, `groovy`, `cozy`).
   - `activities`: 0–3 lowercase tags from the controlled list (`workout`, `running`, `gaming`, `study`, `focus`, `sleep`, `relax`, `commute`, `driving`, `party`, `cooking`, `coding`, `background`).
   - `language`: anchored by `script_hint` (`"ko"`, `"ja"`, `"zh"`, `"en"`, `"es"`, `"fr"`, `"instrumental"`, `"other"`).
   - `vocal_type`: one of `"vocal" | "instrumental" | "minimal-vocals" | "spoken"`.
   - `track_version`: one of `"original" | "remix" | "live" | "acoustic" | "cover" | "ost" | "sped-up" | "slowed"`.
   - `aliases`: optional alternate names (e.g., romanized/native artist or title names like `["IU", "아이유"]`).
   - `energy`: integer `1..=10`, cross-checked against `bpm` and `integrated_lufs` (remember: higher LUFS like `-7.0` is louder than `-18.0`).
   - `vibe_summary`: **1 concise English sentence** describing mood, instrumentation, and texture for FTS5 search (`unicode61`). Do **not** include raw numbers (no BPM/LUFS numbers).
   - `confidence`: `"high" | "medium" | "low"`.
   - `source`: `"ai_batch"`.
4. Submit the batch with `prism_upsert_track_tags(tags, force: false)`.
5. Check the returned summary (`updated`, `skipped_user_edited`, `rejected_keys`, `remaining_uncurated`) and report any rejected keys before moving to the next page using `next_after_track_key`.
