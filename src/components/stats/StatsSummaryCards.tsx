import React from 'react';
import { Clock } from 'lucide-react';
import { formatDuration } from '../../utils/statsAggregation';
import { Line } from 'react-chartjs-2';
import { cn } from '../../utils/cn';

export interface StatsSummaryCardsProps {
  totalListeningTime: number;
  totalPlays: number;
  themeColors: { stop1: string; stop2: string; stop3: string };
  timePeriod: 'day' | 'week' | 'month';
  setTimePeriod: (p: 'day' | 'week' | 'month') => void;
  timeChartData: any;
  timeChartOptions: any;
}

export const StatsSummaryCards: React.FC<StatsSummaryCardsProps> = ({
  totalListeningTime,
  totalPlays,
  themeColors,
  timePeriod,
  setTimePeriod,
  timeChartData,
  timeChartOptions,
}) => {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {/* Total Time Card */}
      <div
        className="rounded-2xl p-[18px] border border-white/8 flex flex-col justify-center relative overflow-hidden bg-[rgba(22,22,28,0.5)] backdrop-blur-2xl"
        style={{
          background: `linear-gradient(135deg, ${themeColors.stop1}15 0%, ${themeColors.stop2}08 100%)`,
        }}
      >
        <div className="flex items-center gap-2.5 mb-1">
          <Clock size={16} style={{ color: themeColors.stop1 }} />
          <span className="font-bold text-zinc-400 uppercase tracking-wider text-[10px]">
            Total Time Listened
          </span>
        </div>
        <div
          className="font-black font-mono tracking-tight text-[1.75rem] sm:text-[2.25rem] leading-tight"
          style={{
            background: `linear-gradient(to right, #ffffff, ${themeColors.stop1})`,
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
          }}
        >
          {formatDuration(totalListeningTime)}
        </div>
        <span className="text-zinc-400 mt-1 font-mono text-[11px]">
          {totalPlays} total plays logged
        </span>
      </div>

      {/* Period Line Chart Card */}
      <div className="rounded-2xl p-[18px] border border-white/8 flex flex-col gap-3 bg-[rgba(22,22,28,0.5)] backdrop-blur-2xl">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-white uppercase tracking-wider">
            Listening History
          </span>

          {/* Time Period Selector */}
          <div className="flex items-center gap-1 bg-black/40 p-1 rounded-[10px] border border-white/8">
            {(['day', 'week', 'month'] as const).map((p) => {
              const isSelected = timePeriod === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setTimePeriod(p)}
                  className={cn(
                    'px-2.5 py-0.5 text-[10px] font-bold uppercase rounded-md cursor-pointer border-0 transition-all',
                    isSelected
                      ? 'bg-accent text-white shadow-[0_2px_8px_rgba(99,102,241,0.4)]'
                      : 'bg-transparent text-zinc-400 hover:text-white'
                  )}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>

        <div className="h-[160px] w-full">
          <Line data={timeChartData} options={timeChartOptions} />
        </div>
      </div>
    </div>
  );
};
