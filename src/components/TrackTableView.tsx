import React, { useState, useRef, useCallback, useMemo, useEffect, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { RevoGrid } from '@revolist/react-datagrid';
import type { ColumnRegular } from '@revolist/revogrid';

// Localized error boundary for the RevoGrid component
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

// Track mounted RevoGrid cell React roots so detached/unmounted cells never leak Fiber trees
const mountedCellRoots = new Map<HTMLElement, ReturnType<typeof createRoot>>();
let pruneScheduled = false;

function schedulePruneDetachedRoots() {
  if (pruneScheduled || mountedCellRoots.size < 64) return;
  pruneScheduled = true;
  setTimeout(() => {
    pruneScheduled = false;
    for (const [el, root] of mountedCellRoots.entries()) {
      if (!el.isConnected) {
        mountedCellRoots.delete(el);
        try {
          root.unmount();
        } catch {}
      }
    }
  }, 500);
}

// Custom React Cell Template adapter with dynamic entity keying.
const createReactCellTemplate = (ReactComponent: React.ComponentType<any>, customProps?: any) => {
  return (h: any, p: any, addition: any) => {
    if (!h) return null;
    const safeP = p || {};
    const colProp = safeP.prop || safeP.column?.prop || '';
    const props = customProps ? { ...customProps, ...safeP, prop: colProp } : { ...safeP, prop: colProp };
    props.addition = addition;
    const trackId = safeP.model?.id || `row-${safeP.rowIndex ?? 0}`;
    const key = `${colProp}-${trackId}`;
    return h('span', {
      key,
      ref: (el: any) => {
        if (el) {
          try {
            if (!el._root) {
              el._root = createRoot(el);
              mountedCellRoots.set(el, el._root);
              schedulePruneDetachedRoots();
            }
            const vNode = createElement(ReactComponent, { ...props, key });
            el._root.render(vNode);
          } catch (err) {
            console.error('Cell render error:', err);
          }
        }
      },
    });
  };
};
import {
  Play,
  Heart,
  ListPlus,
  ListEnd,
  PlusCircle,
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
import { usePlayerStore, TrackColumnId, GridSortState } from '../store/usePlayerStore';
import { getTrackArtists, normalizeArtistKey } from '../utils/artistParser';
import { getCachedTrackThumb, loadTrackThumb } from '../utils/useTrackArt';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  useTrackTableState,
  calculateColumnWidths,
  enforceBrickWallResize,
  DENSITY_ROW_HEIGHTS,
  DEFAULT_COLUMN_WIDTHS,
  MIN_COLUMN_WIDTHS,
  ACTION_DENSITY_CONFIG,
  ORDER_DENSITY_CONFIG,
  DEFAULT_COLUMN_ORDER,
} from '../hooks/useTrackTableState';
import { ColumnConfigModal } from './ColumnConfigModal';
import { CreatePlaylistModal } from './CreatePlaylistModal';

interface TrackTableViewProps {
  tracks: Track[];
  playlistId?: string;
  onRemoveFromPlaylist?: (trackId: string) => void;
  hideControls?: boolean;
  autoHeight?: boolean;
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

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

const formatDuration = (secs: number) => {
  if (!secs || isNaN(secs)) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
};

const SORT_OPTIONS: { id: string; label: string; prop: string; defaultOrder: 'asc' | 'desc' }[] = [
  { id: 'title', label: 'Title', prop: 'title', defaultOrder: 'asc' },
  { id: 'order', label: 'Recently added', prop: 'order', defaultOrder: 'desc' },
  { id: 'artist', label: 'Artist', prop: 'artist', defaultOrder: 'asc' },
  { id: 'album', label: 'Album', prop: 'album', defaultOrder: 'asc' },
];

const handleTrackDragStart = (e: React.DragEvent, track: Track) => {
  if (!track || !track.id) return;
  const store = usePlayerStore.getState();
  const selectedTrackIds = store.selectedTrackIds || [];
  const isMulti = selectedTrackIds.includes(track.id) && selectedTrackIds.length > 1;
  const idsToDrag = isMulti ? selectedTrackIds : [track.id];

  e.dataTransfer.setData(
    'text/plain',
    JSON.stringify({ type: 'tracks', ids: idsToDrag })
  );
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
  e.dataTransfer.setDragImage(ghost, 20, 15);
  setTimeout(() => {
    if (document.body.contains(ghost)) {
      document.body.removeChild(ghost);
    }
  }, 0);
};

const handleCellClick = (e: React.MouseEvent, track: Track) => {
  if (!track || !track.id) return;
  if ((e.target as HTMLElement)?.closest('button') || (e.target as HTMLElement)?.closest('a')) {
    return;
  }
  const evt = new CustomEvent('prism-row-select', {
    bubbles: true,
    composed: true,
    detail: {
      track,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey || e.metaKey,
    },
  });
  (e.currentTarget || window).dispatchEvent(evt);
};

const handleCellContextMenu = (e: React.MouseEvent, track: Track, openPlaylistSubmenu = false) => {
  e.preventDefault();
  if (!track || !track.id) return;
  const store = usePlayerStore.getState();
  const selectedTrackIds = store.selectedTrackIds || [];
  const selectedSet = new Set(selectedTrackIds);

  let contextTracks: Track[] = [track];
  if (selectedSet.has(track.id) && selectedTrackIds.length > 1) {
    contextTracks = getSelectedContextTracks(track);
  } else if (!selectedSet.has(track.id)) {
    store.selectSingleTrack(track.id);
  }

  const evt = new CustomEvent('prism-open-context-menu', {
    bubbles: true,
    composed: true,
    detail: {
      x: e.clientX,
      y: e.clientY,
      tracks: contextTracks,
      openPlaylistSubmenu,
    },
  });
  (e.currentTarget || window).dispatchEvent(evt);
};

// Ultra-fast native Stencil VNode template for pure text/metadata cells.
// Eliminates hundreds of React 18 Roots, DOM allocations, and render queues during table scrolling.
const createTextCellTemplate = (
  getText: (track: Track) => string,
  options?: { alignRight?: boolean; isMono?: boolean }
) => {
  return (h: any, p: any) => {
    if (!h) return null;
    const model = p?.model;
    const track = (model || {}) as Track;
    if (!track.id || model?.__isSpacer) return null;
    const text = getText(track);
    const density = usePlayerStore.getState().trackGridDensity;
    const fontSizeClass =
      density === 'massive' ? 'text-base' : density === 'huge' ? 'text-sm' : 'text-xs';
    const fontClass = options?.isMono ? 'font-mono' : '';
    const justifyClass = options?.alignRight ? 'justify-end pr-2 text-right' : 'justify-start';

    return h(
      'div',
      {
        class: `flex items-center h-full w-full min-w-0 ${justifyClass} cursor-grab active:cursor-grabbing`,
        draggable: true,
        onDragStart: (e: any) => handleTrackDragStart(e, track),
        onClick: (e: any) => handleCellClick(e, track),
        onContextMenu: (e: any) => handleCellContextMenu(e, track),
        onDblClick: (e: any) => dispatchPlayTrack(track, e),
      },
      [
        h(
          'span',
          {
            class: `truncate text-zinc-400 ${fontSizeClass} ${fontClass} ${options?.alignRight ? 'text-right' : ''}`,
          },
          text
        ),
      ]
    );
  };
};

const stencilSvg = (
  h: any,
  className: string,
  elements: Array<[string, Record<string, string>]>,
  style?: Record<string, string>,
  fill = 'none'
) =>
  h(
    'svg',
    {
      xmlns: 'http://www.w3.org/2000/svg',
      viewBox: '0 0 24 24',
      fill,
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      class: className,
      style,
    },
    elements.map(([tag, attrs]) => h(tag, attrs))
  );

const SVG_PLAY: Array<[string, Record<string, string>]> = [['polygon', { points: '6 3 20 12 6 21 6 3' }]];
const SVG_PAUSE: Array<[string, Record<string, string>]> = [
  ['rect', { x: '14', y: '4', width: '4', height: '16', rx: '1' }],
  ['rect', { x: '6', y: '4', width: '4', height: '16', rx: '1' }],
];
const SVG_HEART: Array<[string, Record<string, string>]> = [
  [
    'path',
    {
      d: 'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
    },
  ],
];
const SVG_LIST_PLUS: Array<[string, Record<string, string>]> = [
  ['path', { d: 'M11 12H3' }],
  ['path', { d: 'M16 6H3' }],
  ['path', { d: 'M16 18H3' }],
  ['path', { d: 'M18 9v6' }],
  ['path', { d: 'M21 12h-6' }],
];
const SVG_LIST_END: Array<[string, Record<string, string>]> = [
  ['path', { d: 'M16 12H3' }],
  ['path', { d: 'M16 6H3' }],
  ['path', { d: 'M10 18H3' }],
  ['path', { d: 'M21 6v10a2 2 0 0 1-2 2h-5' }],
  ['path', { d: 'm16 16-2 2 2 2' }],
];
const SVG_PLUS_CIRCLE: Array<[string, Record<string, string>]> = [
  ['circle', { cx: '12', cy: '12', r: '10' }],
  ['path', { d: 'M8 12h8' }],
  ['path', { d: 'M12 8v8' }],
];
const SVG_MORE_VERTICAL: Array<[string, Record<string, string>]> = [
  ['circle', { cx: '12', cy: '12', r: '1' }],
  ['circle', { cx: '12', cy: '5', r: '1' }],
  ['circle', { cx: '12', cy: '19', r: '1' }],
];

const dispatchPlayTrack = (track: Track, e?: { currentTarget?: EventTarget | null }) => {
  const target = e?.currentTarget || window;
  target.dispatchEvent(
    new CustomEvent('prism-play-track', { bubbles: true, composed: true, detail: { track } })
  );
};

const getSelectedContextTracks = (track: Track): Track[] => {
  const store = usePlayerStore.getState();
  const selectedTrackIds = store.selectedTrackIds || [];
  if (selectedTrackIds.length > 1 && selectedTrackIds.includes(track.id)) {
    const allTracks = store.tracks || [];
    const byId = new Map<string, Track>();
    for (let i = 0; i < allTracks.length; i++) byId.set(allTracks[i].id, allTracks[i]);
    const result: Track[] = [];
    for (let i = 0; i < selectedTrackIds.length; i++) {
      const id = selectedTrackIds[i];
      const found = byId.get(id) || (track.id === id ? track : null);
      if (found) result.push(found);
    }
    return result;
  }
  return [track];
};

const createOrderCellTemplate = () => (h: any, p: any) => {
  if (!h) return null;
  const model = p?.model;
  const track = (model || {}) as Track;
  if (!track.id || model?.__isSpacer) return null;

  const store = usePlayerStore.getState();
  const isCurrentPlaying = store.currentTrack?.id === track.id;
  const isPlaying = store.isPlaying;
  const config = ORDER_DENSITY_CONFIG[store.trackGridDensity] || ORDER_DENSITY_CONFIG.normal;
  const accentStyle = { color: 'var(--color-stop-1, #6366f1)' };

  return h(
    'div',
    {
      draggable: true,
      onDragStart: (e: any) => handleTrackDragStart(e, track),
      onClick: (e: any) => handleCellClick(e, track),
      onContextMenu: (e: any) => handleCellContextMenu(e, track),
      onDblClick: (e: any) => {
        if ((e.target as HTMLElement)?.closest('button')) return;
        dispatchPlayTrack(track, e);
      },
      class: 'w-full h-full flex items-center justify-center font-mono text-zinc-400 cursor-grab active:cursor-grabbing',
    },
    [
      h(
        'button',
        {
          type: 'button',
          onClick: (e: any) => {
            e.stopPropagation();
            if (usePlayerStore.getState().currentTrack?.id === track.id) {
              usePlayerStore.getState().togglePlay();
            } else {
              dispatchPlayTrack(track, e);
            }
          },
          onDblClick: (e: any) => e.stopPropagation(),
          class: `${config.buttonClass} rounded-full flex items-center justify-center transition-transform hover:scale-105 cursor-pointer`,
        },
        isCurrentPlaying
          ? [
              stencilSvg(
                h,
                `${config.iconClass} fill-current ${isPlaying ? '' : 'ml-0.5'}`,
                isPlaying ? SVG_PAUSE : SVG_PLAY,
                accentStyle,
                'currentColor'
              ),
            ]
          : [
              h(
                'span',
                { class: `group-hover/row:hidden text-zinc-400 font-medium ${config.textClass}` },
                String(model?.order ?? ((p?.rowIndex ?? 0) + 1))
              ),
              stencilSvg(
                h,
                `${config.iconClass} hidden group-hover/row:block fill-current ml-0.5`,
                SVG_PLAY,
                accentStyle,
                'currentColor'
              ),
            ]
      ),
    ]
  );
};

const buildStencilArtistLinks = (
  h: any,
  track: Track,
  className: string,
  fallbackClassName: string
) => {
  const store = usePlayerStore.getState();
  const artists = getTrackArtists(track, {
    trackArtistOverrides: store.trackArtistOverrides,
    artistStringOverrides: store.artistStringOverrides,
    knownCommaArtists: store.knownCommaArtists,
    verifiedCommaArtistsCache: store.verifiedCommaArtistsCache,
  });
  const isSingleUnknown =
    artists.length === 1 && normalizeArtistKey(artists[0]) === 'unknown artist';
  if (isSingleUnknown) {
    return [
      h(
        'span',
        {
          class: `truncate ${fallbackClassName}`,
        },
        'Unknown Artist'
      ),
    ];
  }

  const children: any[] = [];
  for (let i = 0; i < artists.length; i++) {
    const artistName = artists[i];
    if (i > 0) {
      children.push(
        h(
          'span',
          {
            class: 'text-zinc-500 shrink-0',
          },
          ', '
        )
      );
    }
    children.push(
      h(
        'span',
        {
          title: artistName,
          onClick: (e: any) => {
            e.stopPropagation();
            usePlayerStore.getState().navigateToArtist(artistName);
          },
          class: `hover:underline hover:text-indigo-400 cursor-pointer ${className}`,
        },
        artistName
      )
    );
  }
  return [
    h(
      'span',
      {
        title: artists.join(', '),
        class: 'truncate min-w-0 max-w-full inline-block',
      },
      children
    ),
  ];
};

const createNavLinkCellTemplate = (field: 'artist' | 'album') => (h: any, p: any) => {
  if (!h) return null;
  const model = p?.model;
  const track = (model || {}) as Track;
  if (!track.id || model?.__isSpacer) return null;
  const density = usePlayerStore.getState().trackGridDensity;
  const sizeClass = density === 'massive' ? 'text-base' : density === 'huge' ? 'text-sm' : 'text-xs';

  const cellContent =
    field === 'artist'
      ? buildStencilArtistLinks(
          h,
          track,
          `text-zinc-300 ${sizeClass}`,
          `text-zinc-400 ${sizeClass}`
        )
      : (() => {
          const value = track.album;
          const hasLink = Boolean(value && value !== 'Unknown Album');
          return [
            hasLink
              ? h(
                  'span',
                  {
                    title: value,
                    onClick: (e: any) => {
                      e.stopPropagation();
                      usePlayerStore.getState().navigateToAlbum(value);
                    },
                    class: `truncate text-zinc-400 hover:underline hover:text-indigo-400 cursor-pointer min-w-0 max-w-full ${sizeClass}`,
                  },
                  value
                )
              : h(
                  'span',
                  {
                    class: `truncate text-zinc-500 ${sizeClass}`,
                  },
                  value || '—'
                ),
          ];
        })();

  return h(
    'div',
    {
      draggable: true,
      onDragStart: (e: any) => handleTrackDragStart(e, track),
      onClick: (e: any) => handleCellClick(e, track),
      onContextMenu: (e: any) => handleCellContextMenu(e, track),
      onDblClick: (e: any) => {
        if ((e.target as HTMLElement)?.closest('a') || (e.target as HTMLElement)?.closest('button')) return;
        dispatchPlayTrack(track, e);
      },
      class: 'flex items-center h-full w-full min-w-0 overflow-hidden cursor-grab active:cursor-grabbing',
    },
    cellContent
  );
};

const createFavoriteCellTemplate = () => (h: any, p: any) => {
  if (!h) return null;
  const model = p?.model;
  const track = (model || {}) as Track;
  if (!track.id || model?.__isSpacer) return null;
  const store = usePlayerStore.getState();
  const isLiked = getLikedTrackIdSet(store.likedTrackIds).has(track.id);
  const config = ACTION_DENSITY_CONFIG[store.trackGridDensity] || ACTION_DENSITY_CONFIG.normal;

  return h('div', { class: 'w-full h-full flex items-center justify-center' }, [
    h(
      'button',
      {
        type: 'button',
        title: isLiked ? 'Unlike' : 'Like',
        onClick: (e: any) => {
          e.stopPropagation();
          const s = usePlayerStore.getState();
          const selected = s.selectedTrackIds || [];
          if (selected.length > 1 && selected.includes(track.id)) {
            const likedSet = getLikedTrackIdSet(s.likedTrackIds);
            const allLiked = selected.every((id) => likedSet.has(id));
            s.likeMultipleTracks(selected, !allLiked);
          } else {
            s.toggleLikeTrack(track.id);
          }
        },
        onDblClick: (e: any) => e.stopPropagation(),
        class: `${config.buttonClass} rounded-lg transition-all cursor-pointer flex items-center justify-center ${
          isLiked
            ? 'text-pink-500 hover:scale-110'
            : 'text-zinc-500 opacity-0 group-hover/row:opacity-100 hover:text-white hover:bg-white/10'
        }`,
      },
      [
        stencilSvg(
          h,
          `${config.iconClass} ${isLiked ? 'fill-pink-500' : ''}`,
          SVG_HEART,
          undefined,
          isLiked ? 'currentColor' : 'none'
        ),
      ]
    ),
  ]);
};

const createQueueActionCellTemplate = (mode: 'playNext' | 'addToQueue') => (h: any, p: any) => {
  if (!h) return null;
  const model = p?.model;
  const track = (model || {}) as Track;
  if (!track.id || model?.__isSpacer) return null;
  const config = ACTION_DENSITY_CONFIG[usePlayerStore.getState().trackGridDensity] || ACTION_DENSITY_CONFIG.normal;
  const isPlayNext = mode === 'playNext';

  return h('div', { class: 'w-full h-full flex items-center justify-center' }, [
    h(
      'button',
      {
        type: 'button',
        title: isPlayNext ? 'Play Next' : 'Add to Queue',
        onClick: (e: any) => {
          e.stopPropagation();
          const s = usePlayerStore.getState();
          const contextTracks = getSelectedContextTracks(track);
          if (contextTracks.length > 1) {
            if (isPlayNext) s.playNextTracks(contextTracks);
            else s.addTracksToQueue(contextTracks);
          } else {
            if (isPlayNext) s.playNext(track);
            else s.addToQueue(track);
          }
          const btn = e.currentTarget as HTMLButtonElement | null;
          if (btn) {
            btn.classList.add('!opacity-100', '!text-emerald-400', '!bg-emerald-500/15');
            setTimeout(() => {
              btn.classList.remove('!opacity-100', '!text-emerald-400', '!bg-emerald-500/15');
            }, 900);
          }
        },
        onDblClick: (e: any) => e.stopPropagation(),
        class: `${config.buttonClass} rounded-lg text-zinc-400 opacity-0 group-hover/row:opacity-100 hover:text-white hover:bg-white/10 transition-all cursor-pointer flex items-center justify-center`,
      },
      [stencilSvg(h, config.iconClass, isPlayNext ? SVG_LIST_PLUS : SVG_LIST_END)]
    ),
  ]);
};

const SVG_LINK2: Array<[string, Record<string, string>]> = [
  ['path', { d: 'M9 17H7A5 5 0 0 1 7 7h2' }],
  ['path', { d: 'M15 7h2a5 5 0 1 1 0 10h-2' }],
  ['line', { x1: '8', x2: '16', y1: '12', y2: '12' }],
];
const SVG_MUSIC: Array<[string, Record<string, string>]> = [
  ['path', { d: 'M9 18V5l12-2v13' }],
  ['circle', { cx: '6', cy: '18', r: '3' }],
  ['circle', { cx: '18', cy: '16', r: '3' }],
];

const ART_SIZE_CLASSES: Record<string, string> = {
  compact: 'w-6 h-6 rounded',
  normal: 'w-10 h-10 rounded-md',
  large: 'w-12 h-12 rounded-lg',
  'extra-large': 'w-14 h-14 rounded-xl',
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

const createTrackArtCellTemplate = () => (h: any, p: any) => {
  if (!h) return null;
  const model = p?.model;
  const track = (model || {}) as Track;
  if (!track.id || model?.__isSpacer) return null;

  const density = usePlayerStore.getState().trackGridDensity;
  const sizeClass = ART_SIZE_CLASSES[density] || ART_SIZE_CLASSES.normal;
  const iconClass = ART_ICON_CLASSES[density] || ART_ICON_CLASSES.normal;
  const cachedArt = getCachedTrackThumb(track.path, 96);

  return h(
    'div',
    {
      draggable: true,
      onDragStart: (e: any) => handleTrackDragStart(e, track),
      onClick: (e: any) => handleCellClick(e, track),
      onContextMenu: (e: any) => handleCellContextMenu(e, track),
      onDblClick: (e: any) => dispatchPlayTrack(track, e),
      class: 'w-full h-full flex items-center justify-center cursor-grab active:cursor-grabbing',
    },
    [
      h(
        'div',
        {
          class: `${sizeClass} relative overflow-hidden shrink-0 bg-zinc-800 border border-white/10 shadow-sm flex items-center justify-center pointer-events-none`,
        },
        [
          h(
            'div',
            {
              class: 'w-full h-full flex items-center justify-center',
              style: {
                background:
                  'linear-gradient(135deg, color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, #18181b), color-mix(in srgb, var(--color-stop-2, #8b5cf6) 20%, #09090b))',
                color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 75%, white)',
              },
            },
            [stencilSvg(h, iconClass, SVG_MUSIC)]
          ),
          h('img', {
            src: cachedArt || undefined,
            alt: track.title || '',
            class: 'absolute inset-0 w-full h-full object-cover',
            style: { opacity: cachedArt ? '1' : '0' },
            loading: 'lazy',
            ref: (img: HTMLImageElement | null) => {
              if (!img) return;
              const trackPath = track.path;
              img.dataset.artPath = trackPath;
              if (cachedArt) {
                if (img.getAttribute('src') !== cachedArt) {
                  img.src = cachedArt;
                }
                img.style.opacity = '1';
                return;
              }
              img.style.opacity = '0';
              img.removeAttribute('src');
              loadTrackThumb(trackPath, 96).then((art) => {
                if (!art || !img.isConnected || img.dataset.artPath !== trackPath) return;
                img.src = art;
                img.style.opacity = '1';
              });
            },
          }),
        ]
      ),
    ]
  );
};

const createTitleCellTemplate = () => (h: any, p: any) => {
  if (!h) return null;
  const model = p?.model;
  const track = (model || {}) as Track & { __matchedLyricSnippet?: string | null };
  if (!track.id || model?.__isSpacer) return null;
  const rawTitle = track.title || (typeof p?.value === 'string' ? p.value : '');
  const title = rawTitle && rawTitle.trim() ? rawTitle : (track.path?.split(/[\\/]/).pop() || 'Untitled');

  const store = usePlayerStore.getState();
  const isCurrentPlaying = store.currentTrack?.id === track.id;
  const showSubArtistUnderTitle = store.showSubArtistUnderTitle;
  const trackGridDensity = store.trackGridDensity;
  const isLinked = getLinkedTrackIdSet(store.linkedTracks).has(track.id);
  const matchedLyricSnippet = model?.__matchedLyricSnippet || null;

  const titleSizeClass =
    trackGridDensity === 'massive'
      ? 'text-xl'
      : trackGridDensity === 'huge'
      ? 'text-lg'
      : trackGridDensity === 'extra-large'
      ? 'text-base'
      : 'text-sm';
  const subSizeClass =
    trackGridDensity === 'massive'
      ? 'text-sm'
      : trackGridDensity === 'huge'
      ? 'text-xs'
      : 'text-[11px]';

  const children: any[] = [];
  if (matchedLyricSnippet) {
    children.push(
      h(
        'span',
        {
          class: 'text-[10px] text-zinc-400 font-medium tracking-tight truncate leading-tight select-none mb-0.5',
          title: `Lyrics match: "${matchedLyricSnippet}"`,
        },
        'Lyrics match'
      )
    );
  }

  const titleRowChildren: any[] = [
    h(
      'span',
      {
        title,
        class: `truncate font-medium min-w-0 leading-snug pb-0.5 ${titleSizeClass}`,
        style: isCurrentPlaying
          ? { color: 'var(--color-stop-1, #6366f1)', fontWeight: '700' }
          : track.missing_since
          ? { color: '#a1a1aa' }
          : { color: '#ffffff' },
      },
      title
    ),
  ];

  if (isLinked) {
    titleRowChildren.push(
      h(
        'span',
        {
          class: 'inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-bold border shrink-0 leading-tight gap-1',
          style: {
            backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
            borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
            color: 'var(--color-stop-1, #6366f1)',
          },
          title: 'Linked song pair (queues together in shuffle & transitions gaplessly)',
        },
        [stencilSvg(h, 'w-2.5 h-2.5', SVG_LINK2), h('span', {}, 'Linked')]
      )
    );
  }

  if (track.missing_since) {
    titleRowChildren.push(
      h(
        'span',
        {
          class: 'inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-bold border shrink-0 leading-tight',
          style: {
            backgroundColor: 'color-mix(in srgb, var(--color-stop-3, #ec4899) 20%, transparent)',
            borderColor: 'color-mix(in srgb, var(--color-stop-3, #ec4899) 40%, transparent)',
            color: 'var(--color-stop-3, #ec4899)',
          },
          title: 'Audio file is currently missing on disk (retained for 24h before automatic deletion)',
        },
        'Missing'
      )
    );
  }

  children.push(h('div', { class: 'flex items-center gap-1.5 min-w-0' }, titleRowChildren));

  if (showSubArtistUnderTitle) {
    children.push(
      h(
        'div',
        { class: 'flex items-center min-w-0 leading-none -mt-0.5' },
        buildStencilArtistLinks(
          h,
          track,
          `text-zinc-400 leading-tight ${subSizeClass}`,
          `text-zinc-500 leading-tight ${subSizeClass}`
        )
      )
    );
  }

  return h(
    'div',
    {
      draggable: true,
      onDragStart: (e: any) => handleTrackDragStart(e, track),
      onClick: (e: any) => handleCellClick(e, track),
      onContextMenu: (e: any) => handleCellContextMenu(e, track),
      onDblClick: (e: any) => {
        if ((e.target as HTMLElement)?.closest('a') || (e.target as HTMLElement)?.closest('button')) return;
        dispatchPlayTrack(track, e);
      },
      class: 'flex flex-col justify-center h-full min-w-0 pr-2 w-full select-none cursor-grab active:cursor-grabbing',
    },
    children
  );
};

const createContextActionCellTemplate = (openPlaylistSubmenu: boolean) => (h: any, p: any) => {
  if (!h) return null;
  const model = p?.model;
  const track = (model || {}) as Track;
  if (!track.id || model?.__isSpacer) return null;
  const config = ACTION_DENSITY_CONFIG[usePlayerStore.getState().trackGridDensity] || ACTION_DENSITY_CONFIG.normal;

  return h('div', { class: 'w-full h-full flex items-center justify-center' }, [
    h(
      'button',
      {
        type: 'button',
        title: openPlaylistSubmenu ? 'Add to Playlist' : 'More Options',
        onClick: (e: any) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          const contextTracks = getSelectedContextTracks(track);
          const evt = new CustomEvent('prism-open-context-menu', {
            bubbles: true,
            composed: true,
            detail: {
              x: rect.left,
              y: rect.bottom + 4,
              tracks: contextTracks,
              ...(openPlaylistSubmenu ? { openPlaylistSubmenu: true } : {}),
            },
          });
          e.currentTarget.dispatchEvent(evt);
        },
        onDblClick: (e: any) => e.stopPropagation(),
        class: `${config.buttonClass} rounded-lg text-zinc-400 opacity-0 group-hover/row:opacity-100 hover:text-white hover:bg-white/10 transition-all cursor-pointer flex items-center justify-center`,
      },
      [stencilSvg(h, config.iconClass, openPlaylistSubmenu ? SVG_PLUS_CIRCLE : SVG_MORE_VERTICAL)]
    ),
  ]);
};

const PROP_TO_COL_ID: Record<string, TrackColumnId> = {
  order: 'order',
  art: 'art',
  title: 'title',
  artist: 'artist',
  album: 'album',
  year: 'date',
  genre: 'genre',
  duration_secs: 'duration',
  bit_rate_kbps: 'bitrate',
  sample_rate: 'sampleRate',
  bit_depth: 'bitDepth',
  favorite: 'favorite',
  playNext: 'playNext',
  addToQueue: 'addToQueue',
  addToPlaylist: 'addToPlaylist',
  actions: 'actions',
};

// Custom Cell & Header Components for RevoGrid Templates

const ColumnHeader: React.FC<any> = (props) => {
  const isDuration = props.prop === 'duration_secs';
  const isOrder = props.prop === 'order';
  
  // Use React's authoritative sort state rather than RevoGrid's internal mutable state
  const isSorted = props.sortState?.prop === props.prop || 
                   (props.prop === 'date' && props.sortState?.prop === 'year') ||
                   (props.prop === 'duration' && props.sortState?.prop === 'duration_secs');
  const order = isSorted ? props.sortState.order : undefined;

  if (isDuration) {
    return (
      <div
        onClick={(e) => {
          e.stopPropagation();
          props.onSort?.(props.prop);
        }}
        className="relative flex items-center justify-end w-full h-full select-none text-zinc-400 hover:text-white transition-colors cursor-pointer pr-3 overflow-visible"
        title="Sort by Duration"
      >
        <span className="flex items-center pointer-events-none">
          <Clock className="w-3.5 h-3.5 text-zinc-400 hover:text-white transition-colors" />
        </span>
        {order && (
          <span
            className="absolute -right-1 flex items-center pointer-events-none"
            style={{ color: 'var(--color-stop-1, #6366f1)' }}
          >
            {order === 'asc' ? (
              <ChevronUp className="w-3.5 h-3.5 pointer-events-none" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 pointer-events-none" />
            )}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        props.onSort?.(props.prop);
      }}
      className={`flex items-center gap-1.5 w-full h-full select-none text-[11px] font-semibold uppercase tracking-wider text-[#b3b3b3] hover:text-white transition-colors cursor-pointer ${
        isOrder ? 'justify-center' : 'justify-start'
      }`}
    >
      {isOrder ? (
        <span className="pointer-events-none">#</span>
      ) : (
        <span className="truncate pointer-events-none">{props.name}</span>
      )}

      {order === 'asc' && (
        <ChevronUp
          className="w-3.5 h-3.5 shrink-0 pointer-events-none"
          style={{ color: 'var(--color-stop-1, #6366f1)' }}
        />
      )}
      {order === 'desc' && (
        <ChevronDown
          className="w-3.5 h-3.5 shrink-0 pointer-events-none"
          style={{ color: 'var(--color-stop-1, #6366f1)' }}
        />
      )}
    </div>
  );
};

const lastScrollTopMap = new Map<string, number>();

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
    columnWidths,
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

  const containerRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<any>(null);
  const lastScrollYRef = useRef<number>(0);
  const [containerWidth, setContainerWidth] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      return Math.max(400, window.innerWidth - 320);
    }
    return 1200;
  });
  const isMainGrid = !hideControls && !playlistId;
  const mainGridSortState = usePlayerStore((s) => s.mainGridSortState);
  const setMainGridSortState = usePlayerStore((s) => s.setMainGridSortState);
  const [localSortState, setLocalSortState] = useState<GridSortState | null>(null);

  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const hasTextSearch = useMemo(() => {
    if (!searchQuery || !searchQuery.trim()) return false;
    const rawQ = searchQuery.trim().toLowerCase();
    if (rawQ === 'replaygain' || rawQ === 'rg' || rawQ === 'has:no-replaygain') return false;
    const cleaned = rawQ.replace(/\b(replaygain|rg):(missing|none|untagged|0|0\.00|zero|tagged|valid)\b/gi, '').trim();
    return cleaned.length > 0;
  }, [searchQuery]);
  const [searchSortOverride, setSearchSortOverride] = useState<GridSortState | null>(null);

  useEffect(() => {
    setSearchSortOverride(null);
  }, [searchQuery]);

  const sortState = hasTextSearch
    ? searchSortOverride
    : (isMainGrid ? mainGridSortState : localSortState);
  const setSortState = useCallback(
    (newSortOrUpdater: GridSortState | null | ((prev: GridSortState | null) => GridSortState | null)) => {
      if (hasTextSearch) {
        setSearchSortOverride((prev) =>
          typeof newSortOrUpdater === 'function' ? newSortOrUpdater(prev) : newSortOrUpdater
        );
        return;
      }
      const current = isMainGrid ? usePlayerStore.getState().mainGridSortState : localSortState;
      const nextSort = typeof newSortOrUpdater === 'function' ? newSortOrUpdater(current) : newSortOrUpdater;
      if (!current && !nextSort) return;
      if (current && nextSort && current.prop === nextSort.prop && current.order === nextSort.order) return;
      if (isMainGrid) {
        setMainGridSortState(nextSort);
      } else {
        setLocalSortState(nextSort);
      }
    },
    [hasTextSearch, isMainGrid, setMainGridSortState, localSortState]
  );

  const handleHeaderClick = useCallback((prop: string) => {
    let mappedProp = prop;
    if (prop === 'year') mappedProp = 'date';
    else if (prop === 'duration_secs') mappedProp = 'duration';

    setSortState((prev) => {
      if (prev && prev.prop === mappedProp) {
        return { prop: mappedProp, order: prev.order === 'asc' ? 'desc' : 'asc' };
      }
      const match = SORT_OPTIONS.find((opt) => opt.prop === mappedProp || opt.id === mappedProp);
      return { prop: mappedProp, order: match ? match.defaultOrder : 'asc' };
    });
    gridRef.current?.scrollToCoordinate?.({ y: 0 });
    lastScrollYRef.current = 0;
  }, [setSortState]);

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
    if (sortState.prop === 'year') return 'Date';
    if (sortState.prop === 'duration_secs') return 'Duration';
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
    gridRef.current?.scrollToCoordinate?.({ y: 0 });
    lastScrollYRef.current = 0;
  };

  const isPlaylist = Boolean(playlistId);
  const originalIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    const masterList = isPlaylist
      ? tracks
      : (masterStoreTracks && masterStoreTracks.length > 0 ? masterStoreTracks : tracks);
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
        const aIdx = originalIndexMap.get(a.id) ?? 0;
        const bIdx = originalIndexMap.get(b.id) ?? 0;
        return aIdx - bIdx;
      }

      if (prop === 'artist') {
        const cmp = NATURAL_COLLATOR.compare(String(a.artist ?? ''), String(b.artist ?? ''));
        if (cmp !== 0) return isDesc ? -cmp : cmp;
        const albumCmp = NATURAL_COLLATOR.compare(String(a.album ?? ''), String(b.album ?? ''));
        if (albumCmp !== 0) return albumCmp;
        const aTrackNo = (a as any).track_number ?? (a as any).trackNumber ?? 0;
        const bTrackNo = (b as any).track_number ?? (b as any).trackNumber ?? 0;
        if (aTrackNo !== bTrackNo) return aTrackNo - bTrackNo;
        const aIdx = originalIndexMap.get(a.id) ?? 0;
        const bIdx = originalIndexMap.get(b.id) ?? 0;
        return aIdx - bIdx;
      }

      if (prop === 'title') {
        const cmp = NATURAL_COLLATOR.compare(String(a.title ?? ''), String(b.title ?? ''));
        if (cmp !== 0) return isDesc ? -cmp : cmp;
        const aIdx = originalIndexMap.get(a.id) ?? 0;
        const bIdx = originalIndexMap.get(b.id) ?? 0;
        return aIdx - bIdx;
      }

      let aVal: any;
      let bVal: any;

      if (prop === 'duration' || prop === 'duration_secs') {
        aVal = a.duration_secs ?? 0;
        bVal = b.duration_secs ?? 0;
      } else if (prop === 'date' || prop === 'year') {
        aVal = a.year ?? 0;
        bVal = b.year ?? 0;
      } else {
        aVal = (a as any)[prop];
        bVal = (b as any)[prop];
      }

      if (typeof aVal === 'number' && typeof bVal === 'number') {
        const diff = isDesc ? bVal - aVal : aVal - bVal;
        if (diff !== 0) return diff;
        const aIdx = originalIndexMap.get(a.id) ?? 0;
        const bIdx = originalIndexMap.get(b.id) ?? 0;
        return aIdx - bIdx;
      }

      const cmp = NATURAL_COLLATOR.compare(String(aVal ?? ''), String(bVal ?? ''));
      if (cmp !== 0) return isDesc ? -cmp : cmp;
      const aIdx = originalIndexMap.get(a.id) ?? 0;
      const bIdx = originalIndexMap.get(b.id) ?? 0;
      return aIdx - bIdx;
    });
  }, [tracks, sortState, originalIndexMap]);

  const sortedTracksRef = useRef<Track[]>(sortedTracks);
  sortedTracksRef.current = sortedTracks;

  const isSearchActive = Boolean(searchQuery && searchQuery.trim());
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

  const gridKey = useMemo(() => {
    return `rg-${containerWidth}-${trackGridDensity}-${visibleTrackColumns.length}-${columnOrder.join(',')}-${isSearchActive ? 'search' : 'all'}`;
  }, [containerWidth, trackGridDensity, visibleTrackColumns.length, columnOrder, isSearchActive]);

  // Synchronize viewport scroll position
  useEffect(() => {
    const gridEl = gridRef.current;
    if (!gridEl) return;

    const handleViewportScroll = (e: any) => {
      if (e?.detail?.dimension === 'rgRow' && typeof e.detail.coordinate === 'number') {
        lastScrollYRef.current = e.detail.coordinate;
      }
    };

    gridEl.addEventListener('viewportscroll', handleViewportScroll);
    return () => {
      gridEl.removeEventListener('viewportscroll', handleViewportScroll);
    };
  }, [gridKey]);

  // Restore vertical scroll position after grid remounts on window/container resize
  useEffect(() => {
    if (lastScrollYRef.current > 0 && gridRef.current) {
      const timer = setTimeout(() => {
        gridRef.current?.scrollToCoordinate?.({ y: lastScrollYRef.current });
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [gridKey]);

  // Track container width via ResizeObserver, window resize, and Tauri window events
  useEffect(() => {
    let disposed = false;
    let resizeDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    const measure = () => {
      if (disposed) return;
      const el = containerRef.current;
      if (el && el.clientWidth > 0) {
        const w = Math.round(el.clientWidth);
        setContainerWidth((prev) => (Math.abs(prev - w) > 2 ? w : prev));
      } else if (typeof window !== 'undefined') {
        const fallback = Math.max(400, window.innerWidth - 320);
        setContainerWidth((prev) => (Math.abs(prev - fallback) > 2 ? fallback : prev));
      }
    };

    const scheduleMeasure = () => {
      if (resizeDebounceTimer !== null) clearTimeout(resizeDebounceTimer);
      resizeDebounceTimer = setTimeout(() => {
        resizeDebounceTimer = null;
        measure();
      }, 150);
    };

    measure();

    const el = containerRef.current;
    let ro: ResizeObserver | null = null;
    if (el) {
      ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.contentRect.width > 0) {
            scheduleMeasure();
            break;
          }
        }
      });
      ro.observe(el);
    }

    const handleResize = () => {
      scheduleMeasure();
    };

    window.addEventListener('resize', handleResize);

    let unlistenTauri: (() => void) | undefined;
    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      getCurrentWindow()
        .onResized(() => {
          handleResize();
        })
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlistenTauri = unlisten;
          }
        })
        .catch(() => {});
    }

    return () => {
      disposed = true;
      if (resizeDebounceTimer !== null) clearTimeout(resizeDebounceTimer);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', handleResize);
      if (unlistenTauri) unlistenTauri();
      setTimeout(() => {
        for (const [el, root] of mountedCellRoots.entries()) {
          if (!el.isConnected) {
            mountedCellRoots.delete(el);
            try {
              root.unmount();
            } catch {}
          }
        }
      }, 0);
    };
  }, [tracks.length === 0]);

  // Listen to custom events bubbled up from RevoGrid cell templates
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleOpenMenu = (e: Event) => {
      e.stopPropagation();
      const customEvt = e as CustomEvent<{
        x: number;
        y: number;
        track?: Track;
        tracks?: Track[];
        openPlaylistSubmenu?: boolean;
      }>;
      if (customEvt.detail) {
        const menuTracks =
          customEvt.detail.tracks || (customEvt.detail.track ? [customEvt.detail.track] : []);
        if (menuTracks.length > 0) {
          setContextMenu({
            x: customEvt.detail.x,
            y: customEvt.detail.y,
            tracks: menuTracks,
            openPlaylistSubmenu: customEvt.detail.openPlaylistSubmenu,
          });
          setPlaylistSubmenuOpen(Boolean(customEvt.detail.openPlaylistSubmenu));
        }
      }
    };

    const handlePlayTrackEvt = (e: Event) => {
      e.stopPropagation();
      const customEvt = e as CustomEvent<{ track: Track }>;
      if (customEvt.detail?.track) {
        playTrack(customEvt.detail.track, sortedTracksRef.current);
      }
    };

    const handleRowSelectEvt = (e: Event) => {
      e.stopPropagation();
      const customEvt = e as CustomEvent<{
        track: Track;
        shiftKey: boolean;
        ctrlKey: boolean;
      }>;
      if (customEvt.detail?.track) {
        const { track, shiftKey, ctrlKey } = customEvt.detail;
        if (shiftKey) {
          selectTrackRange(track.id, sortedTracksRef.current, ctrlKey);
        } else if (ctrlKey) {
          toggleSelectTrack(track.id);
        } else {
          selectSingleTrack(track.id);
        }
      }
    };

    container.addEventListener('prism-open-context-menu', handleOpenMenu);
    container.addEventListener('prism-play-track', handlePlayTrackEvt);
    container.addEventListener('prism-row-select', handleRowSelectEvt);

    return () => {
      container.removeEventListener('prism-open-context-menu', handleOpenMenu);
      container.removeEventListener('prism-play-track', handlePlayTrackEvt);
      container.removeEventListener('prism-row-select', handleRowSelectEvt);
    };
  }, [playTrack, tracks, selectTrackRange, toggleSelectTrack, selectSingleTrack]);

  // Clear selection when clicking anywhere else on the screen (outside track rows/cells)
  useEffect(() => {
    if (selectedTrackIds.length === 0) return;

    const handleGlobalPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Do not clear if clicking context menu, batch action bar, modals, inputs, or interactive buttons
      if (
        target.closest('.context-menu-container') ||
        target.closest('.batch-action-bar') ||
        target.closest('[role="dialog"]') ||
        target.closest('input') ||
        target.closest('textarea')
      ) {
        return;
      }

      // If clicking inside a valid non-spacer track row/cell, allow cell click handler to handle it
      if (
        (target.closest('revogr-row') ||
          target.closest('.rgRow') ||
          target.closest('.rgCell') ||
          target.closest('[data-rgroup]') ||
          target.closest('.group\\/row')) &&
        !target.closest('.spacer-row')
      ) {
        return;
      }

      // Clicked outside track rows - clear selection
      clearSelection();
    };

    window.addEventListener('pointerdown', handleGlobalPointerDown, true);
    return () => {
      window.removeEventListener('pointerdown', handleGlobalPointerDown, true);
    };
  }, [selectedTrackIds.length, clearSelection]);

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

  // Cell Template instances memoized (native Stencil VNodes avoid per-cell React Fiber roots)
  const orderCellTemplate = useMemo(() => createOrderCellTemplate(), []);
  const artCellTemplate = useMemo(() => createTrackArtCellTemplate(), []);
  const titleCellTemplate = useMemo(() => createTitleCellTemplate(), []);
  const artistCellTemplate = useMemo(() => createNavLinkCellTemplate('artist'), []);
  const albumCellTemplate = useMemo(() => createNavLinkCellTemplate('album'), []);
  const dateCellTemplate = useMemo(() => createTextCellTemplate((t) => (t.year ? String(t.year) : '—'), { isMono: true }), []);
  const genreCellTemplate = useMemo(() => createTextCellTemplate((t) => t.genre || '—'), []);
  const durationCellTemplate = useMemo(() => createTextCellTemplate((t) => formatDuration(t.duration_secs), { alignRight: true, isMono: true }), []);
  const bitrateCellTemplate = useMemo(() => createTextCellTemplate((t) => (t.bit_rate_kbps ? `${t.bit_rate_kbps} kbps` : '—'), { isMono: true }), []);
  const sampleRateCellTemplate = useMemo(() => createTextCellTemplate((t) => (t.sample_rate ? `${(t.sample_rate / 1000).toFixed(1)} kHz` : '—'), { isMono: true }), []);
  const bitDepthCellTemplate = useMemo(() => createTextCellTemplate((t) => (t.bit_depth ? `${t.bit_depth}-bit` : '—'), { isMono: true }), []);
  const columnHeaderTemplate = useMemo(() => createReactCellTemplate(ColumnHeader, { sortState, onSort: handleHeaderClick }), [sortState, handleHeaderClick]);
  const favoriteCellTemplate = useMemo(() => createFavoriteCellTemplate(), []);
  const playNextCellTemplate = useMemo(() => createQueueActionCellTemplate('playNext'), []);
  const addToQueueCellTemplate = useMemo(() => createQueueActionCellTemplate('addToQueue'), []);
  const addToPlaylistCellTemplate = useMemo(() => createContextActionCellTemplate(true), []);
  const actionsCellTemplate = useMemo(() => createContextActionCellTemplate(false), []);

  // Ordered visible column IDs: order and art are pinned start, all other columns follow columnOrder
  const orderedVisibleColumnIds = useMemo(() => {
    const isVisible = (id: TrackColumnId) => visibleTrackColumns.includes(id);
    const pinnedStartIds: TrackColumnId[] = ['order', 'art'];
    const effectiveOrder = columnOrder && columnOrder.length > 0 ? columnOrder : DEFAULT_COLUMN_ORDER;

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

  // Helper to ensure spacer padding rows always stay at the very bottom during column sorts
  const createSpacerAwareCompare = useCallback((prop: string) => {
    return function (this: { order?: 'asc' | 'desc'; column?: any }, propOrA: any, aOrB: any, bOrUndefined?: any) {
      const itemA = bOrUndefined !== undefined ? aOrB : propOrA;
      const itemB = bOrUndefined !== undefined ? bOrUndefined : aOrB;
      const propName = typeof propOrA === 'string' ? propOrA : prop;
      const isDesc = this?.order === 'desc';

      if (itemA?.__isSpacer && itemB?.__isSpacer) return 0;
      if (itemA?.__isSpacer) return isDesc ? -1 : 1;
      if (itemB?.__isSpacer) return isDesc ? 1 : -1;

      const aVal = itemA?.[propName];
      const bVal = itemB?.[propName];
      if (typeof aVal === 'number' && typeof bVal === 'number') {
        return aVal - bVal;
      }
      return NATURAL_COLLATOR.compare(String(aVal ?? ''), String(bVal ?? ''));
    };
  }, []);

  // Column definitions with fractional auto-sizing and strict layout boundaries
  const columns: ColumnRegular[] = useMemo(() => {
    const availableWidth = containerWidth - 14;
    const widths = calculateColumnWidths(
      availableWidth,
      visibleTrackColumns,
      trackGridDensity,
      columnWidths
    );

    const colMap: Record<TrackColumnId, ColumnRegular> = {
      order: {
        prop: 'order',
        name: '#',
        readonly: true,
        size: widths.order,
        minSize: MIN_COLUMN_WIDTHS.order,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: orderCellTemplate,
      },
      art: {
        prop: 'art',
        name: '',
        readonly: true,
        size: widths.art,
        minSize: MIN_COLUMN_WIDTHS.art,
        filter: false,
        cellTemplate: artCellTemplate,
      },
      title: {
        prop: 'title',
        name: 'Title',
        readonly: true,
        size: widths.title,
        minSize: MIN_COLUMN_WIDTHS.title,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: titleCellTemplate,
      },
      artist: {
        prop: 'artist',
        name: 'Artist',
        readonly: true,
        size: widths.artist,
        minSize: MIN_COLUMN_WIDTHS.artist,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: artistCellTemplate,
      },
      album: {
        prop: 'album',
        name: 'Album',
        readonly: true,
        size: widths.album,
        minSize: MIN_COLUMN_WIDTHS.album,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: albumCellTemplate,
      },
      date: {
        prop: 'year',
        name: 'Date',
        readonly: true,
        size: widths.date,
        minSize: MIN_COLUMN_WIDTHS.date,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: dateCellTemplate,
      },
      genre: {
        prop: 'genre',
        name: 'Genre',
        readonly: true,
        size: widths.genre,
        minSize: MIN_COLUMN_WIDTHS.genre,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: genreCellTemplate,
      },
      duration: {
        prop: 'duration_secs',
        name: 'Duration',
        readonly: true,
        size: widths.duration,
        minSize: MIN_COLUMN_WIDTHS.duration,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: durationCellTemplate,
      },
      bitrate: {
        prop: 'bit_rate_kbps',
        name: 'Bitrate',
        readonly: true,
        size: widths.bitrate,
        minSize: MIN_COLUMN_WIDTHS.bitrate,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: bitrateCellTemplate,
      },
      sampleRate: {
        prop: 'sample_rate',
        name: 'Sample Rate',
        readonly: true,
        size: widths.sampleRate,
        minSize: MIN_COLUMN_WIDTHS.sampleRate,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: sampleRateCellTemplate,
      },
      bitDepth: {
        prop: 'bit_depth',
        name: 'Bit Depth',
        readonly: true,
        size: widths.bitDepth,
        minSize: MIN_COLUMN_WIDTHS.bitDepth,
        filter: false,
        columnTemplate: columnHeaderTemplate,
        cellTemplate: bitDepthCellTemplate,
      },
      favorite: {
        prop: 'favorite',
        name: '',
        readonly: true,
        size: widths.favorite,
        minSize: MIN_COLUMN_WIDTHS.favorite,
        filter: false,
        cellTemplate: favoriteCellTemplate,
      },
      playNext: {
        prop: 'playNext',
        name: '',
        readonly: true,
        size: widths.playNext,
        minSize: MIN_COLUMN_WIDTHS.playNext,
        filter: false,
        cellTemplate: playNextCellTemplate,
      },
      addToQueue: {
        prop: 'addToQueue',
        name: '',
        readonly: true,
        size: widths.addToQueue,
        minSize: MIN_COLUMN_WIDTHS.addToQueue,
        filter: false,
        cellTemplate: addToQueueCellTemplate,
      },
      addToPlaylist: {
        prop: 'addToPlaylist',
        name: '',
        readonly: true,
        size: widths.addToPlaylist,
        minSize: MIN_COLUMN_WIDTHS.addToPlaylist,
        filter: false,
        cellTemplate: addToPlaylistCellTemplate,
      },
      actions: {
        prop: 'actions',
        name: '',
        readonly: true,
        size: widths.actions,
        minSize: MIN_COLUMN_WIDTHS.actions,
        filter: false,
        cellTemplate: actionsCellTemplate,
      },
    };

    return orderedVisibleColumnIds.map((id) => colMap[id]).filter(Boolean);
  }, [
    orderedVisibleColumnIds,
    containerWidth,
    visibleTrackColumns,
    trackGridDensity,
    columnWidths,
    sortState,
    createSpacerAwareCompare,
    columnHeaderTemplate,
    orderCellTemplate,
    artCellTemplate,
    titleCellTemplate,
    artistCellTemplate,
    albumCellTemplate,
    dateCellTemplate,
    genreCellTemplate,
    durationCellTemplate,
    favoriteCellTemplate,
    playNextCellTemplate,
    addToQueueCellTemplate,
    addToPlaylistCellTemplate,
    actionsCellTemplate,
  ]);

  // Explicitly update grid instance columns when column sizing/structure changes
  useEffect(() => {
    if (gridRef.current?.updateColumns && columns.length > 0) {
      gridRef.current.updateColumns(columns);
    }
  }, [columns]);

  // Refresh native Stencil cells when playback/like/density state changes
  useEffect(() => {
    if (gridRef.current?.refresh) {
      gridRef.current.refresh();
    }
  }, [isPlaying, likedTrackIds, currentTrack?.id, trackGridDensity]);

  // Save & restore RevoGrid vertical scroll offset across unmount/remount
  const scrollCacheKey = playlistId || activeTab || 'library';
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const getScroller = (): HTMLElement | null =>
      container.querySelector('revogr-viewport-scroll.rgVertical') ||
      container.querySelector('revogr-viewport-scroll');

    const saved = lastScrollTopMap.get(scrollCacheKey);
    let restoreTimer: ReturnType<typeof setTimeout> | null = null;
    if (saved && saved > 0) {
      restoreTimer = setTimeout(() => {
        const scroller = getScroller();
        if (scroller) scroller.scrollTop = saved;
      }, 30);
    }

    const handleScroll = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target && target.matches?.('revogr-viewport-scroll') && typeof target.scrollTop === 'number') {
        lastScrollTopMap.set(scrollCacheKey, target.scrollTop);
      }
    };
    container.addEventListener('scroll', handleScroll, true);

    return () => {
      if (restoreTimer) clearTimeout(restoreTimer);
      container.removeEventListener('scroll', handleScroll, true);
      const scroller = getScroller();
      if (scroller && scroller.scrollTop > 0) {
        lastScrollTopMap.set(scrollCacheKey, scroller.scrollTop);
      }
    };
  }, [scrollCacheKey]);

  // Data source for RevoGrid with current-playing row classes and bottom padding spacer rows
  // Strips heavy unsynced_lyrics & embedded_art_base64 from cloned RevoGrid rows
  const source = useMemo(() => {
    if (sortedTracks.length === 0) return [];
    const selectedSet = new Set(selectedTrackIds);
    const trimmedQ = searchQuery?.trim().toLowerCase() || '';

    const baseSource = sortedTracks.map((track, idx) => {
      const { unsynced_lyrics, embedded_art_base64: _omitArt, ...slimTrack } = track;
      let matchedLyricSnippet: string | null = null;
      if (
        trimmedQ &&
        unsynced_lyrics &&
        !track.title?.toLowerCase().includes(trimmedQ) &&
        !track.artist?.toLowerCase().includes(trimmedQ) &&
        !track.album?.toLowerCase().includes(trimmedQ)
      ) {
        const lines = unsynced_lyrics.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const clean = lines[i].replace(/\[\d+:\d+(\.\d+)?\]/g, '').trim();
          if (clean && clean.toLowerCase().includes(trimmedQ)) {
            matchedLyricSnippet = clean;
            break;
          }
        }
      }
      return {
        ...slimTrack,
        __matchedLyricSnippet: matchedLyricSnippet,
        order: originalIndexMap.get(track.id) ?? (idx + 1),
        rowIndex: idx,
        rowClass: `group/row select-none ${currentTrack?.id === track.id ? 'is-current-playing' : ''} ${
          selectedSet.has(track.id) ? 'is-selected-row' : ''
        }`,
      };
    });

    if (autoHeight) {
      return baseSource;
    }

    // Add 2 padding spacer rows at the bottom so the last track is never cut off
    // and user can scroll 1-2 row heights deeper than there are songs
    const spacerRows = [
      {
        id: `__spacer_1_${tracks.length}`,
        title: ' ',
        artist: ' ',
        album: ' ',
        duration_secs: 0,
        year: null,
        genre: '',
        order: 999999999,
        rowIndex: -1,
        __isSpacer: true,
        rowClass: 'spacer-row pointer-events-none opacity-0 select-none !bg-transparent border-none',
      },
      {
        id: `__spacer_2_${tracks.length}`,
        title: ' ',
        artist: ' ',
        album: ' ',
        duration_secs: 0,
        year: null,
        genre: '',
        order: 999999999,
        rowIndex: -1,
        __isSpacer: true,
        rowClass: 'spacer-row pointer-events-none opacity-0 select-none !bg-transparent border-none',
      },
    ];

    return [...baseSource, ...spacerRows];
  }, [sortedTracks, originalIndexMap, tracks.length, currentTrack?.id, selectedTrackIds, autoHeight, searchQuery]);

  // Handle column resizing with strict "brick wall" right boundary constraint
  const onAfterColumnResize = useCallback(
    (e: any) => {
      const detail = e.detail;
      if (!detail || !containerRef.current) return;
      const containerW = containerRef.current.clientWidth;

      let resizedCol: ColumnRegular | null = null;
      if (Array.isArray(detail)) {
        resizedCol = detail[0];
      } else if (typeof detail === 'object') {
        const keys = Object.keys(detail);
        if (keys.length > 0) {
          resizedCol = detail[keys[0]];
        }
      }

      if (resizedCol && resizedCol.prop) {
        let colId: TrackColumnId | null = null;
        if (resizedCol.prop === 'year') colId = 'date';
        else if (resizedCol.prop === 'duration_secs') colId = 'duration';
        else colId = resizedCol.prop as TrackColumnId;

        if (colId) {
          const newWidth = resizedCol.size || DEFAULT_COLUMN_WIDTHS[colId] || 100;
          const currentWidths = calculateColumnWidths(
            containerW,
            visibleTrackColumns,
            trackGridDensity,
            columnWidths
          );
          const { updatedWidths } = enforceBrickWallResize(
            colId,
            newWidth,
            currentWidths,
            orderedVisibleColumnIds,
            containerW
          );
          saveColumnWidths(updatedWidths);
        }
      }
    },
    [visibleTrackColumns, trackGridDensity, columnWidths, orderedVisibleColumnIds, saveColumnWidths]
  );

  // Handle drag-and-drop column reordering and persist order
  useEffect(() => {
    const gridEl = gridRef.current;
    if (!gridEl) return;

    const handleColumnDragEnd = (e: any) => {
      const detail = e.detail;
      if (detail && Array.isArray(detail.columns) && detail.columns.length > 0) {
        const reorderedIds: TrackColumnId[] = detail.columns
          .map((c: any) => PROP_TO_COL_ID[c.prop])
          .filter(Boolean);

        if (reorderedIds.length > 0) {
          const pinnedStart: TrackColumnId[] = ['order', 'art'];
          const remaining = columnOrder.filter(
            (id) => !pinnedStart.includes(id) && !reorderedIds.includes(id)
          );
          const newOrder = [...pinnedStart, ...reorderedIds, ...remaining];
          setColumnOrder(newOrder);
        }
      }
    };

    gridEl.addEventListener('columndragend', handleColumnDragEnd);
    return () => {
      gridEl.removeEventListener('columndragend', handleColumnDragEnd);
    };
  }, [gridKey, columnOrder, setColumnOrder]);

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

  // Selected tracks resolved from tracks array
  const selectedTracksList = useMemo(() => {
    if (selectedTrackIds.length === 0) return [];
    const result: Track[] = [];
    for (let i = 0; i < selectedTrackIds.length; i++) {
      const t = tracksById.get(selectedTrackIds[i]);
      if (t) result.push(t);
    }
    return result;
  }, [selectedTrackIds, tracksById]);


  // Keyboard navigation & Shortcuts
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
        return;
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

  const isLikedView = activeTab === 'liked' || playlistId === '__liked__';
  const currentDensityHeight = DENSITY_ROW_HEIGHTS[trackGridDensity] || 56;
  const calculatedHeight = autoHeight && tracks.length > 0 ? 48 + tracks.length * currentDensityHeight : undefined;



  return (
    <div className={`w-full ${autoHeight ? '' : 'h-full flex-1'} flex flex-col overflow-hidden relative select-none`}>
      {/* Table Header Bar / Controls */}
      {!hideControls && (
        <div className="flex items-center justify-between px-4 py-2 bg-transparent shrink-0 border-b border-white/5 z-40">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">
              Songs
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-medium bg-white/10 text-zinc-300">
              {tracks.length}
            </span>
            {isRgSearchActive && (
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold flex items-center gap-1.5 border"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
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
                className="px-2 py-0.5 rounded-full text-[11px] font-semibold flex items-center gap-1.5"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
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

          <div className="flex items-center gap-2">
            {/* Material 3 Sort Dropdown */}
            <div className="relative" ref={sortDropdownRef}>
              <button
                type="button"
                onClick={() => setShowSortMenu((p) => !p)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-all cursor-pointer shadow-sm active:scale-95"
                style={
                  sortState
                    ? {
                        backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, transparent)',
                        color: 'var(--color-stop-1, #6366f1)',
                        borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                      }
                    : {
                        backgroundColor: 'rgba(255, 255, 255, 0.05)',
                        color: '#d4d4d8',
                        borderColor: 'rgba(255, 255, 255, 0.1)',
                      }
                }
                title="Sort songs"
              >
                <ArrowUpDown className="w-3.5 h-3.5" style={{ color: sortState ? 'var(--color-stop-1, #6366f1)' : '#a1a1aa' }} />
                <span>{currentSortLabel}</span>
                <ChevronDown className={`w-3 h-3 transition-transform duration-200 ${showSortMenu ? 'rotate-180' : ''}`} style={{ color: sortState ? 'var(--color-stop-1, #6366f1)' : '#a1a1aa' }} />
              </button>

              {showSortMenu && (
                <div
                  className="absolute right-0 mt-1.5 w-48 rounded-2xl glass-panel border shadow-2xl p-1.5 z-50 animate-in fade-in zoom-in-95 duration-100"
                  style={{
                    borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, transparent)',
                  }}
                >
                  <div className="px-3 py-1.5 text-xs font-semibold text-zinc-400 select-none">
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
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs transition-colors text-left cursor-pointer select-none ${
                          isActive
                            ? 'font-semibold border'
                            : 'text-zinc-300 hover:text-white hover:bg-white/10'
                        }`}
                        style={
                          isActive
                            ? {
                                color: 'var(--color-stop-1, #6366f1)',
                                backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, transparent)',
                                borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, transparent)',
                              }
                            : undefined
                        }
                      >
                        <span>{opt.label}</span>
                        {isActive && (
                          currentOrder === 'desc' ? (
                            <ArrowDown className="w-3.5 h-3.5 stroke-[2.5]" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                          ) : (
                            <ArrowUp className="w-3.5 h-3.5 stroke-[2.5]" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                          )
                        )}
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
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-all cursor-pointer shadow-sm active:scale-95"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, transparent)',
                color: 'var(--color-stop-1, #6366f1)',
                borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, transparent)',
              }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              <span className="text-white">Grid Customization</span>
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

      {/* Main RevoGrid Container with strict boundary constraints */}
      <div
        ref={containerRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onClick={(e) => {
          if (
            e.target === containerRef.current ||
            (e.target as HTMLElement)?.classList.contains('main-viewport') ||
            (e.target as HTMLElement)?.classList.contains('content-wrapper')
          ) {
            clearSelection();
          }
        }}
        className={autoHeight ? 'w-full relative outline-none auto-height-grid' : 'flex-1 w-full relative outline-none overflow-hidden'}
        style={calculatedHeight ? { height: `${calculatedHeight}px`, minHeight: `${calculatedHeight}px`, contain: 'layout paint' } : { minHeight: 0, contain: 'layout paint' }}
      >
        {tracks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center gap-3 glass-card rounded-2xl border border-dashed border-white/10 my-4 select-none">
            <div className="w-14 h-14 rounded-full bg-zinc-800/80 flex items-center justify-center text-zinc-500">
              {isLikedView ? (
                <Heart className="w-8 h-8 fill-pink-500/20" style={{ color: 'var(--color-stop-1, #ec4899)' }} />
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
          <GridErrorBoundary onReset={() => setContainerWidth((w) => w + 1)}>
            <RevoGrid
              key={gridKey}
              ref={gridRef}
              theme="darkMaterial"
              source={source}
              columns={columns}
              rowSize={currentDensityHeight}
              frameSize={10}
              readonly={true}
              editors={{}}
              resize={true}
              canFocus={true}
              accessible={true}
              filter={false}
              autoSizeColumn={false}
              range={false}
              canMoveColumns={true}
              rowClass="rowClass"
              onAftercolumnresize={onAfterColumnResize}
            />
          </GridErrorBoundary>
        )}


      </div>

      {/* Context Menu Overlay */}
      {contextMenu && (() => {
        const isMulti = contextMenu.tracks.length > 1;
        const primaryTrack = contextMenu.tracks[0];
        const menuEstimatedHeight = isMulti
          ? 280
          : playlistId && onRemoveFromPlaylist
          ? 360
          : 310;
        const openUpward = contextMenu.y > window.innerHeight - (menuEstimatedHeight + 80);
        const left = Math.min(contextMenu.x, window.innerWidth - 250);
        const isNearRightEdge = left > window.innerWidth - 480;
        const posStyle: React.CSSProperties = openUpward
          ? {
              bottom: Math.max(16, window.innerHeight - contextMenu.y),
              left,
              transformOrigin: 'bottom left',
            }
          : {
              top: Math.min(contextMenu.y, window.innerHeight - 100),
              left,
              transformOrigin: 'top left',
            };

        const handleItemHover = (e: React.MouseEvent<HTMLElement>, isHover: boolean) => {
          e.currentTarget.style.backgroundColor = isHover
            ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)'
            : '';
        };

        const likedSet = getLikedTrackIdSet(likedTrackIds);
        const isLiked = isMulti
          ? contextMenu.tracks.every((t) => likedSet.has(t.id))
          : likedSet.has(primaryTrack.id);

        return (
          <div
            className="fixed inset-0 z-50 pointer-events-auto"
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
                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-white/10 font-mono text-zinc-400">
                    {contextMenu.tracks.length}
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  if (isMulti) {
                    playTrack(contextMenu.tracks[0], sortedTracksRef.current);
                  } else {
                    playTrack(primaryTrack, sortedTracksRef.current);
                  }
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
                  if (isMulti) {
                    addTracksToQueue(contextMenu.tracks);
                  } else {
                    addToQueue(primaryTrack);
                  }
                  setContextMenu(null);
                }}
                onMouseEnter={(e) => handleItemHover(e, true)}
                onMouseLeave={(e) => handleItemHover(e, false)}
                className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
              >
                <ListEnd className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                <span>{isMulti ? `Add ${contextMenu.tracks.length} to Queue` : 'Add to Queue'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (isMulti) {
                    playNextTracks(contextMenu.tracks);
                  } else {
                    playNext(primaryTrack);
                  }
                  setContextMenu(null);
                }}
                onMouseEnter={(e) => handleItemHover(e, true)}
                onMouseLeave={(e) => handleItemHover(e, false)}
                className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
              >
                <ListPlus className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                <span>{isMulti ? `Play ${contextMenu.tracks.length} Next` : 'Play Next'}</span>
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
                        ? 'right-full mr-1 before:absolute before:-right-3 before:inset-y-0 before:w-3 before:content-[\'\']'
                        : 'left-full ml-1 before:absolute before:-left-3 before:inset-y-0 before:w-3 before:content-[\'\']'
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
                              <span className="flex items-center justify-center shrink-0 w-4 h-4 ml-1.5 translate-y-[0.5px]">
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

              {/* Single-song actions (Details & Linking) */}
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
                          <Link2 className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                          <span className="truncate">
                            {isLinkedSong ? 'Edit Linked Suite...' : 'Link to Song / Create Suite...'}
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
                            <Play className="w-4 h-4 fill-current" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                            <span className="truncate">Play Linked Suite</span>
                          </button>
                        )}

                        {nextTrack && (
                          <button
                            type="button"
                            onClick={() => {
                              usePlayerStore.getState().addTrackToChain(primaryTrack.id, nextTrack.id, 'after');
                              setContextMenu(null);
                            }}
                            onMouseEnter={(e) => handleItemHover(e, true)}
                            onMouseLeave={(e) => handleItemHover(e, false)}
                            className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
                            title={`Link to play seamlessly into "${nextTrack.title}"`}
                          >
                            <Link2 className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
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
                            <Unlink className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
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
                    <Info className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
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
      })()}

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
