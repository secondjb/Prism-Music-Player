import React, { useState, useCallback, memo } from 'react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { AudioSlider } from '../AudioSlider';
import { WavyAudioSlider } from '../WavyAudioSlider';

const formatTime = (secs: number): string => {
  if (!secs || isNaN(secs)) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
};

interface TrackProgressBarProps {
  isLyricsActive?: boolean;
}

/**
 * Isolated high-frequency seekbar component.
 * Subscribes directly to `currentTime` so position polling (10-60Hz) only
 * re-renders this component, completely shielding the parent BottomBar
 * and sibling playback controls from wasted re-renders.
 */
export const TrackProgressBar: React.FC<TrackProgressBarProps> = memo(({ isLyricsActive = false }) => {
  // Subscribe at 1Hz when visible so 150-250ms ticks don't re-render the bar repeatedly
  const currentSec = usePlayerStore((s) => (isLyricsActive ? 0 : Math.floor(s.currentTime || 0)));
  const duration = usePlayerStore((s) => s.duration);
  const seek = usePlayerStore((s) => s.seek);
  const isWavySeekbarEnabled = usePlayerStore((s) => s.isWavySeekbarEnabled);

  // Local drag state for butter-smooth seeking
  const [dragSeekVal, setDragSeekVal] = useState<number | null>(null);

  const displayTime = dragSeekVal !== null ? dragSeekVal : currentSec;

  const handleChange = useCallback((val: number) => {
    setDragSeekVal(val);
  }, []);

  const handleChangeCommitted = useCallback(
    (val: number) => {
      seek(val);
      setDragSeekVal(null);
    },
    [seek]
  );

  const handleFormatTooltip = useCallback((val: number) => formatTime(val), []);

  return (
    <div className="w-full flex items-center gap-3 text-xs font-mono text-zinc-400">
      <span>{formatTime(displayTime)}</span>
      {isWavySeekbarEnabled ? (
        <WavyAudioSlider
          value={displayTime}
          min={0}
          max={duration || 100}
          step={0.1}
          onChange={handleChange}
          onChangeCommitted={handleChangeCommitted}
          formatTooltip={handleFormatTooltip}
          className="flex-1"
          active={!isLyricsActive}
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
          formatTooltip={handleFormatTooltip}
          className="flex-1"
          subscribeToCurrentTime={dragSeekVal === null}
        />
      )}
      <span>{formatTime(duration)}</span>
    </div>
  );
});

TrackProgressBar.displayName = 'TrackProgressBar';
