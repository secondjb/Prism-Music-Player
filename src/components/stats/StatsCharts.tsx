import React from 'react';
import { Doughnut, Bar } from 'react-chartjs-2';

export interface StatsChartsProps {
  genresData: any;
  genresOptions: any;
  habitsData: any;
  habitsOptions: any;
}

export const StatsCharts: React.FC<StatsChartsProps> = ({
  genresData,
  genresOptions,
  habitsData,
  habitsOptions,
}) => {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Top Genres Doughnut Chart */}
      <div className="rounded-2xl p-4 border border-white/8 bg-[rgba(22,22,28,0.5)] backdrop-blur-2xl flex flex-col gap-3">
        <span className="text-xs font-bold text-white uppercase tracking-wider">
          Top Genres Breakdown
        </span>
        <div className="h-[190px] w-full">
          <Doughnut data={genresData} options={genresOptions} />
        </div>
      </div>

      {/* Listening Habits by Hour */}
      <div className="rounded-2xl p-4 border border-white/8 bg-[rgba(22,22,28,0.5)] backdrop-blur-2xl flex flex-col gap-3">
        <span className="text-xs font-bold text-white uppercase tracking-wider">
          Listening Habits (Time of Day)
        </span>
        <div className="h-[190px] w-full">
          <Bar data={habitsData} options={habitsOptions} />
        </div>
      </div>
    </div>
  );
};
