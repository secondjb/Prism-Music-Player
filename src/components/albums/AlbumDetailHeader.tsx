import React from 'react';
import { ChevronLeft, Play, Disc } from 'lucide-react';
import { ArtistLinks } from '../common/ArtistLinks';

export interface AlbumDetailHeaderProps {
  albumName: string;
  artistName: string;
  songCount: number;
  artUrl: string | null;
  onPlayAlbum: () => void;
  onBack: () => void;
}

export const AlbumDetailHeader: React.FC<AlbumDetailHeaderProps> = ({
  albumName,
  artistName,
  songCount,
  artUrl,
  onPlayAlbum,
  onBack,
}) => {

  return (
    <div className="flex flex-col gap-6 mb-8">
      {/* Compact inline back button */}
      <div className="flex items-center sticky top-0 z-10 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Albums"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-zinc-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.1] backdrop-blur-md transition-colors cursor-pointer"
        >
          <ChevronLeft size={16} />
          <span>Back to Albums</span>
        </button>
      </div>

      {/* Hero Banner: Album Artwork + Details */}
      <div className="flex flex-col sm:flex-row gap-5 sm:gap-8 items-center sm:items-end text-center sm:text-left px-2 sm:px-4">
        {/* Cover Art with Play Overlay */}
        <div
          onClick={onPlayAlbum}
          className="group relative w-[140px] h-[140px] sm:w-[180px] sm:h-[180px] md:w-[200px] md:h-[200px] rounded-2xl overflow-hidden shadow-[0_16px_40px_rgba(0,0,0,0.6)] border border-white/[0.12] shrink-0 cursor-pointer"
        >
          {artUrl ? (
            <img src={artUrl} alt={albumName} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full bg-zinc-900 flex items-center justify-center">
              <Disc size={64} className="text-zinc-600" />
            </div>
          )}

          <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity duration-200">
            <div
              className="w-14 h-14 rounded-full bg-accent text-white flex items-center justify-center transition-transform duration-150 hover:scale-110"
              style={{
                boxShadow: '0 8px 24px color-mix(in srgb, var(--color-stop-1, #6366f1) 45%, transparent)',
              }}
            >
              <Play size={26} fill="#ffffff" style={{ marginLeft: 3 }} />
            </div>
          </div>
        </div>

        {/* Album Metadata */}
        <div className="min-w-0 flex-1 pb-2">
          <h4
            title={albumName}
            className="font-extrabold text-white tracking-[-0.02em] truncate text-2xl sm:text-[2rem] md:text-[2.25rem] leading-tight"
          >
            {albumName}
          </h4>

          <div
            title={artistName}
            className="text-accent font-semibold mt-1 inline-block truncate max-w-full text-base"
          >
            <ArtistLinks artistText={artistName} />
          </div>

          <p className="text-zinc-400 text-sm mt-1">
            {songCount} song{songCount > 1 ? 's' : ''}
          </p>
        </div>
      </div>
    </div>
  );
};
