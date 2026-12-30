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

  return (
    <div
      ref={rowRef}
      onClick={onNavigate}
      className="group flex items-center justify-between p-3 rounded-xl border border-transparent cursor-pointer transition-all duration-150 hover:bg-white/5 hover:border-white/[0.08]"
    >
      <div className="flex flex-row items-center gap-4 min-w-0 flex-1">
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

        <span className="font-semibold text-white text-[13px] flex-1 truncate hover:underline">
          {artistName}
        </span>
      </div>

      <span className="text-zinc-500 text-[11px] tabular-nums ml-4 shrink-0">
        {meta ?? `${artistTracks.length} song${artistTracks.length !== 1 ? 's' : ''}`}
      </span>
    </div>
  );
});
