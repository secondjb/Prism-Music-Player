import React, { useState, useEffect, useRef } from 'react';
import { Play } from 'lucide-react';
import { Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { usePlayerStore } from '../../store/usePlayerStore';
import { TrackList } from '../TrackList';

export interface ArtistAlbumSectionProps {
  albumName: string;
  tracks: Track[];
  artistName: string;
}

export const ArtistAlbumSection: React.FC<ArtistAlbumSectionProps> = ({
  albumName,
  tracks,
  artistName,
}) => {
  const setQueue = usePlayerStore((s) => s.setQueue);
  const playIndex = usePlayerStore((s) => s.playIndex);
  const navigateToAlbum = usePlayerStore((s) => s.navigateToAlbum);

  const [isVisible, setIsVisible] = useState(false);
  const sectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sectionRef.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setIsVisible(true);
      },
      { rootMargin: '200px' }
    );
    observer.observe(sectionRef.current);
    return () => observer.disconnect();
  }, []);

  const art = useTrackArt(isVisible ? tracks[0] : null);

  const playAlbum = () => {
    setQueue(tracks);
    playIndex(0);
  };

  return (
    <div
      ref={sectionRef}
      className="mb-8 bg-white/5 rounded-2xl p-4 sm:p-6 border border-white/10 shadow-[0_8px_24px_rgba(0,0,0,0.25)]"
    >
      <div className="flex flex-col sm:flex-row gap-5 items-center sm:items-end text-center sm:text-left mb-5">
        {/* Cover Art Thumbnail with Play Overlay */}
        <div
          onClick={() => navigateToAlbum(albumName)}
          className="group relative w-[110px] h-[110px] sm:w-[120px] sm:h-[120px] rounded-xl overflow-hidden shadow-[0_8px_20px_rgba(0,0,0,0.4)] border border-white/10 shrink-0 cursor-pointer"
        >
          {art ? (
            <img src={art} alt={albumName} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full bg-zinc-900 flex items-center justify-center">
              <span className="text-xs text-zinc-400">No Art</span>
            </div>
          )}

          <div
            onClick={(e) => {
              e.stopPropagation();
              playAlbum();
            }}
            className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity duration-200"
          >
            <div
              className="w-[42px] h-[42px] rounded-full bg-accent text-white flex items-center justify-center transition-transform duration-150 hover:scale-110"
              style={{
                boxShadow: '0 6px 18px color-mix(in srgb, var(--color-stop-1, #6366f1) 45%, transparent)',
              }}
            >
              <Play size={20} fill="#ffffff" style={{ marginLeft: 2 }} />
            </div>
          </div>
        </div>

        {/* Album Name and Song Count */}
        <div className="min-w-0 flex-1 pb-1">
          <h6
            title={albumName}
            onClick={() => navigateToAlbum(albumName)}
            className="text-lg font-bold text-white truncate cursor-pointer hover:underline"
          >
            {albumName}
          </h6>
          <span className="text-xs text-zinc-400 mt-0.5 block">
            {artistName} • {tracks.length} song{tracks.length > 1 ? 's' : ''}
          </span>
        </div>
      </div>

      <TrackList tracks={tracks} hideControls autoHeight />
    </div>
  );
};
