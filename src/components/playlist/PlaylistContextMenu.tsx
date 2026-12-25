import React from 'react';
import { Play, ListPlus, ListVideo, Pencil, Trash2 } from 'lucide-react';
import { ContextPointMenu, DropdownMenuItem, DropdownMenuSeparator } from '../ui';
import { Playlist } from '../../types/player';

export interface PlaylistContextMenuProps {
  anchorPosition: { top: number; left: number } | null;
  onClose: () => void;
  playlist: Playlist | null;
  onPlay: (pl: Playlist) => void;
  onPlayNext: (plId: string) => void;
  onAddToQueue: (plId: string) => void;
  onRename: (pl: Playlist) => void;
  onDelete: (plId: string) => void;
}

export const PlaylistContextMenu: React.FC<PlaylistContextMenuProps> = ({
  anchorPosition,
  onClose,
  playlist,
  onPlay,
  onPlayNext,
  onAddToQueue,
  onRename,
  onDelete,
}) => {
  if (!playlist) return null;

  const isLiked = playlist.id === '__liked__';

  return (
    <ContextPointMenu
      open={Boolean(anchorPosition)}
      anchorPosition={anchorPosition}
      onClose={onClose}
      className="min-w-[190px] p-1"
    >
      <div className="block px-3 py-1 font-bold text-zinc-400 text-[11px] truncate border-b border-white/[0.08] mb-1">
        {playlist.name}
      </div>

      <DropdownMenuItem
        onClick={() => {
          onPlay(playlist);
          onClose();
        }}
      >
        <span className="inline-flex w-5 shrink-0 items-center text-accent">
          <Play size={16} />
        </span>
        <span className="text-xs font-medium">Play Now</span>
      </DropdownMenuItem>

      <DropdownMenuItem
        onClick={() => {
          onPlayNext(playlist.id);
          onClose();
        }}
      >
        <span className="inline-flex w-5 shrink-0 items-center text-accent">
          <ListPlus size={16} />
        </span>
        <span className="text-xs font-medium">Play Next</span>
      </DropdownMenuItem>

      <DropdownMenuItem
        onClick={() => {
          onAddToQueue(playlist.id);
          onClose();
        }}
      >
        <span className="inline-flex w-5 shrink-0 items-center text-zinc-400">
          <ListVideo size={16} />
        </span>
        <span className="text-xs font-medium">Add to Queue</span>
      </DropdownMenuItem>

      {!isLiked && (
        <>
          <DropdownMenuSeparator />

          <DropdownMenuItem
            onClick={() => {
              onRename(playlist);
              onClose();
            }}
          >
            <span className="inline-flex w-5 shrink-0 items-center text-zinc-400">
              <Pencil size={15} />
            </span>
            <span className="text-xs font-medium">Rename</span>
          </DropdownMenuItem>

          <DropdownMenuItem
            onClick={() => {
              onDelete(playlist.id);
              onClose();
            }}
            className="text-rose-400 hover:bg-red-500/15 hover:text-red-400"
          >
            <span className="inline-flex w-5 shrink-0 items-center">
              <Trash2 size={15} />
            </span>
            <span className="text-xs font-medium">Delete</span>
          </DropdownMenuItem>
        </>
      )}
    </ContextPointMenu>
  );
};
