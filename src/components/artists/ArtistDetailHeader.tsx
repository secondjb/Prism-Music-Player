import React, { useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import { ChevronLeft, RefreshCw, User } from 'lucide-react';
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
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 2,
        mb: 3,
        position: 'sticky',
        top: 0,
        bgcolor: 'rgba(255, 255, 255, 0.05)',
        backdropFilter: 'blur(20px)',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        borderRadius: '16px',
        px: 2.5,
        py: 1.5,
        zIndex: 10,
        boxShadow: '0 4px 20px rgba(0, 0, 0, 0.2)',
        my: 1,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
        <IconButton
          onClick={onBack}
          sx={{
            color: '#ffffff',
            p: 1,
            borderRadius: '10px',
            '&:hover': { bgcolor: 'rgba(255, 255, 255, 0.1)' },
          }}
        >
          <ChevronLeft size={22} />
        </IconButton>

        <Box
          sx={{
            width: 56,
            height: 56,
            borderRadius: '50%',
            overflow: 'hidden',
            flexShrink: 0,
            bgcolor: '#18181b',
            border: '1px solid rgba(255, 255, 255, 0.15)',
            boxShadow: '0 4px 14px rgba(0, 0, 0, 0.35)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {displayedImage ? (
            <Box
              component="img"
              src={displayedImage}
              alt={artistName}
              sx={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <User size={24} className="text-zinc-500" />
          )}
        </Box>

        <Box sx={{ minWidth: 0 }}>
          <Typography variant="h5" noWrap sx={{ fontWeight: 800, color: '#ffffff', letterSpacing: '-0.02em' }}>
            {artistName}
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 500 }}>
            {totalSongs} total song{totalSongs === 1 ? '' : 's'}
          </Typography>
        </Box>
      </Box>

      <Tooltip title="Refresh artist image from public API" arrow>
        <IconButton
          size="small"
          onClick={handleRefreshImage}
          disabled={isRefreshing}
          sx={{
            color: '#a1a1aa',
            p: 1,
            borderRadius: '10px',
            '&:hover': { color: '#ffffff', bgcolor: 'rgba(255, 255, 255, 0.1)' },
          }}
        >
          <RefreshCw size={16} className={isRefreshing ? 'animate-spin' : ''} />
        </IconButton>
      </Tooltip>
    </Box>
  );
};
