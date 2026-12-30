import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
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
import {
  computeElementCenteredScrollTop,
  createCoalescedRafScheduler,
  resolveLyricsScrollElementId,
  shouldResyncLyricsScroll,
} from '../../utils/lyricsScrollSync';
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
  ChevronDown,
  Disc3,
  Sliders,
  RotateCcw,
  ArrowLeftRight,
  Columns2,
  Rows,
} from 'lucide-react';
import { IconButton, Slider, Switch, Tooltip } from '../ui';
import { cn } from '../../utils/cn';


const MINI_FONT_OPTIONS = [
  { id: 'match', name: 'Match Main', fontFamily: undefined },
  { id: "'Rubik', 'Plus Jakarta Sans', system-ui, sans-serif", name: 'Application Default', fontFamily: "'Rubik', 'Plus Jakarta Sans', system-ui, sans-serif" },
  { id: 'system-ui, -apple-system, sans-serif', name: 'System Default', fontFamily: 'system-ui, -apple-system, sans-serif' },
  { id: "'Plus Jakarta Sans', system-ui, sans-serif", name: 'Jakarta', fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" },
  { id: "'Outfit', system-ui, sans-serif", name: 'Outfit', fontFamily: "'Outfit', system-ui, sans-serif" },
  { id: "'Inter', system-ui, sans-serif", name: 'Inter', fontFamily: "'Inter', system-ui, sans-serif" },
  { id: "'Lexend', system-ui, sans-serif", name: 'Lexend', fontFamily: "'Lexend', system-ui, sans-serif" },
  { id: "'Poppins', system-ui, sans-serif", name: 'Poppins', fontFamily: "'Poppins', system-ui, sans-serif" },
  { id: "'DM Sans', system-ui, sans-serif", name: 'DM Sans', fontFamily: "'DM Sans', system-ui, sans-serif" },
  { id: "'Nunito', system-ui, sans-serif", name: 'Nunito', fontFamily: "'Nunito', system-ui, sans-serif" },
];

const MINI_APPEARANCE_OPTIONS = [
  { id: 'frosted', label: 'Frosted Glass' },
  { id: 'album_art_blur', label: 'Art Blur' },
  { id: 'album_art_color', label: 'Art Color' },
  { id: 'solid', label: 'Solid Dark' },
  { id: 'transparent', label: 'Transparent' },
];

interface CompactSelectOption {
  value: string;
  label: string;
  fontFamily?: string;
}

const CompactSelect: React.FC<{
  value: string;
  options: CompactSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
}> = ({ value, options, onChange, ariaLabel }) => {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = useMemo(
    () => options.find((opt) => opt.value === value) ?? options[0],
    [options, value]
  );

  const computePos = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(rect.width, 160), Math.max(120, vw - 16));
    const left = Math.min(Math.max(8, rect.left), Math.max(8, vw - width - 8));
    const spaceBelow = vh - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < 140 && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(96, Math.min(176, available));
    const top = openUp
      ? Math.max(8, rect.top - maxHeight - 4)
      : Math.min(vh - maxHeight - 8, rect.bottom + 4);
    setPosition({ top, left, width, maxHeight });
  }, []);

  useEffect(() => {
    if (!open) return;
    computePos();

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', computePos);
    window.addEventListener('scroll', computePos, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', computePos);
      window.removeEventListener('scroll', computePos, true);
    };
  }, [open, computePos]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-zinc-100 bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 transition-colors cursor-pointer"
      >
        <span className="truncate" style={selected?.fontFamily ? { fontFamily: selected.fontFamily } : undefined}>
          {selected?.label ?? value}
        </span>
        <ChevronDown
          size={13}
          className={cn('text-zinc-400 shrink-0 transition-transform duration-150', open && 'rotate-180')}
        />
      </button>

      {open &&
        position &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              top: position.top,
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight,
            }}
            className="fixed z-50 flex flex-col bg-[#121218]/95 backdrop-blur-xl border border-white/[0.12] rounded-xl shadow-2xl overflow-hidden"
          >
            <div className="p-1 max-h-44 overflow-y-auto custom-scrollbar flex-1">
              {options.map((opt) => {
                const isSel = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSel}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={cn(
                      'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer text-left',
                      isSel
                        ? 'bg-white/[0.1] text-white font-semibold'
                        : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                    )}
                  >
                    <span className="truncate" style={opt.fontFamily ? { fontFamily: opt.fontFamily } : undefined}>
                      {opt.label}
                    </span>
                    {isSel && (
                      <Check
                        size={12}
                        className="shrink-0"
                        style={{ color: 'var(--color-stop-1, #6366f1)' }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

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
        value={displayVal}
        min={0}
        max={duration || 1}
        step={0.5}
        onChange={(val) => {
          setDragSeekVal(val as number);
        }}
        onChangeCommitted={(val) => {
          const target = val as number;
          setDragSeekVal(null);
          usePlayerStore.setState({ currentTime: target });
          onSeek(target);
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
  const syncedLyricsFontFamily = usePlayerStore((s) => s.lyricsFontFamily);

  const effectiveFontFamily =
    !popoutSettings.fontFamily || popoutSettings.fontFamily === 'match'
      ? syncedLyricsFontFamily
      : popoutSettings.fontFamily;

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
            inferWordSyncedLyrics,
            { deferMs: 250 }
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
      setIsUserScrolled(false);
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

      const targetId = resolveLyricsScrollElementId({
        activeInterludeKey: activeInterlude?.key ?? null,
        activeIndex,
      });

      let activeEl: HTMLElement | null = targetId ? document.getElementById(targetId) : null;
      if (!activeEl && !activeInterlude && activeIndex >= 0) {
        activeEl =
          activeLineRef.current ||
          document.getElementById(`popout-lyric-${activeIndex}`);
      }

      if (activeEl) {
        const targetScrollTop = computeElementCenteredScrollTop(container, activeEl);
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
      style={{ ...bgStyle, fontFamily: effectiveFontFamily }}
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
          <Tooltip title={isPinned ? 'Unpin from Top' : 'Pin Always on Top'}>
            <IconButton
              size="xs"
              onClick={togglePin}
              className={cn(
                'p-1',
                isPinned
                  ? 'text-accent bg-accent/20 hover:text-white hover:bg-accent/30'
                  : 'text-white/40 bg-transparent hover:text-white hover:bg-accent/30'
              )}
            >
              {isPinned ? <Pin size={13} className="rotate-45" /> : <PinOff size={13} />}
            </IconButton>
          </Tooltip>

          {/* Settings Drawer Toggle */}
          <Tooltip title="Configure Mini Player">
            <IconButton
              size="xs"
              onClick={() => setShowSettingsDrawer((p) => !p)}
              className={cn(
                'p-1',
                showSettingsDrawer
                  ? 'text-accent bg-accent/20 hover:text-white hover:bg-white/10'
                  : 'text-white/60 bg-transparent hover:text-white hover:bg-white/10'
              )}
            >
              <Settings size={13} />
            </IconButton>
          </Tooltip>

          {/* Minimize */}
          <Tooltip title="Minimize">
            <IconButton
              size="xs"
              aria-label="Minimize"
              onClick={handleMinimize}
              className="p-1 text-white/60 hover:text-white hover:bg-white/10"
            >
              <Minus size={13} />
            </IconButton>
          </Tooltip>

          {/* Close */}
          <Tooltip title="Close Pop-Out">
            <IconButton
              size="xs"
              aria-label="Close Pop-Out"
              onClick={handleClose}
              className="p-1 text-white/60 hover:text-red-400 hover:bg-red-500/15"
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
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none', fontFamily: effectiveFontFamily }}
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
          <div
            className={
              `flex-1 min-h-0 min-w-0 w-full h-full flex items-stretch gap-3 sm:gap-5 px-2 sm:px-4 py-2 overflow-hidden ` +
              (popoutSettings.layoutMode === 'split_right' ? 'flex-row-reverse' : 'flex-row')
            }
          >
            {/* Split Column 1: Album Art (Strict 1:1 aspect ratio, taking up to 50% width and full column height) + Track Info */}
            <div className="flex-[1_1_50%] w-1/2 max-w-[50%] h-full min-w-0 min-h-0 flex flex-col items-center justify-between p-1 sm:p-2 overflow-hidden">
              {/* Centered Artwork Container: strictly 1:1 square that dynamically scales as space grows */}
              <div className="flex-1 min-h-0 min-w-0 w-full flex items-center justify-center p-1 sm:p-2 overflow-hidden">
                <div
                  className="group relative max-h-full max-w-full h-full w-auto rounded-2xl overflow-hidden shadow-none border-0 outline-none flex items-center justify-center bg-transparent shrink"
                  style={{
                    aspectRatio: artAspectRatio ? `${artAspectRatio}` : '1 / 1',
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
                    <div
                      className="w-full h-full flex items-center justify-center text-zinc-500"
                    >
                      <Music style={{ width: '3rem', height: '3rem' }} />
                    </div>
                  )}

                  {/* Swap Left / Right Quick Button on Hover */}
                  <div
                    className="absolute top-1.5 right-1.5 z-10 opacity-0 group-hover:opacity-100 transition-opacity"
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
                  </div>
                </div>
              </div>

              {/* Title & Artist Underneath with Responsive Typography */}
              <div
                className="shrink-0 w-full max-w-full text-center pt-1.5 pb-0.5 px-2 min-w-0"
              >
                <div
                  className="font-extrabold text-white text-[clamp(0.85rem,1.8vw,1.25rem)] truncate leading-tight"
                >
                  {currentTrack?.title || 'No track playing'}
                </div>
                <div
                  className="font-medium text-white/65 text-[clamp(0.75rem,1.4vw,0.95rem)] truncate leading-tight mt-1"
                >
                  {currentTrack?.artist || 'Prism Music Player'}
                </div>
              </div>
            </div>

            {/* Split Column 2: Scrolling Lyrics (50% width) */}
            <div
              className="flex-[1_1_50%] w-1/2 max-w-[50%] h-full min-w-0 min-h-0 flex flex-col overflow-hidden relative"
            >
              <div
                ref={lyricsScrollRef}
                onWheel={handleUserScrollIntent}
                onTouchMove={handleUserScrollIntent}
                style={{ scrollbarWidth: 'none', msOverflowStyle: 'none', fontFamily: effectiveFontFamily }}
                className="w-full h-full min-w-0 overflow-y-auto no-scrollbar flex flex-col items-center gap-4 px-6 py-2 text-center relative"
              >
                <div style={{ height: `${Math.max(60, Math.round(contentSize.height / 2 - (computedFontSize.active * 0.7)))}px`, flexShrink: 0 }} />
                {renderLyricsContent()}
                <div style={{ height: `${Math.max(60, Math.round(contentSize.height / 2 - (computedFontSize.active * 0.7)))}px`, flexShrink: 0 }} />
              </div>
            </div>
          </div>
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
              <Tooltip title="Previous Track">
                <IconButton
                  size="sm"
                  onClick={() => sendCommand('previousTrack')}
                  className="p-1.5 text-zinc-400 hover:text-white"
                >
                  <SkipBack size={18} />
                </IconButton>
              </Tooltip>

              <button
                type="button"
                onClick={() => sendCommand('togglePlay')}
                className="w-9 h-9 rounded-full bg-accent text-white flex items-center justify-center p-0 shadow-[0_4px_16px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_40%,transparent)] cursor-pointer border-0 outline-none transition-all duration-150 hover:scale-105 hover:brightness-112 active:scale-95"
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? (
                  <Pause size={18} fill="#ffffff" className="shrink-0" />
                ) : (
                  <Play size={18} fill="#ffffff" className="ml-0.5 shrink-0" />
                )}
              </button>

              <Tooltip title="Next Track">
                <IconButton
                  size="sm"
                  onClick={() => sendCommand('nextTrack')}
                  className="p-1.5 text-zinc-400 hover:text-white"
                >
                  <SkipForward size={18} />
                </IconButton>
              </Tooltip>
            </div>

            {/* Quick Volume with Mouse Wheel Scrolling - anchored to the right */}
            {popoutSettings.showVolumeSlider !== false && (
              <div
                onWheel={handleVolumeWheel}
                className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-1 w-24 shrink-0 cursor-pointer"
                title="Scroll to change volume"
              >
                <IconButton
                  size="xs"
                  onClick={() => sendCommand('setVolume', volume > 0 ? 0 : 0.7)}
                  className="p-1 text-white/60"
                >
                  {volume > 0 ? <Volume2 size={13} /> : <VolumeX size={13} />}
                </IconButton>
                <Slider
                  value={volume}
                  min={0}
                  max={1}
                  step={0.02}
                  onChange={(val) => sendCommand('setVolume', val as number)}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Settings Overlay Drawer */}
      {showSettingsDrawer && (
        <div
          className="absolute inset-0 z-40 bg-zinc-950/92 backdrop-blur-xl px-4 py-3 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        >
          {/* Compact Header */}
          <div className="flex items-center justify-between pb-2.5 border-b border-white/10 shrink-0">
            <span className="text-xs font-bold text-white flex items-center gap-1.5 tracking-tight">
              <Sliders size={13} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              Mini Player Settings
            </span>
            <IconButton
              size="xs"
              aria-label="Close Settings"
              onClick={() => setShowSettingsDrawer(false)}
              className="p-1 rounded-lg text-white/60 hover:text-white hover:bg-white/10"
            >
              <X size={14} />
            </IconButton>
          </div>

          <div className="flex-1 py-3 space-y-3.5 text-xs overflow-x-hidden overflow-y-auto custom-scrollbar pr-0.5">
            {/* Layout Mode: 3 compact horizontal pills */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Layout
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { id: 'stacked', label: 'Stacked', icon: Rows },
                  { id: 'split_left', label: 'Art Left', icon: Columns2 },
                  { id: 'split_right', label: 'Art Right', icon: Columns2 },
                ].map((item) => {
                  const isActive = popoutSettings.layoutMode === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => updateSettings({ layoutMode: item.id as any })}
                      style={
                        isActive
                          ? {
                              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 60%, transparent)',
                              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                            }
                          : undefined
                      }
                      className={cn(
                        'py-1.5 px-2 rounded-lg text-xs transition-all flex items-center justify-center gap-1.5 border cursor-pointer',
                        isActive
                          ? 'text-white font-semibold'
                          : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]'
                      )}
                    >
                      <item.icon size={12} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Font Family */}
            <div className="space-y-1.5 pt-2.5 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Font Family
              </div>
              <CompactSelect
                ariaLabel="Font Family"
                value={popoutSettings.fontFamily || 'match'}
                onChange={(val) => updateSettings({ fontFamily: val })}
                options={MINI_FONT_OPTIONS.map((font) => ({
                  value: font.id,
                  label: font.name,
                  fontFamily: font.fontFamily || syncedLyricsFontFamily,
                }))}
              />
            </div>

            {/* Widgets: compact 2-column toggle grid */}
            <div className="space-y-1.5 pt-2.5 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Widgets
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/10">
                  <span className="text-xs text-zinc-200 truncate">Album Art</span>
                  <ThemeSwitch
                    checked={popoutSettings.showAlbumArt}
                    onChange={(e) => updateSettings({ showAlbumArt: e.target.checked })}
                  />
                </div>
                <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/10">
                  <span className="text-xs text-zinc-200 truncate">Seekbar</span>
                  <ThemeSwitch
                    checked={popoutSettings.showSeekbar}
                    onChange={(e) => updateSettings({ showSeekbar: e.target.checked })}
                  />
                </div>
                <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/10">
                  <span className="text-xs text-zinc-200 truncate">Controls</span>
                  <ThemeSwitch
                    checked={popoutSettings.showPlaybackControls}
                    onChange={(e) => updateSettings({ showPlaybackControls: e.target.checked })}
                  />
                </div>
                <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/10">
                  <span className="text-xs text-zinc-200 truncate">Volume Slider</span>
                  <ThemeSwitch
                    checked={popoutSettings.showVolumeSlider !== false}
                    onChange={(e) => updateSettings({ showVolumeSlider: e.target.checked })}
                  />
                </div>
                <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/10">
                  <span className="text-xs text-zinc-200 truncate">Word Highlight</span>
                  <ThemeSwitch
                    checked={popoutSettings.karaokeMode === 'word'}
                    onChange={(e) =>
                      updateSettings({ karaokeMode: e.target.checked ? 'word' : 'line' })
                    }
                  />
                </div>
              </div>
            </div>

            {/* Romanization & Translation: inline 3-state segmented pills */}
            <div className="space-y-2 pt-2.5 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Romanization & Translation
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-zinc-200">Romanization</span>
                <div className="flex items-center gap-0.5 bg-black/40 p-0.5 rounded-lg border border-white/10 shrink-0">
                  {(['off', 'below', 'replace'] as const).map((mode) => {
                    const current = !isRomanizationEnabled ? 'off' : romanizationMode;
                    const isActive = current === mode;
                    return (
                      <button
                        key={mode}
                        onClick={() => {
                          if (mode === 'off') {
                            if (isRomanizationEnabled) toggleRomanization();
                          } else {
                            if (!isRomanizationEnabled) toggleRomanization();
                            setRomanizationMode(mode);
                          }
                        }}
                        style={
                          isActive
                            ? { backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 85%, transparent)' }
                            : undefined
                        }
                        className={cn(
                          'px-2.5 py-1 rounded-md text-[11px] font-medium capitalize transition-all cursor-pointer',
                          isActive ? 'text-white font-semibold shadow-sm' : 'text-zinc-400 hover:text-zinc-200'
                        )}
                      >
                        {mode}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-zinc-200">Translation</span>
                <div className="flex items-center gap-0.5 bg-black/40 p-0.5 rounded-lg border border-white/10 shrink-0">
                  {(['off', 'below', 'replace'] as const).map((mode) => {
                    const current = !isTranslationEnabled ? 'off' : translationMode;
                    const isActive = current === mode;
                    return (
                      <button
                        key={mode}
                        onClick={() => {
                          if (mode === 'off') {
                            if (isTranslationEnabled) toggleTranslation();
                          } else {
                            if (!isTranslationEnabled) toggleTranslation();
                            setTranslationMode(mode);
                          }
                        }}
                        style={
                          isActive
                            ? { backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 85%, transparent)' }
                            : undefined
                        }
                        className={cn(
                          'px-2.5 py-1 rounded-md text-[11px] font-medium capitalize transition-all cursor-pointer',
                          isActive ? 'text-white font-semibold shadow-sm' : 'text-zinc-400 hover:text-zinc-200'
                        )}
                      >
                        {mode}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Lyric Animation Style */}
            <div className="space-y-1.5 pt-2.5 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Animation Style
              </div>
              <CompactSelect
                ariaLabel="Animation Style"
                value={lyricsAnimationStyle}
                onChange={(val) => {
                  setLyricsAnimationStyle(val as any);
                  sendCommand('setLyricsAnimationStyle', val);
                }}
                options={ANIMATION_OPTIONS.map((opt) => ({
                  value: opt.id,
                  label: opt.name,
                }))}
              />
            </div>

            {/* Appearance Styles */}
            <div className="space-y-1.5 pt-2.5 border-t border-white/10">
              <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Appearance
              </div>
              <CompactSelect
                ariaLabel="Appearance"
                value={popoutSettings.backgroundStyle}
                onChange={(val) => updateSettings({ backgroundStyle: val as any })}
                options={MINI_APPEARANCE_OPTIONS.map((style) => ({
                  value: style.id,
                  label: style.label,
                }))}
              />
            </div>

            {/* Album Art Blur Settings */}
            {popoutSettings.backgroundStyle === 'album_art_blur' && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="space-y-1">
                  <div className="flex justify-between text-zinc-400 text-[11px]">
                    <span>Blur</span>
                    <span className="font-mono">{popoutSettings.bgBlurAmount ?? 80}px</span>
                  </div>
                  <Slider
                    value={popoutSettings.bgBlurAmount ?? 80}
                    min={0}
                    max={200}
                    step={1}
                    onChange={(val) => updateSettings({ bgBlurAmount: val as number })}
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-zinc-400 text-[11px]">
                    <span>Dim</span>
                    <span className="font-mono">{popoutSettings.bgDimOverlay ?? 75}%</span>
                  </div>
                  <Slider
                    value={popoutSettings.bgDimOverlay ?? 75}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(val) => updateSettings({ bgDimOverlay: val as number })}
                  />
                </div>
              </div>
            )}

            {/* Opacity & Text Size */}
            <div className="grid grid-cols-2 gap-3 pt-2.5 border-t border-white/10 items-end">
              <div className="space-y-1">
                <div className="flex justify-between text-zinc-400 text-[10px] font-semibold uppercase tracking-wider">
                  <span>Opacity</span>
                  <span className="font-mono">{Math.round((popoutSettings.opacity ?? 0.85) * 100)}%</span>
                </div>
                <Slider
                  value={popoutSettings.opacity ?? 0.85}
                  min={0.2}
                  max={1.0}
                  step={0.05}
                  onChange={(val) => updateSettings({ opacity: val as number })}
                />
              </div>
              <div className="space-y-1">
                <div className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                  Text Size
                </div>
                <div className="flex items-center gap-0.5 bg-black/40 p-0.5 rounded-lg border border-white/10">
                  {(['small', 'balanced', 'large'] as const).map((size) => {
                    const isActive = popoutSettings.fontSize === size;
                    return (
                      <button
                        key={size}
                        onClick={() => updateSettings({ fontSize: size })}
                        style={
                          isActive
                            ? { backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 85%, transparent)' }
                            : undefined
                        }
                        className={cn(
                          'flex-1 py-1 rounded-md text-[11px] capitalize transition-all cursor-pointer',
                          isActive ? 'text-white font-semibold' : 'text-zinc-400 hover:text-zinc-200'
                        )}
                      >
                        {size}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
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
    size="sm"
    checked={checked}
    onChange={(nextChecked) =>
      onChange({ target: { checked: nextChecked } } as React.ChangeEvent<HTMLInputElement>)
    }
  />
);
