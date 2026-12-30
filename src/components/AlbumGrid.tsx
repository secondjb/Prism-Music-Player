import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track } from '../types/player';
import {
  CollectionToolbar,
  CollectionSortOption,
  CollectionViewMode,
} from './common/CollectionToolbar';
import { AlbumCard } from './albums/AlbumCard';
import { AlbumListRow } from './albums/AlbumListRow';
import { useListeningStats, type EntityListeningStat } from '../hooks/useListeningStats';

type AlbumSortKey = 'name' | 'songs' | 'year' | 'mostPlayed' | 'listeningTime' | 'recentlyPlayed';
type SortDirection = 'asc' | 'desc';

const NATURAL_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

const ALBUM_SORT_OPTIONS: CollectionSortOption[] = [
  { value: 'mostPlayed', label: 'Most Played' },
  { value: 'listeningTime', label: 'Most Listened' },
  { value: 'recentlyPlayed', label: 'Recently Played' },
  { value: 'year', label: 'Release Year' },
  { value: 'songs', label: 'Most Songs' },
  { value: 'name', label: 'Name' },
];

const VALID_SORT_KEYS = new Set<string>(ALBUM_SORT_OPTIONS.map((o) => o.value));
const ALPHA_RAIL = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '#',
];

const GRID_GAP = 12;
const HEADER_HEIGHT = 44;
const LIST_ROW_HEIGHT = 72;
const OVERSCAN_ROWS = 3;

function getDefaultSortDirection(key: AlbumSortKey): SortDirection {
  return key === 'name' ? 'asc' : 'desc';
}

function formatListeningDuration(totalMs: number): string {
  const totalMinutes = Math.round(totalMs / 60_000);
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)}m listened`;
  const hours = Math.floor(totalMinutes / 60);
  return `${hours}h listened`;
}

function formatAlbumMeta(
  trackCount: number,
  stat: EntityListeningStat | undefined,
  sortKey: AlbumSortKey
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

function getAlbumGroupLabel(
  albumName: string,
  albumTracks: Track[],
  stat: EntityListeningStat | undefined,
  sortKey: AlbumSortKey,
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
  if (sortKey === 'year') {
    const year = albumTracks[0]?.year;
    return year && year > 0 ? String(year) : 'Unknown Year';
  }
  if (sortKey === 'songs') {
    if (albumTracks.length >= 10) return 'Full Albums (10+)';
    if (albumTracks.length >= 3) return 'EPs & Collections (3–9)';
    return 'Singles (1–2)';
  }
  return getAlphaBucket(albumName);
}

const GROUP_ORDER: Partial<Record<AlbumSortKey, string[]>> = {
  mostPlayed: ['Heavy Rotation', 'Frequent', 'Occasional', 'Unplayed'],
  listeningTime: ['Heavy Rotation', 'Frequent', 'Occasional', 'Unplayed'],
  recentlyPlayed: ['Today', 'This Week', 'This Month', 'Earlier', 'Unplayed'],
  songs: ['Full Albums (10+)', 'EPs & Collections (3–9)', 'Singles (1–2)'],
  name: ALPHA_RAIL,
};

type VirtualAlbumRow =
  | { type: 'header'; key: string; label: string; count: number; top: number; height: number }
  | { type: 'items'; key: string; items: [string, Track[]][]; top: number; height: number };

function findRowIndexAtOffset(rows: VirtualAlbumRow[], offset: number): number {
  let lo = 0;
  let hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const row = rows[mid];
    if (row.top + row.height <= offset) {
      lo = mid + 1;
    } else if (row.top > offset) {
      hi = mid - 1;
    } else {
      return mid;
    }
  }
  return Math.max(0, Math.min(lo, rows.length - 1));
}

export interface AlbumGridProps {
  tracks: Track[];
}

export const AlbumGrid: React.FC<AlbumGridProps> = ({ tracks }) => {
  const navigateToAlbum = usePlayerStore((s) => s.navigateToAlbum);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const { albumStatsMap } = useListeningStats();

  const [sortKey, setSortKey] = useState<AlbumSortKey>(() => {
    const saved = localStorage.getItem('prism_album_sort_key');
    if (saved && VALID_SORT_KEYS.has(saved)) return saved as AlbumSortKey;
    return 'name';
  });

  const [sortDirection, setSortDirection] = useState<SortDirection>(() => {
    const saved = localStorage.getItem('prism_album_sort_dir');
    if (saved === 'asc' || saved === 'desc') return saved;
    const savedKey = localStorage.getItem('prism_album_sort_key');
    return getDefaultSortDirection(
      (savedKey && VALID_SORT_KEYS.has(savedKey) ? savedKey : 'name') as AlbumSortKey
    );
  });

  const [viewMode, setViewMode] = useState<CollectionViewMode>(() => {
    const saved = localStorage.getItem('prism_album_view_mode');
    if (saved === 'grid' || saved === 'list' || saved === 'grouped') return saved;
    return 'grid';
  });

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const [containerWidth, setContainerWidth] = useState(960);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [scrollTop, setScrollTop] = useState(0);

  const handleSortChange = useCallback(
    (value: string) => {
      const next = (VALID_SORT_KEYS.has(value) ? value : 'name') as AlbumSortKey;
      if (next === sortKey) {
        setSortDirection((prev) => {
          const toggled = prev === 'asc' ? 'desc' : 'asc';
          localStorage.setItem('prism_album_sort_dir', toggled);
          return toggled;
        });
      } else {
        const defaultDir = getDefaultSortDirection(next);
        setSortKey(next);
        setSortDirection(defaultDir);
        localStorage.setItem('prism_album_sort_key', next);
        localStorage.setItem('prism_album_sort_dir', defaultDir);
      }
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
      setScrollTop(0);
    },
    [sortKey]
  );

  const handleToggleViewMode = useCallback((mode: CollectionViewMode) => {
    setViewMode(mode);
    localStorage.setItem('prism_album_view_mode', mode);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    setScrollTop(0);
  }, []);

  // Measure scroll container with ResizeObserver
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateSize = () => {
      setContainerWidth(Math.max(320, el.clientWidth));
      setViewportHeight(Math.max(200, el.clientHeight));
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // rAF-batched scroll handler
  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const nextScrollTop = e.currentTarget.scrollTop;
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      setScrollTop(nextScrollTop);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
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

  const getStat = useCallback(
    (albumName: string): EntityListeningStat | undefined => {
      return albumStatsMap.get(albumName.trim().toLowerCase());
    },
    [albumStatsMap]
  );

  // Sort albums respecting sortDirection
  const albumList = useMemo(() => {
    const list = Array.from(albumMap.entries());
    const dirFactor = sortDirection === 'asc' ? 1 : -1;

    list.sort(([nameA, tracksA], [nameB, tracksB]) => {
      const statA = getStat(nameA);
      const statB = getStat(nameB);
      let cmp = 0;

      if (sortKey === 'mostPlayed') {
        cmp = ((statA?.plays ?? 0) - (statB?.plays ?? 0)) * dirFactor;
      } else if (sortKey === 'listeningTime') {
        cmp = ((statA?.totalMs ?? 0) - (statB?.totalMs ?? 0)) * dirFactor;
      } else if (sortKey === 'recentlyPlayed') {
        cmp = ((statA?.lastPlayedMs ?? 0) - (statB?.lastPlayedMs ?? 0)) * dirFactor;
      } else if (sortKey === 'songs') {
        cmp = (tracksA.length - tracksB.length) * dirFactor;
      } else if (sortKey === 'year') {
        const yearA = tracksA[0]?.year || 0;
        const yearB = tracksB[0]?.year || 0;
        cmp = (yearA - yearB) * dirFactor;
      } else {
        cmp = NATURAL_COLLATOR.compare(nameA, nameB) * dirFactor;
      }

      if (cmp === 0) {
        cmp = NATURAL_COLLATOR.compare(nameA, nameB);
      }
      return cmp;
    });

    return list;
  }, [albumMap, sortKey, sortDirection, getStat]);

  const groupedSections = useMemo(() => {
    if (viewMode !== 'grouped') return [];
    const nowMs = Date.now();
    const buckets = new Map<string, [string, Track[]][]>();

    for (let i = 0; i < albumList.length; i++) {
      const entry = albumList[i];
      const [albumName, albumTracks] = entry;
      const label = getAlbumGroupLabel(albumName, albumTracks, getStat(albumName), sortKey, nowMs);
      const list = buckets.get(label);
      if (list) list.push(entry);
      else buckets.set(label, [entry]);
    }

    const order = GROUP_ORDER[sortKey];
    if (order) {
      let sections = order
        .filter((label) => buckets.has(label))
        .map((label) => ({ label, items: buckets.get(label)! }));
      if (sortDirection === 'desc' && sortKey === 'name') {
        sections = [...sections].reverse();
      }
      return sections;
    }

    if (sortKey === 'year') {
      const dirFactor = sortDirection === 'asc' ? 1 : -1;
      return Array.from(buckets.entries())
        .sort(([a], [b]) => {
          if (a === 'Unknown Year') return 1;
          if (b === 'Unknown Year') return -1;
          return (Number(a) - Number(b)) * dirFactor;
        })
        .map(([label, items]) => ({ label, items }));
    }

    return Array.from(buckets.entries()).map(([label, items]) => ({ label, items }));
  }, [viewMode, albumList, sortKey, sortDirection, getStat]);

  // Compute responsive columns and deterministic row heights
  const columns = viewMode === 'list' ? 1 : Math.max(2, Math.floor((containerWidth + GRID_GAP) / 180));
  const cardWidth =
    viewMode === 'list'
      ? containerWidth
      : Math.max(130, (containerWidth - GRID_GAP * (columns - 1)) / columns);
  const gridRowHeight =
    viewMode === 'list'
      ? LIST_ROW_HEIGHT
      : Math.ceil(cardWidth + 74 + GRID_GAP);

  // Flatten into a single virtual row list with exact offsets
  const { virtualRows, totalHeight, sectionTopMap } = useMemo(() => {
    const rows: VirtualAlbumRow[] = [];
    const topMap = new Map<string, number>();
    let top = 0;

    if (viewMode === 'list') {
      for (let i = 0; i < albumList.length; i++) {
        const item = albumList[i];
        rows.push({
          type: 'items',
          key: item[0],
          items: [item],
          top,
          height: LIST_ROW_HEIGHT,
        });
        top += LIST_ROW_HEIGHT;
      }
    } else if (viewMode === 'grid') {
      for (let i = 0; i < albumList.length; i += columns) {
        const slice = albumList.slice(i, i + columns);
        rows.push({
          type: 'items',
          key: `row-${slice[0][0]}`,
          items: slice,
          top,
          height: gridRowHeight,
        });
        top += gridRowHeight;
      }
    } else {
      for (let s = 0; s < groupedSections.length; s++) {
        const section = groupedSections[s];
        topMap.set(section.label, top);
        rows.push({
          type: 'header',
          key: `header-${section.label}`,
          label: section.label,
          count: section.items.length,
          top,
          height: HEADER_HEIGHT,
        });
        top += HEADER_HEIGHT;

        for (let i = 0; i < section.items.length; i += columns) {
          const slice = section.items.slice(i, i + columns);
          rows.push({
            type: 'items',
            key: `grp-${section.label}-${slice[0][0]}`,
            items: slice,
            top,
            height: gridRowHeight,
          });
          top += gridRowHeight;
        }
        top += 12;
      }
    }

    return {
      virtualRows: rows,
      totalHeight: top + 24,
      sectionTopMap: topMap,
    };
  }, [viewMode, albumList, groupedSections, columns, gridRowHeight]);

  // Visible window with overscan
  const { startIndex, endIndex } = useMemo(() => {
    if (virtualRows.length === 0) return { startIndex: 0, endIndex: -1 };
    const first = findRowIndexAtOffset(virtualRows, scrollTop);
    const last = findRowIndexAtOffset(virtualRows, scrollTop + viewportHeight);
    return {
      startIndex: Math.max(0, first - OVERSCAN_ROWS),
      endIndex: Math.min(virtualRows.length - 1, last + OVERSCAN_ROWS),
    };
  }, [virtualRows, scrollTop, viewportHeight]);

  const activeLetters = useMemo(() => {
    return new Set(groupedSections.map((s) => s.label));
  }, [groupedSections]);

  const handleJumpToLetter = useCallback(
    (letter: string) => {
      const targetTop = sectionTopMap.get(letter);
      if (targetTop === undefined || !scrollContainerRef.current) return;
      scrollContainerRef.current.scrollTop = targetTop;
      setScrollTop(targetTop);
    },
    [sectionTopMap]
  );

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

  const showAlphaRail = viewMode === 'grouped' && sortKey === 'name' && groupedSections.length > 1;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <CollectionToolbar
        summary={`${albumList.length} albums`}
        sortOptions={ALBUM_SORT_OPTIONS}
        sortValue={sortKey}
        sortDirection={sortDirection}
        onSortChange={handleSortChange}
        viewMode={viewMode}
        onViewModeChange={handleToggleViewMode}
        viewModes={['grid', 'list', 'grouped']}
      />

      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className={showAlphaRail ? 'overflow-y-auto flex-1 pr-7 custom-scrollbar' : 'overflow-y-auto flex-1 pr-1 custom-scrollbar'}
        >
          <div className="relative w-full" style={{ height: `${totalHeight}px` }}>
            {endIndex >= startIndex &&
              virtualRows.slice(startIndex, endIndex + 1).map((row) => {
                if (row.type === 'header') {
                  return (
                    <div
                      key={row.key}
                      style={{ top: `${row.top}px`, height: `${row.height}px` }}
                      className="absolute left-0 right-0 flex items-end pb-2"
                    >
                      <h3 className="w-full flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-zinc-400 border-b border-white/[0.06] pb-1.5">
                        <span>{row.label}</span>
                        <span className="text-[11px] font-normal text-zinc-500 tabular-nums">
                          {row.count}
                        </span>
                      </h3>
                    </div>
                  );
                }

                if (viewMode === 'list') {
                  const [albumName, albumTracks] = row.items[0];
                  const cbs = albumCallbacks.get(albumName)!;
                  return (
                    <div
                      key={row.key}
                      style={{ top: `${row.top}px`, height: `${row.height}px` }}
                      className="absolute left-0 right-0 flex items-center"
                    >
                      <AlbumListRow
                        albumName={albumName}
                        albumTracks={albumTracks}
                        artist={albumTracks[0]?.artist || 'Unknown Artist'}
                        meta={formatAlbumMeta(albumTracks.length, getStat(albumName), sortKey)}
                        onPlay={cbs.onPlay}
                        onNavigate={cbs.onNavigate}
                      />
                    </div>
                  );
                }

                return (
                  <div
                    key={row.key}
                    style={{
                      top: `${row.top}px`,
                      gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                      gap: `${GRID_GAP}px`,
                    }}
                    className="absolute left-0 right-0 grid"
                  >
                    {row.items.map(([albumName, albumTracks]) => {
                      const cbs = albumCallbacks.get(albumName)!;
                      return (
                        <AlbumCard
                          key={albumName}
                          albumName={albumName}
                          albumTracks={albumTracks}
                          artist={albumTracks[0]?.artist || 'Unknown Artist'}
                          meta={formatAlbumMeta(albumTracks.length, getStat(albumName), sortKey)}
                          onPlay={cbs.onPlay}
                          onNavigate={cbs.onNavigate}
                        />
                      );
                    })}
                  </div>
                );
              })}
          </div>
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
