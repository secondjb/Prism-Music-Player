import React, { useState } from 'react';
import { ChevronLeft, RefreshCw, User } from 'lucide-react';
import { IconButton, Tooltip } from '../ui';
import type { Track } from '../../types/player';
import { fetchArtistImage, useArtistImage } from '../../utils/artistImageFetcher';

export interface ArtistDetailHeaderProps {
  artistName: string;
  totalSongs: number;
  fallbackTrack?: Track | null;
  onBack: () => void;
}

export const ArtistDetailHeader: React.FC<ArtistDetailHeaderProps> = ({
  artistName,
  totalSongs,
  fallbackTrack = null,
  onBack,
}) => {
  const { imageUrl: artistImage } = useArtistImage(artistName, fallbackTrack, { maxSize: 256 });
  const [overrideUrl, setOverrideUrl] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const displayedImage = overrideUrl || artistImage;

  const handleRefreshImage = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      const refreshed = await fetchArtistImage(artistName, { forceRefresh: true, allowNetwork: true });
      if (refreshed) {
        setOverrideUrl(refreshed);
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  return (
    <div className="flex items-center justify-between gap-4 mb-6 sticky top-0 bg-white/5 backdrop-blur-xl border border-white/10 rounded-2xl px-5 py-3 z-10 shadow-[0_4px_20px_rgba(0,0,0,0.2)] my-2">
      <div className="flex items-center gap-4 min-w-0">
        <IconButton
          onClick={onBack}
          aria-label="Back to Artists"
          className="text-white p-2 rounded-[10px] hover:bg-white/10"
        >
          <ChevronLeft size={22} />
        </IconButton>

        <div className="w-14 h-14 rounded-full overflow-hidden shrink-0 bg-zinc-900 border border-white/15 shadow-[0_4px_14px_rgba(0,0,0,0.35)] flex items-center justify-center">
          {displayedImage ? (
            <img
              src={displayedImage}
              alt={artistName}
              className="w-full h-full object-cover"
            />
          ) : (
            <User size={24} className="text-zinc-500" />
          )}
        </div>

        <div className="min-w-0">
          <h5 className="text-2xl font-extrabold text-white tracking-[-0.02em] truncate">
            {artistName}
          </h5>
          <span className="text-xs text-zinc-400 font-medium">
            {totalSongs} total song{totalSongs === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      <Tooltip title="Refresh artist image from public API">
        <IconButton
          size="sm"
          onClick={handleRefreshImage}
          disabled={isRefreshing}
          aria-label="Refresh artist image"
          className="text-zinc-400 p-2 rounded-[10px] hover:text-white hover:bg-white/10"
        >
          <RefreshCw size={16} className={isRefreshing ? 'animate-spin' : ''} />
        </IconButton>
      </Tooltip>
    </div>
  );
};
