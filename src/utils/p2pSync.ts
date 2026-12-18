import { invoke } from '@tauri-apps/api/core';
import { Track } from '../types/player';
import {
  AndroidTrackDto,
  DiscoveredPeerDto,
  PlaybackStateDto,
  P2pSyncInfo,
  ResolvedPeerEndpointDto,
  SyncPlaylistDto,
} from '../types/sync';
import { usePlayerStore } from '../store/usePlayerStore';

const STATS_ONLY_SUPPRESSED_FRAME_TYPES = new Set([
  'state_sync',
  'queue_sync',
  'command',
  'swap_device',
  'routing_sync',
]);

export function computeEffectiveStatsOnly(localStatsOnly: boolean, peerStatsOnly: boolean): boolean {
  return Boolean(localStatsOnly || peerStatsOnly);
}

export function getSyncModeStatusMessage(localStatsOnly: boolean, peerStatsOnly: boolean): string | null {
  if (!localStatsOnly && peerStatsOnly) {
    return 'Peer has Stats-Only Sync enabled';
  }
  return null;
}

export function shouldSuppressFrameInStatsOnly(
  frameType: string,
  effectiveStatsOnly: boolean
): boolean {
  return effectiveStatsOnly && STATS_ONLY_SUPPRESSED_FRAME_TYPES.has(frameType);
}

export function isEffectiveStatsOnlyState(state?: {
  statsOnlySync?: boolean;
  peerStatsOnlySync?: boolean;
}): boolean {
  const s = state ?? usePlayerStore.getState();
  return computeEffectiveStatsOnly(Boolean(s.statsOnlySync), Boolean(s.peerStatsOnlySync));
}

/**
 * Transforms a desktop Track model to the JSON schema expected by Android SyncFrame / PlaybackState.
 */
export function trackToSyncDto(track: Track | null): AndroidTrackDto | null {
  if (!track) return null;
  const ext = track.path.split('.').pop()?.toUpperCase() || 'MP3';
  const uri = track.path.startsWith('file:')
    ? track.path
    : `file:///${track.path.replace(/\\/g, '/')}`;

  return {
    id: track.id,
    uri,
    title: track.title || 'Unknown Title',
    artist: track.artist || 'Unknown Artist',
    album: track.album || 'Unknown Album',
    durationMs: Math.round((track.duration_secs || 0) * 1000),
    sampleRate: track.sample_rate || 44100,
    bitDepth: track.bit_depth || 16,
    channels: track.channels || 2,
    bitRateKbps: track.bit_rate_kbps || null,
    format: ext,
    artworkUri: track.embedded_art_base64
      ? `data:image/jpeg;base64,${track.embedded_art_base64}`
      : null,
    lyrics: track.unsynced_lyrics || null,
  };
}

let lastBroadcastTime = 0;
let pendingBroadcastTimeout: ReturnType<typeof setTimeout> | null = null;

/**
 * Cancels any queued debounced state_sync broadcast (e.g. when entering Stats-Only Sync).
 */
export function cancelPendingStateSync(): void {
  if (pendingBroadcastTimeout) {
    clearTimeout(pendingBroadcastTimeout);
    pendingBroadcastTimeout = null;
  }
}

/**
 * Broadcasts arbitrary P2P frame to all connected companion devices.
 */
export async function broadcastP2pFrame(frame: any): Promise<void> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return;
  if (frame && typeof frame.type === 'string' && shouldSuppressFrameInStatsOnly(frame.type, isEffectiveStatsOnlyState())) {
    return;
  }
  try {
    await invoke('broadcast_p2p_frame', {
      frameJson: JSON.stringify(frame),
    });
  } catch (e) {
    console.debug('[P2P Sync] Failed to broadcast frame:', e);
  }
}

/**
 * Broadcasts the current player store state to all connected P2P companion clients.
 * Debounced to prevent saturating the LAN network during rapid position updates.
 */
export async function broadcastStateSync(forceImmediate = false): Promise<void> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return;
  const state = usePlayerStore.getState();
  if (state.p2pConnectedClients <= 0 || isEffectiveStatsOnlyState(state)) {
    cancelPendingStateSync();
    return;
  }

  const now = performance.now();
  if (!forceImmediate && now - lastBroadcastTime < 200) {
    if (!pendingBroadcastTimeout) {
      pendingBroadcastTimeout = setTimeout(() => {
        pendingBroadcastTimeout = null;
        broadcastStateSync(true);
      }, 200);
    }
    return;
  }

  lastBroadcastTime = now;
  if (pendingBroadcastTimeout) {
    clearTimeout(pendingBroadcastTimeout);
    pendingBroadcastTimeout = null;
  }
  const userQueueDtos: AndroidTrackDto[] = state.userQueue
    .slice(0, 50)
    .map(trackToSyncDto)
    .filter((t): t is AndroidTrackDto => t !== null);

  const contextQueueDtos: AndroidTrackDto[] = state.queue
    .slice(0, 100)
    .map(trackToSyncDto)
    .filter((t): t is AndroidTrackDto => t !== null);

  const repeatMode: 'OFF' | 'ALL' | 'ONE' =
    state.repeatMode === 'all' ? 'ALL' : state.repeatMode === 'one' ? 'ONE' : 'OFF';

  const playbackState: PlaybackStateDto = {
    currentTrack: trackToSyncDto(state.currentTrack),
    isPlaying: state.isPlaying,
    positionMs: Math.round((state.currentTime || 0) * 1000),
    durationMs: Math.round((state.duration || state.currentTrack?.duration_secs || 0) * 1000),
    isShuffled: state.shuffleEnabled,
    repeatMode,
    volume: state.volume,
    queueIndex: Math.max(0, state.currentIndex),
    activeDeviceId: state.p2pActiveDeviceId || 'desktop',
    queue: contextQueueDtos,
    userQueue: userQueueDtos,
    activePlaylistId: state.activePlaylistId || null,
    lastActionTimestampMs: state.lastActionTimestampMs || Date.now(),
  };

  const frame = {
    type: 'state_sync',
    playbackState,
  };

  await broadcastP2pFrame(frame);
}

export async function broadcastQueueSync(): Promise<void> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return;
  const state = usePlayerStore.getState();
  if (state.p2pConnectedClients <= 0 || isEffectiveStatsOnlyState(state)) return;

  const queueDtos: AndroidTrackDto[] = state.queue
    .slice(0, 100)
    .map(trackToSyncDto)
    .filter((t): t is AndroidTrackDto => t !== null);

  await broadcastP2pFrame({
    type: 'queue_sync',
    queue: queueDtos,
    currentIndex: Math.max(0, state.currentIndex),
  });
}

/**
 * Immediately re-synchronizes state, queue, routing, and playlists when exiting
 * Stats-Only Sync or completing a peer handshake so playback sync resumes without restart.
 */
export async function broadcastFullPlaybackSync(): Promise<void> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return;
  const state = usePlayerStore.getState();
  if (state.p2pConnectedClients <= 0 || isEffectiveStatsOnlyState(state)) return;

  await broadcastStateSync(true);
  await broadcastQueueSync();
  await broadcastRoutingSync(
    state.isDesktopAudioEnabled,
    state.isCompanionAudioEnabled,
    state.starredDeviceId
  );
  await broadcastPlaylistsSync();
}

export async function broadcastPlaylistsSync(): Promise<void> {
  if (!window.__TAURI_INTERNALS__) return;
  const state = usePlayerStore.getState();
  if (state.p2pConnectedClients <= 0) return;
  if (!state.tracks || state.tracks.length === 0) {
    // Local library not loaded yet; avoid sending empty tracks to peers
    return;
  }
  const trackMap = new Map<string, Track>(state.tracks.map((t) => [t.id, t]));

  const playlistDtos: SyncPlaylistDto[] = state.playlists.map((pl) => ({
    id: pl.id,
    name: pl.name,
    createdAt: pl.createdAt,
    customCoverUri: pl.customCoverUri ?? null,
    tracks: (pl.trackIds || [])
      .map((tid) => trackMap.get(tid))
      .filter((t): t is Track => !!t)
      .map((t) => ({
        title: t.title || '',
        artist: t.artist || '',
        filename: (t.path || '').replace(/\\/g, '/').split('/').pop() || '',
      })),
  }));

  await broadcastP2pFrame({
    type: 'playlist_sync',
    playlists: playlistDtos,
  });
}

export async function broadcastLibraryManifest(): Promise<void> {
  if (!window.__TAURI_INTERNALS__) return;
  const state = usePlayerStore.getState();
  if (!state.tracks || state.tracks.length === 0) return;

  const tracks = state.tracks.map((t) => {
    const fn = t.path ? t.path.replace(/\\/g, '/').split('/').pop() || '' : '';
    return {
      filename: fn,
      title: t.title || '',
      artist: t.artist || '',
      sizeBytes: (t as any).size_bytes || 25_000_000,
      durationSecs: t.duration_secs || 0,
    };
  });

  await broadcastP2pFrame({
    type: 'manifest_resp',
    tracks,
  }).catch(console.error);
}

export async function broadcastTrackNotFound(
  trackTitle: string,
  trackArtist: string,
  trackFilename: string
): Promise<void> {
  await broadcastP2pFrame({
    type: 'track_not_found',
    trackTitle,
    trackArtist,
    trackFilename,
  });
}

export async function sendP2pFile(filePath: string, fileId: string): Promise<void> {
  if (!window.__TAURI_INTERNALS__) return;
  await invoke('send_p2p_file', { filePath, fileId });
}

export async function fetchP2pSyncInfo(): Promise<P2pSyncInfo> {
  return await invoke<P2pSyncInfo>('get_p2p_sync_info');
}

export async function regenerateP2pToken(): Promise<P2pSyncInfo> {
  return await invoke<P2pSyncInfo>('regenerate_p2p_pairing_token');
}

export async function sendP2pStatsSync(): Promise<number> {
  return await invoke<number>('send_p2p_stats_sync');
}

export async function setP2pActiveDevice(deviceId: string): Promise<void> {
  if (isEffectiveStatsOnlyState()) return;
  await invoke('set_p2p_active_device', { deviceId });
}

export async function setP2pStatsOnlySync(statsOnly: boolean): Promise<boolean> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return statsOnly;
  return await invoke<boolean>('set_p2p_stats_only_sync', { statsOnly });
}

export async function getP2pStatsOnlySync(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return false;
  return await invoke<boolean>('get_p2p_stats_only_sync');
}

export async function discoverP2pPeers(): Promise<DiscoveredPeerDto[]> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return [];
  return await invoke<DiscoveredPeerDto[]>('discover_p2p_peers');
}

export async function resolveP2pPeer(
  deviceId: string | null | undefined,
  fallbackHost: string,
  fallbackPort: number,
  deviceName?: string
): Promise<ResolvedPeerEndpointDto | null> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return null;
  return await invoke<ResolvedPeerEndpointDto | null>('resolve_p2p_peer', {
    deviceId: deviceId || null,
    fallbackHost,
    fallbackPort,
    deviceName: deviceName || null,
  });
}

export interface AdbReverseResult {
  success: boolean;
  message: string;
  device_found: boolean;
}

export async function setupAdbReverse(): Promise<AdbReverseResult> {
  return await invoke<AdbReverseResult>('setup_adb_reverse');
}

export async function broadcastRoutingSync(
  isDesktopEnabled: boolean,
  isCompanionEnabled: boolean,
  starredDeviceId?: string
): Promise<void> {
  if (isEffectiveStatsOnlyState()) return;
  await broadcastP2pFrame({
    type: 'routing_sync',
    isDesktopEnabled,
    isCompanionEnabled,
    starredDeviceId,
  });
}
