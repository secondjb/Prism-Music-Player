import { invoke } from '@tauri-apps/api/core';
import { RepeatMode, Track } from '../types/player';
import { sanitizeTrackForStorage } from '../store/usePlayerStore';

export interface PersistedQueueItemDto {
  trackId: string;
  trackPath: string;
  fallbackJson: string | null;
}

export interface PersistedPlaybackStateDto {
  currentTrackId: string | null;
  currentTrackPath: string | null;
  currentTrackJson: string | null;
  currentIndex: number;
  positionSecs: number;
  durationSecs: number;
  shuffleEnabled: boolean;
  repeatMode: string;
  queue: PersistedQueueItemDto[];
  userQueue: PersistedQueueItemDto[];
}

export interface HydratedPlaybackState {
  queue: Track[];
  userQueue: Track[];
  currentTrack: Track | null;
  currentIndex: number;
  currentTime: number;
  duration: number;
  shuffleEnabled: boolean;
  repeatMode: RepeatMode;
}

let queueSaveTimer: ReturnType<typeof setTimeout> | null = null;
let lastPositionSaveAt = 0;

function toQueueItemDto(track: Track, libraryIdSet?: Set<string>): PersistedQueueItemDto {
  const inLibrary = libraryIdSet ? libraryIdSet.has(track.id) : false;
  return {
    trackId: track.id,
    trackPath: track.path,
    fallbackJson: inLibrary ? null : JSON.stringify(sanitizeTrackForStorage(track)),
  };
}

export function scheduleSavePlaybackQueue(state: {
  tracks: Track[];
  queue: Track[];
  userQueue: Track[];
  currentIndex: number;
  currentTrack: Track | null;
  shuffleEnabled: boolean;
  repeatMode: RepeatMode;
}): void {
  if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) return;

  if (queueSaveTimer) {
    clearTimeout(queueSaveTimer);
  }
  queueSaveTimer = setTimeout(() => {
    queueSaveTimer = null;
    const libraryIdSet = new Set(state.tracks.map((t) => t.id));
    const queue = (state.queue || []).map((t) => toQueueItemDto(t, libraryIdSet));
    const userQueue = (state.userQueue || []).map((t) => toQueueItemDto(t, libraryIdSet));
    const cur = state.currentTrack;
    const curInLib = cur ? libraryIdSet.has(cur.id) : false;

    invoke('save_playback_queue', {
      queue,
      userQueue,
      currentIndex: state.currentIndex,
      currentTrackId: cur?.id ?? null,
      currentTrackPath: cur?.path ?? null,
      currentTrackJson: cur && !curInLib ? JSON.stringify(sanitizeTrackForStorage(cur)) : null,
      shuffleEnabled: state.shuffleEnabled,
      repeatMode: state.repeatMode,
    }).catch((e) => {
      console.warn('[playbackPersistence] Failed to save playback queue:', e);
    });
  }, 400);
}

export function scheduleSavePlaybackPosition(
  positionSecs: number,
  durationSecs: number,
  immediate = false
): void {
  if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) return;
  const now = Date.now();
  if (!immediate && now - lastPositionSaveAt < 5000) return;
  lastPositionSaveAt = now;

  invoke('save_playback_position', {
    positionSecs: Math.max(0, positionSecs || 0),
    durationSecs: Math.max(0, durationSecs || 0),
  }).catch((e) => {
    console.warn('[playbackPersistence] Failed to save playback position:', e);
  });
}

function resolveItem(
  item: PersistedQueueItemDto,
  byId: Map<string, Track>,
  byPath: Map<string, Track>
): Track | null {
  const found = byId.get(item.trackId) || byPath.get(item.trackPath);
  if (found) return found;
  if (item.fallbackJson) {
    try {
      return JSON.parse(item.fallbackJson) as Track;
    } catch {
      return null;
    }
  }
  return null;
}

export async function hydratePlaybackFromDb(savedTracks: Track[]): Promise<HydratedPlaybackState | null> {
  if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) return null;

  const byId = new Map<string, Track>();
  const byPath = new Map<string, Track>();
  for (const t of savedTracks) {
    byId.set(t.id, t);
    byPath.set(t.path, t);
  }

  let dto: PersistedPlaybackStateDto | null = null;
  try {
    dto = await invoke<PersistedPlaybackStateDto | null>('load_playback_state');
  } catch (e) {
    console.warn('[playbackPersistence] load_playback_state failed:', e);
  }

  if (dto) {
    const queue = dto.queue
      .map((item) => resolveItem(item, byId, byPath))
      .filter((t): t is Track => t !== null);
    const userQueue = dto.userQueue
      .map((item) => resolveItem(item, byId, byPath))
      .filter((t): t is Track => t !== null);

    let currentTrack: Track | null = null;
    if (dto.currentTrackId || dto.currentTrackPath) {
      currentTrack =
        (dto.currentTrackId ? byId.get(dto.currentTrackId) : undefined) ||
        (dto.currentTrackPath ? byPath.get(dto.currentTrackPath) : undefined) ||
        null;
      if (!currentTrack && dto.currentTrackJson) {
        try {
          currentTrack = JSON.parse(dto.currentTrackJson) as Track;
        } catch {}
      }
    }

    const repeatMode: RepeatMode =
      dto.repeatMode === 'one' || dto.repeatMode === 'all' ? dto.repeatMode : 'off';

    let normalizedIndex = dto.currentIndex;
    if (
      normalizedIndex < 0 ||
      normalizedIndex >= queue.length ||
      (currentTrack && queue[normalizedIndex]?.id !== currentTrack.id)
    ) {
      const matchedIdx = currentTrack ? queue.findIndex((t) => t.id === currentTrack!.id) : -1;
      normalizedIndex = matchedIdx >= 0 ? matchedIdx : queue.length > 0 ? 0 : -1;
    }

    return {
      queue,
      userQueue,
      currentTrack: currentTrack ?? (normalizedIndex >= 0 ? queue[normalizedIndex] : null),
      currentIndex: normalizedIndex,
      currentTime: dto.positionSecs || 0,
      duration: dto.durationSecs || currentTrack?.duration_secs || 0,
      shuffleEnabled: Boolean(dto.shuffleEnabled),
      repeatMode,
    };
  }

  // One-time migration from legacy localStorage prism-music-player-store
  try {
    const raw = localStorage.getItem('prism-music-player-store');
    if (raw) {
      const parsed = JSON.parse(raw);
      const legacy = parsed?.state;
      if (legacy && (Array.isArray(legacy.queue) || legacy.currentTrack)) {
        const legacyQueue: Track[] = Array.isArray(legacy.queue) ? legacy.queue : [];
        const legacyUserQueue: Track[] = Array.isArray(legacy.userQueue) ? legacy.userQueue : [];
        const resolvedQueue = legacyQueue.map((t) => byId.get(t.id) || byPath.get(t.path) || t);
        const resolvedUserQueue = legacyUserQueue.map((t) => byId.get(t.id) || byPath.get(t.path) || t);
        const cur: Track | null = legacy.currentTrack
          ? byId.get(legacy.currentTrack.id) || byPath.get(legacy.currentTrack.path) || legacy.currentTrack
          : null;
        const repeatMode: RepeatMode =
          legacy.repeatMode === 'one' || legacy.repeatMode === 'all' ? legacy.repeatMode : 'off';

        const migrated: HydratedPlaybackState = {
          queue: resolvedQueue,
          userQueue: resolvedUserQueue,
          currentTrack: cur,
          currentIndex: typeof legacy.currentIndex === 'number' ? legacy.currentIndex : -1,
          currentTime: typeof legacy.currentTime === 'number' ? legacy.currentTime : 0,
          duration: cur?.duration_secs || 0,
          shuffleEnabled: Boolean(legacy.shuffleEnabled),
          repeatMode,
        };

        scheduleSavePlaybackQueue({
          tracks: savedTracks,
          queue: migrated.queue,
          userQueue: migrated.userQueue,
          currentIndex: migrated.currentIndex,
          currentTrack: migrated.currentTrack,
          shuffleEnabled: migrated.shuffleEnabled,
          repeatMode: migrated.repeatMode,
        });
        scheduleSavePlaybackPosition(migrated.currentTime, migrated.duration, true);

        return migrated;
      }
    }
  } catch {}

  return null;
}
