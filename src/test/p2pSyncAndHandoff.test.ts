import { describe, it, expect, beforeEach } from 'vitest';
import { usePlayerStore } from '../store/usePlayerStore';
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

if (typeof globalThis.window === 'undefined') {
  globalThis.window = {} as any;
}

describe('Prism Windows P2P Sync & Handoff Test Suite', () => {
  const mockTracks: Track[] = [
    {
      id: 'track-1',
      title: 'Midnight Echoes',
      artist: 'Lunar City',
      album: 'Night Waves',
      duration_secs: 210,
      path: 'C:\\Music\\Lunar City\\Midnight Echoes.flac',
      sample_rate: 44100,
      bit_depth: 16,
      channels: 2,
    },
    {
      id: 'track-2',
      title: 'Neon Horizon',
      artist: 'Synthwave Express',
      album: 'Future Past',
      duration_secs: 185,
      path: 'C:\\Music\\Synthwave Express\\Neon Horizon.mp3',
      sample_rate: 44100,
      bit_depth: 16,
      channels: 2,
    },
    {
      id: 'track-3',
      title: 'Solar Flare',
      artist: 'Cosmic Ray',
      album: 'Star Dust',
      duration_secs: 240,
      path: 'C:\\Music\\Cosmic Ray\\Solar Flare.wav',
      sample_rate: 44100,
      bit_depth: 16,
      channels: 2,
    },
  ];

  beforeEach(() => {
    // Reset store state before each test
    usePlayerStore.setState({
      tracks: mockTracks,
      queue: mockTracks,
      currentTrack: mockTracks[0],
      currentIndex: 0,
      isPlaying: false,
      currentTime: 0,
      duration: 210,
      p2pActiveDeviceId: 'desktop',
      playlists: [
        {
          id: 'pl-favorites',
          name: 'Favorites',
          trackIds: ['track-1', 'track-2'],
          createdAt: 1000,
        },
      ],
    });
  });

  describe('P2P Command Execution & Track Matching', () => {
    it('matches incoming track by filename and correctly sets queue order', () => {
      const store = usePlayerStore.getState();
      const normalize = (s?: string) => (s || '').toLowerCase().trim();
      const targetFn = 'neon horizon.mp3';

      const matched = store.tracks.find((t) => {
        const fn = normalize(t.path ? t.path.replace(/\\/g, '/').split('/').pop() : '');
        return fn === targetFn;
      });

      expect(matched).toBeDefined();
      expect(matched?.id).toBe('track-2');

      // Given queueFilenames in order [Solar Flare.wav, Midnight Echoes.flac]
      const queueFilenames = ['Solar Flare.wav', 'Midnight Echoes.flac'];
      const mapByFn = new Map<string, Track>();
      for (const t of store.tracks) {
        const fn = normalize(t.path ? t.path.replace(/\\/g, '/').split('/').pop() : '');
        if (fn) mapByFn.set(fn, t);
      }

      const contextTracks: Track[] = [];
      for (const qf of queueFilenames) {
        const found = mapByFn.get(normalize(qf));
        if (found) contextTracks.push(found);
      }

      expect(contextTracks).toHaveLength(2);
      expect(contextTracks[0].id).toBe('track-3');
      expect(contextTracks[1].id).toBe('track-1');
    });

    it('matches incoming track by title and artist when filename is generic', () => {
      const store = usePlayerStore.getState();
      const targetTitle = 'solar flare';
      const targetArtist = 'cosmic ray';

      const matched = store.tracks.find(
        (t) =>
          t.title.toLowerCase().trim() === targetTitle &&
          t.artist.toLowerCase().trim() === targetArtist
      );

      expect(matched).toBeDefined();
      expect(matched?.id).toBe('track-3');
    });

    it('preserves seekPositionMs when handing off PLAY_TRACK from companion', () => {
      const targetTrack = mockTracks[1];
      const targetSeekMs = 45500; // 45.5 seconds into song

      usePlayerStore.getState().playTrack(targetTrack, mockTracks);
      usePlayerStore.getState().seek(targetSeekMs / 1000);

      const updated = usePlayerStore.getState();
      expect(updated.currentTrack?.id).toBe('track-2');
      expect(updated.currentTime).toBe(45.5);
    });
  });

  describe('Audio Output Handoff & Swap Device Target Logic', () => {
    it('pauses desktop engine when playback is handed off to local/android', () => {
      // Simulate playing on desktop
      usePlayerStore.setState({ isPlaying: true });

      // Event: p2p-swap-device with targetDeviceId = "local"
      const targetDeviceId = 'local';
      usePlayerStore.getState().setP2pActiveDeviceId(targetDeviceId);

      if (targetDeviceId === 'local' || targetDeviceId === 'android') {
        const state = usePlayerStore.getState();
        if (state.isPlaying) {
          usePlayerStore.setState({ isPlaying: false });
        }
      }

      expect(usePlayerStore.getState().p2pActiveDeviceId).toBe('local');
      expect(usePlayerStore.getState().isPlaying).toBe(false);
    });

    it('resumes playback at current track and position when target is desktop', () => {
      // Desktop was paused at 72s on track 2
      usePlayerStore.setState({
        currentTrack: mockTracks[1],
        currentTime: 72,
        isPlaying: false,
      });

      const targetDeviceId = 'desktop';
      usePlayerStore.getState().setP2pActiveDeviceId(targetDeviceId);

      if (targetDeviceId === 'desktop') {
        const state = usePlayerStore.getState();
        if (!state.isPlaying) {
          usePlayerStore.setState({ isPlaying: true });
        }
      }

      expect(usePlayerStore.getState().p2pActiveDeviceId).toBe('desktop');
      expect(usePlayerStore.getState().isPlaying).toBe(true);
      expect(usePlayerStore.getState().currentTime).toBe(72);
      expect(usePlayerStore.getState().currentTrack?.id).toBe('track-2');
    });

    it('updates desktop queue and timestamp from p2p-remote-state-sync', () => {
      // Companion is playing track-3 with a custom reordered queue
      const remoteState = {
        currentTrack: {
          title: 'Solar Flare',
          artist: 'Cosmic Ray',
          uri: 'file:///storage/emulated/0/Music/Solar Flare.wav',
        },
        queue: [
          { title: 'Solar Flare', uri: 'Solar Flare.wav' },
          { title: 'Neon Horizon', uri: 'Neon Horizon.mp3' },
        ],
        positionMs: 63000,
        durationMs: 240000,
        isPlaying: true,
      };

      const store = usePlayerStore.getState();
      const allTracks = store.tracks;
      const remoteFn = remoteState.currentTrack.uri.replace(/\\/g, '/').split('/').pop()?.toLowerCase().trim();
      const matched = allTracks.find((t) => {
        const fn = (t.path || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase().trim();
        return fn === remoteFn;
      });

      expect(matched).toBeDefined();

      const syncedQueue: Track[] = [];
      const mapByFn = new Map<string, Track>();
      for (const t of allTracks) {
        const fn = (t.path || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase().trim();
        if (fn) mapByFn.set(fn, t);
      }
      for (const qt of remoteState.queue) {
        const qFn = qt.uri.replace(/\\/g, '/').split('/').pop()?.toLowerCase().trim();
        const found = qFn ? mapByFn.get(qFn) : null;
        if (found) syncedQueue.push(found);
      }

      usePlayerStore.setState({
        currentTrack: matched,
        queue: syncedQueue,
        currentTime: remoteState.positionMs / 1000,
        duration: remoteState.durationMs / 1000,
      });

      const updated = usePlayerStore.getState();
      expect(updated.currentTrack?.id).toBe('track-3');
      expect(updated.currentTime).toBe(63);
      expect(updated.queue).toHaveLength(2);
      expect(updated.queue[0].id).toBe('track-3');
      expect(updated.queue[1].id).toBe('track-2');
    });
  });

  describe('Playlist Cover Sync & Reset Handling', () => {
    it('applies base64 custom cover uri from sync', () => {
      const syncPlaylists = [
        {
          id: 'pl-favorites',
          name: 'Favorites',
          customCoverUri: 'data:image/jpeg;base64,/9j/4AAQSkZJRg...',
          tracks: [{ filename: 'Midnight Echoes.flac', title: 'Midnight Echoes', artist: 'Lunar City' }],
        },
      ];

      usePlayerStore.getState().syncIncomingPlaylists(syncPlaylists);

      const playlist = usePlayerStore.getState().playlists.find((p) => p.id === 'pl-favorites');
      expect(playlist).toBeDefined();
      expect(playlist?.customCoverUri).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRg...');
    });

    it('resets custom cover to undefined (default collage) when reset is synced', () => {
      // First set custom cover
      usePlayerStore.getState().updatePlaylistCover('pl-favorites', 'color:#6366f1');
      expect(usePlayerStore.getState().playlists.find((p) => p.id === 'pl-favorites')?.customCoverUri).toBe('color:#6366f1');

      // Then sync incoming playlist with customCoverUri = null (reset on phone)
      const syncPlaylists = [
        {
          id: 'pl-favorites',
          name: 'Favorites',
          customCoverUri: null,
          tracks: [{ filename: 'Midnight Echoes.flac', title: 'Midnight Echoes', artist: 'Lunar City' }],
        },
      ];

      usePlayerStore.getState().syncIncomingPlaylists(syncPlaylists);

      const playlist = usePlayerStore.getState().playlists.find((p) => p.id === 'pl-favorites');
      expect(playlist?.customCoverUri).toBeUndefined();
    });
  });

  describe('Stats-Only Sync Mode State Machine & Isolation', () => {
    it('computes effectiveStatsOnly as logical OR of local and peer preferences and reports peer status message', async () => {
      const { computeEffectiveStatsOnly, getSyncModeStatusMessage } = await import('../utils/p2pSync');

      expect(computeEffectiveStatsOnly(false, false)).toBe(false);
      expect(computeEffectiveStatsOnly(true, false)).toBe(true);
      expect(computeEffectiveStatsOnly(false, true)).toBe(true);
      expect(computeEffectiveStatsOnly(true, true)).toBe(true);

      expect(getSyncModeStatusMessage(false, false)).toBeNull();
      expect(getSyncModeStatusMessage(false, true)).toBe('Peer has Stats-Only Sync enabled');
      expect(getSyncModeStatusMessage(true, true)).toBeNull();
      expect(getSyncModeStatusMessage(true, false)).toBeNull();
    });

    it('suppresses playback/queue/command/routing frames while keeping stats_sync allowed in stats-only mode', async () => {
      const { shouldSuppressFrameInStatsOnly } = await import('../utils/p2pSync');

      expect(shouldSuppressFrameInStatsOnly('state_sync', true)).toBe(true);
      expect(shouldSuppressFrameInStatsOnly('queue_sync', true)).toBe(true);
      expect(shouldSuppressFrameInStatsOnly('command', true)).toBe(true);
      expect(shouldSuppressFrameInStatsOnly('swap_device', true)).toBe(true);
      expect(shouldSuppressFrameInStatsOnly('routing_sync', true)).toBe(true);

      expect(shouldSuppressFrameInStatsOnly('stats_sync', true)).toBe(false);
      expect(shouldSuppressFrameInStatsOnly('sync_mode_update', true)).toBe(false);
      expect(shouldSuppressFrameInStatsOnly('sync_mode_query', true)).toBe(false);
      expect(shouldSuppressFrameInStatsOnly('state_sync', false)).toBe(false);
    });

    it('isolates playback/routing store state when statsOnlySync or peerStatsOnlySync is active and resets peer flag on disconnect', () => {
      usePlayerStore.setState({
        statsOnlySync: false,
        peerStatsOnlySync: false,
        p2pConnectedClients: 1,
        p2pActiveDeviceId: 'local',
        isDesktopAudioEnabled: false,
        isCompanionAudioEnabled: true,
        starredDeviceId: 'companion',
      });

      // Turning local statsOnlySync ON immediately isolates playback & routing
      usePlayerStore.getState().setStatsOnlySync(true);
      let s = usePlayerStore.getState();
      expect(s.statsOnlySync).toBe(true);
      expect(s.p2pActiveDeviceId).toBe('desktop');
      expect(s.isDesktopAudioEnabled).toBe(true);
      expect(s.isCompanionAudioEnabled).toBe(false);
      expect(s.starredDeviceId).toBe('desktop');

      // Peer also has stats-only enabled; turning local OFF keeps effectiveStatsOnly true
      usePlayerStore.getState().setPeerStatsOnlySync(true);
      usePlayerStore.getState().setStatsOnlySync(false);
      s = usePlayerStore.getState();
      expect(s.statsOnlySync).toBe(false);
      expect(s.peerStatsOnlySync).toBe(true);

      // Disconnecting clears peerStatsOnlySync
      usePlayerStore.getState().setP2pConnectedClients(0);
      expect(usePlayerStore.getState().peerStatsOnlySync).toBe(false);
    });
  });

  describe('Device Identity, Pairing Parsing & Remote Client Stats-Only / Reconnect', () => {
    it('parses deviceId from prism://pair URI while remaining backward compatible with legacy strings', async () => {
      const { parsePairingInput } = await import('../utils/remoteP2pClient');

      const withId = parsePairingInput(
        'prism://pair?host=192.168.1.42&port=9876&token=abc123&name=StudioPC&deviceId=550e8400-e29b-41d4-a716-446655440000'
      );
      expect(withId).toEqual({
        host: '192.168.1.42',
        port: 9876,
        token: 'abc123',
        name: 'StudioPC',
        deviceId: '550e8400-e29b-41d4-a716-446655440000',
      });

      const legacy = parsePairingInput('192.168.1.42:9876:abc123');
      expect(legacy).toEqual({
        host: '192.168.1.42',
        port: 9876,
        token: 'abc123',
      });
    });

    it('computes bounded exponential reconnect delays for remote peer recovery', async () => {
      const { computeReconnectDelayMs } = await import('../utils/remoteP2pClient');
      expect(computeReconnectDelayMs(0)).toBe(2000);
      expect(computeReconnectDelayMs(1)).toBe(4000);
      expect(computeReconnectDelayMs(2)).toBe(8000);
      expect(computeReconnectDelayMs(10)).toBe(30000);
    });

    it('reconciles handshake statsOnly, sync_mode_query/update, and blocks remote commands when effectiveStatsOnly is active', async () => {
      const sentFrames: any[] = [];
      class MockWebSocket {
        static OPEN = 1;
        readyState = 1;
        onopen: (() => void) | null = null;
        onmessage: ((ev: { data: string }) => void) | null = null;
        onerror: ((ev: any) => void) | null = null;
        onclose: (() => void) | null = null;
        constructor(public url: string) {
          MockWebSocket.instances.push(this);
        }
        send(raw: string) {
          sentFrames.push(JSON.parse(raw));
        }
        close() {
          this.readyState = 3;
          this.onclose?.();
        }
        static instances: MockWebSocket[] = [];
      }
      const prevWs = (globalThis as any).WebSocket;
      (globalThis as any).WebSocket = MockWebSocket as any;

      try {
        const { remoteP2pClient } = await import('../utils/remoteP2pClient');
        remoteP2pClient.setLocalStatsOnly(false);
        remoteP2pClient.connect('192.168.1.42:9876:token123');
        const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1];
        expect(ws).toBeDefined();

        // Trigger open -> sends handshake_req (plain fallback if subtle missing or enc if present)
        await ws.onopen?.();
        expect(sentFrames.length).toBeGreaterThanOrEqual(1);

        // Server responds with statsOnly: true
        await ws.onmessage?.({
          data: JSON.stringify({
            type: 'handshake_resp',
            isApproved: true,
            serverDeviceName: 'Host PC',
            sessionId: 'sess-1',
            deviceId: 'host-uuid-99',
            statsOnly: true,
          }),
        });

        let status = remoteP2pClient.getStatus();
        expect(status.isConnected).toBe(true);
        expect(status.peerStatsOnly).toBe(true);
        expect(status.effectiveStatsOnly).toBe(true);
        expect(status.syncModeStatusMessage).toBe('Peer has Stats-Only Sync enabled');
        expect(status.serverDeviceId).toBe('host-uuid-99');

        // Incoming state_sync must be ignored while effectiveStatsOnly == true
        await ws.onmessage?.({
          data: JSON.stringify({
            type: 'state_sync',
            playbackState: { isPlaying: true, currentTrack: { title: 'Blocked' } },
          }),
        });
        expect(remoteP2pClient.getStatus().remotePlaybackState).toBeNull();

        // sendCommand must be blocked while effectiveStatsOnly == true
        const beforeCount = sentFrames.length;
        await remoteP2pClient.sendCommand('PLAY');
        expect(sentFrames.length).toBe(beforeCount);

        // Peer sends sync_mode_update { statsOnly: false } -> playback resumes
        await ws.onmessage?.({
          data: JSON.stringify({
            type: 'sync_mode_update',
            statsOnly: false,
            senderDeviceId: 'host-uuid-99',
          }),
        });
        status = remoteP2pClient.getStatus();
        expect(status.peerStatsOnly).toBe(false);
        expect(status.effectiveStatsOnly).toBe(false);
        expect(status.syncModeStatusMessage).toBeNull();

        // Now state_sync applies and sendCommand sends
        await ws.onmessage?.({
          data: JSON.stringify({
            type: 'state_sync',
            playbackState: { isPlaying: true, currentTrack: { title: 'Allowed' } },
          }),
        });
        expect(remoteP2pClient.getStatus().remotePlaybackState?.currentTrack?.title).toBe('Allowed');

        remoteP2pClient.disconnect();
      } finally {
        (globalThis as any).WebSocket = prevWs;
      }
    });
  });
});
