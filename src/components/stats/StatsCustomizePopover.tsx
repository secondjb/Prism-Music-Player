import React, { useEffect, useRef } from 'react';
import { SlidersHorizontal, Check, RotateCcw } from 'lucide-react';
import { cn } from '../../utils/cn';

export type StatsWidgetKey =
  | 'kpis'
  | 'clocks'
  | 'heatmap'
  | 'history'
  | 'dayOfWeek'
  | 'genres'
  | 'leaderboards';

export type StatsWidgetVisibility = Record<StatsWidgetKey, boolean>;

export const STATS_WIDGET_STORAGE_KEY = 'prism_stats_visible_widgets_v1';

export const DEFAULT_STATS_WIDGETS: StatsWidgetVisibility = {
  kpis: true,
  clocks: true,
  heatmap: true,
  history: true,
  dayOfWeek: true,
  genres: true,
  leaderboards: true,
};

const WIDGET_META: { key: StatsWidgetKey; label: string; description: string }[] = [
  { key: 'kpis', label: 'KPI Strip', description: 'Hours, averages, reach & streaks' },
  { key: 'clocks', label: '24-Hour Clocks', description: 'Streams & minutes by hour' },
  { key: 'heatmap', label: 'Activity Heatmap', description: '52-week listening grid' },
  { key: 'history', label: 'Listening History', description: 'Day, week & month trend' },
  { key: 'dayOfWeek', label: 'Day-of-Week Rhythm', description: 'Weekly listening pattern' },
  { key: 'genres', label: 'Top Genres', description: 'Genre share breakdown' },
  { key: 'leaderboards', label: 'Leaderboards', description: 'Top tracks, artists & albums' },
];

export function loadStatsWidgetVisibility(): StatsWidgetVisibility {
  try {
    const raw = localStorage.getItem(STATS_WIDGET_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATS_WIDGETS };
    const parsed = JSON.parse(raw) as Partial<StatsWidgetVisibility>;
    return { ...DEFAULT_STATS_WIDGETS, ...parsed };
  } catch {
    return { ...DEFAULT_STATS_WIDGETS };
  }
}

export interface StatsCustomizePopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  visibility: StatsWidgetVisibility;
  onToggle: (key: StatsWidgetKey) => void;
  onReset: () => void;
}

export const StatsCustomizePopover: React.FC<StatsCustomizePopoverProps> = ({
  open,
  onOpenChange,
  visibility,
  onToggle,
  onReset,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open, onOpenChange]);

  const enabledCount = Object.values(visibility).filter(Boolean).length;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        className={cn(
          'flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-medium border transition-colors cursor-pointer',
          open
            ? 'bg-white/12 border-white/20 text-white'
            : 'bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08] hover:text-white'
        )}
      >
        <SlidersHorizontal size={13} />
        <span>Customize</span>
        <span className="text-[10px] text-zinc-500 tabular-nums">
          {enabledCount}/{WIDGET_META.length}
        </span>
      </button>

      {open && (
        <div
          className="absolute right-0 top-10 z-50 w-72 rounded-2xl border border-white/12 bg-zinc-950/88 backdrop-blur-2xl shadow-2xl p-2"
          role="dialog"
          aria-label="Customize dashboard widgets"
        >
          <div className="flex items-center justify-between px-2.5 py-2 border-b border-white/[0.06] mb-1">
            <span className="text-xs font-semibold text-white">Dashboard Widgets</span>
            <button
              type="button"
              onClick={onReset}
              className="flex items-center gap-1 text-[10.5px] font-medium text-zinc-400 hover:text-white transition-colors cursor-pointer"
            >
              <RotateCcw size={11} />
              Reset
            </button>
          </div>

          <div className="flex flex-col gap-0.5">
            {WIDGET_META.map((item) => {
              const active = visibility[item.key];
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onToggle(item.key)}
                  className={cn(
                    'flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left transition-colors cursor-pointer',
                    active
                      ? 'bg-white/[0.06] hover:bg-white/[0.09]'
                      : 'hover:bg-white/[0.04] opacity-70'
                  )}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-white truncate">
                      {item.label}
                    </div>
                    <div className="text-[10.5px] text-zinc-400 truncate">
                      {item.description}
                    </div>
                  </div>
                  <div
                    className={cn(
                      'w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition-colors',
                      active
                        ? 'border-transparent text-zinc-950'
                        : 'border-white/20 bg-transparent'
                    )}
                    style={
                      active
                        ? { backgroundColor: 'var(--color-stop-1, #6366f1)' }
                        : undefined
                    }
                  >
                    {active && <Check size={11} strokeWidth={3} />}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
