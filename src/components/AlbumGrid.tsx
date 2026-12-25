import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track } from '../types/player';
import { ViewHeaderControls, SortOption } from './common/ViewHeaderControls';
import { AlbumCard } from './albums/AlbumCard';
import { AlbumListRow } from './albums/AlbumListRow';

type AlbumSortKey = 'alphabetical' | 'songs' | 'release_date';

const NATURAL_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

const ALBUM_SORT_OPTIONS: SortOption<AlbumSortKey>[] = [
  { id: 'alphabetical', label: 'Alphabetical', defaultDir: 'asc' },
  { id: 'songs', label: 'Most Songs', defaultDir: 'desc' },
  { id: 'release_date', label: 'Release Date', defaultDir: 'desc' },
];

export interface AlbumGridProps {
  tracks: Track[];
}

export const AlbumGrid: React.FC<AlbumGridProps> = ({ tracks }) => {
  const navigateToAlbum = usePlayerStore((s) => s.navigateToAlbum);
  const playTrack = usePlayerStore((s) => s.playTrack);

  const [sortKey, setSortKey] = useState<AlbumSortKey>(() => {
    return (localStorage.getItem('prism_album_sort_key') as AlbumSortKey) || 'alphabetical';
  });
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(() => {
    return (localStorage.getItem('prism_album_sort_dir') as 'asc' | 'desc') || 'asc';
  });

  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    return (localStorage.getItem('prism_album_view_mode') as 'grid' | 'list') || 'grid';
  });

  const [renderCount, setRenderCount] = useState(40);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const handleSortChange = useCallback((key: AlbumSortKey, dir: 'asc' | 'desc') => {
    setSortKey(key);
    setSortDir(dir);
    localStorage.setItem('prism_album_sort_key', key);
    localStorage.setItem('prism_album_sort_dir', dir);
  }, []);

  const handleToggleViewMode = useCallback((mode: 'grid' | 'list') => {
    setViewMode(mode);
    localStorage.setItem('prism_album_view_mode', mode);
  }, []);

  // Group tracks by album
  const albumMap = useMemo(() => {
    const map = new Map<string, Track[]>();
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      const name = track.album || 'Unknown Album';
      const existing = map.get(name);
      if (existing) {
        existing.push(track);
      } else {
        map.set(name, [track]);
      }
    }
    return map;
  }, [tracks]);

  // Sort albums
  const albumList = useMemo(() => {
    const list = Array.from(albumMap.entries());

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
  }, [albumMap, sortKey, sortDir]);

  const hasMore = renderCount < albumList.length;

  // Infinite scroll
  useEffect(() => {
    setRenderCount(40);
  }, [albumList]);

  useEffect(() => {
    if (!hasMore) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setRenderCount((prev) => Math.min(prev + 40, albumList.length));
        }
      },
      { rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [albumList.length, hasMore]);

  const visibleAlbums = useMemo(() => {
    return albumList.slice(0, renderCount);
  }, [albumList, renderCount]);

  const handlePlayAlbum = useCallback(
    (albumTracks: Track[]) => {
      if (albumTracks.length > 0) {
        playTrack(albumTracks[0], albumTracks);
      }
    },
    [playTrack]
  );

  const albumCallbacks = useMemo(() => {
    const map = new Map<string, { onPlay: () => void; onNavigate: () => void }>();
    for (let i = 0; i < albumList.length; i++) {
      const [albumName, albumTracks] = albumList[i];
      map.set(albumName, {
        onPlay: () => handlePlayAlbum(albumTracks),
        onNavigate: () => navigateToAlbum(albumName),
      });
    }
    return map;
  }, [albumList, handlePlayAlbum, navigateToAlbum]);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <ViewHeaderControls
        sortOptions={ALBUM_SORT_OPTIONS}
        sortKey={sortKey}
        sortDir={sortDir}
        onSortChange={handleSortChange}
        viewMode={viewMode}
        onViewModeChange={handleToggleViewMode}
        title="Albums"
        countLabel={`${albumList.length} albums`}
      />

      <div className="overflow-y-auto flex-1 pr-1 custom-scrollbar">
        {viewMode === 'grid' ? (
          <div className="grid gap-5 pb-6 grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(170px,1fr))] md:grid-cols-[repeat(auto-fill,minmax(190px,1fr))]">
            {visibleAlbums.map(([albumName, albumTracks]) => {
              const cbs = albumCallbacks.get(albumName)!;
              return (
                <AlbumCard
                  key={albumName}
                  albumName={albumName}
                  albumTracks={albumTracks}
                  artist={albumTracks[0]?.artist || 'Unknown Artist'}
                  onPlay={cbs.onPlay}
                  onNavigate={cbs.onNavigate}
                />
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-1 pb-6">
            {visibleAlbums.map(([albumName, albumTracks]) => {
              const cbs = albumCallbacks.get(albumName)!;
              return (
                <AlbumListRow
                  key={albumName}
                  albumName={albumName}
                  albumTracks={albumTracks}
                  artist={albumTracks[0]?.artist || 'Unknown Artist'}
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
            Loading more albums...
          </div>
        )}
      </div>
    </div>
  );
};
