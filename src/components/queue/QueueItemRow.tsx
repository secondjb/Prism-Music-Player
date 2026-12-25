import React from 'react';
import { Play, X, GripVertical, Music } from 'lucide-react';
import { IconButton } from '../ui';
import { Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { usePlayerStore } from '../../store/usePlayerStore';
import { ArtistLinks } from '../common/ArtistLinks';
import { cn } from '../../utils/cn';

export interface QueueItemRowProps {
  track: Track;
  idx: number;
  isPlaying: boolean;
  onPlay: () => void;
  onRemove: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onDragStart?: (idx: number) => void;
  onDragOverRow?: (idx: number, pos: 'top' | 'bottom') => void;
  onDragEnd?: () => void;
  onDrop?: (targetIdx: number) => void;
  isDragging?: boolean;
  dropIndicator?: 'top' | 'bottom' | null;
}

const formatDuration = (seconds?: number): string => {
  if (!seconds || seconds <= 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

export const QueueItemRow: React.FC<QueueItemRowProps> = ({
  track,
  idx,
  isPlaying,
  onPlay,
  onRemove,
  onContextMenu,
  onDragStart,
  onDragOverRow,
  onDragEnd,
  onDrop,
  isDragging,
  dropIndicator,
}) => {
  const art = useTrackArt(track, { thumbnail: true, maxSize: 128 });
  const isDraggable = Boolean(onDragStart);

  const handleDragStart = (e: React.DragEvent) => {
    if (!onDragStart) return;

    const ghost = document.createElement('div');
    ghost.style.position = 'absolute';
    ghost.style.top = '-9999px';
    ghost.style.left = '-9999px';
    ghost.className = 'text-white text-xs font-semibold px-3 py-1.5 rounded-full shadow-2xl z-50 border';
    ghost.style.backgroundColor = 'var(--color-stop-1, #6366f1)';
    ghost.style.borderColor = 'var(--color-stop-2, #818cf8)';
    const titleSpan = document.createElement('span');
    titleSpan.style.maxWidth = '180px';
    titleSpan.style.overflow = 'hidden';
    titleSpan.style.textOverflow = 'ellipsis';
    titleSpan.style.whiteSpace = 'nowrap';
    titleSpan.style.display = 'inline-block';
    titleSpan.textContent = `🎵 ${track.title || 'Song'}`;
    ghost.appendChild(titleSpan);

    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 15, 15);
    setTimeout(() => {
      if (document.body.contains(ghost)) {
        document.body.removeChild(ghost);
      }
    }, 0);

    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(idx));
    onDragStart(idx);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const pos = e.clientY > rect.top + rect.height / 2 ? 'bottom' : 'top';
    if (onDragOverRow) onDragOverRow(idx, pos);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (onDrop) onDrop(idx);
  };

  return (
    <div className="relative my-0.5">
      {/* Insertion line indicator */}
      {dropIndicator && (
        <div
          className={cn(
            'absolute left-0 right-0 h-[3px] rounded-full z-20',
            dropIndicator === 'top' ? '-top-0.5' : '-bottom-0.5',
          )}
          style={{
            backgroundColor: 'var(--color-stop-1, #6366f1)',
            boxShadow: '0 0 10px var(--color-stop-1, #6366f1)',
          }}
        />
      )}

      <div
        draggable={isDraggable}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onDragEnd={onDragEnd}
        onContextMenu={onContextMenu}
        onClick={isPlaying ? undefined : onPlay}
        className={cn(
          'group flex items-center gap-3 p-2 rounded-[10px] border transition-colors duration-150',
          isPlaying ? 'cursor-default' : 'cursor-pointer hover:bg-white/5',
          isDragging ? 'opacity-40' : 'opacity-100',
        )}
        style={{
          backgroundColor: isPlaying
            ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)'
            : 'transparent',
          borderColor: isPlaying
            ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)'
            : 'transparent',
        }}
      >
        {/* Drag handle */}
        {isDraggable && (
          <div className="text-zinc-600 cursor-grab flex items-center hover:text-white">
            <GripVertical size={14} />
          </div>
        )}

        {/* Thumbnail Artwork */}
        <div className="relative w-[38px] h-[38px] rounded-lg overflow-hidden bg-zinc-900 border border-white/8 shrink-0">
          {art ? (
            <img src={art} alt={track.title} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <Music size={16} className="text-zinc-600" />
            </div>
          )}

          {!isPlaying && (
            <div
              onClick={(e) => {
                e.stopPropagation();
                onPlay();
              }}
              className="absolute inset-0 bg-black/55 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150"
            >
              <Play size={16} fill="#ffffff" />
            </div>
          )}
        </div>

        {/* Title & Artist */}
        <div className="min-w-0 flex-1 overflow-hidden">
          <div
            className="text-xs font-semibold truncate"
            style={{ color: isPlaying ? 'var(--color-stop-1, #6366f1)' : '#ffffff' }}
          >
            {track.title}
          </div>
          <div className="text-[11px] text-zinc-400 truncate">
            <ArtistLinks
              track={track}
              onBeforeNavigate={() => usePlayerStore.setState({ isQueueOpen: false })}
              linkClassName="hover:text-[var(--color-stop-1,#818cf8)]"
            />
          </div>
        </div>

        {/* Duration & Remove Button */}
        <div className="flex items-center gap-1 shrink-0">
          <span className="text-[11px] font-mono text-zinc-500">
            {formatDuration(track.duration_secs)}
          </span>

          {!isPlaying && (
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="Remove from queue"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
              className="p-1 text-zinc-500 opacity-0 group-hover:opacity-100 transition-opacity duration-150 hover:text-rose-400"
            >
              <X size={14} />
            </IconButton>
          )}
        </div>
      </div>
    </div>
  );
};
