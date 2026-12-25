import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Play,
  ListEnd,
  ListPlus,
  PlusCircle,
  Heart,
  Check,
  X,
  Plus,
  Trash2,
  Mic2,
} from 'lucide-react';
import { Button, IconButton } from './ui';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track } from '../types/player';
import { CreatePlaylistModal } from './CreatePlaylistModal';

export const BatchActionPill: React.FC = () => {
  const selectedTrackIds = usePlayerStore((s) => s.selectedTrackIds);
  const clearSelection = usePlayerStore((s) => s.clearSelection);
  const libraryTracks = usePlayerStore((s) => s.tracks);
  const queueTracks = usePlayerStore((s) => s.queue);
  const userQueueTracks = usePlayerStore((s) => s.userQueue);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const playlists = usePlayerStore((s) => s.playlists);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const activePlaylistId = usePlayerStore((s) => s.activePlaylistId);
  const setQueue = usePlayerStore((s) => s.setQueue);
  const playIndex = usePlayerStore((s) => s.playIndex);
  const addTracksToQueue = usePlayerStore((s) => s.addTracksToQueue);
  const playNextTracks = usePlayerStore((s) => s.playNextTracks);
  const likeMultipleTracks = usePlayerStore((s) => s.likeMultipleTracks);
  const addTracksToPlaylist = usePlayerStore((s) => s.addTracksToPlaylist);
  const removeTracksFromPlaylist = usePlayerStore((s) => s.removeTracksFromPlaylist);
  const createPlaylist = usePlayerStore((s) => s.createPlaylist);
  const openLyricsFinderForTracks = usePlayerStore((s) => s.openLyricsFinderForTracks);

  const [batchQueueAdded, setBatchQueueAdded] = useState(false);
  const [batchNextAdded, setBatchNextAdded] = useState(false);
  const [playlistMenuOpen, setPlaylistMenuOpen] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);

  const playlistButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const isViewingPlaylist =
    activeTab === 'playlists' && Boolean(activePlaylistId) && activePlaylistId !== '__liked__';

  const selectedTracks = useMemo(() => {
    const trackMap = new Map<string, Track>();
    libraryTracks.forEach((t) => trackMap.set(t.id, t));
    queueTracks.forEach((t) => trackMap.set(t.id, t));
    userQueueTracks.forEach((t) => trackMap.set(t.id, t));
    return selectedTrackIds
      .map((id) => trackMap.get(id))
      .filter((t): t is Track => Boolean(t));
  }, [selectedTrackIds, libraryTracks, queueTracks, userQueueTracks]);

  const allSelectedLiked = useMemo(() => {
    if (selectedTrackIds.length === 0) return false;
    return selectedTrackIds.every((id) => likedTrackIds.includes(id));
  }, [selectedTrackIds, likedTrackIds]);

  // Close menu on click outside
  useEffect(() => {
    if (!playlistMenuOpen) return;

    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (playlistButtonRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setPlaylistMenuOpen(false);
    };

    window.addEventListener('pointerdown', handleOutsideClick);
    return () => {
      window.removeEventListener('pointerdown', handleOutsideClick);
    };
  }, [playlistMenuOpen]);

  if (selectedTrackIds.length <= 1) {
    return null;
  }

  const handlePlay = () => {
    if (selectedTracks.length > 0) {
      setQueue(selectedTracks);
      playIndex(0);
    }
  };

  const handleQueue = () => {
    if (selectedTracks.length > 0) {
      addTracksToQueue(selectedTracks);
      setBatchQueueAdded(true);
      setTimeout(() => setBatchQueueAdded(false), 1500);
    }
  };

  const handlePlayNext = () => {
    if (selectedTracks.length > 0) {
      playNextTracks(selectedTracks);
      setBatchNextAdded(true);
      setTimeout(() => setBatchNextAdded(false), 1500);
    }
  };

  const handleToggleLike = () => {
    likeMultipleTracks(selectedTrackIds, !allSelectedLiked);
  };

  return (
    <div
      className="batch-action-bar fixed bottom-[104px] left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-4 py-2.5 max-w-[calc(100vw-2rem)] select-none rounded-2xl backdrop-blur-2xl"
      style={{
        backgroundColor: 'rgba(18, 18, 24, 0.92)',
        border: '1px solid color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, rgba(255, 255, 255, 0.15))',
        boxShadow:
          '0 20px 50px -8px rgba(0, 0, 0, 0.85), 0 0 24px color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
      }}
    >
      {/* Selection count badge */}
      <div className="flex items-center gap-2 pr-3 border-r border-white/10">
        <div
          className="w-6 h-6 rounded-full text-white flex items-center justify-center text-[11px] font-mono font-extrabold"
          style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
        >
          {selectedTrackIds.length}
        </div>
        <span className="text-white font-semibold text-xs">Selected</span>
      </div>

      {/* Play Button */}
      <Button
        size="sm"
        variant="primary"
        onClick={handlePlay}
        className="rounded-[10px] px-3.5 py-1 text-xs font-bold gap-1.5 shadow-[0_4px_14px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_40%,transparent)]"
      >
        <Play size={14} fill="currentColor" />
        <span>Play</span>
      </Button>

      {/* Add to Queue Button */}
      <Button
        size="sm"
        variant="secondary"
        onClick={handleQueue}
        className={
          batchQueueAdded
            ? 'rounded-[10px] px-3 py-1 text-xs font-semibold gap-1.5 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
            : 'rounded-[10px] px-3 py-1 text-xs font-semibold gap-1.5 bg-white/8 text-white hover:bg-white/15'
        }
      >
        {batchQueueAdded ? (
          <Check size={14} className="text-emerald-400" />
        ) : (
          <ListEnd size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
        )}
        <span>{batchQueueAdded ? 'Queued!' : 'Queue'}</span>
      </Button>

      {/* Play Next Button */}
      <Button
        size="sm"
        variant="secondary"
        onClick={handlePlayNext}
        className={
          batchNextAdded
            ? 'rounded-[10px] px-3 py-1 text-xs font-semibold gap-1.5 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
            : 'rounded-[10px] px-3 py-1 text-xs font-semibold gap-1.5 bg-white/8 text-white hover:bg-white/15'
        }
      >
        {batchNextAdded ? (
          <Check size={14} className="text-emerald-400" />
        ) : (
          <ListPlus size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
        )}
        <span>{batchNextAdded ? 'Next!' : 'Next'}</span>
      </Button>

      {/* Add to Playlist Button with Dropdown Popup */}
      <div className="relative">
        <Button
          ref={playlistButtonRef}
          size="sm"
          variant="secondary"
          onClick={() => setPlaylistMenuOpen((prev) => !prev)}
          className={
            playlistMenuOpen
              ? 'rounded-[10px] px-3 py-1 text-xs font-semibold gap-1.5 bg-white/16 text-white hover:bg-white/15'
              : 'rounded-[10px] px-3 py-1 text-xs font-semibold gap-1.5 bg-white/8 text-white hover:bg-white/15'
          }
        >
          <PlusCircle size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
          <span>Playlist</span>
        </Button>

        {playlistMenuOpen && (
          <div
            ref={menuRef}
            className="context-menu-container absolute bottom-full mb-3 left-1/2 -translate-x-1/2 w-52 border rounded-xl p-1.5 flex flex-col gap-0.5 text-xs text-zinc-300 z-50 shadow-2xl animate-in fade-in zoom-in-95 duration-100"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 10%, #141416)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, rgba(255, 255, 255, 0.12))',
              boxShadow: '0 12px 36px -4px rgba(0, 0, 0, 0.7), 0 0 16px color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
              backdropFilter: 'blur(24px)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {isViewingPlaylist && activePlaylistId && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    removeTracksFromPlaylist(activePlaylistId, selectedTrackIds);
                    clearSelection();
                    setPlaylistMenuOpen(false);
                  }}
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer text-red-400 hover:text-red-300 hover:bg-red-500/15"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove from this Playlist</span>
                </button>
                <div
                  className="border-t my-0.5"
                  style={{
                    borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.08))',
                  }}
                />
              </>
            )}

            <div
              className="px-2.5 py-1 text-[10px] font-semibold text-zinc-400 border-b uppercase tracking-wider"
              style={{
                borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.08))',
              }}
            >
              Your Playlists
            </div>

            <div className="max-h-56 overflow-y-auto custom-scrollbar flex flex-col gap-0.5">
              {playlists.length === 0 ? (
                <div className="px-2.5 py-2 text-zinc-500 italic text-[11px]">No playlists yet</div>
              ) : (
                playlists.map((pl) => {
                  const allInPlaylist = selectedTrackIds.every((id) => pl.trackIds.includes(id));
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => {
                        if (allInPlaylist) {
                          removeTracksFromPlaylist(pl.id, selectedTrackIds);
                        } else {
                          addTracksToPlaylist(pl.id, selectedTrackIds);
                        }
                        setPlaylistMenuOpen(false);
                      }}
                      className="flex items-center justify-between w-full px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer text-zinc-200 hover:text-white hover:bg-white/10"
                    >
                      <span className="truncate pr-2 font-medium">{pl.name}</span>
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
            </div>

            <div
              className="border-t my-0.5"
              style={{
                borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.08))',
              }}
            />

            <button
              type="button"
              onClick={() => {
                setPlaylistMenuOpen(false);
                setShowCreateModal(true);
              }}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer font-medium hover:bg-white/10"
              style={{ color: 'var(--color-stop-1, #6366f1)' }}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Playlist...</span>
            </button>
          </div>
        )}
      </div>

      {/* Remove from active playlist button if viewing one */}
      {isViewingPlaylist && activePlaylistId && (
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            removeTracksFromPlaylist(activePlaylistId, selectedTrackIds);
            clearSelection();
          }}
          className="rounded-[10px] px-3 py-1 text-xs font-semibold gap-1.5 bg-red-500/15 text-red-400 border-transparent hover:bg-red-500/25 hover:text-red-500"
        >
          <Trash2 size={14} />
          <span>Remove</span>
        </Button>
      )}

      {/* Search Lyrics Button */}
      <Button
        size="sm"
        variant="secondary"
        onClick={() => openLyricsFinderForTracks(selectedTrackIds)}
        className="rounded-[10px] px-3 py-1 text-xs font-semibold gap-1.5 bg-white/8 text-white whitespace-nowrap hover:bg-white/15"
        title="Search lyrics for selected tracks in Settings"
      >
        <Mic2 size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
        <span>Lyrics</span>
      </Button>

      {/* Like / Unlike Button */}
      <IconButton
        size="sm"
        variant="subtle"
        onClick={handleToggleLike}
        className="bg-white/8 p-1.5 rounded-[10px] hover:bg-white/15"
        style={{ color: allSelectedLiked ? '#ec4899' : 'var(--color-stop-1, #6366f1)' }}
        title={allSelectedLiked ? 'Unlike Selected' : 'Like Selected'}
        aria-label={allSelectedLiked ? 'Unlike Selected' : 'Like Selected'}
      >
        <Heart size={16} fill={allSelectedLiked ? '#ec4899' : 'transparent'} />
      </IconButton>

      {/* Clear Selection Button */}
      <IconButton
        size="sm"
        variant="ghost"
        onClick={clearSelection}
        className="text-zinc-400 p-1.5 rounded-[10px] hover:text-white hover:bg-white/10"
        title="Clear Selection (Esc)"
        aria-label="Clear Selection"
      >
        <X size={16} />
      </IconButton>

      {/* Create Playlist Modal */}
      <CreatePlaylistModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onConfirm={(name) => {
          createPlaylist(name);
          setTimeout(() => {
            const latest = usePlayerStore.getState().playlists;
            const created = latest.find((p) => p.name === name);
            if (created) {
              addTracksToPlaylist(created.id, selectedTrackIds);
            }
          }, 50);
        }}
      />
    </div>
  );
};
