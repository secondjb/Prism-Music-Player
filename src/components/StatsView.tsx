import React, { useEffect, useState, useMemo } from 'react';
import { listen } from '@tauri-apps/api/event';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import ToggleButton from '@mui/material/ToggleButton';
import { BarChart2, AlertCircle, Sparkles, Calendar } from 'lucide-react';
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
      <Box sx={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', p: 4, textAlign: 'center', gap: 2 }}>
        <AlertCircle size={48} className="text-zinc-500 mb-2" />
        <Typography variant="h6" sx={{ fontWeight: 700, color: '#ffffff' }}>
          Statistics Disabled
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', maxWidth: 360 }}>
          Listening statistics are currently disabled. You can enable them in settings or preview with demo data.
        </Typography>
        <Stack direction="row" spacing={2} sx={{ mt: 2 }}>
          <Button
            variant="contained"
            onClick={() => setTab('settings')}
            sx={{
              bgcolor: 'var(--color-stop-1, #6366f1)',
              color: '#ffffff',
              borderRadius: '12px',
              textTransform: 'none',
              fontWeight: 600,
            }}
          >
            Go to Settings
          </Button>
          <Button
            variant="outlined"
            onClick={toggleShowDemoStats}
            sx={{
              borderColor: 'rgba(255, 255, 255, 0.15)',
              color: '#ffffff',
              borderRadius: '12px',
              textTransform: 'none',
              fontWeight: 600,
            }}
          >
            Preview Demo Stats
          </Button>
        </Stack>
      </Box>
    );
  }

  if (loading) {
    return (
      <Box sx={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', color: 'text.secondary' }}>
          <Sparkles size={18} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
          <Typography variant="body2">Loading stats...</Typography>
        </Stack>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        width: '100%',
        maxWidth: 1200,
        mx: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        pb: 10,
        overflowY: 'auto',
        pr: 1,
        height: '100%',
      }}
      className="custom-scrollbar"
    >
      {/* Header */}
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        spacing={2}
        sx={{
          alignItems: { xs: 'flex-start', md: 'center' },
          justifyContent: 'space-between',
          pb: 1.5,
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
        }}
      >
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
          <Box
            sx={{
              width: 48,
              height: 48,
              borderRadius: '16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              bgcolor: withAlpha(themeColors.stop1, 0.125),
              border: `1px solid ${withAlpha(themeColors.stop1, 0.31)}`,
              color: themeColors.stop1,
            }}
          >
            <BarChart2 size={24} />
          </Box>
          <Box>
            <Typography variant="h5" sx={{ fontWeight: 800, color: '#ffffff', letterSpacing: '-0.02em' }}>
              Listening Dashboard
            </Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Your personal music listening statistics.
            </Typography>
          </Box>
        </Stack>

        {/* stats.fm-style Time Range Selector */}
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Calendar size={15} className="text-zinc-400" />
          <ToggleButtonGroup
            size="small"
            value={statsRange}
            exclusive
            onChange={(_, val) => {
              if (val) setStatsRange(val);
            }}
            sx={{
              bgcolor: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: '10px',
              p: 0.25,
              '& .MuiToggleButtonGroup-grouped': {
                border: 0,
                borderRadius: '6px !important',
                px: 1.5,
                py: 0.45,
                fontSize: '11px',
                fontWeight: 600,
                color: '#a1a1aa',
                textTransform: 'none',
                '&.Mui-selected': {
                  bgcolor: 'var(--color-stop-1, #6366f1)',
                  color: '#ffffff',
                },
              },
            }}
          >
            <ToggleButton value="today">Today</ToggleButton>
            <ToggleButton value="7days">7 Days</ToggleButton>
            <ToggleButton value="30days">4 Weeks</ToggleButton>
            <ToggleButton value="all">All Time</ToggleButton>
          </ToggleButtonGroup>
        </Stack>
      </Stack>

      {/* Demo Banner */}
      {showDemoStats && (
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            px: 2,
            py: 1.25,
            borderRadius: '12px',
            bgcolor: withAlpha(themeColors.stop1, 0.08),
            border: `1px solid ${withAlpha(themeColors.stop1, 0.25)}`,
            color: themeColors.stop1,
            fontSize: '12px',
          }}
        >
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Sparkles size={16} />
            <span>
              <strong>Showcase Demo Mode Active:</strong> Displaying simulated analytics data for screenshots and testing.
            </span>
          </Stack>
          <Button
            size="small"
            onClick={toggleShowDemoStats}
            sx={{
              color: '#ffffff',
              bgcolor: 'rgba(255, 255, 255, 0.1)',
              textTransform: 'none',
              fontSize: '11px',
              borderRadius: '8px',
              '&:hover': { bgcolor: 'rgba(255, 255, 255, 0.2)' },
            }}
          >
            Turn Off Demo
          </Button>
        </Box>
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
    </Box>
  );
};
