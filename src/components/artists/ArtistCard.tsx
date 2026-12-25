import React, { useState, useEffect, useRef } from 'react';
import { User, Play } from 'lucide-react';
import { Track } from '../../types/player';
import { useArtistImage } from '../../utils/artistImageFetcher';
import { observeVisibility } from '../../utils/sharedIntersectionObserver';

export interface ArtistCardProps {
  artistName: string;
  artistTracks: Track[];
  onPlay: () => void;
  onNavigate: () => void;
}

export const ArtistCard: React.FC<ArtistCardProps> = React.memo(({
  artistName,
  artistTracks,
  onPlay,
  onNavigate,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!cardRef.current) return;
    return observeVisibility(cardRef.current, () => setIsVisible(true));
  }, []);

  const firstTrack = artistTracks[0];
  const { imageUrl: art } = useArtistImage(
    isVisible ? artistName : null,
    isVisible ? firstTrack : null,
    { maxSize: 256 }
  );

  return (
    <div
      ref={cardRef}
      onClick={onNavigate}
      className="group rounded-2xl p-4 flex flex-col items-center text-center gap-3 cursor-pointer transition-all duration-200 bg-[rgba(22,22,28,0.5)] bg-gradient-to-br from-white/[0.045] to-white/[0.015] border border-white/[0.08] shadow-[0_4px_20px_-2px_rgba(0,0,0,0.25)] hover:bg-[rgba(28,28,36,0.65)] hover:-translate-y-1 hover:shadow-[0_12px_28px_-4px_rgba(0,0,0,0.45)] hover:border-white/[0.16]"
    >
      {/* Circular Artist Image */}
      <div className="relative w-[120px] h-[120px] sm:w-[140px] sm:h-[140px] rounded-full overflow-hidden bg-zinc-900 border border-white/[0.12] shadow-[0_8px_24px_rgba(0,0,0,0.4)]">
        {art ? (
          <img
            src={art}
            alt={artistName}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.05]"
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
            <User size={48} style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 75%, white)' }} />
          </div>
        )}

        {/* Hover Play Button Overlay */}
        <div
          onClick={(e) => {
            e.stopPropagation();
            onPlay();
          }}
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
      </div>

      {/* Artist Name & Songs Count */}
      <div className="w-full min-w-0">
        <div
          title={artistName}
          className="font-bold text-white text-[13px] truncate hover:underline"
        >
          {artistName}
        </div>

        <div className="text-zinc-500 text-[11px] font-mono mt-0.5">
          {artistTracks.length} song{artistTracks.length > 1 ? 's' : ''}
        </div>
      </div>
    </div>
  );
});
