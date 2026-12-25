import React, { useState, useRef } from 'react';
import { Heart, Sparkles } from 'lucide-react';
import { IconButton, Tooltip } from '../ui';
import { Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { usePlayerStore } from '../../store/usePlayerStore';
import { PlayerContextMenu } from './PlayerContextMenu';
import { ArtistLinks } from '../common/ArtistLinks';
import { cn } from '../../utils/cn';

export interface PlayerTrackInfoProps {
  currentTrack: Track | null;
  isLiked: boolean;
  onToggleLike: (trackId: string) => void;
  showAudioSpecs: boolean;
  onOpenCreatePlaylistModal: () => void;
}

const handleTrackDragStart = (e: React.DragEvent, track: Track) => {
  if (!track || !track.id) return;
  e.dataTransfer.setData(
    'text/plain',
    JSON.stringify({ type: 'tracks', ids: [track.id] })
  );
  e.dataTransfer.effectAllowed = 'copy';

  const ghost = document.createElement('div');
  ghost.style.position = 'absolute';
  ghost.style.top = '-9999px';
  ghost.style.left = '-9999px';
  ghost.className =
    'glass-panel text-white text-xs font-semibold px-3 py-1.5 rounded-xl shadow-2xl z-50 flex items-center gap-2 border border-white/20';
  ghost.style.background = 'rgba(20, 20, 24, 0.95)';
  const iconSpan = document.createElement('span');
  iconSpan.textContent = '🎵';
  const titleSpan = document.createElement('span');
  titleSpan.style.maxWidth = '200px';
  titleSpan.style.overflow = 'hidden';
  titleSpan.style.textOverflow = 'ellipsis';
  titleSpan.style.whiteSpace = 'nowrap';
  titleSpan.textContent = track.title || 'Song';
  ghost.append(iconSpan, ' ', titleSpan);

  document.body.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, 20, 15);
  setTimeout(() => {
    if (document.body.contains(ghost)) {
      document.body.removeChild(ghost);
    }
  }, 0);
};

export const PlayerTrackInfo: React.FC<PlayerTrackInfoProps> = ({
  currentTrack,
  isLiked,
  onToggleLike,
  showAudioSpecs,
  onOpenCreatePlaylistModal,
}) => {
  const trackArt = useTrackArt(currentTrack, { thumbnail: true, maxSize: 128 });
  const containerRef = useRef<HTMLDivElement>(null);

  const [contextMenuAnchor, setContextMenuAnchor] = useState<HTMLElement | null>(null);

  const playlists = usePlayerStore((s) => s.playlists);
  const addTrackToPlaylist = usePlayerStore((s) => s.addTrackToPlaylist);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const playNext = usePlayerStore((s) => s.playNext);
  const setInfoModalTrack = usePlayerStore((s) => s.setInfoModalTrack);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (currentTrack) {
      setContextMenuAnchor(containerRef.current);
    }
  };

  if (!currentTrack) {
    return (
      <div className="flex items-center gap-3 min-w-[200px] flex-1 max-w-[35%] sm:max-w-[40%] md:max-w-[35%] lg:max-w-[30%]">
        <div className="w-[52px] h-[52px] rounded-xl bg-white/5 border border-white/8 flex items-center justify-center text-zinc-600 shrink-0">
          <Sparkles size={20} className="text-zinc-600" />
        </div>
        <div className="min-w-0">
          <div className="font-semibold text-zinc-400 text-[13px]">
            No track playing
          </div>
          <div className="text-zinc-500 text-[11px]">
            Select a song to start listening
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onContextMenu={handleContextMenu}
      className="flex items-center gap-3 min-w-0 flex-1 max-w-[35%] sm:max-w-[40%] md:max-w-[35%] lg:max-w-[30%] overflow-hidden"
    >
      {/* Album Art (Drag source) */}
      <div
        draggable
        onDragStart={(e) => handleTrackDragStart(e, currentTrack)}
        title="Drag song to playlist or right-click for options"
        className="relative w-[52px] h-[52px] rounded-xl overflow-hidden shrink-0 border border-white/10 bg-zinc-900 cursor-grab active:cursor-grabbing select-none shadow-[0_4px_12px_rgba(0,0,0,0.3)]"
      >
        {trackArt ? (
          <img
            src={trackArt}
            alt={currentTrack.title}
            className="w-full h-full object-cover pointer-events-none"
          />
        ) : (
          <div
            className="w-full h-full flex items-center justify-center"
            style={{
              background:
                'linear-gradient(135deg, color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, #18181b), color-mix(in srgb, var(--color-stop-2, #8b5cf6) 20%, #09090b))',
            }}
          >
            <Sparkles size={20} style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 75%, white)' }} />
          </div>
        )}
      </div>

      {/* Song Details & Badges */}
      <div className="min-w-0 flex-1 overflow-hidden flex flex-col justify-center">
        <div className="flex items-center gap-1 min-w-0 max-w-full overflow-hidden leading-tight">
          <div
            title={currentTrack.title}
            className="font-semibold text-[13px] leading-tight text-white min-w-0 shrink truncate block max-w-full"
          >
            {currentTrack.title}
          </div>

          <Tooltip title={isLiked ? 'Unlike' : 'Like'}>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={isLiked ? 'Unlike' : 'Like'}
              onClick={() => onToggleLike(currentTrack.id)}
              className={cn(
                'h-5 w-5 p-0.5 rounded-full shrink-0 hover:text-red-500',
                isLiked ? 'text-red-500' : 'text-zinc-400',
              )}
            >
              <Heart size={13} fill={isLiked ? '#ef4444' : 'transparent'} />
            </IconButton>
          </Tooltip>
        </div>

        <div
          title={currentTrack.artist}
          className="text-[11px] leading-tight text-zinc-400 min-w-0 max-w-full truncate block"
        >
          <ArtistLinks
            track={currentTrack}
            linkClassName="hover:text-[var(--color-stop-1,#818cf8)]"
          />
        </div>

        {showAudioSpecs && (
          <div className="flex items-center gap-1.5 mt-0.5 min-w-0 overflow-hidden flex-nowrap">
            <span
              className="shrink-0 px-1.5 py-[1px] text-[9px] font-mono font-bold rounded border leading-[1.2] whitespace-nowrap"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                color: 'var(--color-stop-1, #6366f1)',
              }}
            >
              FLAC
            </span>
            <span className="font-mono text-zinc-500 text-[10px] min-w-0 truncate whitespace-nowrap">
              {(currentTrack.sample_rate / 1000).toFixed(1)}kHz / {currentTrack.bit_depth}bit
            </span>
          </div>
        )}
      </div>

      {/* Context Menu */}
      <PlayerContextMenu
        anchorEl={contextMenuAnchor}
        open={Boolean(contextMenuAnchor)}
        onClose={() => setContextMenuAnchor(null)}
        track={currentTrack}
        isLiked={isLiked}
        onToggleLike={() => onToggleLike(currentTrack.id)}
        playlists={playlists}
        onAddToPlaylist={addTrackToPlaylist}
        onCreatePlaylist={onOpenCreatePlaylistModal}
        onAddToQueue={() => addToQueue(currentTrack)}
        onPlayNext={() => playNext(currentTrack)}
        onOpenDetails={() => setInfoModalTrack(currentTrack)}
      />
    </div>
  );
};
