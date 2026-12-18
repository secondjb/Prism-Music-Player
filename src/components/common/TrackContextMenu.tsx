import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Play,
  ListEnd,
  ListPlus,
  PlusCircle,
  ChevronDown,
  Check,
  Plus,
  Heart,
  Link2,
  Unlink,
  Info,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Track } from '../../types/player';
import { usePlayerStore } from '../../store/usePlayerStore';
import { CreatePlaylistModal } from '../CreatePlaylistModal';

export interface TrackContextMenuState {
  x: number;
  y: number;
  track: Track;
}

export interface TrackContextMenuProps {
  menu: TrackContextMenuState | null;
  onClose: () => void;
  onPlayTrack?: (track: Track) => void;
}

export const TrackContextMenu: React.FC<TrackContextMenuProps> = ({
  menu,
  onClose,
  onPlayTrack,
}) => {
  const {
    playlists,
    likedTrackIds,
    addToQueue,
    playNext,
    addTracksToPlaylist,
    createPlaylist,
    toggleLikeTrack,
    setInfoModalTrack,
    isTrackLinked,
    playLinkedSuite,
    unlinkChain,
    setQueue,
    playIndex,
  } = usePlayerStore(
    useShallow((s) => ({
      playlists: s.playlists,
      likedTrackIds: s.likedTrackIds,
      addToQueue: s.addToQueue,
      playNext: s.playNext,
      addTracksToPlaylist: s.addTracksToPlaylist,
      createPlaylist: s.createPlaylist,
      toggleLikeTrack: s.toggleLikeTrack,
      setInfoModalTrack: s.setInfoModalTrack,
      isTrackLinked: s.isTrackLinked,
      playLinkedSuite: s.playLinkedSuite,
      unlinkChain: s.unlinkChain,
      setQueue: s.setQueue,
      playIndex: s.playIndex,
    }))
  );

  const [playlistSubmenuOpen, setPlaylistSubmenuOpen] = useState(false);
  const [newPlaylistTrack, setNewPlaylistTrack] = useState<Track | null>(null);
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
    }, 150);
  }, []);

  useEffect(() => {
    return () => {
      if (playlistSubmenuTimerRef.current) {
        clearTimeout(playlistSubmenuTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!menu) {
      setPlaylistSubmenuOpen(false);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [menu, onClose]);

  const likedSet = useMemo(() => new Set(likedTrackIds), [likedTrackIds]);

  const handleItemHover = (e: React.MouseEvent<HTMLElement>, isHover: boolean) => {
    e.currentTarget.style.backgroundColor = isHover
      ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)'
      : '';
  };

  const handleClose = useCallback(() => {
    setPlaylistSubmenuOpen(false);
    onClose();
  }, [onClose]);

  const renderMenu = () => {
    if (!menu) return null;

    const primaryTrack = menu.track;
    const isLiked = likedSet.has(primaryTrack.id);
    const isLinkedSong = isTrackLinked(primaryTrack.id);

    const menuEstimatedHeight = isLinkedSong ? 380 : 320;
    const openUpward = menu.y > window.innerHeight - (menuEstimatedHeight + 40);
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - 236));
    const isNearRightEdge = left > window.innerWidth - 460;
    const posStyle: React.CSSProperties = openUpward
      ? {
          bottom: Math.max(16, window.innerHeight - menu.y),
          left,
          transformOrigin: 'bottom left',
        }
      : {
          top: Math.max(8, Math.min(menu.y, window.innerHeight - 100)),
          left,
          transformOrigin: 'top left',
        };

    return (
      <div
        className="fixed inset-0 z-50 pointer-events-auto"
        onClick={handleClose}
        onContextMenu={(e) => {
          e.preventDefault();
          handleClose();
        }}
      >
        <div
          role="menu"
          aria-label={`Options for ${primaryTrack.title}`}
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
            <span className="truncate">{primaryTrack.title}</span>
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (onPlayTrack) {
                onPlayTrack(primaryTrack);
              } else {
                setQueue([primaryTrack]);
                playIndex(0);
              }
              handleClose();
            }}
            onMouseEnter={(e) => handleItemHover(e, true)}
            onMouseLeave={(e) => handleItemHover(e, false)}
            className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
          >
            <Play className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            <span>Play Now</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              addToQueue(primaryTrack);
              handleClose();
            }}
            onMouseEnter={(e) => handleItemHover(e, true)}
            onMouseLeave={(e) => handleItemHover(e, false)}
            className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
          >
            <ListEnd className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            <span>Add to Queue</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              playNext(primaryTrack);
              handleClose();
            }}
            onMouseEnter={(e) => handleItemHover(e, true)}
            onMouseLeave={(e) => handleItemHover(e, false)}
            className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
          >
            <ListPlus className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            <span>Play Next</span>
          </button>

          {/* Add to Playlist with Submenu */}
          <div
            className="relative"
            onMouseEnter={handlePlaylistSubmenuEnter}
            onMouseLeave={handlePlaylistSubmenuLeave}
          >
            <button
              type="button"
              role="menuitem"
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
                    const isInPlaylist = pl.trackIds.includes(primaryTrack.id);
                    return (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => {
                          addTracksToPlaylist(pl.id, [primaryTrack.id]);
                          handleClose();
                        }}
                        onMouseEnter={(e) => handleItemHover(e, true)}
                        onMouseLeave={(e) => handleItemHover(e, false)}
                        className="flex items-center justify-between w-full px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer text-zinc-200 hover:text-white"
                      >
                        <span className="truncate pr-2">{pl.name}</span>
                        {isInPlaylist && (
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
                    setNewPlaylistTrack(primaryTrack);
                    handleClose();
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
            role="menuitem"
            onClick={() => {
              toggleLikeTrack(primaryTrack.id);
              handleClose();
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
            <span>{isLiked ? 'Unlike' : 'Like'}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setInfoModalTrack(primaryTrack);
              handleClose();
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
              role="menuitem"
              onClick={() => {
                playLinkedSuite(primaryTrack.id);
                handleClose();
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

          {isLinkedSong && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                unlinkChain(primaryTrack.id);
                handleClose();
              }}
              onMouseEnter={(e) => handleItemHover(e, true)}
              onMouseLeave={(e) => handleItemHover(e, false)}
              className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
            >
              <Unlink className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
              <span>Unlink Song Suite</span>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setInfoModalTrack(primaryTrack);
              handleClose();
            }}
            onMouseEnter={(e) => handleItemHover(e, true)}
            onMouseLeave={(e) => handleItemHover(e, false)}
            className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors text-left font-medium cursor-pointer text-zinc-200 hover:text-white"
          >
            <Info className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            <span>Song Details & Specs</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {renderMenu()}
      <CreatePlaylistModal
        isOpen={Boolean(newPlaylistTrack)}
        onClose={() => setNewPlaylistTrack(null)}
        onConfirm={(name) => {
          createPlaylist(name);
          const latestPlaylists = usePlayerStore.getState().playlists;
          const created = latestPlaylists[latestPlaylists.length - 1];
          if (created && newPlaylistTrack) {
            addTracksToPlaylist(created.id, [newPlaylistTrack.id]);
          }
          setNewPlaylistTrack(null);
        }}
        title="New Playlist"
        description={
          newPlaylistTrack
            ? `Create a new playlist containing "${newPlaylistTrack.title}".`
            : 'Enter a name for your new playlist.'
        }
      />
    </>
  );
};
