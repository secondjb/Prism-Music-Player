import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track } from '../types/player';
import {
  CollectionToolbar,
  CollectionSortOption,
  CollectionViewMode,
} from './common/CollectionToolbar';
import { ArtistCard } from './artists/ArtistCard';
import { ArtistListRow } from './artists/ArtistListRow';
import { getTrackArtists, normalizeArtistKey } from '../utils/artistParser';
import { useListeningStats, type EntityListeningStat } from '../hooks/useListeningStats';

type ArtistSortKey = 'name' | 'songs' | 'mostPlayed' | 'listeningTime' | 'recentlyPlayed';

const NATURAL_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

const ARTIST_SORT_OPTIONS: CollectionSortOption[] = [
  { value: 'mostPlayed', label: 'Most Played' },
  { value: 'listeningTime', label: 'Most Listened' },
  { value: 'recentlyPlayed', label: 'Recently Played' },
  { value: 'songs', label: 'Most Songs' },
  { value: 'name', label: 'Name (A–Z)' },
];

const VALID_SORT_KEYS = new Set<string>(ARTIST_SORT_OPTIONS.map((o) => o.value));
const ALPHA_RAIL = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '#',
];

function formatListeningDuration(totalMs: number): string {
  const totalMinutes = Math.round(totalMs / 60_000);
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)}m listened`;
  const hours = Math.floor(totalMinutes / 60);
  return `${hours}h listened`;
}

function formatArtistMeta(
  trackCount: number,
  stat: EntityListeningStat | undefined,
  sortKey: ArtistSortKey
): string {
  const songLabel = `${trackCount} song${trackCount !== 1 ? 's' : ''}`;
  if (!stat || stat.plays <= 0) return songLabel;
  if (sortKey === 'listeningTime' && stat.totalMs > 0) {
    return `${songLabel} · ${formatListeningDuration(stat.totalMs)}`;
  }
  return `${songLabel} · ${stat.plays} play${stat.plays !== 1 ? 's' : ''}`;
}

function getAlphaBucket(name: string): string {
  const ch = name.trim().charAt(0).toUpperCase();
  if (ch >= 'A' && ch <= 'Z') return ch;
  return '#';
}

function getGroupLabel(
  trackCount: number,
  name: string,
  stat: EntityListeningStat | undefined,
  sortKey: ArtistSortKey,
  nowMs: number
): string {
  const plays = stat?.plays ?? 0;
  const totalMs = stat?.totalMs ?? 0;
  const lastPlayedMs = stat?.lastPlayedMs ?? 0;

  if (sortKey === 'mostPlayed') {
    if (plays >= 50) return 'Heavy Rotation';
    if (plays >= 10) return 'Frequent';
    if (plays >= 1) return 'Occasional';
    return 'Unplayed';
  }
  if (sortKey === 'listeningTime') {
    if (totalMs >= 2 * 3_600_000) return 'Heavy Rotation';
    if (totalMs >= 30 * 60_000) return 'Frequent';
    if (totalMs > 0) return 'Occasional';
    return 'Unplayed';
  }
  if (sortKey === 'recentlyPlayed') {
    if (lastPlayedMs <= 0) return 'Unplayed';
    const diff = nowMs - lastPlayedMs;
    if (diff < 86_400_000) return 'Today';
    if (diff < 7 * 86_400_000) return 'This Week';
    if (diff < 30 * 86_400_000) return 'This Month';
    return 'Earlier';
  }
  if (sortKey === 'songs') {
    if (trackCount >= 10) return 'Full Discographies (10+)';
    if (trackCount >= 3) return 'Collections (3–9)';
    return 'Singles (1–2)';
  }
  return getAlphaBucket(name);
}

const GROUP_ORDER: Record<ArtistSortKey, string[] | null> = {
  mostPlayed: ['Heavy Rotation', 'Frequent', 'Occasional', 'Unplayed'],
  listeningTime: ['Heavy Rotation', 'Frequent', 'Occasional', 'Unplayed'],
  recentlyPlayed: ['Today', 'This Week', 'This Month', 'Earlier', 'Unplayed'],
  songs: ['Full Discographies (10+)', 'Collections (3–9)', 'Singles (1–2)'],
  name: ALPHA_RAIL,
};

export interface ArtistsGridProps {
  tracks: Track[];
}

export const ArtistsGrid: React.FC<ArtistsGridProps> = ({ tracks }) => {
  const navigateToArtist = usePlayerStore((s) => s.navigateToArtist);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const artistSplitOptions = usePlayerStore(
    useShallow((s) => ({
      trackArtistOverrides: s.trackArtistOverrides,
      artistStringOverrides: s.artistStringOverrides,
      knownCommaArtists: s.knownCommaArtists,
      verifiedCommaArtistsCache: s.verifiedCommaArtistsCache,
    }))
  );
  const { artistStatsMap } = useListeningStats();

  const [sortKey, setSortKey] = useState<ArtistSortKey>(() => {
    const saved = localStorage.getItem('prism_artist_sort_key');
    if (saved && VALID_SORT_KEYS.has(saved)) return saved as ArtistSortKey;
    return 'name';
  });

  const [viewMode, setViewMode] = useState<CollectionViewMode>(() => {
    const saved = localStorage.getItem('prism_artist_view_mode');
    if (saved === 'grid' || saved === 'list' || saved === 'grouped') return saved;
    return 'grid';
  });

  const [renderCount, setRenderCount] = useState(40);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const handleSortChange = useCallback((value: string) => {
    const next = (VALID_SORT_KEYS.has(value) ? value : 'name') as ArtistSortKey;
    setSortKey(next);
    localStorage.setItem('prism_artist_sort_key', next);
  }, []);

  const handleToggleViewMode = useCallback((mode: CollectionViewMode) => {
    setViewMode(mode);
    localStorage.setItem('prism_artist_view_mode', mode);
  }, []);

  // Group tracks by individual split artists (case-insensitive canonical bucket)
  const artistMap = useMemo(() => {
    const bucketByKey = new Map<string, { displayName: string; tracks: Track[] }>();
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      const individualArtists = getTrackArtists(track, artistSplitOptions);
      for (let j = 0; j < individualArtists.length; j++) {
        const name = individualArtists[j] || 'Unknown Artist';
        const key = normalizeArtistKey(name) || 'unknown artist';
        const existing = bucketByKey.get(key);
        if (existing) {
          existing.tracks.push(track);
        } else {
          bucketByKey.set(key, { displayName: name, tracks: [track] });
        }
      }
    }
    const map = new Map<string, Track[]>();
    for (const { displayName, tracks: groupedTracks } of bucketByKey.values()) {
      map.set(displayName, groupedTracks);
    }
    return map;
  }, [tracks, artistSplitOptions]);

  const getStat = useCallback(
    (artistName: string): EntityListeningStat | undefined => {
      return artistStatsMap.get(artistName.trim().toLowerCase());
    },
    [artistStatsMap]
  );

  // Sort artists
  const artistList = useMemo(() => {
    const list = Array.from(artistMap.entries());

    list.sort(([nameA, tracksA], [nameB, tracksB]) => {
      const statA = getStat(nameA);
      const statB = getStat(nameB);
      let cmp = 0;

      if (sortKey === 'mostPlayed') {
        cmp = (statB?.plays ?? 0) - (statA?.plays ?? 0);
      } else if (sortKey === 'listeningTime') {
        cmp = (statB?.totalMs ?? 0) - (statA?.totalMs ?? 0);
      } else if (sortKey === 'recentlyPlayed') {
        cmp = (statB?.lastPlayedMs ?? 0) - (statA?.lastPlayedMs ?? 0);
      } else if (sortKey === 'songs') {
        cmp = tracksB.length - tracksA.length;
      }

      if (cmp === 0) {
        cmp = NATURAL_COLLATOR.compare(nameA, nameB);
      }
      return cmp;
    });

    return list;
  }, [artistMap, sortKey, getStat]);

  const hasMore = renderCount < artistList.length;

  useEffect(() => {
    setRenderCount(40);
  }, [artistList]);

  useEffect(() => {
    if (!hasMore) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setRenderCount((prev) => Math.min(prev + 40, artistList.length));
        }
      },
      { rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [artistList.length, hasMore]);

  const visibleArtists = useMemo(() => {
    return artistList.slice(0, renderCount);
  }, [artistList, renderCount]);

  const groupedSections = useMemo(() => {
    if (viewMode !== 'grouped') return [];
    const nowMs = Date.now();
    const buckets = new Map<string, [string, Track[]][]>();

    for (let i = 0; i < artistList.length; i++) {
      const entry = artistList[i];
      const [artistName, artistTracks] = entry;
      const label = getGroupLabel(artistTracks.length, artistName, getStat(artistName), sortKey, nowMs);
      const list = buckets.get(label);
      if (list) list.push(entry);
      else buckets.set(label, [entry]);
    }

    const order = GROUP_ORDER[sortKey];
    if (order) {
      return order
        .filter((label) => buckets.has(label))
        .map((label) => ({ label, items: buckets.get(label)! }));
    }
    return Array.from(buckets.entries()).map(([label, items]) => ({ label, items }));
  }, [viewMode, artistList, sortKey, getStat]);

  const visibleGroupedSections = useMemo(() => {
    if (viewMode !== 'grouped') return [];
    const result: { label: string; items: [string, Track[]][]; totalCount: number }[] = [];
    let remaining = renderCount;
    for (let i = 0; i < groupedSections.length && remaining > 0; i++) {
      const section = groupedSections[i];
      if (section.items.length <= remaining) {
        result.push({ label: section.label, items: section.items, totalCount: section.items.length });
        remaining -= section.items.length;
      } else {
        result.push({
          label: section.label,
          items: section.items.slice(0, remaining),
          totalCount: section.items.length,
        });
        remaining = 0;
      }
    }
    return result;
  }, [viewMode, groupedSections, renderCount]);

  const activeLetters = useMemo(() => {
    return new Set(groupedSections.map((s) => s.label));
  }, [groupedSections]);

  const handleJumpToLetter = useCallback(
    (letter: string) => {
      let needed = 0;
      let found = false;
      for (let i = 0; i < groupedSections.length; i++) {
        const section = groupedSections[i];
        needed += section.items.length;
        if (section.label === letter) {
          found = true;
          break;
        }
      }
      if (!found) return;
      if (needed > renderCount) {
        setRenderCount(needed);
        requestAnimationFrame(() => {
          document.getElementById(`artist-group-${letter}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      } else {
        document.getElementById(`artist-group-${letter}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [groupedSections, renderCount]
  );

  const handlePlayArtist = useCallback(
    (artistTracks: Track[]) => {
      if (artistTracks.length > 0) {
        playTrack(artistTracks[0], artistTracks);
      }
    },
    [playTrack]
  );

  const artistCallbacks = useMemo(() => {
    const map = new Map<string, { onPlay: () => void; onNavigate: () => void }>();
    for (let i = 0; i < artistList.length; i++) {
      const [artistName, artistTracks] = artistList[i];
      map.set(artistName, {
        onPlay: () => handlePlayArtist(artistTracks),
        onNavigate: () => navigateToArtist(artistName),
      });
    }
    return map;
  }, [artistList, handlePlayArtist, navigateToArtist]);

  const showAlphaRail = viewMode === 'grouped' && sortKey === 'name' && groupedSections.length > 1;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <CollectionToolbar
        summary={`${artistList.length} artists`}
        sortOptions={ARTIST_SORT_OPTIONS}
        sortValue={sortKey}
        onSortChange={handleSortChange}
        viewMode={viewMode}
        onViewModeChange={handleToggleViewMode}
        viewModes={['grid', 'list', 'grouped']}
      />

      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        <div
          ref={scrollContainerRef}
          className={showAlphaRail ? 'overflow-y-auto flex-1 pr-7 custom-scrollbar' : 'overflow-y-auto flex-1 pr-1 custom-scrollbar'}
        >
          {viewMode === 'grid' && (
            <div className="grid gap-3 pb-6 grid-cols-[repeat(auto-fill,minmax(140px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(158px,1fr))] md:grid-cols-[repeat(auto-fill,minmax(172px,1fr))]">
              {visibleArtists.map(([artistName, artistTracks]) => {
                const cbs = artistCallbacks.get(artistName)!;
                return (
                  <ArtistCard
                    key={artistName}
                    artistName={artistName}
                    artistTracks={artistTracks}
                    meta={formatArtistMeta(artistTracks.length, getStat(artistName), sortKey)}
                    onPlay={cbs.onPlay}
                    onNavigate={cbs.onNavigate}
                  />
                );
              })}
            </div>
          )}

          {viewMode === 'list' && (
            <div className="flex flex-col gap-1 pb-6">
              {visibleArtists.map(([artistName, artistTracks]) => {
                const cbs = artistCallbacks.get(artistName)!;
                return (
                  <ArtistListRow
                    key={artistName}
                    artistName={artistName}
                    artistTracks={artistTracks}
                    meta={formatArtistMeta(artistTracks.length, getStat(artistName), sortKey)}
                    onPlay={cbs.onPlay}
                    onNavigate={cbs.onNavigate}
                  />
                );
              })}
            </div>
          )}

          {viewMode === 'grouped' && (
            <div className="flex flex-col gap-7 pb-8">
              {visibleGroupedSections.map((section) => (
                <section
                  key={section.label}
                  id={`artist-group-${section.label}`}
                  className="scroll-mt-2"
                >
                  <h3 className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-zinc-400 border-b border-white/[0.06] pb-1.5 mb-3">
                    <span>{section.label}</span>
                    <span className="text-[11px] font-normal text-zinc-500 tabular-nums">
                      {section.totalCount}
                    </span>
                  </h3>
                  <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(140px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(158px,1fr))] md:grid-cols-[repeat(auto-fill,minmax(172px,1fr))]">
                    {section.items.map(([artistName, artistTracks]) => {
                      const cbs = artistCallbacks.get(artistName)!;
                      return (
                        <ArtistCard
                          key={artistName}
                          artistName={artistName}
                          artistTracks={artistTracks}
                          meta={formatArtistMeta(artistTracks.length, getStat(artistName), sortKey)}
                          onPlay={cbs.onPlay}
                          onNavigate={cbs.onNavigate}
                        />
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {hasMore && (
            <div
              ref={sentinelRef}
              className="w-full h-12 flex items-center justify-center text-zinc-400 text-xs"
            >
              Loading more artists...
            </div>
          )}
        </div>

        {showAlphaRail && (
          <nav
            aria-label="Jump to letter"
            className="absolute right-0.5 top-1/2 -translate-y-1/2 flex flex-col items-center py-1 px-0.5 rounded-full bg-black/25 backdrop-blur-md border border-white/[0.06] z-10 select-none"
          >
            {ALPHA_RAIL.map((letter) => {
              const enabled = activeLetters.has(letter);
              return (
                <button
                  key={letter}
                  type="button"
                  disabled={!enabled}
                  onClick={() => handleJumpToLetter(letter)}
                  className={
                    enabled
                      ? 'w-4 h-[15px] text-[9px] font-semibold leading-none text-zinc-400 hover:text-white transition-colors cursor-pointer'
                      : 'w-4 h-[15px] text-[9px] font-medium leading-none text-zinc-700 cursor-default'
                  }
                >
                  {letter}
                </button>
              );
            })}
          </nav>
        )}
      </div>
    </div>
  );
};
