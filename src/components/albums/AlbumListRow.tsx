import React, { useState, useEffect, useRef } from 'react';
import { Disc, Play } from 'lucide-react';
import { IconButton } from '../ui';
import { Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { ArtistLinks } from '../common/ArtistLinks';

export interface AlbumListRowProps {
  albumName: string;
  albumTracks: Track[];
  artist: string;
  meta?: string;
  onPlay: () => void;
  onNavigate: () => void;
}

export const AlbumListRow: React.FC<AlbumListRowProps> = React.memo(({
  albumName,
  albumTracks,
  artist,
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

  const firstTrack = albumTracks[0];
  const art = useTrackArt(isVisible ? firstTrack : null, { thumbnail: true, maxSize: 128 });

  return (
    <div
      ref={rowRef}
      onClick={onNavigate}
      className="group flex items-center justify-between p-3 rounded-xl border border-transparent cursor-pointer transition-all duration-150 hover:bg-white/5 hover:border-white/[0.08]"
    >
      <div className="flex flex-row items-center gap-4 min-w-0 flex-1">
        {/* Cover Art Thumbnail */}
        <div className="relative w-12 h-12 rounded-[10px] overflow-hidden bg-zinc-900 border border-white/[0.08] shrink-0">
          {art ? (
            <img src={art} alt={albumName} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <Disc size={22} className="text-zinc-600" />
            </div>
          )}

          {/* Hover Play Button */}
          <IconButton
            size="sm"
            aria-label={`Play ${albumName}`}
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className="absolute inset-0 w-full h-full bg-black/50 text-white rounded-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 hover:bg-black/60"
          >
            <Play size={18} fill="#ffffff" />
          </IconButton>
        </div>

        {/* Album Titles */}
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-white text-[13px] truncate hover:underline">
            {albumName}
          </div>

          <div className="text-zinc-400 text-[11px] truncate block">
            <ArtistLinks
              track={firstTrack}
              artistText={artist}
              linkClassName="hover:text-[var(--color-stop-1,#818cf8)]"
            />
          </div>
        </div>
      </div>

      <span className="text-zinc-500 text-[11px] tabular-nums ml-4 shrink-0">
        {meta ?? `${albumTracks.length} song${albumTracks.length !== 1 ? 's' : ''}`}
      </span>
    </div>
  );
});
