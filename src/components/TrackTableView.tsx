import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Play,
  Pause,
  Heart,
  ListPlus,
  ListEnd,
  PlusCircle,
  MoreVertical,
  Info,
  SlidersHorizontal,
  Music,
  Clock,
  ChevronUp,
  ChevronDown,
  Check,
  Plus,
  Link2,
  Unlink,
  X,
  ArrowUpDown,
  ArrowDown,
  ArrowUp,
  Volume2,
} from 'lucide-react';

import { Track } from '../types/player';
import { useShallow } from 'zustand/react/shallow';
import { usePlayerStore, TrackColumnId, GridSortState } from '../store/usePlayerStore';
import { getTrackArtists, normalizeArtistKey, type ArtistSplitOptions } from '../utils/artistParser';
import { getCachedTrackThumb, loadTrackThumb } from '../utils/useTrackArt';
import {
  useTrackTableState,
  calculateColumnWidths,
  enforceBrickWallResize,
  DENSITY_ROW_HEIGHTS,
  DEFAULT_COLUMN_WIDTHS,
  ACTION_DENSITY_CONFIG,
  ORDER_DENSITY_CONFIG,
  DEFAULT_COLUMN_ORDER,
  LOCKED_COLUMN_IDS,
  COLUMN_LABELS,
} from '../hooks/useTrackTableState';
import { ColumnConfigModal } from './ColumnConfigModal';
import { CreatePlaylistModal } from './CreatePlaylistModal';

// Localized error boundary for the TrackTableView component
class GridErrorBoundary extends React.Component<
  { children: React.ReactNode; onReset?: () => void },
  { hasError: boolean; error: Error | null }
> {
  state: { hasError: boolean; error: Error | null } = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('GridErrorBoundary caught error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center glass-card rounded-2xl border border-white/10 m-4 select-none">
          <div className="w-12 h-12 rounded-xl bg-red-500/20 text-red-400 flex items-center justify-center mb-3 text-xl">
            ⚠️
          </div>
          <h3 className="text-base font-semibold text-white mb-1">Track Grid Display Notice</h3>
          <p className="text-xs text-zinc-400 max-w-md font-mono bg-zinc-900/80 p-3 rounded-lg border border-white/5 text-left overflow-auto max-h-32 mb-4">
            {this.state.error?.message || String(this.state.error)}
          </p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, error: null });
              this.props.onReset?.();
            }}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-xl transition-all cursor-pointer"
          >
            Reload Grid View
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface TrackTableViewProps {
  tracks: Track[];
  playlistId?: string;
  onRemoveFromPlaylist?: (trackId: string) => void;
  hideControls?: boolean;
  autoHeight?: boolean;
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const lastScrollTopMap = new Map<string, number>();

const OVERSCAN_ROWS = 8;

const SORT_OPTIONS: { id: string; label: string; prop: string; defaultOrder: 'asc' | 'desc' }[] = [
  { id: 'title', label: 'Title', prop: 'title', defaultOrder: 'asc' },
  { id: 'order', label: 'Recently added', prop: 'order', defaultOrder: 'desc' },
  { id: 'artist', label: 'Artist', prop: 'artist', defaultOrder: 'asc' },
  { id: 'album', label: 'Album', prop: 'album', defaultOrder: 'asc' },
];

const NON_RESIZABLE_COLS: Set<TrackColumnId> = new Set([
  'order',
  'art',
  'favorite',
  'playNext',
  'addToQueue',
  'addToPlaylist',
  'actions',
]);

const ACTION_ICON_COLS: Set<TrackColumnId> = new Set([
  'art',
  'favorite',
  'playNext',
  'addToQueue',
  'addToPlaylist',
  'actions',
]);

const ART_SIZE_CLASSES: Record<string, string> = {
  compact: 'w-[26px] h-[26px] rounded',
  normal: 'w-10 h-10 rounded-md',
  large: 'w-12 h-12 rounded-md',
  'extra-large': 'w-14 h-14 rounded-lg',
  huge: 'w-20 h-20 rounded-xl',
  massive: 'w-24 h-24 rounded-2xl',
};

const ART_ICON_CLASSES: Record<string, string> = {
  compact: 'w-3 h-3',
  normal: 'w-4 h-4',
  large: 'w-5 h-5',
  'extra-large': 'w-6 h-6',
  huge: 'w-8 h-8',
  massive: 'w-10 h-10',
};

const formatDuration = (secs: number) => {
  if (!secs || isNaN(secs)) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
};

let cachedLikedIdsRef: string[] | null = null;
let cachedLikedIdsSet = new Set<string>();
function getLikedTrackIdSet(likedTrackIds: string[]): Set<string> {
  if (cachedLikedIdsRef !== likedTrackIds) {
    cachedLikedIdsRef = likedTrackIds;
    cachedLikedIdsSet = new Set(likedTrackIds);
  }
  return cachedLikedIdsSet;
}

let cachedLinkedTracksRef: Record<string, string[]> | null = null;
let cachedLinkedTracksSet = new Set<string>();
function getLinkedTrackIdSet(linkedTracks: Record<string, string[]>): Set<string> {
  if (cachedLinkedTracksRef !== linkedTracks) {
    cachedLinkedTracksRef = linkedTracks;
    const next = new Set<string>();
    for (const [srcId, targets] of Object.entries(linkedTracks)) {
      if (targets && targets.length > 0) {
        next.add(srcId);
        for (let i = 0; i < targets.length; i++) {
          next.add(targets[i]);
        }
      }
    }
    cachedLinkedTracksSet = next;
  }
  return cachedLinkedTracksSet;
}

const handleTrackDragStart = (e: React.DragEvent, track: Track) => {
  if (!track || !track.id) return;
  const store = usePlayerStore.getState();
  const selectedTrackIds = store.selectedTrackIds || [];
  const isMulti = selectedTrackIds.includes(track.id) && selectedTrackIds.length > 1;
  const idsToDrag = isMulti ? selectedTrackIds : [track.id];

  e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'tracks', ids: idsToDrag }));
  e.dataTransfer.effectAllowed = 'copy';

  const ghost = document.createElement('div');
  ghost.style.position = 'absolute';
  ghost.style.top = '-9999px';
  ghost.style.left = '-9999px';
  ghost.className =
    'glass-panel text-white text-xs font-semibold px-3.5 py-2 rounded-xl shadow-2xl z-50 flex items-center gap-2.5 border border-white/20';
  ghost.style.background = 'rgba(18, 18, 24, 0.95)';

  const iconSpan = document.createElement('span');
  iconSpan.textContent = '🎵';
  const labelSpan = document.createElement('span');
  labelSpan.style.maxWidth = isMulti ? '240px' : '200px';
  labelSpan.style.overflow = 'hidden';
  labelSpan.style.textOverflow = 'ellipsis';
  labelSpan.style.whiteSpace = 'nowrap';
  if (isMulti) {
    labelSpan.style.fontWeight = '700';
    labelSpan.textContent = `${idsToDrag.length} Songs Selected`;
  } else {
    labelSpan.textContent = track.title || 'Song';
  }
  ghost.appendChild(iconSpan);
  ghost.appendChild(labelSpan);

  document.body.appendChild(ghost);
  if (typeof e.dataTransfer.setDragImage === 'function') {
    e.dataTransfer.setDragImage(ghost, 20, 15);
  }
  setTimeout(() => {
    if (document.body.contains(ghost)) {
      document.body.removeChild(ghost);
    }
  }, 0);
};

interface TrackArtThumbProps {
  track: Track;
  density: string;
}

const TrackArtThumb: React.FC<TrackArtThumbProps> = React.memo(({ track, density }) => {
  const sizeClass = ART_SIZE_CLASSES[density] || ART_SIZE_CLASSES.normal;
  const iconClass = ART_ICON_CLASSES[density] || ART_ICON_CLASSES.normal;
  const cached = getCachedTrackThumb(track.path, 96);
  const [src, setSrc] = useState<string | null>(cached || null);

  useEffect(() => {
    let active = true;
    const hit = getCachedTrackThumb(track.path, 96);
    if (hit) {
      setSrc(hit);
      return;
    }
    setSrc(null);
    loadTrackThumb(track.path, 96).then((art) => {
      if (active && art) setSrc(art);
    });
    return () => {
      active = false;
    };
  }, [track.path]);

  return (
    <div
      className={`${sizeClass} relative overflow-hidden shrink-0 my-auto bg-zinc-800 rounded-lg ring-1 ring-white/10 shadow-sm flex items-center justify-center pointer-events-none`}
    >
      <div
        className="w-full h-full flex items-center justify-center"
        style={{
          background:
            'linear-gradient(135deg, color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, #18181b), color-mix(in srgb, var(--color-stop-2, #8b5cf6) 20%, #09090b))',
          color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 75%, white)',
        }}
      >
        <Music className={iconClass} />
      </div>
      {src && (
        <img
          src={src}
          alt={track.title || ''}
          loading="lazy"
          className="absolute inset-0 w-full h-full object-cover"
        />
      )}
    </div>
  );
});

TrackArtThumb.displayName = 'TrackArtThumb';

interface QueueActionButtonProps {
  track: Track;
  isPlayNext: boolean;
  buttonClass: string;
  iconClass: string;
  onQueueAction: (track: Track, isPlayNext: boolean, btn: HTMLButtonElement | null) => void;
}

const QueueActionButton: React.FC<QueueActionButtonProps> = React.memo(
  ({ track, isPlayNext, buttonClass, iconClass, onQueueAction }) => {
    const [confirmed, setConfirmed] = useState(false);
    const timerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
      };
    }, []);

    const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      onQueueAction(track, isPlayNext, e.currentTarget);
      setConfirmed(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setConfirmed(false);
      }, 900);
    };

    return (
      <button
        type="button"
        title={isPlayNext ? 'Play Next' : 'Add to Queue'}
        onClick={handleClick}
        onDoubleClick={(e) => e.stopPropagation()}
        className={`${buttonClass} rounded-lg transition-all cursor-pointer flex items-center justify-center ${
          confirmed
            ? 'opacity-100'
            : 'text-zinc-400 opacity-0 group-hover/row:opacity-100 hover:text-white hover:bg-white/10'
        }`}
        style={
          confirmed
            ? {
                color: 'var(--color-stop-1, #6366f1)',
                backgroundColor:
                  'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
              }
            : undefined
        }
      >
        {confirmed ? (
          <Check className={iconClass} />
        ) : isPlayNext ? (
          <ListPlus className={iconClass} />
        ) : (
          <ListEnd className={iconClass} />
        )}
      </button>
    );
  }
);

QueueActionButton.displayName = 'QueueActionButton';

interface ArtistLinksProps {
  track: Track;
  className: string;
  fallbackClassName: string;
  artistSplitOptions: ArtistSplitOptions;
  onNavigateToArtist: (artistName: string) => void;
}

const ArtistLinks: React.FC<ArtistLinksProps> = React.memo(
  ({ track, className, fallbackClassName, artistSplitOptions, onNavigateToArtist }) => {
    const artists = useMemo(
      () => getTrackArtists(track, artistSplitOptions),
      [track, artistSplitOptions]
    );

    const isSingleUnknown =
      artists.length === 1 && normalizeArtistKey(artists[0]) === 'unknown artist';
    if (isSingleUnknown) {
      return <span className={`truncate block leading-[1.35] ${fallbackClassName}`}>Unknown Artist</span>;
    }

    return (
      <span title={artists.join(', ')} className="truncate min-w-0 max-w-full block leading-[1.35]">
        {artists.map((artistName, i) => (
          <React.Fragment key={`${artistName}-${i}`}>
            {i > 0 && <span className="text-zinc-500 shrink-0">, </span>}
            <span
              title={artistName}
              onClick={(e) => {
                e.stopPropagation();
                onNavigateToArtist(artistName);
              }}
              className={`hover:underline hover:text-white cursor-pointer ${className}`}
            >
              {artistName}
            </span>
          </React.Fragment>
        ))}
      </span>
    );
  }
);

ArtistLinks.displayName = 'ArtistLinks';

interface TrackRowProps {
  track: Track;
  idx: number;
  originalIndex: number;
  isCurrentPlaying: boolean;
  isPlaying: boolean;
  isSelected: boolean;
  isLiked: boolean;
  isLinked: boolean;
  orderedVisibleColumnIds: TrackColumnId[];
  gridTemplateColumns: string;
  rowHeight: number;
  autoHeight: boolean;
  trackGridDensity: string;
  showSubArtistUnderTitle: boolean;
  trimmedSearchQuery: string;
  artistSplitOptions: ArtistSplitOptions;
  orderCfg: { buttonClass: string; iconClass: string; textClass: string };
  actionCfg: { buttonClass: string; iconClass: string };
  onRowClick: (e: React.MouseEvent<HTMLDivElement>, track: Track) => void;
  onRowDoubleClick: (e: React.MouseEvent<HTMLDivElement>, track: Track) => void;
  onRowContextMenu: (e: React.MouseEvent<HTMLDivElement>, track: Track) => void;
  onRowDragStart: (e: React.DragEvent<HTMLDivElement>, track: Track) => void;
  onPlayTrack: (track: Track) => void;
  onToggleLike: (track: Track) => void;
  onQueueAction: (track: Track, isPlayNext: boolean, btn: HTMLButtonElement | null) => void;
  onOpenMenuForTrack: (rect: DOMRect, track: Track, isPlaylistBtn: boolean) => void;
  onNavigateToArtist: (artistName: string) => void;
  onNavigateToAlbum: (albumName: string) => void;
}

const TrackRow: React.FC<TrackRowProps> = React.memo(
  ({
    track,
    idx,
    originalIndex,
    isCurrentPlaying,
    isPlaying,
    isSelected,
    isLiked,
    isLinked,
    orderedVisibleColumnIds,
    gridTemplateColumns,
    rowHeight,
    autoHeight,
    trackGridDensity,
    showSubArtistUnderTitle,
    trimmedSearchQuery,
    artistSplitOptions,
    orderCfg,
    actionCfg,
    onRowClick,
    onRowDoubleClick,
    onRowContextMenu,
    onRowDragStart,
    onPlayTrack,
    onToggleLike,
    onQueueAction,
    onOpenMenuForTrack,
    onNavigateToArtist,
    onNavigateToAlbum,
  }) => {
    const renderCell = (colId: TrackColumnId) => {
      switch (colId) {
        case 'order': {
          return (
            <div className="w-full h-full flex items-center justify-center tabular-nums text-zinc-400">
              <button
                type="button"
                aria-label={
                  isCurrentPlaying && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onPlayTrack(track);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`${orderCfg.buttonClass} rounded-full flex items-center justify-center transition-transform hover:scale-105 cursor-pointer`}
              >
                {isCurrentPlaying ? (
                  isPlaying ? (
                    <Pause
                      className={`${orderCfg.iconClass} fill-current`}
                      style={{ color: 'var(--color-stop-1, #6366f1)' }}
                    />
                  ) : (
                    <Play
                      className={`${orderCfg.iconClass} fill-current ml-0.5`}
                      style={{ color: 'var(--color-stop-1, #6366f1)' }}
                    />
                  )
                ) : (
                  <>
                    <span
                      className={`group-hover/row:hidden text-zinc-400 font-medium tabular-nums ${orderCfg.textClass}`}
                    >
                      {originalIndex}
                    </span>
                    <Play
                      className={`${orderCfg.iconClass} hidden group-hover/row:block fill-current ml-0.5`}
                      style={{ color: 'var(--color-stop-1, #6366f1)' }}
                    />
                  </>
                )}
              </button>
            </div>
          );
        }
        case 'art':
          return (
            <div className="w-full h-full flex items-center justify-center">
              <TrackArtThumb track={track} density={trackGridDensity} />
            </div>
          );
        case 'title': {
          const rawTitle = track.title;
          const title =
            rawTitle && rawTitle.trim()
              ? rawTitle
              : track.path?.split(/[\\/]/).pop() || 'Untitled';
          let matchedLyricSnippet: string | null = null;
          if (
            trimmedSearchQuery &&
            track.unsynced_lyrics &&
            !track.title?.toLowerCase().includes(trimmedSearchQuery) &&
            !track.artist?.toLowerCase().includes(trimmedSearchQuery) &&
            !track.album?.toLowerCase().includes(trimmedSearchQuery)
          ) {
            const lines = track.unsynced_lyrics.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              const clean = lines[i].replace(/\[\d+:\d+(\.\d+)?\]/g, '').trim();
              if (clean && clean.toLowerCase().includes(trimmedSearchQuery)) {
                matchedLyricSnippet = clean;
                break;
              }
            }
          }
          const isCompact = trackGridDensity === 'compact';
          const titleSizeClass = isCompact
            ? 'text-[13px] leading-[1.35]'
            : trackGridDensity === 'massive'
            ? 'text-xl leading-[1.35]'
            : trackGridDensity === 'huge'
            ? 'text-lg leading-[1.35]'
            : trackGridDensity === 'extra-large'
            ? 'text-base leading-[1.35]'
            : 'text-sm leading-[1.35]';
          const subSizeClass =
            trackGridDensity === 'massive'
              ? 'text-sm'
              : trackGridDensity === 'huge'
              ? 'text-xs'
              : 'text-[11px]';

          return (
            <div className="flex flex-col justify-center gap-0 h-full min-w-0 pr-2 w-full">
              {matchedLyricSnippet && !isCompact && (
                <span
                  className="text-[10px] text-zinc-400 font-medium tracking-tight truncate leading-[1.35] select-none"
                  title={`Lyrics match: "${matchedLyricSnippet}"`}
                >
                  Lyrics match
                </span>
              )}
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  title={title}
                  className={`truncate font-medium min-w-0 ${titleSizeClass}`}
                  style={
                    isCurrentPlaying
                      ? { color: 'var(--color-stop-1, #6366f1)', fontWeight: 700 }
                      : track.missing_since
                      ? { color: '#a1a1aa' }
                      : { color: '#ffffff' }
                  }
                >
                  {title}
                </span>
                {isLinked && (
                  <span
                    className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 leading-none gap-1"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                      borderColor:
                        'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                      color: 'var(--color-stop-1, #6366f1)',
                    }}
                    title="Linked song pair (queues together in shuffle & transitions gaplessly)"
                  >
                    <Link2 className="w-2.5 h-2.5" />
                    <span>Linked</span>
                  </span>
                )}
                {track.missing_since && (
                  <span
                    className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 leading-none"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--color-stop-3, #ec4899) 20%, transparent)',
                      borderColor:
                        'color-mix(in srgb, var(--color-stop-3, #ec4899) 40%, transparent)',
                      color: 'var(--color-stop-3, #ec4899)',
                    }}
                    title="Audio file is currently missing on disk (retained for 24h before automatic deletion)"
                  >
                    Missing
                  </span>
                )}
              </div>
              {showSubArtistUnderTitle && !isCompact && (
                <div className="flex items-center min-w-0 -mt-0.5">
                  <ArtistLinks
                    track={track}
                    className={`text-zinc-400 leading-[1.35] ${subSizeClass}`}
                    fallbackClassName={`text-zinc-500 leading-[1.35] ${subSizeClass}`}
                    artistSplitOptions={artistSplitOptions}
                    onNavigateToArtist={onNavigateToArtist}
                  />
                </div>
              )}
            </div>
          );
        }
        case 'artist': {
          const sizeClass =
            trackGridDensity === 'massive'
              ? 'text-base'
              : trackGridDensity === 'huge'
              ? 'text-sm'
              : 'text-xs';
          return (
            <div className="flex items-center h-full w-full min-w-0 overflow-hidden pr-2">
              <ArtistLinks
                track={track}
                className={`text-zinc-300 ${sizeClass}`}
                fallbackClassName={`text-zinc-400 ${sizeClass}`}
                artistSplitOptions={artistSplitOptions}
                onNavigateToArtist={onNavigateToArtist}
              />
            </div>
          );
        }
        case 'album': {
          const sizeClass =
            trackGridDensity === 'massive'
              ? 'text-base'
              : trackGridDensity === 'huge'
              ? 'text-sm'
              : 'text-xs';
          const value = track.album;
          const hasLink = Boolean(value && value !== 'Unknown Album');
          return (
            <div className="flex items-center h-full w-full min-w-0 overflow-hidden pr-2">
              {hasLink ? (
                <span
                  title={value}
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigateToAlbum(value);
                  }}
                  className={`truncate leading-[1.35] text-zinc-400 hover:underline hover:text-indigo-400 cursor-pointer min-w-0 max-w-full ${sizeClass}`}
                >
                  {value}
                </span>
              ) : (
                <span className={`truncate leading-[1.35] text-zinc-500 ${sizeClass}`}>{value || '—'}</span>
              )}
            </div>
          );
        }
        case 'date':
        case 'genre':
        case 'duration':
        case 'bitrate':
        case 'sampleRate':
        case 'bitDepth': {
          const sizeClass =
            trackGridDensity === 'massive'
              ? 'text-base'
              : trackGridDensity === 'huge'
              ? 'text-sm'
              : 'text-xs';
          const isRight = colId === 'duration';
          const isTabular = colId !== 'genre';
          let text = '—';
          if (colId === 'date') text = track.year ? String(track.year) : '—';
          else if (colId === 'genre') text = track.genre || '—';
          else if (colId === 'duration') text = formatDuration(track.duration_secs);
          else if (colId === 'bitrate')
            text = track.bit_rate_kbps ? `${track.bit_rate_kbps} kbps` : '—';
          else if (colId === 'sampleRate')
            text = track.sample_rate ? `${(track.sample_rate / 1000).toFixed(1)} kHz` : '—';
          else if (colId === 'bitDepth') text = track.bit_depth ? `${track.bit_depth}-bit` : '—';

          return (
            <div
              className={`flex items-center h-full w-full min-w-0 ${
                isRight ? 'justify-end pr-3 text-right' : 'justify-start pr-2'
              }`}
            >
              <span
                className={`truncate leading-[1.35] text-zinc-400 ${sizeClass} ${isTabular ? 'tabular-nums' : ''}`}
              >
                {text}
              </span>
            </div>
          );
        }
        case 'favorite': {
          return (
            <div className="w-full h-full flex items-center justify-center">
              <button
                type="button"
                title={isLiked ? 'Unlike' : 'Like'}
                aria-label={isLiked ? `Unlike ${track.title}` : `Like ${track.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleLike(track);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`${actionCfg.buttonClass} rounded-lg transition-all cursor-pointer flex items-center justify-center ${
                  isLiked
                    ? 'text-pink-500 hover:scale-110'
                    : 'text-zinc-500 opacity-0 group-hover/row:opacity-100 hover:text-white hover:bg-white/10'
                }`}
              >
                <Heart className={`${actionCfg.iconClass} ${isLiked ? 'fill-pink-500' : ''}`} />
              </button>
            </div>
          );
        }
        case 'playNext':
        case 'addToQueue': {
          const isPlayNext = colId === 'playNext';
          return (
            <div className="w-full h-full flex items-center justify-center">
              <QueueActionButton
                track={track}
                isPlayNext={isPlayNext}
                buttonClass={actionCfg.buttonClass}
                iconClass={actionCfg.iconClass}
                onQueueAction={onQueueAction}
              />
            </div>
          );
        }
        case 'addToPlaylist':
        case 'actions': {
          const isPlaylistBtn = colId === 'addToPlaylist';
          return (
            <div className="w-full h-full flex items-center justify-center">
              <button
                type="button"
                title={isPlaylistBtn ? 'Add to Playlist' : 'More Options'}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenMenuForTrack(e.currentTarget.getBoundingClientRect(), track, isPlaylistBtn);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`${actionCfg.buttonClass} rounded-lg text-zinc-400 opacity-0 group-hover/row:opacity-100 hover:text-white hover:bg-white/10 transition-all cursor-pointer flex items-center justify-center`}
              >
                {isPlaylistBtn ? (
                  <PlusCircle className={actionCfg.iconClass} />
                ) : (
                  <MoreVertical className={actionCfg.iconClass} />
                )}
              </button>
            </div>
          );
        }
        default:
          return null;
      }
    };

    return (
      <div
        data-prism-row="true"
        role="row"
        draggable={true}
        onDragStart={(e) => onRowDragStart(e, track)}
        onClick={(e) => onRowClick(e, track)}
        onDoubleClick={(e) => onRowDoubleClick(e, track)}
        onContextMenu={(e) => onRowContextMenu(e, track)}
        className={`group/row mx-1 grid items-center rounded-lg transition-colors duration-100 cursor-grab active:cursor-grabbing ${
          isSelected
            ? 'bg-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_20%,transparent)] ring-1 ring-inset ring-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_35%,transparent)]'
            : isCurrentPlaying
            ? 'bg-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_16%,transparent)]'
            : 'hover:bg-white/[0.05]'
        }`}
        style={
          autoHeight
            ? { height: rowHeight, gridTemplateColumns }
            : {
                position: 'absolute',
                top: idx * rowHeight,
                left: 0,
                right: 0,
                height: rowHeight,
                gridTemplateColumns,
              }
        }
      >
        {orderedVisibleColumnIds.map((colId) => (
          <div key={colId} role="cell" className="h-full min-w-0 overflow-hidden">
            {renderCell(colId)}
          </div>
        ))}
      </div>
    );
  }
);

TrackRow.displayName = 'TrackRow';

export const TrackTableView: React.FC<TrackTableViewProps> = ({
  tracks,
  playlistId,
  onRemoveFromPlaylist,
  hideControls = false,
  autoHeight = false,
}) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const toggleLikeTrack = usePlayerStore((s) => s.toggleLikeTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const playNext = usePlayerStore((s) => s.playNext);
  const setInfoModalTrack = usePlayerStore((s) => s.setInfoModalTrack);
  const playlists = usePlayerStore((s) => s.playlists);
  const addTracksToPlaylist = usePlayerStore((s) => s.addTracksToPlaylist);
  const createPlaylist = usePlayerStore((s) => s.createPlaylist);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const linkedTracks = usePlayerStore((s) => s.linkedTracks);
  const navigateToAlbum = usePlayerStore((s) => s.navigateToAlbum);
  const navigateToArtist = usePlayerStore((s) => s.navigateToArtist);
  const artistSplitOptions = usePlayerStore(
    useShallow((s) => ({
      trackArtistOverrides: s.trackArtistOverrides,
      artistStringOverrides: s.artistStringOverrides,
      knownCommaArtists: s.knownCommaArtists,
      verifiedCommaArtistsCache: s.verifiedCommaArtistsCache,
    }))
  );

  // Multi-Selection state & actions
  const selectedTrackIds = usePlayerStore((s) => s.selectedTrackIds);
  const selectSingleTrack = usePlayerStore((s) => s.selectSingleTrack);
  const toggleSelectTrack = usePlayerStore((s) => s.toggleSelectTrack);
  const selectTrackRange = usePlayerStore((s) => s.selectTrackRange);
  const selectAllTracks = usePlayerStore((s) => s.selectAllTracks);
  const clearSelection = usePlayerStore((s) => s.clearSelection);
  const addTracksToQueue = usePlayerStore((s) => s.addTracksToQueue);
  const playNextTracks = usePlayerStore((s) => s.playNextTracks);
  const likeMultipleTracks = usePlayerStore((s) => s.likeMultipleTracks);
  const removeTracksFromPlaylistStore = usePlayerStore((s) => s.removeTracksFromPlaylist);
  const masterStoreTracks = usePlayerStore((s) => s.tracks);

  const {
    visibleTrackColumns,
    trackGridDensity,
    showSubArtistUnderTitle,
    resetGrid,
    setTrackGridDensity,
    setShowSubArtistUnderTitle,
    columnOrder,
    setColumnOrder,
    setVisibleTrackColumns,
    columnWidths: savedColumnSizing,
    saveColumnWidths,
  } = useTrackTableState();

  const [showConfigModal, setShowConfigModal] = useState(false);
  const [newPlaylistTracks, setNewPlaylistTracks] = useState<Track[] | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    tracks: Track[];
    openPlaylistSubmenu?: boolean;
  } | null>(null);
  const [playlistSubmenuOpen, setPlaylistSubmenuOpen] = useState(false);
  const playlistSubmenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handlePlaylistSubmenuEnter = useCallback(() => {
    if (playlistSubmenuTimerRef.current) {
      clearTimeout(playlistSubmenuTimerRef.current);
      playlistSubmenuTimerRef.current = null;
    }
    setPlaylistSubmenuOpen(true);
  }, []);

  const handlePlaylistSubmenuLeave = useCallback(() => {
    if (playlistSubmenuTimerRef.current) {
      clearTimeout(playlistSubmenuTimerRef.current);
    }
    playlistSubmenuTimerRef.current = setTimeout(() => {
      setPlaylistSubmenuOpen(false);
    }, 250);
  }, []);

  useEffect(() => {
    return () => {
      if (playlistSubmenuTimerRef.current) {
        clearTimeout(playlistSubmenuTimerRef.current);
      }
    };
  }, []);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);

  const [containerWidth, setContainerWidth] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      return Math.max(400, window.innerWidth - 320);
    }
    return 1200;
  });
  const [containerHeight, setContainerHeight] = useState<number>(600);
  const scrollTopRef = useRef<number>(0);
  const scrollRafRef = useRef<number | null>(null);
  const [visibleRange, setVisibleRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: 40,
  });

  // Column resize live state
  const [activeResize, setActiveResize] = useState<{
    colId: TrackColumnId;
    startX: number;
    startWidth: number;
    currentWidths: Record<TrackColumnId, number>;
    guideX: number;
  } | null>(null);

  // Column drag-and-drop reorder state
  const [draggedColId, setDraggedColId] = useState<TrackColumnId | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    colId: TrackColumnId;
    side: 'left' | 'right';
  } | null>(null);

  const isMainGrid = !hideControls && !playlistId;
  const mainGridSortState = usePlayerStore((s) => s.mainGridSortState);
  const setMainGridSortState = usePlayerStore((s) => s.setMainGridSortState);
  const [localSortState, setLocalSortState] = useState<GridSortState | null>(null);

  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const hasTextSearch = useMemo(() => {
    if (!searchQuery || !searchQuery.trim()) return false;
    const rawQ = searchQuery.trim().toLowerCase();
    if (rawQ === 'replaygain' || rawQ === 'rg' || rawQ === 'has:no-replaygain') return false;
    const cleaned = rawQ
      .replace(/\b(replaygain|rg):(missing|none|untagged|0|0\.00|zero|tagged|valid)\b/gi, '')
      .trim();
    return cleaned.length > 0;
  }, [searchQuery]);
  const [searchSortOverride, setSearchSortOverride] = useState<GridSortState | null>(null);

  useEffect(() => {
    setSearchSortOverride(null);
  }, [searchQuery]);

  const sortState = hasTextSearch
    ? searchSortOverride
    : isMainGrid
    ? mainGridSortState
    : localSortState;

  const setSortState = useCallback(
    (
      newSortOrUpdater:
        | GridSortState
        | null
        | ((prev: GridSortState | null) => GridSortState | null)
    ) => {
      if (hasTextSearch) {
        setSearchSortOverride((prev) =>
          typeof newSortOrUpdater === 'function' ? newSortOrUpdater(prev) : newSortOrUpdater
        );
        return;
      }
      const current = isMainGrid ? usePlayerStore.getState().mainGridSortState : localSortState;
      const nextSort =
        typeof newSortOrUpdater === 'function' ? newSortOrUpdater(current) : newSortOrUpdater;
      if (!current && !nextSort) return;
      if (current && nextSort && current.prop === nextSort.prop && current.order === nextSort.order)
        return;
      if (isMainGrid) {
        setMainGridSortState(nextSort);
      } else {
        setLocalSortState(nextSort);
      }
    },
    [hasTextSearch, isMainGrid, setMainGridSortState, localSortState]
  );

  const scrollToTop = useCallback(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    scrollTopRef.current = 0;
    lastScrollTopMap.set(scrollCacheKeyRef.current, 0);
    setVisibleRange((prev) => {
      const nextEnd = Math.min(
        sortedTracksRef.current.length,
        Math.ceil(containerHeightRef.current / rowHeightRef.current) + OVERSCAN_ROWS
      );
      if (prev.start === 0 && prev.end === nextEnd) return prev;
      return { start: 0, end: nextEnd };
    });
  }, []);

  const handleHeaderClick = useCallback(
    (colId: TrackColumnId) => {
      if (ACTION_ICON_COLS.has(colId)) return;
      setSortState((prev) => {
        if (prev && prev.prop === colId) {
          return { prop: colId, order: prev.order === 'asc' ? 'desc' : 'asc' };
        }
        const match = SORT_OPTIONS.find((opt) => opt.prop === colId || opt.id === colId);
        return { prop: colId, order: match ? match.defaultOrder : 'asc' };
      });
      scrollToTop();
    },
    [setSortState, scrollToTop]
  );

  const handleResetGrid = useCallback(() => {
    resetGrid();
    setSortState(null);
  }, [resetGrid, setSortState]);

  const [showSortMenu, setShowSortMenu] = useState(false);
  const sortDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showSortMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (sortDropdownRef.current && !sortDropdownRef.current.contains(e.target as Node)) {
        setShowSortMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showSortMenu]);

  const currentSortLabel = useMemo(() => {
    if (!sortState) return 'Sort';
    const match = SORT_OPTIONS.find((opt) => opt.prop === sortState.prop);
    if (match) return match.label;
    if (sortState.prop === 'year' || sortState.prop === 'date') return 'Date';
    if (sortState.prop === 'duration_secs' || sortState.prop === 'duration') return 'Duration';
    return 'Sorted';
  }, [sortState]);

  const handleSelectSortOption = (opt: (typeof SORT_OPTIONS)[number]) => {
    const current = isMainGrid ? usePlayerStore.getState().mainGridSortState : localSortState;
    if (current?.prop === opt.prop) {
      const nextOrder: 'asc' | 'desc' = current.order === 'desc' ? 'asc' : 'desc';
      setSortState({ prop: opt.prop, order: nextOrder });
    } else {
      setSortState({ prop: opt.prop, order: opt.defaultOrder });
    }
    setShowSortMenu(false);
    scrollToTop();
  };

  const isPlaylist = Boolean(playlistId);
  const originalIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    const masterList = isPlaylist
      ? tracks
      : masterStoreTracks && masterStoreTracks.length > 0
      ? masterStoreTracks
      : tracks;
    masterList.forEach((t, i) => map.set(t.id, i + 1));
    return map;
  }, [isPlaylist, masterStoreTracks, tracks]);

  const sortedTracks = useMemo(() => {
    if (!sortState) return tracks;
    const { prop, order } = sortState;
    const isDesc = order === 'desc';

    return [...tracks].sort((a, b) => {
      if (prop === 'order') {
        const aVal = originalIndexMap.get(a.id) ?? 0;
        const bVal = originalIndexMap.get(b.id) ?? 0;
        return isDesc ? bVal - aVal : aVal - bVal;
      }

      if (prop === 'album') {
        const cmp = NATURAL_COLLATOR.compare(String(a.album ?? ''), String(b.album ?? ''));
        if (cmp !== 0) return isDesc ? -cmp : cmp;
        const aTrackNo = (a as any).track_number ?? (a as any).trackNumber ?? 0;
        const bTrackNo = (b as any).track_number ?? (b as any).trackNumber ?? 0;
        if (aTrackNo !== bTrackNo) return aTrackNo - bTrackNo;
        return (originalIndexMap.get(a.id) ?? 0) - (originalIndexMap.get(b.id) ?? 0);
      }

      if (prop === 'artist') {
        const cmp = NATURAL_COLLATOR.compare(String(a.artist ?? ''), String(b.artist ?? ''));
        if (cmp !== 0) return isDesc ? -cmp : cmp;
        const albumCmp = NATURAL_COLLATOR.compare(String(a.album ?? ''), String(b.album ?? ''));
        if (albumCmp !== 0) return albumCmp;
        const aTrackNo = (a as any).track_number ?? (a as any).trackNumber ?? 0;
        const bTrackNo = (b as any).track_number ?? (b as any).trackNumber ?? 0;
        if (aTrackNo !== bTrackNo) return aTrackNo - bTrackNo;
        return (originalIndexMap.get(a.id) ?? 0) - (originalIndexMap.get(b.id) ?? 0);
      }

      if (prop === 'title') {
        const cmp = NATURAL_COLLATOR.compare(String(a.title ?? ''), String(b.title ?? ''));
        if (cmp !== 0) return isDesc ? -cmp : cmp;
        return (originalIndexMap.get(a.id) ?? 0) - (originalIndexMap.get(b.id) ?? 0);
      }

      let aVal: any;
      let bVal: any;
      if (prop === 'duration' || prop === 'duration_secs') {
        aVal = a.duration_secs ?? 0;
        bVal = b.duration_secs ?? 0;
      } else if (prop === 'date' || prop === 'year') {
        aVal = a.year ?? 0;
        bVal = b.year ?? 0;
      } else if (prop === 'bitrate') {
        aVal = a.bit_rate_kbps ?? 0;
        bVal = b.bit_rate_kbps ?? 0;
      } else if (prop === 'sampleRate') {
        aVal = a.sample_rate ?? 0;
        bVal = b.sample_rate ?? 0;
      } else if (prop === 'bitDepth') {
        aVal = a.bit_depth ?? 0;
        bVal = b.bit_depth ?? 0;
      } else {
        aVal = (a as any)[prop];
        bVal = (b as any)[prop];
      }

      if (typeof aVal === 'number' && typeof bVal === 'number') {
        const diff = isDesc ? bVal - aVal : aVal - bVal;
        if (diff !== 0) return diff;
        return (originalIndexMap.get(a.id) ?? 0) - (originalIndexMap.get(b.id) ?? 0);
      }

      const cmp = NATURAL_COLLATOR.compare(String(aVal ?? ''), String(bVal ?? ''));
      if (cmp !== 0) return isDesc ? -cmp : cmp;
      return (originalIndexMap.get(a.id) ?? 0) - (originalIndexMap.get(b.id) ?? 0);
    });
  }, [tracks, sortState, originalIndexMap]);

  const sortedTracksRef = useRef<Track[]>(sortedTracks);
  sortedTracksRef.current = sortedTracks;

  const isRgSearchActive = useMemo(() => {
    if (!searchQuery || !searchQuery.trim()) return false;
    const q = searchQuery.trim().toLowerCase();
    return (
      q === 'replaygain' ||
      q === 'rg' ||
      q === 'has:no-replaygain' ||
      /\b(replaygain|rg):(missing|none|untagged|0|0\.00|zero)\b/i.test(q)
    );
  }, [searchQuery]);

  // rAF-coalesced ResizeObserver with zero redundant commits per frame
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateSize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0) setContainerWidth((prev) => (prev !== w ? w : prev));
      if (h > 0) setContainerHeight((prev) => (prev !== h ? h : prev));
    };

    updateSize();

    if (typeof ResizeObserver !== 'undefined') {
      let resizeRafId: number | null = null;
      let pendingW = 0;
      let pendingH = 0;
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          pendingW = Math.floor(entry.contentRect.width);
          pendingH = Math.floor(entry.contentRect.height);
        }
        if (resizeRafId === null) {
          resizeRafId = requestAnimationFrame(() => {
            resizeRafId = null;
            if (pendingW > 0) setContainerWidth((prev) => (prev !== pendingW ? pendingW : prev));
            if (pendingH > 0) setContainerHeight((prev) => (prev !== pendingH ? pendingH : prev));
          });
        }
      });
      ro.observe(el);
      return () => {
        if (resizeRafId !== null) cancelAnimationFrame(resizeRafId);
        ro.disconnect();
      };
    }
  }, [tracks.length === 0]);

  // Refs for stable window-range calculations inside rAF / callbacks
  const rowHeight = DENSITY_ROW_HEIGHTS[trackGridDensity] || 56;
  const containerHeightRef = useRef(containerHeight);
  containerHeightRef.current = containerHeight;
  const rowHeightRef = useRef(rowHeight);
  rowHeightRef.current = rowHeight;

  const commitVisibleRange = useCallback(() => {
    const total = sortedTracksRef.current.length;
    const rh = rowHeightRef.current;
    const ch = containerHeightRef.current;
    const top = scrollTopRef.current;
    const start = Math.max(0, Math.floor(top / rh) - OVERSCAN_ROWS);
    const end = Math.min(total, Math.ceil((top + ch) / rh) + OVERSCAN_ROWS);
    setVisibleRange((prev) => {
      if (prev.start === start && prev.end === end) return prev;
      return { start, end };
    });
  }, []);

  // Save & restore vertical scroll offset across unmount/remount
  const scrollCacheKey = playlistId || activeTab || 'library';
  const scrollCacheKeyRef = useRef(scrollCacheKey);
  scrollCacheKeyRef.current = scrollCacheKey;

  useEffect(() => {
    if (autoHeight) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const saved = lastScrollTopMap.get(scrollCacheKey);
    const nextTop = saved && saved > 0 ? saved : 0;
    el.scrollTop = nextTop;
    scrollTopRef.current = nextTop;
    commitVisibleRange();
  }, [scrollCacheKey, autoHeight, commitVisibleRange]);

  // Recompute visible range when viewport height, row height, or list length changes
  useEffect(() => {
    if (autoHeight) return;
    commitVisibleRange();
  }, [autoHeight, containerHeight, rowHeight, sortedTracks.length, commitVisibleRange]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  const handleScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (autoHeight) return;
      const top = e.currentTarget.scrollTop;
      scrollTopRef.current = top;
      lastScrollTopMap.set(scrollCacheKey, top);
      if (scrollRafRef.current === null) {
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = null;
          commitVisibleRange();
        });
      }
    },
    [autoHeight, scrollCacheKey, commitVisibleRange]
  );

  // Ordered visible column IDs: order and art are pinned at start
  const orderedVisibleColumnIds = useMemo(() => {
    const isVisible = (id: TrackColumnId) => visibleTrackColumns.includes(id);
    const pinnedStartIds: TrackColumnId[] = ['order', 'art'];
    const effectiveOrder =
      columnOrder && columnOrder.length > 0 ? columnOrder : DEFAULT_COLUMN_ORDER;

    const left: TrackColumnId[] = pinnedStartIds.filter(isVisible);
    const middle: TrackColumnId[] = effectiveOrder.filter(
      (id) => !pinnedStartIds.includes(id) && isVisible(id)
    );

    const allOtherIds: TrackColumnId[] = [
      'title',
      'artist',
      'album',
      'date',
      'genre',
      'duration',
      'bitrate',
      'sampleRate',
      'bitDepth',
      'favorite',
      'playNext',
      'addToQueue',
      'addToPlaylist',
      'actions',
    ];
    allOtherIds.forEach((id) => {
      if (!middle.includes(id) && isVisible(id)) {
        middle.push(id);
      }
    });

    return [...left, ...middle];
  }, [visibleTrackColumns, columnOrder]);

  // Compute live column widths (account for row horizontal padding/inset mx-1 = 8px)
  const effectiveTableWidth = Math.max(containerWidth - 8, 400);
  const computedWidths = useMemo(() => {
    const w = calculateColumnWidths(
      effectiveTableWidth,
      orderedVisibleColumnIds,
      trackGridDensity,
      savedColumnSizing
    );
    // Ensure there is no dead void on the right when all columns have saved widths
    const total = orderedVisibleColumnIds.reduce((sum, id) => sum + (w[id] || 0), 0);
    if (total < effectiveTableWidth && w.title !== undefined) {
      w.title += effectiveTableWidth - total;
    }
    return w;
  }, [effectiveTableWidth, orderedVisibleColumnIds, trackGridDensity, savedColumnSizing]);

  const activeWidths = activeResize ? activeResize.currentWidths : computedWidths;

  const gridTemplateColumns = useMemo(
    () => orderedVisibleColumnIds.map((id) => `${activeWidths[id] || DEFAULT_COLUMN_WIDTHS[id] || 40}px`).join(' '),
    [orderedVisibleColumnIds, activeWidths]
  );

  // Column resize pointer handlers
  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, colId: TrackColumnId) => {
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);

      const startWidth = activeWidths[colId] || DEFAULT_COLUMN_WIDTHS[colId] || 100;
      const headerRect = headerRef.current?.getBoundingClientRect();
      const guideX = headerRect ? e.clientX - headerRect.left : 0;

      setActiveResize({
        colId,
        startX: e.clientX,
        startWidth,
        currentWidths: { ...computedWidths },
        guideX,
      });
    },
    [activeWidths, computedWidths]
  );

  const handleResizePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!activeResize) return;
      e.stopPropagation();
      const delta = e.clientX - activeResize.startX;
      const requested = activeResize.startWidth + delta;
      const { updatedWidths } = enforceBrickWallResize(
        activeResize.colId,
        requested,
        computedWidths,
        orderedVisibleColumnIds,
        effectiveTableWidth
      );
      const headerRect = headerRef.current?.getBoundingClientRect();
      const guideX = headerRect ? e.clientX - headerRect.left : activeResize.guideX;
      setActiveResize((prev) => (prev ? { ...prev, currentWidths: updatedWidths, guideX } : null));
    },
    [activeResize, computedWidths, orderedVisibleColumnIds, effectiveTableWidth]
  );

  const handleResizePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!activeResize) return;
      e.stopPropagation();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      saveColumnWidths(activeResize.currentWidths);
      setActiveResize(null);
    },
    [activeResize, saveColumnWidths]
  );

  const handleResizeDoubleClick = useCallback(
    (e: React.MouseEvent, colId: TrackColumnId) => {
      e.stopPropagation();
      e.preventDefault();
      saveColumnWidths({ [colId]: 0 });
    },
    [saveColumnWidths]
  );

  // Column drag-and-drop reorder handlers
  const handleColDragStart = useCallback((e: React.DragEvent, colId: TrackColumnId) => {
    if (LOCKED_COLUMN_IDS.includes(colId) || ACTION_ICON_COLS.has(colId)) {
      e.preventDefault();
      return;
    }
    setDraggedColId(colId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/prism-column', colId);
  }, []);

  const handleColDragOver = useCallback(
    (e: React.DragEvent, targetColId: TrackColumnId) => {
      if (!draggedColId || draggedColId === targetColId) return;
      if (LOCKED_COLUMN_IDS.includes(targetColId) || ACTION_ICON_COLS.has(targetColId)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const rect = e.currentTarget.getBoundingClientRect();
      const side = e.clientX < rect.left + rect.width / 2 ? 'left' : 'right';
      setDropTarget({ colId: targetColId, side });
    },
    [draggedColId]
  );

  const handleColDrop = useCallback(
    (e: React.DragEvent, targetColId: TrackColumnId) => {
      e.preventDefault();
      if (!draggedColId || draggedColId === targetColId || !dropTarget) {
        setDraggedColId(null);
        setDropTarget(null);
        return;
      }
      if (LOCKED_COLUMN_IDS.includes(targetColId) || ACTION_ICON_COLS.has(targetColId)) {
        setDraggedColId(null);
        setDropTarget(null);
        return;
      }

      const baseOrder = (columnOrder && columnOrder.length > 0 ? columnOrder : DEFAULT_COLUMN_ORDER).filter(
        (id) => !LOCKED_COLUMN_IDS.includes(id)
      );
      const fromIdx = baseOrder.indexOf(draggedColId);
      if (fromIdx === -1) {
        setDraggedColId(null);
        setDropTarget(null);
        return;
      }

      const updated = [...baseOrder];
      updated.splice(fromIdx, 1);
      let toIdx = updated.indexOf(targetColId);
      if (dropTarget.side === 'right') toIdx += 1;
      updated.splice(toIdx, 0, draggedColId);

      setColumnOrder([...LOCKED_COLUMN_IDS, ...updated]);
      setDraggedColId(null);
      setDropTarget(null);
    },
    [draggedColId, dropTarget, columnOrder, setColumnOrder]
  );

  const handleColDragEnd = useCallback(() => {
    setDraggedColId(null);
    setDropTarget(null);
  }, []);

  // Toggle visibility helper
  const handleToggleColumn = useCallback(
    (colId: TrackColumnId) => {
      const isVisible = visibleTrackColumns.includes(colId);
      const updated = isVisible
        ? visibleTrackColumns.filter((c) => c !== colId)
        : [...visibleTrackColumns, colId];
      setVisibleTrackColumns(updated);
    },
    [visibleTrackColumns, setVisibleTrackColumns]
  );

  // Selection helpers
  const selectedSet = useMemo(() => new Set(selectedTrackIds), [selectedTrackIds]);
  const likedSet = getLikedTrackIdSet(likedTrackIds);
  const linkedSet = getLinkedTrackIdSet(linkedTracks);

  const getContextTracks = useCallback(
    (track: Track): Track[] => {
      const currentSelected = usePlayerStore.getState().selectedTrackIds || [];
      if (currentSelected.length > 1 && currentSelected.includes(track.id)) {
        const byId = new Map<string, Track>();
        for (let i = 0; i < sortedTracksRef.current.length; i++) {
          byId.set(sortedTracksRef.current[i].id, sortedTracksRef.current[i]);
        }
        const result: Track[] = [];
        for (const id of currentSelected) {
          const found = byId.get(id) || (track.id === id ? track : null);
          if (found) result.push(found);
        }
        return result;
      }
      return [track];
    },
    []
  );

  const openContextMenu = useCallback(
    (x: number, y: number, track: Track, openPlaylistSubmenu = false) => {
      const currentSelected = usePlayerStore.getState().selectedTrackIds || [];
      let contextTracks: Track[] = [track];
      if (currentSelected.includes(track.id) && currentSelected.length > 1) {
        contextTracks = getContextTracks(track);
      } else if (!currentSelected.includes(track.id)) {
        selectSingleTrack(track.id);
      }
      setContextMenu({ x, y, tracks: contextTracks, openPlaylistSubmenu });
      setPlaylistSubmenuOpen(openPlaylistSubmenu);
    },
    [getContextTracks, selectSingleTrack]
  );

  // Clear selection when clicking outside track rows
  useEffect(() => {
    if (selectedTrackIds.length === 0) return;

    const handleGlobalPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest('.context-menu-container') ||
        target.closest('.batch-action-bar') ||
        target.closest('[role="dialog"]') ||
        target.closest('input') ||
        target.closest('textarea') ||
        target.closest('[data-prism-row]')
      ) {
        return;
      }
      clearSelection();
    };

    window.addEventListener('pointerdown', handleGlobalPointerDown, true);
    return () => window.removeEventListener('pointerdown', handleGlobalPointerDown, true);
  }, [selectedTrackIds.length, clearSelection]);

  const { tracksById, trackIndexById } = useMemo(() => {
    const byId = new Map<string, Track>();
    const indexById = new Map<string, number>();
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      byId.set(t.id, t);
      indexById.set(t.id, i);
    }
    return { tracksById: byId, trackIndexById: indexById };
  }, [tracks]);

  const playlistTrackSets = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (let i = 0; i < playlists.length; i++) {
      map.set(playlists[i].id, new Set(playlists[i].trackIds));
    }
    return map;
  }, [playlists]);

  const selectedTracksList = useMemo(() => {
    if (selectedTrackIds.length === 0) return [];
    const result: Track[] = [];
    for (let i = 0; i < selectedTrackIds.length; i++) {
      const t = tracksById.get(selectedTrackIds[i]);
      if (t) result.push(t);
    }
    return result;
  }, [selectedTrackIds, tracksById]);

  // Keyboard navigation & shortcuts
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        selectAllTracks(tracks);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        clearSelection();
        setContextMenu(null);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (selectedTracksList.length > 0) {
          playTrack(selectedTracksList[0], sortedTracksRef.current);
        } else if (currentTrack) {
          togglePlay();
        } else if (sortedTracksRef.current.length > 0) {
          playTrack(sortedTracksRef.current[0], sortedTracksRef.current);
        }
        return;
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        playlistId &&
        selectedTrackIds.length > 0
      ) {
        e.preventDefault();
        if (onRemoveFromPlaylist) {
          selectedTrackIds.forEach((id) => onRemoveFromPlaylist(id));
        } else {
          removeTracksFromPlaylistStore(playlistId, selectedTrackIds);
        }
        clearSelection();
      }
    },
    [
      currentTrack,
      togglePlay,
      playTrack,
      tracks,
      selectedTracksList,
      selectedTrackIds,
      selectAllTracks,
      clearSelection,
      playlistId,
      onRemoveFromPlaylist,
      removeTracksFromPlaylistStore,
    ]
  );

  // Virtualization window
  const orderCfg = ORDER_DENSITY_CONFIG[trackGridDensity] || ORDER_DENSITY_CONFIG.normal;
  const actionCfg = ACTION_DENSITY_CONFIG[trackGridDensity] || ACTION_DENSITY_CONFIG.normal;
  const totalContentHeight = autoHeight
    ? sortedTracks.length * rowHeight
    : sortedTracks.length * rowHeight + rowHeight * 2;

  const startIndex = autoHeight ? 0 : Math.min(visibleRange.start, sortedTracks.length);
  const endIndex = autoHeight ? sortedTracks.length : Math.min(visibleRange.end, sortedTracks.length);

  const visibleRows = useMemo(
    () => sortedTracks.slice(startIndex, endIndex),
    [sortedTracks, startIndex, endIndex]
  );

  const trimmedSearchQuery = useMemo(
    () => searchQuery?.trim().toLowerCase() || '',
    [searchQuery]
  );

  const isLikedView = activeTab === 'liked' || playlistId === '__liked__';

  // Stable callbacks for React.memo TrackRow
  const handleRowClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>, track: Track) => {
      if (
        (e.target as HTMLElement)?.closest('button') ||
        (e.target as HTMLElement)?.closest('a')
      ) {
        return;
      }
      if (e.shiftKey) {
        selectTrackRange(track.id, sortedTracksRef.current, e.ctrlKey || e.metaKey);
      } else if (e.ctrlKey || e.metaKey) {
        toggleSelectTrack(track.id);
      } else {
        selectSingleTrack(track.id);
      }
    },
    [selectTrackRange, toggleSelectTrack, selectSingleTrack]
  );

  const handleRowDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>, track: Track) => {
      if (
        (e.target as HTMLElement)?.closest('button') ||
        (e.target as HTMLElement)?.closest('a')
      ) {
        return;
      }
      playTrack(track, sortedTracksRef.current);
    },
    [playTrack]
  );

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>, track: Track) => {
      e.preventDefault();
      openContextMenu(e.clientX, e.clientY, track, false);
    },
    [openContextMenu]
  );

  const handleRowPlayToggle = useCallback(
    (track: Track) => {
      if (usePlayerStore.getState().currentTrack?.id === track.id) {
        togglePlay();
      } else {
        playTrack(track, sortedTracksRef.current);
      }
    },
    [togglePlay, playTrack]
  );

  const handleRowToggleLike = useCallback(
    (track: Track) => {
      const s = usePlayerStore.getState();
      const selected = s.selectedTrackIds || [];
      if (selected.length > 1 && selected.includes(track.id)) {
        const lSet = getLikedTrackIdSet(s.likedTrackIds);
        const allLiked = selected.every((id) => lSet.has(id));
        likeMultipleTracks(selected, !allLiked);
      } else {
        toggleLikeTrack(track.id);
      }
    },
    [likeMultipleTracks, toggleLikeTrack]
  );

  const handleRowQueueAction = useCallback(
    (track: Track, isPlayNext: boolean) => {
      const ctx = getContextTracks(track);
      if (ctx.length > 1) {
        if (isPlayNext) playNextTracks(ctx);
        else addTracksToQueue(ctx);
      } else {
        if (isPlayNext) playNext(track);
        else addToQueue(track);
      }
    },
    [getContextTracks, playNextTracks, addTracksToQueue, playNext, addToQueue]
  );

  const handleOpenMenuForTrack = useCallback(
    (rect: DOMRect, track: Track, isPlaylistBtn: boolean) => {
      openContextMenu(Math.max(12, rect.right - 224), rect.bottom + 4, track, isPlaylistBtn);
    },
    [openContextMenu]
  );

  return (
    <div
      className={`w-full ${autoHeight ? '' : 'h-full flex-1'} flex flex-col overflow-hidden relative select-none`}
    >
      {/* Slim single-line Controls Bar */}
      {!hideControls && (
        <div className="flex items-center justify-between gap-3 px-2 py-2 mb-1 bg-transparent shrink-0 z-40">
          <div className="flex items-center gap-2 min-w-0">
            {playlistId && (
              <>
                <span className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">
                  Songs
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] tabular-nums font-medium bg-white/[0.07] text-zinc-300">
                  {tracks.length}
                </span>
              </>
            )}
            {isRgSearchActive && (
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold flex items-center gap-1.5 border"
                style={{
                  backgroundColor:
                    'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                  color: 'var(--color-stop-1, #6366f1)',
                }}
              >
                <Volume2 className="w-3 h-3" />
                <span>ReplayGain: Untagged or 0.00 dB</span>
                <button
                  type="button"
                  onClick={() => usePlayerStore.getState().setSearchQuery('')}
                  className="hover:opacity-75 cursor-pointer ml-0.5 text-zinc-300 hover:text-white"
                  title="Clear ReplayGain Filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {selectedTrackIds.length > 1 && (
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold flex items-center gap-1.5"
                style={{
                  backgroundColor:
                    'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)',
                  color: 'var(--color-stop-1, #6366f1)',
                  border: '1px solid color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                }}
              >
                <span>{selectedTrackIds.length} selected</span>
                <button
                  type="button"
                  onClick={() => clearSelection()}
                  className="hover:opacity-75 cursor-pointer ml-0.5"
                  title="Clear Selection"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Sort Dropdown */}
            <div className="relative" ref={sortDropdownRef}>
              <button
                type="button"
                onClick={() => setShowSortMenu((p) => !p)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-all cursor-pointer shadow-sm active:scale-95"
                style={
                  sortState
                    ? {
                        backgroundColor:
                          'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, transparent)',
                        color: 'var(--color-stop-1, #6366f1)',
                        borderColor:
                          'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                      }
                    : {
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        color: '#d4d4d8',
                        borderColor: 'rgba(255, 255, 255, 0.09)',
                      }
                }
                title="Sort songs"
              >
                <ArrowUpDown
                  className="w-3.5 h-3.5"
                  style={{ color: sortState ? 'var(--color-stop-1, #6366f1)' : '#a1a1aa' }}
                />
                <span>{currentSortLabel}</span>
                <ChevronDown
                  className={`w-3 h-3 transition-transform duration-200 ${
                    showSortMenu ? 'rotate-180' : ''
                  }`}
                  style={{ color: sortState ? 'var(--color-stop-1, #6366f1)' : '#a1a1aa' }}
                />
              </button>

              {showSortMenu && (
                <div className="absolute right-0 mt-1.5 min-w-[180px] rounded-xl prism-modal-surface shadow-2xl p-1.5 z-50 animate-in fade-in zoom-in-95 duration-100">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-400 select-none">
                    Sort by
                  </div>
                  {SORT_OPTIONS.map((opt) => {
                    const isActive = sortState?.prop === opt.prop;
                    const currentOrder = isActive ? sortState.order : opt.defaultOrder;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSelectSortOption(opt)}
                        className={`w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer select-none ${
                          isActive
                            ? 'bg-white/[0.08] text-zinc-100 font-medium'
                            : 'text-zinc-300 hover:bg-white/[0.05] hover:text-zinc-100'
                        }`}
                      >
                        <span className="truncate">{opt.label}</span>
                        {isActive &&
                          (currentOrder === 'desc' ? (
                            <ArrowDown
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: 'var(--color-stop-1, #a78bfa)' }}
                            />
                          ) : (
                            <ArrowUp
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: 'var(--color-stop-1, #a78bfa)' }}
                            />
                          ))}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setShowConfigModal((p) => !p)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-200 hover:text-white transition-all cursor-pointer active:scale-95"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-400" />
                <span>Grid Customization</span>
              </button>

              <ColumnConfigModal
                isOpen={showConfigModal}
                onClose={() => setShowConfigModal(false)}
                density={trackGridDensity}
                onDensityChange={setTrackGridDensity}
                showSubArtistUnderTitle={showSubArtistUnderTitle}
                onToggleSubArtist={setShowSubArtistUnderTitle}
                onResetGrid={handleResetGrid}
                visibleTrackColumns={visibleTrackColumns}
                onToggleColumn={handleToggleColumn}
              />
            </div>
          </div>
        </div>
      )}

      {/* Main Native Virtualized Table Container */}
      <GridErrorBoundary onReset={() => setContainerWidth((w) => w + 1)}>
        {tracks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center gap-3 glass-card rounded-2xl border border-dashed border-white/10 my-4 select-none">
            <div className="w-14 h-14 rounded-full bg-zinc-800/80 flex items-center justify-center text-zinc-500">
              {isLikedView ? (
                <Heart
                  className="w-8 h-8 fill-pink-500/20"
                  style={{ color: 'var(--color-stop-1, #ec4899)' }}
                />
              ) : (
                <Music className="w-8 h-8" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              )}
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">
                {isLikedView ? 'No liked songs yet' : 'No tracks available'}
              </h3>
              <p className="text-xs text-zinc-400 mt-1 max-w-sm">
                {isLikedView
                  ? 'Songs you mark as favorite will appear here.'
                  : 'There are no songs to display in this list.'}
              </p>
            </div>
          </div>
        ) : (
          <div className={autoHeight ? 'w-full flex flex-col relative' : 'flex-1 min-h-0 flex flex-col relative'}>
            {/* Column Header ABOVE scroll container so scrolled rows never bleed behind it */}
            <div
              ref={headerRef}
              role="row"
              className="shrink-0 z-20 mx-1 mb-1 grid items-center h-8 rounded-lg bg-white/[0.03] backdrop-blur-md border border-white/[0.06] text-[11px] font-medium tracking-wider text-zinc-400 select-none"
              style={{ gridTemplateColumns }}
            >
              {orderedVisibleColumnIds.map((colId) => {
                const isOrder = colId === 'order';
                const isDuration = colId === 'duration';
                const isIconCol = ACTION_ICON_COLS.has(colId);
                const isResizable = !NON_RESIZABLE_COLS.has(colId);
                const isDraggable = !LOCKED_COLUMN_IDS.includes(colId) && !isIconCol;
                const isSorted =
                  sortState?.prop === colId ||
                  (colId === 'date' && sortState?.prop === 'year') ||
                  (colId === 'duration' && sortState?.prop === 'duration_secs');
                const sortOrder = isSorted ? sortState?.order : undefined;
                const isDropLeft = dropTarget?.colId === colId && dropTarget.side === 'left';
                const isDropRight = dropTarget?.colId === colId && dropTarget.side === 'right';

                return (
                  <div
                    key={colId}
                    role="columnheader"
                    draggable={isDraggable}
                    onDragStart={(e) => handleColDragStart(e, colId)}
                    onDragOver={(e) => handleColDragOver(e, colId)}
                    onDrop={(e) => handleColDrop(e, colId)}
                    onDragEnd={handleColDragEnd}
                    onClick={() => handleHeaderClick(colId)}
                    className={`relative h-full flex items-center gap-1 min-w-0 transition-colors ${
                      isIconCol
                        ? 'justify-center'
                        : isOrder
                        ? 'justify-center cursor-pointer hover:text-white'
                        : isDuration
                        ? 'justify-end pr-3 cursor-pointer hover:text-white'
                        : 'justify-start pr-2 cursor-pointer hover:text-white'
                    } ${draggedColId === colId ? 'opacity-40' : ''}`}
                    title={!isIconCol ? `Sort by ${COLUMN_LABELS[colId]}` : undefined}
                  >
                    {isDropLeft && (
                      <div
                        className="absolute left-0 top-1 bottom-1 w-0.5 rounded-full pointer-events-none z-30"
                        style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                      />
                    )}
                    {isDropRight && (
                      <div
                        className="absolute right-0 top-1 bottom-1 w-0.5 rounded-full pointer-events-none z-30"
                        style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                      />
                    )}

                    {isDuration ? (
                      <>
                        {sortOrder === 'asc' && (
                          <ChevronUp
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--color-stop-1, #6366f1)' }}
                          />
                        )}
                        {sortOrder === 'desc' && (
                          <ChevronDown
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--color-stop-1, #6366f1)' }}
                          />
                        )}
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                      </>
                    ) : isIconCol ? null : isOrder ? (
                      <span className="flex items-center gap-0.5">
                        #
                        {sortOrder === 'asc' && (
                          <ChevronUp
                            className="w-3 h-3 shrink-0"
                            style={{ color: 'var(--color-stop-1, #6366f1)' }}
                          />
                        )}
                        {sortOrder === 'desc' && (
                          <ChevronDown
                            className="w-3 h-3 shrink-0"
                            style={{ color: 'var(--color-stop-1, #6366f1)' }}
                          />
                        )}
                      </span>
                    ) : (
                      <>
                        <span className="truncate">{COLUMN_LABELS[colId]}</span>
                        {sortOrder === 'asc' && (
                          <ChevronUp
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--color-stop-1, #6366f1)' }}
                          />
                        )}
                        {sortOrder === 'desc' && (
                          <ChevronDown
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--color-stop-1, #6366f1)' }}
                          />
                        )}
                      </>
                    )}

                    {isResizable && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => handleResizePointerDown(e, colId)}
                        onPointerMove={handleResizePointerMove}
                        onPointerUp={handleResizePointerUp}
                        onDoubleClick={(e) => handleResizeDoubleClick(e, colId)}
                        className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize z-20 group/resizer flex justify-end"
                        title="Drag to resize • Double-click to auto-fit"
                      >
                        <div className="w-px h-full bg-transparent group-hover/resizer:bg-[var(--color-stop-1,#6366f1)] transition-colors" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Live 1px vertical resize guide line spanning header + body */}
            {activeResize && (
              <div
                className="pointer-events-none absolute top-0 bottom-0 z-50 w-px"
                style={{
                  left: activeResize.guideX + 4,
                  backgroundColor: 'var(--color-stop-1, #6366f1)',
                  boxShadow: '0 0 6px var(--color-stop-1, #6366f1)',
                }}
              />
            )}

            <div
              ref={scrollContainerRef}
              tabIndex={0}
              onKeyDown={onKeyDown}
              onScroll={handleScroll}
              onClick={(e) => {
                if (e.target === scrollContainerRef.current) {
                  clearSelection();
                }
              }}
              className={
                autoHeight
                  ? 'w-full relative outline-none'
                  : 'flex-1 w-full relative outline-none overflow-y-auto overflow-x-hidden custom-scrollbar'
              }
              style={autoHeight ? undefined : { minHeight: 0 }}
            >
              {/* Virtualized Row Viewport */}
              <div
                role="rowgroup"
                className="relative w-full"
                style={{ height: totalContentHeight }}
              >
                {visibleRows.map((track, offset) => {
                  const idx = startIndex + offset;
                  const isCurrentPlaying = currentTrack?.id === track.id;
                  const isSelected = selectedSet.has(track.id);

                  return (
                    <TrackRow
                      key={track.id}
                      track={track}
                      idx={idx}
                      originalIndex={originalIndexMap.get(track.id) ?? idx + 1}
                      isCurrentPlaying={isCurrentPlaying}
                      isPlaying={isCurrentPlaying && isPlaying}
                      isSelected={isSelected}
                      isLiked={likedSet.has(track.id)}
                      isLinked={linkedSet.has(track.id)}
                      orderedVisibleColumnIds={orderedVisibleColumnIds}
                      gridTemplateColumns={gridTemplateColumns}
                      rowHeight={rowHeight}
                      autoHeight={autoHeight}
                      trackGridDensity={trackGridDensity}
                      showSubArtistUnderTitle={showSubArtistUnderTitle}
                      trimmedSearchQuery={trimmedSearchQuery}
                      artistSplitOptions={artistSplitOptions}
                      orderCfg={orderCfg}
                      actionCfg={actionCfg}
                      onRowClick={handleRowClick}
                      onRowDoubleClick={handleRowDoubleClick}
                      onRowContextMenu={handleRowContextMenu}
                      onRowDragStart={handleTrackDragStart}
                      onPlayTrack={handleRowPlayToggle}
                      onToggleLike={handleRowToggleLike}
                      onQueueAction={handleRowQueueAction}
                      onOpenMenuForTrack={handleOpenMenuForTrack}
                      onNavigateToArtist={navigateToArtist}
                      onNavigateToAlbum={navigateToAlbum}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </GridErrorBoundary>

      {/* Context Menu Overlay */}
      {contextMenu &&
        createPortal(
          (() => {
            const isMulti = contextMenu.tracks.length > 1;
            const primaryTrack = contextMenu.tracks[0];
            const menuWidth = 224;
            const menuEstimatedHeight = isMulti
              ? 280
              : playlistId && onRemoveFromPlaylist
              ? 360
              : 310;
            const openUpward = contextMenu.y > window.innerHeight - (menuEstimatedHeight + 80);
            const left = Math.max(12, Math.min(contextMenu.x, window.innerWidth - menuWidth - 12));
            const isNearRightEdge = left > window.innerWidth - 480;
            const posStyle: React.CSSProperties = openUpward
              ? {
                  bottom: Math.max(16, window.innerHeight - contextMenu.y),
                  left,
                  transformOrigin: 'bottom left',
                }
              : {
                  top: Math.max(12, Math.min(contextMenu.y, window.innerHeight - menuEstimatedHeight - 12)),
                  left,
                  transformOrigin: 'top left',
                };

            const handleItemHover = (e: React.MouseEvent<HTMLElement>, isHover: boolean) => {
              e.currentTarget.style.backgroundColor = isHover
                ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)'
                : '';
            };

            const isLiked = isMulti
              ? contextMenu.tracks.every((t) => likedSet.has(t.id))
              : likedSet.has(primaryTrack.id);

            return (
              <div
                className="fixed inset-0 z-50 pointer-events-auto context-menu-container"
              onClick={() => setContextMenu(null)}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu(null);
              }}
            >
              <div
                style={{
                  ...posStyle,
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 8%, #141416)',
                  borderColor:
                    'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, rgba(255, 255, 255, 0.12))',
                  boxShadow:
                    '0 12px 36px -4px rgba(0, 0, 0, 0.7), 0 0 16px color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                  backdropFilter: 'blur(24px)',
                }}
                className="fixed z-50 w-56 border rounded-xl p-1.5 flex flex-col gap-1 text-xs text-zinc-300 animate-in fade-in zoom-in-95 duration-100"
                onClick={(e) => e.stopPropagation()}
              >
                <div
                  className="px-2.5 py-1 text-[11px] font-bold text-zinc-300 border-b truncate flex items-center justify-between"
                  style={{
                    borderColor:
                      'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.08))',
                  }}
                >
                  <span className="truncate">
                    {isMulti ? `${contextMenu.tracks.length} Songs Selected` : primaryTrack.title}
                  </span>
                  {isMulti && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 tabular-nums text-zinc-400">
                      {contextMenu.tracks.length}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    playTrack(isMulti ? contextMenu.tracks[0] : primaryTrack, sortedTracksRef.current);
                    setContextMenu(null);
                  }}
                  onMouseEnter={(e) => handleItemHover(e, true)}
                  onMouseLeave={(e) => handleItemHover(e, false)}
                  className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                >
                  <Play className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                  <span>{isMulti ? 'Play Selection' : 'Play Now'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (isMulti) addTracksToQueue(contextMenu.tracks);
                    else addToQueue(primaryTrack);
                    setContextMenu(null);
                  }}
                  onMouseEnter={(e) => handleItemHover(e, true)}
                  onMouseLeave={(e) => handleItemHover(e, false)}
                  className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                >
                  <ListEnd className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                  <span>
                    {isMulti ? `Add ${contextMenu.tracks.length} to Queue` : 'Add to Queue'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (isMulti) playNextTracks(contextMenu.tracks);
                    else playNext(primaryTrack);
                    setContextMenu(null);
                  }}
                  onMouseEnter={(e) => handleItemHover(e, true)}
                  onMouseLeave={(e) => handleItemHover(e, false)}
                  className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                >
                  <ListPlus className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                  <span>
                    {isMulti ? `Play ${contextMenu.tracks.length} Next` : 'Play Next'}
                  </span>
                </button>

                {/* Add to Playlist with Submenu */}
                <div
                  className="relative"
                  onMouseEnter={handlePlaylistSubmenuEnter}
                  onMouseLeave={handlePlaylistSubmenuLeave}
                >
                  <button
                    type="button"
                    onClick={() => setPlaylistSubmenuOpen((p) => !p)}
                    onMouseEnter={(e) => handleItemHover(e, true)}
                    onMouseLeave={(e) => handleItemHover(e, false)}
                    className="flex items-center justify-between w-full px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                  >
                    <div className="flex items-center gap-2.5">
                      <PlusCircle
                        className="w-4 h-4"
                        style={{ color: 'var(--color-stop-1, #6366f1)' }}
                      />
                      <span>Add to Playlist</span>
                    </div>
                    <ChevronDown className="w-3.5 h-3.5 -rotate-90 text-zinc-400" />
                  </button>

                  {playlistSubmenuOpen && (
                    <div
                      onMouseEnter={handlePlaylistSubmenuEnter}
                      onMouseLeave={handlePlaylistSubmenuLeave}
                      style={{
                        backgroundColor:
                          'color-mix(in srgb, var(--color-stop-1, #6366f1) 10%, #141416)',
                        borderColor:
                          'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, rgba(255, 255, 255, 0.12))',
                        boxShadow:
                          '0 12px 36px -4px rgba(0, 0, 0, 0.7), 0 0 16px color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                        backdropFilter: 'blur(24px)',
                      }}
                      className={`absolute top-0 ${
                        isNearRightEdge
                          ? "right-full mr-1 before:absolute before:-right-3 before:inset-y-0 before:w-3 before:content-['']"
                          : "left-full ml-1 before:absolute before:-left-3 before:inset-y-0 before:w-3 before:content-['']"
                      } w-48 border rounded-xl p-1.5 flex flex-col gap-0.5 text-xs text-zinc-300 z-50 shadow-2xl max-h-60 overflow-y-auto custom-scrollbar animate-in fade-in zoom-in-95 duration-100`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div
                        className="px-2 py-1 text-[10px] font-semibold text-zinc-400 border-b uppercase tracking-wider"
                        style={{
                          borderColor:
                            'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.08))',
                        }}
                      >
                        Your Playlists
                      </div>

                      {playlists.length === 0 ? (
                        <div className="px-2 py-2 text-zinc-500 italic text-[11px]">
                          No playlists yet
                        </div>
                      ) : (
                        playlists.map((pl) => {
                          const plTrackSet = playlistTrackSets.get(pl.id);
                          const allInPlaylist = Boolean(
                            plTrackSet && contextMenu.tracks.every((t) => plTrackSet.has(t.id))
                          );
                          return (
                            <button
                              key={pl.id}
                              type="button"
                              onClick={() => {
                                addTracksToPlaylist(
                                  pl.id,
                                  contextMenu.tracks.map((t) => t.id)
                                );
                                setContextMenu(null);
                              }}
                              onMouseEnter={(e) => handleItemHover(e, true)}
                              onMouseLeave={(e) => handleItemHover(e, false)}
                              className="flex items-center justify-between w-full px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer text-zinc-200 hover:text-white"
                            >
                              <span className="truncate pr-2">{pl.name}</span>
                              {allInPlaylist && (
                                <span className="flex items-center justify-center shrink-0 w-4 h-4 ml-1.5">
                                  <Check
                                    className="w-3.5 h-3.5"
                                    style={{ color: 'var(--color-stop-1, #6366f1)' }}
                                  />
                                </span>
                              )}
                            </button>
                          );
                        })
                      )}

                      <div
                        className="border-t my-0.5"
                        style={{
                          borderColor:
                            'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.08))',
                        }}
                      />

                      <button
                        type="button"
                        onClick={() => {
                          setNewPlaylistTracks(contextMenu.tracks);
                          setContextMenu(null);
                          setPlaylistSubmenuOpen(false);
                        }}
                        onMouseEnter={(e) => handleItemHover(e, true)}
                        onMouseLeave={(e) => handleItemHover(e, false)}
                        className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer font-medium"
                        style={{ color: 'var(--color-stop-1, #6366f1)' }}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>New Playlist...</span>
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (isMulti) {
                      likeMultipleTracks(
                        contextMenu.tracks.map((t) => t.id),
                        !isLiked
                      );
                    } else {
                      toggleLikeTrack(primaryTrack.id);
                    }
                    setContextMenu(null);
                  }}
                  onMouseEnter={(e) => handleItemHover(e, true)}
                  onMouseLeave={(e) => handleItemHover(e, false)}
                  className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                >
                  <Heart
                    className={`w-4 h-4 ${
                      isLiked ? 'fill-pink-500 text-pink-500' : 'text-zinc-400'
                    }`}
                    style={!isLiked ? { color: 'var(--color-stop-1, #6366f1)' } : undefined}
                  />
                  <span>
                    {isMulti
                      ? isLiked
                        ? 'Unlike All'
                        : 'Like All'
                      : isLiked
                      ? 'Unlike'
                      : 'Like'}
                  </span>
                </button>

                {!isMulti && (
                  <>
                    {(() => {
                      const isTrackLinked = usePlayerStore.getState().isTrackLinked;
                      const currentIdx = trackIndexById.get(primaryTrack.id) ?? -1;
                      const nextTrack =
                        currentIdx >= 0 && currentIdx < tracks.length - 1
                          ? tracks[currentIdx + 1]
                          : null;
                      const isLinkedSong = isTrackLinked(primaryTrack.id);

                      return (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setInfoModalTrack(primaryTrack);
                              setContextMenu(null);
                            }}
                            onMouseEnter={(e) => handleItemHover(e, true)}
                            onMouseLeave={(e) => handleItemHover(e, false)}
                            className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                            title="Open track details and edit multi-song suite sequence"
                          >
                            <Link2
                              className="w-4 h-4"
                              style={{ color: 'var(--color-stop-1, #6366f1)' }}
                            />
                            <span className="truncate">
                              {isLinkedSong
                                ? 'Edit Linked Suite...'
                                : 'Link to Song / Create Suite...'}
                            </span>
                          </button>

                          {isLinkedSong && (
                            <button
                              type="button"
                              onClick={() => {
                                usePlayerStore.getState().playLinkedSuite(primaryTrack.id);
                                setContextMenu(null);
                              }}
                              onMouseEnter={(e) => handleItemHover(e, true)}
                              onMouseLeave={(e) => handleItemHover(e, false)}
                              className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                              title="Play this linked suite from the beginning"
                            >
                              <Play
                                className="w-4 h-4 fill-current"
                                style={{ color: 'var(--color-stop-1, #6366f1)' }}
                              />
                              <span className="truncate">Play Linked Suite</span>
                            </button>
                          )}

                          {nextTrack && (
                            <button
                              type="button"
                              onClick={() => {
                                usePlayerStore
                                  .getState()
                                  .addTrackToChain(primaryTrack.id, nextTrack.id, 'after');
                                setContextMenu(null);
                              }}
                              onMouseEnter={(e) => handleItemHover(e, true)}
                              onMouseLeave={(e) => handleItemHover(e, false)}
                              className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                              title={`Link to play seamlessly into "${nextTrack.title}"`}
                            >
                              <Link2
                                className="w-4 h-4"
                                style={{ color: 'var(--color-stop-1, #6366f1)' }}
                              />
                              <span className="truncate">Link to Next Song</span>
                            </button>
                          )}

                          {isLinkedSong && (
                            <button
                              type="button"
                              onClick={() => {
                                usePlayerStore.getState().unlinkChain(primaryTrack.id);
                                setContextMenu(null);
                              }}
                              onMouseEnter={(e) => handleItemHover(e, true)}
                              onMouseLeave={(e) => handleItemHover(e, false)}
                              className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                            >
                              <Unlink
                                className="w-4 h-4"
                                style={{ color: 'var(--color-stop-1, #6366f1)' }}
                              />
                              <span>Unlink Song Suite</span>
                            </button>
                          )}
                        </>
                      );
                    })()}

                    <button
                      type="button"
                      onClick={() => {
                        setInfoModalTrack(primaryTrack);
                        setContextMenu(null);
                      }}
                      onMouseEnter={(e) => handleItemHover(e, true)}
                      onMouseLeave={(e) => handleItemHover(e, false)}
                      className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                    >
                      <Info
                        className="w-4 h-4"
                        style={{ color: 'var(--color-stop-1, #6366f1)' }}
                      />
                      <span>Song Details & Specs</span>
                    </button>
                  </>
                )}

                {playlistId && (
                  <button
                    type="button"
                    onClick={() => {
                      if (isMulti) {
                        if (onRemoveFromPlaylist) {
                          contextMenu.tracks.forEach((t) => onRemoveFromPlaylist(t.id));
                        } else {
                          removeTracksFromPlaylistStore(
                            playlistId,
                            contextMenu.tracks.map((t) => t.id)
                          );
                        }
                        clearSelection();
                      } else {
                        if (onRemoveFromPlaylist) {
                          onRemoveFromPlaylist(primaryTrack.id);
                        } else {
                          removeTracksFromPlaylistStore(playlistId, [primaryTrack.id]);
                        }
                      }
                      setContextMenu(null);
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.backgroundColor = 'rgba(239, 68, 68, 0.2)';
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.backgroundColor = '';
                    }}
                    className="flex items-center gap-2 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-red-400 border-t mt-1 pt-2"
                    style={{
                      borderColor:
                        'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.08))',
                    }}
                  >
                    <span>
                      {isMulti
                        ? `Remove ${contextMenu.tracks.length} from Playlist`
                        : 'Remove from Playlist'}
                    </span>
                  </button>
                )}

                {isMulti && (
                  <button
                    type="button"
                    onClick={() => {
                      clearSelection();
                      setContextMenu(null);
                    }}
                    onMouseEnter={(e) => handleItemHover(e, true)}
                    onMouseLeave={(e) => handleItemHover(e, false)}
                    className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-400 hover:text-white border-t mt-0.5 pt-1.5"
                    style={{
                      borderColor:
                        'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.08))',
                    }}
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Deselect All</span>
                  </button>
                )}
              </div>
            </div>
          );
        })(),
        document.body
      )}

      {/* Create Playlist Modal */}
      <CreatePlaylistModal
        isOpen={Boolean(newPlaylistTracks && newPlaylistTracks.length > 0)}
        onClose={() => setNewPlaylistTracks(null)}
        onConfirm={(playlistName) => {
          if (newPlaylistTracks && newPlaylistTracks.length > 0) {
            const trackIdsToAdd = newPlaylistTracks.map((t) => t.id);
            createPlaylist(playlistName);
            setTimeout(() => {
              const latest = usePlayerStore.getState().playlists;
              const created = latest.find((p) => p.name === playlistName);
              if (created) {
                usePlayerStore.getState().addTracksToPlaylist(created.id, trackIdsToAdd);
              }
            }, 50);
            setNewPlaylistTracks(null);
          }
        }}
      />
    </div>
  );
};
