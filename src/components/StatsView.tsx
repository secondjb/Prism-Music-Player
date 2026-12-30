import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertCircle,
  Clock,
  Disc,
  Flame,
  Library,
  Music,
  Play,
  RefreshCw,
  Sparkles,
  TrendingUp,
  User,
  ChevronDown,
} from 'lucide-react';
import {
  useListeningStats,
  computeDashboardStats,
  type StatsTimeframe,
  type StatsGranularity,
  type HistoryPoint,
} from '../hooks/useListeningStats';
import { generateMockListeningEvents } from '../utils/statsAggregation';
import { usePlayerStore } from '../store/usePlayerStore';
import type { Track } from '../types/player';
import { useTrackArt } from '../utils/useTrackArt';
import { useArtistImage } from '../utils/artistImageFetcher';
import { getTrackArtists, normalizeArtistKey } from '../utils/artistParser';
import { observeVisibility } from '../utils/sharedIntersectionObserver';
import { Button } from './ui';
import { cn } from '../utils/cn';
import { ListeningClockSvg } from './stats/ListeningClockSvg';
import { ListeningHeatmapSvg } from './stats/ListeningHeatmapSvg';
import {
  StatsCustomizePopover,
  DEFAULT_STATS_WIDGETS,
  STATS_WIDGET_STORAGE_KEY,
  loadStatsWidgetVisibility,
  type StatsWidgetKey,
  type StatsWidgetVisibility,
} from './stats/StatsCustomizePopover';

const TIMEFRAMES: { value: StatsTimeframe; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7D' },
  { value: '4w', label: '4W' },
  { value: '6m', label: '6M' },
  { value: 'year', label: 'Year' },
  { value: 'all', label: 'All Time' },
];

const STATS_TIMEFRAME_STORAGE_KEY = 'prism_stats_timeframe_v1';
const VALID_TIMEFRAMES: ReadonlySet<string> = new Set<StatsTimeframe>([
  'today',
  '7d',
  '4w',
  '6m',
  'year',
  'all',
]);

function loadSavedTimeframe(): StatsTimeframe {
  try {
    const saved = localStorage.getItem(STATS_TIMEFRAME_STORAGE_KEY);
    if (saved && VALID_TIMEFRAMES.has(saved)) {
      return saved as StatsTimeframe;
    }
  } catch {
    // ignore storage errors
  }
  return 'all';
}

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatHoursMinutes(ms: number): string {
  const totalMinutes = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours.toLocaleString()}h`;
  return `${hours.toLocaleString()}h ${minutes}m`;
}

function formatCompactDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.round(ms / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

/* -------------------------------------------------------------------------- */
/*  Lightweight SVG Listening History Area Chart                              */
/* -------------------------------------------------------------------------- */

const HistoryAreaChart: React.FC<{
  points: HistoryPoint[];
  granularity: StatsGranularity;
  onGranularityChange: (g: StatsGranularity) => void;
}> = React.memo(({ points, granularity, onGranularityChange }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [chartWidth, setChartWidth] = useState<number>(680);
  const chartWrapperRef = useRef<HTMLDivElement | null>(null);
  const displayed = useMemo(() => points.slice(-30), [points]);

  useEffect(() => {
    const el = chartWrapperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 0) setChartWidth(next);
    };
    updateWidth();
    const ro = new ResizeObserver(() => updateWidth());
    ro.observe(el);
    return () => ro.disconnect();
  }, [displayed.length]);

  const W = chartWidth;
  const H = 190;
  const PAD_L = 42;
  const PAD_R = 14;
  const PAD_T = 16;
  const PAD_B = 28;
  const innerW = W - PAD_L - PAD_R;
  const innerH = H - PAD_T - PAD_B;

  const { linePath, areaPath, coords, maxVal, tickValues } = useMemo(() => {
    if (displayed.length === 0) {
      return { linePath: '', areaPath: '', coords: [], maxVal: 0, tickValues: [0] };
    }
    const max = Math.max(1, ...displayed.map((p) => p.minutes));
    const niceMax = max <= 10 ? 10 : Math.ceil(max / 10) * 10;
    const pts = displayed.map((p, i) => {
      const x =
        displayed.length === 1
          ? PAD_L + innerW / 2
          : PAD_L + (i / (displayed.length - 1)) * innerW;
      const y = PAD_T + innerH - (p.minutes / niceMax) * innerH;
      return { x, y, point: p };
    });

    const line = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const area =
      pts.length === 1
        ? ''
        : `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${(PAD_T + innerH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(PAD_T + innerH).toFixed(1)} Z`;

    return {
      linePath: line,
      areaPath: area,
      coords: pts,
      maxVal: niceMax,
      tickValues: [0, Math.round(niceMax / 2), niceMax],
    };
  }, [displayed, innerW, innerH]);

  const active = hoveredIdx !== null ? coords[hoveredIdx] : null;
  const labelStride = Math.max(1, Math.ceil(coords.length / 6));

  return (
    <div className="h-full flex flex-col justify-between rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-white">Listening History</h3>
          <p className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
            {active
              ? `${active.point.label} · ${formatCompactDuration(active.point.minutes * 60_000)} · ${active.point.streams} streams`
              : displayed.length > 0
              ? `Last ${displayed.length} ${granularity}${displayed.length === 1 ? '' : 's'}`
              : 'No history in this timeframe'}
          </p>
        </div>

        <div className="flex items-center p-0.5 rounded-xl bg-white/[0.04] border border-white/[0.07]">
          {(['day', 'week', 'month'] as StatsGranularity[]).map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => onGranularityChange(g)}
              className={cn(
                'px-2.5 py-1 rounded-lg text-[11px] font-semibold capitalize transition-colors cursor-pointer',
                granularity === g
                  ? 'bg-white/14 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              {g}
            </button>
          ))}
        </div>
      </div>

      {displayed.length === 0 ? (
        <div className="flex-1 min-h-[160px] flex items-center justify-center text-xs text-zinc-500">
          No listening events recorded for this range.
        </div>
      ) : (
        <div ref={chartWrapperRef} className="w-full overflow-hidden flex-1 flex flex-col justify-end">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            style={{ height: H }}
            className="w-full select-none block"
            role="img"
            aria-label="Listening history chart"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            <defs>
              <linearGradient id="prism-history-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-stop-1, #6366f1)" stopOpacity="0.38" />
                <stop offset="100%" stopColor="var(--color-stop-1, #6366f1)" stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* Horizontal grid lines */}
            {tickValues.map((val) => {
              const y = PAD_T + innerH - (val / (maxVal || 1)) * innerH;
              return (
                <g key={val}>
                  <line
                    x1={PAD_L}
                    y1={y}
                    x2={W - PAD_R}
                    y2={y}
                    stroke="rgba(255,255,255,0.06)"
                    strokeWidth="1"
                    strokeDasharray={val === 0 ? undefined : '3 4'}
                  />
                  <text
                    x={PAD_L - 8}
                    y={y}
                    textAnchor="end"
                    dominantBaseline="central"
                    fill="rgba(255,255,255,0.38)"
                    fontSize="9.5"
                    className="tabular-nums"
                  >
                    {val >= 60 ? `${Math.round(val / 60)}h` : `${val}m`}
                  </text>
                </g>
              );
            })}

            {/* Area & Line */}
            {areaPath && <path d={areaPath} fill="url(#prism-history-grad)" />}
            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke="var(--color-stop-1, #6366f1)"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {/* Hover crosshair */}
            {active && (
              <line
                x1={active.x}
                y1={PAD_T}
                x2={active.x}
                y2={PAD_T + innerH}
                stroke="rgba(255,255,255,0.22)"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
            )}

            {/* Points & invisible hit columns */}
            {coords.map((c, i) => {
              const isHovered = hoveredIdx === i;
              const colW = coords.length > 1 ? innerW / (coords.length - 1) : innerW;
              return (
                <g key={`${c.point.label}-${i}`}>
                  {(isHovered || coords.length <= 14) && (
                    <circle
                      cx={c.x}
                      cy={c.y}
                      r={isHovered ? 4.5 : 2.5}
                      fill={isHovered ? '#ffffff' : 'var(--color-stop-1, #6366f1)'}
                      stroke={isHovered ? 'var(--color-stop-1, #6366f1)' : 'transparent'}
                      strokeWidth="2"
                    />
                  )}
                  <rect
                    x={c.x - colW / 2}
                    y={PAD_T}
                    width={Math.max(10, colW)}
                    height={innerH}
                    fill="transparent"
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredIdx(i)}
                  />
                  {i % labelStride === 0 && (
                    <text
                      x={c.x}
                      y={H - 8}
                      textAnchor="middle"
                      fill="rgba(255,255,255,0.4)"
                      fontSize="9"
                      className="tabular-nums"
                    >
                      {c.point.label.length > 7 ? c.point.label.slice(5) : c.point.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
});
HistoryAreaChart.displayName = 'HistoryAreaChart';

/* -------------------------------------------------------------------------- */
/*  Lightweight SVG Day-of-Week Rhythm Bar Chart                              */
/* -------------------------------------------------------------------------- */

const DayOfWeekChart: React.FC<{
  dayOfWeekMs: number[];
  dayOfWeekStreams: number[];
}> = React.memo(({ dayOfWeekMs, dayOfWeekStreams }) => {
  const [hoveredDay, setHoveredDay] = useState<number | null>(null);
  const maxMs = useMemo(() => Math.max(1, ...dayOfWeekMs), [dayOfWeekMs]);

  return (
    <div className="h-full flex flex-col justify-between rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 min-w-0">
      <div className="flex items-start justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Day-of-Week Rhythm</h3>
          <p className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
            {hoveredDay !== null
              ? `${DOW_LABELS[hoveredDay]} · ${formatCompactDuration(dayOfWeekMs[hoveredDay] || 0)} · ${dayOfWeekStreams[hoveredDay] || 0} streams`
              : 'Weekly listening pattern'}
          </p>
        </div>
      </div>

      <div className="flex-1 flex flex-col justify-end">
        <div className="flex items-end justify-between gap-2 h-[160px] pt-3 px-1">
          {DOW_LABELS.map((label, idx) => {
            const ms = dayOfWeekMs[idx] || 0;
            const pct = Math.max(ms > 0 ? 6 : 2, (ms / maxMs) * 100);
            const isHovered = hoveredDay === idx;
            return (
              <div
                key={label}
                className="flex-1 flex flex-col items-center gap-2 h-full justify-end cursor-pointer group"
                onMouseEnter={() => setHoveredDay(idx)}
                onMouseLeave={() => setHoveredDay(null)}
              >
                <div className="relative w-full max-w-[34px] flex-1 flex items-end rounded-t-lg bg-white/[0.025] overflow-hidden">
                  <div
                    className="w-full rounded-t-lg transition-all duration-200"
                    style={{
                      height: `${pct}%`,
                      backgroundColor:
                        ms > 0
                          ? `color-mix(in srgb, var(--color-stop-1, #6366f1) ${
                              isHovered ? 100 : Math.round(38 + (ms / maxMs) * 62)
                            }%, rgba(255,255,255,0.08))`
                          : 'rgba(255,255,255,0.06)',
                    }}
                  />
                </div>
                <span
                  className={cn(
                    'text-[10.5px] font-medium transition-colors',
                    isHovered ? 'text-white' : 'text-zinc-500'
                  )}
                >
                  {label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
DayOfWeekChart.displayName = 'DayOfWeekChart';

/* -------------------------------------------------------------------------- */
/*  Leaderboard Row with Lazy Artwork & Relative Bar                          */
/* -------------------------------------------------------------------------- */

interface LeaderboardRowProps {
  type: 'track' | 'artist' | 'album';
  rank: number;
  title: string;
  subtitle: string;
  plays: number;
  totalMs: number;
  ratio: number;
  metric: 'time' | 'plays';
  matchedTrack?: Track;
  onClick: () => void;
}

const LeaderboardRow: React.FC<LeaderboardRowProps> = React.memo(({
  type,
  rank,
  title,
  subtitle,
  plays,
  totalMs,
  ratio,
  metric,
  matchedTrack,
  onClick,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!rowRef.current) return;
    return observeVisibility(rowRef.current, () => setIsVisible(true));
  }, []);

  const trackArt = useTrackArt(
    isVisible && type !== 'artist' ? (matchedTrack ?? null) : null,
    { thumbnail: true, maxSize: 80 }
  );
  const { imageUrl: artistArt } = useArtistImage(
    isVisible && type === 'artist' ? title : null,
    isVisible && type === 'artist' ? (matchedTrack ?? null) : null,
    { maxSize: 80 }
  );
  const art = type === 'artist' ? artistArt : trackArt;

  const rankBadge =
    rank === 1
      ? 'text-amber-300 bg-amber-400/15 border-amber-400/35'
      : rank === 2
      ? 'text-zinc-100 bg-white/10 border-white/20'
      : rank === 3
      ? 'text-orange-300 bg-orange-400/12 border-orange-400/30'
      : 'text-zinc-500 bg-transparent border-transparent';

  return (
    <div
      ref={rowRef}
      onClick={onClick}
      className="group relative flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl overflow-hidden cursor-pointer transition-colors hover:bg-white/[0.06]"
    >
      {/* Subtle relative progress bar behind row */}
      <div
        className="absolute inset-y-0 left-0 pointer-events-none transition-all duration-300 rounded-xl"
        style={{
          width: `${Math.max(4, Math.round(ratio * 100))}%`,
          background:
            'linear-gradient(90deg, color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent), color-mix(in srgb, var(--color-stop-1, #6366f1) 8%, transparent))',
        }}
      />

      {/* Left: Rank + Artwork + Labels */}
      <div className="relative z-10 flex items-center gap-2.5 min-w-0 flex-1">
        <div
          className={cn(
            'w-6 h-6 rounded-lg border flex items-center justify-center text-[11px] font-bold shrink-0 tabular-nums',
            rankBadge
          )}
        >
          {rank}
        </div>

        <div
          className={cn(
            'relative w-9 h-9 shrink-0 overflow-hidden bg-white/[0.06] flex items-center justify-center',
            type === 'artist' ? 'rounded-full' : 'rounded-lg'
          )}
        >
          {art ? (
            <img src={art} alt="" className="w-full h-full object-cover" loading="lazy" />
          ) : type === 'artist' ? (
            <User size={15} className="text-zinc-500" />
          ) : type === 'album' ? (
            <Disc size={15} className="text-zinc-500" />
          ) : (
            <Music size={15} className="text-zinc-500" />
          )}
          {type === 'track' && matchedTrack && (
            <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
              <Play size={13} className="text-white fill-white ml-0.5" />
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-white truncate">{title}</div>
          <div className="text-[11px] text-zinc-400 truncate">{subtitle}</div>
        </div>
      </div>

      {/* Right: Metric */}
      <div className="relative z-10 text-right shrink-0 tabular-nums">
        <div className="text-xs font-semibold text-white">
          {metric === 'time' ? formatCompactDuration(totalMs) : `${plays.toLocaleString()} plays`}
        </div>
        <div className="text-[10.5px] text-zinc-500">
          {metric === 'time' ? `${plays.toLocaleString()} plays` : formatCompactDuration(totalMs)}
        </div>
      </div>
    </div>
  );
});
LeaderboardRow.displayName = 'LeaderboardRow';

/* -------------------------------------------------------------------------- */
/*  Main StatsView Dashboard                                                  */
/* -------------------------------------------------------------------------- */

export const StatsView: React.FC = () => {
  const { events: rawEvents, loading, isRefreshing: statsRefreshing, refresh } = useListeningStats();
  const [timeframe, setTimeframe] = useState<StatsTimeframe>(() => loadSavedTimeframe());
  const [granularity, setGranularity] = useState<StatsGranularity>('day');
  const [leaderboardFilter, setLeaderboardFilter] = useState<'all' | 'tracks' | 'artists' | 'albums'>('all');
  const [leaderboardMetric, setLeaderboardMetric] = useState<'time' | 'plays'>('time');
  const [visibleLimit, setVisibleLimit] = useState(10);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const isRefreshing = statsRefreshing || manualRefreshing;
  const [widgetVisibility, setWidgetVisibility] = useState<StatsWidgetVisibility>(() =>
    loadStatsWidgetVisibility()
  );

  const isStatsCollectionEnabled = usePlayerStore((s) => s.isStatsCollectionEnabled);
  const showDemoStats = usePlayerStore((s) => s.showDemoStats);
  const toggleShowDemoStats = usePlayerStore((s) => s.toggleShowDemoStats);
  const anonymizeStats = usePlayerStore((s) => s.anonymizeStats);
  const libraryTracks = usePlayerStore((s) => s.tracks);
  const setTab = usePlayerStore((s) => s.setActiveTab);
  const setQueue = usePlayerStore((s) => s.setQueue);
  const playIndex = usePlayerStore((s) => s.playIndex);
  const navigateToArtist = usePlayerStore((s) => s.navigateToArtist);
  const navigateToAlbum = usePlayerStore((s) => s.navigateToAlbum);

  // Persist timeframe selection
  useEffect(() => {
    try {
      localStorage.setItem(STATS_TIMEFRAME_STORAGE_KEY, timeframe);
    } catch {
      // ignore storage quota errors
    }
  }, [timeframe]);

  // Persist widget toggles
  useEffect(() => {
    try {
      localStorage.setItem(STATS_WIDGET_STORAGE_KEY, JSON.stringify(widgetVisibility));
    } catch {
      // ignore storage quota errors
    }
  }, [widgetVisibility]);

  // Listen for P2P stats sync updates from Tauri backend
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    let cancelled = false;
    const unlistenPromise = listen<number>('p2p-stats-synced', () => {
      if (!cancelled) {
        void refresh();
      }
    });
    return () => {
      cancelled = true;
      unlistenPromise.then((fn) => fn());
    };
  }, [refresh]);

  const activeEvents = useMemo(() => {
    if (showDemoStats) {
      return generateMockListeningEvents(libraryTracks);
    }
    return isStatsCollectionEnabled ? rawEvents : [];
  }, [showDemoStats, isStatsCollectionEnabled, rawEvents, libraryTracks]);

  const dashboard = useMemo(
    () => computeDashboardStats(activeEvents, timeframe),
    [activeEvents, timeframe]
  );

  // Build fast lookup maps for artwork & click-to-play
  const { trackLookup, artistTrackLookup, albumTrackLookup } = useMemo(() => {
    const tMap = new Map<string, Track>();
    const aMap = new Map<string, Track>();
    const alMap = new Map<string, Track>();

    for (let i = 0; i < libraryTracks.length; i++) {
      const tr = libraryTracks[i];
      const titleKey = (tr.title || '').trim().toLowerCase();
      const artistKey = (tr.artist || '').trim().toLowerCase();
      if (titleKey) {
        tMap.set(`${titleKey}||${artistKey}`, tr);
        if (!tMap.has(titleKey)) tMap.set(titleKey, tr);
      }
      const parsedArtists = getTrackArtists(tr);
      for (const artistName of parsedArtists) {
        const nk = normalizeArtistKey(artistName);
        if (nk && !aMap.has(nk)) aMap.set(nk, tr);
      }
      if (artistKey && !aMap.has(artistKey)) aMap.set(artistKey, tr);

      const albumKey = (tr.album || '').trim().toLowerCase();
      if (albumKey && !alMap.has(albumKey)) alMap.set(albumKey, tr);
    }

    return { trackLookup: tMap, artistTrackLookup: aMap, albumTrackLookup: alMap };
  }, [libraryTracks]);

  const sortedTracks = useMemo(() => {
    const list = [...dashboard.topTracks];
    list.sort((a, b) =>
      leaderboardMetric === 'plays'
        ? b.plays - a.plays || b.totalMs - a.totalMs
        : b.totalMs - a.totalMs || b.plays - a.plays
    );
    return anonymizeStats
      ? list.map((t, i) => ({ ...t, title: `Track ${i + 1}`, artist: `Artist ${i + 1}` }))
      : list;
  }, [dashboard.topTracks, leaderboardMetric, anonymizeStats]);

  const sortedArtists = useMemo(() => {
    const list = [...dashboard.topArtists];
    list.sort((a, b) =>
      leaderboardMetric === 'plays'
        ? b.plays - a.plays || b.totalMs - a.totalMs
        : b.totalMs - a.totalMs || b.plays - a.plays
    );
    return anonymizeStats
      ? list.map((a, i) => ({ ...a, name: `Artist ${i + 1}` }))
      : list;
  }, [dashboard.topArtists, leaderboardMetric, anonymizeStats]);

  const sortedAlbums = useMemo(() => {
    const list = [...dashboard.topAlbums];
    list.sort((a, b) =>
      leaderboardMetric === 'plays'
        ? b.plays - a.plays || b.totalMs - a.totalMs
        : b.totalMs - a.totalMs || b.plays - a.plays
    );
    return anonymizeStats
      ? list.map((a, i) => ({ ...a, name: `Album ${i + 1}`, artist: `Artist ${i + 1}` }))
      : list;
  }, [dashboard.topAlbums, leaderboardMetric, anonymizeStats]);

  const displayedGenres = useMemo(() => {
    const top = dashboard.topGenres.slice(0, 6);
    return anonymizeStats
      ? top.map((g, i) => ({ ...g, name: `Genre ${i + 1}` }))
      : top;
  }, [dashboard.topGenres, anonymizeStats]);

  const totalGenreMs = useMemo(
    () => displayedGenres.reduce((acc, g) => acc + g.totalMs, 0) || 1,
    [displayedGenres]
  );

  const historyPoints = useMemo(
    () => dashboard.historyByGranularity(granularity),
    [dashboard, granularity]
  );

  const handleToggleWidget = useCallback((key: StatsWidgetKey) => {
    setWidgetVisibility((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleResetWidgets = useCallback(() => {
    setWidgetVisibility({ ...DEFAULT_STATS_WIDGETS });
  }, []);

  const handleRefresh = useCallback(async () => {
    setManualRefreshing(true);
    try {
      await refresh();
    } finally {
      setTimeout(() => setManualRefreshing(false), 350);
    }
  }, [refresh]);

  const handlePlayTrack = useCallback(
    (title: string, artist: string) => {
      const matched =
        trackLookup.get(`${title.toLowerCase()}||${artist.toLowerCase()}`) ||
        trackLookup.get(title.toLowerCase());
      if (!matched) return;
      setQueue([matched]);
      playIndex(0);
    },
    [trackLookup, setQueue, playIndex]
  );

  if (!isStatsCollectionEnabled && !showDemoStats) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center gap-4">
        <AlertCircle size={44} className="text-zinc-500" />
        <h2 className="text-lg font-bold text-white">Statistics Disabled</h2>
        <p className="text-sm text-zinc-400 max-w-[360px]">
          Listening statistics are currently disabled. Enable them in settings or preview with demo data.
        </p>
        <div className="flex items-center gap-3 mt-2">
          <Button variant="primary" onClick={() => setTab('settings')} className="rounded-xl font-semibold">
            Go to Settings
          </Button>
          <Button
            variant="outline"
            onClick={toggleShowDemoStats}
            className="rounded-xl font-semibold border-white/15 text-white"
          >
            Preview Demo Stats
          </Button>
        </div>
      </div>
    );
  }

  if (loading && rawEvents.length === 0 && !showDemoStats) {
    return (
      <div className="w-full h-full flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-zinc-400 text-sm">
          <Sparkles size={16} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
          <span>Loading listening stats...</span>
        </div>
      </div>
    );
  }

  const maxTrackMetric =
    sortedTracks.length > 0
      ? Math.max(1, leaderboardMetric === 'plays' ? sortedTracks[0].plays : sortedTracks[0].totalMs)
      : 1;
  const maxArtistMetric =
    sortedArtists.length > 0
      ? Math.max(1, leaderboardMetric === 'plays' ? sortedArtists[0].plays : sortedArtists[0].totalMs)
      : 1;
  const maxAlbumMetric =
    sortedAlbums.length > 0
      ? Math.max(1, leaderboardMetric === 'plays' ? sortedAlbums[0].plays : sortedAlbums[0].totalMs)
      : 1;

  const showHistoryRow = widgetVisibility.history || widgetVisibility.dayOfWeek || widgetVisibility.genres;
  const showAllEmpty = Object.values(widgetVisibility).every((v) => !v);

  return (
    <div className="w-full max-w-[1240px] mx-auto flex flex-col gap-4 pb-20 overflow-y-auto pr-2 h-full custom-scrollbar">
      {/* 1. Clean Top Toolbar (no duplicate big heading) */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex items-center p-1 rounded-xl bg-white/[0.03] border border-white/[0.07]">
          {TIMEFRAMES.map((tf) => {
            const active = timeframe === tf.value;
            return (
              <button
                key={tf.value}
                type="button"
                onClick={() => setTimeframe(tf.value)}
                className={cn(
                  'px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer tabular-nums',
                  active
                    ? 'text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-white'
                )}
                style={
                  active
                    ? { backgroundColor: 'var(--color-stop-1, #6366f1)', color: '#ffffff' }
                    : undefined
                }
              >
                {tf.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <StatsCustomizePopover
            open={customizeOpen}
            onOpenChange={setCustomizeOpen}
            visibility={widgetVisibility}
            onToggle={handleToggleWidget}
            onReset={handleResetWidgets}
          />
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title="Refresh stats"
            className="flex items-center justify-center w-8 h-8 rounded-xl bg-white/[0.04] border border-white/[0.08] text-zinc-300 hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={13} className={cn(isRefreshing && 'animate-spin')} />
          </button>
        </div>
      </div>

      {/* Demo Mode Banner */}
      {showDemoStats && (
        <div
          className="flex items-center justify-between px-4 py-2 rounded-xl border text-xs"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 10%, transparent)',
            borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, transparent)',
            color: 'var(--color-stop-1, #6366f1)',
          }}
        >
          <div className="flex items-center gap-2">
            <Sparkles size={14} />
            <span>
              <strong>Demo Mode Active:</strong> Showing simulated analytics.
            </span>
          </div>
          <button
            type="button"
            onClick={toggleShowDemoStats}
            className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-medium cursor-pointer transition-colors"
          >
            Turn Off
          </button>
        </div>
      )}

      {showAllEmpty && (
        <div className="flex flex-col items-center justify-center rounded-2xl bg-white/[0.03] border border-white/[0.06] py-16 text-center gap-3">
          <p className="text-sm text-zinc-400">All dashboard widgets are hidden.</p>
          <button
            type="button"
            onClick={handleResetWidgets}
            className="px-3.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/16 text-xs font-semibold text-white cursor-pointer transition-colors"
          >
            Restore Default Widgets
          </button>
        </div>
      )}

      {/* 2. Hero KPI Strip */}
      {widgetVisibility.kpis && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-400">
              <span>Hours Streamed</span>
              <Clock size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            </div>
            <div className="text-2xl font-bold text-white tracking-tight tabular-nums">
              {formatHoursMinutes(dashboard.totalMs)}
            </div>
            <div className="text-[11px] text-zinc-500 tabular-nums">
              {dashboard.totalStreams.toLocaleString()} total streams
            </div>
          </div>

          <div className="rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-400">
              <span>Avg / Day</span>
              <TrendingUp size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            </div>
            <div className="text-2xl font-bold text-white tracking-tight tabular-nums">
              {Math.round(dashboard.avgStreamsPerDay).toLocaleString()}
              <span className="text-sm font-medium text-zinc-400 ml-1">streams</span>
            </div>
            <div className="text-[11px] text-zinc-500 tabular-nums">
              {Math.round(dashboard.avgMinutesPerDay).toLocaleString()}m / day
            </div>
          </div>

          <div className="rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-400">
              <span>Library Reach</span>
              <Library size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            </div>
            <div className="text-2xl font-bold text-white tracking-tight tabular-nums">
              {dashboard.uniqueTracks.toLocaleString()}
              <span className="text-sm font-medium text-zinc-400 ml-1">tracks</span>
            </div>
            <div className="text-[11px] text-zinc-500 tabular-nums">
              {dashboard.uniqueArtists.toLocaleString()} artists · {dashboard.uniqueAlbums.toLocaleString()} albums
            </div>
          </div>

          <div className="rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-400">
              <span>Listening Streak</span>
              <Flame size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            </div>
            <div className="text-2xl font-bold text-white tracking-tight tabular-nums">
              {dashboard.activeDays.toLocaleString()}
              <span className="text-sm font-medium text-zinc-400 ml-1">active days</span>
            </div>
            <div className="text-[11px] text-zinc-500 tabular-nums">
              Best {dashboard.longestStreak}d streak · Now {dashboard.currentStreak}d
            </div>
          </div>
        </div>
      )}

      {/* 3. Dual 24-Hour Polar Listening Clocks */}
      {widgetVisibility.clocks && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <ListeningClockSvg
            title="Streams by Hour"
            subtitle="Play count across 24 hours"
            data={dashboard.streamsByHour}
            unit="streams"
          />
          <ListeningClockSvg
            title="Minutes Streamed by Hour"
            subtitle="Time spent listening across 24 hours"
            data={dashboard.minutesByHour}
            unit="minutes"
          />
        </div>
      )}

      {/* 4. GitHub-Style 52-Week Listening Activity Heatmap */}
      {widgetVisibility.heatmap && (
        <ListeningHeatmapSvg data={dashboard.dailyHeatmap} />
      )}

      {/* 5. Listening History, Day-of-Week Rhythm & Genres */}
      {showHistoryRow && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
          {widgetVisibility.history && (
            <div
              className={cn(
                'h-full',
                widgetVisibility.dayOfWeek && widgetVisibility.genres
                  ? 'lg:col-span-6'
                  : widgetVisibility.dayOfWeek || widgetVisibility.genres
                  ? 'lg:col-span-8'
                  : 'lg:col-span-12'
              )}
            >
              <HistoryAreaChart
                points={historyPoints}
                granularity={granularity}
                onGranularityChange={setGranularity}
              />
            </div>
          )}

          {widgetVisibility.dayOfWeek && (
            <div
              className={cn(
                'h-full',
                widgetVisibility.history && widgetVisibility.genres
                  ? 'lg:col-span-3'
                  : widgetVisibility.history || widgetVisibility.genres
                  ? 'lg:col-span-4'
                  : 'lg:col-span-12'
              )}
            >
              <DayOfWeekChart
                dayOfWeekMs={dashboard.dayOfWeekMs}
                dayOfWeekStreams={dashboard.dayOfWeekStreams}
              />
            </div>
          )}

          {widgetVisibility.genres && (
            <div
              className={cn(
                'h-full flex flex-col justify-between rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 min-w-0',
                widgetVisibility.history && widgetVisibility.dayOfWeek
                  ? 'lg:col-span-3'
                  : widgetVisibility.history || widgetVisibility.dayOfWeek
                  ? 'lg:col-span-4'
                  : 'lg:col-span-12'
              )}
            >
              <div>
                <h3 className="text-sm font-semibold text-white mb-0.5">Top Genres</h3>
                <p className="text-[11px] text-zinc-400 mb-3">Share by listening time</p>
              </div>

              {displayedGenres.length === 0 ? (
                <div className="flex-1 min-h-[120px] flex items-center justify-center text-xs text-zinc-500">
                  No genre metadata yet.
                </div>
              ) : (
                <div className="flex flex-col gap-2.5 flex-1 justify-end">
                  {displayedGenres.map((genre, i) => {
                    const pct = Math.round((genre.totalMs / totalGenreMs) * 100);
                    return (
                      <div key={genre.name} className="flex flex-col gap-1">
                        <div className="flex items-center justify-between text-[11.5px] gap-2">
                          <span className="text-zinc-200 font-medium truncate">{genre.name}</span>
                          <span className="text-zinc-400 tabular-nums shrink-0">{pct}%</span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${Math.max(4, pct)}%`,
                              backgroundColor: `color-mix(in srgb, var(--color-stop-1, #6366f1) ${Math.max(
                                42,
                                100 - i * 11
                              )}%, rgba(255,255,255,0.2))`,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 6. Clickable Leaderboards */}
      {widgetVisibility.leaderboards && (
        <div className="flex flex-col rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white">Leaderboards</h3>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Click tracks to play, or artists and albums to explore
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center p-0.5 rounded-xl bg-white/[0.04] border border-white/[0.07]">
                {(['all', 'tracks', 'artists', 'albums'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setLeaderboardFilter(tab)}
                    className={cn(
                      'px-2.5 py-1 rounded-lg text-[11px] font-semibold capitalize transition-colors cursor-pointer',
                      leaderboardFilter === tab
                        ? 'bg-white/14 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    )}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="flex items-center p-0.5 rounded-xl bg-white/[0.04] border border-white/[0.07]">
                {(['time', 'plays'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setLeaderboardMetric(m)}
                    className={cn(
                      'px-2.5 py-1 rounded-lg text-[11px] font-semibold capitalize transition-colors cursor-pointer',
                      leaderboardMetric === m
                        ? 'bg-white/14 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div
            className={cn(
              'grid gap-4',
              leaderboardFilter === 'all' ? 'grid-cols-1 lg:grid-cols-3' : 'grid-cols-1'
            )}
          >
            {(leaderboardFilter === 'all' || leaderboardFilter === 'tracks') && (
              <div className="flex flex-col gap-1.5 min-w-0">
                <div className="flex items-center justify-between px-1 mb-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Top Tracks
                  </span>
                  <span className="text-[10.5px] text-zinc-500 tabular-nums">
                    {sortedTracks.length}
                  </span>
                </div>
                {sortedTracks.slice(0, visibleLimit).map((t, i) => {
                  const val = leaderboardMetric === 'plays' ? t.plays : t.totalMs;
                  const matched =
                    trackLookup.get(`${t.title.toLowerCase()}||${t.artist.toLowerCase()}`) ||
                    trackLookup.get(t.title.toLowerCase());
                  return (
                    <LeaderboardRow
                      key={`${t.title}-${t.artist}-${i}`}
                      type="track"
                      rank={i + 1}
                      title={t.title}
                      subtitle={t.artist}
                      plays={t.plays}
                      totalMs={t.totalMs}
                      ratio={val / maxTrackMetric}
                      metric={leaderboardMetric}
                      matchedTrack={matched}
                      onClick={() => handlePlayTrack(t.title, t.artist)}
                    />
                  );
                })}
                {sortedTracks.length === 0 && (
                  <div className="text-xs text-zinc-500 py-6 text-center">No tracks yet.</div>
                )}
              </div>
            )}

            {(leaderboardFilter === 'all' || leaderboardFilter === 'artists') && (
              <div className="flex flex-col gap-1.5 min-w-0">
                <div className="flex items-center justify-between px-1 mb-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Top Artists
                  </span>
                  <span className="text-[10.5px] text-zinc-500 tabular-nums">
                    {sortedArtists.length}
                  </span>
                </div>
                {sortedArtists.slice(0, visibleLimit).map((a, i) => {
                  const val = leaderboardMetric === 'plays' ? a.plays : a.totalMs;
                  const matched =
                    artistTrackLookup.get(normalizeArtistKey(a.name)) ||
                    artistTrackLookup.get(a.name.toLowerCase());
                  return (
                    <LeaderboardRow
                      key={`${a.name}-${i}`}
                      type="artist"
                      rank={i + 1}
                      title={a.name}
                      subtitle="Artist"
                      plays={a.plays}
                      totalMs={a.totalMs}
                      ratio={val / maxArtistMetric}
                      metric={leaderboardMetric}
                      matchedTrack={matched}
                      onClick={() => navigateToArtist(a.name)}
                    />
                  );
                })}
                {sortedArtists.length === 0 && (
                  <div className="text-xs text-zinc-500 py-6 text-center">No artists yet.</div>
                )}
              </div>
            )}

            {(leaderboardFilter === 'all' || leaderboardFilter === 'albums') && (
              <div className="flex flex-col gap-1.5 min-w-0">
                <div className="flex items-center justify-between px-1 mb-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Top Albums
                  </span>
                  <span className="text-[10.5px] text-zinc-500 tabular-nums">
                    {sortedAlbums.length}
                  </span>
                </div>
                {sortedAlbums.slice(0, visibleLimit).map((al, i) => {
                  const val = leaderboardMetric === 'plays' ? al.plays : al.totalMs;
                  const matched = albumTrackLookup.get(al.name.toLowerCase());
                  return (
                    <LeaderboardRow
                      key={`${al.name}-${al.artist}-${i}`}
                      type="album"
                      rank={i + 1}
                      title={al.name}
                      subtitle={al.artist}
                      plays={al.plays}
                      totalMs={al.totalMs}
                      ratio={val / maxAlbumMetric}
                      metric={leaderboardMetric}
                      matchedTrack={matched}
                      onClick={() => navigateToAlbum(al.name)}
                    />
                  );
                })}
                {sortedAlbums.length === 0 && (
                  <div className="text-xs text-zinc-500 py-6 text-center">No albums yet.</div>
                )}
              </div>
            )}
          </div>

          {(sortedTracks.length > visibleLimit ||
            sortedArtists.length > visibleLimit ||
            sortedAlbums.length > visibleLimit) && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + 10)}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs font-medium text-zinc-300 hover:text-white transition-colors cursor-pointer"
              >
                <ChevronDown size={13} />
                Show More (+10)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
