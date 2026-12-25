import React, { useState } from 'react';
import {
  Play,
  ListPlus,
  PlusCircle,
  Heart,
  Info,
  Trash2,
  Check,
  Plus,
  ChevronRight,
} from 'lucide-react';
import { ContextPointMenu, DropdownMenuItem, DropdownMenuSeparator } from '../ui';
import { Track, Playlist } from '../../types/player';

export interface QueueContextMenuProps {
  anchorPosition: { top: number; left: number } | null;
  onClose: () => void;
  track: Track | null;
  isLiked: boolean;
  onToggleLike: (trackId: string) => void;
  playlists: Playlist[];
  onAddToPlaylist: (playlistId: string, trackId: string) => void;
  onCreatePlaylist: () => void;
  onPlayNow: () => void;
  onPlayNext: () => void;
  onRemove: () => void;
  onOpenDetails: () => void;
  canRemove: boolean;
}

export const QueueContextMenu: React.FC<QueueContextMenuProps> = ({
  anchorPosition,
  onClose,
  track,
  isLiked,
  onToggleLike,
  playlists,
  onAddToPlaylist,
  onCreatePlaylist,
  onPlayNow,
  onPlayNext,
  onRemove,
  onOpenDetails,
  canRemove,
}) => {
  const [showPlaylists, setShowPlaylists] = useState(false);

  if (!track) return null;

  const handleCloseAll = () => {
    setShowPlaylists(false);
    onClose();
  };

  return (
    <ContextPointMenu
      open={Boolean(anchorPosition)}
      anchorPosition={anchorPosition}
      onClose={handleCloseAll}
      className="min-w-[200px] p-1"
    >
      <div className="block px-3 py-1 font-bold text-zinc-400 text-[11px] truncate border-b border-white/8 mb-1">
        {track.title}
      </div>

      {!showPlaylists ? (
        <>
          <DropdownMenuItem
            onClick={() => {
              onPlayNow();
              handleCloseAll();
            }}
          >
            <span className="flex items-center justify-center w-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }}>
              <Play size={16} />
            </span>
            <span className="text-xs font-medium">Play Now</span>
          </DropdownMenuItem>

          <DropdownMenuItem
            onClick={() => {
              onPlayNext();
              handleCloseAll();
            }}
          >
            <span className="flex items-center justify-center w-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }}>
              <ListPlus size={16} />
            </span>
            <span className="text-xs font-medium">Play Next</span>
          </DropdownMenuItem>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowPlaylists(true);
            }}
            className="w-full flex cursor-pointer select-none items-center justify-between text-xs rounded-lg px-2.5 py-1.5 my-0.5 gap-2.5 outline-none transition-colors hover:bg-accent/22 hover:text-white"
          >
            <span className="flex items-center gap-2.5">
              <span className="flex items-center justify-center w-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }}>
                <PlusCircle size={16} />
              </span>
              <span className="text-xs font-medium">Add to Playlist</span>
            </span>
            <ChevronRight size={14} className="text-zinc-400" />
          </button>

          <DropdownMenuItem
            onClick={() => {
              onToggleLike(track.id);
              handleCloseAll();
            }}
          >
            <span
              className="flex items-center justify-center w-4 shrink-0"
              style={{ color: isLiked ? '#ec4899' : 'var(--color-stop-1, #6366f1)' }}
            >
              <Heart size={16} fill={isLiked ? '#ec4899' : 'transparent'} />
            </span>
            <span className="text-xs font-medium">
              {isLiked ? 'Unlike' : 'Like'}
            </span>
          </DropdownMenuItem>

          <DropdownMenuItem
            onClick={() => {
              onOpenDetails();
              handleCloseAll();
            }}
          >
            <span className="flex items-center justify-center w-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }}>
              <Info size={16} />
            </span>
            <span className="text-xs font-medium">Song Details & Specs</span>
          </DropdownMenuItem>

          {canRemove && (
            <>
              <DropdownMenuSeparator className="my-1 bg-white/8" />
              <DropdownMenuItem
                onClick={() => {
                  onRemove();
                  handleCloseAll();
                }}
                className="text-rose-400 hover:bg-red-500/15 hover:text-red-400 data-[highlighted]:bg-red-500/15 data-[highlighted]:text-red-400"
              >
                <span className="flex items-center justify-center w-4 shrink-0 text-inherit">
                  <Trash2 size={16} />
                </span>
                <span className="text-xs font-medium">Remove from Queue</span>
              </DropdownMenuItem>
            </>
          )}
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowPlaylists(false);
            }}
            className="w-full text-left px-2.5 py-1 text-[10px] font-bold text-zinc-400 uppercase tracking-[0.05em] border-b border-white/8 mb-1 hover:text-white cursor-pointer"
          >
            ← Your Playlists
          </button>

          <div className="max-h-60 overflow-y-auto custom-scrollbar">
            {playlists.length === 0 ? (
              <div className="px-2.5 py-1.5 text-[11px] text-zinc-400 italic">
                No playlists yet
              </div>
            ) : (
              playlists.map((pl) => {
                const inPlaylist = pl.trackIds.includes(track.id);
                return (
                  <DropdownMenuItem
                    key={pl.id}
                    onClick={() => {
                      onAddToPlaylist(pl.id, track.id);
                      handleCloseAll();
                    }}
                    className="flex justify-between"
                  >
                    <span className="text-xs truncate flex-1">
                      {pl.name}
                    </span>
                    {inPlaylist && (
                      <Check size={14} className="ml-2 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    )}
                  </DropdownMenuItem>
                );
              })
            )}
          </div>

          <DropdownMenuSeparator className="my-1 bg-white/8" />

          <DropdownMenuItem
            onClick={() => {
              onCreatePlaylist();
              handleCloseAll();
            }}
            className="text-accent"
          >
            <span className="flex items-center justify-center w-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }}>
              <Plus size={14} />
            </span>
            <span className="text-xs font-semibold">New Playlist...</span>
          </DropdownMenuItem>
        </>
      )}
    </ContextPointMenu>
  );
};
