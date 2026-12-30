import React, { useState } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { Timer, X } from 'lucide-react';

interface SleepTimerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SleepTimerModal: React.FC<SleepTimerModalProps> = ({ isOpen, onClose }) => {
  const sleepTimer = usePlayerStore((s) => s.sleepTimer);
  const startSleepTimer = usePlayerStore((s) => s.startSleepTimer);
  const cancelSleepTimer = usePlayerStore((s) => s.cancelSleepTimer);
  const [tab, setTab] = useState<'time' | 'tracks'>('time');
  const [timeValue, setTimeValue] = useState<number>(30);
  const [tracksValue, setTracksValue] = useState<number>(3);
  const [isEditingReadout, setIsEditingReadout] = useState(false);

  if (!isOpen) return null;

  const formatRemaining = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return m > 0 ? `${m}m ${s.toString().padStart(2, '0')}s` : `${s}s`;
  };

  const applyTimer = (mode: 'time' | 'tracks', value: number) => {
    if (mode === 'time' && value === 0) {
      // End of current track
      startSleepTimer('tracks', 1);
    } else {
      startSleepTimer(mode, value);
    }
  };

  const readoutText =
    tab === 'time'
      ? timeValue === 0
        ? 'End of track'
        : `${timeValue} min`
      : `${tracksValue} track${tracksValue !== 1 ? 's' : ''}`;

  return (
    <div className="fixed bottom-28 right-8 w-[340px] sm:w-[360px] max-w-[calc(100vw-2rem)] z-[60] p-0 animate-in fade-in zoom-in-95 duration-150">
      <div className="w-full rounded-2xl p-4 flex flex-col gap-4 prism-modal-surface">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Timer
              className="w-4 h-4"
              style={{ color: 'var(--color-stop-1, #6366f1)' }}
            />
            <h2 className="text-sm font-semibold text-white tracking-tight">Sleep Timer</h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] transition-colors"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Active countdown banner */}
        {sleepTimer.active && (
          <div
            className="flex items-center justify-between px-3 py-2.5 rounded-xl border text-xs"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 14%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 34%, transparent)',
            }}
          >
            <span className="font-semibold text-white tabular-nums">
              {sleepTimer.mode === 'time'
                ? formatRemaining(sleepTimer.remainingSeconds)
                : `${sleepTimer.remainingTracks} track${sleepTimer.remainingTracks !== 1 ? 's' : ''} left`}
            </span>
            <button
              onClick={cancelSleepTimer}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-white bg-white/[0.1] hover:bg-white/[0.18] transition-colors"
            >
              Cancel Timer
            </button>
          </div>
        )}

        {/* Segmented Mode Switch */}
        <div className="flex bg-white/[0.04] p-1 rounded-xl border border-white/[0.07]">
          <button
            onClick={() => {
              setTab('time');
              setIsEditingReadout(false);
            }}
            className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-all ${
              tab === 'time' ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
            style={
              tab === 'time'
                ? {
                    backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, rgba(255,255,255,0.08))',
                  }
                : undefined
            }
          >
            Time
          </button>
          <button
            onClick={() => {
              setTab('tracks');
              setIsEditingReadout(false);
            }}
            className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-all ${
              tab === 'tracks' ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
            style={
              tab === 'tracks'
                ? {
                    backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, rgba(255,255,255,0.08))',
                  }
                : undefined
            }
          >
            Tracks
          </button>
        </div>

        {/* Large Bold Live Readout (click to edit) */}
        <div className="flex flex-col items-center justify-center py-2">
          {isEditingReadout ? (
            <div className="flex items-center gap-2">
              <input
                type="number"
                autoFocus
                min={tab === 'time' ? 0 : 1}
                max={tab === 'time' ? 300 : 50}
                value={tab === 'time' ? timeValue : tracksValue}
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
                className="w-24 text-center text-2xl font-bold text-white tabular-nums bg-white/[0.06] border border-white/20 rounded-xl px-2 py-1 focus:outline-none"
              />
              <span className="text-xs text-zinc-400 font-medium">
                {tab === 'time' ? 'min' : 'tracks'}
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setIsEditingReadout(true)}
              className="text-3xl font-bold tracking-tight text-white tabular-nums hover:opacity-85 transition-opacity cursor-text"
              title="Click to enter a custom value"
            >
              {readoutText}
            </button>
          )}
          <span className="text-[10px] text-zinc-500 mt-1">
            Click readout to type a custom value
          </span>
        </div>

        {/* Interactive Themed Slider */}
        <div className="px-1 flex flex-col gap-1.5">
          <input
            type="range"
            min={tab === 'time' ? 0 : 1}
            max={tab === 'time' ? 60 : 20}
            step={1}
            value={tab === 'time' ? Math.min(timeValue, 60) : Math.min(tracksValue, 20)}
            onChange={(e) => {
              const val = parseInt(e.target.value, 10);
              if (tab === 'time') setTimeValue(val);
              else setTracksValue(val);
            }}
            className="w-full h-1.5 rounded-full appearance-none bg-white/[0.12] cursor-pointer"
            style={{ accentColor: 'var(--color-stop-1, #6366f1)' }}
          />
          <div className="flex items-center justify-between text-[10px] text-zinc-500 tabular-nums">
            <span>{tab === 'time' ? 'End of track' : '1'}</span>
            <span>{tab === 'time' ? '60m' : '20'}</span>
          </div>
        </div>

        {/* Quick Preset Chips */}
        {tab === 'time' ? (
          <div className="flex flex-wrap gap-1.5">
            {[
              { label: 'End of track', value: 0 },
              { label: '15m', value: 15 },
              { label: '30m', value: 30 },
              { label: '45m', value: 45 },
              { label: '60m', value: 60 },
            ].map((preset) => (
              <button
                key={preset.label}
                onClick={() => {
                  setTimeValue(preset.value);
                  applyTimer('time', preset.value);
                  onClose();
                }}
                className="flex-1 min-w-fit px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.07] hover:border-white/[0.16] text-[11px] font-medium text-zinc-200 hover:text-white tabular-nums transition-all"
              >
                {preset.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-2">
            {[1, 3, 5, 10].map((cnt) => (
              <button
                key={cnt}
                onClick={() => {
                  setTracksValue(cnt);
                  applyTimer('tracks', cnt);
                  onClose();
                }}
                className="py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.07] hover:border-white/[0.16] text-[11px] font-medium text-zinc-200 hover:text-white tabular-nums transition-all"
              >
                {cnt}
              </button>
            ))}
          </div>
        )}

        {/* Start Button */}
        <button
          onClick={() => {
            applyTimer(tab, tab === 'time' ? timeValue : tracksValue);
            onClose();
          }}
          className="w-full py-2 text-xs font-semibold rounded-xl border transition-all hover:brightness-110"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, transparent)',
            borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 42%, transparent)',
            color: '#fff',
          }}
        >
          Start Timer
        </button>
      </div>
    </div>
  );
};
