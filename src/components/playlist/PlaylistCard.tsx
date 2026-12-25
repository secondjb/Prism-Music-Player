import React, { useState } from 'react';
import { Music, Play, Heart } from 'lucide-react';
import { Playlist, Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';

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
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDragEnter={(e) => e.preventDefault()}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`group rounded-2xl p-4 flex flex-col gap-3 cursor-pointer transition-all duration-200 bg-gradient-to-br from-white/[0.045] to-white/[0.015] border hover:bg-[rgba(28,28,36,0.65)] hover:-translate-y-1 hover:shadow-[0_12px_28px_-4px_rgba(0,0,0,0.45)] hover:border-white/[0.16] ${
        isDragOver ? 'border-accent' : 'border-white/[0.08] shadow-[0_4px_20px_-2px_rgba(0,0,0,0.25)]'
      }`}
      style={{
        backgroundColor: isDragOver
          ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, rgba(22, 22, 28, 0.7))'
          : 'rgba(22, 22, 28, 0.5)',
        boxShadow: isDragOver
          ? '0 0 20px color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)'
          : undefined,
      }}
    >
      {/* Artwork Box */}
      <div className="relative w-full aspect-square rounded-xl overflow-hidden bg-zinc-900 border border-white/10 shadow-[0_4px_12px_rgba(0,0,0,0.3)]">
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
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
            />
          )
        ) : art ? (
          <img
            src={art}
            alt={playlist.name}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
        ) : (
          <div
            className="w-full h-full flex items-center justify-center"
            style={{
              background:
                'linear-gradient(135deg, color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, #18181b), color-mix(in srgb, var(--color-stop-2, #8b5cf6) 20%, #09090b))',
            }}
          >
            <Music size={40} style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 75%, white)' }} />
          </div>
        )}

        {/* Hover Play Button */}
        {tracks.length > 0 && (
          <div
            onClick={onPlay}
            className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity duration-200"
          >
            <div
              className="w-12 h-12 rounded-full bg-accent text-white flex items-center justify-center transition-transform duration-150 hover:scale-110"
              style={{
                boxShadow: '0 8px 24px color-mix(in srgb, var(--color-stop-1, #6366f1) 45%, transparent)',
              }}
            >
              <Play size={22} fill="#ffffff" style={{ marginLeft: 2 }} />
            </div>
          </div>
        )}
      </div>

      {/* Title & Count */}
      <div className="min-w-0 flex flex-col">
        <span title={playlist.name} className="font-bold text-white text-[13px] truncate">
          {playlist.name}
        </span>
        <span className="text-zinc-500 text-[11px] font-mono mt-0.5">
          {tracks.length} track{tracks.length !== 1 ? 's' : ''}
        </span>
      </div>
    </div>
  );
};
