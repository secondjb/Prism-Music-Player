import React, { useEffect, useState, useMemo } from 'react';
import { listen } from '@tauri-apps/api/event';
import { BarChart2, AlertCircle, Sparkles, Calendar } from 'lucide-react';
import { Button, ToggleGroup, ToggleGroupItem } from './ui';
import { fetchListeningEvents, ListeningEvent } from '../utils/stats';
import {
  getTopArtists,
  getTopSongs,
  getTopAlbums,
  getTopGenres,
  getListeningHabits,
  getTotalListeningTime,
  getListeningTimeByPeriod,
  generateMockListeningEvents,
  StatsTimeRange,
  filterEventsByTimeRange,
} from '../utils/statsAggregation';
import { usePlayerStore } from '../store/usePlayerStore';
import { StatsSummaryCards } from './stats/StatsSummaryCards';
import { StatsCharts } from './stats/StatsCharts';
import { StatsLeaderboards } from './stats/StatsLeaderboards';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend,
  ArcElement,
  PointElement,
  LineElement,
} from 'chart.js';

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
  ArcElement
);

const HOURS_LABELS = Array.from({ length: 24 }, (_, i) => `${i}:00`);

function withAlpha(color: string, alpha: number): string {
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  const rgbMatch = trimmed.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${alpha})`;
  }
  const hslMatch = trimmed.match(/^hsla?\(([^)]+)\)$/i);
  if (hslMatch) {
    const inner = hslMatch[1].split(/[/,]/).slice(0, 3).join(', ');
    return `hsla(${inner}, ${alpha})`;
  }
  return `color-mix(in srgb, ${trimmed} ${Math.round(alpha * 100)}%, transparent)`;
}

const useThemeColors = () => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const [colors, setColors] = useState({
    stop1: '#6366F1',
    stop2: '#8B5CF6',
    stop3: '#EC4899',
    stop4: '#D946EF',
    stop5: '#3B82F6',
  });

  useEffect(() => {
    const updateColors = () => {
      const style = getComputedStyle(document.documentElement);
      setColors({
        stop1: style.getPropertyValue('--color-stop-1').trim() || '#6366F1',
        stop2: style.getPropertyValue('--color-stop-2').trim() || '#8B5CF6',
        stop3: style.getPropertyValue('--color-stop-3').trim() || '#EC4899',
        stop4: style.getPropertyValue('--color-stop-4').trim() || '#D946EF',
        stop5: style.getPropertyValue('--color-stop-5').trim() || '#3B82F6',
      });
    };

    updateColors();
    const timer = setTimeout(updateColors, 250);
    return () => clearTimeout(timer);
  }, [currentTrack?.id]);

  return colors;
};

export const StatsView: React.FC = () => {
  const [events, setEvents] = useState<ListeningEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [timePeriod, setTimePeriod] = useState<'day' | 'week' | 'month'>('day');
  const [leaderboardMetric, setLeaderboardMetric] = useState<'time' | 'plays'>('time');
  const [statsRange, setStatsRange] = useState<StatsTimeRange>('all');

  const isStatsCollectionEnabled = usePlayerStore((s) => s.isStatsCollectionEnabled);
  const showDemoStats = usePlayerStore((s) => s.showDemoStats);
  const toggleShowDemoStats = usePlayerStore((s) => s.toggleShowDemoStats);
  const anonymizeStats = usePlayerStore((s) => s.anonymizeStats);
  const libraryTracks = usePlayerStore((s) => s.tracks);
  const setTab = usePlayerStore((s) => s.setActiveTab);
  const themeColors = useThemeColors();

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    let cancelled = false;
    const unlisten = listen<number>('p2p-stats-synced', async () => {
      const data = await fetchListeningEvents();
      if (!cancelled) {
        setEvents(data);
      }
    });
    return () => {
      cancelled = true;
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadData() {
      if (showDemoStats) {
        if (!cancelled) {
          setEvents(generateMockListeningEvents(libraryTracks));
          setLoading(false);
        }
        return;
      }
      if (isStatsCollectionEnabled) {
        const data = await fetchListeningEvents();
        if (!cancelled) {
          setEvents(data);
          setLoading(false);
        }
      } else if (!cancelled) {
        setEvents([]);
        setLoading(false);
      }
    }
    loadData();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStatsCollectionEnabled, showDemoStats, showDemoStats ? libraryTracks : null]);

  const filteredEvents = useMemo(() => {
    return filterEventsByTimeRange(events, statsRange);
  }, [events, statsRange]);

  const stats = useMemo(() => {
    return {
      topArtists: getTopArtists(filteredEvents, 100, leaderboardMetric),
      topSongs: getTopSongs(filteredEvents, 100, leaderboardMetric),
      topAlbums: getTopAlbums(filteredEvents, 100, leaderboardMetric),
      topGenres: getTopGenres(filteredEvents, 5, leaderboardMetric),
      listeningHabits: getListeningHabits(filteredEvents),
      totalListeningTime: getTotalListeningTime(filteredEvents),
      timeByPeriod: getListeningTimeByPeriod(filteredEvents, timePeriod),
    };
  }, [filteredEvents, timePeriod, leaderboardMetric]);

  const displayStats = useMemo(() => {
    if (!anonymizeStats) return stats;
    return {
      ...stats,
      topSongs: stats.topSongs.map((s, i) => ({ ...s, name: `Song ${i + 1}`, artist: `Artist ${i + 1}` })),
      topArtists: stats.topArtists.map((a, i) => ({ ...a, name: `Artist ${i + 1}` })),
      topAlbums: stats.topAlbums.map((a, i) => ({ ...a, name: `Album ${i + 1}`, artist: `Artist ${i + 1}` })),
      topGenres: stats.topGenres.map((g, i) => ({ ...g, name: `Genre ${i + 1}` })),
    };
  }, [stats, anonymizeStats]);

  const habitsData = useMemo(
    () => ({
      labels: HOURS_LABELS,
      datasets: [
        {
          label: 'Plays',
          data: stats.listeningHabits,
          backgroundColor: themeColors.stop1,
          borderWidth: 0,
          borderRadius: 4,
        },
      ],
    }),
    [stats.listeningHabits, themeColors.stop1]
  );

  const habitsOptions = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        title: { display: false },
      },
      scales: {
        y: {
          beginAtZero: true,
          ticks: { color: 'rgba(255, 255, 255, 0.5)' },
          grid: { color: 'rgba(255, 255, 255, 0.1)' },
        },
        x: {
          ticks: { color: 'rgba(255, 255, 255, 0.5)' },
          grid: { display: false },
        },
      },
    }),
    []
  );

  const genresData = useMemo(
    () => ({
      labels: displayStats.topGenres.map((g) => g.name || 'Unknown'),
      datasets: [
        {
          data: displayStats.topGenres.map((g) => g.count),
          backgroundColor: [
            themeColors.stop1,
            themeColors.stop2,
            themeColors.stop3,
            themeColors.stop4,
            themeColors.stop5,
          ],
          borderWidth: 0,
        },
      ],
    }),
    [
      displayStats.topGenres,
      themeColors.stop1,
      themeColors.stop2,
      themeColors.stop3,
      themeColors.stop4,
      themeColors.stop5,
    ]
  );

  const genresOptions = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'right' as const,
          labels: { color: 'rgba(255, 255, 255, 0.7)' },
        },
      },
      cutout: '70%',
    }),
    []
  );

  const timeChartData = useMemo(() => {
    const periodData = stats.timeByPeriod.slice(-14);
    return {
      labels: periodData.map((p) => p.label),
      datasets: [
        {
          label: 'Listening Time (Hours)',
          data: periodData.map((p) => (p.ms / (1000 * 60 * 60)).toFixed(2)),
          borderColor: themeColors.stop1,
          backgroundColor: withAlpha(themeColors.stop1, 0.2),
          pointBackgroundColor: themeColors.stop3,
          pointBorderColor: '#ffffff',
          fill: true,
          tension: 0.4,
        },
      ],
    };
  }, [stats.timeByPeriod, themeColors.stop1, themeColors.stop3]);

  const timeChartOptions = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
      },
      scales: {
        y: {
          beginAtZero: true,
          ticks: { color: 'rgba(255, 255, 255, 0.5)' },
          grid: { color: 'rgba(255, 255, 255, 0.1)' },
        },
        x: {
          ticks: { color: 'rgba(255, 255, 255, 0.5)' },
          grid: { display: false },
        },
      },
    }),
    []
  );

  if (!isStatsCollectionEnabled && !showDemoStats) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center gap-4">
        <AlertCircle size={48} className="text-zinc-500 mb-2" />
        <h2 className="text-xl font-bold text-white">Statistics Disabled</h2>
        <p className="text-sm text-zinc-400 max-w-[360px]">
          Listening statistics are currently disabled. You can enable them in settings or preview with demo data.
        </p>
        <div className="flex flex-row items-center gap-4 mt-4">
          <Button
            variant="primary"
            onClick={() => setTab('settings')}
            className="rounded-xl font-semibold"
          >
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

  if (loading) {
    return (
      <div className="w-full h-full flex items-center justify-center">
        <div className="flex flex-row items-center gap-3 text-zinc-400">
          <Sparkles size={18} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
          <span className="text-sm">Loading stats...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[1200px] mx-auto flex flex-col gap-4 pb-20 overflow-y-auto pr-2 h-full custom-scrollbar">
      {/* Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-3 border-b border-white/8">
        <div className="flex flex-row items-center gap-3">
          <div
            className="w-12 h-12 rounded-2xl flex items-center justify-center border"
            style={{
              backgroundColor: withAlpha(themeColors.stop1, 0.125),
              borderColor: withAlpha(themeColors.stop1, 0.31),
              color: themeColors.stop1,
            }}
          >
            <BarChart2 size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-extrabold text-white tracking-tight">
              Listening Dashboard
            </h1>
            <p className="text-xs text-zinc-400">
              Your personal music listening statistics.
            </p>
          </div>
        </div>

        {/* stats.fm-style Time Range Selector */}
        <div className="flex flex-row items-center gap-2">
          <Calendar size={15} className="text-zinc-400" />
          <ToggleGroup
            size="sm"
            value={statsRange}
            exclusive
            onValueChange={(val) => {
              if (val) setStatsRange(val as StatsTimeRange);
            }}
            className="bg-white/4 border-white/8 rounded-[10px] p-0.5"
          >
            <ToggleGroupItem value="today" className="text-[11px] font-semibold">Today</ToggleGroupItem>
            <ToggleGroupItem value="7days" className="text-[11px] font-semibold">7 Days</ToggleGroupItem>
            <ToggleGroupItem value="30days" className="text-[11px] font-semibold">4 Weeks</ToggleGroupItem>
            <ToggleGroupItem value="all" className="text-[11px] font-semibold">All Time</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {/* Demo Banner */}
      {showDemoStats && (
        <div
          className="flex items-center justify-between px-4 py-2.5 rounded-xl border text-xs"
          style={{
            backgroundColor: withAlpha(themeColors.stop1, 0.08),
            borderColor: withAlpha(themeColors.stop1, 0.25),
            color: themeColors.stop1,
          }}
        >
          <div className="flex flex-row items-center gap-2">
            <Sparkles size={16} />
            <span>
              <strong>Showcase Demo Mode Active:</strong> Displaying simulated analytics data for screenshots and testing.
            </span>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={toggleShowDemoStats}
            className="text-white bg-white/10 hover:bg-white/20 text-[11px] rounded-lg h-7 px-2.5"
          >
            Turn Off Demo
          </Button>
        </div>
      )}

      {/* 1. Summary Cards */}
      <StatsSummaryCards
        totalListeningTime={stats.totalListeningTime}
        totalPlays={filteredEvents.length}
        themeColors={themeColors}
        timePeriod={timePeriod}
        setTimePeriod={setTimePeriod}
        timeChartData={timeChartData}
        timeChartOptions={timeChartOptions}
      />

      {/* 2. Breakdown Charts (Genres & Habits) */}
      <StatsCharts
        genresData={genresData}
        genresOptions={genresOptions}
        habitsData={habitsData}
        habitsOptions={habitsOptions}
      />

      {/* 3. Leaderboards (Tracks, Artists, Albums with natural page scroll) */}
      <StatsLeaderboards
        topSongs={displayStats.topSongs}
        topArtists={displayStats.topArtists}
        topAlbums={displayStats.topAlbums}
        leaderboardMetric={leaderboardMetric}
        onMetricChange={setLeaderboardMetric}
        themeColors={themeColors}
        libraryTracks={libraryTracks}
      />
    </div>
  );
};
