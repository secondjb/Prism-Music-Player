import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { Music, User, Disc, Play, ChevronDown, ChevronUp } from 'lucide-react';
import { TopItem, formatDuration } from '../../utils/statsAggregation';
import { Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { useArtistImage } from '../../utils/artistImageFetcher';
import { getTrackArtists, normalizeArtistKey } from '../../utils/artistParser';
import { usePlayerStore } from '../../store/usePlayerStore';
import { observeVisibility } from '../../utils/sharedIntersectionObserver';
import { TrackContextMenu, TrackContextMenuState } from '../common/TrackContextMenu';
import { Button, ToggleGroup, ToggleGroupItem, Tooltip } from '../ui';
import { cn } from '../../utils/cn';

export interface StatsLeaderboardsProps {
  topSongs: TopItem[];
  topArtists: TopItem[];
  topAlbums?: TopItem[];
  leaderboardMetric: 'time' | 'plays';
  onMetricChange: (m: 'time' | 'plays') => void;
  themeColors: { stop1: string; stop2?: string; stop3?: string };
  libraryTracks?: Track[];
}

type LeaderboardCategory = 'all' | 'tracks' | 'artists' | 'albums';

interface LeaderboardItemRowProps {
  type: 'track' | 'artist' | 'album';
  item: TopItem;
  rank: number;
  matchedTrack?: Track;
  leaderboardMetric: 'time' | 'plays';
  onItemClick: (item: TopItem) => void;
  onItemContextMenu?: (e: React.MouseEvent, track: Track) => void;
}

const LeaderboardItemRow: React.FC<LeaderboardItemRowProps> = React.memo(({
  type,
  item,
  rank,
  matchedTrack,
  leaderboardMetric,
  onItemClick,
  onItemContextMenu,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  // Lazy-list virtualization: only decode artwork when scrolled near the viewport
  useEffect(() => {
    if (!rowRef.current) return;
    return observeVisibility(rowRef.current, () => setIsVisible(true));
  }, []);

  const handleClick = useCallback(() => {
    onItemClick(item);
  }, [onItemClick, item]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (type === 'track' && matchedTrack && onItemContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        onItemContextMenu(e, matchedTrack);
      }
    },
    [type, matchedTrack, onItemContextMenu]
  );

  const trackArt = useTrackArt(
    isVisible && type !== 'artist' ? (matchedTrack ?? null) : null,
    { thumbnail: true, maxSize: 96 }
  );
  const { imageUrl: artistArt } = useArtistImage(
    isVisible && type === 'artist' ? item.name : null,
    isVisible && type === 'artist' ? (matchedTrack ?? null) : null,
    { maxSize: 96 }
  );
  const art = type === 'artist' ? artistArt : trackArt;

  const rankClassName = useMemo(() => {
    if (rank === 1) {
      return 'bg-yellow-500/16 border border-yellow-500/55 text-yellow-400 shadow-[0_0_10px_rgba(234,179,8,0.25)]';
    }
    if (rank === 2) {
      return 'bg-white/8 border border-white/22 text-zinc-100';
    }
    if (rank === 3) {
      return 'bg-amber-600/15 border border-amber-600/35 text-amber-400';
    }
    return 'bg-transparent border border-transparent text-white/45';
  }, [rank]);

  const subtitle = useMemo(() => {
    if (type === 'track') {
      return item.artist || 'Unknown Artist';
    }
    if (type === 'album') {
      return item.artist || 'Unknown Artist';
    }
    return 'Artist';
  }, [type, item.artist]);

  const tooltipText = type === 'track'
    ? `${item.name} — ${item.artist || 'Unknown Artist'}${matchedTrack ? ' • Click to play • Right-click for options' : ''}`
    : type === 'artist'
    ? `${item.name} • Click to view artist`
    : `${item.name} — ${item.artist || 'Unknown Artist'} • Click to view album`;

  return (
    <Tooltip title={tooltipText} delay={400} side="top">
      <div
        ref={rowRef}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        className="group flex items-center justify-between min-h-[52px] py-[7px] px-2.5 rounded-[10px] bg-white/3 border border-transparent cursor-pointer w-full box-border overflow-hidden transition-all duration-150 hover:bg-white/7 hover:border-white/8"
      >
        {/* Left Stack: Rank + Thumbnail + Title/Artist */}
        <div className="flex items-center min-w-0 flex-1 mr-3 overflow-hidden">
          {/* Centered Rank Medal Badge */}
          <div
            className={cn(
              'w-6 h-6 rounded-md flex items-center justify-center shrink-0 text-[11px] font-extrabold font-mono mr-2.5',
              rankClassName
            )}
          >
            {rank}
          </div>

          {/* Centered Media Thumbnail */}
          <div
            className={cn(
              'relative w-[38px] h-[38px] overflow-hidden bg-white/5 border border-white/10 flex items-center justify-center shrink-0 mr-2.5',
              type === 'artist' ? 'rounded-full' : 'rounded-lg'
            )}
          >
            {art ? (
              <img
                src={art}
                alt={item.name}
                className="w-full h-full object-cover"
                loading="lazy"
              />
            ) : type === 'artist' ? (
              <User size={18} className="text-zinc-500" />
            ) : type === 'album' ? (
              <Disc size={18} className="text-zinc-500" />
            ) : (
              <Music size={18} className="text-zinc-500" />
            )}

            {/* Hover Play cue for playable tracks */}
            {type === 'track' && matchedTrack && (
              <div className="absolute inset-0 bg-black/55 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150 text-white">
                <Play size={14} fill="#ffffff" />
              </div>
            )}
          </div>

          {/* Centered 2-Line Text Content with strict Ellipsis truncation */}
          <div className="min-w-0 flex-1 overflow-hidden flex flex-col justify-center">
            <div className="min-w-0 max-w-full sm:max-w-[min(100%,280px)] md:max-w-[min(100%,340px)] lg:max-w-[min(100%,420px)] overflow-hidden">
              <span className="text-[13px] font-semibold text-white leading-tight overflow-hidden text-ellipsis whitespace-nowrap w-full block">
                {item.name}
              </span>
            </div>

            <div className="min-w-0 max-w-full sm:max-w-[min(100%,220px)] md:max-w-[min(100%,260px)] lg:max-w-[min(100%,300px)] overflow-hidden mt-0.5">
              <span className="text-zinc-400 text-[11px] leading-tight overflow-hidden text-ellipsis whitespace-nowrap w-full block">
                {subtitle}
              </span>
            </div>
          </div>
        </div>

        {/* Right Stacked Stat Pill */}
        <div className="flex flex-col items-end justify-center min-w-[68px] px-2 py-1 rounded-lg bg-white/4 border border-white/6 shrink-0">
          <span className="font-mono text-[11px] font-bold text-white leading-tight whitespace-nowrap">
            {leaderboardMetric === 'time' ? formatDuration(item.listened_ms) : `${item.count} plays`}
          </span>

          <span className="font-mono text-[10px] font-medium text-zinc-400 leading-tight mt-0.5 whitespace-nowrap">
            {leaderboardMetric === 'time' ? `${item.count} plays` : formatDuration(item.listened_ms)}
          </span>
        </div>
      </div>
    </Tooltip>
  );
});

export const StatsLeaderboards: React.FC<StatsLeaderboardsProps> = ({
  topSongs,
  topArtists,
  topAlbums = [],
  leaderboardMetric,
  onMetricChange,
  themeColors,
  libraryTracks = [],
}) => {
  const [activeCategory, setActiveCategory] = useState<LeaderboardCategory>('all');
  const [visibleCount, setVisibleCount] = useState<number>(5);
  const [contextMenu, setContextMenu] = useState<TrackContextMenuState | null>(null);

  const leaderboardsRootRef = useRef<HTMLDivElement>(null);

  const navigateToArtist = usePlayerStore((s) => s.navigateToArtist);
  const navigateToAlbum = usePlayerStore((s) => s.navigateToAlbum);
  const setQueue = usePlayerStore((s) => s.setQueue);
  const playIndex = usePlayerStore((s) => s.playIndex);

  const lookupMaps = useMemo(() => {
    const bySong = new Map<string, Track>();
    const byArtist = new Map<string, Track>();
    const byAlbum = new Map<string, Track>();

    for (let i = 0; i < libraryTracks.length; i++) {
      const t = libraryTracks[i];
      if (t.title) {
        const songKey = `${t.title.toLowerCase()}::${(t.artist || '').toLowerCase()}`;
        if (!bySong.has(songKey)) bySong.set(songKey, t);
      }
      for (const individualArtist of getTrackArtists(t)) {
        const k = normalizeArtistKey(individualArtist);
        if (k && !byArtist.has(k)) {
          byArtist.set(k, t);
        }
      }
      if (t.album && !byAlbum.has(t.album.toLowerCase())) {
        byAlbum.set(t.album.toLowerCase(), t);
      }
    }
    return { bySong, byArtist, byAlbum };
  }, [libraryTracks]);

  const maxAvailable = useMemo(() => {
    if (activeCategory === 'tracks') return topSongs.length;
    if (activeCategory === 'artists') return topArtists.length;
    if (activeCategory === 'albums') return topAlbums.length;
    return Math.max(topSongs.length, topArtists.length, topAlbums.length);
  }, [activeCategory, topSongs.length, topArtists.length, topAlbums.length]);

  const handleShowMoreAll = useCallback(() => {
    setVisibleCount((prev) => prev + 5);
  }, []);

  const handleCollapseAll = useCallback(() => {
    setVisibleCount(5);
    leaderboardsRootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const handleTrackClick = useCallback(
    (item: TopItem) => {
      const songKey = `${item.name.toLowerCase()}::${(item.artist || '').toLowerCase()}`;
      const matched = lookupMaps.bySong.get(songKey);
      if (matched) {
        setQueue([matched]);
        playIndex(0);
      }
    },
    [lookupMaps.bySong, setQueue, playIndex]
  );

  const handleTrackContextMenu = useCallback((e: React.MouseEvent, track: Track) => {
    setContextMenu({ x: e.clientX, y: e.clientY, track });
  }, []);

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const handleArtistClick = useCallback(
    (item: TopItem) => {
      navigateToArtist(item.name);
    },
    [navigateToArtist]
  );

  const handleAlbumClick = useCallback(
    (item: TopItem) => {
      navigateToAlbum(item.name);
    },
    [navigateToAlbum]
  );

  const renderCategoryCard = (
    catKey: 'tracks' | 'artists' | 'albums',
    title: string,
    IconComponent: React.ComponentType<{ size: number; className?: string }>,
    items: TopItem[],
    onItemClick: (item: TopItem) => void
  ) => {
    const visibleItems = items.slice(0, visibleCount);

    return (
      <div className="rounded-2xl p-4 border border-white/8 bg-[rgba(22,22,28,0.5)] backdrop-blur-2xl flex flex-col gap-3 w-full min-w-0 box-border">
        {/* Card Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div
              className="w-7 h-7 rounded-lg flex items-center justify-center"
              style={{
                backgroundColor: `color-mix(in srgb, ${themeColors.stop1} 10%, transparent)`,
                color: themeColors.stop1,
              }}
            >
              <IconComponent size={15} />
            </div>
            <span className="text-xs font-bold text-white uppercase tracking-wider">
              {title}
            </span>
          </div>

          <span className="text-zinc-400 text-[11px] font-mono">
            {items.length > 0 ? `${items.length} total` : 'None'}
          </span>
        </div>

        {/* Natural-flowing list */}
        <div className="flex flex-col gap-1.5 w-full overflow-visible">
          {visibleItems.length === 0 ? (
            <div className="py-12 text-center text-zinc-400">
              <span className="text-xs">No plays logged in this time range</span>
            </div>
          ) : (
            visibleItems.map((item, idx) => {
              let matched: Track | undefined;
              if (catKey === 'tracks') {
                const key = `${item.name.toLowerCase()}::${(item.artist || '').toLowerCase()}`;
                matched = lookupMaps.bySong.get(key);
              } else if (catKey === 'artists') {
                matched = lookupMaps.byArtist.get(item.name.toLowerCase());
              } else {
                matched = lookupMaps.byAlbum.get(item.name.toLowerCase());
              }

              return (
                <LeaderboardItemRow
                  key={`${item.name}-${item.artist || ''}-${idx}`}
                  type={catKey === 'tracks' ? 'track' : catKey === 'artists' ? 'artist' : 'album'}
                  item={item}
                  rank={idx + 1}
                  matchedTrack={matched}
                  leaderboardMetric={leaderboardMetric}
                  onItemClick={onItemClick}
                  onItemContextMenu={catKey === 'tracks' ? handleTrackContextMenu : undefined}
                />
              );
            })
          )}
        </div>
      </div>
    );
  };

  return (
    <div ref={leaderboardsRootRef} className="flex flex-col gap-4">
      {/* Top Header Toolbar: Category Tabs + Time/Plays Metric Toggle */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="text-xs font-bold text-zinc-400 uppercase tracking-wider">
            Leaderboards
          </span>

          {/* Category Filter Tabs */}
          <ToggleGroup
            size="sm"
            value={activeCategory}
            exclusive
            onValueChange={(val) => {
              if (val) setActiveCategory(val as LeaderboardCategory);
            }}
            className="bg-white/4 border-white/8 rounded-[10px] p-0.5"
          >
            <ToggleGroupItem value="all" className="text-[11px] font-semibold">All</ToggleGroupItem>
            <ToggleGroupItem value="tracks" className="text-[11px] font-semibold">Tracks</ToggleGroupItem>
            <ToggleGroupItem value="artists" className="text-[11px] font-semibold">Artists</ToggleGroupItem>
            <ToggleGroupItem value="albums" className="text-[11px] font-semibold">Albums</ToggleGroupItem>
          </ToggleGroup>
        </div>

        {/* Time / Plays Metric Selector */}
        <ToggleGroup
          size="sm"
          value={leaderboardMetric}
          exclusive
          onValueChange={(val) => {
            if (val) onMetricChange(val as 'time' | 'plays');
          }}
          className="bg-white/4 border-white/8 rounded-[10px] p-0.5"
        >
          <ToggleGroupItem value="time" className="text-[11px] font-semibold">Time</ToggleGroupItem>
          <ToggleGroupItem value="plays" className="text-[11px] font-semibold">Plays</ToggleGroupItem>
        </ToggleGroup>
      </div>

      {/* Grid Layout of Leaderboard Categories */}
      <div
        className={cn(
          'grid gap-4 w-full',
          activeCategory === 'all'
            ? 'grid-cols-1 md:grid-cols-3'
            : 'grid-cols-1'
        )}
      >
        {(activeCategory === 'all' || activeCategory === 'tracks') &&
          renderCategoryCard('tracks', 'Top Tracks', Music, topSongs, handleTrackClick)}

        {(activeCategory === 'all' || activeCategory === 'artists') &&
          renderCategoryCard('artists', 'Top Artists', User, topArtists, handleArtistClick)}

        {(activeCategory === 'all' || activeCategory === 'albums') &&
          renderCategoryCard('albums', 'Top Albums', Disc, topAlbums, handleAlbumClick)}
      </div>

      {/* Consolidated Master Pagination Controls */}
      {maxAvailable > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between p-3.5 rounded-2xl bg-[rgba(22,22,28,0.5)] backdrop-blur-2xl border border-white/8 gap-3 w-full box-border">
          <div className="flex items-baseline gap-2">
            <span className="font-semibold text-white text-xs leading-snug">
              {`Showing Top ${Math.min(visibleCount, maxAvailable)} across ${
                activeCategory === 'all' ? 'all categories' : activeCategory
              }`}
            </span>
            <span className="text-zinc-400 text-[11px] font-mono leading-snug">
              {`(${maxAvailable} total logged)`}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            {visibleCount < maxAvailable && (
              <Button
                size="sm"
                variant="primary"
                onClick={handleShowMoreAll}
                endIcon={<ChevronDown size={14} />}
                className="text-[11px] font-semibold px-4 py-1.5 h-auto rounded-lg"
              >
                Show More (+5)
              </Button>
            )}

            {visibleCount > 5 && (
              <Button
                size="sm"
                variant="outline"
                onClick={handleCollapseAll}
                endIcon={<ChevronUp size={14} />}
                className="border-white/15 text-white text-[11px] font-semibold px-4 py-1.5 h-auto rounded-lg hover:bg-white/8 hover:border-white/25"
              >
                Collapse to Top 5
              </Button>
            )}
          </div>
        </div>
      )}

      <TrackContextMenu menu={contextMenu} onClose={handleCloseContextMenu} />
    </div>
  );
};
