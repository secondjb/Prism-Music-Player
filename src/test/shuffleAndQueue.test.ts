import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildReshuffledCycle, usePlayerStore } from '../store/usePlayerStore';
import { Track } from '../types/player';

function makeTracks(count: number): Track[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `t-${i}`,
    path: `C:\\Music\\song_${i}.flac`,
    title: `Song ${i}`,
    artist: `Artist ${i % 5}`,
    album: `Album ${Math.floor(i / 6)}`,
    duration_secs: 180 + i,
    sample_rate: 44100,
    bit_depth: 16,
    channels: 2,
  }));
}

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('Prism Windows Shuffle & Queue Integrity', () => {
  beforeEach(() => {
    usePlayerStore.setState({
      tracks: [],
      queue: [],
      originalQueue: [],
      userQueue: [],
      currentIndex: -1,
      currentTrack: null,
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      shuffleEnabled: false,
      repeatMode: 'off',
      shuffleHistory: [],
      isPlayingFromUserQueue: false,
      pendingNextCycleQueue: null,
      linkedTracks: {},
      playlists: [],
      likedTrackIds: [],
    });
  });

  it('reshuffles on Repeat All wrap via nextTrack and avoids repeating the last track back-to-back', async () => {
    const library = makeTracks(40);
    const store = usePlayerStore.getState();
    usePlayerStore.setState({
      tracks: library,
      queue: [...library],
      originalQueue: [...library],
      currentIndex: library.length - 1,
      currentTrack: library[library.length - 1],
      shuffleEnabled: true,
      repeatMode: 'all',
      isPlaying: true,
    });

    const lastTrackId = library[library.length - 1].id;
    const prevOrder = library.map((t) => t.id);

    await store.nextTrack(false);

    const after = usePlayerStore.getState();
    const newOrder = after.queue.map((t) => t.id);

    expect(after.currentIndex).toBe(0);
    expect(after.currentTrack?.id).toBe(newOrder[0]);
    expect(newOrder.length).toBe(library.length);
    expect(new Set(newOrder).size).toBe(library.length);
    expect(newOrder[0]).not.toBe(lastTrackId);
    expect(newOrder).not.toEqual(prevOrder);
  });

  it('precomputes pendingNextCycleQueue for gapless wrap and promotes the exact same track on onTrackTransitioned', () => {
    const library = makeTracks(25);
    const lastTrack = library[library.length - 1];
    const precomputed = buildReshuffledCycle(library, {}, lastTrack.id, makeSeededRng(42));

    usePlayerStore.setState({
      tracks: library,
      queue: [...library],
      originalQueue: [...library],
      currentIndex: library.length - 1,
      currentTrack: lastTrack,
      shuffleEnabled: true,
      repeatMode: 'all',
      pendingNextCycleQueue: precomputed,
      isPlaying: true,
    });

    usePlayerStore.getState().onTrackTransitioned();

    const after = usePlayerStore.getState();
    expect(after.currentIndex).toBe(0);
    expect(after.currentTrack?.id).toBe(precomputed[0].id);
    expect(after.queue.map((t) => t.id)).toEqual(precomputed.map((t) => t.id));
    expect(after.pendingNextCycleQueue).toBeNull();
    expect(after.currentTrack?.id).not.toBe(lastTrack.id);
  });

  it('preserves linked track chains in buildReshuffledCycle and reshuffleUpcomingContext', () => {
    const library = makeTracks(12);
    // Link t-0 -> t-1 and t-4 -> t-5
    const linkedTracks: Record<string, string[]> = {
      't-0': ['t-1'],
      't-4': ['t-5'],
    };

    const nextCycle = buildReshuffledCycle(library, linkedTracks, 't-11', makeSeededRng(7));
    expect(nextCycle.length).toBe(12);
    const idx0 = nextCycle.findIndex((t) => t.id === 't-0');
    const idx4 = nextCycle.findIndex((t) => t.id === 't-4');
    expect(nextCycle[idx0 + 1]?.id).toBe('t-1');
    expect(nextCycle[idx4 + 1]?.id).toBe('t-5');

    // When playing t-0 (which is linked to t-1), reshuffleUpcomingContext must keep t-1 immediately after t-0
    // and keep t-4 -> t-5 paired in the reshuffled tail.
    usePlayerStore.setState({
      tracks: library,
      queue: [...library],
      currentIndex: 0,
      currentTrack: library[0],
      linkedTracks,
      shuffleEnabled: true,
    });

    usePlayerStore.getState().reshuffleUpcomingContext();

    const after = usePlayerStore.getState();
    expect(after.queue[0].id).toBe('t-0');
    expect(after.queue[1].id).toBe('t-1');
    const tailIdx4 = after.queue.findIndex((t) => t.id === 't-4');
    expect(after.queue[tailIdx4 + 1]?.id).toBe('t-5');
    expect(new Set(after.queue.map((t) => t.id)).size).toBe(12);
  });

  it('does not skip shuffled track 0 or corrupt context queue when toggling shuffle during userQueue playback', async () => {
    const library = makeTracks(10);
    const transient: Track = {
      id: 'transient-user-track',
      path: 'C:\\Music\\transient.flac',
      title: 'Transient Up Next',
      artist: 'Guest',
      album: 'Single',
      duration_secs: 120,
      sample_rate: 44100,
      bit_depth: 16,
      channels: 2,
    };

    usePlayerStore.setState({
      tracks: library,
      queue: [...library],
      originalQueue: [...library],
      userQueue: [transient],
      currentIndex: 3,
      currentTrack: library[3],
      shuffleEnabled: false,
      repeatMode: 'off',
      isPlaying: true,
    });

    // Advance into transient userQueue track
    await usePlayerStore.getState().nextTrack(true);
    expect(usePlayerStore.getState().currentTrack?.id).toBe(transient.id);
    expect(usePlayerStore.getState().isPlayingFromUserQueue).toBe(true);

    // Toggle shuffle ON while transient userQueue track is playing
    usePlayerStore.getState().toggleShuffle();
    const shuffledState = usePlayerStore.getState();
    expect(shuffledState.shuffleEnabled).toBe(true);
    expect(shuffledState.currentTrack?.id).toBe(transient.id);
    expect(shuffledState.currentIndex).toBe(-1);
    expect(shuffledState.queue.length).toBe(10);
    expect(shuffledState.queue.some((t) => t.id === transient.id)).toBe(false);

    // Next track after transient finishes must play shuffled queue[0] (not skip index 0!)
    const firstShuffledId = shuffledState.queue[0].id;
    await usePlayerStore.getState().nextTrack(false);
    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(usePlayerStore.getState().currentTrack?.id).toBe(firstShuffledId);
    expect(usePlayerStore.getState().isPlayingFromUserQueue).toBe(false);
  });

  it('rejects negative offsets in reorderContextQueue and respects shuffleEnabled in playPlaylistNext', () => {
    const library = makeTracks(8);
    usePlayerStore.setState({
      tracks: library,
      queue: [...library],
      currentIndex: 2,
      currentTrack: library[2],
      shuffleEnabled: true,
      playlists: [
        {
          id: 'pl-1',
          name: 'Test Playlist',
          trackIds: library.map((t) => t.id),
          createdAt: Date.now(),
        },
      ],
    });

    // Negative offset must be ignored (cannot move currently playing track at index 2)
    usePlayerStore.getState().reorderContextQueue(-1, 1);
    expect(usePlayerStore.getState().queue[2].id).toBe('t-2');

    // Valid upcoming offset swaps index 3 and index 4
    usePlayerStore.getState().reorderContextQueue(0, 1);
    expect(usePlayerStore.getState().queue[3].id).toBe('t-4');
    expect(usePlayerStore.getState().queue[4].id).toBe('t-3');

    // playPlaylistNext should honor shuffleEnabled and keep currentTrack pinned
    const spyRandom = vi.spyOn(Math, 'random').mockReturnValue(0.25);
    try {
      usePlayerStore.getState().playPlaylistNext('pl-1');
    } finally {
      spyRandom.mockRestore();
    }
    const afterPl = usePlayerStore.getState();
    expect(afterPl.queue.length).toBe(8);
    expect(afterPl.queue[afterPl.currentIndex].id).toBe('t-2');
    expect(afterPl.originalQueue.map((t) => t.id)).toEqual(library.map((t) => t.id));
  });
});
