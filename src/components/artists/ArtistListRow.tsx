import React, { useState, useEffect, useRef } from 'react';
import { User, Play } from 'lucide-react';
import { IconButton } from '../ui';
import { Track } from '../../types/player';
import { useArtistImage } from '../../utils/artistImageFetcher';

export interface ArtistListRowProps {
  artistName: string;
  artistTracks: Track[];
  meta?: string;
  onPlay: () => void;
  onNavigate: () => void;
}

export const ArtistListRow: React.FC<ArtistListRowProps> = React.memo(({
  artistName,
  artistTracks,
  meta,
  onPlay,
  onNavigate,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!rowRef.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setIsVisible(true);
      },
      { rootMargin: '200px' }
    );
    observer.observe(rowRef.current);
    return () => observer.disconnect();
  }, []);

  const firstTrack = artistTracks[0];
  const { imageUrl: art } = useArtistImage(
    isVisible ? artistName : null,
    isVisible ? firstTrack : null,
    { maxSize: 128 }
  );

  const defaultSongLabel = `${artistTracks.length} song${artistTracks.length !== 1 ? 's' : ''}`;
  const metaParts = meta ? meta.split(' · ') : [defaultSongLabel];
  const songText = metaParts[0] || defaultSongLabel;
  const statText = metaParts[1] || '';

  return (
    <div
      ref={rowRef}
      onClick={onNavigate}
      className="group w-full max-w-5xl flex items-center justify-between gap-4 px-3 py-2.5 border-b border-white/[0.05] last:border-b-0 rounded-xl cursor-pointer transition-colors duration-150 hover:bg-white/[0.05]"
    >
      <div className="flex flex-row items-center gap-3.5 min-w-0 flex-1">
        {/* Circular Avatar */}
        <div className="relative w-11 h-11 rounded-full overflow-hidden bg-zinc-900 border border-white/10 shrink-0">
          {art ? (
            <img src={art} alt={artistName} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <User size={20} className="text-zinc-500" />
            </div>
          )}

          {/* Hover Play Button */}
          <IconButton
            size="sm"
            aria-label={`Play ${artistName}`}
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className="absolute inset-0 w-full h-full bg-black/50 text-white rounded-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 hover:bg-black/60"
          >
            <Play size={16} fill="#ffffff" />
          </IconButton>
        </div>

        <span className="font-semibold text-white text-[13px] flex-1 truncate group-hover:underline">
          {artistName}
        </span>
      </div>

      <div className="flex items-center gap-4 shrink-0 tabular-nums text-[11px]">
        <span className="text-zinc-400 w-20 text-right">{songText}</span>
        <span className="text-zinc-500 w-24 text-right hidden sm:inline">
          {statText}
        </span>
      </div>
    </div>
  );
});
