import React, { useState, useCallback, memo } from 'react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { AudioSlider } from '../AudioSlider';
import { WavyAudioSlider } from '../WavyAudioSlider';
import { cn } from '../../utils/cn';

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
    <div
      className={cn(
        'w-full flex items-center font-mono text-zinc-400 my-0 py-0',
        size === 'lg'
          ? 'gap-3 sm:gap-4 text-[clamp(0.85rem,1.2vw,1.05rem)] font-semibold'
          : 'gap-2 sm:gap-3 text-[clamp(0.65rem,1vw,0.75rem)] font-normal',
        className
      )}
    >
      <span
        className={cn(
          'font-mono text-left select-none flex items-center leading-none',
          size === 'lg' ? 'min-w-[3.2rem]' : 'min-w-[2.5rem]'
        )}
      >
        {formatTime(displayTime)}
      </span>

      <div className="relative flex-1 flex items-center min-w-[90px]">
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
      </div>

      <span
        className={cn(
          'font-mono text-right select-none flex items-center justify-end leading-none',
          size === 'lg' ? 'min-w-[3.2rem]' : 'min-w-[2.5rem]'
        )}
      >
        {formatTime(duration)}
      </span>
    </div>
  );
});

LyricsSeekbar.displayName = 'LyricsSeekbar';
