import { useEffect, useRef } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  broadcastStateSync,
  broadcastFullPlaybackSync,
  broadcastPlaylistsSync,
  broadcastLibraryManifest,
  broadcastTrackNotFound,
  cancelPendingStateSync,
  sendP2pFile,
  isEffectiveStatsOnlyState,
  setP2pStatsOnlySync,
  fetchP2pSyncInfo,
} from '../utils/p2pSync';
import { remoteP2pClient } from '../utils/remoteP2pClient';
import { scheduleSavePlaybackQueue, scheduleSavePlaybackPosition } from '../utils/playbackPersistence';
import { isAppHidden, subscribeAppVisibility } from '../utils/windowVisibility';

interface UseAudioPlaybackOptions {
  trackArt?: string | null;
}

/**
 * Centralized audio playback and hardware integration hook.
 * Decouples high-frequency state updates (currentTime) from UI components,
 * while managing audio engine polling, track auto-advance, Windows SMTC / MediaSession,
 * sleep timer ticks, and global keyboard shortcuts.
 */
let lastCompanionConnectTime = 0;

export function useAudioPlayback({ trackArt }: UseAudioPlaybackOptions = {}) {
  // Low-frequency subscriptions only
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const showLyricsFullscreen = usePlayerStore((s) => s.showLyricsFullscreen);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const sleepTimerActive = usePlayerStore((s) => s.sleepTimer.active);
  const sleepTimerMode = usePlayerStore((s) => s.sleepTimer.mode);
  const tickSleepTimerSecond = usePlayerStore((s) => s.tickSleepTimerSecond);
  const p2pConnectedClients = usePlayerStore((s) => s.p2pConnectedClients);
  const statsOnlySync = usePlayerStore((s) => s.statsOnlySync);
  const peerStatsOnlySync = usePlayerStore((s) => s.peerStatsOnlySync);
  const effectiveStatsOnly = statsOnlySync || peerStatsOnlySync;

  // Auto-sync backend next track whenever queue or playback state changes
  useEffect(() => {
    const unsub = usePlayerStore.subscribe((state, prevState) => {
      if (
        state.userQueue !== prevState.userQueue ||
        state.queue !== prevState.queue ||
        state.currentIndex !== prevState.currentIndex ||
        state.repeatMode !== prevState.repeatMode ||
        state.shuffleEnabled !== prevState.shuffleEnabled ||
        state.linkedTracks !== prevState.linkedTracks ||
        state.alwaysGaplessForLinkedSongs !== prevState.alwaysGaplessForLinkedSongs ||
        state.alwaysGaplessSongIds !== prevState.alwaysGaplessSongIds ||
        state.currentTrack !== prevState.currentTrack ||
        state.replayGainMode !== prevState.replayGainMode
      ) {
        state.syncNextTrackToBackend();
      }

      const wasEffectiveStatsOnly = isEffectiveStatsOnlyState(prevState);
      const nowEffectiveStatsOnly = isEffectiveStatsOnlyState(state);

      if (!wasEffectiveStatsOnly && nowEffectiveStatsOnly) {
        cancelPendingStateSync();
      }

      const hasImmediateStateChange =
        state.currentTrack !== prevState.currentTrack ||
        state.isPlaying !== prevState.isPlaying ||
        state.repeatMode !== prevState.repeatMode ||
        state.shuffleEnabled !== prevState.shuffleEnabled ||
        state.queue !== prevState.queue ||
        state.userQueue !== prevState.userQueue ||
        state.currentIndex !== prevState.currentIndex ||
        state.p2pActiveDeviceId !== prevState.p2pActiveDeviceId;

      if (!nowEffectiveStatsOnly) {
        if (hasImmediateStateChange) {
          broadcastStateSync(true);
        } else if (state.volume !== prevState.volume) {
          broadcastStateSync(false);
        }
      }

      if (state.statsOnlySync !== prevState.statsOnlySync) {
        const exitedLocalStatsOnly = prevState.statsOnlySync && !state.statsOnlySync;
        setP2pStatsOnlySync(state.statsOnlySync)
          .then((stillEffective) => {
            if (exitedLocalStatsOnly && !stillEffective && !isEffectiveStatsOnlyState()) {
              broadcastFullPlaybackSync().catch(() => {});
            }
          })
          .catch(() => {});
        remoteP2pClient.setLocalStatsOnly(state.statsOnlySync).catch(() => {});
      }

      if (state.playlists !== prevState.playlists) {
        broadcastPlaylistsSync();
      }

      if (
        state.queue !== prevState.queue ||
        state.userQueue !== prevState.userQueue ||
        state.currentIndex !== prevState.currentIndex ||
        state.currentTrack !== prevState.currentTrack ||
        state.shuffleEnabled !== prevState.shuffleEnabled ||
        state.repeatMode !== prevState.repeatMode
      ) {
        scheduleSavePlaybackQueue(state);
      }

      if (prevState.isPlaying && !state.isPlaying) {
        scheduleSavePlaybackPosition(state.currentTime, state.duration, true);
      }
    });
    return unsub;
  }, []);

  // Listen for event-driven audio output device changes from Rust (IMMNotificationClient)
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listen<string>('audio-device-changed', (event) => {
      if (event.payload) {
        usePlayerStore.getState().setActiveAudioDeviceName(event.payload);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    invoke<any>('get_audio_output_details', { forceRefresh: false })
      .then((details) => {
        if (!disposed && details && details.active_device_name) {
          usePlayerStore.getState().setActiveAudioDeviceName(details.active_device_name);
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const isTransitioningRef = useRef(false);
  const lastPosRef = useRef(-1);
  const stallCountRef = useRef(0);

  useEffect(() => {
    isTransitioningRef.current = false;
    lastPosRef.current = -1;
    stallCountRef.current = 0;
  }, [currentTrack?.id]);

  // Continuous audio engine position polling & auto-advance (runs globally regardless of page/tab)
  useEffect(() => {
    if (!isPlaying || !window.__TAURI_INTERNALS__) return;
    const pollInterval = showLyricsFullscreen || activeTab === 'lyrics' ? 150 : 250;
    let lastTick = performance.now();
    let tickCount = 0;
    let accumulatedIpc = 0;
    let accumulatedUpdate = 0;

    const pollTick = async () => {
      const hidden = isAppHidden();
      const s = usePlayerStore.getState();
      if (hidden && (s.p2pConnectedClients === 0 || isEffectiveStatsOnlyState(s))) return;

      const tickStart = performance.now();
      const intervalJitter = tickStart - lastTick - pollInterval;
      lastTick = tickStart;

      try {
        const ipcStart = performance.now();
        const res: any = await invoke('get_playback_position');
        const ipcEnd = performance.now();
        const ipcDuration = ipcEnd - ipcStart;

        const pos = Array.isArray(res) ? res[0] : res;
        const durFromRust = Array.isArray(res) ? res[1] : 0;
        if (typeof pos === 'number' && !isNaN(pos) && pos >= 0) {
          const updateStart = performance.now();
          const state = usePlayerStore.getState();

          // Seek debouncing: if a manual seek occurred recently (< 650ms)
          // and the backend hasn't caught up to within 0.8s of the target yet,
          // ignore the stale position tick to avoid UI snapback / rubber-banding.
          const timeSinceSeek = performance.now() - (state.lastSeekTime || 0);
          if (timeSinceSeek < 650 && Math.abs(pos - (state.lastSeekTarget ?? state.currentTime)) > 0.8) {
            return;
          }

          const effectiveDur =
            durFromRust > 0 ? durFromRust : state.currentTrack?.duration_secs || state.duration || 0;

          // Skip expensive React renders when app is minimized/hidden
          if (!hidden) {
            usePlayerStore.setState({
              currentTime: pos,
              ...(effectiveDur > 0 ? { duration: effectiveDur } : {}),
            });
          }
          scheduleSavePlaybackPosition(pos, effectiveDur);
          const updateEnd = performance.now();
          const updateDuration = updateEnd - updateStart;

          if (import.meta.env.DEV) {
            accumulatedIpc += ipcDuration;
            accumulatedUpdate += updateDuration;
            tickCount++;

            if (ipcDuration > 10 || updateDuration > 10) {
              console.warn(
                `[Perf:useAudioPlayback:SPIKE] Slow tick: IPC=${ipcDuration.toFixed(2)}ms, StateUpdate=${updateDuration.toFixed(2)}ms, Jitter=${intervalJitter.toFixed(1)}ms`
              );
            } else if (tickCount % 20 === 0) {
              console.log(
                `[Perf:useAudioPlayback:Avg] Avg IPC=${(accumulatedIpc / tickCount).toFixed(2)}ms, Avg Update=${(accumulatedUpdate / tickCount).toFixed(2)}ms, Jitter=${intervalJitter.toFixed(1)}ms (${tickCount} ticks)`
              );
              accumulatedIpc = 0;
              accumulatedUpdate = 0;
              tickCount = 0;
            }
          } else {
            tickCount++;
          }

          const dur = effectiveDur;

          // Detect if playback position has stalled near end of track (stream EOF)
          if (dur > 1 && pos >= dur - 1.5) {
            if (lastPosRef.current >= 0 && Math.abs(pos - lastPosRef.current) < 0.03) {
              stallCountRef.current += 1;
            } else {
              stallCountRef.current = 0;
            }
          } else {
            stallCountRef.current = 0;
          }

          // Halt before transition if sleep timer expiring on last track
          const activeSleepTimer = state.sleepTimer;
          if (activeSleepTimer.active && activeSleepTimer.mode === 'tracks' && activeSleepTimer.remainingTracks <= 1) {
            if (effectiveDur > 1 && pos >= effectiveDur - 0.7) {
              state.pause();
              usePlayerStore.setState({
                sleepTimer: { active: false, mode: 'tracks', remainingSeconds: 0, remainingTracks: 0 }
              });
              broadcastStateSync(true);
            }
          }

          // Periodic P2P Companion state sync update
          if (tickCount % 4 === 0 || hidden) {
            broadcastStateSync();
          }
          lastPosRef.current = pos;

        }
      } catch (e) {
        // Ignored
      }
    };

    let interval: ReturnType<typeof setInterval> | null = null;
    const startIntervalForState = (hidden: boolean) => {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
      if (hidden) {
        // When minimized, only poll at 1s if a P2P companion is actively connected and playback sync is enabled
        if (p2pConnectedClients > 0 && !effectiveStatsOnly) {
          interval = setInterval(pollTick, 1000);
        }
      } else {
        pollTick();
        interval = setInterval(pollTick, pollInterval);
      }
    };

    startIntervalForState(isAppHidden());
    const unsubVis = subscribeAppVisibility(startIntervalForState);
    return () => {
      if (interval) clearInterval(interval);
      unsubVis();
    };
  }, [isPlaying, nextTrack, showLyricsFullscreen, activeTab, p2pConnectedClients, effectiveStatsOnly]);

  // Sleep timer interval tick (runs globally)
  useEffect(() => {
    if (!sleepTimerActive || sleepTimerMode !== 'time') return;
    const interval = setInterval(() => {
      tickSleepTimerSecond();
    }, 1000);
    return () => clearInterval(interval);
  }, [sleepTimerActive, sleepTimerMode, tickSleepTimerSecond]);

  // Sync MediaSession metadata for Windows System Media Transport Controls (SMTC)
  useEffect(() => {
    if (window.__TAURI_INTERNALS__ && currentTrack) {
      invoke('update_media_controls_metadata', {
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || '',
        durationSecs: currentTrack.duration_secs || null,
      }).catch(() => {});
    }

    if (!('mediaSession' in navigator)) return;

    if (currentTrack) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || '',
        artwork: trackArt ? [{ src: trackArt, sizes: '512x512', type: 'image/png' }] : [],
      });
    } else {
      navigator.mediaSession.metadata = null;
    }
  }, [currentTrack, trackArt]);

  // Sync MediaSession & SMTC playback state independently from metadata
  useEffect(() => {
    if (window.__TAURI_INTERNALS__) {
      invoke('update_media_controls_playback', { isPlaying }).catch(() => {});
    }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    }
  }, [isPlaying]);

  // MediaSession Action Handlers
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;

    const actionHandlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => usePlayerStore.getState().resume()],
      ['pause', () => usePlayerStore.getState().pause()],
      ['previoustrack', () => usePlayerStore.getState().previousTrack()],
      ['nexttrack', () => usePlayerStore.getState().nextTrack()],
      [
        'seekto',
        (details) => {
          if (typeof details.seekTime === 'number') {
            usePlayerStore.getState().seek(details.seekTime);
          }
        },
      ],
    ];

    for (const [action, handler] of actionHandlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (e) {
        // Action not supported
      }
    }

    return () => {
      for (const [action] of actionHandlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch (e) {
          // Ignored
        }
      }
    };
  }, []);

  // Global hardware & keyboard media shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        usePlayerStore.getState().togglePlay();
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('contextmenu', handleContextMenu);

    const handleGlobalDrag = (e: DragEvent) => {
      e.preventDefault();
    };

    // Tauri/WebView2 global drag interception fix
    window.addEventListener('dragover', handleGlobalDrag, false);
    window.addEventListener('drop', handleGlobalDrag, false);

    let disposed = false;
    const unlistens: (() => void)[] = [];
    const registerListen = <T,>(
      event: string,
      handler: (e: { payload: T }) => void
    ) => {
      listen<T>(event, handler).then((unlistenFn) => {
        if (disposed) {
          unlistenFn();
        } else {
          unlistens.push(unlistenFn);
        }
      });
    };

    const pendingAnalysisUpdates = new Map<string, { bpm?: number; key?: string }>();
    let pendingAnalysisProgress: { current: number; total: number } | null = null;
    let analysisFlushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushAnalysisBatch = () => {
      if (analysisFlushTimer !== null) {
        clearTimeout(analysisFlushTimer);
        analysisFlushTimer = null;
      }
      if (disposed) return;

      const progressSnapshot = pendingAnalysisProgress;
      pendingAnalysisProgress = null;

      const store = usePlayerStore.getState();
      const currentTracks = Array.isArray(store.tracks) ? store.tracks : [];
      if (currentTracks.length === 0 || store.includedDirectories.length === 0) {
        pendingAnalysisUpdates.clear();
        usePlayerStore.setState({ audioAnalysisProgress: null });
        return;
      }

      if (pendingAnalysisUpdates.size > 0) {
        const updatesSnapshot = new Map(pendingAnalysisUpdates);
        pendingAnalysisUpdates.clear();
        let changed = false;
        const updatedTracks = currentTracks.map((t) => {
          const patch = updatesSnapshot.get(t.id);
          if (!patch) return t;
          changed = true;
          return {
            ...t,
            ...(patch.bpm !== undefined ? { bpm: patch.bpm } : {}),
            ...(patch.key !== undefined ? { key: patch.key } : {}),
          };
        });

        usePlayerStore.setState({
          ...(changed ? { tracks: updatedTracks } : {}),
          ...(progressSnapshot ? { audioAnalysisProgress: progressSnapshot } : {}),
        });
      } else if (progressSnapshot) {
        usePlayerStore.setState({ audioAnalysisProgress: progressSnapshot });
      }
    };

    if (window.__TAURI_INTERNALS__) {
      registerListen('track-transitioned', () => {
        usePlayerStore.getState().onTrackTransitioned();
      });

      registerListen('track-finished', () => {
        usePlayerStore.getState().nextTrack(false);
      });

      registerListen<{ current: number; total: number; track_id: string; bpm?: number; key?: string; is_finished?: boolean }>(
        'audio_analysis_progress',
        (e) => {
          const { current, total, track_id, bpm, key, is_finished } = e.payload;
          pendingAnalysisProgress = { current, total };
          if (bpm !== undefined || key !== undefined) {
            const existing = pendingAnalysisUpdates.get(track_id) || {};
            pendingAnalysisUpdates.set(track_id, {
              ...existing,
              ...(bpm !== undefined ? { bpm } : {}),
              ...(key !== undefined ? { key } : {}),
            });
          }
          if (is_finished || (total > 0 && current >= total)) {
            flushAnalysisBatch();
          } else if (analysisFlushTimer === null) {
            analysisFlushTimer = setTimeout(flushAnalysisBatch, 250);
          }
        }
      );

      registerListen<any[]>('audio_analysis_completed', (e) => {
        if (analysisFlushTimer !== null) {
          clearTimeout(analysisFlushTimer);
          analysisFlushTimer = null;
        }
        pendingAnalysisUpdates.clear();
        pendingAnalysisProgress = null;
        if (
          Array.isArray(e.payload) &&
          e.payload.length > 0 &&
          usePlayerStore.getState().includedDirectories.length > 0
        ) {
          usePlayerStore.setState({
            tracks: e.payload,
            audioAnalysisProgress: null,
          });
        } else {
          usePlayerStore.setState({ audioAnalysisProgress: null });
        }
      });

      registerListen<string>('media-control', (event) => {
        const store = usePlayerStore.getState();
        switch (event.payload) {
          case 'play':
            store.resume();
            break;
          case 'pause':
            if (store.isPlaying) {
              store.pause();
            } else {
              store.resume();
            }
            break;
          case 'toggle':
            store.togglePlay();
            break;
          case 'next':
            store.nextTrack();
            break;
          case 'previous':
            store.previousTrack();
            break;
        }
      });

      registerListen('media-prev', () => {
        usePlayerStore.getState().previousTrack();
      });

      registerListen('media-toggle', () => {
        usePlayerStore.getState().togglePlay();
      });

      registerListen('media-next', () => {
        usePlayerStore.getState().nextTrack();
      });

      // P2P Companion remote command handling
      registerListen('p2p-command', (event: any) => {
        const store = usePlayerStore.getState();
        if (isEffectiveStatsOnlyState(store)) return;
        const { action, seekPositionMs, volume, repeatMode, trackFilename, trackTitle, trackArtist, queueFilenames, index, fromIndex, toIndex } = event.payload || {};
        switch (action) {
          case 'CLEAR_QUEUE': {
            store.clearQueue();
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          }
          case 'REMOVE_FROM_USER_QUEUE': {
            const idx = typeof index === 'number' ? index : fromIndex;
            if (typeof idx === 'number' && idx >= 0) {
              store.removeFromUserQueue(idx);
              setTimeout(() => broadcastStateSync(true), 30);
            }
            break;
          }
          case 'REMOVE_FROM_QUEUE': {
            const idx = typeof index === 'number' ? index : fromIndex;
            if (typeof idx === 'number' && idx >= 0) {
              const currentQ = store.queue || [];
              if (idx < currentQ.length) {
                const newQ = currentQ.filter((_, i) => i !== idx);
                let newIndex = store.currentIndex;
                if (idx < newIndex) {
                  newIndex = Math.max(0, newIndex - 1);
                } else if (idx === newIndex) {
                  newIndex = Math.min(newIndex, newQ.length - 1);
                }
                usePlayerStore.setState({ queue: newQ, currentIndex: newIndex });
                setTimeout(() => broadcastStateSync(true), 30);
              }
            }
            break;
          }
          case 'REORDER_USER_QUEUE': {
            if (typeof fromIndex === 'number' && typeof toIndex === 'number') {
              store.reorderUserQueue(fromIndex, toIndex);
              setTimeout(() => broadcastStateSync(true), 30);
            }
            break;
          }
          case 'REORDER_CONTEXT_QUEUE': {
            if (typeof fromIndex === 'number' && typeof toIndex === 'number') {
              store.reorderContextQueue(fromIndex, toIndex);
              setTimeout(() => broadcastStateSync(true), 30);
            }
            break;
          }
          case 'PLAY_TRACK': {
            const normalize = (s?: string) => (s || '').toLowerCase().trim();
            const targetFn = trackFilename ? normalize(trackFilename) : '';
            const targetTitle = normalize(trackTitle);
            const targetArtist = normalize(trackArtist);

            const allTracks = store.tracks || [];
            let matchedTrack = allTracks.find((t) => {
              if (targetFn) {
                const fn = normalize(t.path ? t.path.replace(/\\/g, "/").split("/").pop() : "");
                if (fn && fn === targetFn) return true;
              }
              if (targetTitle && normalize(t.title) === targetTitle) {
                if (!targetArtist || normalize(t.artist).includes(targetArtist) || targetArtist.includes(normalize(t.artist))) {
                  return true;
                }
              }
              return false;
            });

            if (!matchedTrack && store.queue && store.queue.length > 0) {
              matchedTrack = store.queue.find((t) => {
                if (targetFn) {
                  const fn = normalize(t.path ? t.path.replace(/\\/g, "/").split("/").pop() : "");
                  if (fn && fn === targetFn) return true;
                }
                if (targetTitle && normalize(t.title) === targetTitle) return true;
                return false;
              });
            }

            if (!matchedTrack && targetTitle) {
              matchedTrack = allTracks.find((t) => normalize(t.title) === targetTitle) || (store.queue || []).find((t) => normalize(t.title) === targetTitle);
            }
            if (matchedTrack) {
              let contextTracks: any[] = [];
              if (Array.isArray(queueFilenames) && queueFilenames.length > 0) {
                const mapByFn = new Map<string, any>();
                for (const t of allTracks) {
                  const fn = normalize(t.path ? t.path.replace(/\\/g, "/").split("/").pop() : "");
                  if (fn) mapByFn.set(fn, t);
                  const tit = normalize(t.title);
                  if (tit) mapByFn.set(tit, t);
                }
                for (const qf of queueFilenames) {
                  const found = mapByFn.get(normalize(qf));
                  if (found) contextTracks.push(found);
                }
              }
              if (contextTracks.length === 0) {
                contextTracks = allTracks;
              }

              if (store.currentTrack && store.currentTrack.id === matchedTrack.id) {
                if (Array.isArray(queueFilenames) && queueFilenames.length > 0 && contextTracks.length > 0) {
                  usePlayerStore.setState({ queue: contextTracks });
                }
                if (!store.isPlaying) {
                  store.resume();
                }
              } else {
                if (Array.isArray(queueFilenames) && queueFilenames.length > 0) {
                  store.playTrack(matchedTrack, contextTracks);
                } else {
                  const queueIdx = (store.queue || []).findIndex((t) => t.id === matchedTrack.id);
                  if (queueIdx !== -1) {
                    store.playIndex(queueIdx);
                  } else {
                    store.playTrack(matchedTrack, contextTracks);
                  }
                }
              }
              if (typeof seekPositionMs === 'number' && seekPositionMs > 0) {
                setTimeout(() => {
                  usePlayerStore.getState().seek(seekPositionMs / 1000);
                }, 80);
              }
              broadcastStateSync(true);
            } else {
              broadcastTrackNotFound(trackTitle || '', trackArtist || '', trackFilename || '');
            }
            break;
          }
          case 'PLAY_NEXT':
          case 'ADD_TO_QUEUE': {
            const normalize = (s?: string) => (s || '').toLowerCase().trim();
            const targetFn = trackFilename ? normalize(trackFilename) : '';
            const targetTitle = normalize(trackTitle);
            const targetArtist = normalize(trackArtist);

            const allTracks = store.tracks || [];
            let matchedTrack = allTracks.find((t) => {
              if (targetFn) {
                const fn = normalize(t.path ? t.path.replace(/\\/g, "/").split("/").pop() : "");
                if (fn && fn === targetFn) return true;
              }
              if (targetTitle && normalize(t.title) === targetTitle) {
                if (!targetArtist || normalize(t.artist).includes(targetArtist) || targetArtist.includes(normalize(t.artist))) {
                  return true;
                }
              }
              return false;
            });

            if (!matchedTrack && targetTitle) {
              matchedTrack = allTracks.find((t) => normalize(t.title) === targetTitle);
            }

            if (matchedTrack) {
              if (action === 'PLAY_NEXT') {
                store.playNext(matchedTrack);
              } else {
                store.addToQueue(matchedTrack);
              }
              broadcastStateSync(true);
            }
            break;
          }
          case 'REQUEST_FILE_DOWNLOAD': {
            const normalize = (s?: string) => (s || '').toLowerCase().trim();
            const targetFn = trackFilename ? normalize(trackFilename) : '';
            const allTracks = store.tracks || [];
            const matched = allTracks.find((t) => {
              if (targetFn) {
                const fn = normalize(t.path ? t.path.replace(/\\/g, "/").split("/").pop() : "");
                if (fn && fn === targetFn) return true;
              }
              if (trackTitle && normalize(t.title) === normalize(trackTitle)) return true;
              return false;
            });
            if (matched && matched.path) {
              const fileId = matched.path.replace(/\\/g, '/').split('/').pop() || 'track.mp3';
              sendP2pFile(matched.path, fileId).catch(console.error);
            }
            break;
          }
          case 'PLAY':
            if (!store.isPlaying) store.resume();
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          case 'PAUSE':
            if (store.isPlaying) store.pause();
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          case 'TOGGLE_PLAY_PAUSE':
            store.togglePlay();
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          case 'SEEK':
            if (typeof seekPositionMs === 'number') {
              const targetSecs = seekPositionMs / 1000;
              const currentSecs = store.currentTime || 0;
              const timeSinceConnect = performance.now() - lastCompanionConnectTime;
              const delta = Math.abs(currentSecs - targetSecs);

              // Prevent connection-synchronization echo loops:
              // If a companion recently connected (< 3s) and sends a seek within 3s
              // of the current playback position, or if actively playing and the delta is tiny (< 0.4s),
              // ignore it to avoid interrupting the audio stream with buffer flushes / stutters.
              if (store.isPlaying) {
                if (timeSinceConnect < 3000 && delta < 3.0) {
                  console.log(
                    `[P2P Sync] Ignored redundant connect-sync seek (${targetSecs.toFixed(2)}s vs current ${currentSecs.toFixed(2)}s, delta ${delta.toFixed(2)}s)`
                  );
                  break;
                }
                if (delta < 0.4) {
                  console.log(
                    `[P2P Sync] Ignored micro-seek while playing (${targetSecs.toFixed(2)}s vs current ${currentSecs.toFixed(2)}s)`
                  );
                  break;
                }
              }

              store.seek(targetSecs);
              setTimeout(() => broadcastStateSync(true), 30);
            }
            break;
          case 'SKIP_NEXT':
            store.nextTrack(true);
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          case 'SKIP_PREVIOUS':
            store.previousTrack();
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          case 'SET_VOLUME':
            if (typeof volume === 'number') {
              store.setVolume(Math.max(0, Math.min(1, volume)));
            }
            break;
          case 'TOGGLE_SHUFFLE':
            store.toggleShuffle();
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          case 'RESHUFFLE_UPCOMING':
            store.reshuffleUpcomingContext();
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          case 'SET_REPEAT':
            if (repeatMode === 'OFF') store.setRepeatMode('off');
            else if (repeatMode === 'ALL') store.setRepeatMode('all');
            else if (repeatMode === 'ONE') store.setRepeatMode('one');
            setTimeout(() => broadcastStateSync(true), 30);
            break;
          case 'SET_SLEEP_TIMER': {
            const { sleepTimerMode, sleepTimerValue } = event.payload || {};
            if (sleepTimerMode && typeof sleepTimerValue === 'number' && sleepTimerValue > 0) {
              store.startSleepTimer(sleepTimerMode, sleepTimerValue);
            } else {
              store.cancelSleepTimer();
            }
            break;
          }
          case 'CANCEL_SLEEP_TIMER':
            store.cancelSleepTimer();
            break;
        }
      });

      // P2P Output routing sync (checkboxes & starred queue authority)
      registerListen('p2p-routing-sync', (event: any) => {
        const store = usePlayerStore.getState();
        if (isEffectiveStatsOnlyState(store)) return;
        const { isDesktopEnabled, isCompanionEnabled, starredDeviceId } = event.payload || {};
        if (typeof isDesktopEnabled === 'boolean') {
          store.setIsDesktopAudioEnabled(isDesktopEnabled);
        }
        if (typeof isCompanionEnabled === 'boolean') {
          store.setIsCompanionAudioEnabled(isCompanionEnabled);
        }
        if (starredDeviceId) {
          store.setStarredDeviceId(starredDeviceId);
        }
      });

      // P2P Companion remote playback state sync (when phone is actively playing)
      registerListen('p2p-remote-state-sync', (event: any) => {
        const state = event.payload;
        if (!state) return;
        const store = usePlayerStore.getState();
        if (isEffectiveStatsOnlyState(store)) return;
        // If desktop itself is not actively outputting audio, reflect remote playback and queue in UI
        if (!store.isPlaying && state.currentTrack) {
          const allTracks = store.tracks || [];
          const remoteTitle = (state.currentTrack.title || '').toLowerCase().trim();
          const remoteFn = (state.currentTrack.uri || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase().trim();
          const matched = allTracks.find((t) => {
            const fn = (t.path || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase().trim();
            if (remoteFn && fn && fn === remoteFn) return true;
            if (remoteTitle && (t.title || '').toLowerCase().trim() === remoteTitle) return true;
            return false;
          });
          if (matched) {
            let syncedQueue: any[] = [];
            if (Array.isArray(state.queue) && state.queue.length > 0) {
              const mapByFn = new Map<string, any>();
              for (const t of allTracks) {
                const fn = (t.path || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase().trim();
                if (fn) mapByFn.set(fn, t);
                const tit = (t.title || '').toLowerCase().trim();
                if (tit) mapByFn.set(tit, t);
              }
              for (const qt of state.queue) {
                const qFn = (qt.uri || qt.filePath || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase().trim();
                const qTit = (qt.title || '').toLowerCase().trim();
                const found = (qFn ? mapByFn.get(qFn) : null) || (qTit ? mapByFn.get(qTit) : null);
                if (found) syncedQueue.push(found);
              }
            }
            const isSameQueue =
              syncedQueue.length === store.queue.length &&
              syncedQueue.every((t, i) => t.id === store.queue[i]?.id);
            const nextQueue = syncedQueue.length > 0 && !isSameQueue ? syncedQueue : store.queue;

            usePlayerStore.setState({
              currentTrack: store.currentTrack?.id === matched.id ? store.currentTrack : matched,
              queue: nextQueue,
              currentTime: (state.positionMs || 0) / 1000,
              duration: (state.durationMs || 0) > 0 ? state.durationMs / 1000 : (matched.duration_secs || store.duration),
            });
          }
        }
      });

      // P2P Companion audio output target handoff (desktop vs android companion)
      registerListen('p2p-swap-device', (event: any) => {
        const store = usePlayerStore.getState();
        if (isEffectiveStatsOnlyState(store)) return;
        const { targetDeviceId } = event.payload || {};
        store.setP2pActiveDeviceId(targetDeviceId);
        if (targetDeviceId === 'local' || targetDeviceId === 'android') {
          // Playback handed off to Android companion -> pause desktop engine
          if (store.isPlaying) {
            store.togglePlay();
          }
        } else if (targetDeviceId === 'desktop') {
          // Playback returned to desktop -> resume if paused
          if (!store.isPlaying) {
            if (store.currentTrack) {
              store.playTrack(store.currentTrack, store.queue);
              if (store.currentTime > 0) {
                setTimeout(() => {
                  usePlayerStore.getState().seek(store.currentTime);
                }, 80);
              }
            } else {
              store.togglePlay();
            }
          }
        }
        broadcastStateSync(true);
      });

      // P2P Companion requested instantaneous state sync (e.g. after handshake approval)
      registerListen('p2p-request-state-sync', () => {
        lastCompanionConnectTime = performance.now();
        if (isEffectiveStatsOnlyState()) return;
        broadcastFullPlaybackSync().catch(() => {});
      });

      // P2P Sync Mode reconciliation updates from peer
      registerListen<{ statsOnly?: boolean; senderDeviceId?: string }>('p2p-sync-mode-update', (event) => {
        const peerFlag = Boolean(event.payload?.statsOnly);
        const store = usePlayerStore.getState();
        const wasEffective = isEffectiveStatsOnlyState(store);
        store.setPeerStatsOnlySync(peerFlag);
        const nowEffective = isEffectiveStatsOnlyState(usePlayerStore.getState());
        if (!wasEffective && nowEffective) {
          cancelPendingStateSync();
        } else if (wasEffective && !nowEffective) {
          broadcastFullPlaybackSync().catch(() => {});
        }
      });

      // P2P Network / DHCP IP refresh notifications from Rust watchdog
      registerListen<string>('p2p-network-changed', () => {
        fetchP2pSyncInfo()
          .then((info) => {
            usePlayerStore.getState().setP2pSyncInfo(info);
            if (info.device_id) remoteP2pClient.setLocalDeviceId(info.device_id);
          })
          .catch(() => {});
      });

      // P2P Companion playlist synchronization
      registerListen('p2p-playlist-sync', (event: any) => {
        const { playlists } = event.payload || {};
        if (Array.isArray(playlists)) {
          usePlayerStore.getState().syncIncomingPlaylists(playlists);
        }
      });

      // P2P Companion library manifest diff request
      registerListen('p2p-manifest-req', () => {
        broadcastLibraryManifest().catch(console.error);
      });

      // P2P Companion file chunk transfer completed
      registerListen('p2p-file-received', (event: any) => {
        console.log('[P2P Sync] Incoming audio file received from companion:', event.payload);
        const store = usePlayerStore.getState();
        store.rescanConfiguredLibraries?.();
      });

      // P2P Connected companion device count updates
      registerListen('p2p-client-count-changed', (event: any) => {
        lastCompanionConnectTime = performance.now();
        const count = typeof event.payload === 'number' ? event.payload : 0;
        usePlayerStore.getState().setP2pConnectedClients(count);
        if (count > 0) {
          setTimeout(() => {
            broadcastLibraryManifest().catch(console.error);
            if (!isEffectiveStatsOnlyState()) {
              broadcastPlaylistsSync().catch(console.error);
            }
          }, 300);
        }
      });

      // P2P Companion device paired event
      registerListen('p2p-client-paired', (event: any) => {
        lastCompanionConnectTime = performance.now();
        const { deviceName, clientVersion, deviceId } = event.payload || {};
        usePlayerStore.getState().addP2pPairedClient({
          name: deviceName || 'Companion Device',
          version: clientVersion || '1.0.0',
          pairedAt: Date.now(),
          deviceId: deviceId || undefined,
        });
        setTimeout(() => {
          broadcastLibraryManifest().catch(console.error);
          if (!isEffectiveStatsOnlyState()) {
            broadcastPlaylistsSync().catch(console.error);
          }
        }, 300);
      });

      remoteP2pClient.setLocalStatsOnly(usePlayerStore.getState().statsOnlySync).catch(() => {});
      remoteP2pClient.setOnHostResolved((host) => {
        usePlayerStore.getState().saveRemoteHost(host);
      });

      registerListen<{
        current: number;
        total: number;
        path: string;
        replay_gain_db: number | null;
        replay_gain_peak: number | null;
        error: string | null;
        is_finished: boolean;
      }>('replaygain-scan-progress', (event) => {
        const { current, total, path, replay_gain_db, replay_gain_peak, is_finished } =
          event.payload;
        usePlayerStore.getState().setReplayGainScanProgress({
          current,
          total,
          path,
          isFinished: is_finished,
        });
        if (replay_gain_db != null) {
          usePlayerStore.getState().updateTrackReplayGain(path, replay_gain_db, replay_gain_peak);
        }
      });
    }

    // Global active scroll detection for auto-hiding scrollbar pills
    const scrollTimeouts = new WeakMap<Element, ReturnType<typeof setTimeout>>();
    const handleScroll = (e: Event) => {
      const target = e.target as HTMLElement;
      if (target && target.classList) {
        target.classList.add('is-scrolling');
        const prevTimeout = scrollTimeouts.get(target);
        if (prevTimeout) clearTimeout(prevTimeout);
        const nextTimeout = setTimeout(() => {
          scrollTimeouts.delete(target);
          if (disposed) return;
          target.classList.remove('is-scrolling');
        }, 1000);
        scrollTimeouts.set(target, nextTimeout);
      }
    };
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });

    return () => {
      disposed = true;
      if (analysisFlushTimer !== null) {
        clearTimeout(analysisFlushTimer);
      }
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('dragover', handleGlobalDrag, false);
      window.removeEventListener('drop', handleGlobalDrag, false);
      window.removeEventListener('scroll', handleScroll, { capture: true });
      unlistens.forEach((fn) => fn());
    };
  }, []);
}
