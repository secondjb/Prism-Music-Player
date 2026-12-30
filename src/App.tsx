import React, { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue, lazy, Suspense } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { cn } from './utils/cn';
import { usePlayerStore, getEffectiveReplayGain } from './store/usePlayerStore';
import { Track, LibraryChunkResponse } from './types/player';
import { filterAndSortTracksByRelevance } from './utils/searchRelevance';
import { isAmbiguousCommaArtist, normalizeArtistKey, verifyCommaArtistOnline } from './utils/artistParser';
import { useTrackArt, invalidateTrackArtCache } from './utils/useTrackArt';
import { useAudioPlayback } from './hooks/useAudioPlayback';
import { useMainWindowPopoutBridge } from './hooks/usePopoutSync';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { TrackList } from './components/TrackList';
import { BottomBar } from './components/BottomBar';
import { BatchActionPill } from './components/BatchActionPill';
import { QueueDrawer } from './components/QueueDrawer';
import { GlobalTooltipHost } from './components/ui/GlobalTooltipHost';
import { invoke } from '@tauri-apps/api/core';
import { logListeningEvent } from './utils/stats';
import { fetchP2pSyncInfo, setP2pStatsOnlySync } from './utils/p2pSync';
import { remoteP2pClient } from './utils/remoteP2pClient';
import { updateLogoGradientFromImage } from './utils/colorExtractor';
import { hydratePlaybackFromDb } from './utils/playbackPersistence';
import { isAppHidden, subscribeAppVisibility } from './utils/windowVisibility';
import { usePrebakedBlur } from './utils/usePrebakedBlur';

// Code-split heavy views & modals for instant initial bundle loading
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const StatsView = lazy(() =>
  import('./components/StatsView').then((m) => ({ default: m.StatsView }))
);
const FilterView = lazy(() =>
  import('./components/FilterView').then((m) => ({ default: m.FilterView }))
);
const ChatView = lazy(() =>
  import('./components/chat/ChatView').then((m) => ({ default: m.ChatView }))
);
const SongInfoModal = lazy(() =>
  import('./components/SongInfoModal').then((m) => ({ default: m.SongInfoModal }))
);
const LinkTrackModal = lazy(() =>
  import('./components/LinkTrackModal').then((m) => ({ default: m.LinkTrackModal }))
);
const PlaylistView = lazy(() =>
  import('./components/PlaylistView').then((m) => ({ default: m.PlaylistView }))
);
const AlbumGrid = lazy(() =>
  import('./components/AlbumGrid').then((m) => ({ default: m.AlbumGrid }))
);
const ArtistsGrid = lazy(() =>
  import('./components/ArtistsGrid').then((m) => ({ default: m.ArtistsGrid }))
);
const ArtistView = lazy(() =>
  import('./components/ArtistView').then((m) => ({ default: m.ArtistView }))
);
const AlbumView = lazy(() =>
  import('./components/AlbumView').then((m) => ({ default: m.AlbumView }))
);
const LyricsView = lazy(() =>
  import('./components/LyricsView').then((m) => ({ default: m.LyricsView }))
);
const CompanionPairingModal = lazy(() =>
  import('./components/CompanionPairingModal').then((m) => ({ default: m.CompanionPairingModal }))
);

let cachedNoiseTileUrl: string | null | undefined;
function getStaticNoiseTileUrl(): string | null {
  if (cachedNoiseTileUrl !== undefined) return cachedNoiseTileUrl;
  if (typeof document === 'undefined') {
    cachedNoiseTileUrl = null;
    return null;
  }
  try {
    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      cachedNoiseTileUrl = null;
      return null;
    }
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let i = 0; i < data.length; i += 4) {
      const v = (Math.random() * 255) | 0;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    cachedNoiseTileUrl = canvas.toDataURL('image/png');
  } catch {
    cachedNoiseTileUrl = null;
  }
  return cachedNoiseTileUrl;
}

const ViewSuspenseFallback: React.FC = () => (
  <div className="flex-1 flex items-center justify-center text-zinc-500 text-sm">
    <div className="w-5 h-5 border-2 border-zinc-500 border-t-transparent rounded-full animate-spin mr-2.5" />
    <span>Loading...</span>
  </div>
);

export const App: React.FC = () => {
  // Low-frequency subscriptions
  const tracks = usePlayerStore((s) => s.tracks);
  const setTracks = usePlayerStore((s) => s.setTracks);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const showLyricsFullscreen = usePlayerStore((s) => s.showLyricsFullscreen);
  const isQueueOpen = usePlayerStore((s) => s.isQueueOpen);
  const isSidebarVisible = usePlayerStore((s) => s.isSidebarVisible);
  const infoModalTrack = usePlayerStore((s) => s.infoModalTrack);
  const isStatsCollectionEnabled = usePlayerStore((s) => s.isStatsCollectionEnabled);
  const trackFinishCount = usePlayerStore((s) => s.trackFinishCount);
  const isPairingModalOpen = usePlayerStore((s) => s.isPairingModalOpen);
  const setIsPairingModalOpen = usePlayerStore((s) => s.setIsPairingModalOpen);

  const [isMinimized, setIsMinimized] = useState(() => isAppHidden());

  useEffect(() => {
    return subscribeAppVisibility((hidden) => {
      setIsMinimized(hidden);
    });
  }, []);

  const ambientArt = useTrackArt(currentTrack, { thumbnail: true, maxSize: 128 });

  const isLyricsActive = showLyricsFullscreen || activeTab === 'lyrics';
  const prebakedAmbientBg = usePrebakedBlur(ambientArt, 110, !isLyricsActive && !isMinimized);
  const noiseTileUrl = useMemo(() => getStaticNoiseTileUrl(), []);

  // Dynamically extract and update theme gradient colors from album art globally across all views
  useEffect(() => {
    if (ambientArt && currentTrack) {
      // Key by normalized album name so compilation/cast albums (e.g. Hamilton) share one palette
      const normalizedAlbum = currentTrack.album?.trim().toLowerCase();
      const albumKey = normalizedAlbum
        ? `album::${normalizedAlbum}`
        : `track::${currentTrack.id}`;
      updateLogoGradientFromImage(ambientArt, albumKey);
    } else if (!currentTrack) {
      updateLogoGradientFromImage(null);
    }
  }, [ambientArt, currentTrack]);

  // Centralized hardware, MediaSession, and playback lifecycle hook (prefer compact data URL for SMTC)
  useAudioPlayback({ trackArt: ambientArt });

  // Cross-window synchronization bridge for popout lyrics overlay
  useMainWindowPopoutBridge();

  // Load saved library.json and synchronize saved volume state on startup
  useEffect(() => {
    const initLoad = async () => {
      try {
        if (window.__TAURI_INTERNALS__) {
          const store = usePlayerStore.getState();
          // Instantly sync stored volume level to Rust audio engine on startup
          await invoke('set_volume', { volume: store.volume });
          // Ensure Rust P2P server reflects persisted stats-only preference and share deviceId with client manager
          setP2pStatsOnlySync(store.statsOnlySync).catch(() => {});
          fetchP2pSyncInfo()
            .then((info) => {
              usePlayerStore.getState().setP2pSyncInfo(info);
              if (info.device_id) remoteP2pClient.setLocalDeviceId(info.device_id);
            })
            .catch(() => {});

          // Invalidate artwork caches on startup so newly embedded/modified art refreshes immediately
          try {
            await invoke('clear_art_cache');
          } catch {}
          invalidateTrackArtCache();
          await store.hydrateArtistSplitCache();

          let savedTracks: Track[] = [];

          try {
            // High-performance direct library loading for rock-solid startup
            const loaded: any = await invoke('load_library');
            if (loaded && Array.isArray(loaded) && loaded.length > 0) {
              savedTracks = loaded;
              setTracks(savedTracks);
            } else {
              // Fallback to chunked loader if library is partitioned
              const firstChunk: LibraryChunkResponse = await invoke('load_library_chunk', {
                chunkIndex: 0,
                chunkSize: 5000,
              });
              if (firstChunk && firstChunk.tracks && firstChunk.tracks.length > 0) {
                savedTracks = [...firstChunk.tracks];
                setTracks(savedTracks);
              }
            }
          } catch (e) {
            console.warn('Startup library hydration notice:', e);
            try {
              const firstChunk: LibraryChunkResponse = await invoke('load_library_chunk', {
                chunkIndex: 0,
                chunkSize: 5000,
              });
              if (firstChunk && firstChunk.tracks && firstChunk.tracks.length > 0) {
                savedTracks = [...firstChunk.tracks];
                setTracks(savedTracks);
              }
            } catch {}
          }

          if (savedTracks.length === 0) {
            const sampleTracks: any = await invoke('scan_sample_folder');
            if (sampleTracks && Array.isArray(sampleTracks) && sampleTracks.length > 0) {
              savedTracks = sampleTracks;
              setTracks(sampleTracks);
            }
          }

          const hydrated = await hydratePlaybackFromDb(savedTracks);
          if (hydrated && !usePlayerStore.getState().isPlaying) {
            usePlayerStore.setState({
              queue: hydrated.queue,
              userQueue: hydrated.userQueue,
              currentTrack: hydrated.currentTrack,
              currentIndex: hydrated.currentIndex,
              currentTime: hydrated.currentTime,
              duration: hydrated.duration,
              shuffleEnabled: hydrated.shuffleEnabled,
              repeatMode: hydrated.repeatMode,
            });
          }

          // Compact candidates in localStorage if bloated
          try {
            const rawCandidates = localStorage.getItem('prism_word_sync_candidates');
            if (rawCandidates && rawCandidates.length > 500 * 1024) {
              const parsed = JSON.parse(rawCandidates);
              if (Array.isArray(parsed)) {
                const compacted = parsed.map((c: any) => {
                  if (c.track) {
                    const { unsynced_lyrics, embedded_art_base64, ...rest } = c.track;
                    return { ...c, track: rest };
                  }
                  return c;
                });
                localStorage.setItem('prism_word_sync_candidates', JSON.stringify(compacted));
              }
            }
          } catch {}

          // Restore playback state (skip if user already started playback during library load)
          const latestStore = usePlayerStore.getState();
          if (latestStore.currentTrack && !latestStore.isPlaying) {
            await invoke('play_audio', {
              path: latestStore.currentTrack.path,
              replayGainDb: getEffectiveReplayGain(latestStore.currentTrack, latestStore.replayGainMode, savedTracks),
              initPaused: true,
              startPositionSecs: latestStore.currentTime > 0 ? latestStore.currentTime : undefined,
            });
            latestStore.syncNextTrackToBackend();
          }

          if (store.autoCheckUpdates) {
            store.checkAppUpdate(false);
          }

          invoke<any>('get_audio_output_details', { forceRefresh: false })
            .then((details) => {
              if (details && details.active_device_name) {
                usePlayerStore.getState().setActiveAudioDeviceName(details.active_device_name);
              }
            })
            .catch(() => {});
        } else {
          try {
            const rawMock = localStorage.getItem('prism_dev_mock_tracks');
            if (rawMock) {
              const parsed = JSON.parse(rawMock);
              if (Array.isArray(parsed) && parsed.length > 0) {
                setTracks(parsed);
              }
            }
          } catch {}
        }
      } catch (e) {
        console.warn('Auto init load notice:', e);
      }
    };
    initLoad();
  }, [setTracks]);

  // Filter tracks based on search query (metadata matches first, lyrics matches from SQLite at the bottom)
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const likedTrackIdSet = useMemo(() => new Set(likedTrackIds), [likedTrackIds]);
  const [lyricsSearchMatchIds, setLyricsSearchMatchIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const rawQ = deferredSearchQuery?.trim() || '';
    const cleaned = rawQ.replace(/\b(replaygain|rg):(missing|none|untagged|0|0\.00|zero|tagged|valid)\b/gi, '').trim();
    if (!cleaned || rawQ === 'replaygain' || rawQ === 'rg' || rawQ === 'has:no-replaygain') {
      setLyricsSearchMatchIds(new Set());
      return;
    }
    if (!window.__TAURI_INTERNALS__) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      invoke<string[]>('search_tracks_by_lyrics', { query: cleaned })
        .then((ids) => {
          if (!cancelled && Array.isArray(ids)) {
            setLyricsSearchMatchIds(new Set(ids));
          }
        })
        .catch(() => {});
    }, 80);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [deferredSearchQuery]);

  const artistSplitOptions = usePlayerStore(
    useShallow((s) => ({
      trackArtistOverrides: s.trackArtistOverrides,
      artistStringOverrides: s.artistStringOverrides,
      knownCommaArtists: s.knownCommaArtists,
      verifiedCommaArtistsCache: s.verifiedCommaArtistsCache,
    }))
  );
  const autoVerifyCommaArtists = usePlayerStore((s) => s.autoVerifyCommaArtists);
  const recordVerifiedCommaArtist = usePlayerStore((s) => s.recordVerifiedCommaArtist);

  // Background rate-limited verification for ambiguous comma-containing artist tags
  useEffect(() => {
    if (!autoVerifyCommaArtists || tracks.length === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const candidates: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < tracks.length && candidates.length < 15; i++) {
      const t = tracks[i];
      if (Array.isArray(t.artists) && t.artists.length > 0) continue;
      if (t.id && artistSplitOptions.trackArtistOverrides?.[t.id]) continue;
      if (!t.artist || !isAmbiguousCommaArtist(t.artist, artistSplitOptions)) continue;
      const key = normalizeArtistKey(t.artist);
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(t.artist.trim());
      }
    }

    if (candidates.length === 0) return;
    let cancelled = false;
    (async () => {
      for (const candidate of candidates) {
        if (cancelled) break;
        const result = await verifyCommaArtistOnline(
          candidate,
          usePlayerStore.getState().verifiedCommaArtistsCache
        );
        if (!cancelled && result) {
          recordVerifiedCommaArtist(candidate, result);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [tracks, autoVerifyCommaArtists, artistSplitOptions, recordVerifiedCommaArtist]);

  const filteredTracks = useMemo(() => {
    if (!deferredSearchQuery || !deferredSearchQuery.trim()) {
      if (activeTab === 'liked') return tracks.filter((t) => likedTrackIdSet.has(t.id));
      return tracks;
    }
    const rawQ = deferredSearchQuery.trim().toLowerCase();

    // Check for ReplayGain search filters (untagged or at 0.00 dB)
    const isRgMissingDirect =
      rawQ === 'replaygain' ||
      rawQ === 'rg' ||
      rawQ === 'has:no-replaygain';

    const rgFilterRegex = /\b(replaygain|rg):(missing|none|untagged|0|0\.00|zero|tagged|valid)\b/gi;
    const hasRgFilterMatch = isRgMissingDirect || rgFilterRegex.test(rawQ);

    let isRgMissing = isRgMissingDirect;
    let isRgTagged = false;
    let textFilter = rawQ;

    if (hasRgFilterMatch && !isRgMissingDirect) {
      const match = rawQ.match(rgFilterRegex);
      if (match) {
        const directive = match[0].toLowerCase();
        if (directive.includes('tagged') || directive.includes('valid')) {
          isRgTagged = true;
        } else {
          isRgMissing = true;
        }
      }
      textFilter = rawQ.replace(rgFilterRegex, '').trim();
    } else if (isRgMissingDirect) {
      textFilter = '';
    }

    const baseTracks: typeof tracks = [];
    for (const t of tracks) {
      if (activeTab === 'liked' && !likedTrackIdSet.has(t.id)) continue;

      if (isRgMissing) {
        const lacksOrZero = t.replay_gain_db == null || Math.abs(t.replay_gain_db) < 0.001;
        if (!lacksOrZero) continue;
      } else if (isRgTagged) {
        const hasValid = t.replay_gain_db != null && Math.abs(t.replay_gain_db) >= 0.001;
        if (!hasValid) continue;
      }

      baseTracks.push(t);
    }

    if (!textFilter) {
      return baseTracks;
    }

    const isTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
    return filterAndSortTracksByRelevance(baseTracks, textFilter, {
      lyricsMatchIds: lyricsSearchMatchIds,
      allowInlineLyricsFallback: !isTauri,
      artistOptions: artistSplitOptions,
    });
  }, [tracks, deferredSearchQuery, activeTab, likedTrackIdSet, lyricsSearchMatchIds, artistSplitOptions]);

  const listeningMsRef = useRef(0);
  const playStartTimestampRef = useRef<number | null>(null);
  const currentTrackRef = useRef(currentTrack);

  const flushListeningMs = useCallback(() => {
    if (playStartTimestampRef.current !== null) {
      listeningMsRef.current += Math.max(0, Date.now() - playStartTimestampRef.current);
      playStartTimestampRef.current = isPlaying && isStatsCollectionEnabled ? Date.now() : null;
    }
    return listeningMsRef.current;
  }, [isPlaying, isStatsCollectionEnabled]);

  const commitListeningEvent = useCallback((track: Track | null, ms: number) => {
    if (!track || !isStatsCollectionEnabled) return;
    const durSecs = track.duration_secs || 0;
    // 30 seconds or half the track, minimum 5s, fallback 15s if duration unknown
    const threshold = durSecs > 0 ? Math.min(30000, Math.max(5000, (durSecs * 1000) / 2)) : 15000;
    if (ms >= threshold) {
      logListeningEvent(track.title, track.artist, track.album, track.genre || null, ms);
      // Auto-broadcast new stats to connected companion over P2P
      invoke('send_p2p_stats_sync').catch(() => {});
    }
  }, [isStatsCollectionEnabled]);

  // Track listening time via timestamps (zero timer wakeups while playing or minimized)
  useEffect(() => {
    if (isPlaying && isStatsCollectionEnabled) {
      if (playStartTimestampRef.current === null) {
        playStartTimestampRef.current = Date.now();
      }
    } else if (playStartTimestampRef.current !== null) {
      listeningMsRef.current += Math.max(0, Date.now() - playStartTimestampRef.current);
      playStartTimestampRef.current = null;
    }
  }, [isPlaying, isStatsCollectionEnabled]);

  // When a track completes naturally or loops via repeat-one
  useEffect(() => {
    if (trackFinishCount > 0 && currentTrackRef.current) {
      const totalMs = flushListeningMs();
      commitListeningEvent(currentTrackRef.current, totalMs);
      listeningMsRef.current = 0;
    }
  }, [trackFinishCount, flushListeningMs, commitListeningEvent]);

  // Log listening event when current track changes (e.g. manual skip) if sufficient time was spent
  useEffect(() => {
    if (
      currentTrackRef.current &&
      currentTrackRef.current.id !== currentTrack?.id
    ) {
      const totalMs = flushListeningMs();
      commitListeningEvent(currentTrackRef.current, totalMs);
      listeningMsRef.current = 0;
    }
    currentTrackRef.current = currentTrack;
  }, [currentTrack?.id, flushListeningMs, commitListeningEvent]);

  // Flush in-progress play on window close / unload
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (currentTrackRef.current) {
        const totalMs = flushListeningMs();
        commitListeningEvent(currentTrackRef.current, totalMs);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [flushListeningMs, commitListeningEvent]);

  const renderContent = () => {
    if (infoModalTrack) {
      return (
        <Suspense fallback={<ViewSuspenseFallback />}>
          <SongInfoModal />
        </Suspense>
      );
    }
    switch (activeTab) {
      case 'filter':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <FilterView />
          </Suspense>
        );
      case 'chat':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <ChatView />
          </Suspense>
        );
      case 'settings':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <SettingsView />
          </Suspense>
        );
      case 'stats':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <StatsView />
          </Suspense>
        );
      case 'albums':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <AlbumGrid tracks={filteredTracks} />
          </Suspense>
        );
      case 'artists':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <ArtistsGrid tracks={filteredTracks} />
          </Suspense>
        );
      case 'artistView':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <ArtistView />
          </Suspense>
        );
      case 'albumView':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <AlbumView />
          </Suspense>
        );
      case 'playlists':
        return (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <PlaylistView />
          </Suspense>
        );
      case 'lyrics':
        return null;
      default:
        return <TrackList tracks={filteredTracks} />;
    }
  };

  return (
      <div className="w-screen h-screen flex flex-col bg-[#09090d] text-zinc-100 overflow-hidden relative">
        {/* Dynamic Ambient Background Glows (prebaked offscreen & unmounted when minimized to save GPU) */}
        {!isLyricsActive && !isMinimized && (
          <div className="absolute inset-0 pointer-events-none z-0 overflow-hidden">
            {prebakedAmbientBg ? (
              <div
                className="absolute -top-1/4 -left-1/4 w-[150%] h-[150%] opacity-[0.26] transition-all duration-1000 bg-cover bg-center scale-110"
                style={{ backgroundImage: `url(${prebakedAmbientBg})` }}
              />
            ) : (
              <>
                <div
                  className="absolute -top-40 -left-40 w-[600px] h-[600px] rounded-full blur-[140px] opacity-25 pointer-events-none transition-all duration-700"
                  style={{
                    background:
                      'radial-gradient(circle, var(--color-stop-1, #6366F1), var(--color-stop-3, #EC4899), transparent 70%)',
                  }}
                />
                <div
                  className="absolute top-1/3 -right-40 w-[600px] h-[600px] rounded-full blur-[150px] opacity-25 pointer-events-none transition-all duration-700"
                  style={{
                    background:
                      'radial-gradient(circle, var(--color-stop-4, #D946EF), var(--color-stop-6, #818CF8), transparent 70%)',
                  }}
                />
              </>
            )}

            {/* Multi-point ambient depth wash & edge vignette */}
            <div
              className="absolute inset-0 pointer-events-none transition-all duration-1000"
              style={{
                background:
                  'radial-gradient(ellipse 65% 55% at 18% 12%, color-mix(in srgb, var(--color-stop-1, #6366F1) 18%, transparent), transparent 68%), radial-gradient(ellipse 60% 55% at 88% 18%, color-mix(in srgb, var(--color-stop-2, #8B5CF6) 14%, transparent), transparent 65%), radial-gradient(ellipse 70% 60% at 82% 88%, color-mix(in srgb, var(--color-stop-3, #EC4899) 14%, transparent), transparent 70%), radial-gradient(ellipse 65% 55% at 12% 82%, color-mix(in srgb, var(--color-stop-4, #D946EF) 12%, transparent), transparent 68%), radial-gradient(ellipse at 50% 35%, transparent 25%, rgba(6,6,10,0.68) 100%)',
              }}
            />

            {/* Ultra-subtle static monochrome PNG noise tile to prevent 4K 8-bit gradient banding without SVG filter / blend-mode cost */}
            {noiseTileUrl && (
              <div
                className="absolute inset-0 pointer-events-none opacity-[0.028]"
                style={{
                  backgroundImage: `url(${noiseTileUrl})`,
                  backgroundRepeat: 'repeat',
                  backgroundSize: '96px 96px',
                }}
              />
            )}
          </div>
        )}

        {/* Main App Body Layout (unmounted when in Fullscreen Lyrics or minimized to free RevoGrid & GPU memory; scroll offsets preserved) */}
        {!isLyricsActive && !isMinimized && (
          <>
            <div className="flex flex-1 min-h-0 z-10">
              <Sidebar />
              <main
                className={cn(
                  'flex-1 flex flex-col min-w-0 overflow-hidden my-2 mr-2 rounded-2xl bg-white/[0.03] border border-white/[0.045] shadow-[inset_0_1px_0_rgba(255,255,255,0.055),0_12px_40px_rgba(0,0,0,0.24)] transition-[margin] duration-200',
                  isSidebarVisible ? 'ml-1' : 'ml-2',
                )}
              >
                <Header />
                <div className="flex-1 min-h-0 overflow-hidden px-6 pb-2 pt-0 flex flex-col">
                  {renderContent()}
                </div>
              </main>
            </div>

            {/* Floating Batch Actions Bar for Multi-Selected Songs */}
            <BatchActionPill />

            {/* Bottom Audio Player Bar */}
            <div className="z-20">
              <BottomBar />
            </div>
          </>
        )}

        {/* Dedicated Lyrics View Page (also unmounted while minimized) */}
        {isLyricsActive && !isMinimized && (
          <Suspense fallback={<ViewSuspenseFallback />}>
            <LyricsView />
          </Suspense>
        )}

        {/* Overlays unmounted when minimized to release UI layers and global document listeners */}
        {!isMinimized && (
          <>
            {/* Queue Drawer Overlay */}
            <QueueDrawer
              isOpen={isQueueOpen}
              onClose={() => usePlayerStore.setState({ isQueueOpen: false })}
            />

            {/* Global Tooltip Host */}
            <GlobalTooltipHost />

            {/* Link Track Modal */}
            <Suspense fallback={null}>
              <LinkTrackModal />
            </Suspense>

            {/* Companion QR Pairing Modal */}
            {isPairingModalOpen && (
              <Suspense fallback={null}>
                <CompanionPairingModal
                  open={isPairingModalOpen}
                  onClose={() => setIsPairingModalOpen(false)}
                />
              </Suspense>
            )}
          </>
        )}
      </div>
  );
};

export default App;
