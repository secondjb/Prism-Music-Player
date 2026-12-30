import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchListeningEvents, type ListeningEvent } from '../utils/stats';
import { usePlayerStore } from '../store/usePlayerStore';
import { subscribeAppVisibility } from '../utils/windowVisibility';

export type StatsTimeframe = 'today' | '7d' | '4w' | '6m' | 'year' | 'all';
export type StatsGranularity = 'day' | 'week' | 'month';

export interface EntityListeningStat {
  plays: number;
  totalMs: number;
  lastPlayedMs: number;
}

export interface DailyHeatmapPoint {
  date: string; // Local YYYY-MM-DD
  streams: number;
  minutes: number;
}

export interface NamedStat {
  name: string;
  totalMs: number;
  plays: number;
}

export interface TrackStat {
  title: string;
  artist: string;
  album: string | null;
  totalMs: number;
  plays: number;
}

export interface AlbumStat {
  name: string;
  artist: string;
  totalMs: number;
  plays: number;
}

export interface HistoryPoint {
  label: string;
  minutes: number;
  streams: number;
}

export interface DashboardStats {
  totalMs: number;
  totalStreams: number;
  uniqueTracks: number;
  uniqueArtists: number;
  uniqueAlbums: number;
  activeDays: number;
  currentStreak: number;
  longestStreak: number;
  avgStreamsPerDay: number;
  avgMinutesPerDay: number;
  streamsByHour: number[];
  minutesByHour: number[];
  dayOfWeekMs: number[];
  dayOfWeekStreams: number[];
  dailyHeatmap: DailyHeatmapPoint[];
  topGenres: NamedStat[];
  topTracks: TrackStat[];
  topArtists: NamedStat[];
  topAlbums: AlbumStat[];
  historyDay: HistoryPoint[];
  historyWeek: HistoryPoint[];
  historyMonth: HistoryPoint[];
  historyByGranularity: (granularity: StatsGranularity) => HistoryPoint[];
}

// Module-level cache shared across Artists, Albums, and Stats views
let cachedEvents: ListeningEvent[] | null = null;
let cachedFinishCount = -1;
let inflightPromise: Promise<ListeningEvent[]> | null = null;
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

// Release cached raw events while minimized to reduce JS heap usage.
// When restored, mounted consumers re-hydrate lazily on demand.
if (typeof window !== 'undefined') {
  subscribeAppVisibility((hidden) => {
    if (hidden) {
      cachedEvents = null;
    } else if (listeners.size > 0 && cachedEvents === null) {
      void loadListeningEvents(false);
    }
  });
}

function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

export function invalidateListeningStatsCache(): void {
  cachedEvents = null;
  cachedFinishCount = -1;
}

async function loadListeningEvents(force = false): Promise<ListeningEvent[]> {
  if (!isTauriEnvironment()) {
    cachedEvents = [];
    return [];
  }
  if (!force && cachedEvents !== null) {
    return cachedEvents;
  }
  if (!force && inflightPromise) {
    return inflightPromise;
  }
  inflightPromise = fetchListeningEvents()
    .then((events) => {
      cachedEvents = Array.isArray(events) ? events : [];
      notifyListeners();
      return cachedEvents;
    })
    .catch(() => {
      if (cachedEvents === null) cachedEvents = [];
      notifyListeners();
      return cachedEvents;
    })
    .finally(() => {
      inflightPromise = null;
    });
  return inflightPromise;
}

function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseEventDate(playedAt: string): Date | null {
  if (!playedAt) return null;
  const d = new Date(playedAt);
  if (!Number.isNaN(d.getTime())) return d;
  // Handle SQLite "YYYY-MM-DD HH:MM:SS"
  const normalized = playedAt.includes(' ') && !playedAt.includes('T')
    ? playedAt.replace(' ', 'T')
    : playedAt;
  const d2 = new Date(normalized);
  return Number.isNaN(d2.getTime()) ? null : d2;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function startOfWeek(d: Date): Date {
  const s = startOfDay(d);
  s.setDate(s.getDate() - s.getDay());
  return s;
}

function getTimeframeStart(timeframe: StatsTimeframe, now: Date): Date | null {
  const today = startOfDay(now);
  switch (timeframe) {
    case 'today':
      return today;
    case '7d': {
      const d = new Date(today);
      d.setDate(d.getDate() - 6);
      return d;
    }
    case '4w': {
      const d = new Date(today);
      d.setDate(d.getDate() - 27);
      return d;
    }
    case '6m': {
      const d = new Date(today);
      d.setMonth(d.getMonth() - 6);
      return d;
    }
    case 'year': {
      const d = new Date(today);
      d.setFullYear(d.getFullYear() - 1);
      return d;
    }
    case 'all':
    default:
      return null;
  }
}

function computeStreaks(dayKeys: Set<string>, now: Date): { currentStreak: number; longestStreak: number } {
  if (dayKeys.size === 0) return { currentStreak: 0, longestStreak: 0 };

  const sorted = Array.from(dayKeys).sort();
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = new Date(`${sorted[i - 1]}T00:00:00`).getTime();
    const curr = new Date(`${sorted[i]}T00:00:00`).getTime();
    const diffDays = Math.round((curr - prev) / 86_400_000);
    if (diffDays === 1) {
      run += 1;
      if (run > longest) longest = run;
    } else if (diffDays > 1) {
      run = 1;
    }
  }

  let current = 0;
  const cursor = startOfDay(now);
  if (!dayKeys.has(formatLocalDateKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (dayKeys.has(formatLocalDateKey(cursor))) {
    current += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return { currentStreak: current, longestStreak: longest };
}

export function computeDashboardStats(events: ListeningEvent[], timeframe: StatsTimeframe): DashboardStats {
  const now = new Date();
  const startCutoff = getTimeframeStart(timeframe, now);
  const startMs = startCutoff ? startCutoff.getTime() : -Infinity;

  const filtered: { event: ListeningEvent; date: Date }[] = [];
  const heatmapCounts = new Map<string, { streams: number; ms: number }>();

  for (const event of events) {
    const date = parseEventDate(event.played_at);
    if (!date) continue;

    const dayKey = formatLocalDateKey(date);
    const hEntry = heatmapCounts.get(dayKey);
    if (hEntry) {
      hEntry.streams += 1;
      hEntry.ms += event.duration_ms || 0;
    } else {
      heatmapCounts.set(dayKey, { streams: 1, ms: event.duration_ms || 0 });
    }

    if (date.getTime() >= startMs) {
      filtered.push({ event, date });
    }
  }

  let totalMs = 0;
  const uniqueTrackSet = new Set<string>();
  const uniqueArtistSet = new Set<string>();
  const uniqueAlbumSet = new Set<string>();
  const activeDaySet = new Set<string>();

  const streamsByHour = new Array<number>(24).fill(0);
  const minutesByHourRaw = new Array<number>(24).fill(0);
  const dayOfWeekMs = new Array<number>(7).fill(0);
  const dayOfWeekStreams = new Array<number>(7).fill(0);

  const genreMap = new Map<string, NamedStat>();
  const trackMap = new Map<string, TrackStat>();
  const artistMap = new Map<string, NamedStat>();
  const albumMap = new Map<string, AlbumStat>();

  const dayHistoryMap = new Map<string, { ms: number; streams: number; order: number }>();
  const weekHistoryMap = new Map<string, { ms: number; streams: number; order: number }>();
  const monthHistoryMap = new Map<string, { ms: number; streams: number; order: number }>();

  let earliestMs = Infinity;

  for (const { event, date } of filtered) {
    const dur = Math.max(0, event.duration_ms || 0);
    totalMs += dur;

    const ts = date.getTime();
    if (ts < earliestMs) earliestMs = ts;

    const dayKey = formatLocalDateKey(date);
    activeDaySet.add(dayKey);

    const hour = date.getHours();
    streamsByHour[hour] += 1;
    minutesByHourRaw[hour] += dur;

    const dow = date.getDay();
    dayOfWeekMs[dow] += dur;
    dayOfWeekStreams[dow] += 1;

    const title = (event.song_title || '').trim();
    const artist = (event.artist_name || '').trim();
    const album = event.album_name ? event.album_name.trim() : null;
    const genre = (event.genre || '').trim();

    if (title) {
      const tk = `${title.toLowerCase()}||${artist.toLowerCase()}`;
      uniqueTrackSet.add(tk);
      const tEntry = trackMap.get(tk);
      if (tEntry) {
        tEntry.plays += 1;
        tEntry.totalMs += dur;
      } else {
        trackMap.set(tk, { title, artist: artist || 'Unknown Artist', album, totalMs: dur, plays: 1 });
      }
    }

    if (artist) {
      const ak = artist.toLowerCase();
      uniqueArtistSet.add(ak);
      const aEntry = artistMap.get(ak);
      if (aEntry) {
        aEntry.plays += 1;
        aEntry.totalMs += dur;
      } else {
        artistMap.set(ak, { name: artist, totalMs: dur, plays: 1 });
      }
    }

    if (album) {
      const alk = `${album.toLowerCase()}||${artist.toLowerCase()}`;
      uniqueAlbumSet.add(album.toLowerCase());
      const alEntry = albumMap.get(alk);
      if (alEntry) {
        alEntry.plays += 1;
        alEntry.totalMs += dur;
      } else {
        albumMap.set(alk, { name: album, artist: artist || 'Unknown Artist', totalMs: dur, plays: 1 });
      }
    }

    if (genre) {
      const gk = genre.toLowerCase();
      const gEntry = genreMap.get(gk);
      if (gEntry) {
        gEntry.plays += 1;
        gEntry.totalMs += dur;
      } else {
        genreMap.set(gk, { name: genre, totalMs: dur, plays: 1 });
      }
    }

    // History buckets
    const dEntry = dayHistoryMap.get(dayKey);
    if (dEntry) {
      dEntry.ms += dur;
      dEntry.streams += 1;
    } else {
      dayHistoryMap.set(dayKey, { ms: dur, streams: 1, order: startOfDay(date).getTime() });
    }

    const weekStart = startOfWeek(date);
    const weekKey = formatLocalDateKey(weekStart);
    const wEntry = weekHistoryMap.get(weekKey);
    if (wEntry) {
      wEntry.ms += dur;
      wEntry.streams += 1;
    } else {
      weekHistoryMap.set(weekKey, { ms: dur, streams: 1, order: weekStart.getTime() });
    }

    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const mStart = new Date(date.getFullYear(), date.getMonth(), 1).getTime();
    const mEntry = monthHistoryMap.get(monthKey);
    if (mEntry) {
      mEntry.ms += dur;
      mEntry.streams += 1;
    } else {
      monthHistoryMap.set(monthKey, { ms: dur, streams: 1, order: mStart });
    }
  }

  const totalStreams = filtered.length;
  const activeDays = activeDaySet.size;
  const { currentStreak, longestStreak } = computeStreaks(activeDaySet, now);

  let spanDays = 1;
  if (timeframe === 'today') {
    spanDays = 1;
  } else if (timeframe === '7d') {
    spanDays = 7;
  } else if (timeframe === '4w') {
    spanDays = 28;
  } else if (timeframe === '6m') {
    spanDays = 180;
  } else if (timeframe === 'year') {
    spanDays = 365;
  } else if (Number.isFinite(earliestMs)) {
    spanDays = Math.max(1, Math.round((startOfDay(now).getTime() - startOfDay(new Date(earliestMs)).getTime()) / 86_400_000) + 1);
  }

  const avgStreamsPerDay = totalStreams > 0 ? totalStreams / spanDays : 0;
  const avgMinutesPerDay = totalMs > 0 ? totalMs / 60_000 / spanDays : 0;

  const minutesByHour = minutesByHourRaw.map((ms) => Math.round(ms / 60_000));

  // Last 52 weeks (364 days) ending today
  const dailyHeatmap: DailyHeatmapPoint[] = [];
  const todayStart = startOfDay(now);
  for (let i = 363; i >= 0; i--) {
    const d = new Date(todayStart);
    d.setDate(d.getDate() - i);
    const key = formatLocalDateKey(d);
    const entry = heatmapCounts.get(key);
    dailyHeatmap.push({
      date: key,
      streams: entry ? entry.streams : 0,
      minutes: entry ? Math.round(entry.ms / 60_000) : 0,
    });
  }

  const toHistoryArray = (map: Map<string, { ms: number; streams: number; order: number }>): HistoryPoint[] =>
    Array.from(map.entries())
      .sort((a, b) => a[1].order - b[1].order)
      .map(([label, v]) => ({
        label,
        minutes: Math.round(v.ms / 60_000),
        streams: v.streams,
      }));

  const historyDay = toHistoryArray(dayHistoryMap);
  const historyWeek = toHistoryArray(weekHistoryMap);
  const historyMonth = toHistoryArray(monthHistoryMap);

  const historyByGranularity = (granularity: StatsGranularity): HistoryPoint[] => {
    if (granularity === 'week') return historyWeek;
    if (granularity === 'month') return historyMonth;
    return historyDay;
  };

  return {
    totalMs,
    totalStreams,
    uniqueTracks: uniqueTrackSet.size,
    uniqueArtists: uniqueArtistSet.size,
    uniqueAlbums: uniqueAlbumSet.size,
    activeDays,
    currentStreak,
    longestStreak,
    avgStreamsPerDay,
    avgMinutesPerDay,
    streamsByHour,
    minutesByHour,
    dayOfWeekMs,
    dayOfWeekStreams,
    dailyHeatmap,
    topGenres: Array.from(genreMap.values()).sort((a, b) => b.totalMs - a.totalMs || b.plays - a.plays),
    topTracks: Array.from(trackMap.values()).sort((a, b) => b.totalMs - a.totalMs || b.plays - a.plays),
    topArtists: Array.from(artistMap.values()).sort((a, b) => b.totalMs - a.totalMs || b.plays - a.plays),
    topAlbums: Array.from(albumMap.values()).sort((a, b) => b.totalMs - a.totalMs || b.plays - a.plays),
    historyDay,
    historyWeek,
    historyMonth,
    historyByGranularity,
  };
}

export function useListeningStats() {
  const trackFinishCount = usePlayerStore((s) => s.trackFinishCount);
  const [events, setEvents] = useState<ListeningEvent[]>(() => cachedEvents ?? []);
  const [loading, setLoading] = useState<boolean>(() => cachedEvents === null && isTauriEnvironment());
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  useEffect(() => {
    const sync = () => {
      if (cachedEvents !== null) {
        setEvents(cachedEvents);
      }
      setLoading(false);
      setIsRefreshing(false);
    };
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const needsRefresh = cachedEvents === null || cachedFinishCount !== trackFinishCount;
    if (!needsRefresh) {
      setEvents(cachedEvents ?? []);
      setLoading(false);
      return;
    }

    const hasCache = cachedEvents !== null;
    cachedFinishCount = trackFinishCount;
    if (hasCache) {
      setIsRefreshing(true);
    } else {
      setLoading(true);
    }
    loadListeningEvents(hasCache).then((result) => {
      if (active) {
        setEvents(result);
        setLoading(false);
        setIsRefreshing(false);
      }
    });
    return () => {
      active = false;
    };
  }, [trackFinishCount]);

  const refresh = useCallback(async () => {
    const hasCache = cachedEvents !== null;
    if (hasCache) {
      setIsRefreshing(true);
    } else {
      setLoading(true);
    }
    const result = await loadListeningEvents(true);
    cachedFinishCount = usePlayerStore.getState().trackFinishCount;
    setEvents(result);
    setLoading(false);
    setIsRefreshing(false);
    return result;
  }, []);

  const { artistStatsMap, albumStatsMap } = useMemo(() => {
    const aMap = new Map<string, EntityListeningStat>();
    const alMap = new Map<string, EntityListeningStat>();

    const bump = (map: Map<string, EntityListeningStat>, key: string, dur: number, ts: number) => {
      if (!key) return;
      const existing = map.get(key);
      if (existing) {
        existing.plays += 1;
        existing.totalMs += dur;
        if (ts > existing.lastPlayedMs) existing.lastPlayedMs = ts;
      } else {
        map.set(key, { plays: 1, totalMs: dur, lastPlayedMs: ts });
      }
    };

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const dur = Math.max(0, ev.duration_ms || 0);
      const parsed = parseEventDate(ev.played_at);
      const ts = parsed ? parsed.getTime() : 0;

      const rawArtist = (ev.artist_name || '').trim();
      if (rawArtist) {
        const fullKey = rawArtist.toLowerCase();
        bump(aMap, fullKey, dur, ts);
        if (rawArtist.includes(',')) {
          const parts = rawArtist.split(',');
          for (let j = 0; j < parts.length; j++) {
            const pk = parts[j].trim().toLowerCase();
            if (pk && pk !== fullKey) bump(aMap, pk, dur, ts);
          }
        }
      }

      const rawAlbum = (ev.album_name || '').trim();
      if (rawAlbum) {
        bump(alMap, rawAlbum.toLowerCase(), dur, ts);
      }
    }

    return { artistStatsMap: aMap, albumStatsMap: alMap };
  }, [events]);

  return {
    events,
    loading,
    isRefreshing,
    refresh,
    artistStatsMap,
    albumStatsMap,
  };
}
