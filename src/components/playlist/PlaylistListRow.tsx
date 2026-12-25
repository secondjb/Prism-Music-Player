import React, { useState } from 'react';
import { Music, Play, Heart } from 'lucide-react';
import { IconButton } from '../ui';
import { Playlist, Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';

export interface PlaylistListRowProps {
  playlist: Playlist;
  tracks: Track[];
  isLiked?: boolean;
  onPlay: (e: React.MouseEvent) => void;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  isDragOver: boolean;
}

export const PlaylistListRow: React.FC<PlaylistListRowProps> = ({
  playlist,
  tracks,
  isLiked = false,
  onPlay,
  onClick,
  onContextMenu,
  onDrop,
  onDragOver,
  onDragLeave,
  isDragOver,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const firstTrack = tracks[0] || null;
  const art = useTrackArt(firstTrack, { thumbnail: true, maxSize: 128 });

  return (
    <div
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDragEnter={(e) => e.preventDefault()}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`group flex items-center justify-between p-3 rounded-xl border cursor-pointer transition-all duration-150 hover:bg-white/5 ${
        isDragOver ? 'border-accent' : 'border-transparent hover:border-white/[0.08]'
      }`}
      style={{
        backgroundColor: isDragOver
          ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)'
          : undefined,
      }}
    >
      <div className="flex flex-row items-center gap-4 min-w-0 flex-1">
        <div className="relative w-11 h-11 rounded-[10px] overflow-hidden bg-zinc-900 border border-white/[0.08] shrink-0">
          {isLiked ? (
            <div
              className="w-full h-full flex items-center justify-center"
              style={{ background: 'linear-gradient(135deg, #ec4899 0%, #a855f7 100%)' }}
            >
              <Heart size={20} fill="#ffffff" color="#ffffff" />
            </div>
          ) : playlist.customCoverUri && !imgFailed ? (
            playlist.customCoverUri.startsWith('color:') ? (
              <div
                className="w-full h-full flex items-center justify-center"
                style={{ backgroundColor: playlist.customCoverUri.slice(6) }}
              >
                <Music size={20} style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
              </div>
            ) : (
              <img
                src={playlist.customCoverUri}
                alt={playlist.name}
                onError={() => setImgFailed(true)}
                className="w-full h-full object-cover"
              />
            )
          ) : art ? (
            <img src={art} alt={playlist.name} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <Music size={20} className="text-zinc-600" />
            </div>
          )}

          {tracks.length > 0 && (
            <IconButton
              size="sm"
              aria-label={`Play ${playlist.name}`}
              onClick={onPlay}
              className="absolute inset-0 w-full h-full bg-black/50 text-white rounded-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 hover:bg-black/60"
            >
              <Play size={16} fill="#ffffff" />
            </IconButton>
          )}
        </div>

        <span className="font-semibold text-white text-[13px] flex-1 truncate hover:underline">
          {playlist.name}
        </span>
      </div>

      <span className="text-zinc-500 text-[11px] font-mono ml-4 shrink-0">
        {tracks.length} tracks
      </span>
    </div>
  );
};
