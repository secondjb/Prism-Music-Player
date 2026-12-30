import React, { useState } from 'react';
import { Music, Play, Heart } from 'lucide-react';
import { Playlist, Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { cn } from '../../utils/cn';

export interface PlaylistCardProps {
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

export const PlaylistCard: React.FC<PlaylistCardProps> = ({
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
  const art = useTrackArt(firstTrack, { thumbnail: true, maxSize: 256 });

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDragEnter={(e) => e.preventDefault()}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      className={cn(
        'group flex flex-col p-2.5 rounded-2xl transition-colors duration-150 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25',
        isDragOver
          ? 'bg-white/[0.1] ring-2 ring-[var(--color-stop-1,#a78bfa)]'
          : 'hover:bg-white/[0.05]'
      )}
    >
      {/* Artwork Box */}
      <div className="relative aspect-square w-full overflow-hidden rounded-xl ring-1 ring-white/[0.09] bg-white/[0.03] shadow-[0_8px_24px_rgba(0,0,0,0.28)]">
        {isLiked ? (
          <div
            className="w-full h-full flex items-center justify-center"
            style={{ background: 'linear-gradient(135deg, #ec4899 0%, #a855f7 100%)' }}
          >
            <Heart size={44} fill="#ffffff" color="#ffffff" />
          </div>
        ) : playlist.customCoverUri && !imgFailed ? (
          playlist.customCoverUri.startsWith('color:') ? (
            <div
              className="w-full h-full flex items-center justify-center"
              style={{ backgroundColor: playlist.customCoverUri.slice(6) }}
            >
              <Music size={40} style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
            </div>
          ) : (
            <img
              src={playlist.customCoverUri}
              alt={playlist.name}
              onError={() => setImgFailed(true)}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
            />
          )
        ) : art ? (
          <img
            src={art}
            alt={playlist.name}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-zinc-500 bg-white/[0.02]">
            <Music
              size={38}
              className="opacity-50"
              style={{ color: 'color-mix(in srgb, var(--color-stop-1, #a78bfa) 65%, #d4d4d8)' }}
            />
          </div>
        )}

        {/* Hover Play Button */}
        {tracks.length > 0 && (
          <button
            type="button"
            aria-label={`Play ${playlist.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onPlay(e);
            }}
            className={cn(
              'absolute bottom-2.5 right-2.5 w-10 h-10 rounded-full flex items-center justify-center text-white shadow-xl cursor-pointer',
              'opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 focus-visible:opacity-100 focus-visible:translate-y-0',
              'transition-all duration-200 ease-out hover:scale-105 active:scale-95'
            )}
            style={{ background: 'var(--color-stop-1, #7c3aed)' }}
          >
            <Play className="w-4 h-4 fill-current translate-x-[1px]" />
          </button>
        )}
      </div>

      {/* Title & Count */}
      <div className="min-w-0">
        <div title={playlist.name} className="text-[13px] font-semibold text-zinc-100 truncate mt-2.5">
          {playlist.name}
        </div>
        <div className="text-[11px] text-zinc-500 tabular-nums truncate mt-0.5">
          {tracks.length} song{tracks.length !== 1 ? 's' : ''}
        </div>
      </div>
    </div>
  );
};
