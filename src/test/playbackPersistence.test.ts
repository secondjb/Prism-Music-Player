import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Track } from '../types/player';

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

if (typeof globalThis.window === 'undefined') {
  (globalThis as any).window = {};
}

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));

import { usePlayerStore } from '../store/usePlayerStore';
import { hydratePlaybackFromDb } from '../utils/playbackPersistence';

describe('Playback & Queue Persistence (SQLite)', () => {
  const libraryTracks: Track[] = [
    {
      id: 't1',
      title: 'Song One',
      artist: 'Artist A',
      album: 'Album X',
      duration_secs: 200,
      path: 'C:\\Music\\one.flac',
      sample_rate: 44100,
      bit_depth: 16,
      channels: 2,
    },
    {
      id: 't2',
      title: 'Song Two',
      artist: 'Artist B',
      album: 'Album Y',
      duration_secs: 180,
      path: 'C:\\Music\\two.mp3',
      sample_rate: 44100,
      bit_depth: 16,
      channels: 2,
    },
  ];

  beforeEach(() => {
    memStore.clear();
    invokeMock.mockReset();
    (globalThis.window as any).__TAURI_INTERNALS__ = {};
  });

  it('resolves SQLite queue items against savedTracks and falls back for external tracks', async () => {
    const externalTrack: Track = {
      id: 'ext-1',
      title: 'External Song',
      artist: 'Unknown',
      album: '',
      duration_secs: 95,
      path: 'D:\\Temp\\ext.wav',
      sample_rate: 48000,
      bit_depth: 24,
      channels: 2,
    };

    invokeMock.mockResolvedValueOnce({
      currentTrackId: 't2',
      currentTrackPath: 'C:\\Music\\two.mp3',
      currentTrackJson: null,
      currentIndex: 1,
      positionSecs: 74.5,
      durationSecs: 180,
      shuffleEnabled: true,
      repeatMode: 'all',
      queue: [
        { trackId: 't1', trackPath: 'C:\\Music\\one.flac', fallbackJson: null },
        { trackId: 't2', trackPath: 'C:\\Music\\two.mp3', fallbackJson: null },
        { trackId: 'ext-1', trackPath: 'D:\\Temp\\ext.wav', fallbackJson: JSON.stringify(externalTrack) },
      ],
      userQueue: [],
    });

    const restored = await hydratePlaybackFromDb(libraryTracks);
    expect(restored).not.toBeNull();
    expect(restored!.queue).toHaveLength(3);
    expect(restored!.queue[0].title).toBe('Song One');
    expect(restored!.queue[2].title).toBe('External Song');
    expect(restored!.currentTrack?.id).toBe('t2');
    expect(restored!.currentIndex).toBe(1);
    expect(restored!.currentTime).toBe(74.5);
    expect(restored!.duration).toBe(180);
    expect(restored!.shuffleEnabled).toBe(true);
    expect(restored!.repeatMode).toBe('all');
  });

  it('excludes queue, userQueue, currentTrack, currentIndex, and currentTime from localStorage partialize', () => {
    usePlayerStore.setState({
      queue: libraryTracks,
      userQueue: [libraryTracks[0]],
      currentTrack: libraryTracks[1],
      currentIndex: 1,
      currentTime: 42.5,
    });

    const raw = globalThis.localStorage.getItem('prism-music-player-store');
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!);
    expect(parsed.state.queue).toBeUndefined();
    expect(parsed.state.userQueue).toBeUndefined();
    expect(parsed.state.currentTrack).toBeUndefined();
    expect(parsed.state.currentIndex).toBeUndefined();
    expect(parsed.state.currentTime).toBeUndefined();
  });
});
