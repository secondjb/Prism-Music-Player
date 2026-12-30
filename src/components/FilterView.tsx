import React, { useState, useEffect, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  SlidersHorizontal,
  Search,
  RotateCcw,
  PlusCircle,
  Play,
  Music,
  Check,
  X,
  Calendar,
  Activity,
  Sparkles,
  Languages,
  Clock,
  AlignLeft,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track, DjQuery, DjQueryResult } from '../types/player';
import { filterAndSortTracksByRelevance } from '../utils/searchRelevance';
import { isWordSyncedLrc, hasLrcTimestamps } from '../utils/lrclibFetcher';
import { hasTranslationInLyrics } from '../utils/lyricsParser';
import { Slider, Checkbox } from './ui';
import { SearchableSelect, SearchableSelectOption } from './ui/SearchableSelect';
import { TrackTableView } from './TrackTableView';
import { CreatePlaylistModal } from './CreatePlaylistModal';

type LyricsFilterType = 'translation' | 'wordSynced' | 'synced' | 'unsynced';

const DECADES = ['1970s', '1980s', '1990s', '2000s', '2010s', '2020s'];
const SAMPLE_RATES = [
  { label: '44.1 kHz', value: 44100 },
  { label: '48 kHz', value: 48000 },
  { label: '88.2 kHz', value: 88200 },
  { label: '96 kHz', value: 96000 },
  { label: '192 kHz', value: 192000 },
];
const LYRICS_TYPES: { type: LyricsFilterType; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { type: 'translation', label: 'Translation', icon: Languages },
  { type: 'wordSynced', label: 'Word Synced', icon: Sparkles },
  { type: 'synced', label: 'Synced', icon: Clock },
  { type: 'unsynced', label: 'Unsynced', icon: AlignLeft },
];

const RAY_GENRES = ['pop', 'k-pop', 'j-pop', 'rock', 'classic-rock', 'pop-rock', 'alternative-rock', 'ballad', 'hip-hop', 'r&b', 'indie', 'electronic', 'jazz', 'anime'];
const RAY_MOODS = ['calm', 'chill', 'upbeat', 'energetic', 'happy', 'sad', 'melancholic', 'nostalgic', 'dark', 'dreamy', 'romantic', 'cozy'];
const RAY_ACTIVITIES = ['workout', 'gaming', 'study', 'focus', 'sleep', 'relax', 'driving', 'party', 'coding'];
const RAY_LANGUAGES = ['en', 'ko', 'ja', 'zh', 'es', 'fr'];

const activePillStyle: React.CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, transparent)',
  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 50%, transparent)',
  color: '#fff',
};

const FilterPill: React.FC<{
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ active, onClick, children }) => (
  <button
    type="button"
    onClick={onClick}
    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer flex items-center gap-1 ${
      active
        ? 'text-white'
        : 'bg-white/[0.03] border-white/[0.07] text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07]'
    }`}
    style={active ? activePillStyle : undefined}
  >
    {children}
  </button>
);

export const FilterView: React.FC = () => {
  const tracks = usePlayerStore((s) => s.tracks);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const createPlaylist = usePlayerStore((s) => s.createPlaylist);
  const addTracksToPlaylist = usePlayerStore((s) => s.addTracksToPlaylist);

  // Dynamic ranges based on library contents
  const { minLibraryBitrate, maxLibraryBitrate } = useMemo(() => {
    let min = 128;
    let max = 6000;
    for (const t of tracks) {
      if (t.bit_rate_kbps && t.bit_rate_kbps > 0) {
        if (t.bit_rate_kbps < min) min = t.bit_rate_kbps;
        if (t.bit_rate_kbps > max) max = t.bit_rate_kbps;
      }
    }
    return {
      minLibraryBitrate: Math.min(64, Math.floor(min / 32) * 32),
      maxLibraryBitrate: Math.max(6000, Math.ceil(max / 500) * 500),
    };
  }, [tracks]);

  const { minLibraryYear, maxLibraryYear } = useMemo(() => {
    const currentYear = new Date().getFullYear();
    let min = 1950;
    let max = currentYear;
    for (const t of tracks) {
      if (t.year && t.year > 1800 && t.year <= currentYear + 1) {
        if (t.year < min) min = t.year;
        if (t.year > max) max = t.year;
      }
    }
    return { minLibraryYear: Math.min(1950, min), maxLibraryYear: Math.max(currentYear, max) };
  }, [tracks]);

  const { minLibraryBpm, maxLibraryBpm } = useMemo(() => {
    let min = 60;
    let max = 220;
    for (const t of tracks) {
      if (t.bpm && t.bpm > 0) {
        if (t.bpm < min) min = t.bpm;
        if (t.bpm > max) max = t.bpm;
      }
    }
    return { minLibraryBpm: Math.min(40, min), maxLibraryBpm: Math.max(220, Math.ceil(max / 10) * 10) };
  }, [tracks]);

  // Primary Filter States
  const [query, setQuery] = useState('');
  const [artist, setArtist] = useState('');
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);

  // Advanced Drawer Filter States
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [selectedDecades, setSelectedDecades] = useState<string[]>([]);
  const [selectedSampleRates, setSelectedSampleRates] = useState<number[]>([]);
  const [selectedLyricsTypes, setSelectedLyricsTypes] = useState<LyricsFilterType[]>([]);
  const [lyricsMatchMode, setLyricsMatchMode] = useState<'all' | 'any'>('all');

  const [yearRange, setYearRange] = useState<[number, number]>([1950, 2026]);
  const [useYearFilter, setUseYearFilter] = useState(false);

  const [bitrateRange, setBitrateRange] = useState<[number, number]>([128, 6000]);
  const [useBitrateFilter, setUseBitrateFilter] = useState(false);

  const [bpmRange, setBpmRange] = useState<[number, number]>([60, 220]);
  const [useBpmFilter, setUseBpmFilter] = useState(false);

  // Ray Curator & Lyric Metrics manual filters (intersected via dj_requery)
  const [rayGenres, setRayGenres] = useState<string[]>([]);
  const [rayGenreAll, setRayGenreAll] = useState(true);
  const [rayMoods, setRayMoods] = useState<string[]>([]);
  const [rayMoodAll, setRayMoodAll] = useState(false);
  const [rayActivities, setRayActivities] = useState<string[]>([]);
  const [rayLanguages, setRayLanguages] = useState<string[]>([]);
  const [rayLangAll, setRayLangAll] = useState(false);
  const [rayCleanOnly, setRayCleanOnly] = useState(false);
  const [rayBilingual, setRayBilingual] = useState(false);
  const [rayMinimalVocals, setRayMinimalVocals] = useState(false);
  const [rayFastFlow, setRayFastFlow] = useState(false);
  const [rayNoLongIntro, setRayNoLongIntro] = useState(false);
  const [raySoaringVocals, setRaySoaringVocals] = useState(false);
  const [rayMatchedIds, setRayMatchedIds] = useState<Set<string> | null>(null);

  // Modal & status states
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [playlistSaved, setPlaylistSaved] = useState(false);
  const [filteredTrackIds, setFilteredTrackIds] = useState<string[]>([]);
  const [isFiltering, setIsFiltering] = useState(false);

  useEffect(() => {
    if (!useBitrateFilter && bitrateRange[1] < maxLibraryBitrate) {
      setBitrateRange([minLibraryBitrate, maxLibraryBitrate]);
    }
  }, [maxLibraryBitrate, minLibraryBitrate, useBitrateFilter, bitrateRange]);

  const toggleInList = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    value: string
  ) => {
    setter((prev) => (prev.includes(value) ? prev.filter((x) => x !== value) : [...prev, value]));
  };

  const toggleLyricsType = (type: LyricsFilterType) => {
    setSelectedLyricsTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  };

  const toggleDecade = (decade: string) => {
    setUseYearFilter(false);
    if (decade === 'all') {
      setSelectedDecades([]);
    } else {
      setSelectedDecades((prev) =>
        prev.includes(decade) ? prev.filter((d) => d !== decade) : [...prev, decade]
      );
    }
  };

  const handleYearFilterChange = (enabled: boolean) => {
    setUseYearFilter(enabled);
    if (enabled) setSelectedDecades([]);
  };

  const toggleSampleRate = (sr: number) => {
    if (sr === 0) {
      setSelectedSampleRates([]);
    } else {
      setSelectedSampleRates((prev) =>
        prev.includes(sr) ? prev.filter((r) => r !== sr) : [...prev, sr]
      );
    }
  };

  const checkTrackLyrics = (t: Track): boolean => {
    if (selectedLyricsTypes.length === 0) return true;
    const lyrics = t.unsynced_lyrics || '';
    const hasWordSync = isWordSyncedLrc(lyrics);
    const hasSynced = hasLrcTimestamps(lyrics);
    const hasTranslation = hasTranslationInLyrics(lyrics);
    const hasUnsynced = Boolean(lyrics.trim() && !hasSynced);

    const matches: Record<LyricsFilterType, boolean> = {
      translation: hasTranslation,
      wordSynced: hasWordSync,
      synced: hasSynced,
      unsynced: hasUnsynced,
    };

    return lyricsMatchMode === 'all'
      ? selectedLyricsTypes.every((type) => matches[type])
      : selectedLyricsTypes.some((type) => matches[type]);
  };

  // Options with track counts for SearchableSelect
  const genreOptions = useMemo<SearchableSelectOption[]>(() => {
    const counts = new Map<string, number>();
    for (const t of tracks) {
      const g = t.genre?.trim();
      if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([value, count]) => ({ value, label: value, count }));
  }, [tracks]);

  const keyOptions = useMemo<SearchableSelectOption[]>(() => {
    const counts = new Map<string, number>();
    for (const t of tracks) {
      const k = t.key?.trim();
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    if (counts.size === 0) {
      ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B', 'Am', 'Em', 'Dm', 'Gm', 'Fm', 'Bm'].forEach(
        (k) => counts.set(k, 0)
      );
    }
    return Array.from(counts.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([value, count]) => ({ value, label: value, count: count > 0 ? count : undefined }));
  }, [tracks]);

  const trackMap = useMemo(() => {
    const map = new Map<string, Track>();
    tracks.forEach((t) => map.set(t.id, t));
    return map;
  }, [tracks]);

  const hasActiveRayFilters =
    rayGenres.length > 0 ||
    rayMoods.length > 0 ||
    rayActivities.length > 0 ||
    rayLanguages.length > 0 ||
    rayCleanOnly ||
    rayBilingual ||
    rayMinimalVocals ||
    rayFastFlow ||
    rayNoLongIntro ||
    raySoaringVocals;

  const advancedFilterCount =
    selectedDecades.length +
    selectedSampleRates.length +
    selectedLyricsTypes.length +
    (useYearFilter ? 1 : 0) +
    (useBitrateFilter ? 1 : 0) +
    (useBpmFilter ? 1 : 0) +
    rayGenres.length +
    rayMoods.length +
    rayActivities.length +
    rayLanguages.length +
    (rayCleanOnly ? 1 : 0) +
    (rayBilingual ? 1 : 0) +
    (rayMinimalVocals ? 1 : 0) +
    (rayFastFlow ? 1 : 0) +
    (rayNoLongIntro ? 1 : 0) +
    (raySoaringVocals ? 1 : 0);

  const hasAnyFilter =
    Boolean(query.trim()) ||
    Boolean(artist.trim()) ||
    selectedGenres.length > 0 ||
    selectedKeys.length > 0 ||
    advancedFilterCount > 0;

  const handleResetFilters = () => {
    setQuery('');
    setArtist('');
    setSelectedGenres([]);
    setSelectedKeys([]);
    setSelectedDecades([]);
    setSelectedSampleRates([]);
    setSelectedLyricsTypes([]);
    setLyricsMatchMode('all');
    setUseYearFilter(false);
    setYearRange([minLibraryYear, maxLibraryYear]);
    setUseBitrateFilter(false);
    setBitrateRange([minLibraryBitrate, maxLibraryBitrate]);
    setUseBpmFilter(false);
    setBpmRange([minLibraryBpm, maxLibraryBpm]);
    setRayGenres([]);
    setRayGenreAll(true);
    setRayMoods([]);
    setRayMoodAll(false);
    setRayActivities([]);
    setRayLanguages([]);
    setRayLangAll(false);
    setRayCleanOnly(false);
    setRayBilingual(false);
    setRayMinimalVocals(false);
    setRayFastFlow(false);
    setRayNoLongIntro(false);
    setRaySoaringVocals(false);
    setRayMatchedIds(null);
  };

  // Debounced execution of Rust filter command
  useEffect(() => {
    setIsFiltering(true);
    const timer = setTimeout(async () => {
      const params = {
        artist: artist.trim() || undefined,
        genre: selectedGenres.length === 1 ? selectedGenres[0].trim() : undefined,
        min_year: useYearFilter ? yearRange[0] : undefined,
        max_year: useYearFilter ? yearRange[1] : undefined,
        decades: selectedDecades.length > 0 ? selectedDecades : undefined,
        min_bitrate_kbps: useBitrateFilter ? bitrateRange[0] : undefined,
        max_bitrate_kbps: useBitrateFilter ? bitrateRange[1] : undefined,
        sample_rates: selectedSampleRates.length > 0 ? selectedSampleRates : undefined,
        key: selectedKeys.length === 1 ? selectedKeys[0].trim() : undefined,
        min_bpm: useBpmFilter ? bpmRange[0] : undefined,
        max_bpm: useBpmFilter ? bpmRange[1] : undefined,
        query: query.trim() || undefined,
        lyrics_types: selectedLyricsTypes.length > 0 ? selectedLyricsTypes : undefined,
        lyrics_match_mode: lyricsMatchMode,
      };

      try {
        if (window.__TAURI_INTERNALS__) {
          const matchedIds: string[] = await invoke('filter_tracks', { params });
          const lowerGenres = selectedGenres.map((g) => g.toLowerCase());
          const lowerKeys = selectedKeys.map((k) => k.toLowerCase());
          const verifiedIds = matchedIds.filter((id) => {
            const t = trackMap.get(id);
            if (!t || !checkTrackLyrics(t)) return false;
            if (
              lowerGenres.length > 1 &&
              (!t.genre || !lowerGenres.some((g) => t.genre!.toLowerCase().includes(g)))
            ) {
              return false;
            }
            if (
              lowerKeys.length > 1 &&
              (!t.key || !lowerKeys.some((k) => t.key!.toLowerCase().includes(k)))
            ) {
              return false;
            }
            return true;
          });
          setFilteredTrackIds(verifiedIds);
        } else {
          const lowerGenres = selectedGenres.map((g) => g.toLowerCase());
          const lowerKeys = selectedKeys.map((k) => k.toLowerCase());
          const matched = tracks.filter((t) => {
            if (!checkTrackLyrics(t)) return false;
            if (artist && !t.artist.toLowerCase().includes(artist.toLowerCase())) return false;
            if (
              lowerGenres.length > 0 &&
              (!t.genre || !lowerGenres.some((g) => t.genre!.toLowerCase().includes(g)))
            ) {
              return false;
            }
            if (selectedDecades.length > 0) {
              if (!t.year) return false;
              const matchesDecade = selectedDecades.some((d) => {
                const start = parseInt(d.slice(0, 4), 10);
                return t.year! >= start && t.year! <= start + 9;
              });
              if (!matchesDecade) return false;
            }
            if (useYearFilter && (!t.year || t.year < yearRange[0] || t.year > yearRange[1])) return false;
            if (useBitrateFilter && (!t.bit_rate_kbps || t.bit_rate_kbps < bitrateRange[0] || t.bit_rate_kbps > bitrateRange[1])) return false;
            if (selectedSampleRates.length > 0 && !selectedSampleRates.includes(t.sample_rate)) return false;
            if (
              lowerKeys.length > 0 &&
              (!t.key || !lowerKeys.some((k) => t.key!.toLowerCase().includes(k)))
            ) {
              return false;
            }
            if (useBpmFilter && (!t.bpm || t.bpm < bpmRange[0] || t.bpm > bpmRange[1])) return false;
            if (query) {
              const q = query.toLowerCase();
              if (
                !t.title.toLowerCase().includes(q) &&
                !t.artist.toLowerCase().includes(q) &&
                !t.album.toLowerCase().includes(q)
              ) {
                return false;
              }
            }
            return true;
          });
          setFilteredTrackIds(matched.map((t) => t.id));
        }
      } catch (e) {
        console.warn('Rust filter_tracks command error:', e);
      } finally {
        setIsFiltering(false);
      }
    }, 200);

    return () => clearTimeout(timer);
  }, [
    query,
    artist,
    selectedGenres,
    selectedDecades,
    selectedLyricsTypes,
    lyricsMatchMode,
    useYearFilter,
    yearRange,
    useBitrateFilter,
    bitrateRange,
    selectedSampleRates,
    selectedKeys,
    useBpmFilter,
    bpmRange,
    tracks,
    trackMap,
  ]);

  // Intersect manual Ray Curator / Lyric Metric filters when any are selected
  useEffect(() => {
    if (!hasActiveRayFilters) {
      setRayMatchedIds(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const q: DjQuery = {
        genres: rayGenres,
        genre_match_all: rayGenres.length > 1 ? rayGenreAll : undefined,
        exclude_genres: [],
        moods: rayMoods,
        mood_match_all: rayMoods.length > 1 ? rayMoodAll : undefined,
        exclude_moods: [],
        activities: rayActivities,
        languages: rayLanguages,
        lang_match_all: rayLanguages.length > 1 ? rayLangAll : undefined,
        exclude_languages: [],
        vocal_types: rayMinimalVocals ? ['minimal-vocals'] : [],
        exclude_versions: [],
        fts_terms: [],
        limit: 5000,
      };
      if (rayCleanOnly) (q as unknown as Record<string, unknown>).clean_only = true;
      if (rayBilingual) (q as unknown as Record<string, unknown>).bilingual_only = true;
      if (rayMinimalVocals) (q as unknown as Record<string, unknown>).max_vocal_ratio = 0.35;
      if (rayFastFlow) (q as unknown as Record<string, unknown>).min_vocal_speed = 4.5;
      if (rayNoLongIntro) (q as unknown as Record<string, unknown>).max_intro_secs = 10.0;
      if (raySoaringVocals) (q as unknown as Record<string, unknown>).soaring_vocals = true;
      try {
        const res = await invoke<DjQueryResult>('dj_requery', { query: q });
        if (!cancelled) {
          setRayMatchedIds(new Set(res.tracks.map((m) => m.id)));
        }
      } catch (e) {
        console.warn('Ray filter requery error:', e);
        if (!cancelled) setRayMatchedIds(null);
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    hasActiveRayFilters,
    rayGenres,
    rayGenreAll,
    rayMoods,
    rayMoodAll,
    rayActivities,
    rayLanguages,
    rayLangAll,
    rayCleanOnly,
    rayBilingual,
    rayMinimalVocals,
    rayFastFlow,
    rayNoLongIntro,
    raySoaringVocals,
  ]);

  const filteredTracks = useMemo(() => {
    const baseIds = rayMatchedIds
      ? filteredTrackIds.filter((id) => rayMatchedIds.has(id))
      : filteredTrackIds;
    const resolved = baseIds.map((id) => trackMap.get(id)).filter((t): t is Track => Boolean(t));
    if (!query.trim()) return resolved;
    return filterAndSortTracksByRelevance(resolved, query);
  }, [filteredTrackIds, rayMatchedIds, trackMap, query]);

  const defaultPlaylistName = useMemo(() => {
    if (artist.trim()) return `${artist.trim()} Selection`;
    if (selectedGenres.length > 0) return `${selectedGenres.slice(0, 2).join(', ')} Mix`;
    if (selectedDecades.length > 0) return `${selectedDecades.join(', ')} Mix`;
    return 'Filtered Playlist';
  }, [artist, selectedGenres, selectedDecades]);

  const handleConfirmSavePlaylist = (name: string) => {
    if (filteredTracks.length === 0) return;
    createPlaylist(name);
    const statePlaylists = usePlayerStore.getState().playlists;
    const createdPl = statePlaylists.find((p) => p.name === name) || statePlaylists[statePlaylists.length - 1];
    if (createdPl) {
      addTracksToPlaylist(createdPl.id, filteredTracks.map((t) => t.id));
    }
    setPlaylistSaved(true);
    setTimeout(() => setPlaylistSaved(false), 3000);
  };

  const handlePlayAll = () => {
    if (filteredTracks.length > 0) {
      playTrack(filteredTracks[0], filteredTracks);
    }
  };

  // Active filter chips for one-click removal
  const activeChips = useMemo(() => {
    const chips: { key: string; label: string; onRemove: () => void }[] = [];
    if (query.trim()) chips.push({ key: 'q', label: `Search: ${query.trim()}`, onRemove: () => setQuery('') });
    if (artist.trim()) chips.push({ key: 'a', label: `Artist: ${artist.trim()}`, onRemove: () => setArtist('') });
    selectedGenres.forEach((g) =>
      chips.push({
        key: `g-${g}`,
        label: `Genre: ${g}`,
        onRemove: () => toggleInList(setSelectedGenres, g),
      })
    );
    selectedKeys.forEach((k) =>
      chips.push({
        key: `k-${k}`,
        label: `Key: ${k}`,
        onRemove: () => toggleInList(setSelectedKeys, k),
      })
    );
    selectedDecades.forEach((d) =>
      chips.push({ key: `d-${d}`, label: d, onRemove: () => toggleDecade(d) })
    );
    selectedSampleRates.forEach((sr) => {
      const label = SAMPLE_RATES.find((r) => r.value === sr)?.label ?? `${sr / 1000} kHz`;
      chips.push({ key: `sr-${sr}`, label, onRemove: () => toggleSampleRate(sr) });
    });
    selectedLyricsTypes.forEach((lt) => {
      const label = LYRICS_TYPES.find((l) => l.type === lt)?.label ?? lt;
      chips.push({ key: `lt-${lt}`, label: `Lyrics: ${label}`, onRemove: () => toggleLyricsType(lt) });
    });
    if (useYearFilter) {
      chips.push({ key: 'yr', label: `${yearRange[0]}–${yearRange[1]}`, onRemove: () => setUseYearFilter(false) });
    }
    if (useBitrateFilter) {
      chips.push({ key: 'br', label: `${bitrateRange[0]}–${bitrateRange[1]} kbps`, onRemove: () => setUseBitrateFilter(false) });
    }
    if (useBpmFilter) {
      chips.push({ key: 'bpm', label: `${bpmRange[0]}–${bpmRange[1]} BPM`, onRemove: () => setUseBpmFilter(false) });
    }
    rayGenres.forEach((g) => chips.push({ key: `rg-${g}`, label: `Tag: ${g}`, onRemove: () => toggleInList(setRayGenres, g) }));
    rayMoods.forEach((m) => chips.push({ key: `rm-${m}`, label: `Mood: ${m}`, onRemove: () => toggleInList(setRayMoods, m) }));
    rayActivities.forEach((a) => chips.push({ key: `ra-${a}`, label: `Activity: ${a}`, onRemove: () => toggleInList(setRayActivities, a) }));
    rayLanguages.forEach((l) => chips.push({ key: `rl-${l}`, label: `Lang: ${l}`, onRemove: () => toggleInList(setRayLanguages, l) }));
    if (rayCleanOnly) chips.push({ key: 'rc', label: 'Clean only', onRemove: () => setRayCleanOnly(false) });
    if (rayBilingual) chips.push({ key: 'rb', label: 'Bilingual', onRemove: () => setRayBilingual(false) });
    if (rayMinimalVocals) chips.push({ key: 'rmv', label: 'Minimal vocals', onRemove: () => setRayMinimalVocals(false) });
    if (rayFastFlow) chips.push({ key: 'rff', label: 'Fast flow', onRemove: () => setRayFastFlow(false) });
    if (rayNoLongIntro) chips.push({ key: 'rnli', label: 'No long intro', onRemove: () => setRayNoLongIntro(false) });
    if (raySoaringVocals) chips.push({ key: 'rsv', label: 'Soaring vocals', onRemove: () => setRaySoaringVocals(false) });
    return chips;
  }, [
    query, artist, selectedGenres, selectedKeys, selectedDecades, selectedSampleRates, selectedLyricsTypes,
    useYearFilter, yearRange, useBitrateFilter, bitrateRange, useBpmFilter, bpmRange,
    rayGenres, rayMoods, rayActivities, rayLanguages,
    rayCleanOnly, rayBilingual, rayMinimalVocals, rayFastFlow, rayNoLongIntro, raySoaringVocals,
  ]);

  return (
    <div className="w-full h-full flex flex-col gap-3 text-zinc-100 select-none overflow-hidden">
      {/* Primary Compact Filter Bar */}
      <div className="bg-white/[0.03] border border-white/[0.06] rounded-2xl p-3 flex flex-wrap items-center gap-2.5 shrink-0">
        {/* Keyword Search */}
        <div className="relative flex-1 min-w-[180px] max-w-[280px]">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            placeholder="Title, artist, album..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full bg-white/[0.04] border border-white/[0.08] focus:border-white/20 rounded-xl pl-8 pr-7 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none transition-colors"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Artist Input */}
        <div className="relative flex-1 min-w-[140px] max-w-[200px]">
          <Music className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            placeholder="Artist..."
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            className="w-full bg-white/[0.04] border border-white/[0.08] focus:border-white/20 rounded-xl pl-8 pr-7 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none transition-colors"
          />
          {artist && (
            <button
              type="button"
              onClick={() => setArtist('')}
              aria-label="Clear artist"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Genre SearchableSelect */}
        <SearchableSelect
          multiple
          values={selectedGenres}
          onChangeValues={setSelectedGenres}
          options={genreOptions}
          allLabel="All Genres"
          placeholder="Genre"
          searchPlaceholder="Search genres..."
          className="min-w-[150px]"
        />

        {/* Musical Key SearchableSelect */}
        <SearchableSelect
          multiple
          values={selectedKeys}
          onChangeValues={setSelectedKeys}
          options={keyOptions}
          allLabel="All Keys"
          placeholder="Musical Key"
          searchPlaceholder="Search key..."
          className="min-w-[130px]"
        />

        {/* More Filters Toggle */}
        <button
          type="button"
          onClick={() => setShowMoreFilters((v) => !v)}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
            showMoreFilters || advancedFilterCount > 0
              ? 'text-white'
              : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-zinc-300'
          }`}
          style={showMoreFilters || advancedFilterCount > 0 ? activePillStyle : undefined}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>More Filters</span>
          {advancedFilterCount > 0 && (
            <span
              className="px-1.5 py-0.2 rounded-full text-[10px] font-bold text-white leading-4"
              style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
            >
              {advancedFilterCount}
            </span>
          )}
        </button>

        {/* Right-Aligned Actions */}
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={handlePlayAll}
            disabled={filteredTracks.length === 0}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-full text-white text-xs font-semibold transition-all hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-sm"
            style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
          >
            <Play className="w-3.5 h-3.5 fill-white" />
            <span>Play All ({filteredTracks.length})</span>
          </button>

          <button
            type="button"
            onClick={() => filteredTracks.length > 0 && setShowSaveModal(true)}
            disabled={filteredTracks.length === 0}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-full border text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
              playlistSaved
                ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                : 'bg-white/[0.06] hover:bg-white/[0.1] border-white/[0.08] text-zinc-200'
            }`}
          >
            {playlistSaved ? <Check className="w-3.5 h-3.5" /> : <PlusCircle className="w-3.5 h-3.5" />}
            <span>{playlistSaved ? 'Saved' : 'Save Playlist'}</span>
          </button>

          {hasAnyFilter && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="p-2 rounded-full bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.08] text-zinc-400 hover:text-white transition-colors cursor-pointer"
              title="Reset all filters"
              aria-label="Reset all filters"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Active Filter Chips Row */}
      {activeChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1 shrink-0">
          {activeChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.onRemove}
              className="flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors hover:brightness-125 cursor-pointer"
              style={activePillStyle}
              title="Remove filter"
            >
              <span>{chip.label}</span>
              <X className="w-3 h-3 opacity-80" />
            </button>
          ))}
        </div>
      )}

      {/* Expandable More Filters Drawer */}
      {showMoreFilters && (
        <div className="max-h-[42vh] overflow-y-auto custom-scrollbar bg-white/[0.03] border border-white/[0.06] rounded-2xl p-4 flex flex-col gap-4 shrink-0">
          {/* Decades / Sample Rate / Lyrics Types */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider w-24 shrink-0 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5" /> Decades
              </span>
              <FilterPill active={selectedDecades.length === 0} onClick={() => toggleDecade('all')}>
                All
              </FilterPill>
              {DECADES.map((d) => (
                <FilterPill key={d} active={selectedDecades.includes(d)} onClick={() => toggleDecade(d)}>
                  {selectedDecades.includes(d) && <Check className="w-3 h-3" />}
                  {d}
                </FilterPill>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider w-24 shrink-0 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5" /> Rate
              </span>
              <FilterPill active={selectedSampleRates.length === 0} onClick={() => toggleSampleRate(0)}>
                All
              </FilterPill>
              {SAMPLE_RATES.map((sr) => (
                <FilterPill
                  key={sr.value}
                  active={selectedSampleRates.includes(sr.value)}
                  onClick={() => toggleSampleRate(sr.value)}
                >
                  {selectedSampleRates.includes(sr.value) && <Check className="w-3 h-3" />}
                  {sr.label}
                </FilterPill>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider w-24 shrink-0 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> Lyrics
              </span>
              <FilterPill active={selectedLyricsTypes.length === 0} onClick={() => setSelectedLyricsTypes([])}>
                All
              </FilterPill>
              {LYRICS_TYPES.map(({ type, label, icon: Icon }) => {
                const active = selectedLyricsTypes.includes(type);
                return (
                  <FilterPill key={type} active={active} onClick={() => toggleLyricsType(type)}>
                    {active ? <Check className="w-3 h-3" /> : <Icon className="w-3 h-3 opacity-70" />}
                    {label}
                  </FilterPill>
                );
              })}
              {selectedLyricsTypes.length > 1 && (
                <div className="ml-2 flex items-center p-0.5 rounded-full bg-white/[0.06] border border-white/[0.08] text-[10px]">
                  <button
                    type="button"
                    onClick={() => setLyricsMatchMode('all')}
                    className={`px-2 py-0.5 rounded-full cursor-pointer ${lyricsMatchMode === 'all' ? 'bg-white/20 text-white font-semibold' : 'text-zinc-400'}`}
                  >
                    AND
                  </button>
                  <button
                    type="button"
                    onClick={() => setLyricsMatchMode('any')}
                    className={`px-2 py-0.5 rounded-full cursor-pointer ${lyricsMatchMode === 'any' ? 'bg-white/20 text-white font-semibold' : 'text-zinc-400'}`}
                  >
                    OR
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 3-Column Range Sliders */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-white/[0.06]">
            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.05] flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-300 flex items-center gap-2">
                  <Checkbox
                    checked={useYearFilter}
                    onChange={handleYearFilterChange}
                    size="sm"
                    aria-label="Enable Release Year filter"
                  />
                  Release Year
                </span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--color-stop-1, #818cf8)' }}>
                  {useYearFilter ? `${yearRange[0]}–${yearRange[1]}` : 'Any'}
                </span>
              </div>
              <div className={`px-1 ${useYearFilter ? 'opacity-100' : 'opacity-50'}`}>
                <Slider
                  value={yearRange}
                  onChange={(val) => {
                    setYearRange(val as [number, number]);
                    if (!useYearFilter) handleYearFilterChange(true);
                  }}
                  min={minLibraryYear}
                  max={maxLibraryYear}
                  aria-label="Release Year Range"
                />
              </div>
            </div>

            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.05] flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-300 flex items-center gap-2">
                  <Checkbox
                    checked={useBitrateFilter}
                    onChange={setUseBitrateFilter}
                    size="sm"
                    aria-label="Enable Bitrate filter"
                  />
                  Bitrate (kbps)
                </span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--color-stop-1, #818cf8)' }}>
                  {useBitrateFilter ? `${bitrateRange[0]}–${bitrateRange[1]}` : 'Any'}
                </span>
              </div>
              <div className={`px-1 ${useBitrateFilter ? 'opacity-100' : 'opacity-50'}`}>
                <Slider
                  value={bitrateRange}
                  onChange={(val) => {
                    setBitrateRange(val as [number, number]);
                    if (!useBitrateFilter) setUseBitrateFilter(true);
                  }}
                  min={minLibraryBitrate}
                  max={maxLibraryBitrate}
                  step={maxLibraryBitrate > 6000 ? 64 : 32}
                  aria-label="Bitrate Range"
                />
              </div>
            </div>

            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.05] flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-300 flex items-center gap-2">
                  <Checkbox
                    checked={useBpmFilter}
                    onChange={setUseBpmFilter}
                    size="sm"
                    aria-label="Enable BPM filter"
                  />
                  BPM
                </span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--color-stop-1, #818cf8)' }}>
                  {useBpmFilter ? `${bpmRange[0]}–${bpmRange[1]}` : 'Any'}
                </span>
              </div>
              <div className={`px-1 ${useBpmFilter ? 'opacity-100' : 'opacity-50'}`}>
                <Slider
                  value={bpmRange}
                  onChange={(val) => {
                    setBpmRange(val as [number, number]);
                    if (!useBpmFilter) setUseBpmFilter(true);
                  }}
                  min={minLibraryBpm}
                  max={maxLibraryBpm}
                  step={5}
                  aria-label="BPM Range"
                />
              </div>
            </div>
          </div>

          {/* Ray Curator & Lyric Tags */}
          <div className="pt-3 border-t border-white/[0.06] flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Curated Genres</span>
                {rayGenres.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRayGenreAll((v) => !v)}
                    className="px-2 py-0.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-[10px] font-semibold text-zinc-200 cursor-pointer"
                  >
                    {rayGenreAll ? 'Match All' : 'Match Any'}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {RAY_GENRES.map((g) => (
                  <FilterPill key={g} active={rayGenres.includes(g)} onClick={() => toggleInList(setRayGenres, g)}>
                    {g}
                  </FilterPill>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Moods</span>
                {rayMoods.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRayMoodAll((v) => !v)}
                    className="px-2 py-0.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-[10px] font-semibold text-zinc-200 cursor-pointer"
                  >
                    {rayMoodAll ? 'Match All' : 'Match Any'}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {RAY_MOODS.map((m) => (
                  <FilterPill key={m} active={rayMoods.includes(m)} onClick={() => toggleInList(setRayMoods, m)}>
                    {m}
                  </FilterPill>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Activities</span>
                <div className="flex flex-wrap gap-1.5">
                  {RAY_ACTIVITIES.map((a) => (
                    <FilterPill key={a} active={rayActivities.includes(a)} onClick={() => toggleInList(setRayActivities, a)}>
                      {a}
                    </FilterPill>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Languages</span>
                  {rayLanguages.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setRayLangAll((v) => !v)}
                      className="px-2 py-0.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-[10px] font-semibold text-zinc-200 cursor-pointer"
                    >
                      {rayLangAll ? 'Match All' : 'Match Any'}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {RAY_LANGUAGES.map((l) => (
                    <FilterPill key={l} active={rayLanguages.includes(l)} onClick={() => toggleInList(setRayLanguages, l)}>
                      {l}
                    </FilterPill>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Lyric Traits</span>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: 'Clean only', active: rayCleanOnly, toggle: () => setRayCleanOnly((v) => !v) },
                  { label: 'Bilingual', active: rayBilingual, toggle: () => setRayBilingual((v) => !v) },
                  { label: 'Minimal vocals', active: rayMinimalVocals, toggle: () => setRayMinimalVocals((v) => !v) },
                  { label: 'Fast flow', active: rayFastFlow, toggle: () => setRayFastFlow((v) => !v) },
                  { label: 'No long intro', active: rayNoLongIntro, toggle: () => setRayNoLongIntro((v) => !v) },
                  { label: 'Soaring vocals', active: raySoaringVocals, toggle: () => setRaySoaringVocals((v) => !v) },
                ].map((item) => (
                  <FilterPill key={item.label} active={item.active} onClick={item.toggle}>
                    {item.label}
                  </FilterPill>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Results Status Strip */}
      <div className="flex items-center justify-between px-1 shrink-0 text-[11px] font-medium text-zinc-400">
        {isFiltering ? (
          <span className="animate-pulse" style={{ color: 'var(--color-stop-1, #818cf8)' }}>
            Filtering tracks...
          </span>
        ) : (
          <span>
            Showing <span className="text-zinc-200 tabular-nums">{filteredTracks.length}</span> of{' '}
            <span className="text-zinc-300 tabular-nums">{tracks.length}</span> tracks
          </span>
        )}
      </div>

      {/* Virtualized Track Table Results */}
      <div className="flex-1 min-h-0 flex flex-col">
        {filteredTracks.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-zinc-500 bg-white/[0.02] border border-white/[0.05] rounded-2xl">
            <SlidersHorizontal className="w-10 h-10 stroke-1 text-zinc-600" />
            <span className="text-sm font-medium">No tracks match your current filter criteria.</span>
            {hasAnyFilter && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-4 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 text-xs font-medium transition-colors cursor-pointer"
              >
                Reset All Filters
              </button>
            )}
          </div>
        ) : (
          <TrackTableView tracks={filteredTracks} hideControls />
        )}
      </div>

      {/* Save Playlist Modal */}
      <CreatePlaylistModal
        isOpen={showSaveModal}
        onClose={() => setShowSaveModal(false)}
        onConfirm={handleConfirmSavePlaylist}
        title="Save Filtered Playlist"
        description={`Create a playlist containing the current ${filteredTracks.length} filtered songs.`}
        defaultName={defaultPlaylistName}
      />
    </div>
  );
};
