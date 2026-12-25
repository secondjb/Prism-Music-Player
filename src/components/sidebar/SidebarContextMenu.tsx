import React from 'react';
import { Play, ListPlus, ListVideo } from 'lucide-react';
import { ContextPointMenu, DropdownMenuItem } from '../ui';
import { usePlayerStore } from '../../store/usePlayerStore';
import { Track } from '../../types/player';

export interface SidebarContextMenuProps {
  anchorPosition: { top: number; left: number } | null;
  onClose: () => void;
  playlistId: string | null;
  playlistName: string;
}

export const SidebarContextMenu: React.FC<SidebarContextMenuProps> = ({
  anchorPosition,
  onClose,
  playlistId,
  playlistName,
}) => {
  const addPlaylistToQueue = usePlayerStore((s) => s.addPlaylistToQueue);
  const playPlaylistNext = usePlayerStore((s) => s.playPlaylistNext);

  if (!playlistId) return null;

  const handlePlayNow = () => {
    const store = usePlayerStore.getState();
    let targetTracks: Track[] = [];
    if (playlistId === '__liked__') {
      targetTracks = store.tracks.filter((t) => store.likedTrackIds.includes(t.id));
    } else {
      const pl = store.playlists.find((p) => p.id === playlistId);
      if (pl) {
        targetTracks = pl.trackIds
          .map((id) => store.tracks.find((t) => t.id === id))
          .filter((t): t is Track => Boolean(t));
      }
    }
    if (targetTracks.length > 0) {
      store.playTrack(targetTracks[0], targetTracks);
    }
    onClose();
  };

  return (
    <ContextPointMenu
      open={Boolean(anchorPosition)}
      anchorPosition={anchorPosition}
      onClose={onClose}
      className="min-w-[190px] p-1"
    >
      <div className="block px-3 py-1 font-bold text-zinc-400 text-[11px] truncate border-b border-white/8 mb-1">
        {playlistName}
      </div>

      <DropdownMenuItem onClick={handlePlayNow}>
        <span className="flex items-center justify-center w-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }}>
          <Play size={16} />
        </span>
        <span className="text-xs font-medium">Play Now</span>
      </DropdownMenuItem>

      <DropdownMenuItem
        onClick={() => {
          playPlaylistNext(playlistId);
          onClose();
        }}
      >
        <span className="flex items-center justify-center w-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }}>
          <ListPlus size={16} />
        </span>
        <span className="text-xs font-medium">Play Next (After Song)</span>
      </DropdownMenuItem>

      <DropdownMenuItem
        onClick={() => {
          addPlaylistToQueue(playlistId);
          onClose();
        }}
      >
        <span className="flex items-center justify-center w-4 shrink-0 text-zinc-400">
          <ListVideo size={16} />
        </span>
        <span className="text-xs font-medium">Add Playlist to Queue</span>
      </DropdownMenuItem>
    </ContextPointMenu>
  );
};
