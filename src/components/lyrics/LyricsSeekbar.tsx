import React, { useState, useCallback, memo } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { usePlayerStore } from '../../store/usePlayerStore';
import { AudioSlider } from '../AudioSlider';
import { WavyAudioSlider } from '../WavyAudioSlider';

const formatTime = (secs: number): string => {
  if (!secs || isNaN(secs)) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
};

export interface LyricsSeekbarProps {
  duration: number;
  isWavySeekbarEnabled: boolean;
  onSeek: (secs: number) => void;
  className?: string;
  active?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export const LyricsSeekbar: React.FC<LyricsSeekbarProps> = memo(({
  duration,
  isWavySeekbarEnabled,
  onSeek,
  className,
  active = true,
  size = 'md',
}) => {
  // Re-render only once per second (when the displayed second changes) instead of every 150ms tick
  const currentSec = usePlayerStore((s) => Math.floor(s.currentTime || 0));
  const [dragSeekVal, setDragSeekVal] = useState<number | null>(null);

  const displayTime = dragSeekVal !== null ? dragSeekVal : currentSec;

  const handleChange = useCallback((val: number) => setDragSeekVal(val), []);
  const handleChangeCommitted = useCallback(
    (val: number) => {
      onSeek(val);
      setDragSeekVal(null);
    },
    [onSeek]
  );
  const handleFormatTooltip = useCallback((val: number) => formatTime(val), []);

  return (
    <Box
      className={className}
      sx={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        gap: size === 'lg' ? { xs: 1.5, sm: 2 } : { xs: 1, sm: 1.5 },
        fontFamily: 'monospace',
        fontSize: size === 'lg' ? 'clamp(0.85rem, 1.2vw, 1.05rem)' : 'clamp(0.65rem, 1vw, 0.75rem)',
        fontWeight: size === 'lg' ? 600 : 400,
        color: 'rgb(161 161 170)',
        my: 0,
        py: 0,
      }}
    >
      <Typography
        variant="caption"
        sx={{
          fontFamily: 'monospace',
          fontSize: 'inherit',
          fontWeight: 'inherit',
          color: 'inherit',
          minWidth: size === 'lg' ? '3.2rem' : '2.5rem',
          textAlign: 'left',
          userSelect: 'none',
          display: 'flex',
          alignItems: 'center',
          lineHeight: 1,
        }}
      >
        {formatTime(displayTime)}
      </Typography>

      <Box sx={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center', minWidth: '90px' }}>
        {isWavySeekbarEnabled ? (
          <WavyAudioSlider
            value={displayTime}
            min={0}
            max={duration || 100}
            step={0.1}
            onChange={handleChange}
            onChangeCommitted={handleChangeCommitted}
            size={size}
            className="flex-1"
            formatTooltip={handleFormatTooltip}
            active={active}
            subscribeToCurrentTime={dragSeekVal === null}
          />
        ) : (
          <AudioSlider
            value={displayTime}
            min={0}
            max={duration || 100}
            step={0.1}
            onChange={handleChange}
            onChangeCommitted={handleChangeCommitted}
            size={size}
            className="flex-1"
            formatTooltip={handleFormatTooltip}
            subscribeToCurrentTime={dragSeekVal === null}
          />
        )}
      </Box>

      <Typography
        variant="caption"
        sx={{
          fontFamily: 'monospace',
          fontSize: 'inherit',
          fontWeight: 'inherit',
          color: 'inherit',
          minWidth: size === 'lg' ? '3.2rem' : '2.5rem',
          textAlign: 'right',
          userSelect: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          lineHeight: 1,
        }}
      >
        {formatTime(duration)}
      </Typography>
    </Box>
  );
});

LyricsSeekbar.displayName = 'LyricsSeekbar';
