import { beforeEach, describe, expect, it, vi } from 'vitest';

const memStore = new Map<string, string>();
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem: (key: string) => memStore.get(key) ?? null,
    setItem: (key: string, value: string) => memStore.set(key, value),
    removeItem: (key: string) => memStore.delete(key),
    clear: () => memStore.clear(),
    key: (i: number) => Array.from(memStore.keys())[i] ?? null,
    get length() {
      return memStore.size;
    },
  } as any;
}

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));

import {
  getTrackArtists,
  isAmbiguousCommaArtist,
  splitArtistString,
  trackHasArtist,
  verifyCommaArtistOnline,
} from '../utils/artistParser';
import { usePlayerStore } from '../store/usePlayerStore';
import type { Track } from '../types/player';

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 'track-1',
    path: 'C:\\Music\\song.flac',
    title: 'Sample Song',
    artist: 'Unknown Artist',
    album: 'Sample Album',
    duration_secs: 180,
    sample_rate: 44100,
    bit_depth: 16,
    channels: 2,
    ...overrides,
  };
}

describe('Multi-Artist Splitting & Comma-Artist Preservation', () => {
  beforeEach(() => {
    memStore.clear();
    invokeMock.mockReset();
    usePlayerStore.setState({
      trackArtistOverrides: {},
      artistStringOverrides: {},
      knownCommaArtists: [],
      verifiedCommaArtistsCache: {},
    });
  });

  it('splits standard comma, semicolon, spaced slash, and feat. delimiters', () => {
    expect(splitArtistString('Drake, Rihanna')).toEqual(['Drake', 'Rihanna']);
    expect(splitArtistString('Artist A; Artist B; Artist C')).toEqual([
      'Artist A',
      'Artist B',
      'Artist C',
    ]);
    expect(splitArtistString('Daft Punk / Pharrell Williams')).toEqual([
      'Daft Punk',
      'Pharrell Williams',
    ]);
    expect(splitArtistString('Kendrick Lamar feat. SZA')).toEqual(['Kendrick Lamar', 'SZA']);
    expect(splitArtistString('Flume (ft. Tove Lo)')).toEqual(['Flume', 'Tove Lo']);
  });

  it('preserves canonical comma-containing artists both standalone and in collaborations', () => {
    expect(splitArtistString('Tyler, The Creator')).toEqual(['Tyler, The Creator']);
    expect(splitArtistString('Earth, Wind & Fire')).toEqual(['Earth, Wind & Fire']);
    expect(splitArtistString('Crosby, Stills, Nash & Young')).toEqual([
      'Crosby, Stills, Nash & Young',
    ]);
    expect(splitArtistString('Black Country, New Road')).toEqual(['Black Country, New Road']);
    expect(splitArtistString('Portugal. The Man')).toEqual(['Portugal. The Man']);
    expect(splitArtistString('10,000 Maniacs')).toEqual(['10,000 Maniacs']);
    expect(splitArtistString('Sammy Davis, Jr.')).toEqual(['Sammy Davis, Jr.']);

    // Combined with other artists
    expect(splitArtistString('Tyler, The Creator, Kali Uchis')).toEqual([
      'Tyler, The Creator',
      'Kali Uchis',
    ]);
    expect(splitArtistString('Frank Ocean; Tyler, The Creator, Pharrell Williams')).toEqual([
      'Frank Ocean',
      'Tyler, The Creator',
      'Pharrell Williams',
    ]);
    expect(splitArtistString('AC/DC, Earth, Wind & Fire')).toEqual([
      'AC/DC',
      'Earth, Wind & Fire',
    ]);
  });

  it('prefers explicit multi-value metadata tags (track.artists) before string splitting', () => {
    const track = makeTrack({
      artist: 'Custom, Comma Duo, Guest',
      artists: ['Custom, Comma Duo', 'Guest'],
    });
    expect(getTrackArtists(track)).toEqual(['Custom, Comma Duo', 'Guest']);
  });

  it('handles null-separated ID3v2.4 strings cleanly', () => {
    expect(splitArtistString('Tyler, The Creator\0Kali Uchis')).toEqual([
      'Tyler, The Creator',
      'Kali Uchis',
    ]);
  });

  it('matches artists strictly without substring false positives', () => {
    const t1 = makeTrack({ id: '1', artist: 'Future Islands' });
    const t2 = makeTrack({ id: '2', artist: 'Future, Drake' });
    expect(trackHasArtist(t1, 'Future')).toBe(false);
    expect(trackHasArtist(t2, 'Future')).toBe(true);
    expect(trackHasArtist(t2, 'drake')).toBe(true);
  });

  it('persists manual artist overrides and known comma artists via Zustand store', () => {
    const track = makeTrack({ id: 't-override', artist: 'Me, Myself & Someone' });
    expect(isAmbiguousCommaArtist(track.artist)).toBe(true);

    const store = usePlayerStore.getState();
    store.addKnownCommaArtist('Me, Myself & Someone');
    expect(getTrackArtists(track, usePlayerStore.getState())).toEqual(['Me, Myself & Someone']);
    expect(isAmbiguousCommaArtist(track.artist, usePlayerStore.getState())).toBe(false);

    store.setTrackArtistOverride('t-override', ['Artist One', 'Artist Two'], track.artist);
    expect(getTrackArtists(track, usePlayerStore.getState())).toEqual(['Artist One', 'Artist Two']);

    // Another track with the same raw artist string inherits artistStringOverrides
    const siblingTrack = makeTrack({ id: 't-other', artist: 'Me, Myself & Someone' });
    expect(getTrackArtists(siblingTrack, usePlayerStore.getState())).toEqual([
      'Artist One',
      'Artist Two',
    ]);
  });

  it('verifies comma artists via public iTunes API and respects cache / offline safety', async () => {
    const originalFetch = globalThis.fetch;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        results: [{ artistName: 'Some, Band Name' }],
      }),
    });
    globalThis.fetch = fetchMock as any;

    try {
      const res = await verifyCommaArtistOnline('Some, Band Name');
      expect(res).not.toBeNull();
      expect(res?.isSingleArtist).toBe(true);
      expect(res?.canonicalName).toBe('Some, Band Name');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Cached entry prevents repeated API fetch
      const cachedRes = await verifyCommaArtistOnline('Some, Band Name', {
        'some, band name': res!,
      });
      expect(cachedRes?.isSingleArtist).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
