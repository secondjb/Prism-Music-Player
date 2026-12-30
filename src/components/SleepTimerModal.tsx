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
  const [customTime, setCustomTime] = useState<number>(30);
  const [customTracks, setCustomTracks] = useState<number>(3);

  if (!isOpen) return null;

  const formatRemaining = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return m > 0 ? `${m}m ${s.toString().padStart(2, '0')}s` : `${s}s`;
  };

  return (
    <div className="fixed bottom-28 right-8 w-full max-w-sm z-[60] p-0 animate-in fade-in zoom-in-95 duration-150">
      <div className="w-full bg-[#101016]/90 backdrop-blur-2xl rounded-2xl border border-white/[0.08] shadow-2xl p-4 flex flex-col gap-4">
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

        {/* Active countdown */}
        {sleepTimer.active && (
          <div
            className="flex items-center justify-between px-3 py-2.5 rounded-xl border text-xs"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, transparent)',
            }}
          >
            <span className="font-medium text-white tabular-nums">
              {sleepTimer.mode === 'time'
                ? formatRemaining(sleepTimer.remainingSeconds)
                : `${sleepTimer.remainingTracks} track${sleepTimer.remainingTracks !== 1 ? 's' : ''} left`}
            </span>
            <button
              onClick={cancelSleepTimer}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-200 bg-white/[0.08] hover:bg-white/[0.14] hover:text-white transition-colors"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Segmented Mode Switch */}
        <div className="flex bg-white/[0.04] p-1 rounded-xl border border-white/[0.06]">
          <button
            onClick={() => setTab('time')}
            className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-all ${
              tab === 'time' ? 'bg-white/[0.1] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Time
          </button>
          <button
            onClick={() => setTab('tracks')}
            className={`flex-1 py-1.5 text-xs font-medium rounded-lg transition-all ${
              tab === 'tracks' ? 'bg-white/[0.1] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Tracks
          </button>
        </div>

        {/* Presets & Custom Input */}
        {tab === 'time' ? (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-4 gap-2">
              {[15, 30, 45, 60].map((mins) => (
                <button
                  key={mins}
                  onClick={() => {
                    startSleepTimer('time', mins);
                    onClose();
                  }}
                  className="py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.06] hover:border-white/[0.12] text-xs font-medium text-zinc-200 hover:text-white tabular-nums transition-all"
                >
                  {mins}m
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="number"
                min="1"
                max="300"
                value={customTime}
                onChange={(e) => setCustomTime(parseInt(e.target.value) || 1)}
                className="flex-1 bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-1.5 text-xs text-white tabular-nums placeholder:text-zinc-500 focus:outline-none focus:border-white/25 transition-colors"
                placeholder="Minutes"
              />
              <button
                onClick={() => {
                  startSleepTimer('time', customTime);
                  onClose();
                }}
                className="px-3.5 py-1.5 text-xs font-medium rounded-xl shrink-0 border transition-all hover:brightness-110"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                  color: 'var(--color-stop-1, #6366f1)',
                }}
              >
                Set
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-4 gap-2">
              {[1, 2, 3, 5].map((cnt) => (
                <button
                  key={cnt}
                  onClick={() => {
                    startSleepTimer('tracks', cnt);
                    onClose();
                  }}
                  className="py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.06] hover:border-white/[0.12] text-xs font-medium text-zinc-200 hover:text-white tabular-nums transition-all"
                >
                  {cnt}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="number"
                min="1"
                max="50"
                value={customTracks}
                onChange={(e) => setCustomTracks(parseInt(e.target.value) || 1)}
                className="flex-1 bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-1.5 text-xs text-white tabular-nums placeholder:text-zinc-500 focus:outline-none focus:border-white/25 transition-colors"
                placeholder="Tracks"
              />
              <button
                onClick={() => {
                  startSleepTimer('tracks', customTracks);
                  onClose();
                }}
                className="px-3.5 py-1.5 text-xs font-medium rounded-xl shrink-0 border transition-all hover:brightness-110"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                  color: 'var(--color-stop-1, #6366f1)',
                }}
              >
                Set
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
