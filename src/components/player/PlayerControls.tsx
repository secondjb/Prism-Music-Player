import React from 'react';
import { Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Repeat1 } from 'lucide-react';
import { IconButton, Tooltip } from '../ui';
import { RepeatMode } from '../../types/player';
import { cn } from '../../utils/cn';

export interface PlayerControlsProps {
  isPlaying: boolean;
  onTogglePlay: () => void;
  onNextTrack: () => void;
  onPreviousTrack: () => void;
  shuffleEnabled: boolean;
  onToggleShuffle: () => void;
  repeatMode: RepeatMode;
  onCycleRepeatMode: () => void;
  size?: 'sm' | 'md' | 'lg';
  playButtonColor?: 'white' | 'primary';
  hideAuxOnSmall?: boolean;
}

export const PlayerControls: React.FC<PlayerControlsProps> = ({
  isPlaying,
  onTogglePlay,
  onNextTrack,
  onPreviousTrack,
  shuffleEnabled,
  onToggleShuffle,
  repeatMode,
  onCycleRepeatMode,
  size = 'md',
  playButtonColor = 'white',
  hideAuxOnSmall = true,
}) => {
  const playBtnDiameter = size === 'sm' ? 36 : size === 'lg' ? 54 : 42;
  const mainIconSize = size === 'sm' ? 16 : size === 'lg' ? 26 : 18;
  const navIconSize = size === 'sm' ? 16 : size === 'lg' ? 24 : 18;
  const auxIconSize = size === 'sm' ? 14 : size === 'lg' ? 20 : 16;
  const padClass = size === 'lg' ? 'p-2.5' : 'p-2';

  return (
    <div
      className={cn(
        'flex items-center my-0',
        size === 'lg' ? 'gap-2 sm:gap-4 md:gap-5' : 'gap-1.5 sm:gap-3 md:gap-4',
      )}
    >
      {/* Shuffle Button */}
      <Tooltip title={shuffleEnabled ? 'Shuffle On' : 'Shuffle Off'}>
        <IconButton
          size={size === 'lg' ? 'md' : 'sm'}
          variant="ghost"
          onClick={onToggleShuffle}
          aria-label={shuffleEnabled ? 'Shuffle On' : 'Shuffle Off'}
          className={cn(
            padClass,
            'rounded-xl hover:text-white',
            hideAuxOnSmall ? 'hidden sm:inline-flex' : 'inline-flex',
            shuffleEnabled
              ? 'text-accent bg-accent/15 hover:bg-accent/25'
              : 'text-zinc-400 bg-transparent hover:bg-white/8',
          )}
        >
          <Shuffle size={auxIconSize} />
        </IconButton>
      </Tooltip>

      {/* Previous Track Button */}
      <Tooltip title="Previous Song">
        <IconButton
          size={size === 'lg' ? 'md' : 'sm'}
          variant="ghost"
          onClick={onPreviousTrack}
          aria-label="Previous Song"
          className={cn(padClass, 'text-zinc-400 hover:text-white')}
        >
          <SkipBack size={navIconSize} />
        </IconButton>
      </Tooltip>

      {/* Play / Pause Main Circle Button */}
      <button
        type="button"
        onClick={onTogglePlay}
        title={isPlaying ? 'Pause' : 'Play'}
        aria-label={isPlaying ? 'Pause' : 'Play'}
        style={{
          width: playBtnDiameter,
          height: playBtnDiameter,
          backgroundColor: playButtonColor === 'primary' ? 'var(--color-stop-1, #6366f1)' : '#ffffff',
          color: playButtonColor === 'primary' ? '#ffffff' : '#09090b',
          boxShadow:
            playButtonColor === 'primary'
              ? '0 4px 16px color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)'
              : '0 4px 16px rgba(255, 255, 255, 0.15)',
        }}
        className="rounded-full flex items-center justify-center cursor-pointer border-0 outline-none scale-100 origin-center will-change-transform [backface-visibility:hidden] transition-[transform,filter] duration-150 ease-out hover:scale-[1.04] hover:brightness-[1.08] active:scale-[0.96]"
      >
        {isPlaying ? (
          <Pause
            size={mainIconSize}
            fill={playButtonColor === 'primary' ? '#ffffff' : '#09090b'}
            className="shrink-0"
          />
        ) : (
          <Play
            size={mainIconSize}
            fill={playButtonColor === 'primary' ? '#ffffff' : '#09090b'}
            className="shrink-0 ml-0.5"
          />
        )}
      </button>

      {/* Next Track Button */}
      <Tooltip title="Next Song">
        <IconButton
          size={size === 'lg' ? 'md' : 'sm'}
          variant="ghost"
          onClick={onNextTrack}
          aria-label="Next Song"
          className={cn(padClass, 'text-zinc-400 hover:text-white')}
        >
          <SkipForward size={navIconSize} />
        </IconButton>
      </Tooltip>

      {/* Repeat Button */}
      <Tooltip
        title={
          repeatMode === 'off'
            ? 'Repeat Off'
            : repeatMode === 'all'
            ? 'Repeat All'
            : 'Repeat One'
        }
      >
        <IconButton
          size={size === 'lg' ? 'md' : 'sm'}
          variant="ghost"
          onClick={onCycleRepeatMode}
          aria-label={
            repeatMode === 'off'
              ? 'Repeat Off'
              : repeatMode === 'all'
              ? 'Repeat All'
              : 'Repeat One'
          }
          className={cn(
            padClass,
            'rounded-xl hover:text-white',
            hideAuxOnSmall ? 'hidden sm:inline-flex' : 'inline-flex',
            repeatMode !== 'off'
              ? 'text-accent bg-accent/15 hover:bg-accent/25'
              : 'text-zinc-400 bg-transparent hover:bg-white/8',
          )}
        >
          {repeatMode === 'one' ? <Repeat1 size={auxIconSize} /> : <Repeat size={auxIconSize} />}
        </IconButton>
      </Tooltip>
    </div>
  );
};
