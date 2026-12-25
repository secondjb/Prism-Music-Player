import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track } from '../types/player';
import { ViewHeaderControls, SortOption } from './common/ViewHeaderControls';
import { ArtistCard } from './artists/ArtistCard';
import { ArtistListRow } from './artists/ArtistListRow';
import { getTrackArtists, normalizeArtistKey } from '../utils/artistParser';

type ArtistSortKey = 'alphabetical' | 'songs' | 'release_date';

const NATURAL_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

const ARTIST_SORT_OPTIONS: SortOption<ArtistSortKey>[] = [
  { id: 'alphabetical', label: 'Alphabetical', defaultDir: 'asc' },
  { id: 'songs', label: 'Most Songs', defaultDir: 'desc' },
  { id: 'release_date', label: 'Release Date', defaultDir: 'desc' },
];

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

  const [sortKey, setSortKey] = useState<ArtistSortKey>(() => {
    return (localStorage.getItem('prism_artist_sort_key') as ArtistSortKey) || 'alphabetical';
  });
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(() => {
    return (localStorage.getItem('prism_artist_sort_dir') as 'asc' | 'desc') || 'asc';
  });

  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    return (localStorage.getItem('prism_artist_view_mode') as 'grid' | 'list') || 'grid';
  });

  const [renderCount, setRenderCount] = useState(40);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const handleSortChange = useCallback((key: ArtistSortKey, dir: 'asc' | 'desc') => {
    setSortKey(key);
    setSortDir(dir);
    localStorage.setItem('prism_artist_sort_key', key);
    localStorage.setItem('prism_artist_sort_dir', dir);
  }, []);

  const handleToggleViewMode = useCallback((mode: 'grid' | 'list') => {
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

  // Sort artists
  const artistList = useMemo(() => {
    const list = Array.from(artistMap.entries());

    list.sort(([nameA, tracksA], [nameB, tracksB]) => {
      let cmp = 0;
      if (sortKey === 'alphabetical') {
        cmp = NATURAL_COLLATOR.compare(nameA, nameB);
      } else if (sortKey === 'songs') {
        cmp = tracksA.length - tracksB.length;
      } else if (sortKey === 'release_date') {
        const yearA = tracksA[0]?.year || 0;
        const yearB = tracksB[0]?.year || 0;
        cmp = yearA - yearB;
      }

      if (cmp === 0) {
        cmp = NATURAL_COLLATOR.compare(nameA, nameB);
      }

      return sortDir === 'asc' ? cmp : -cmp;
    });

    return list;
  }, [artistMap, sortKey, sortDir]);

  const hasMore = renderCount < artistList.length;

  // Infinite scroll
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

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <ViewHeaderControls
        sortOptions={ARTIST_SORT_OPTIONS}
        sortKey={sortKey}
        sortDir={sortDir}
        onSortChange={handleSortChange}
        viewMode={viewMode}
        onViewModeChange={handleToggleViewMode}
        title="Artists"
        countLabel={`${artistList.length} artists`}
      />

      <div className="overflow-y-auto flex-1 pr-1 custom-scrollbar">
        {viewMode === 'grid' ? (
          <div className="grid gap-5 pb-6 grid-cols-[repeat(auto-fill,minmax(140px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] md:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]">
            {visibleArtists.map(([artistName, artistTracks]) => {
              const cbs = artistCallbacks.get(artistName)!;
              return (
                <ArtistCard
                  key={artistName}
                  artistName={artistName}
                  artistTracks={artistTracks}
                  onPlay={cbs.onPlay}
                  onNavigate={cbs.onNavigate}
                />
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-1 pb-6">
            {visibleArtists.map(([artistName, artistTracks]) => {
              const cbs = artistCallbacks.get(artistName)!;
              return (
                <ArtistListRow
                  key={artistName}
                  artistName={artistName}
                  artistTracks={artistTracks}
                  onPlay={cbs.onPlay}
                  onNavigate={cbs.onNavigate}
                />
              );
            })}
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
    </div>
  );
};
