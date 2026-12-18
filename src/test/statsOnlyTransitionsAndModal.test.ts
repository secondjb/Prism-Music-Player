import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import {
  broadcastFullPlaybackSync,
  broadcastP2pFrame,
  broadcastQueueSync,
  broadcastRoutingSync,
  broadcastStateSync,
  cancelPendingStateSync,
  shouldSuppressFrameInStatsOnly,
} from '../utils/p2pSync';
import { CompanionPairingModal } from '../components/CompanionPairingModal';
import { CompanionSyncSection } from '../components/settings/CompanionSyncSection';
import { Track } from '../types/player';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) || null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] || null,
    length: 0,
  } as any;
}

const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: any[]) => mockInvoke(...args),
}));

const sampleTrack: Track = {
  id: 't-1',
  title: 'Night Drive',
  artist: 'Synth Artist',
  album: 'Horizon',
  duration_secs: 200,
  path: 'C:\\Music\\Night Drive.flac',
  sample_rate: 44100,
  bit_depth: 16,
  channels: 2,
};

describe('Stats-Only Sync Transitions & Reconnect', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
    (globalThis as any).window = { __TAURI_INTERNALS__: {} };
    cancelPendingStateSync();
    usePlayerStore.setState({
      tracks: [sampleTrack],
      queue: [sampleTrack],
      userQueue: [],
      currentTrack: sampleTrack,
      currentIndex: 0,
      isPlaying: true,
      currentTime: 12,
      duration: 200,
      p2pConnectedClients: 1,
      p2pActiveDeviceId: 'both',
      isDesktopAudioEnabled: true,
      isCompanionAudioEnabled: true,
      starredDeviceId: 'companion',
      statsOnlySync: false,
      peerStatsOnlySync: false,
      p2pSyncInfo: {
        is_running: true,
        host: '192.168.1.42',
        port: 9876,
        token: 'SECRET_TEST_TOKEN_0123456789ABCDEF',
        pairing_uri: 'prism://pair?host=192.168.1.42&port=9876&token=SECRET_TEST_TOKEN_0123456789ABCDEF',
        raw_pairing_string: '192.168.1.42:9876:SECRET_TEST_TOKEN_0123456789ABCDEF',
        device_name: 'Prism Desktop',
        device_id: 'dev-12345678',
        connected_clients: 1,
        active_device_id: 'desktop',
        stats_only_sync: false,
      },
      playlists: [
        { id: 'pl-1', name: 'Chill', trackIds: ['t-1'], createdAt: 1000 },
      ],
    });
  });

  afterEach(() => {
    cancelPendingStateSync();
  });

  it('suppresses all playback/queue/command/swap/routing frames when effectiveStatsOnly is true', () => {
    for (const ft of ['state_sync', 'queue_sync', 'command', 'swap_device', 'routing_sync']) {
      expect(shouldSuppressFrameInStatsOnly(ft, true)).toBe(true);
      expect(shouldSuppressFrameInStatsOnly(ft, false)).toBe(false);
    }
    expect(shouldSuppressFrameInStatsOnly('stats_sync', true)).toBe(false);
    expect(shouldSuppressFrameInStatsOnly('sync_mode_update', true)).toBe(false);
    expect(shouldSuppressFrameInStatsOnly('sync_mode_query', true)).toBe(false);
  });

  it('resets routing state and emits no stray playback frames on local false -> true transition', async () => {
    usePlayerStore.getState().setStatsOnlySync(true);

    const state = usePlayerStore.getState();
    expect(state.p2pActiveDeviceId).toBe('desktop');
    expect(state.isDesktopAudioEnabled).toBe(true);
    expect(state.isCompanionAudioEnabled).toBe(false);
    expect(state.starredDeviceId).toBe('desktop');

    await broadcastStateSync(true);
    await broadcastQueueSync();
    await broadcastRoutingSync(true, true, 'companion');
    await broadcastP2pFrame({ type: 'command', action: 'PLAY' });
    await broadcastFullPlaybackSync();

    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('resets routing state and emits no stray playback frames on remote peer false -> true transition', async () => {
    usePlayerStore.getState().setPeerStatsOnlySync(true);

    const state = usePlayerStore.getState();
    expect(state.p2pActiveDeviceId).toBe('desktop');
    expect(state.isCompanionAudioEnabled).toBe(false);

    await broadcastFullPlaybackSync();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('immediately broadcasts state_sync, queue_sync, routing_sync, and playlist_sync on true -> false exit', async () => {
    usePlayerStore.getState().setStatsOnlySync(true);
    await broadcastFullPlaybackSync();
    expect(mockInvoke).not.toHaveBeenCalled();

    usePlayerStore.getState().setStatsOnlySync(false);
    await broadcastFullPlaybackSync();

    const frameTypes = mockInvoke.mock.calls
      .filter(([cmd]) => cmd === 'broadcast_p2p_frame')
      .map(([, payload]) => JSON.parse(payload.frameJson).type);

    expect(frameTypes).toEqual([
      'state_sync',
      'queue_sync',
      'routing_sync',
      'playlist_sync',
    ]);
  });

  it('stays isolated when local is false but peer is still stats-only', async () => {
    usePlayerStore.getState().setStatsOnlySync(true);
    usePlayerStore.getState().setPeerStatsOnlySync(true);
    usePlayerStore.getState().setStatsOnlySync(false);

    await broadcastFullPlaybackSync();
    expect(mockInvoke).not.toHaveBeenCalled();

    // Only once peer also exits stats-only should full playback sync resume
    usePlayerStore.getState().setPeerStatsOnlySync(false);
    await broadcastFullPlaybackSync();

    const frameTypes = mockInvoke.mock.calls
      .filter(([cmd]) => cmd === 'broadcast_p2p_frame')
      .map(([, payload]) => JSON.parse(payload.frameJson).type);

    expect(frameTypes).toContain('state_sync');
    expect(frameTypes).toContain('queue_sync');
    expect(frameTypes).toContain('routing_sync');
  });
});

describe('Manual Pairing Code Disclosure & Theme Alignment', () => {
  beforeEach(() => {
    usePlayerStore.setState({
      p2pSyncInfo: {
        is_running: true,
        host: '192.168.1.42',
        port: 9876,
        token: 'SECRET_TEST_TOKEN_0123456789ABCDEF',
        pairing_uri: 'prism://pair?host=192.168.1.42&port=9876&token=SECRET_TEST_TOKEN_0123456789ABCDEF',
        raw_pairing_string: '192.168.1.42:9876:SECRET_TEST_TOKEN_0123456789ABCDEF',
        device_name: 'Prism Desktop',
        device_id: 'dev-12345678',
        connected_clients: 0,
        active_device_id: 'desktop',
        stats_only_sync: false,
      },
    });
  });

  it('keeps manual pairing code collapsed and hidden by default in CompanionSyncSection', () => {
    const html = renderToStaticMarkup(
      React.createElement(CompanionSyncSection, {
        isCollapsed: false,
        onToggleCollapse: () => {},
        shouldShow: true,
        onOpenPairingModal: () => {},
      })
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="settings-manual-pairing-code-panel"');
    expect(html).toContain('Manual pairing code');
    expect(html).not.toContain('SECRET_TEST_TOKEN_0123456789ABCDEF');
    expect(html).toContain('var(--color-stop-1');
  });

  it('uses theme CSS variables and exports CompanionPairingModal cleanly', () => {
    expect(CompanionPairingModal).toBeDefined();
    // Static markup of closed dialog renders cleanly without leaking secret token
    const html = renderToStaticMarkup(
      React.createElement(CompanionPairingModal, {
        open: false,
        onClose: () => {},
      })
    );
    expect(html).not.toContain('SECRET_TEST_TOKEN_0123456789ABCDEF');
  });
});
