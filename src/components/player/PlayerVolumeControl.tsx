import React, { useState, useRef, useEffect } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { IconButton, Tooltip } from '../ui';
import { AudioSlider } from '../AudioSlider';
import { usePlayerStore } from '../../store/usePlayerStore';
import { cn } from '../../utils/cn';

export interface PlayerVolumeControlProps {
  volume?: number;
  setVolume?: (vol: number) => void;
  width?: number | string | object;
  showNumericInput?: boolean;
  showAlways?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export const PlayerVolumeControl: React.FC<PlayerVolumeControlProps> = ({
  volume: volumeProp,
  setVolume: setVolumeProp,
  width,
  showNumericInput = true,
  showAlways = false,
  size = 'md',
}) => {
  const storeVolume = usePlayerStore((s) => (volumeProp !== undefined ? volumeProp : s.volume));
  const storeSetVolume = usePlayerStore((s) => s.setVolume);
  const volume = volumeProp !== undefined ? volumeProp : storeVolume;
  const setVolume = setVolumeProp ?? storeSetVolume;

  const [isMuted, setIsMuted] = useState(false);
  const [prevVol, setPrevVol] = useState(volume);
  const [isEditingVol, setIsEditingVol] = useState(false);
  const [volInputText, setVolInputText] = useState(Math.round(volume * 100).toString());

  const volContainerRef = useRef<HTMLDivElement>(null);
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const volumePropRef = useRef(volumeProp);
  volumePropRef.current = volumeProp;
  const setVolumeRef = useRef(setVolume);
  setVolumeRef.current = setVolume;

  // Wheel listener for smooth volume adjustment (attaches once)
  useEffect(() => {
    const el = volContainerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const step = 0.02;
      const latestVolume =
        volumePropRef.current !== undefined
          ? volumePropRef.current
          : usePlayerStore.getState().volume;
      const current = isMutedRef.current ? 0 : latestVolume;
      const delta = e.deltaY < 0 ? step : -step;
      const next = Math.min(1, Math.max(0, current + delta));
      if (isMutedRef.current && next > 0) setIsMuted(false);
      setVolumeRef.current(next);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const handleMuteToggle = () => {
    if (isMuted) {
      setIsMuted(false);
      setVolume(prevVol > 0 ? prevVol : 0.5);
    } else {
      setPrevVol(volume);
      setIsMuted(true);
      setVolume(0);
    }
  };

  const handleVolInputSubmit = () => {
    const parsed = parseInt(volInputText, 10);
    if (!isNaN(parsed)) {
      const clamped = Math.min(100, Math.max(0, parsed));
      setVolume(clamped / 100);
      if (isMuted && clamped > 0) setIsMuted(false);
    }
    setIsEditingVol(false);
  };

  const effectiveVol = isMuted ? 0 : volume;
  const inlineWidth =
    typeof width === 'number' || typeof width === 'string' ? { width } : undefined;

  return (
    <div
      ref={volContainerRef}
      style={inlineWidth}
      title="Scroll wheel to adjust volume"
      className={cn(
        'group/vol items-center max-w-full min-w-[80px] sm:min-w-[110px] md:min-w-[120px] shrink-0',
        size === 'lg' ? 'gap-2.5' : 'gap-2',
        !width && 'w-[80px] sm:w-[110px] md:w-[138px]',
        showAlways ? 'flex' : 'hidden sm:flex',
      )}
    >
      <Tooltip title={isMuted ? 'Unmute' : 'Mute'}>
        <IconButton
          size={size === 'lg' ? 'md' : 'sm'}
          variant="ghost"
          onClick={handleMuteToggle}
          aria-label={isMuted ? 'Unmute' : 'Mute'}
          className={cn(
            size === 'lg' ? 'p-1.5' : 'p-1',
            isMuted || volume === 0 ? 'text-rose-400 hover:text-white' : 'text-zinc-400 hover:text-white',
          )}
        >
          {isMuted || volume === 0 ? (
            <VolumeX size={size === 'lg' ? 22 : 18} />
          ) : (
            <Volume2 size={size === 'lg' ? 22 : 18} />
          )}
        </IconButton>
      </Tooltip>

      <div className="flex-1 min-w-[46px] sm:min-w-[50px] md:min-w-[60px]">
        <AudioSlider
          value={effectiveVol}
          min={0}
          max={1}
          step={0.01}
          size={size}
          onChange={(val) => {
            setVolume(val);
            if (isMuted) setIsMuted(false);
          }}
          formatTooltip={(val) => `${Math.round(val * 100)}%`}
          className="w-full"
        />
      </div>

      {/* Numeric Percentage / Direct Input */}
      {showNumericInput && (
        <div
          className={cn(
            'shrink-0 justify-end transition-opacity duration-150',
            size === 'lg' ? 'w-[42px]' : 'w-9',
            showAlways ? 'flex' : 'hidden md:flex',
            !isEditingVol && !showAlways && 'opacity-0 group-hover/vol:opacity-100 focus-within:opacity-100',
          )}
        >
          {isEditingVol ? (
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              autoFocus
              value={volInputText}
              onChange={(e) => setVolInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleVolInputSubmit();
                if (e.key === 'Escape') setIsEditingVol(false);
              }}
              onBlur={handleVolInputSubmit}
              style={{
                color: 'var(--color-stop-1, #6366f1)',
                borderColor: 'var(--color-stop-1, #6366f1)',
                width: '100%',
                padding: '2px',
                fontSize: size === 'lg' ? '13px' : '11px',
                fontFamily: 'monospace',
                fontWeight: 700,
                textAlign: 'center',
                backgroundColor: '#27272a',
                borderBottomWidth: '2px',
                borderStyle: 'solid',
                borderRadius: '4px',
                outline: 'none',
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setVolInputText(Math.round(effectiveVol * 100).toString());
                setIsEditingVol(true);
              }}
              title="Click to type volume"
              className={cn(
                'p-0.5 font-mono font-bold cursor-pointer bg-transparent border-0 text-right hover:brightness-125',
                size === 'lg' ? 'text-[13px]' : 'text-[11px]',
              )}
              style={{ color: 'var(--color-stop-1, #6366f1)' }}
            >
              {Math.round(effectiveVol * 100)}%
            </button>
          )}
        </div>
      )}
    </div>
  );
};
