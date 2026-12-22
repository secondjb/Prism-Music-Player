import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { useShallow } from 'zustand/react/shallow';
import { PopoutLyricsSettings } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { usePopoutSync } from '../../hooks/usePopoutSync';
import { parseRichLyrics, ParsedLyricLine } from '../../utils/lyricsParser';
import { fetchLrclibLyrics } from '../../utils/lrclibFetcher';
import { enrichLyricsWithCache } from '../../utils/japaneseRomanizer';
import { ensureLyricsFontsLoaded } from '../../utils/lyricsFonts';
import {
  InterludeGap,
  buildLyricTimingIndex,
  computeActiveLyricState,
  getLineEndSecs,
  ANIMATION_OPTIONS,
} from './types';
import { LyricLineRow } from './LyricLineRow';
import { InterludeIndicator } from '../InterludeIndicator';
import { calculateBalancedFontSize } from '../../utils/lyricsTypography';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { updateLogoGradientFromImage } from '../../utils/colorExtractor';
import { usePrebakedBlur } from '../../utils/usePrebakedBlur';
import { smoothScrollTo30Fps } from '../../utils/smoothScroll';
import { createCoalescedRafScheduler, shouldResyncLyricsScroll } from '../../utils/lyricsScrollSync';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Pin,
  PinOff,
  Settings,
  X,
  Minus,
  Music,
  Check,
  Disc3,
  Sliders,
  RotateCcw,
  ArrowLeftRight,
  Columns2,
  Rows,
} from 'lucide-react';
import Slider from '@mui/material/Slider';
import Tooltip from '@mui/material/Tooltip';
import IconButton from '@mui/material/IconButton';
import Switch from '@mui/material/Switch';
import Box from '@mui/material/Box';


const formatTime = (secs: number) => {
  const s = Math.max(0, Math.floor(secs));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, '0')}`;
};

const PopoutSeekbar: React.FC<{
  duration: number;
  onSeek: (secs: number) => void;
}> = React.memo(({ duration, onSeek }) => {
  const currentTimeSecs = usePlayerStore((s) => s.currentTime);
  const [dragSeekVal, setDragSeekVal] = useState<number | null>(null);
  const displayVal = dragSeekVal !== null ? dragSeekVal : currentTimeSecs;

  return (
    <div className="shrink-0 flex items-center gap-2 pt-1 z-10">
      <span className="text-xs font-mono font-medium text-white/90 drop-shadow w-8 text-right shrink-0">
        {formatTime(displayVal)}
      </span>
      <Slider
        size="small"
        value={displayVal}
        min={0}
        max={duration || 1}
        step={0.5}
        onChange={(_e, val) => {
          setDragSeekVal(val as number);
        }}
        onChangeCommitted={(_e, val) => {
          const target = val as number;
          setDragSeekVal(null);
          usePlayerStore.setState({ currentTime: target });
          onSeek(target);
        }}
        sx={{
          p: '4px 0',
          color: 'var(--color-stop-1, #6366f1)',
          '& .MuiSlider-thumb': {
            width: 10,
            height: 10,
            transition: '0.2s cubic-bezier(.47,1.64,.41,.8)',
            '&:before': { boxShadow: '0 2px 8px 0 rgba(0,0,0,0.4)' },
            '&:hover, &.Mui-focusVisible': {
              boxShadow:
                '0px 0px 0px 6px color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
            },
          },
          '& .MuiSlider-rail': {
            opacity: 0.25,
          },
        }}
      />
      <span className="text-xs font-mono font-medium text-white/90 drop-shadow w-8 shrink-0">
        {formatTime(duration)}
      </span>
    </div>
  );
});

export const LyricsPopoutView: React.FC = () => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const duration = usePlayerStore((s) => s.duration);
  const volume = usePlayerStore((s) => s.volume);
  const popoutSettings = usePlayerStore((s) => s.popoutLyricsSettings);
  const setPopoutSettings = usePlayerStore((s) => s.setPopoutLyricsSettings);
  const preferWordSyncedLyrics = usePlayerStore((s) => s.preferWordSyncedLyrics);
  const inferWordSyncedLyrics = usePlayerStore((s) => s.inferWordSyncedLyrics);
  const preferOnlineLyrics = usePlayerStore((s) => s.preferOnlineLyrics);

  const isRomanizationEnabled = usePlayerStore((s) => s.isRomanizationEnabled);
  const romanizationMode = usePlayerStore((s) => s.romanizationMode);
  const toggleRomanization = usePlayerStore((s) => s.toggleRomanization);
  const setRomanizationMode = usePlayerStore((s) => s.setRomanizationMode);

  const isTranslationEnabled = usePlayerStore((s) => s.isTranslationEnabled);
  const translationMode = usePlayerStore((s) => s.translationMode);
  const toggleTranslation = usePlayerStore((s) => s.toggleTranslation);
  const setTranslationMode = usePlayerStore((s) => s.setTranslationMode);
  const lyricsAnimationStyle = usePlayerStore((s) => s.lyricsAnimationStyle);
  const setLyricsAnimationStyle = usePlayerStore((s) => s.setLyricsAnimationStyle);

  const { sendCommand } = usePopoutSync();

  // Helper to persist settings locally and broadcast to main window
  const updateSettings = useCallback(
    (partial: Partial<PopoutLyricsSettings>) => {
      setPopoutSettings(partial);
      sendCommand('setPopoutSettings', partial);
    },
    [setPopoutSettings, sendCommand]
  );

  const [rawLrc, setRawLrc] = useState<string>('');
  const [lines, setLines] = useState<ParsedLyricLine[]>([]);
  const [isLoadingLyrics, setIsLoadingLyrics] = useState(false);
  const [showSettingsDrawer, setShowSettingsDrawer] = useState(false);
  const [isPinned, setIsPinned] = useState(popoutSettings.alwaysOnTop ?? true);

  const [isUserScrolled, setIsUserScrolled] = useState(false);
  const isProgrammaticScrollRef = useRef(false);
  const userScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelSmoothScrollRef = useRef<(() => void) | null>(null);

  const lyricsScrollRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [contentSize, setContentSize] = useState({ width: 440, height: 260 });
  const [artAspectRatio, setArtAspectRatio] = useState<number | null>(null);

  useEffect(() => {
    ensureLyricsFontsLoaded();
    return () => {
      if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
      cancelSmoothScrollRef.current?.();
    };
  }, []);

  // Full-resolution album art (not restricted to low-res thumbnail)
  const trackArt = useTrackArt(currentTrack);
  const bgTrackArt = useTrackArt(currentTrack, { thumbnail: true, maxSize: 128 });
  const prebakedArtBg = usePrebakedBlur(
    bgTrackArt || trackArt,
    popoutSettings.bgBlurAmount ?? 80,
    popoutSettings.backgroundStyle === 'album_art_blur'
  );

  // Update album art gradient CSS variables across document
  useEffect(() => {
    const art = bgTrackArt || trackArt;
    if (art) {
      const albumKey = currentTrack
        ? `${currentTrack.artist || ''}::${currentTrack.album || currentTrack.id}`
        : null;
      updateLogoGradientFromImage(art, albumKey);
    }
  }, [bgTrackArt, trackArt, currentTrack]);

  // Ensure body background is transparent in popout mode
  useEffect(() => {
    document.documentElement.style.backgroundColor = 'transparent';
    document.body.style.backgroundColor = 'transparent';
    return () => {
      document.documentElement.style.backgroundColor = '';
      document.body.style.backgroundColor = '';
    };
  }, []);

  // Measure content container for responsive font scaling
  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContentSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [popoutSettings.layoutMode]);

  // Sync Tauri window always on top state with preference
  useEffect(() => {
    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      getCurrentWindow().setAlwaysOnTop(isPinned).catch(() => {});
    }
  }, [isPinned]);

  const togglePin = () => {
    const next = !isPinned;
    setIsPinned(next);
    updateSettings({ alwaysOnTop: next });
    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      getCurrentWindow().setAlwaysOnTop(next).catch(() => {});
    }
  };

  const handleMinimize = () => {
    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      getCurrentWindow().minimize().catch(() => {});
    }
  };

  const handleClose = () => {
    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      invoke('close_lyrics_popout').catch(() => {
        getCurrentWindow().close().catch(() => {});
      });
    }
  };

  // High-frequency audio position polling directly from Rust CPAL atomic clock (paused when hidden)
  useEffect(() => {
    if (!isPlaying) return;
    let isCancelled = false;
    let interval: ReturnType<typeof setInterval> | null = null;

    const pollPosition = async () => {
      if (document.hidden) return;
      if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
        try {
          const res: any = await invoke('get_playback_position');
          const pos = Array.isArray(res) ? res[0] : res;
          if (!isCancelled && typeof pos === 'number' && !isNaN(pos) && pos >= 0) {
            usePlayerStore.setState({ currentTime: pos });
          }
        } catch {}
      }
    };

    const startPolling = () => {
      if (interval || document.hidden) return;
      pollPosition();
      interval = setInterval(pollPosition, 150);
    };

    const stopPolling = () => {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        startPolling();
      }
    };

    startPolling();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      isCancelled = true;
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isPlaying]);

  // Load lyrics when currentTrack changes
  useEffect(() => {
    if (!currentTrack) {
      setRawLrc('');
      setLines([]);
      return;
    }

    let isMounted = true;
    const hasLrcTimestamps = (text: string) => /\[\d{1,2}:\d{2}/.test(text);

    if (!preferOnlineLyrics && currentTrack.unsynced_lyrics && hasLrcTimestamps(currentTrack.unsynced_lyrics)) {
      setRawLrc(currentTrack.unsynced_lyrics);
      setIsLoadingLyrics(false);
      return;
    }

    const loadLyrics = async () => {
      setIsLoadingLyrics(true);

      if (preferOnlineLyrics) {
        const preferWord =
          usePlayerStore.getState().popoutLyricsSettings.karaokeMode === 'word' || preferWordSyncedLyrics;
        const online = await fetchLrclibLyrics(
          currentTrack.title,
          currentTrack.artist,
          currentTrack.album,
          currentTrack.duration_secs,
          preferWord
        );
        if (isMounted && online) {
          setRawLrc(online);
          setIsLoadingLyrics(false);
          return;
        }
      }
      if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
        try {
          const lyrics: string | null = await invoke('get_track_lyrics', { path: currentTrack.path });
          if (isMounted && lyrics && lyrics.trim().length > 0) {
            setRawLrc(lyrics);
            setIsLoadingLyrics(false);
            return;
          }
        } catch {}
      }

      // Fallback: LRCLIB online lookup
      const preferWord =
        usePlayerStore.getState().popoutLyricsSettings.karaokeMode === 'word' || preferWordSyncedLyrics;
      const online = await fetchLrclibLyrics(
        currentTrack.title,
        currentTrack.artist,
        currentTrack.album,
        currentTrack.duration_secs,
        preferWord
      );
      if (isMounted) {
        setRawLrc(online || '');
        setIsLoadingLyrics(false);
      }
    };

    loadLyrics();

    return () => {
      isMounted = false;
    };
  }, [currentTrack?.id, currentTrack?.path, preferWordSyncedLyrics, preferOnlineLyrics]);

  // Reset scroll and re-align lyrics to the top when skipping or advancing tracks
  useEffect(() => {
    setIsUserScrolled(false);
    cancelSmoothScrollRef.current?.();
    cancelSmoothScrollRef.current = null;
    if (lyricsScrollRef.current) {
      lyricsScrollRef.current.scrollTop = 0;
    }
  }, [currentTrack?.id]);

  // Parse raw LRC & enrich with romanization
  useEffect(() => {
    if (!rawLrc || !rawLrc.trim()) {
      setLines([]);
      if (lyricsScrollRef.current) {
        lyricsScrollRef.current.scrollTo({ top: 0, behavior: 'auto' });
      }
      return;
    }

    const formatted = parseRichLyrics(rawLrc, { inferWordSync: inferWordSyncedLyrics });
    let isCancelled = false;

    const processRomanization = async () => {
      let processed = formatted;
      if (isRomanizationEnabled) {
        try {
          processed = await enrichLyricsWithCache(
            currentTrack?.id || currentTrack?.path || 'unknown',
            rawLrc,
            formatted,
            inferWordSyncedLyrics
          );
        } catch (e) {
          console.warn('Romanization enrichment in popout failed:', e);
        }
      }

      if (!isCancelled) {
        setLines(processed);
        if (lyricsScrollRef.current && usePlayerStore.getState().currentTime <= 1.0) {
          lyricsScrollRef.current.scrollTop = 0;
        }
      }
    };

    processRomanization();

    return () => {
      isCancelled = true;
    };
  }, [rawLrc, inferWordSyncedLyrics, isRomanizationEnabled, currentTrack?.id, currentTrack?.path]);

  // Interludes
  const interludeList = useMemo<InterludeGap[]>(() => {
    if (lines.length === 0 || lines[0].startSecs === -1) return [];
    const interludes: InterludeGap[] = [];

    if (lines[0].startSecs >= 5.0) {
      interludes.push({
        key: 'interlude-intro',
        startSecs: 0,
        endSecs: lines[0].startSecs,
        insertIndex: 0,
      });
    }

    for (let i = 0; i < lines.length - 1; i++) {
      const cur = lines[i];
      const next = lines[i + 1];
      const lineEnd = getLineEndSecs(cur);
      const gap = next.startSecs - lineEnd;
      if (gap >= 5.0) {
        interludes.push({
          key: `interlude-${i}`,
          startSecs: lineEnd,
          endSecs: next.startSecs,
          insertIndex: i + 1,
        });
      }
    }
    return interludes;
  }, [lines]);

  const lyricTimingIndex = useMemo(
    () => buildLyricTimingIndex(lines, interludeList),
    [lines, interludeList]
  );

  const interludeByInsertIndex = lyricTimingIndex.interludeByInsertIndex;

  const activeLyricState = usePlayerStore(
    useShallow((s) => computeActiveLyricState(s.currentTime, lines, interludeList, lyricTimingIndex))
  );

  const { activeIndex, activeLinesKey, activeInterludeKey, isCurrentLinePassed } = activeLyricState;

  const activeLineIndices = useMemo(() => {
    if (!activeLinesKey) return new Set<number>();
    return new Set<number>(activeLinesKey.split(',').map(Number));
  }, [activeLinesKey]);

  const activeInterlude = useMemo(() => {
    if (!activeInterludeKey) return null;
    return interludeList.find((item) => item.key === activeInterludeKey) || null;
  }, [activeInterludeKey, interludeList]);

  const handleSeek = useCallback(
    (secs: number) => {
      sendCommand('seek', secs);
    },
    [sendCommand]
  );

  const handleUserScrollIntent = useCallback(() => {
    cancelSmoothScrollRef.current?.();
    cancelSmoothScrollRef.current = null;
    isProgrammaticScrollRef.current = false;
    setIsUserScrolled(true);
  }, []);

  // Auto-scroll logic: ensures active line or active interlude is perfectly centered in the viewport
  const scrollToActive = useCallback(
    (smooth = true) => {
      const container = lyricsScrollRef.current;
      if (!container) return;

      let activeEl: HTMLElement | null = null;
      if (activeInterlude) {
        activeEl = document.getElementById(activeInterlude.key);
      } else if (activeIndex >= 0) {
        activeEl =
          activeLineRef.current ||
          document.getElementById(`lyric-line-${activeIndex}`) ||
          document.getElementById(`popout-lyric-${activeIndex}`);
      }

      if (activeEl) {
        const containerRect = container.getBoundingClientRect();
        const elRect = activeEl.getBoundingClientRect();
        const elTopRelativeToContent = elRect.top - containerRect.top + container.scrollTop;
        const targetScrollTop = Math.max(
          0,
          elTopRelativeToContent - containerRect.height / 2 + elRect.height / 2
        );
        if (!shouldResyncLyricsScroll(container.scrollTop, targetScrollTop, smooth ? 4 : 2)) {
          return;
        }
        isProgrammaticScrollRef.current = true;
        cancelSmoothScrollRef.current?.();
        if (smooth) {
          cancelSmoothScrollRef.current = smoothScrollTo30Fps(container, targetScrollTop, 260);
        } else {
          container.scrollTop = targetScrollTop;
          cancelSmoothScrollRef.current = null;
        }
        if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
        userScrollTimerRef.current = setTimeout(() => {
          isProgrammaticScrollRef.current = false;
        }, smooth ? 300 : 80);
      }
    },
    [activeIndex, activeInterlude]
  );

  useEffect(() => {
    if (!isUserScrolled) {
      scrollToActive(true);
    }
  }, [activeIndex, activeInterlude?.key, isUserScrolled, scrollToActive]);

  // Event-driven instant re-sync when popout typography, layout, or container dimensions change
  useEffect(() => {
    if (isUserScrolled || lines.length === 0) return;
    const scheduler = createCoalescedRafScheduler(() => {
      scrollToActive(false);
    });
    scheduler.schedule();
    return () => scheduler.cancel();
  }, [
    isUserScrolled,
    lines,
    contentSize.width,
    contentSize.height,
    popoutSettings.fontSize,
    popoutSettings.layoutMode,
    isRomanizationEnabled,
    romanizationMode,
    isTranslationEnabled,
    translationMode,
    scrollToActive,
  ]);

  // Background styling & true transparency (no ugly outlines on album art color)
  const bgStyle = useMemo(() => {
    const opacity = popoutSettings.opacity ?? 0.85;
    switch (popoutSettings.backgroundStyle) {
      case 'solid':
        return {
          backgroundColor: `rgba(9, 9, 11, ${opacity})`,
          border: 'none',
        };
      case 'album_art_color':
        return {
          backgroundColor: `color-mix(in srgb, var(--color-stop-1, #1e1b4b) ${Math.round(
            opacity * 55
          )}%, rgba(9, 9, 11, ${opacity}))`,
          border: 'none',
        };
      case 'transparent':
      case 'album_art_blur':
        return {
          backgroundColor: 'transparent',
          border: 'none',
          boxShadow: 'none',
        };
      case 'frosted':
      default:
        return {
          backgroundColor: `rgba(13, 13, 18, ${opacity * 0.88})`,
          backdropFilter: 'blur(28px) saturate(160%)',
          WebkitBackdropFilter: 'blur(28px) saturate(160%)',
          border: 'none',
        };
    }
  }, [popoutSettings.backgroundStyle, popoutSettings.opacity]);

  // Dynamic font sizing: using the exact same balanced calculation as the main lyrics page player
  const computedFontSize = useMemo(() => {
    const h = contentSize.height;
    const w = contentSize.width;
    const isSplit = popoutSettings.layoutMode === 'split_left' || popoutSettings.layoutMode === 'split_right';

    if (popoutSettings.fontSize === 'small') {
      const sz = Math.max(16, Math.min(24, Math.round(h * 0.075)));
      return {
        active: sz,
        inactive: Math.max(13, Math.round(sz * 0.7)),
        preset: 'normal',
      };
    }
    if (popoutSettings.fontSize === 'large') {
      const sz = Math.max(26, Math.min(46, Math.round(h * 0.135)));
      return {
        active: sz,
        inactive: Math.max(18, Math.round(sz * 0.7)),
        preset: 'large',
      };
    }

    // 'balanced' mode (default): uses the exact shared calculateBalancedFontSize algorithm
    // from the main lyrics page, ensuring active and inactive lines share the same balanced font size!
    const availWidth = Math.max(180, isSplit ? w * 0.5 - 24 : w - 24);
    const targetHeight = Math.max(180, h * 0.72);
    const balancedSz = calculateBalancedFontSize({
      lines,
      availWidth,
      targetHeight,
      isTranslationEnabled,
      translationMode,
      isRomanizationEnabled,
      romanizationMode,
      minCandidate: 20,
      maxCandidate: Math.min(46, Math.round(h * 0.16)),
      defaultFallback: Math.max(24, Math.min(38, Math.round(h * 0.11))),
    });

    return {
      active: balancedSz,
      inactive: balancedSz,
      preset: 'balanced',
    };
  }, [
    contentSize.height,
    contentSize.width,
    popoutSettings.fontSize,
    popoutSettings.layoutMode,
    lines,
    isTranslationEnabled,
    translationMode,
    isRomanizationEnabled,
    romanizationMode,
  ]);

  // Volume wheel handler
  const handleVolumeWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const delta = e.deltaY < 0 ? 0.04 : -0.04;
    const newVol = Math.max(0, Math.min(1, Math.round((volume + delta) * 100) / 100));
    sendCommand('setVolume', newVol);
  };

  return (
    <div
      className="relative w-screen h-screen flex flex-col justify-between overflow-hidden select-none text-white transition-colors duration-300"
      style={bgStyle}
    >
      {/* Album Artwork Blur Layer */}
      {popoutSettings.backgroundStyle === 'album_art_blur' && (
        <div
          className="absolute inset-0 -z-10 pointer-events-none overflow-hidden"
          style={{ opacity: popoutSettings.opacity ?? 0.85 }}
        >
          <div
            className="absolute inset-0 bg-cover bg-center transition-all duration-700 scale-110"
            style={{
              backgroundImage: prebakedArtBg ? `url(${prebakedArtBg})` : undefined,
            }}
          />
          {/* Dimmer overlay */}
          <div
            className="absolute inset-0 transition-opacity duration-300"
            style={{ backgroundColor: `rgba(9, 9, 11, ${(popoutSettings.bgDimOverlay ?? 75) / 100})` }}
          />
        </div>
      )}

      {/* Draggable Titlebar & Window Controls */}
      <div
        data-tauri-drag-region
        className="w-full h-8 px-3 flex items-center justify-between z-30 shrink-0 cursor-grab active:cursor-grabbing bg-black/10"
      >
        {/* Left: Brand / Title */}
        <div data-tauri-drag-region className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
          <Disc3
            className={`w-3.5 h-3.5 ${isPlaying ? 'animate-spin' : ''}`}
            style={{ animationDuration: '8s', color: 'var(--color-stop-1, #6366f1)' }}
          />
          <span className="tracking-wide font-semibold text-zinc-200">Prism Mini</span>
        </div>

        {/* Right: Window Controls */}
        <div className="flex items-center gap-0.5 pointer-events-auto">
          {/* Always on top Pin Toggle */}
          <Tooltip title={isPinned ? 'Unpin from Top' : 'Pin Always on Top'} arrow>
            <IconButton
              size="small"
              onClick={togglePin}
              sx={{
                p: 0.5,
                color: isPinned ? 'var(--color-stop-1, #6366f1)' : 'rgba(255,255,255,0.4)',
                bgcolor: isPinned ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)' : 'transparent',
                '&:hover': {
                  color: '#ffffff',
                  bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, transparent)',
                },
              }}
            >
              {isPinned ? <Pin size={13} className="rotate-45" /> : <PinOff size={13} />}
            </IconButton>
          </Tooltip>

          {/* Settings Drawer Toggle */}
          <Tooltip title="Configure Mini Player" arrow>
            <IconButton
              size="small"
              onClick={() => setShowSettingsDrawer((p) => !p)}
              sx={{
                p: 0.5,
                color: showSettingsDrawer ? 'var(--color-stop-1, #6366f1)' : 'rgba(255,255,255,0.6)',
                bgcolor: showSettingsDrawer
                  ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)'
                  : 'transparent',
                '&:hover': { color: '#ffffff', bgcolor: 'rgba(255,255,255,0.1)' },
              }}
            >
              <Settings size={13} />
            </IconButton>
          </Tooltip>

          {/* Minimize */}
          <Tooltip title="Minimize" arrow>
            <IconButton
              size="small"
              onClick={handleMinimize}
              sx={{
                p: 0.5,
                color: 'rgba(255,255,255,0.6)',
                '&:hover': { color: '#ffffff', bgcolor: 'rgba(255,255,255,0.1)' },
              }}
            >
              <Minus size={13} />
            </IconButton>
          </Tooltip>

          {/* Close */}
          <Tooltip title="Close Pop-Out" arrow>
            <IconButton
              size="small"
              onClick={handleClose}
              sx={{
                p: 0.5,
                color: 'rgba(255,255,255,0.6)',
                '&:hover': { color: '#f87171', bgcolor: 'rgba(239,68,68,0.15)' },
              }}
            >
              <X size={13} />
            </IconButton>
          </Tooltip>
        </div>
      </div>

      {/* Main Content Area */}
      <div
        ref={contentRef}
        className="flex-1 min-h-0 flex flex-col justify-between p-3 gap-2 relative overflow-hidden"
      >
        {/* LAYOUT A: STACKED (Default) */}
        {popoutSettings.layoutMode === 'stacked' && (
          <>
            {/* Top Track Header Info */}
            {popoutSettings.showAlbumArt && (
              <div className="flex items-center gap-2.5 shrink-0 z-10">
                <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-zinc-800 border border-white/10 shadow-md">
                  {trackArt ? (
                    <img src={trackArt} alt="Artwork" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-zinc-600">
                      <Music size={18} />
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-white truncate leading-tight">
                    {currentTrack?.title || 'No track playing'}
                  </div>
                  <div className="text-[11px] text-zinc-400 truncate leading-tight mt-0.5">
                    {currentTrack?.artist || 'Prism Music Player'}
                  </div>
                </div>
              </div>
            )}

            {/* Scrolling Lyrics Area */}
            <div
              ref={lyricsScrollRef}
              onWheel={handleUserScrollIntent}
              onTouchMove={handleUserScrollIntent}
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
              className="flex-1 min-h-0 overflow-y-auto no-scrollbar flex flex-col items-center gap-4 px-6 py-2 text-center relative"
            >
              <div style={{ height: `${Math.max(60, Math.round(contentSize.height / 2 - (computedFontSize.active * 0.7)))}px`, flexShrink: 0 }} />
              {renderLyricsContent()}
              <div style={{ height: `${Math.max(60, Math.round(contentSize.height / 2 - (computedFontSize.active * 0.7)))}px`, flexShrink: 0 }} />
            </div>
          </>
        )}

        {/* LAYOUT B & C: SPLIT VIEW (Art Left or Art Right) with 50/50 1:1 ratio matching main app */}
        {(popoutSettings.layoutMode === 'split_left' || popoutSettings.layoutMode === 'split_right') && (
          <Box
            sx={{
              flex: 1,
              minHeight: 0,
              minWidth: 0,
              width: '100%',
              height: '100%',
              display: 'flex',
              flexDirection: popoutSettings.layoutMode === 'split_right' ? 'row-reverse' : 'row',
              alignItems: 'stretch',
              gap: { xs: 1.5, sm: 2.5 },
              px: { xs: 1, sm: 2 },
              py: 1,
              overflow: 'hidden',
            }}
          >
            {/* Split Column 1: Album Art (Strict 1:1 aspect ratio, taking up to 50% width and full column height) + Track Info */}
            <Box
              sx={{
                flex: '1 1 50%',
                width: '50%',
                maxWidth: '50%',
                height: '100%',
                minWidth: 0,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'space-between',
                p: { xs: 0.5, sm: 1 },
                overflow: 'hidden',
              }}
            >
              {/* Centered Artwork Container: strictly 1:1 square that dynamically scales as space grows */}
              <Box
                sx={{
                  flex: 1,
                  minHeight: 0,
                  minWidth: 0,
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  p: { xs: 0.5, sm: 1 },
                  overflow: 'hidden',
                }}
              >
                <Box
                  className="group"
                  sx={{
                    position: 'relative',
                    aspectRatio: artAspectRatio ? `${artAspectRatio}` : '1 / 1',
                    maxHeight: '100%',
                    maxWidth: '100%',
                    height: '100%',
                    width: 'auto',
                    borderRadius: '1rem',
                    overflow: 'hidden',
                    boxShadow: 'none',
                    border: 'none',
                    outline: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    bgcolor: 'transparent',
                    flexShrink: 1,
                  }}
                >
                  {trackArt ? (
                    <img
                      src={trackArt}
                      alt={currentTrack?.title || 'Artwork'}
                      onLoad={(e) => {
                        const el = e.currentTarget;
                        if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                          setArtAspectRatio(el.naturalWidth / el.naturalHeight);
                        }
                      }}
                      style={{
                        width: '100%',
                        height: '100%',
                        maxHeight: '100%',
                        maxWidth: '100%',
                        aspectRatio: artAspectRatio ? `${artAspectRatio}` : '1 / 1',
                        objectFit: 'cover',
                        display: 'block',
                        borderRadius: '1rem',
                      }}
                    />
                  ) : (
                    <Box
                      sx={{
                        width: '100%',
                        height: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'rgb(113, 113, 122)',
                      }}
                    >
                      <Music style={{ width: '3rem', height: '3rem' }} />
                    </Box>
                  )}

                  {/* Swap Left / Right Quick Button on Hover */}
                  <Box
                    className="opacity-0 group-hover:opacity-100 transition-opacity"
                    sx={{
                      position: 'absolute',
                      top: 6,
                      right: 6,
                      zIndex: 10,
                    }}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateSettings({
                          layoutMode:
                            popoutSettings.layoutMode === 'split_left' ? 'split_right' : 'split_left',
                        });
                      }}
                      className="p-1.5 rounded-lg bg-black/75 hover:bg-black/95 text-white/80 hover:text-white backdrop-blur-md transition-all border border-white/20 shadow-lg cursor-pointer"
                      title="Swap Left / Right"
                    >
                      <ArrowLeftRight size={13} />
                    </button>
                  </Box>
                </Box>
              </Box>

              {/* Title & Artist Underneath with Responsive Typography */}
              <Box
                sx={{
                  flexShrink: 0,
                  width: '100%',
                  maxWidth: '100%',
                  textAlign: 'center',
                  pt: 0.75,
                  pb: 0.25,
                  px: 1,
                  minWidth: 0,
                }}
              >
                <Box
                  sx={{
                    fontWeight: 800,
                    color: '#ffffff',
                    fontSize: 'clamp(0.85rem, 1.8vw, 1.25rem)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    lineHeight: 1.2,
                  }}
                >
                  {currentTrack?.title || 'No track playing'}
                </Box>
                <Box
                  sx={{
                    fontWeight: 500,
                    color: 'rgba(255, 255, 255, 0.65)',
                    fontSize: 'clamp(0.75rem, 1.4vw, 0.95rem)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    lineHeight: 1.2,
                    mt: 0.5,
                  }}
                >
                  {currentTrack?.artist || 'Prism Music Player'}
                </Box>
              </Box>
            </Box>

            {/* Split Column 2: Scrolling Lyrics (50% width) */}
            <Box
              sx={{
                flex: '1 1 50%',
                width: '50%',
                maxWidth: '50%',
                height: '100%',
                minWidth: 0,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                position: 'relative',
              }}
            >
              <div
                ref={lyricsScrollRef}
                onWheel={handleUserScrollIntent}
                onTouchMove={handleUserScrollIntent}
                style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
                className="w-full h-full min-w-0 overflow-y-auto no-scrollbar flex flex-col items-center gap-4 px-6 py-2 text-center relative"
              >
                <div style={{ height: `${Math.max(60, Math.round(contentSize.height / 2 - (computedFontSize.active * 0.7)))}px`, flexShrink: 0 }} />
                {renderLyricsContent()}
                <div style={{ height: `${Math.max(60, Math.round(contentSize.height / 2 - (computedFontSize.active * 0.7)))}px`, flexShrink: 0 }} />
              </div>
            </Box>
          </Box>
        )}

        {/* Floating Re-sync to Music Button */}
        {isUserScrolled && lines.length > 0 && (
          <button
            onClick={() => {
              setIsUserScrolled(false);
              scrollToActive(true);
            }}
            style={{
              background:
                'linear-gradient(135deg, var(--color-stop-1, #6366f1), var(--color-stop-2, #818cf8))',
              boxShadow: 'none',
              border: 'none',
            }}
            className="absolute bottom-16 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1 rounded-full text-white text-[11px] font-semibold backdrop-blur-md cursor-pointer hover:brightness-110 active:scale-95 transition-all"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Re-sync</span>
          </button>
        )}

        {/* Optional Seekbar */}
        {popoutSettings.showSeekbar && (
          <PopoutSeekbar duration={duration} onSeek={handleSeek} />
        )}

        {/* Optional Playback Controls Bar */}
        {popoutSettings.showPlaybackControls && (
          <div className="relative shrink-0 flex items-center justify-center w-full h-11 z-10">
            {/* Playback Transport Buttons - centered horizontally & vertically on the bottom bar */}
            <div className="flex items-center gap-1.5 my-auto">
              <Tooltip title="Previous Track" arrow>
                <IconButton
                  size="small"
                  onClick={() => sendCommand('previousTrack')}
                  sx={{
                    p: 0.8,
                    color: '#a1a1aa',
                    '&:hover': { color: '#ffffff' },
                  }}
                >
                  <SkipBack size={18} />
                </IconButton>
              </Tooltip>

              <Box
                component="button"
                onClick={() => sendCommand('togglePlay')}
                sx={{
                  width: 36,
                  height: 36,
                  borderRadius: '50%',
                  bgcolor: 'var(--color-stop-1, #6366f1)',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  p: 0,
                  boxShadow:
                    '0 4px 16px color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                  cursor: 'pointer',
                  border: 'none',
                  outline: 'none',
                  transform: 'scale(1)',
                  transformOrigin: 'center center',
                  willChange: 'transform',
                  backfaceVisibility: 'hidden',
                  transition: 'transform 0.15s ease, filter 0.15s ease',
                  '&:hover': {
                    transform: 'scale(1.05)',
                    filter: 'brightness(1.12)',
                  },
                  '&:active': {
                    transform: 'scale(0.95)',
                  },
                }}
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? (
                  <Pause size={18} fill="#ffffff" style={{ flexShrink: 0 }} />
                ) : (
                  <Play size={18} fill="#ffffff" style={{ marginLeft: 2, flexShrink: 0 }} />
                )}
              </Box>

              <Tooltip title="Next Track" arrow>
                <IconButton
                  size="small"
                  onClick={() => sendCommand('nextTrack')}
                  sx={{
                    p: 0.8,
                    color: '#a1a1aa',
                    '&:hover': { color: '#ffffff' },
                  }}
                >
                  <SkipForward size={18} />
                </IconButton>
              </Tooltip>
            </div>

            {/* Quick Volume with Mouse Wheel Scrolling - anchored to the right */}
            <div
              onWheel={handleVolumeWheel}
              className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-1 w-24 shrink-0 cursor-pointer"
              title="Scroll to change volume"
            >
              <IconButton
                size="small"
                onClick={() => sendCommand('setVolume', volume > 0 ? 0 : 0.7)}
                sx={{ p: 0.5, color: 'rgba(255,255,255,0.6)' }}
              >
                {volume > 0 ? <Volume2 size={13} /> : <VolumeX size={13} />}
              </IconButton>
              <Slider
                size="small"
                value={volume}
                min={0}
                max={1}
                step={0.02}
                onChange={(_e, val) => sendCommand('setVolume', val as number)}
                sx={{
                  color: 'var(--color-stop-1, #6366f1)',
                  p: '4px 0',
                  '& .MuiSlider-thumb': { width: 8, height: 8 },
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Settings Overlay Drawer */}
      {showSettingsDrawer && (
        <div
          style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
          className="absolute inset-0 z-40 bg-zinc-950/95 backdrop-blur-md p-4 flex flex-col justify-between overflow-x-hidden overflow-y-auto no-scrollbar animate-in fade-in zoom-in-95 duration-200"
        >
          <div className="flex items-center justify-between pb-2 border-b border-white/10 shrink-0">
            <span className="text-xs font-bold text-white flex items-center gap-1.5">
              <Sliders size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              Mini Player Settings
            </span>
            <IconButton
              size="small"
              onClick={() => setShowSettingsDrawer(false)}
              sx={{ p: 0.5, color: 'rgba(255,255,255,0.6)' }}
            >
              <X size={15} />
            </IconButton>
          </div>

          <div
            style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
            className="flex-1 py-3 space-y-3 text-xs overflow-x-hidden overflow-y-auto no-scrollbar"
          >
            {/* Layout Mode Selector */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Layout View
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { id: 'stacked', label: 'Stacked', icon: Rows },
                  { id: 'split_left', label: 'Art Left', icon: Columns2 },
                  { id: 'split_right', label: 'Art Right', icon: Columns2 },
                ].map((item) => (
                  <button
                    key={item.id}
                    onClick={() => updateSettings({ layoutMode: item.id as any })}
                    style={
                      popoutSettings.layoutMode === item.id
                        ? {
                            borderColor: 'var(--color-stop-1, #6366f1)',
                            backgroundColor:
                              'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)',
                          }
                        : {}
                    }
                    className={`py-1.5 px-2 rounded-lg text-xs transition-all flex flex-col items-center gap-1 border ${
                      popoutSettings.layoutMode === item.id
                        ? 'text-white font-semibold'
                        : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10'
                    }`}
                  >
                    <item.icon size={14} />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Widgets Toggles */}
            <div className="space-y-1.5 pt-1 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Widgets
              </div>
              <div className="flex items-center justify-between">
                <span>Album Art</span>
                <ThemeSwitch
                  checked={popoutSettings.showAlbumArt}
                  onChange={(e) => updateSettings({ showAlbumArt: e.target.checked })}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>Seekbar</span>
                <ThemeSwitch
                  checked={popoutSettings.showSeekbar}
                  onChange={(e) => updateSettings({ showSeekbar: e.target.checked })}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>Playback Controls</span>
                <ThemeSwitch
                  checked={popoutSettings.showPlaybackControls}
                  onChange={(e) => updateSettings({ showPlaybackControls: e.target.checked })}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>Word-by-word Highlight</span>
                <ThemeSwitch
                  checked={popoutSettings.karaokeMode === 'word'}
                  onChange={(e) =>
                    updateSettings({ karaokeMode: e.target.checked ? 'word' : 'line' })
                  }
                />
              </div>
            </div>

            {/* Romanization & Translations */}
            <div className="space-y-1.5 pt-1 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Romanization & Translations
              </div>
              <div className="flex items-center justify-between">
                <span>Romanization</span>
                <ThemeSwitch
                  checked={isRomanizationEnabled}
                  onChange={() => toggleRomanization()}
                />
              </div>
              {isRomanizationEnabled && (
                <div className="flex gap-1.5 pl-2">
                  {(['below', 'replace'] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => setRomanizationMode(mode)}
                      style={
                        romanizationMode === mode
                          ? {
                              borderColor: 'var(--color-stop-1, #6366f1)',
                              backgroundColor:
                                'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)',
                            }
                          : {}
                      }
                      className={`flex-1 py-1 rounded-md text-[11px] capitalize border transition-all ${
                        romanizationMode === mode
                          ? 'text-white font-semibold'
                          : 'border-white/10 bg-white/5 text-zinc-400'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <span>Translation</span>
                <ThemeSwitch
                  checked={isTranslationEnabled}
                  onChange={() => toggleTranslation()}
                />
              </div>
              {isTranslationEnabled && (
                <div className="flex gap-1.5 pl-2">
                  {(['below', 'replace'] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => setTranslationMode(mode)}
                      style={
                        translationMode === mode
                          ? {
                              borderColor: 'var(--color-stop-1, #6366f1)',
                              backgroundColor:
                                'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)',
                            }
                          : {}
                      }
                      className={`flex-1 py-1 rounded-md text-[11px] capitalize border transition-all ${
                        translationMode === mode
                          ? 'text-white font-semibold'
                          : 'border-white/10 bg-white/5 text-zinc-400'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Lyric Animation Style */}
            <div className="space-y-1.5 pt-1 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider flex items-center justify-between">
                <span>Lyric Animation Style</span>
                <span className="text-[10px] text-zinc-400 font-normal">
                  {ANIMATION_OPTIONS.find((a) => a.id === lyricsAnimationStyle)?.name || 'Lossless Glow'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {ANIMATION_OPTIONS.map((opt) => {
                  const isSel = lyricsAnimationStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      onClick={() => {
                        setLyricsAnimationStyle(opt.id as any);
                        sendCommand('setLyricsAnimationStyle', opt.id);
                      }}
                      style={
                        isSel
                          ? {
                              borderColor: 'var(--color-stop-1, #6366f1)',
                              backgroundColor:
                                'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)',
                            }
                          : {}
                      }
                      className={`px-2.5 py-1.5 rounded-lg text-left text-xs transition-all flex items-center justify-between border ${
                        isSel
                          ? 'text-white font-semibold'
                          : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10'
                      }`}
                    >
                      <span className="truncate">{opt.name}</span>
                      {isSel && (
                        <Check size={12} className="shrink-0 ml-1" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Appearance Styles */}
            <div className="space-y-2 pt-1 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Appearance Style
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { id: 'frosted', label: 'Frosted Glass' },
                  { id: 'album_art_blur', label: 'Album Artwork Blur' },
                  { id: 'album_art_color', label: 'Album Art Color' },
                  { id: 'solid', label: 'Solid Dark' },
                  { id: 'transparent', label: 'Transparent' },
                ].map((style) => (
                  <button
                    key={style.id}
                    onClick={() => updateSettings({ backgroundStyle: style.id as any })}
                    style={
                      popoutSettings.backgroundStyle === style.id
                        ? {
                            borderColor: 'var(--color-stop-1, #6366f1)',
                            backgroundColor:
                              'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)',
                          }
                        : {}
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-left text-[11px] transition-all flex items-center justify-between border ${
                      popoutSettings.backgroundStyle === style.id
                        ? 'text-white font-semibold'
                        : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10'
                    }`}
                  >
                    <span className="truncate pr-1">{style.label}</span>
                    {popoutSettings.backgroundStyle === style.id && (
                      <Check size={12} className="shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    )}
                  </button>
                ))}
              </div>
            </div>

            {/* Album Art Blur Settings (only show when album_art_blur is selected) */}
            {popoutSettings.backgroundStyle === 'album_art_blur' && (
              <div className="space-y-3 pt-2 pb-1 border-t border-white/5">
                <div className="space-y-1">
                  <div className="flex justify-between text-zinc-400 text-[11px]">
                    <span>Blur Amount</span>
                    <span className="font-mono">{popoutSettings.bgBlurAmount ?? 80}px</span>
                  </div>
                  <Slider
                    size="small"
                    value={popoutSettings.bgBlurAmount ?? 80}
                    min={0}
                    max={200}
                    step={1}
                    onChange={(_e, val) => updateSettings({ bgBlurAmount: val as number })}
                    sx={{
                      color: 'var(--color-stop-1, #6366f1)',
                      p: '4px 0',
                      '& .MuiSlider-thumb': { width: 10, height: 10 },
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-zinc-400 text-[11px]">
                    <span>Dim Tint Overlay</span>
                    <span className="font-mono">{popoutSettings.bgDimOverlay ?? 75}%</span>
                  </div>
                  <Slider
                    size="small"
                    value={popoutSettings.bgDimOverlay ?? 75}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(_e, val) => updateSettings({ bgDimOverlay: val as number })}
                    sx={{
                      color: 'var(--color-stop-1, #6366f1)',
                      p: '4px 0',
                      '& .MuiSlider-thumb': { width: 10, height: 10 },
                    }}
                  />
                </div>
              </div>
            )}

            {/* Background Opacity */}
            <div className="space-y-1 pt-1">
              <div className="flex justify-between text-zinc-400 text-[11px]">
                <span>Window Opacity</span>
                <span>{Math.round((popoutSettings.opacity ?? 0.85) * 100)}%</span>
              </div>
              <Slider
                size="small"
                value={popoutSettings.opacity ?? 0.85}
                min={0.2}
                max={1.0}
                step={0.05}
                onChange={(_e, val) => updateSettings({ opacity: val as number })}
                sx={{
                  color: 'var(--color-stop-1, #6366f1)',
                  '& .MuiSlider-thumb': {
                    '&:hover, &.Mui-focusVisible': {
                      boxShadow:
                        '0px 0px 0px 6px color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
                    },
                  },
                }}
              />
            </div>

            {/* Font Size Preset */}
            <div className="space-y-1.5 pt-1">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Lyrics Text Size
              </div>
              <div className="flex gap-1.5">
                {(['small', 'balanced', 'large'] as const).map((size) => (
                  <button
                    key={size}
                    onClick={() => updateSettings({ fontSize: size })}
                    style={
                      popoutSettings.fontSize === size
                        ? {
                            borderColor: 'var(--color-stop-1, #6366f1)',
                            backgroundColor:
                              'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)',
                          }
                        : {}
                    }
                    className={`flex-1 py-1 rounded-md text-xs capitalize border transition-all ${
                      popoutSettings.fontSize === size
                        ? 'text-white font-semibold'
                        : 'border-white/10 bg-white/5 text-zinc-400 hover:bg-white/10'
                    }`}
                  >
                    {size}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <button
            onClick={() => setShowSettingsDrawer(false)}
            style={{
              background:
                'linear-gradient(135deg, var(--color-stop-1, #6366f1), var(--color-stop-2, #818cf8))',
              boxShadow:
                '0 4px 16px color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
            }}
            className="w-full py-2 text-white text-xs font-semibold rounded-xl transition-all hover:brightness-110 active:scale-98 shrink-0"
          >
            Done
          </button>
        </div>
      )}
    </div>
  );

  function renderLyricsContent() {
    if (isLoadingLyrics) {
      return (
        <div className="text-xs text-zinc-400 animate-pulse my-auto flex items-center gap-1.5">
          <span>Loading synchronized lyrics...</span>
        </div>
      );
    }

    if (lines.length === 0) {
      return (
        <div className="text-xs text-zinc-500 font-medium my-auto">
          No lyrics available for this track
        </div>
      );
    }

    const isTransparent = popoutSettings.backgroundStyle === 'transparent';

    return lines.map((line, idx) => {
      const isUnsynced = line.startSecs === -1;
      const isActive =
        !isUnsynced &&
        !activeInterlude &&
        (activeLineIndices ? activeLineIndices.has(idx) : idx === activeIndex);
      const isPast =
        !isActive &&
        ((activeInterlude && idx < activeInterlude.insertIndex) ||
          (!activeInterlude && activeIndex >= 0 && idx < activeIndex) ||
          (idx === activeIndex && !isActive && isCurrentLinePassed));
      const rawDistance = isActive
        ? 0
        : activeInterlude
        ? idx < activeInterlude.insertIndex
          ? Math.abs(activeInterlude.insertIndex - idx)
          : Math.abs(idx - activeInterlude.insertIndex + 1)
        : Math.abs(idx - (activeIndex >= 0 ? activeIndex : 0));
      const distance = Math.min(2, rawDistance);

      const interludeBefore = !isUnsynced
        ? interludeByInsertIndex.get(idx) ?? null
        : null;

      return (
        <React.Fragment key={`${line.id}-${idx}`}>
          {interludeBefore && (
            <InterludeIndicator
              key={interludeBefore.key}
              id={interludeBefore.key}
              startSecs={interludeBefore.startSecs}
              endSecs={interludeBefore.endSecs}
              isPlaying={isPlaying}
              isActive={activeInterlude?.key === interludeBefore.key}
              isPast={activeIndex >= interludeBefore.insertIndex}
              distance={
                activeInterlude?.key === interludeBefore.key
                  ? 0
                  : Math.min(2, Math.abs(idx - (activeIndex >= 0 ? activeIndex : 0)))
              }
              lyricsFontSizePreset={computedFontSize.preset}
              activeFontSize={computedFontSize.active}
              onSeek={handleSeek}
            />
          )}
          <LyricLineRow
            line={line}
            idx={idx}
            isActive={isActive}
            isPast={isPast}
            distance={distance}
            isUnsynced={isUnsynced}
            lyricsAnimationStyle={lyricsAnimationStyle}
            lyricsFontSizePreset={computedFontSize.preset}
            isRomanizationEnabled={isRomanizationEnabled}
            romanizationMode={romanizationMode}
            isTranslationEnabled={isTranslationEnabled}
            translationMode={translationMode}
            activeFontSize={computedFontSize.active}
            inactiveFontSize={computedFontSize.inactive}
            activeLineRef={isActive ? activeLineRef : null}
            onSeek={handleSeek}
            compact
            isTransparent={isTransparent}
            karaokeMode={popoutSettings.karaokeMode}
          />
        </React.Fragment>
      );
    });
  }
};

const ThemeSwitch: React.FC<{
  checked: boolean;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}> = ({ checked, onChange }) => (
  <Switch
    size="small"
    checked={checked}
    onChange={onChange}
    sx={{
      '& .MuiSwitch-switchBase.Mui-checked': {
        color: 'var(--color-stop-1, #6366f1)',
        '&:hover': {
          backgroundColor:
            'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
        },
      },
      '& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': {
        backgroundColor: 'var(--color-stop-1, #6366f1) !important',
        opacity: 0.65,
      },
    }}
  />
);
