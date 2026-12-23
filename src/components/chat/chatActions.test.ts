import { describe, expect, it } from 'vitest';
import {
  buildFollowUpSuggestions,
  computeTrackKey,
  createEmptyDjQuery,
  formatActionSummary,
  formatBrainLabel,
  formatDuration,
  formatTotalDuration,
  getFilterChips,
  mapMatchesToTracks,
  removeFilterChip,
} from './chatActions';
import type { DjTrackMatch, Track } from '../../types/player';

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 't1',
    path: '/music/song.flac',
    title: 'Ditto',
    artist: 'NewJeans',
    album: 'OMG',
    duration_secs: 185.2,
    sample_rate: 44100,
    bit_depth: 16,
    channels: 2,
    ...overrides,
  };
}

function makeMatch(overrides: Partial<DjTrackMatch> = {}): DjTrackMatch {
  return {
    track_key: 'newjeans|ditto|186',
    id: 't1',
    title: 'Ditto',
    artist: 'NewJeans',
    album: 'OMG',
    duration_secs: 185.2,
    score: 1.0,
    match_reasons: ['genre:k-pop'],
    ...overrides,
  };
}

describe('chatActions', () => {
  it('computeTrackKey matches Rust NFC + collapsed whitespace + 2s bucket format', () => {
    const nfdTitle = 'Cafe\u0301   Night';
    const key = computeTrackKey({
      artist: '  IU  ',
      title: nfdTitle,
      duration_secs: 185.2,
    });
    expect(key).toBe('iu|café night|186');
  });

  it('mapMatchesToTracks resolves by id first and falls back to track_key', () => {
    const t1 = makeTrack({ id: 'lib-1', artist: 'IU', title: 'Lilac', duration_secs: 214 });
    const t2 = makeTrack({ id: 'lib-2', artist: 'NewJeans', title: 'Ditto', duration_secs: 185.4 });
    const matches = [
      makeMatch({ id: 'lib-1', track_key: 'wrong|key|0' }),
      makeMatch({ id: 'missing-id', track_key: 'newjeans|ditto|186' }),
      makeMatch({ id: 'missing-2', track_key: 'nobody|nothing|10' }),
    ];
    const mapped = mapMatchesToTracks(matches, [t1, t2]);
    expect(mapped.map((t) => t.id)).toEqual(['lib-1', 'lib-2']);
  });

  it('getFilterChips and removeFilterChip handle positive, excluded, and range chips', () => {
    const q = {
      ...createEmptyDjQuery(),
      genres: ['k-pop'],
      exclude_genres: ['ballad'],
      moods: ['upbeat'],
      max_lufs_db: -15,
      bpm_min: 110,
      bpm_max: 135,
      fts_terms: ['rainy'],
    };

    const chips = getFilterChips(q);
    expect(chips.map((c) => c.label)).toEqual([
      'k-pop',
      'no ballad',
      'upbeat',
      '110–135 BPM',
      '≤-15 LUFS',
      '"rainy"',
    ]);

    const afterGenre = removeFilterChip(q, chips[0]);
    expect(afterGenre.genres).toEqual([]);
    expect(afterGenre.exclude_genres).toEqual(['ballad']);

    const afterBpm = removeFilterChip(afterGenre, chips[3]);
    expect(afterBpm.bpm_min).toBeNull();
    expect(afterBpm.bpm_max).toBeNull();

    const afterLufs = removeFilterChip(afterBpm, chips[4]);
    expect(afterLufs.max_lufs_db).toBeNull();
  });

  it('buildFollowUpSuggestions omits already-applied constraints and caps at 4', () => {
    const q = {
      ...createEmptyDjQuery(),
      exclude_genres: ['ballad'],
      moods: ['upbeat'],
      target_duration_mins: 20,
    };
    const suggestions = buildFollowUpSuggestions(q, 12);
    expect(suggestions).not.toContain('no ballads');
    expect(suggestions).not.toContain('more upbeat');
    expect(suggestions).not.toContain('shorter (30m)');
    expect(suggestions.length).toBeLessThanOrEqual(4);
    expect(suggestions).toContain('quiet only');
  });

  it('formatBrainLabel reflects mode and actual brain used', () => {
    expect(formatBrainLabel('auto', 'rules')).toBe('Auto · Rules');
    expect(formatBrainLabel('rules', 'rules')).toBe('Rules');
    expect(formatBrainLabel('local_ai', 'rules')).toBe('Local AI · Rules');
    expect(formatBrainLabel('auto', 'local_ai')).toBe('Auto · Local AI');
  });

  it('formatActionSummary produces readable messages for all actions', () => {
    expect(formatActionSummary({ type: 'play_now' }, 5)).toBe('Playing 5 tracks');
    expect(formatActionSummary({ type: 'set_sleep_timer', minutes: 30 }, 0)).toBe('Sleep timer set for 30 minutes');
    expect(formatActionSummary({ type: 'create_playlist', name: 'Focus' }, 1)).toBe('Created playlist "Focus" (1 track)');
    expect(formatActionSummary({ type: 'playback_control', cmd: 'pause' }, 0)).toBe('Playback command: pause');
    expect(formatActionSummary({ type: 'query_only' }, 0)).toBe('No matching tracks found');
  });

  it('formats track and total durations cleanly', () => {
    expect(formatDuration(185)).toBe('3:05');
    expect(formatTotalDuration([makeMatch({ duration_secs: 600 }), makeMatch({ duration_secs: 300 })])).toBe('15m');
    expect(formatTotalDuration([makeMatch({ duration_secs: 4500 })])).toBe('1h 15m');
  });
});
