import { ChatBrainMode, DjAction, DjQuery, DjTrackMatch, Track } from '../../types/player';

export type DjFilterChipKind =
  | 'genre'
  | 'exclude_genre'
  | 'mood'
  | 'exclude_mood'
  | 'activity'
  | 'language'
  | 'exclude_language'
  | 'vocal_type'
  | 'exclude_version'
  | 'bpm'
  | 'energy'
  | 'max_lufs'
  | 'min_lufs'
  | 'year'
  | 'seed'
  | 'fts'
  | 'duration'
  | 'sort';

export interface DjFilterChip {
  id: string;
  kind: DjFilterChipKind;
  value: string;
  label: string;
  excluded?: boolean;
}

export function normalizeKeyPart(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function durationBucket2s(durationSecs: number): number {
  if (!Number.isFinite(durationSecs) || durationSecs <= 0) return 0;
  return Math.round(durationSecs / 2) * 2;
}

/**
 * Matches `prism_core::library_db::compute_track_key`:
 * NFC-normalized, collapsed whitespace, lowercase `artist|title|round_2s(duration_secs)`.
 */
export function computeTrackKey(track: Pick<Track, 'artist' | 'title' | 'duration_secs'>): string {
  return `${normalizeKeyPart(track.artist)}|${normalizeKeyPart(track.title)}|${durationBucket2s(track.duration_secs)}`;
}

/**
 * Maps `DjTrackMatch` entries from Rust back to full `Track` objects in the library store.
 * Prefers exact `id` match, falling back to portable `track_key`.
 */
export function mapMatchesToTracks(matches: DjTrackMatch[], allTracks: Track[]): Track[] {
  if (matches.length === 0 || allTracks.length === 0) return [];
  const byId = new Map<string, Track>();
  const byKey = new Map<string, Track>();
  for (const t of allTracks) {
    byId.set(t.id, t);
    byKey.set(computeTrackKey(t), t);
  }
  const resolved: Track[] = [];
  for (const m of matches) {
    const found = byId.get(m.id) ?? byKey.get(m.track_key);
    if (found) resolved.push(found);
  }
  return resolved;
}

export function createEmptyDjQuery(): DjQuery {
  return {
    genres: [],
    exclude_genres: [],
    moods: [],
    exclude_moods: [],
    activities: [],
    languages: [],
    exclude_languages: [],
    vocal_types: [],
    exclude_versions: [],
    bpm_min: null,
    bpm_max: null,
    energy_min: null,
    energy_max: null,
    max_lufs_db: null,
    min_lufs_db: null,
    year_min: null,
    year_max: null,
    seed_track_key: null,
    fts_terms: [],
    target_duration_mins: null,
    sort_by: null,
    limit: null,
  };
}

export function getFilterChips(query: DjQuery): DjFilterChip[] {
  const chips: DjFilterChip[] = [];

  for (const g of query.genres) {
    chips.push({ id: `genre:${g}`, kind: 'genre', value: g, label: g });
  }
  for (const g of query.exclude_genres) {
    chips.push({ id: `exclude_genre:${g}`, kind: 'exclude_genre', value: g, label: `no ${g}`, excluded: true });
  }
  for (const m of query.moods) {
    chips.push({ id: `mood:${m}`, kind: 'mood', value: m, label: m });
  }
  for (const m of query.exclude_moods) {
    chips.push({ id: `exclude_mood:${m}`, kind: 'exclude_mood', value: m, label: `no ${m}`, excluded: true });
  }
  for (const a of query.activities) {
    chips.push({ id: `activity:${a}`, kind: 'activity', value: a, label: `for ${a}` });
  }
  for (const l of query.languages) {
    chips.push({ id: `language:${l}`, kind: 'language', value: l, label: `lang: ${l}` });
  }
  for (const l of query.exclude_languages) {
    chips.push({ id: `exclude_language:${l}`, kind: 'exclude_language', value: l, label: `no ${l}`, excluded: true });
  }
  for (const v of query.vocal_types) {
    chips.push({ id: `vocal_type:${v}`, kind: 'vocal_type', value: v, label: v });
  }
  for (const v of query.exclude_versions) {
    chips.push({ id: `exclude_version:${v}`, kind: 'exclude_version', value: v, label: `no ${v}`, excluded: true });
  }
  if (query.bpm_min != null || query.bpm_max != null) {
    const label =
      query.bpm_min != null && query.bpm_max != null
        ? `${query.bpm_min}–${query.bpm_max} BPM`
        : query.bpm_min != null
          ? `≥${query.bpm_min} BPM`
          : `≤${query.bpm_max} BPM`;
    chips.push({ id: 'bpm', kind: 'bpm', value: 'bpm', label });
  }
  if (query.energy_min != null || query.energy_max != null) {
    const label =
      query.energy_min != null && query.energy_max != null
        ? `energy ${query.energy_min}–${query.energy_max}`
        : query.energy_min != null
          ? `energy ≥${query.energy_min}`
          : `energy ≤${query.energy_max}`;
    chips.push({ id: 'energy', kind: 'energy', value: 'energy', label });
  }
  if (query.max_lufs_db != null) {
    chips.push({ id: 'max_lufs', kind: 'max_lufs', value: 'max_lufs', label: `≤${query.max_lufs_db} LUFS` });
  }
  if (query.min_lufs_db != null) {
    chips.push({ id: 'min_lufs', kind: 'min_lufs', value: 'min_lufs', label: `≥${query.min_lufs_db} LUFS` });
  }
  if (query.year_min != null || query.year_max != null) {
    const label =
      query.year_min != null && query.year_max != null
        ? `${query.year_min}–${query.year_max}`
        : query.year_min != null
          ? `≥${query.year_min}`
          : `≤${query.year_max}`;
    chips.push({ id: 'year', kind: 'year', value: 'year', label });
  }
  if (query.seed_track_key) {
    const parts = query.seed_track_key.split('|');
    const titlePart = parts.length >= 2 ? parts[1] : query.seed_track_key;
    chips.push({ id: 'seed', kind: 'seed', value: query.seed_track_key, label: `like "${titlePart}"` });
  }
  for (const term of query.fts_terms) {
    chips.push({ id: `fts:${term}`, kind: 'fts', value: term, label: `"${term}"` });
  }
  if (query.target_duration_mins != null) {
    chips.push({ id: 'duration', kind: 'duration', value: String(query.target_duration_mins), label: `~${query.target_duration_mins}m` });
  }
  if (query.sort_by) {
    chips.push({ id: 'sort', kind: 'sort', value: query.sort_by, label: `sort: ${query.sort_by}` });
  }

  return chips;
}

export function removeFilterChip(query: DjQuery, chip: DjFilterChip): DjQuery {
  switch (chip.kind) {
    case 'genre':
      return { ...query, genres: query.genres.filter((g) => g !== chip.value) };
    case 'exclude_genre':
      return { ...query, exclude_genres: query.exclude_genres.filter((g) => g !== chip.value) };
    case 'mood':
      return { ...query, moods: query.moods.filter((m) => m !== chip.value) };
    case 'exclude_mood':
      return { ...query, exclude_moods: query.exclude_moods.filter((m) => m !== chip.value) };
    case 'activity':
      return { ...query, activities: query.activities.filter((a) => a !== chip.value) };
    case 'language':
      return { ...query, languages: query.languages.filter((l) => l !== chip.value) };
    case 'exclude_language':
      return { ...query, exclude_languages: query.exclude_languages.filter((l) => l !== chip.value) };
    case 'vocal_type':
      return { ...query, vocal_types: query.vocal_types.filter((v) => v !== chip.value) };
    case 'exclude_version':
      return { ...query, exclude_versions: query.exclude_versions.filter((v) => v !== chip.value) };
    case 'bpm':
      return { ...query, bpm_min: null, bpm_max: null };
    case 'energy':
      return { ...query, energy_min: null, energy_max: null };
    case 'max_lufs':
      return { ...query, max_lufs_db: null };
    case 'min_lufs':
      return { ...query, min_lufs_db: null };
    case 'year':
      return { ...query, year_min: null, year_max: null };
    case 'seed':
      return { ...query, seed_track_key: null };
    case 'fts':
      return { ...query, fts_terms: query.fts_terms.filter((t) => t !== chip.value) };
    case 'duration':
      return { ...query, target_duration_mins: null };
    case 'sort':
      return { ...query, sort_by: null };
    default:
      return query;
  }
}

export function buildFollowUpSuggestions(query: DjQuery, totalMatched: number): string[] {
  const suggestions: string[] = [];

  if (!query.exclude_genres.includes('ballad') && !query.exclude_moods.includes('melancholic')) {
    suggestions.push('no ballads');
  }
  if (query.target_duration_mins == null || query.target_duration_mins > 30) {
    suggestions.push('shorter (30m)');
  }
  if (!query.moods.includes('upbeat') && !query.moods.includes('energetic')) {
    suggestions.push('more upbeat');
  }
  if (query.max_lufs_db == null) {
    suggestions.push('quiet only');
  }
  if (!query.vocal_types.includes('instrumental')) {
    suggestions.push('instrumental only');
  }
  if (totalMatched > 0) {
    suggestions.push('save as playlist');
  }

  return suggestions.slice(0, 4);
}

const BRAIN_DISPLAY: Record<string, string> = {
  rules: 'Rules',
  local_ai: 'Local AI',
  smart_match: 'Smart Match',
};

export function formatBrainLabel(mode: ChatBrainMode, brainUsed: string): string {
  const usedLabel = BRAIN_DISPLAY[brainUsed] ?? brainUsed;
  if (mode === 'auto') return `Auto · ${usedLabel}`;
  if (mode === brainUsed) return usedLabel;
  const modeLabel = BRAIN_DISPLAY[mode] ?? mode;
  return `${modeLabel} · ${usedLabel}`;
}

export function formatActionSummary(action: DjAction, trackCount: number): string {
  const trackLabel = `${trackCount} ${trackCount === 1 ? 'track' : 'tracks'}`;
  switch (action.type) {
    case 'play_now':
      return trackCount > 0 ? `Playing ${trackLabel}` : 'No matching tracks to play';
    case 'queue_next':
      return trackCount > 0 ? `Queued ${trackLabel} up next` : 'No matching tracks to queue';
    case 'add_to_queue':
      return trackCount > 0 ? `Added ${trackLabel} to queue` : 'No matching tracks to add';
    case 'create_playlist':
      return trackCount > 0
        ? `Created playlist "${action.name}" (${trackLabel})`
        : `No matching tracks for "${action.name}"`;
    case 'set_sleep_timer':
      return `Sleep timer set for ${action.minutes} ${action.minutes === 1 ? 'minute' : 'minutes'}`;
    case 'playback_control':
      return `Playback command: ${action.cmd}`;
    case 'query_only':
    default:
      return trackCount > 0 ? `Found ${trackLabel}` : 'No matching tracks found';
  }
}

export function formatDuration(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return '0:00';
  const total = Math.floor(secs);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function formatTotalDuration(matches: DjTrackMatch[]): string {
  const totalSecs = matches.reduce((sum, m) => sum + (Number.isFinite(m.duration_secs) ? m.duration_secs : 0), 0);
  const totalMins = Math.round(totalSecs / 60);
  if (totalMins < 60) return `${totalMins}m`;
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}
