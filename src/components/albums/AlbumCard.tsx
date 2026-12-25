import React, { useState, useEffect, useRef } from 'react';
import { Disc, Play } from 'lucide-react';
import { Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { observeVisibility } from '../../utils/sharedIntersectionObserver';
import { ArtistLinks } from '../common/ArtistLinks';

export interface AlbumCardProps {
  albumName: string;
  albumTracks: Track[];
  artist: string;
  onPlay: () => void;
  onNavigate: () => void;
}

export const AlbumCard: React.FC<AlbumCardProps> = React.memo(({
  albumName,
  albumTracks,
  artist,
  onPlay,
  onNavigate,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!cardRef.current) return;
    return observeVisibility(cardRef.current, () => setIsVisible(true));
  }, []);

  const firstTrack = albumTracks[0];
  const art = useTrackArt(isVisible ? firstTrack : null, { thumbnail: true, maxSize: 256 });

  return (
    <div
      ref={cardRef}
      onClick={onNavigate}
      className="group rounded-2xl p-4 flex flex-col gap-3 cursor-pointer transition-all duration-200 bg-[rgba(22,22,28,0.5)] bg-gradient-to-br from-white/[0.045] to-white/[0.015] border border-white/[0.08] shadow-[0_4px_20px_-2px_rgba(0,0,0,0.25)] hover:bg-[rgba(28,28,36,0.65)] hover:-translate-y-1 hover:shadow-[0_12px_28px_-4px_rgba(0,0,0,0.45)] hover:border-white/[0.16]"
    >
      {/* Cover Art Container */}
      <div className="relative w-full aspect-square rounded-xl overflow-hidden bg-zinc-900 border border-white/10 shadow-[0_4px_12px_rgba(0,0,0,0.3)]">
        {art ? (
          <img
            src={art}
            alt={albumName}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
            loading="lazy"
          />
        ) : (
          <div
            className="w-full h-full flex items-center justify-center"
            style={{
              background:
                'linear-gradient(135deg, color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, #18181b), color-mix(in srgb, var(--color-stop-2, #8b5cf6) 20%, #09090b))',
            }}
          >
            <Disc size={44} style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 75%, white)' }} />
          </div>
        )}

        {/* Hover Play Button Overlay */}
        <div
          onClick={(e) => {
            e.stopPropagation();
            onPlay();
          }}
          className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity duration-200"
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
      </div>

      {/* Album Info */}
      <div className="min-w-0 flex flex-col">
        <span
          title={albumName}
          className="font-bold text-white text-[13px] truncate hover:underline"
        >
          {albumName}
        </span>

        <span
          title={artist}
          className="text-zinc-400 text-[11px] truncate mt-0.5"
        >
          <ArtistLinks
            track={firstTrack}
            artistText={artist}
            linkClassName="hover:text-[var(--color-stop-1,#818cf8)]"
          />
        </span>

        <span className="text-zinc-500 text-[11px] font-mono mt-1">
          {albumTracks.length} track{albumTracks.length > 1 ? 's' : ''}
        </span>
      </div>
    </div>
  );
});
