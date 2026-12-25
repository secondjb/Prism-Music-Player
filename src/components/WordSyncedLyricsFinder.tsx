import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import Checkbox from '@mui/material/Checkbox';
import { usePlayerStore, sanitizeTrackForStorage } from '../store/usePlayerStore';
import { Track } from '../types/player';
import {
  searchEnhancedLyrics,
  isWordSyncedLrc,
  hasLrcTimestamps,
  LYRIC_PROVIDERS,
  ProviderStrategy,
  resetAppleMusicCooldown,
  isAppleMusicRateLimited,
  getAppleMusicCooldownRemaining,
} from '../utils/lrclibFetcher';
import { parseRichLyrics, ParsedLyricLine, hasTranslationInLyrics } from '../utils/lyricsParser';
import { useTrackArt } from '../utils/useTrackArt';
import { invoke } from '@tauri-apps/api/core';
import {
  Mic2,
  Sparkles,
  Search,
  Play,
  Pause,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Download,
  RefreshCw,
  XCircle,
  Check,
  Music,
  Volume2,
  Zap,
  Trash2,
  Globe,
  Languages,
  List,
  ChevronDown,
  Activity,
  Server,
} from 'lucide-react';

import {
  enrichLyricsWithCache,
  hasNonLatinScript,
  setRomanizerBatchMode,
} from '../utils/japaneseRomanizer';

export interface WordSyncCandidate {
  track: Track;
  lyrics: string;
  status: 'found' | 'embedding' | 'embedded' | 'failed';
  hasWordSync?: boolean;
  hasTranslation?: boolean;
  isSynced?: boolean;
  source?: 'Apple Music' | 'Lyrics+' | 'BetterLyrics' | 'Kugou' | 'Unison' | 'SyncLRC' | 'NetEase' | 'LRCLIB';
}

export function getCandidateFeatures(c: WordSyncCandidate, inferWordSync?: boolean) {
  const hasNativeWordSync = c.hasWordSync !== undefined ? c.hasWordSync : isWordSyncedLrc(c.lyrics);
  const isSynced = c.isSynced !== undefined ? c.isSynced : hasLrcTimestamps(c.lyrics);
  const hasWordSync = hasNativeWordSync || Boolean(inferWordSync && isSynced);
  const hasTranslation = c.hasTranslation !== undefined ? c.hasTranslation : hasTranslationInLyrics(c.lyrics);
  return { hasWordSync, hasNativeWordSync, hasTranslation, isSynced, source: c.source || (hasWordSync ? 'Apple Music' : 'LRCLIB') };
}

function formatTime(secs: number): string {
  if (!secs || isNaN(secs) || secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

const CandidateArt: React.FC<{ track: Track }> = ({ track }) => {
  const art = useTrackArt(track, { thumbnail: true, maxSize: 128 });
  if (art) {
    return (
      <img
        src={art}
        alt={track.title}
        className="w-14 h-14 rounded-xl object-cover shadow-md border border-white/10 shrink-0"
      />
    );
  }
  return (
    <div className="w-14 h-14 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-zinc-500 shrink-0">
      <Music className="w-6 h-6" />
    </div>
  );
};

export interface WordSyncedLyricsFinderProps {
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
}

export const WordSyncedLyricsFinder: React.FC<WordSyncedLyricsFinderProps> = ({
  isCollapsed: propIsCollapsed,
  onToggleCollapse: propOnToggleCollapse,
}) => {
  const renderStartTime = performance.now();
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const isCollapsed = propIsCollapsed !== undefined ? propIsCollapsed : internalCollapsed;
  const toggleCollapse = propOnToggleCollapse || (() => setInternalCollapsed((prev) => !prev));

  // Performance telemetry: monitor re-render frequency and heavy render blocks
  const perfRef = useRef({
    renderCount: 0,
    accumulatedRenderMs: 0,
    windowStart: performance.now(),
  });
  perfRef.current.renderCount++;

  useEffect(() => {
    const renderEndTime = performance.now();
    const renderDuration = renderEndTime - renderStartTime;
    perfRef.current.accumulatedRenderMs += renderDuration;

    if (renderDuration > 15) {
      console.warn(`[Perf:WordSyncedLyricsFinder:SPIKE] Heavy render: ${renderDuration.toFixed(2)}ms`);
    }

    const elapsedSecs = (renderEndTime - perfRef.current.windowStart) / 1000;
    if (elapsedSecs >= 5) {
      const fps = (perfRef.current.renderCount / elapsedSecs).toFixed(1);
      const avgDuration = (
        perfRef.current.accumulatedRenderMs / perfRef.current.renderCount
      ).toFixed(2);
      if (perfRef.current.renderCount > 1) {
        console.log(
          `[Perf:WordSyncedLyricsFinder] Rate=${fps} renders/sec, AvgRenderTime=${avgDuration}ms (${perfRef.current.renderCount} renders in ${elapsedSecs.toFixed(1)}s)`
        );
      }
      perfRef.current = {
        renderCount: 0,
        accumulatedRenderMs: 0,
        windowStart: performance.now(),
      };
    }
  });

  const tracks = usePlayerStore((s) => s.tracks);
  const setTracks = usePlayerStore((s) => s.setTracks);
  const lyricsFinderTargetTrackIds = usePlayerStore((s) => s.lyricsFinderTargetTrackIds);
  const setLyricsFinderTargetTrackIds = usePlayerStore((s) => s.setLyricsFinderTargetTrackIds);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const pause = usePlayerStore((s) => s.pause);
  const resume = usePlayerStore((s) => s.resume);
  const seek = usePlayerStore((s) => s.seek);
  // NOTE: currentTime is NOT subscribed here to prevent re-rendering 2,000+ lines on every 150ms playback tick
  const duration = usePlayerStore((s) => s.duration);
  const isRomanizationEnabled = usePlayerStore((s) => s.isRomanizationEnabled);
  const romanizationMode = usePlayerStore((s) => s.romanizationMode);
  const isTranslationEnabled = usePlayerStore((s) => s.isTranslationEnabled);
  const translationMode = usePlayerStore((s) => s.translationMode);
  const inferWordSyncedLyrics = usePlayerStore((s) => s.inferWordSyncedLyrics);

  const [onlyMissingWordSync, setOnlyMissingWordSync] = useState(true);
  const [onlyMissingTranslation, setOnlyMissingTranslation] = useState(false);
  const [strictWordSyncOnly, setStrictWordSyncOnly] = useState(false);
  const [scanConcurrency, setScanConcurrency] = useState<number>(4);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{
    current: number;
    total: number;
    currentTitle: string;
    activeWorkers?: number;
  } | null>(null);

  const [providerStrategy, setProviderStrategy] = useState<ProviderStrategy>(() => {
    try {
      const saved = localStorage.getItem('prism_word_sync_provider_strategy');
      if (saved === 'apple-only' || saved === 'fast-cascade' || saved === 'patient-fallback') {
        return saved as ProviderStrategy;
      }
    } catch {}
    return 'patient-fallback';
  });

  const [circleBackAppleMusic, setCircleBackAppleMusic] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('prism_word_sync_circle_back_apple');
      if (saved !== null) return saved === 'true';
    } catch {}
    return true;
  });

  const [rateLimitStatus, setRateLimitStatus] = useState<{
    provider: string;
    remainingSecs: number;
  } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('prism_word_sync_provider_strategy', providerStrategy);
    } catch {}
  }, [providerStrategy]);

  useEffect(() => {
    try {
      localStorage.setItem('prism_word_sync_circle_back_apple', String(circleBackAppleMusic));
    } catch {}
  }, [circleBackAppleMusic]);

  // Persistence across app sessions
  const [candidates, setCandidates] = useState<WordSyncCandidate[]>(() => {
    try {
      const saved = localStorage.getItem('prism_word_sync_candidates');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.warn('Failed to load saved candidates:', e);
    }
    return [];
  });

  // Scanned tracks persistence (tracks already searched)
  const [scannedTrackIds, setScannedTrackIds] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('prism_word_sync_scanned_ids');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch {}
    return new Set();
  });
  const scannedTrackIdsRef = useRef<Set<string>>(scannedTrackIds);
  useEffect(() => {
    scannedTrackIdsRef.current = scannedTrackIds;
  }, [scannedTrackIds]);

  // Rejected tracks persistence (user dismissed bad translations / syncs)
  const [rejectedTrackIds, setRejectedTrackIds] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('prism_word_sync_rejected_ids');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch {}
    return new Set();
  });
  const rejectedTrackIdsRef = useRef<Set<string>>(rejectedTrackIds);
  useEffect(() => {
    rejectedTrackIdsRef.current = rejectedTrackIds;
  }, [rejectedTrackIds]);

  const [activeCandidateIdx, setActiveCandidateIdx] = useState<number>(0);
  const [candidateFilter, setCandidateFilter] = useState<'all' | 'wordsync' | 'translation' | 'synced' | 'pending' | 'embedded'>('all');
  const [showCandidateList, setShowCandidateList] = useState<boolean>(false);
  const [isBatchEmbedding, setIsBatchEmbedding] = useState(false);
  const [batchEmbedProgress, setBatchEmbedProgress] = useState<{ current: number; total: number } | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const isScanningRef = useRef<boolean>(false);
  const activeWorkersCountRef = useRef<number>(0);
  const scanConcurrencyRef = useRef<number>(scanConcurrency);
  const nextTrackIdxRef = useRef<number>(0);
  const targetTracksRef = useRef<Track[]>([]);
  const completedCountRef = useRef<number>(0);
  const deferredAppleTracksRef = useRef<Track[]>([]);
  const circleBackStartedRef = useRef<boolean>(false);

  const lyricsScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scanConcurrencyRef.current = scanConcurrency;
  }, [scanConcurrency]);

  // Save candidates on change (strip redundant unsynced_lyrics and artwork from candidate.track to save localStorage space)
  useEffect(() => {
    try {
      const compactCandidates = candidates.map((c) => ({
        ...c,
        track: sanitizeTrackForStorage(c.track) || c.track,
      }));
      localStorage.setItem('prism_word_sync_candidates', JSON.stringify(compactCandidates));
    } catch (e) {
      console.warn('Failed to persist candidates:', e);
    }
  }, [candidates]);

  const isEligibleTrack = useCallback(
    (t: Track) => {
      const trackHasWordSync = isWordSyncedLrc(t.unsynced_lyrics) || Boolean(inferWordSyncedLyrics && hasLrcTimestamps(t.unsynced_lyrics));
      if (onlyMissingWordSync && onlyMissingTranslation) {
        return !trackHasWordSync || !hasTranslationInLyrics(t.unsynced_lyrics);
      }
      if (onlyMissingWordSync) {
        return !trackHasWordSync;
      }
      if (onlyMissingTranslation) {
        return !hasTranslationInLyrics(t.unsynced_lyrics);
      }
      return true;
    },
    [onlyMissingWordSync, onlyMissingTranslation, inferWordSyncedLyrics]
  );

  // Resolve scoped tracks when navigated from multi-selection BatchActionPill
  const scopedTracks = useMemo(() => {
    if (!lyricsFinderTargetTrackIds || lyricsFinderTargetTrackIds.length === 0) {
      return null;
    }
    const byId = new Map<string, Track>();
    for (const t of tracks) byId.set(t.id, t);
    const resolved = lyricsFinderTargetTrackIds
      .map((id) => byId.get(id))
      .filter((t): t is Track => Boolean(t));
    return resolved.length > 0 ? resolved : null;
  }, [lyricsFinderTargetTrackIds, tracks]);

  const activeSourceTracks = scopedTracks ?? tracks;

  // Unscanned remaining tracks count (for "Continue Search" / scoped selection search)
  const unscannedRemainingCount = useMemo(() => {
    if (scopedTracks) {
      return scopedTracks.filter((t) => isEligibleTrack(t)).length;
    }
    const candidateIds = new Set(candidates.map((c) => c.track.id));
    return tracks.filter((t) => {
      if (candidateIds.has(t.id)) return false;
      if (scannedTrackIds.has(t.id)) return false;
      if (rejectedTrackIds.has(t.id)) return false;
      return isEligibleTrack(t);
    }).length;
  }, [tracks, scopedTracks, scannedTrackIds, candidates, rejectedTrackIds, isEligibleTrack]);

  // Counts for each category
  const wordSyncCount = useMemo(
    () => candidates.filter((c) => getCandidateFeatures(c, inferWordSyncedLyrics).hasWordSync).length,
    [candidates, inferWordSyncedLyrics]
  );
  const translationCount = useMemo(
    () => candidates.filter((c) => (c.hasTranslation !== undefined ? c.hasTranslation : hasTranslationInLyrics(c.lyrics))).length,
    [candidates]
  );
  const syncedCount = useMemo(
    () => candidates.filter((c) => (c.isSynced !== undefined ? c.isSynced : hasLrcTimestamps(c.lyrics))).length,
    [candidates]
  );
  const embeddedCount = useMemo(
    () => candidates.filter((c) => c.status === 'embedded').length,
    [candidates]
  );
  const remainingToEmbed = useMemo(
    () => candidates.filter((c) => c.status !== 'embedded').length,
    [candidates]
  );

  // Filtered candidate list based on user filter tab
  const filteredCandidates = useMemo(() => {
    switch (candidateFilter) {
      case 'wordsync':
        return candidates.filter((c) => getCandidateFeatures(c, inferWordSyncedLyrics).hasWordSync);
      case 'translation':
        return candidates.filter((c) => (c.hasTranslation !== undefined ? c.hasTranslation : hasTranslationInLyrics(c.lyrics)));
      case 'synced':
        return candidates.filter((c) => (c.isSynced !== undefined ? c.isSynced : hasLrcTimestamps(c.lyrics)));
      case 'pending':
        return candidates.filter((c) => c.status !== 'embedded');
      case 'embedded':
        return candidates.filter((c) => c.status === 'embedded');
      case 'all':
      default:
        return candidates;
    }
  }, [candidates, candidateFilter, inferWordSyncedLyrics]);

  const activeCandidate: WordSyncCandidate | undefined =
    filteredCandidates[activeCandidateIdx] || filteredCandidates[0];

  const activeFeatures = useMemo(
    () => (activeCandidate ? getCandidateFeatures(activeCandidate, inferWordSyncedLyrics) : { hasWordSync: false, hasNativeWordSync: false, hasTranslation: false, isSynced: false, source: 'Lyrics+' }),
    [activeCandidate, inferWordSyncedLyrics]
  );

  // Enriched lines for preview (with syllables, romanization, and translation)
  const [enrichedLines, setEnrichedLines] = useState<ParsedLyricLine[]>([]);

  // Advanced settings & live service status state
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
  const [isCheckingServices, setIsCheckingServices] = useState(false);
  const [serviceStatuses, setServiceStatuses] = useState<
    Record<
      string,
      {
        name: string;
        tier: string;
        features: string;
        endpoint: string;
        status: 'online' | 'offline' | 'checking' | 'idle';
      }
    >
  >(() => {
    const initial: Record<string, any> = {};
    for (const p of LYRIC_PROVIDERS) {
      initial[p.name] = {
        name: p.name,
        tier: p.tier,
        features: p.description,
        endpoint: p.endpoint,
        status: 'idle',
      };
    }
    return initial;
  });

  const checkAllServices = useCallback(async () => {
    setIsCheckingServices(true);
    setServiceStatuses((prev) => {
      const next = { ...prev };
      for (const p of LYRIC_PROVIDERS) {
        if (next[p.name]) {
          next[p.name] = { ...next[p.name], status: 'checking' };
        }
      }
      return next;
    });

    const results = await Promise.all(
      LYRIC_PROVIDERS.map(async (p) => {
        const status = await p.ping();
        return { name: p.name, status };
      })
    );

    setServiceStatuses((prev) => {
      const next = { ...prev };
      for (const res of results) {
        if (next[res.name]) {
          next[res.name] = { ...next[res.name], status: res.status };
        }
      }
      return next;
    });
    setIsCheckingServices(false);
  }, []);

  useEffect(() => {
    if (showAdvancedSettings && Object.values(serviceStatuses).every((s) => s.status === 'idle')) {
      checkAllServices();
    }
  }, [showAdvancedSettings, checkAllServices, serviceStatuses]);

  useEffect(() => {
    if (!activeCandidate?.lyrics) {
      setEnrichedLines([]);
      return;
    }

    const formatted = parseRichLyrics(activeCandidate.lyrics, { inferWordSync: inferWordSyncedLyrics });
    setEnrichedLines(formatted);

    let isMounted = true;
    async function enrich() {
      let res = formatted;
      if (isRomanizationEnabled && activeCandidate?.lyrics) {
        res = await enrichLyricsWithCache(
          activeCandidate.track.id || activeCandidate.track.path || 'finder',
          activeCandidate.lyrics,
          res,
          inferWordSyncedLyrics
        );
      }
      if (isMounted) {
        setEnrichedLines(res);
      }
    }

    enrich();
    return () => {
      isMounted = false;
    };
  }, [activeCandidate?.lyrics, isRomanizationEnabled, inferWordSyncedLyrics]);

  // Is the currently reviewed candidate also the active player track?
  const isCandidatePlayingThis = currentTrack?.id === activeCandidate?.track.id;
  const activeCandidateTrackId = activeCandidate?.track.id;
  // Subscribed to currentTime ONLY when this specific candidate is being auditioned in the preview player.
  // When idle or playing library songs, selector returns 0 and skips all re-renders.
  const activeTimeSecs = usePlayerStore((s) =>
    activeCandidateTrackId && s.currentTrack?.id === activeCandidateTrackId ? s.currentTime : 0
  );
  const currentTime = activeTimeSecs;
  const activeTimeMs = activeTimeSecs * 1000;

  // Pause preview audition and clean up active scan / batch mode if user leaves the lyrics finder
  const isAuditioningRef = useRef(false);
  isAuditioningRef.current = Boolean(isCandidatePlayingThis && isPlaying);
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      isScanningRef.current = false;
      setRomanizerBatchMode(false);
      if (isAuditioningRef.current) {
        usePlayerStore.getState().pause();
      }
    };
  }, []);

  // Active line index and set of overlapping active lines in lyrics preview
  const { activeLineIndex, activeLineIndices } = useMemo(() => {
    if (!isCandidatePlayingThis || enrichedLines.length === 0) {
      return { activeLineIndex: -1, activeLineIndices: new Set<number>() };
    }
    let lastActiveIdx = -1;
    const indices = new Set<number>();
    for (let i = 0; i < enrichedLines.length; i++) {
      const line = enrichedLines[i];
      if (activeTimeSecs >= line.startSecs) {
        lastActiveIdx = i;
      }
      let endSecs = line.startSecs + line.durationSecs;
      if (line.syllables.length > 0) {
        const lastSyl = line.syllables[line.syllables.length - 1];
        endSecs = Math.max(endSecs, (lastSyl.timeMs + lastSyl.durationMs) / 1000);
      }
      if (activeTimeSecs >= line.startSecs && activeTimeSecs < endSecs) {
        indices.add(i);
      }
    }
    if (indices.size === 0 && lastActiveIdx !== -1) {
      indices.add(lastActiveIdx);
    }
    return { activeLineIndex: lastActiveIdx, activeLineIndices: indices };
  }, [isCandidatePlayingThis, enrichedLines, activeTimeSecs]);

  // FIX 1: Auto-scroll lyrics container ONLY (never scrolls entire page)
  useEffect(() => {
    if (activeLineRef.current && lyricsScrollContainerRef.current) {
      const container = lyricsScrollContainerRef.current;
      const lineEl = activeLineRef.current;
      const lineTop = lineEl.offsetTop - container.offsetTop;
      const targetScroll = lineTop - container.clientHeight / 2 + lineEl.clientHeight / 2;
      container.scrollTo({
        top: Math.max(0, targetScroll),
        behavior: 'smooth',
      });
    }
  }, [activeLineIndex]);

  // FIX 2: Reset scroll position to top when navigating to another song
  useEffect(() => {
    if (lyricsScrollContainerRef.current) {
      lyricsScrollContainerRef.current.scrollTop = 0;
    }
  }, [activeCandidateIdx]);

  // Handle Play/Pause for Candidate
  const handleTogglePlayCandidate = (track: Track) => {
    if (currentTrack?.id === track.id) {
      if (isPlaying) {
        pause();
      } else {
        resume();
      }
    } else {
      playTrack(track);
    }
  };

  // Navigate Candidate (if playing, auto-play next track for audition)
  const handleSelectCandidate = (newIdx: number) => {
    if (newIdx < 0 || newIdx >= filteredCandidates.length) return;
    const targetCandidate = filteredCandidates[newIdx];
    const shouldAutoPlay = isPlaying && isCandidatePlayingThis;
    setActiveCandidateIdx(newIdx);
    if (shouldAutoPlay && targetCandidate) {
      playTrack(targetCandidate.track);
    }
  };

  // Embed lyrics for a single candidate and auto-advance
  const handleEmbedCandidate = async (candidateToEmbed?: WordSyncCandidate) => {
    const candidate = candidateToEmbed || activeCandidate;
    if (!candidate || candidate.status === 'embedded') return;

    setCandidates((prev) =>
      prev.map((c) => (c.track.id === candidate.track.id ? { ...c, status: 'embedding' } : c))
    );

    try {
      if (window.__TAURI_INTERNALS__) {
        await invoke('embed_lyrics', {
          path: candidate.track.path,
          lyrics: candidate.lyrics,
        });
      }

      if (usePlayerStore.getState().isRomanizationEnabled) {
        const parsedForCache = parseRichLyrics(candidate.lyrics, { inferWordSync: false });
        if (hasNonLatinScript(parsedForCache.map((l) => l.content))) {
          enrichLyricsWithCache(
            candidate.track.id || candidate.track.path,
            candidate.lyrics,
            parsedForCache,
            false
          ).catch(() => {});
        }
      }

      // Update in-memory track library
      const updatedTracks = usePlayerStore
        .getState()
        .tracks.map((t) =>
          t.id === candidate.track.id ? { ...t, unsynced_lyrics: candidate.lyrics } : t
        );
      setTracks(updatedTracks);

      if (window.__TAURI_INTERNALS__) {
        await invoke('save_library', { tracks: updatedTracks }).catch(() => {});
      }

      setCandidates((prev) =>
        prev.map((c) => (c.track.id === candidate.track.id ? { ...c, status: 'embedded' } : c))
      );

      // Auto-advance to next song in filtered list if available
      if (activeCandidateIdx < filteredCandidates.length - 1) {
        handleSelectCandidate(activeCandidateIdx + 1);
      }
    } catch (err) {
      console.error('Failed to embed lyrics:', err);
      setCandidates((prev) =>
        prev.map((c) => (c.track.id === candidate.track.id ? { ...c, status: 'failed' } : c))
      );
    }
  };

  // Embed All Found Candidates (Parallel Worker Pool)
  const handleEmbedAll = async () => {
    const pendingCandidates = candidates.filter((c) => c.status !== 'embedded');
    if (pendingCandidates.length === 0) return;

    setIsBatchEmbedding(true);
    let currentStoreTracks = [...usePlayerStore.getState().tracks];
    const embedConcurrency = 6;
    let nextEmbedIdx = 0;
    let completedEmbeds = 0;

    const embedWorkers = Array.from(
      { length: Math.min(embedConcurrency, pendingCandidates.length) },
      async () => {
        while (nextEmbedIdx < pendingCandidates.length) {
          const idx = nextEmbedIdx++;
          const candidate = pendingCandidates[idx];

          try {
            if (window.__TAURI_INTERNALS__) {
              await invoke('embed_lyrics', {
                path: candidate.track.path,
                lyrics: candidate.lyrics,
              });
            }

            if (usePlayerStore.getState().isRomanizationEnabled) {
              const parsedForCache = parseRichLyrics(candidate.lyrics, { inferWordSync: false });
              if (hasNonLatinScript(parsedForCache.map((l) => l.content))) {
                enrichLyricsWithCache(
                  candidate.track.id || candidate.track.path,
                  candidate.lyrics,
                  parsedForCache,
                  false
                ).catch(() => {});
              }
            }

            currentStoreTracks = currentStoreTracks.map((t) =>
              t.id === candidate.track.id ? { ...t, unsynced_lyrics: candidate.lyrics } : t
            );

            setCandidates((prev) =>
              prev.map((c) =>
                c.track.id === candidate.track.id ? { ...c, status: 'embedded' } : c
              )
            );
          } catch (e) {
            console.error('Batch embed failed for', candidate.track.title, e);
            setCandidates((prev) =>
              prev.map((c) =>
                c.track.id === candidate.track.id ? { ...c, status: 'failed' } : c
              )
            );
          } finally {
            completedEmbeds++;
            setBatchEmbedProgress({ current: completedEmbeds, total: pendingCandidates.length });
          }
        }
      }
    );

    await Promise.all(embedWorkers);

    setTracks(currentStoreTracks);
    if (window.__TAURI_INTERNALS__) {
      await invoke('save_library', { tracks: currentStoreTracks }).catch(() => {});
    }

    setIsBatchEmbedding(false);
    setBatchEmbedProgress(null);
  };

  // Reject a candidate track (bad translation or bad sync)
  const handleRejectCandidate = (candidateToReject?: WordSyncCandidate) => {
    const candidate = candidateToReject || activeCandidate;
    if (!candidate) return;

    // Add to rejected IDs
    setRejectedTrackIds((prev) => {
      const updated = new Set(prev);
      updated.add(candidate.track.id);
      rejectedTrackIdsRef.current = updated;
      try {
        localStorage.setItem('prism_word_sync_rejected_ids', JSON.stringify(Array.from(updated)));
      } catch {}
      return updated;
    });

    // Remove from candidates list
    setCandidates((prev) => prev.filter((c) => c.track.id !== candidate.track.id));

    // Keep active index in bounds
    if (activeCandidateIdx >= filteredCandidates.length - 1) {
      setActiveCandidateIdx(Math.max(0, filteredCandidates.length - 2));
    }
  };

  const handleResetRejected = () => {
    if (window.confirm(`Reset ${rejectedTrackIds.size} rejected track(s) so they can be discovered again?`)) {
      rejectedTrackIdsRef.current.clear();
      setRejectedTrackIds(new Set());
      try {
        localStorage.removeItem('prism_word_sync_rejected_ids');
      } catch {}
    }
  };

  // Dynamic concurrency adjuster (can be called anytime, even while actively scanning!)
  const handleSetConcurrency = (newCount: number) => {
    setScanConcurrency(newCount);
    scanConcurrencyRef.current = newCount;

    if (isScanningRef.current && !abortControllerRef.current?.signal.aborted) {
      const active = activeWorkersCountRef.current;
      if (newCount > active) {
        const toSpawn = Math.min(newCount - active, Math.max(0, targetTracksRef.current.length - nextTrackIdxRef.current));
        for (let i = 0; i < toSpawn; i++) {
          spawnWorker();
        }
      }
      setScanProgress((prev) =>
        prev ? { ...prev, activeWorkers: Math.min(newCount, targetTracksRef.current.length) } : null
      );
    }
  };

  // Worker loop for dynamic concurrency pool
  const spawnWorker = async () => {
    if (!isScanningRef.current || abortControllerRef.current?.signal.aborted) return;
    activeWorkersCountRef.current++;

    setScanProgress((prev) =>
      prev ? { ...prev, activeWorkers: activeWorkersCountRef.current } : null
    );

    try {
      while (
        nextTrackIdxRef.current < targetTracksRef.current.length &&
        !abortControllerRef.current?.signal.aborted &&
        isScanningRef.current
      ) {
        // If user decreased concurrency, gracefully terminate this worker
        if (activeWorkersCountRef.current > scanConcurrencyRef.current) {
          break;
        }

        const idx = nextTrackIdxRef.current++;
        const track = targetTracksRef.current[idx];
        if (!track) break;

        try {
          const shouldWaitInline =
            providerStrategy === 'apple-only' ||
            (providerStrategy === 'patient-fallback' && !circleBackAppleMusic);
          let skippedAppleDueToRateLimit = false;

          const discovered = await searchEnhancedLyrics(
            track.title,
            track.artist,
            track.album,
            track.duration_secs,
            abortControllerRef.current?.signal,
            strictWordSyncOnly,
            {
              strategy: providerStrategy,
              waitForRateLimit: shouldWaitInline,
              onRateLimitWait: (remSec, prov) => {
                setRateLimitStatus({ provider: prov, remainingSecs: remSec });
              },
              onProviderRateLimited: (prov) => {
                if (prov === 'Apple Music') {
                  skippedAppleDueToRateLimit = true;
                }
              },
            }
          );

          if (!isAppleMusicRateLimited()) {
            setRateLimitStatus(null);
          }

          // If Apple Music was skipped due to rate-limit cooldown and circle-back is enabled,
          // queue this track to re-check against Apple Music at the end of the scan pass.
          if (
            skippedAppleDueToRateLimit &&
            circleBackAppleMusic &&
            providerStrategy !== 'apple-only' &&
            !abortControllerRef.current?.signal.aborted
          ) {
            if (!deferredAppleTracksRef.current.some((t) => t.id === track.id)) {
              deferredAppleTracksRef.current.push(track);
            }
          }

          // Mark track as scanned
          scannedTrackIdsRef.current.add(track.id);

          if (discovered && discovered.lyrics?.trim()) {
            const trackHasSynced = hasLrcTimestamps(track.unsynced_lyrics);
            const trackHasWordSync = isWordSyncedLrc(track.unsynced_lyrics) || Boolean(inferWordSyncedLyrics && trackHasSynced);
            const trackHasTranslation = hasTranslationInLyrics(track.unsynced_lyrics);
            const discoveredHasWordSync = discovered.hasWordSync || Boolean(inferWordSyncedLyrics && discovered.isSynced);

            const isUpgrade =
              (discoveredHasWordSync && !trackHasWordSync) ||
              (discovered.hasTranslation && !trackHasTranslation) ||
              (discovered.isSynced && !trackHasSynced);

            if ((isUpgrade || !onlyMissingWordSync || Boolean(scopedTracks)) && !rejectedTrackIdsRef.current.has(track.id)) {
              const candidate: WordSyncCandidate = {
                track,
                lyrics: discovered.lyrics,
                status: 'found',
                hasWordSync: discoveredHasWordSync,
                hasTranslation: discovered.hasTranslation,
                isSynced: discovered.isSynced,
                source: discovered.source,
              };
              setCandidates((prev) => {
                if (prev.some((c) => c.track.id === track.id)) return prev;
                return [...prev, candidate];
              });
            }
          }
        } catch (e) {
          // Skip on glitch
        } finally {
          completedCountRef.current++;
          if (!abortControllerRef.current?.signal.aborted && isScanningRef.current) {
            setScanProgress({
              current: completedCountRef.current,
              total: targetTracksRef.current.length,
              currentTitle: `${track.title} • ${track.artist}`,
              activeWorkers: activeWorkersCountRef.current,
            });
          }
        }

        // Pacing delay to avoid triggering external IP rate limits during library-wide scans
        await new Promise((r) => setTimeout(r, 220));
      }
    } finally {
      activeWorkersCountRef.current--;
      setScanProgress((prev) =>
        prev ? { ...prev, activeWorkers: activeWorkersCountRef.current } : null
      );

      // Persist scanned IDs
      try {
        localStorage.setItem(
          'prism_word_sync_scanned_ids',
          JSON.stringify(Array.from(scannedTrackIdsRef.current))
        );
        setScannedTrackIds(new Set(scannedTrackIdsRef.current));
      } catch {}

      // If all pass-1 workers finished, either run the Apple Music circle-back pass or finalize
      if (activeWorkersCountRef.current <= 0 && isScanningRef.current) {
        if (
          !circleBackStartedRef.current &&
          deferredAppleTracksRef.current.length > 0 &&
          !abortControllerRef.current?.signal.aborted
        ) {
          circleBackStartedRef.current = true;
          runAppleCircleBackPass();
        } else if (!circleBackStartedRef.current) {
          setIsScanning(false);
          isScanningRef.current = false;
          setRomanizerBatchMode(false);
          setScanProgress(null);
          setRateLimitStatus(null);
          abortControllerRef.current = null;
        }
      }
    }
  };

  // Phase 2: Circle back to Apple Music for any tracks skipped due to rate limits during Pass 1
  const runAppleCircleBackPass = async () => {
    const deferred = [...deferredAppleTracksRef.current];
    deferredAppleTracksRef.current = [];

    try {
      let completed = 0;
      setScanProgress({
        current: 0,
        total: deferred.length,
        currentTitle: `Circling back to Apple Music for ${deferred.length} rate-limited track(s)...`,
        activeWorkers: 1,
      });

      for (const track of deferred) {
        if (abortControllerRef.current?.signal.aborted || !isScanningRef.current) {
          break;
        }

        try {
          const discovered = await searchEnhancedLyrics(
            track.title,
            track.artist,
            track.album,
            track.duration_secs,
            abortControllerRef.current?.signal,
            strictWordSyncOnly,
            {
              strategy: 'apple-only',
              waitForRateLimit: true,
              onRateLimitWait: (remSec, prov) => {
                setRateLimitStatus({ provider: prov, remainingSecs: remSec });
              },
            }
          );

          if (!isAppleMusicRateLimited()) {
            setRateLimitStatus(null);
          }

          if (discovered && discovered.lyrics?.trim() && !rejectedTrackIdsRef.current.has(track.id)) {
            const discoveredHasWordSync =
              discovered.hasWordSync || Boolean(inferWordSyncedLyrics && discovered.isSynced);
            const appleCandidate: WordSyncCandidate = {
              track,
              lyrics: discovered.lyrics,
              status: 'found',
              hasWordSync: discoveredHasWordSync,
              hasTranslation: discovered.hasTranslation,
              isSynced: discovered.isSynced,
              source: discovered.source,
            };

            setCandidates((prev) => {
              const existingIdx = prev.findIndex((c) => c.track.id === track.id);
              if (existingIdx !== -1) {
                // Upgrade existing un-embedded fallback candidate with Apple Music result
                if (prev[existingIdx].status === 'embedded') return prev;
                const next = [...prev];
                next[existingIdx] = appleCandidate;
                return next;
              }
              return [...prev, appleCandidate];
            });
          }
        } catch {
          // Ignore individual retry errors
        } finally {
          completed++;
          if (!abortControllerRef.current?.signal.aborted && isScanningRef.current) {
            setScanProgress({
              current: completed,
              total: deferred.length,
              currentTitle: `Apple Music retry: ${track.title} • ${track.artist}`,
              activeWorkers: 1,
            });
          }
        }
      }
    } finally {
      circleBackStartedRef.current = false;
      setIsScanning(false);
      isScanningRef.current = false;
      setRomanizerBatchMode(false);
      setScanProgress(null);
      setRateLimitStatus(null);
      abortControllerRef.current = null;
    }
  };

  const handleStartSearch = async (mode: 'continue' | 'all') => {
    if (isScanning) return;

    let targetTracks: Track[] = [];
    const candidateIds = new Set(candidates.map((c) => c.track.id));

    if (scopedTracks) {
      // Scoped to tracks chosen via multi-selection BatchActionPill
      if (mode === 'all') {
        targetTracks = scopedTracks.filter((t) => isEligibleTrack(t));
      } else {
        targetTracks = scopedTracks.filter((t) => {
          if (rejectedTrackIdsRef.current.has(t.id)) return false;
          return isEligibleTrack(t);
        });
      }
    } else if (mode === 'all') {
      if (
        candidates.length > 0 &&
        !window.confirm('Rescan all tracks from scratch? This will clear current candidate results.')
      ) {
        return;
      }
      scannedTrackIdsRef.current.clear();
      setScannedTrackIds(new Set());
      try {
        localStorage.removeItem('prism_word_sync_scanned_ids');
      } catch {}

      setCandidates([]);
      setActiveCandidateIdx(0);
      targetTracks = tracks.filter((t) => isEligibleTrack(t));
    } else {
      // mode === 'continue': keep existing candidates and scan remaining tracks
      targetTracks = tracks.filter((t) => {
        if (candidateIds.has(t.id)) return false;
        if (scannedTrackIdsRef.current.has(t.id)) return false;
        if (rejectedTrackIdsRef.current.has(t.id)) return false;
        return isEligibleTrack(t);
      });
    }

    if (targetTracks.length === 0) {
      alert(
        scopedTracks
          ? 'None of the selected tracks match the current filter checkboxes (e.g. they may already have word-by-word sync). Uncheck a filter above to scan them anyway.'
          : 'All eligible library tracks have already been scanned! You can click "Rescan All" to re-verify.'
      );
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    isScanningRef.current = true;
    setIsScanning(true);
    setRomanizerBatchMode(true);

    targetTracksRef.current = targetTracks;
    nextTrackIdxRef.current = 0;
    completedCountRef.current = 0;
    activeWorkersCountRef.current = 0;
    deferredAppleTracksRef.current = [];
    circleBackStartedRef.current = false;

    const numWorkers = Math.min(scanConcurrencyRef.current, targetTracks.length);

    setScanProgress({
      current: 0,
      total: targetTracks.length,
      currentTitle: `Starting search with ${numWorkers} worker agent(s)...`,
      activeWorkers: numWorkers,
    });

    for (let i = 0; i < numWorkers; i++) {
      spawnWorker();
    }
  };

  const handlePauseSearch = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    isScanningRef.current = false;
    deferredAppleTracksRef.current = [];
    circleBackStartedRef.current = false;
    setIsScanning(false);
    setRomanizerBatchMode(false);
    setScanProgress(null);
    setRateLimitStatus(null);

    try {
      localStorage.setItem(
        'prism_word_sync_scanned_ids',
        JSON.stringify(Array.from(scannedTrackIdsRef.current))
      );
      setScannedTrackIds(new Set(scannedTrackIdsRef.current));
    } catch {}
  };


  const handleClearResults = () => {
    if (
      window.confirm(
        'Clear all saved candidates? This will also reset scanned progress so you can scan fresh.'
      )
    ) {
      setCandidates([]);
      setActiveCandidateIdx(0);
      scannedTrackIdsRef.current.clear();
      setScannedTrackIds(new Set());
      try {
        localStorage.removeItem('prism_word_sync_candidates');
        localStorage.removeItem('prism_word_sync_scanned_ids');
      } catch (e) {
        console.warn('Failed to clear candidates from localStorage:', e);
      }
    }
  };

  return (
    <div className="glass-card rounded-2xl border border-white/10 shadow-xl transition-all shrink-0">
      {/* Accordion Header */}
      <div
        onClick={toggleCollapse}
        className={`flex items-center justify-between p-5 cursor-pointer hover:bg-white/[0.02] transition-colors select-none ${
          isCollapsed ? 'rounded-2xl' : 'rounded-t-2xl'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0 pr-2">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
              color: 'var(--color-stop-1, #6366f1)',
            }}
          >
            <Mic2 className="w-4.5 h-4.5" />
          </div>
          <div className="flex flex-col min-w-0">
            <h3 className="text-sm font-bold text-white">Word-Synced Lyrics & Translation Finder</h3>
            <p className="text-xs text-zinc-400 truncate">
              Scan library for word-by-word timestamps and dual-language translations
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden sm:inline-flex px-2.5 py-1 rounded-full text-[11px] font-mono font-bold bg-white/5 border border-white/10 text-zinc-300">
            {candidates.length > 0
              ? `${candidates.length} Found • ${remainingToEmbed} Left`
              : `${tracks.length} Songs in Library`}
          </span>
          <ChevronDown
            className={`w-4 h-4 text-zinc-400 transition-transform duration-200 ${
              !isCollapsed ? 'rotate-180' : ''
            }`}
          />
        </div>
      </div>

      {/* Accordion Content */}
      {!isCollapsed && (
        <div className="p-5 pt-0 border-t border-white/5 flex flex-col gap-5 mt-1">
          {/* Scoped Multi-Selection Filter Banner */}
          {scopedTracks && (
            <div
              className="mt-3 p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 animate-in fade-in"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 14%, transparent)',
                borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
              }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <List className="w-4 h-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                <div className="flex flex-col min-w-0">
                  <span className="text-xs font-bold text-white">
                    Scoped to {scopedTracks.length} Selected Track{scopedTracks.length === 1 ? '' : 's'}
                  </span>
                  <span className="text-[11px] text-zinc-300 truncate">
                    {scopedTracks
                      .slice(0, 3)
                      .map((t) => t.title)
                      .join(', ')}
                    {scopedTracks.length > 3 ? ` +${scopedTracks.length - 3} more` : ''}
                  </span>
                </div>
              </div>
              <button
                type="button"
                disabled={isScanning}
                onClick={() => setLyricsFinderTargetTrackIds(null)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-zinc-200 hover:text-white bg-black/30 hover:bg-black/50 border border-white/10 transition-all cursor-pointer disabled:opacity-50 shrink-0 self-start sm:self-auto"
                title="Clear track filter and return to full library scanning"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>Clear Filter (All Library)</span>
              </button>
            </div>
          )}

          {/* Action Toolbar & Description */}
          <div className="flex flex-col gap-3 pt-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <p className="text-xs text-zinc-400 max-w-xl leading-relaxed">
                {scopedTracks
                  ? `Searching only the ${scopedTracks.length} selected song(s). Configure your filter and provider options below, then start the search.`
                  : 'Scan your music library for word-by-word syllable timestamps and dual-language translations. Audition tracks with real-time synchronized karaoke and embed directly into audio tags.'}
              </p>

              {/* Scan Actions: Continue Search, Pause Search, Rescan All, Clear Results */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isScanning ? (
                  <button
                    onClick={handlePauseSearch}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-amber-300 border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 transition-all cursor-pointer shadow-sm"
                  >
                    <Pause className="w-4 h-4" />
                    <span>Pause Search</span>
                  </button>
                ) : (
                  <>
                    <button
                      onClick={() => handleStartSearch('continue')}
                      disabled={activeSourceTracks.length === 0}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-white transition-all shadow-md hover:scale-105 active:scale-95 cursor-pointer disabled:opacity-50 disabled:pointer-events-none"
                      style={{
                        background: 'linear-gradient(135deg, var(--color-stop-1, #6366f1), var(--color-stop-2, #8b5cf6))',
                      }}
                      title={
                        scopedTracks
                          ? `Search ${unscannedRemainingCount} eligible track(s) from your ${scopedTracks.length} selected track(s)`
                          : candidates.length > 0
                          ? `Keep existing ${candidates.length} candidates and search ${unscannedRemainingCount} remaining tracks`
                          : 'Start scanning library tracks'
                      }
                    >
                      <Search className="w-4 h-4" />
                      <span>
                        {scopedTracks
                          ? `Search Selected (${unscannedRemainingCount} eligible)`
                          : candidates.length > 0
                          ? unscannedRemainingCount > 0
                            ? `Continue Search (${unscannedRemainingCount} left)`
                            : 'Scan New Tracks'
                          : `Start Search (${unscannedRemainingCount} tracks)`}
                      </span>
                    </button>

                    <button
                      onClick={() => handleStartSearch('all')}
                      disabled={tracks.length === 0}
                      className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold text-zinc-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-all cursor-pointer disabled:opacity-50 disabled:pointer-events-none"
                      title="Rescan entire library from scratch (re-checks all tracks)"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Rescan All</span>
                    </button>

                    {rejectedTrackIds.size > 0 && (
                      <button
                        onClick={handleResetRejected}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-zinc-400 hover:text-zinc-200 bg-white/5 hover:bg-white/10 border border-white/10 transition-all cursor-pointer"
                        title="Clear rejected songs list so previously dismissed tracks can be discovered again"
                      >
                        <span>Reset Rejected ({rejectedTrackIds.size})</span>
                      </button>
                    )}

                    {candidates.length > 0 && (
                      <button
                        onClick={handleClearResults}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-rose-400 hover:text-rose-300 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 transition-all cursor-pointer"
                        title="Delete saved candidate results and reset scanned progress"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear List</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

      {/* Filter Options */}
      <div className="flex flex-col gap-2 p-3.5 rounded-xl bg-white/5 border border-white/5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-white">Only scan tracks missing Word-by-Word sync</span>
              <span className="text-[11px] text-zinc-400">
                Skips songs that already have word-by-word syllable timestamps (&lt;mm:ss.xx&gt;)
              </span>
            </div>
          </div>
          <Checkbox
            checked={onlyMissingWordSync}
            onChange={(e) => setOnlyMissingWordSync(e.target.checked)}
            disabled={isScanning}
            size="small"
            sx={{
              color: 'var(--color-stop-1, #6366f1)',
              '&.Mui-checked': {
                color: 'var(--color-stop-1, #6366f1)',
              },
              p: 0.5,
            }}
          />
        </div>

        <div className="border-t border-white/5 pt-2 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Globe className="w-4 h-4 text-emerald-400" />
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-white">Also scan tracks missing Translations</span>
              <span className="text-[11px] text-zinc-400">
                Include songs missing dual-language translations (uncheck if your songs already have word sync and don't need translations)
              </span>
            </div>
          </div>
          <Checkbox
            checked={onlyMissingTranslation}
            onChange={(e) => setOnlyMissingTranslation(e.target.checked)}
            disabled={isScanning}
            size="small"
            sx={{
              color: 'var(--color-stop-1, #6366f1)',
              '&.Mui-checked': {
                color: 'var(--color-stop-1, #6366f1)',
              },
              p: 0.5,
            }}
          />
        </div>

        <div className="border-t border-white/5 pt-2 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Zap className="w-4 h-4 text-amber-400" />
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-white">Strict Mode: Word-by-Word only</span>
              <span className="text-[11px] text-zinc-400">
                Never accept basic line-synced lyrics from LRCLIB; only import if rich word-sync lyrics are found
              </span>
            </div>
          </div>
          <Checkbox
            checked={strictWordSyncOnly}
            onChange={(e) => setStrictWordSyncOnly(e.target.checked)}
            disabled={isScanning}
            size="small"
            sx={{
              color: 'var(--color-stop-1, #6366f1)',
              '&.Mui-checked': {
                color: 'var(--color-stop-1, #6366f1)',
              },
              p: 0.5,
            }}
          />
        </div>
      </div>

      {/* Provider Quality & Rate Limit Strategy Selector */}
      <div className="flex flex-col gap-2.5 p-3.5 rounded-xl bg-white/5 border border-white/5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-3">
            <Server className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-white">Lyric Provider Strategy</span>
              <span className="text-[11px] text-zinc-400">
                Control provider priority and whether to wait out Apple Music rate limits
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1 bg-black/40 p-1 rounded-xl border border-white/10 shrink-0 self-start sm:self-auto flex-wrap">
            <button
              onClick={() => setProviderStrategy('patient-fallback')}
              disabled={isScanning}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer disabled:opacity-50 ${
                providerStrategy === 'patient-fallback'
                  ? 'text-white shadow-md font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
              style={
                providerStrategy === 'patient-fallback'
                  ? { backgroundColor: 'var(--color-stop-1, #6366f1)' }
                  : undefined
              }
              title="Ensures every single track attempts Apple Music first (paces requests and waits out iTunes rate limits). Cascades to Kugou/LRCLIB if Apple has no match."
            >
              Apple Music + Fallback
            </button>
            <button
              onClick={() => setProviderStrategy('apple-only')}
              disabled={isScanning}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer disabled:opacity-50 ${
                providerStrategy === 'apple-only'
                  ? 'text-white shadow-md font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
              style={
                providerStrategy === 'apple-only'
                  ? { backgroundColor: 'var(--color-stop-1, #6366f1)' }
                  : undefined
              }
              title="Strictly queries Apple Music only for official studio syllables. Waits out rate limits patiently. Never falls back to community providers."
            >
              Only Best Provider (Apple Only)
            </button>
            <button
              onClick={() => setProviderStrategy('fast-cascade')}
              disabled={isScanning}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer disabled:opacity-50 ${
                providerStrategy === 'fast-cascade'
                  ? 'text-white shadow-md font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
              style={
                providerStrategy === 'fast-cascade'
                  ? { backgroundColor: 'var(--color-stop-1, #6366f1)' }
                  : undefined
              }
              title="Fastest scan speed. Queries Apple Music first, but if rate-limited, immediately skips Apple Music and uses Kugou/LRCLIB without waiting."
            >
              Fast Cascade (Skip Limit)
            </button>
          </div>
        </div>

        <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-black/20 border border-white/5 text-zinc-400 flex items-center justify-between">
          <span>
            {providerStrategy === 'patient-fallback' && (
              <>
                <strong className="text-zinc-200">Apple Music + Fallback (Recommended):</strong> Every track is guaranteed an Apple Music check. Paces calls (~2.5s) and pauses on 403 cooldowns so no track skips Apple Music. Falls back to Kugou, BetterLyrics, and LRCLIB only if not in Apple's catalog.
              </>
            )}
            {providerStrategy === 'apple-only' && (
              <>
                <strong className="text-zinc-200">Only Best Provider (Apple Music Only):</strong> Exclusively queries Apple Music for studio-grade syllable TTML. Waits out Akamai rate limits patiently and never imports community or basic line-synced lyrics.
              </>
            )}
            {providerStrategy === 'fast-cascade' && (
              <>
                <strong className="text-zinc-200">Fast Cascade:</strong> Tries Apple Music, but if rate-limited, subsequent songs skip Apple Music and immediately cascade down to Kugou and LRCLIB without waiting.
              </>
            )}
          </span>
        </div>

        {/* Circle-Back Retry Toggle (when not strictly apple-only) */}
        {providerStrategy !== 'apple-only' && (
          <div className="border-t border-white/5 pt-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <RefreshCw className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-semibold text-white">
                  Circle back to Apple Music for rate-limited tracks at the end
                </span>
                <span className="text-[11px] text-zinc-400">
                  If Apple Music hits a cooldown mid-scan, keep scanning with fallback providers now and automatically wait out the limit at the end to re-check skipped tracks with Apple Music.
                </span>
              </div>
            </div>
            <Checkbox
              checked={circleBackAppleMusic}
              onChange={(e) => setCircleBackAppleMusic(e.target.checked)}
              disabled={isScanning}
              size="small"
              sx={{
                color: 'var(--color-stop-1, #6366f1)',
                '&.Mui-checked': {
                  color: 'var(--color-stop-1, #6366f1)',
                },
                p: 0.5,
              }}
            />
          </div>
        )}
      </div>

      {/* Parallel Worker Agents Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 rounded-xl bg-white/5 border border-white/5 gap-3">
        <div className="flex items-center gap-3">
          <Zap className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
          <div className="flex flex-col">
            <span className="text-xs font-semibold text-white">Parallel Worker Agents</span>
            <span className="text-[11px] text-zinc-400">
              Adjust number of concurrent agents anytime — changes take effect immediately even while searching
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1 bg-black/40 p-1 rounded-xl border border-white/10 shrink-0 self-start sm:self-auto">
          {[
            { count: 2, label: '2x Gentle' },
            { count: 4, label: '4x Balanced' },
            { count: 6, label: '6x Fast' },
            { count: 8, label: '8x Turbo' },
            { count: 12, label: '12x Max' },
          ].map((opt) => (
            <button
              key={opt.count}
              onClick={() => handleSetConcurrency(opt.count)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                scanConcurrency === opt.count
                  ? 'text-white shadow-md font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
              style={
                scanConcurrency === opt.count
                  ? { backgroundColor: 'var(--color-stop-1, #6366f1)' }
                  : undefined
              }
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Advanced Settings & Service Status (Bottom Right Toggle) */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-end">
          <button
            onClick={() => setShowAdvancedSettings((prev) => !prev)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-zinc-400 hover:text-zinc-200 bg-white/5 hover:bg-white/10 border border-white/10 transition-all cursor-pointer"
          >
            <Server className="w-3.5 h-3.5 text-zinc-400" />
            <span>Advanced Settings & Service Status</span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform duration-200 ${
                showAdvancedSettings ? 'rotate-180 text-white' : ''
              }`}
            />
          </button>
        </div>

        {showAdvancedSettings && (
          <div className="p-4 rounded-xl bg-black/30 border border-white/10 flex flex-col gap-3.5 animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-indigo-400" />
                <span className="text-xs font-bold text-white">
                  Lyric Engine Status (4-Tier Fallback Cascade)
                </span>
              </div>
              <button
                onClick={checkAllServices}
                disabled={isCheckingServices}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-zinc-300 bg-white/5 hover:bg-white/10 border border-white/10 transition-all cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isCheckingServices ? 'animate-spin' : ''}`} />
                <span>{isCheckingServices ? 'Checking...' : 'Check All Status'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {Object.entries(serviceStatuses).map(([key, service]) => {
                const isOnline = service.status === 'online';
                const isOffline = service.status === 'offline';
                const isChecking = service.status === 'checking';

                return (
                  <div
                    key={key}
                    className="p-3 rounded-xl bg-white/[0.03] border border-white/5 flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isOnline
                              ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                              : isOffline
                              ? 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.6)]'
                              : isChecking
                              ? 'bg-amber-400 animate-pulse'
                              : 'bg-zinc-500'
                          }`}
                        />
                        <span className="text-xs font-bold text-white">{service.name}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] text-zinc-500 font-mono">{service.tier}</span>
                        {key === 'Apple Music' && isAppleMusicRateLimited() ? (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full border bg-amber-500/10 text-amber-300 border-amber-500/30 animate-pulse">
                              Rate Limited ({getAppleMusicCooldownRemaining()}s)
                            </span>
                            <button
                              onClick={() => {
                                resetAppleMusicCooldown();
                                checkAllServices();
                              }}
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                              title="Reset Apple Music rate limit timer"
                            >
                              Reset
                            </button>
                          </div>
                        ) : (
                          <span
                            className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full border ${
                              isOnline
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                : isOffline
                                ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                                : isChecking
                                ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                : 'bg-zinc-500/10 text-zinc-400 border-zinc-500/30'
                            }`}
                          >
                            {isOnline
                              ? 'Online'
                              : isOffline
                              ? 'Offline'
                              : isChecking
                              ? 'Checking...'
                              : 'Standby'}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-[11px] text-zinc-400 flex items-center justify-between gap-2">
                      <span className="truncate">{service.features}</span>
                      <span className="text-[10px] font-mono text-zinc-500 shrink-0">{service.endpoint}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Live Rate Limit Wait Status Banner */}
      {isScanning && rateLimitStatus && rateLimitStatus.remainingSecs > 0 && (
        <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 flex items-center justify-between gap-3 animate-in fade-in">
          <div className="flex items-center gap-2.5 min-w-0">
            <Activity className="w-4 h-4 text-amber-400 animate-pulse shrink-0" />
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-semibold text-amber-200">
                {rateLimitStatus.provider} Rate Limit Active — Pausing for {rateLimitStatus.remainingSecs}s
              </span>
              <span className="text-[11px] text-amber-300/80 truncate">
                Waiting out Akamai/Apple cooldown so every track is guaranteed an Apple Music check without skipping.
              </span>
            </div>
          </div>
          <button
            onClick={() => {
              resetAppleMusicCooldown();
              setRateLimitStatus(null);
            }}
            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/30 transition-all cursor-pointer shrink-0"
            title="Force bypass the cooldown timer immediately"
          >
            Force Resume
          </button>
        </div>
      )}

      {/* Live Scanning Progress Bar */}
      {isScanning && scanProgress && (
        <div
          className="p-4 rounded-xl border flex flex-col gap-2.5 animate-in fade-in"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 10%, transparent)',
            borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
          }}
        >
          <div className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2 text-white font-medium truncate max-w-[70%]">
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              <span className="truncate">{scanProgress.currentTitle}</span>
            </div>
            <span className="font-mono text-zinc-400 shrink-0">
              {scanProgress.current} / {scanProgress.total} (
              {Math.round((scanProgress.current / (scanProgress.total || 1)) * 100)}%)
            </span>
          </div>
          <div className="w-full h-2 bg-black/40 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.round((scanProgress.current / (scanProgress.total || 1)) * 100)}%`,
                background: 'linear-gradient(90deg, var(--color-stop-1, #6366f1), var(--color-stop-2, #8b5cf6))',
              }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span className="flex items-center gap-1.5">
              <Zap className="w-3 h-3" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              <span>{scanProgress.activeWorkers ?? scanConcurrency} worker agent(s) active (switch speeds above anytime)</span>
            </span>
            <span style={{ color: 'var(--color-stop-1, #6366f1)' }} className="font-semibold">
              Found {candidates.length} candidate(s)
            </span>
          </div>
        </div>
      )}

      {/* Batch Actions & Summary Bar */}
      {candidates.length > 0 && (
        <div
          className="p-4 rounded-xl border flex flex-col gap-3"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
            borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
          }}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              <div>
                <span className="text-xs font-bold text-white">
                  {candidates.length} Enhanced Lyrics Discovered
                </span>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400 mt-0.5">
                  <span className="flex items-center gap-1 font-semibold text-indigo-400">
                    <Zap className="w-3 h-3" />
                    {wordSyncCount} Word-by-Word
                  </span>
                  <span>•</span>
                  <span className="flex items-center gap-1 font-semibold text-emerald-400">
                    <Globe className="w-3 h-3" />
                    {translationCount} Translated
                  </span>
                  <span>•</span>
                  <span className="flex items-center gap-1 font-semibold text-sky-400">
                    <Music className="w-3 h-3" />
                    {syncedCount} Synced
                  </span>
                  <span>•</span>
                  <span className="text-zinc-300">
                    {embeddedCount} embedded • {remainingToEmbed} ready to embed
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={handleClearResults}
                disabled={isBatchEmbedding || isScanning}
                className="px-3 py-1.5 rounded-lg text-xs text-rose-400 hover:text-rose-300 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 transition-colors cursor-pointer disabled:opacity-50"
              >
                Clear List
              </button>

              <button
                onClick={handleEmbedAll}
                disabled={isBatchEmbedding || remainingToEmbed === 0}
                className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-white transition-all shadow-md hover:scale-105 active:scale-95 cursor-pointer disabled:opacity-50 disabled:pointer-events-none"
                style={{
                  backgroundColor: 'var(--color-stop-1, #6366f1)',
                }}
              >
                {isBatchEmbedding ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>
                      Embedding {batchEmbedProgress?.current}/{batchEmbedProgress?.total}...
                    </span>
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    <span>Embed All Found ({remainingToEmbed})</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Filter Tabs & Candidate List Drawer Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => {
                  setCandidateFilter('all');
                  setActiveCandidateIdx(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  candidateFilter === 'all'
                    ? 'bg-white/20 text-white shadow-sm'
                    : 'bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10'
                }`}
              >
                All ({candidates.length})
              </button>

              <button
                onClick={() => {
                  setCandidateFilter('wordsync');
                  setActiveCandidateIdx(0);
                }}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  candidateFilter === 'wordsync'
                    ? 'bg-indigo-500/30 text-indigo-200 border border-indigo-500/40 shadow-sm'
                    : 'bg-white/5 text-zinc-400 hover:text-indigo-300 hover:bg-indigo-500/10'
                }`}
              >
                <Zap className="w-3 h-3 text-indigo-400" />
                Word-by-Word ({wordSyncCount})
              </button>

              <button
                onClick={() => {
                  setCandidateFilter('translation');
                  setActiveCandidateIdx(0);
                }}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  candidateFilter === 'translation'
                    ? 'bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 shadow-sm'
                    : 'bg-white/5 text-zinc-400 hover:text-emerald-300 hover:bg-emerald-500/10'
                }`}
              >
                <Globe className="w-3 h-3 text-emerald-400" />
                With Translation ({translationCount})
              </button>

              <button
                onClick={() => {
                  setCandidateFilter('synced');
                  setActiveCandidateIdx(0);
                }}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  candidateFilter === 'synced'
                    ? 'bg-sky-500/30 text-sky-200 border border-sky-500/40 shadow-sm'
                    : 'bg-white/5 text-zinc-400 hover:text-sky-300 hover:bg-sky-500/10'
                }`}
              >
                <Music className="w-3 h-3 text-sky-400" />
                Synced ({syncedCount})
              </button>

              <button
                onClick={() => {
                  setCandidateFilter('pending');
                  setActiveCandidateIdx(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  candidateFilter === 'pending'
                    ? 'bg-white/20 text-white shadow-sm'
                    : 'bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10'
                }`}
              >
                Pending ({remainingToEmbed})
              </button>

              <button
                onClick={() => {
                  setCandidateFilter('embedded');
                  setActiveCandidateIdx(0);
                }}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  candidateFilter === 'embedded'
                    ? 'bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 shadow-sm'
                    : 'bg-white/5 text-zinc-400 hover:text-emerald-300 hover:bg-emerald-500/10'
                }`}
              >
                <Check className="w-3 h-3" />
                Embedded ({embeddedCount})
              </button>
            </div>

            <button
              onClick={() => setShowCandidateList((prev) => !prev)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-zinc-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-all cursor-pointer ml-auto"
            >
              <List className="w-3.5 h-3.5" />
              <span>{showCandidateList ? 'Hide Candidate List' : `Browse Tracks (${filteredCandidates.length})`}</span>
            </button>
          </div>

          {/* Quick Track Browser Drawer */}
          {showCandidateList && (
            <div className="max-h-56 overflow-y-auto custom-scrollbar rounded-xl border border-white/10 bg-black/60 p-2 flex flex-col gap-1 mt-1">
              {filteredCandidates.length === 0 ? (
                <div className="text-center py-4 text-xs text-zinc-500">
                  No candidates match the selected filter.
                </div>
              ) : (
                filteredCandidates.map((c, idx) => {
                  const feats = getCandidateFeatures(c, inferWordSyncedLyrics);
                  const isCurrent = idx === activeCandidateIdx;
                  return (
                    <button
                      key={`${c.track.id}-${idx}`}
                      onClick={() => handleSelectCandidate(idx)}
                      className={`flex items-center justify-between p-2 rounded-lg text-left transition-all cursor-pointer ${
                        isCurrent
                          ? 'bg-white/15 text-white border border-white/20'
                          : 'hover:bg-white/5 text-zinc-300'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 mr-2">
                        <span className="font-mono text-[11px] text-zinc-500 w-6 shrink-0 text-right">
                          {idx + 1}.
                        </span>
                        <span className="text-xs font-medium truncate">
                          {c.track.title}
                        </span>
                        <span className="text-[11px] text-zinc-400 truncate">
                          • {c.track.artist}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {feats.hasWordSync ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center gap-0.5">
                            <Zap className="w-2.5 h-2.5" />
                            {feats.hasNativeWordSync ? 'Word' : 'Inferred'}
                          </span>
                        ) : feats.isSynced ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-500/20 text-sky-300 border border-sky-500/30 flex items-center gap-0.5">
                            <Music className="w-2.5 h-2.5" />
                            Synced
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[10px] text-zinc-500 bg-white/5 border border-white/5">
                            Plain
                          </span>
                        )}

                        {feats.hasTranslation && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-0.5">
                            <Globe className="w-2.5 h-2.5" />
                            Trans
                          </span>
                        )}

                        {c.status === 'embedded' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-400 flex items-center gap-0.5">
                            <Check className="w-2.5 h-2.5" />
                          </span>
                        )}

                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRejectCandidate(c);
                          }}
                          className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/15 transition-colors cursor-pointer"
                          title="Reject candidate (dismiss from list)"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {/* One-by-One Review & Audition Interface */}
      {activeCandidate && (
        <div className="p-5 rounded-2xl border border-white/10 bg-black/40 flex flex-col gap-5">
          {/* Candidate Stepper Navigation */}
          <div className="flex flex-wrap items-center justify-between border-b border-white/10 pb-3 gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-zinc-400 font-medium">Candidate</span>
              <span className="font-bold text-white">
                {activeCandidateIdx + 1} of {filteredCandidates.length}
              </span>

              {/* Status Badge */}
              {activeCandidate.status === 'embedded' ? (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                  <Check className="w-3 h-3" />
                  Embedded
                </span>
              ) : activeCandidate.status === 'embedding' ? (
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1 animate-pulse"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                    color: 'var(--color-stop-1, #6366f1)',
                    borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                  }}
                >
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  Embedding...
                </span>
              ) : (
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                    color: 'var(--color-stop-1, #6366f1)',
                    borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                  }}
                >
                  Ready to Embed
                </span>
              )}

              {/* Word-by-Word Badge */}
              {activeFeatures.hasWordSync ? (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/25 text-indigo-300 border border-indigo-500/40 flex items-center gap-1 shadow-sm">
                  <Zap className="w-3 h-3 text-indigo-400" />
                  {activeFeatures.hasNativeWordSync ? 'Word-by-Word Sync' : 'Inferred Word-Sync'}
                </span>
              ) : activeFeatures.isSynced ? (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-sky-500/20 text-sky-300 border border-sky-500/30 flex items-center gap-1">
                  <Music className="w-3 h-3 text-sky-400" />
                  Line-Synced
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-zinc-800 text-zinc-400 border border-white/10 flex items-center gap-1">
                  Plain Lyrics
                </span>
              )}

              {/* Translation Badge */}
              {activeFeatures.hasTranslation && (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/25 text-emerald-300 border border-emerald-500/40 flex items-center gap-1 shadow-sm">
                  <Globe className="w-3 h-3 text-emerald-400" />
                  Bilingual Translation
                </span>
              )}

              {/* Source Badge */}
              {activeCandidate.source && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-white/10 text-zinc-300 border border-white/10">
                  {activeCandidate.source}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 ml-auto">
              <button
                onClick={() => handleSelectCandidate(activeCandidateIdx - 1)}
                disabled={activeCandidateIdx === 0}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                title="Previous Candidate"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                onClick={() => handleSelectCandidate(activeCandidateIdx + 1)}
                disabled={activeCandidateIdx === filteredCandidates.length - 1}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                title="Next Candidate"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Track Info & Mini Player Controls */}
            <div className="lg:col-span-5 flex flex-col gap-4">
              {/* Track Info Card */}
              <div className="flex items-center gap-3 p-3.5 rounded-xl bg-white/5 border border-white/5">
                <CandidateArt track={activeCandidate.track} />
                <div className="flex flex-col min-w-0 flex-1">
                  <span className="text-sm font-bold text-white truncate" title={activeCandidate.track.title}>
                    {activeCandidate.track.title}
                  </span>
                  <span className="text-xs text-zinc-300 truncate" title={activeCandidate.track.artist}>
                    {activeCandidate.track.artist}
                  </span>
                  <span className="text-[11px] text-zinc-500 truncate" title={activeCandidate.track.album}>
                    {activeCandidate.track.album}
                  </span>
                  {/* Feature Badges for This Track */}
                  <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                    {activeFeatures.hasWordSync ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                        <Zap className="w-2.5 h-2.5 text-indigo-400" /> {activeFeatures.hasNativeWordSync ? 'Word-Synced' : 'Inferred Word-Sync'}
                      </span>
                    ) : activeFeatures.isSynced ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-500/20 text-sky-300 border border-sky-500/30">
                        <Music className="w-2.5 h-2.5 text-sky-400" /> Line-Synced
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-800 text-zinc-400 border border-white/10">
                        Plain Lyrics
                      </span>
                    )}

                    {activeFeatures.hasTranslation && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                        <Globe className="w-2.5 h-2.5 text-emerald-400" /> Bilingual LRC
                      </span>
                    )}

                    {activeCandidate.source && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-white/10 text-zinc-300 border border-white/10">
                        {activeCandidate.source}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Mini Audio Player */}
              <div className="p-4 rounded-xl bg-black/60 border border-white/10 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    Audition Track
                  </span>
                  <span className="text-[11px] font-mono text-zinc-400">
                    {formatTime(isCandidatePlayingThis ? currentTime : 0)} /{' '}
                    {formatTime(activeCandidate.track.duration_secs || duration)}
                  </span>
                </div>

                {/* Seekbar */}
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={activeCandidate.track.duration_secs || duration || 100}
                    step={0.1}
                    value={isCandidatePlayingThis ? currentTime : 0}
                    onChange={(e) => {
                      const pos = parseFloat(e.target.value);
                      if (!isCandidatePlayingThis) {
                        playTrack(activeCandidate.track);
                      }
                      seek(pos);
                    }}
                    className="w-full accent-indigo-500 h-1.5 bg-zinc-800 rounded-lg cursor-pointer transition-all"
                    style={{
                      accentColor: 'var(--color-stop-1, #6366f1)',
                    }}
                  />
                </div>

                {/* Player Controls & Quick Jumps */}
                <div className="flex items-center justify-between pt-1">
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        if (isCandidatePlayingThis) {
                          seek(Math.max(0, currentTime - 5));
                        }
                      }}
                      disabled={!isCandidatePlayingThis}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-40 transition-colors cursor-pointer"
                      title="Rewind 5 seconds"
                    >
                      -5s
                    </button>
                    <button
                      onClick={() => {
                        if (isCandidatePlayingThis) {
                          seek(currentTime + 5);
                        }
                      }}
                      disabled={!isCandidatePlayingThis}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-40 transition-colors cursor-pointer"
                      title="Forward 5 seconds"
                    >
                      +5s
                    </button>
                  </div>

                  <button
                    onClick={() => handleTogglePlayCandidate(activeCandidate.track)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white shadow-md hover:scale-105 active:scale-95 transition-all cursor-pointer"
                    style={{
                      backgroundColor: 'var(--color-stop-1, #6366f1)',
                    }}
                  >
                    {isCandidatePlayingThis && isPlaying ? (
                      <>
                        <Pause className="w-4 h-4 fill-white" />
                        <span>Pause</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4 fill-white" />
                        <span>Play Preview</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Action Buttons: Embed or Skip */}
              <div className="flex items-center gap-2 pt-2">
                <button
                  onClick={() => handleEmbedCandidate()}
                  disabled={activeCandidate.status === 'embedded' || activeCandidate.status === 'embedding'}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold text-white transition-all shadow-md hover:brightness-110 active:scale-95 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor:
                      activeCandidate.status === 'embedded'
                        ? '#10b981'
                        : 'var(--color-stop-1, #6366f1)',
                  }}
                >
                  {activeCandidate.status === 'embedded' ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Embedded in File</span>
                    </>
                  ) : activeCandidate.status === 'embedding' ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Embedding...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      <span>Embed Lyrics into File</span>
                    </>
                  )}
                </button>

                <button
                  onClick={() => handleRejectCandidate(activeCandidate)}
                  className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold text-rose-300 hover:text-rose-100 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 transition-all cursor-pointer"
                  title="Reject this candidate (won't appear again in scan results)"
                >
                  <XCircle className="w-4 h-4" />
                  <span>Reject</span>
                </button>

                <button
                  onClick={() => handleSelectCandidate(activeCandidateIdx + 1)}
                  disabled={activeCandidateIdx === filteredCandidates.length - 1}
                  className="px-4 py-2.5 rounded-xl text-xs font-semibold text-zinc-300 hover:text-white bg-white/10 hover:bg-white/15 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer"
                >
                  Skip
                </button>
              </div>
            </div>

            {/* Right Column: Live Word-Synced Karaoke Lyrics & Translation Preview */}
            <div className="lg:col-span-7 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1 pb-1">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5 shrink-0">
                    <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    <span>Live Preview</span>
                  </span>
                  {activeFeatures.hasWordSync ? (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center gap-1">
                      <Zap className="w-2.5 h-2.5 text-indigo-400" />
                      {activeFeatures.hasNativeWordSync ? 'Word-by-Word' : 'Inferred Word-Sync'}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-zinc-800 text-zinc-400 border border-white/10">
                      Line-Synced
                    </span>
                  )}
                  {activeFeatures.hasTranslation && (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                      <Globe className="w-2.5 h-2.5 text-emerald-400" />
                      Translation
                    </span>
                  )}
                  {isRomanizationEnabled && (
                    <span title="Romanization Enabled" className="px-1.5 py-0.5 rounded text-[10px] text-zinc-400 bg-white/5 border border-white/10 flex items-center gap-1">
                      <Languages className="w-3 h-3 text-indigo-400" />
                      Rom
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-zinc-500 shrink-0 ml-auto font-medium">
                  Click any line or word to seek audio
                </span>
              </div>

              {/* Scrollable container strictly isolated to prevent page scrolling */}
              <div
                ref={lyricsScrollContainerRef}
                className="h-80 overflow-y-auto custom-scrollbar p-4 rounded-xl bg-black/60 border border-white/10 flex flex-col gap-3.5"
              >
                {enrichedLines.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-center text-zinc-500 text-xs">
                    No lyrics available to preview
                  </div>
                ) : (
                  enrichedLines.map((line, idx) => {
                    const isLineActive = activeLineIndices.has(idx) || idx === activeLineIndex;
                    const isLinePast = !isLineActive && activeLineIndex >= 0 && idx < activeLineIndex;

                    const showRom = isRomanizationEnabled && Boolean(line.romanized);
                    const showTrans = isTranslationEnabled && Boolean(line.translation);

                    let mainText = line.content;
                    if (showTrans && translationMode === 'replace' && line.translation) {
                      mainText = line.translation;
                    } else if (showRom && romanizationMode === 'replace' && line.romanized) {
                      mainText = line.romanized;
                    }

                    const subRom = showRom && romanizationMode === 'below' ? line.romanized : null;
                    const subTrans = showTrans && translationMode === 'below' ? line.translation : null;

                    return (
                      <div
                        key={`line-${idx}`}
                        ref={isLineActive ? activeLineRef : null}
                        onClick={() => {
                          if (!isCandidatePlayingThis) {
                            playTrack(activeCandidate.track);
                          }
                          seek(line.startSecs);
                        }}
                        className={`p-2.5 rounded-xl transition-all duration-200 cursor-pointer flex flex-col items-center justify-center text-center select-none ${
                          isLineActive
                            ? 'font-bold scale-[1.02] shadow-lg border'
                            : isLinePast
                            ? 'text-zinc-300 opacity-80'
                            : 'text-zinc-500 hover:text-zinc-300 opacity-60'
                        }`}
                        style={{
                          backgroundColor: isLineActive
                            ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 16%, transparent)'
                            : undefined,
                          borderColor: isLineActive
                            ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)'
                            : undefined,
                        }}
                      >
                        {/* Main Syllables with Word-by-Word active highlight */}
                        {line.hasSyllables && isLineActive ? (
                          <div className="w-full flex flex-wrap justify-center items-baseline">
                            {(() => {
                              if (isTranslationEnabled && translationMode === 'replace' && line.translation) {
                                const transWords = line.translation.trim().split(/\s+/).filter(Boolean);
                                const wordDur = line.durationMs / Math.max(1, transWords.length);
                                return transWords.map((word, wIdx) => {
                                  const sylStart = line.timeMs + (wIdx * wordDur);
                                  const sylEnd = sylStart + wordDur;
                                  const isSylActive =
                                    isCandidatePlayingThis &&
                                    activeTimeMs >= sylStart &&
                                    activeTimeMs < sylEnd;
                                  const isSylPast =
                                    isCandidatePlayingThis && activeTimeMs >= sylEnd;

                                  return (
                                    <span
                                      key={`trans-syl-${wIdx}`}
                                      className="inline-block transition-all duration-150 mr-[0.3em]"
                                      style={{
                                        color: isSylActive
                                          ? '#ffffff'
                                          : isSylPast
                                          ? 'rgba(255, 255, 255, 0.95)'
                                          : 'rgba(255, 255, 255, 0.45)',
                                        transform: isSylActive ? 'scale(1.12) translateY(-2px)' : 'scale(1)',
                                        textShadow: isSylActive
                                          ? '0 0 14px rgba(255, 255, 255, 0.6), 0 0 24px var(--color-stop-1, #6366f1)'
                                          : undefined,
                                      }}
                                    >
                                      {word}
                                    </span>
                                  );
                                });
                              }

                              // Romanization replace: use per-syllable romanizedText or fall back to word-split
                              if (isRomanizationEnabled && romanizationMode === 'replace' && line.romanized) {
                                const hasSylRom = line.syllables.some((syl) => syl.romanizedText);
                                if (!hasSylRom) {
                                  const romWords = line.romanized.trim().split(/\s+/).filter(Boolean);
                                  const wordDur = line.durationMs / Math.max(1, romWords.length);
                                  return romWords.map((word, wIdx) => {
                                    const sylStart = line.timeMs + (wIdx * wordDur);
                                    const sylEnd = sylStart + wordDur;
                                    const isSylActive =
                                      isCandidatePlayingThis &&
                                      activeTimeMs >= sylStart &&
                                      activeTimeMs < sylEnd;
                                    const isSylPast =
                                      isCandidatePlayingThis && activeTimeMs >= sylEnd;

                                    return (
                                      <span
                                        key={`rom-syl-${wIdx}`}
                                        className="inline-block transition-all duration-150 mr-[0.3em]"
                                        style={{
                                          color: isSylActive
                                            ? '#ffffff'
                                            : isSylPast
                                            ? 'rgba(255, 255, 255, 0.95)'
                                            : 'rgba(255, 255, 255, 0.45)',
                                          transform: isSylActive ? 'scale(1.12) translateY(-2px)' : 'scale(1)',
                                          textShadow: isSylActive
                                            ? '0 0 14px rgba(255, 255, 255, 0.6), 0 0 24px var(--color-stop-1, #6366f1)'
                                            : undefined,
                                        }}
                                      >
                                        {word}
                                      </span>
                                    );
                                  });
                                }
                              }

                              return line.syllables.map((syl, sIdx) => {
                                const sylStart = syl.timeMs;
                                const sylEnd = syl.timeMs + syl.durationMs;
                                const isSylActive =
                                  isCandidatePlayingThis &&
                                  activeTimeMs >= sylStart &&
                                  activeTimeMs < sylEnd;
                                const isSylPast =
                                  isCandidatePlayingThis && activeTimeMs >= sylEnd;

                                const sylDisplay =
                                  isRomanizationEnabled && romanizationMode === 'replace' && syl.romanizedText
                                    ? syl.romanizedText
                                    : syl.text;

                                return (
                                  <span
                                    key={`syl-${sIdx}`}
                                    className={`inline-block transition-all duration-150 ${
                                      syl.hasTrailingSpace ? 'mr-[0.3em]' : ''
                                    }`}
                                    style={{
                                      color: isSylActive
                                        ? '#ffffff'
                                        : isSylPast
                                        ? 'rgba(255, 255, 255, 0.95)'
                                        : 'rgba(255, 255, 255, 0.45)',
                                      transform: isSylActive ? 'scale(1.12) translateY(-2px)' : 'scale(1)',
                                      textShadow: isSylActive
                                        ? '0 0 14px rgba(255, 255, 255, 0.6), 0 0 24px var(--color-stop-1, #6366f1)'
                                        : undefined,
                                    }}
                                  >
                                    {sylDisplay}
                                  </span>
                                );
                              });
                            })()}
                          </div>
                        ) : (
                          <span
                            className="text-sm font-medium"
                            style={isLineActive ? { color: '#ffffff' } : undefined}
                          >
                            {mainText}
                          </span>
                        )}

                        {/* Word-by-Word Romanization Underneath */}
                        {subRom && (
                          line.hasSyllables && isLineActive ? (
                            <div className="w-full flex flex-wrap justify-center items-center gap-1 font-mono mt-1.5 select-none">
                              {(() => {
                                const hasSylRom = line.syllables.some((syl) => syl.romanizedText);
                                if (!hasSylRom && line.romanized) {
                                  const romWords = line.romanized.trim().split(/\s+/).filter(Boolean);
                                  const wordDur = line.durationMs / Math.max(1, romWords.length);
                                  return romWords.map((word, wIdx) => {
                                    const sylStart = line.timeMs + wIdx * wordDur;
                                    const sylEnd = sylStart + wordDur;
                                    const isSylActive =
                                      isCandidatePlayingThis && activeTimeMs >= sylStart && activeTimeMs < sylEnd;
                                    const isSylPast = isCandidatePlayingThis && activeTimeMs >= sylEnd;

                                    return (
                                      <span
                                        key={`syl-rom-split-${wIdx}`}
                                        className={`inline-block transition-all duration-150 ${
                                          wIdx < romWords.length - 1 ? 'mr-[0.28em]' : ''
                                        }`}
                                        style={{
                                          fontSize: '11px',
                                          color: isSylActive
                                            ? '#ffffff'
                                            : isSylPast
                                            ? 'rgba(255, 255, 255, 0.85)'
                                            : 'rgba(255, 255, 255, 0.45)',
                                          fontWeight: isSylActive ? 700 : 400,
                                          transform: isSylActive ? 'scale(1.06) translateY(-1px)' : 'scale(1)',
                                          textShadow: isSylActive
                                            ? '0 0 10px rgba(255, 255, 255, 0.6), 0 0 18px var(--color-stop-1, #6366f1)'
                                            : undefined,
                                        }}
                                      >
                                        {word}
                                      </span>
                                    );
                                  });
                                }

                                return line.syllables.map((syl, sIdx) => {
                                  const sylStart = syl.timeMs;
                                  const sylEnd = syl.timeMs + syl.durationMs;
                                  const isSylActive =
                                    isCandidatePlayingThis && activeTimeMs >= sylStart && activeTimeMs < sylEnd;
                                  const isSylPast = isCandidatePlayingThis && activeTimeMs >= sylEnd;
                                  const romText = syl.romanizedText || syl.text;

                                  return (
                                    <span
                                      key={`syl-rom-${sIdx}`}
                                      className={`inline-block transition-all duration-150 ${
                                        syl.hasTrailingSpace ? 'mr-[0.28em]' : ''
                                      }`}
                                      style={{
                                        fontSize: '11px',
                                        color: isSylActive
                                          ? '#ffffff'
                                          : isSylPast
                                          ? 'rgba(255, 255, 255, 0.85)'
                                          : 'rgba(255, 255, 255, 0.45)',
                                        fontWeight: isSylActive ? 700 : 400,
                                        transform: isSylActive ? 'scale(1.06) translateY(-1px)' : 'scale(1)',
                                        textShadow: isSylActive
                                          ? '0 0 10px rgba(255, 255, 255, 0.6), 0 0 18px var(--color-stop-1, #6366f1)'
                                          : undefined,
                                      }}
                                    >
                                      {romText}
                                    </span>
                                  );
                                });
                              })()}
                            </div>
                          ) : (
                            <div
                              className="w-full flex items-center justify-center font-mono font-normal mt-1.5 text-xs select-none"
                              style={{
                                color: 'rgba(255, 255, 255, 0.6)',
                              }}
                            >
                              <span>{subRom}</span>
                            </div>
                          )
                        )}

                        {/* Word-by-Word Translation Underneath */}
                        {subTrans && (
                          line.hasSyllables && isLineActive ? (
                            <div className="w-full flex flex-wrap justify-center items-center gap-1 font-sans mt-1.5 select-none">
                              {(() => {
                                const transWords = subTrans.trim().split(/\s+/).filter(Boolean);
                                const wordDur = line.durationMs / Math.max(1, transWords.length);
                                return transWords.map((word, wIdx) => {
                                  const sylStart = line.timeMs + (wIdx * wordDur);
                                  const sylEnd = sylStart + wordDur;
                                  const isSylActive =
                                    isCandidatePlayingThis && activeTimeMs >= sylStart && activeTimeMs < sylEnd;
                                  const isSylPast = isCandidatePlayingThis && activeTimeMs >= sylEnd;

                                  return (
                                    <span
                                      key={`syl-trans-${wIdx}`}
                                      className="inline-block transition-all duration-150 mr-[0.28em]"
                                      style={{
                                        fontSize: '11px',
                                        color: isSylActive
                                          ? '#ffffff'
                                          : isSylPast
                                          ? 'rgba(255, 255, 255, 0.85)'
                                          : 'rgba(255, 255, 255, 0.45)',
                                        fontWeight: isSylActive ? 700 : 400,
                                        transform: isSylActive ? 'scale(1.06) translateY(-1px)' : 'scale(1)',
                                        textShadow: isSylActive
                                          ? '0 0 10px rgba(255, 255, 255, 0.6), 0 0 18px var(--color-stop-1, #6366f1)'
                                          : undefined,
                                      }}
                                    >
                                      {word}
                                    </span>
                                  );
                                });
                              })()}
                            </div>
                          ) : (
                            <div
                              className="w-full flex items-center justify-center font-sans font-normal mt-1.5 text-xs select-none"
                              style={{
                                color: 'rgba(255, 255, 255, 0.6)',
                              }}
                            >
                              <span>{subTrans}</span>
                            </div>
                          )
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}
        </div>
      )}
    </div>
  );
};
