import React, { useRef, useState } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { Check, Clock, Minus, Music, Plus, Trash2, X } from 'lucide-react';

interface SleepTimerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const ACCENT_BRIGHT = 'color-mix(in srgb, var(--color-stop-1, #6366f1) 80%, white)';
const ACCENT_TEXT = 'color-mix(in srgb, var(--color-stop-1, #6366f1) 75%, white)';
const ACCENT_TRACK_BG = 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, rgba(255,255,255,0.08))';
const ACCENT_BANNER_BG = 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, rgba(255,255,255,0.04))';

export const SleepTimerModal: React.FC<SleepTimerModalProps> = ({ isOpen, onClose }) => {
  const sleepTimer = usePlayerStore((s) => s.sleepTimer);
  const startSleepTimer = usePlayerStore((s) => s.startSleepTimer);
  const cancelSleepTimer = usePlayerStore((s) => s.cancelSleepTimer);
  const [tab, setTab] = useState<'time' | 'tracks'>('time');
  const [timeValue, setTimeValue] = useState<number>(30);
  const [tracksValue, setTracksValue] = useState<number>(3);
  const [isEditingReadout, setIsEditingReadout] = useState(false);
  const isDraggingRef = useRef(false);

  if (!isOpen) return null;

  const formatRemaining = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return m > 0 ? `${m}m ${s.toString().padStart(2, '0')}s` : `${s}s`;
  };

  const applyTimer = (mode: 'time' | 'tracks', value: number) => {
    if (mode === 'time' && value === 0) {
      startSleepTimer('tracks', 1);
    } else {
      startSleepTimer(mode, value);
    }
  };

  const minVal = tab === 'time' ? 0 : 1;
  const maxVal = tab === 'time' ? 60 : 20;
  const rawValue = tab === 'time' ? timeValue : tracksValue;
  const clampedValue = Math.max(minVal, Math.min(maxVal, rawValue));
  const percent = ((clampedValue - minVal) / (maxVal - minVal)) * 100;

  const readoutText =
    tab === 'time'
      ? timeValue === 0
        ? 'End of song'
        : `${timeValue} minute${timeValue !== 1 ? 's' : ''}`
      : tracksValue === 1
        ? 'This track'
        : `${tracksValue} tracks`;

  const stepDots = tab === 'time' ? [0, 15, 30, 45, 60] : [1, 5, 10, 15, 20];

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value, 10);
    if (tab === 'time') {
      setTimeValue(val);
    } else {
      setTracksValue(val);
    }
    if (!isDraggingRef.current && sleepTimer.active) {
      applyTimer(tab, val);
    }
  };

  const commitSliderValue = () => {
    isDraggingRef.current = false;
    if (sleepTimer.active) {
      applyTimer(tab, tab === 'time' ? timeValue : tracksValue);
    }
  };

  const stepCustomValue = (delta: number) => {
    if (tab === 'time') {
      setTimeValue((prev) => Math.max(0, Math.min(300, prev + delta)));
    } else {
      setTracksValue((prev) => Math.max(1, Math.min(50, prev + delta)));
    }
  };

  const handleToggleMode = () => {
    setTab((prev) => (prev === 'time' ? 'tracks' : 'time'));
    setIsEditingReadout(false);
  };

  return (
    <div className="fixed bottom-28 right-8 w-[340px] sm:w-[372px] max-w-[calc(100vw-2rem)] z-[60] p-0 animate-in fade-in zoom-in-95 duration-150">
      <div className="w-full rounded-3xl p-5 flex flex-col gap-4 prism-modal-surface">
        {/* Header Row */}
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-white tracking-tight">Sleep Timer</h2>
          <div className="flex items-center gap-1.5">
            {/* Compact pill mode toggle switch */}
            <button
              type="button"
              onClick={handleToggleMode}
              role="switch"
              aria-checked={tab === 'tracks'}
              aria-label={`Switch to ${tab === 'time' ? 'tracks' : 'time'} mode`}
              title={tab === 'time' ? 'Time mode (click for Tracks)' : 'Tracks mode (click for Time)'}
              className="relative w-12 h-7 rounded-full p-0.5 transition-colors flex items-center border border-white/[0.08]"
              style={{ backgroundColor: ACCENT_TRACK_BG }}
            >
              <span
                className="w-6 h-6 rounded-full flex items-center justify-center text-zinc-950 shadow-sm transition-transform duration-200 ease-out"
                style={{
                  backgroundColor: ACCENT_BRIGHT,
                  transform: tab === 'tracks' ? 'translateX(20px)' : 'translateX(0px)',
                }}
              >
                {tab === 'time' ? (
                  <Clock className="w-3.5 h-3.5 stroke-[2.5]" />
                ) : (
                  <Music className="w-3.5 h-3.5 stroke-[2.5]" />
                )}
              </span>
            </button>

            {/* Primary action button: Trash when active, Checkmark when inactive */}
            {sleepTimer.active ? (
              <button
                type="button"
                onClick={cancelSleepTimer}
                className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/[0.1] transition-colors"
                aria-label="Cancel timer"
                title="Cancel timer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  applyTimer(tab, rawValue);
                }}
                className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/[0.1] transition-colors"
                style={{ color: ACCENT_BRIGHT }}
                aria-label="Start timer"
                title="Start timer"
              >
                <Check className="w-4 h-4 stroke-[2.5]" />
              </button>
            )}

            {/* Close button */}
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.1] transition-colors"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Active Timer Banner */}
        {sleepTimer.active && (
          <div
            className="rounded-2xl px-4 py-3 flex items-center justify-between border border-white/[0.06]"
            style={{ backgroundColor: ACCENT_BANNER_BG }}
          >
            <div className="flex flex-col">
              <span className="text-[11px] font-medium text-zinc-300/80">Active Timer</span>
              <span className="text-sm font-bold text-white tabular-nums">
                {sleepTimer.mode === 'time'
                  ? `Stops in ${formatRemaining(sleepTimer.remainingSeconds)}`
                  : `Stops after ${sleepTimer.remainingTracks} track${sleepTimer.remainingTracks !== 1 ? 's' : ''}`}
              </span>
            </div>
            <button
              type="button"
              onClick={cancelSleepTimer}
              className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-200 hover:text-white hover:bg-white/[0.12] transition-colors"
              aria-label="Cancel active timer"
              title="Cancel timer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Main Expressive Slider Card */}
        <div className="rounded-2xl bg-white/[0.04] border border-white/[0.06] p-5 flex flex-col items-center gap-4">
          {/* Readout */}
          <div className="flex flex-col items-center justify-center">
            {isEditingReadout ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepCustomValue(-1)}
                  aria-label={tab === 'time' ? 'Decrease minutes' : 'Decrease tracks'}
                  className="w-8 h-8 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 hover:text-white active:scale-95 flex items-center justify-center transition-colors"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <input
                  type="number"
                  autoFocus
                  min={tab === 'time' ? 0 : 1}
                  max={tab === 'time' ? 300 : 50}
                  value={rawValue}
                  onChange={(e) => {
                    const raw = parseInt(e.target.value, 10);
                    if (tab === 'time') {
                      setTimeValue(Number.isNaN(raw) ? 0 : Math.max(0, Math.min(300, raw)));
                    } else {
                      setTracksValue(Number.isNaN(raw) ? 1 : Math.max(1, Math.min(50, raw)));
                    }
                  }}
                  onBlur={() => setIsEditingReadout(false)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setIsEditingReadout(false);
                      applyTimer(tab, tab === 'time' ? timeValue : tracksValue);
                    } else if (e.key === 'Escape') {
                      setIsEditingReadout(false);
                    }
                  }}
                  className="w-20 text-center text-2xl font-extrabold tabular-nums bg-white/[0.05] border border-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_45%,transparent)] rounded-xl px-2 py-1 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  style={{ color: ACCENT_TEXT }}
                />
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepCustomValue(1)}
                  aria-label={tab === 'time' ? 'Increase minutes' : 'Increase tracks'}
                  className="w-8 h-8 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 hover:text-white active:scale-95 flex items-center justify-center transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                <span className="text-xs text-zinc-400 font-medium">
                  {tab === 'time' ? 'min' : 'tracks'}
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setIsEditingReadout(true)}
                className="text-3xl font-extrabold tracking-tight tabular-nums hover:opacity-85 transition-opacity cursor-text"
                style={{ color: ACCENT_TEXT }}
                title="Tap to enter custom"
              >
                {readoutText}
              </button>
            )}
            <span className="text-[11px] text-zinc-400/80 mt-1">
              Tap to enter custom
            </span>
          </div>

          {/* M3-Expressive Segmented Track Slider */}
          <div className="w-full flex flex-col gap-2">
            <div className="relative h-9 flex items-center select-none">
              {/* Visual track segments */}
              <div className="w-full flex items-center">
                {/* Active track */}
                <div
                  className="h-4 rounded-full relative overflow-hidden"
                  style={{
                    width: `calc(${percent}% - 6px)`,
                    minWidth: percent > 0 ? '4px' : '0px',
                    backgroundColor: ACCENT_BRIGHT,
                  }}
                />
                {/* Crisp gap + tall vertical pill thumb */}
                <div className="mx-1 shrink-0 flex items-center justify-center">
                  <div
                    className="w-[4px] h-9 rounded-full shadow-sm"
                    style={{ backgroundColor: ACCENT_BRIGHT }}
                  />
                </div>
                {/* Inactive track */}
                <div
                  className="h-4 rounded-full flex-1 relative overflow-hidden"
                  style={{ backgroundColor: ACCENT_TRACK_BG }}
                />
              </div>

              {/* Discrete step dots overlay */}
              <div className="pointer-events-none absolute inset-x-2 inset-y-0 flex items-center justify-between">
                {stepDots.map((dotVal) => {
                  const dotPct = ((dotVal - minVal) / (maxVal - minVal)) * 100;
                  const nearThumb = Math.abs(dotPct - percent) < 5;
                  if (nearThumb) {
                    return <span key={dotVal} className="w-1.5 h-1.5 rounded-full opacity-0" />;
                  }
                  const isActiveSide = dotVal < clampedValue;
                  return (
                    <span
                      key={dotVal}
                      className="w-1.5 h-1.5 rounded-full"
                      style={{
                        backgroundColor: isActiveSide
                          ? 'rgba(0,0,0,0.35)'
                          : 'rgba(255,255,255,0.28)',
                      }}
                    />
                  );
                })}
              </div>

              {/* Accessible native range input overlay */}
              <input
                type="range"
                min={minVal}
                max={maxVal}
                step={1}
                value={clampedValue}
                onPointerDown={() => {
                  isDraggingRef.current = true;
                }}
                onPointerUp={commitSliderValue}
                onTouchEnd={commitSliderValue}
                onBlur={commitSliderValue}
                onChange={handleSliderChange}
                aria-label={tab === 'time' ? 'Sleep timer minutes' : 'Sleep timer tracks'}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>

            {/* Scale labels */}
            <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums px-0.5">
              {tab === 'time' ? (
                <>
                  <span>End</span>
                  <span>15m</span>
                  <span>30m</span>
                  <span>60m</span>
                </>
              ) : (
                <>
                  <span>This track</span>
                  <span>10 tracks</span>
                  <span>20 tracks</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
