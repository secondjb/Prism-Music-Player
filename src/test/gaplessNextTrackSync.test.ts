import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Track } from '../types/player';

const invokeMock = vi.fn(async (_cmd: string, _args?: Record<string, unknown>) => undefined);

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invokeMock(cmd, args),
}));

import { usePlayerStore } from '../store/usePlayerStore';

function makeTracks(count: number): Track[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `t-${i}`,
    path: `C:\\Music\\song_${i}.flac`,
    title: `Song ${i}`,
    artist: `Artist ${i}`,
    album: `Album 0`,
    duration_secs: 180,
    sample_rate: 44100,
    bit_depth: 16,
    channels: 2,
  }));
}

function getCallCommands(): string[] {
  return invokeMock.mock.calls.map((c) => c[0]);
}

describe('Gapless next-track sync ordering after play_audio', () => {
  beforeEach(() => {
    invokeMock.mockClear();
    (globalThis as any).window = { __TAURI_INTERNALS__: {} };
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
      crossfadeDuration: 0,
      isGaplessEnabled: true,
      alwaysGaplessForLinkedSongs: true,
      alwaysGaplessSongIds: [],
      linkedTracks: {},
      pendingNextCycleQueue: null,
    });
  });

  afterEach(() => {
    delete (globalThis as any).window;
  });

  it('playTrack invokes set_next_track after play_audio', async () => {
    const tracks = makeTracks(3);
    usePlayerStore.setState({ tracks });

    await usePlayerStore.getState().playTrack(tracks[0], tracks);

    const cmds = getCallCommands();
    const playIdx = cmds.lastIndexOf('play_audio');
    const nextIdx = cmds.lastIndexOf('set_next_track');
    expect(playIdx).toBeGreaterThanOrEqual(0);
    expect(nextIdx).toBeGreaterThan(playIdx);
    expect(invokeMock.mock.calls[nextIdx][1]).toMatchObject({ path: tracks[1].path });
  });

  it('playIndex invokes set_next_track after play_audio', async () => {
    const tracks = makeTracks(3);
    usePlayerStore.setState({ tracks, queue: tracks, originalQueue: tracks, currentIndex: 0 });

    await usePlayerStore.getState().playIndex(1);

    const cmds = getCallCommands();
    const playIdx = cmds.lastIndexOf('play_audio');
    const nextIdx = cmds.lastIndexOf('set_next_track');
    expect(playIdx).toBeGreaterThanOrEqual(0);
    expect(nextIdx).toBeGreaterThan(playIdx);
    expect(invokeMock.mock.calls[nextIdx][1]).toMatchObject({ path: tracks[2].path });
  });

  it('nextTrack from userQueue invokes set_next_track after play_audio', async () => {
    const tracks = makeTracks(3);
    usePlayerStore.setState({
      tracks,
      queue: [tracks[0], tracks[2]],
      originalQueue: [tracks[0], tracks[2]],
      currentIndex: 0,
      currentTrack: tracks[0],
      userQueue: [tracks[1]],
      isPlaying: true,
    });

    await usePlayerStore.getState().nextTrack(true);

    const cmds = getCallCommands();
    const playIdx = cmds.lastIndexOf('play_audio');
    const nextIdx = cmds.lastIndexOf('set_next_track');
    expect(playIdx).toBeGreaterThanOrEqual(0);
    expect(nextIdx).toBeGreaterThan(playIdx);
    expect(invokeMock.mock.calls[nextIdx][1]).toMatchObject({ path: tracks[2].path });
  });

  it('resume near track end restarts and invokes set_next_track after play_audio', async () => {
    const tracks = makeTracks(2);
    usePlayerStore.setState({
      tracks,
      queue: tracks,
      originalQueue: tracks,
      currentIndex: 0,
      currentTrack: tracks[0],
      currentTime: 179.8,
      duration: 180,
      isPlaying: false,
    });

    await usePlayerStore.getState().resume();

    const cmds = getCallCommands();
    const playIdx = cmds.lastIndexOf('play_audio');
    const nextIdx = cmds.lastIndexOf('set_next_track');
    expect(playIdx).toBeGreaterThanOrEqual(0);
    expect(nextIdx).toBeGreaterThan(playIdx);
    expect(invokeMock.mock.calls[nextIdx][1]).toMatchObject({ path: tracks[1].path });
  });
});
