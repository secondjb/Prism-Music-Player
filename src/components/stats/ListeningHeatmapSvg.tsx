import React, { useMemo, useState } from 'react';
import type { DailyHeatmapPoint } from '../../hooks/useListeningStats';

export interface ListeningHeatmapSvgProps {
  data: DailyHeatmapPoint[];
  accentColor?: string;
}

const CELL = 12;
const GAP = 3;
const STEP = CELL + GAP;
const LEFT_LABEL_W = 28;
const TOP_LABEL_H = 18;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_LABELS: { row: number; text: string }[] = [
  { row: 1, text: 'Mon' },
  { row: 3, text: 'Wed' },
  { row: 5, text: 'Fri' },
];

function getLevel(streams: number, maxStreams: number): number {
  if (streams <= 0 || maxStreams <= 0) return 0;
  const ratio = streams / maxStreams;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

function formatDateReadable(dateStr: string): string {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3) return dateStr;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function levelColor(level: number, accentColor: string): string {
  switch (level) {
    case 1:
      return `color-mix(in srgb, ${accentColor} 26%, rgba(255,255,255,0.04))`;
    case 2:
      return `color-mix(in srgb, ${accentColor} 48%, rgba(255,255,255,0.04))`;
    case 3:
      return `color-mix(in srgb, ${accentColor} 72%, rgba(255,255,255,0.04))`;
    case 4:
      return accentColor;
    default:
      return 'rgba(255,255,255,0.04)';
  }
}

export const ListeningHeatmapSvg: React.FC<ListeningHeatmapSvgProps> = React.memo(({
  data,
  accentColor = 'var(--color-stop-1, #6366f1)',
}) => {
  const [hovered, setHovered] = useState<DailyHeatmapPoint | null>(null);

  const { cells, weeksCount, monthLabels, totalStreams, activeDays } = useMemo(() => {
    let maxStreams = 0;
    let total = 0;
    let active = 0;
    for (let i = 0; i < data.length; i++) {
      const s = data[i].streams;
      total += s;
      if (s > 0) active += 1;
      if (s > maxStreams) maxStreams = s;
    }

    const built: {
      col: number;
      row: number;
      point: DailyHeatmapPoint;
      level: number;
    }[] = [];

    const labels: { col: number; text: string }[] = [];
    let lastMonth = -1;

    // Align the first column to Sunday so rows match Sun(0)..Sat(6)
    let startOffset = 0;
    if (data.length > 0) {
      const firstDate = new Date(`${data[0].date}T00:00:00`);
      if (!Number.isNaN(firstDate.getTime())) {
        startOffset = firstDate.getDay();
      }
    }

    for (let i = 0; i < data.length; i++) {
      const point = data[i];
      const idx = i + startOffset;
      const col = Math.floor(idx / 7);
      const row = idx % 7;

      const d = new Date(`${point.date}T00:00:00`);
      if (!Number.isNaN(d.getTime())) {
        const m = d.getMonth();
        if (m !== lastMonth && row === 0) {
          labels.push({ col, text: MONTHS[m] });
          lastMonth = m;
        } else if (lastMonth === -1) {
          labels.push({ col, text: MONTHS[m] });
          lastMonth = m;
        }
      }

      built.push({
        col,
        row,
        point,
        level: getLevel(point.streams, maxStreams),
      });
    }

    const numWeeks = built.length > 0 ? built[built.length - 1].col + 1 : 52;
    return {
      cells: built,
      weeksCount: numWeeks,
      monthLabels: labels,
      totalStreams: total,
      activeDays: active,
    };
  }, [data]);

  const svgWidth = LEFT_LABEL_W + weeksCount * STEP;
  const svgHeight = TOP_LABEL_H + 7 * STEP;

  return (
    <div className="flex flex-col rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Listening Activity</h3>
          <p className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
            {hovered
              ? `${formatDateReadable(hovered.date)} · ${hovered.streams} streams · ${hovered.minutes}m`
              : `${totalStreams.toLocaleString()} streams across ${activeDays} active days (last 52 weeks)`}
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-[10px] text-zinc-500">
          <span>Less</span>
          {[0, 1, 2, 3, 4].map((lvl) => (
            <span
              key={lvl}
              className="inline-block w-[10px] h-[10px] rounded-[2.5px]"
              style={{ backgroundColor: levelColor(lvl, accentColor) }}
            />
          ))}
          <span>More</span>
        </div>
      </div>

      <div className="w-full overflow-x-auto custom-scrollbar pb-1">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="w-full min-w-[660px] h-auto select-none"
          role="img"
          aria-label="52-week listening activity heatmap"
        >
          {/* Month labels */}
          {monthLabels.map((m) => (
            <text
              key={`${m.text}-${m.col}`}
              x={LEFT_LABEL_W + m.col * STEP}
              y={11}
              fill="rgba(255,255,255,0.45)"
              fontSize="9.5"
              fontWeight="500"
            >
              {m.text}
            </text>
          ))}

          {/* Weekday labels */}
          {DAY_LABELS.map((d) => (
            <text
              key={d.text}
              x={0}
              y={TOP_LABEL_H + d.row * STEP + CELL * 0.72}
              fill="rgba(255,255,255,0.38)"
              fontSize="9"
              fontWeight="500"
            >
              {d.text}
            </text>
          ))}

          {/* Day cells */}
          {cells.map((c) => {
            const isHovered = hovered?.date === c.point.date;
            return (
              <rect
                key={c.point.date}
                x={LEFT_LABEL_W + c.col * STEP}
                y={TOP_LABEL_H + c.row * STEP}
                width={CELL}
                height={CELL}
                rx={2.5}
                ry={2.5}
                fill={levelColor(c.level, accentColor)}
                stroke={isHovered ? '#ffffff' : 'rgba(255,255,255,0.03)'}
                strokeWidth={isHovered ? 1.2 : 0.5}
                className="cursor-pointer transition-[stroke] duration-100"
                onMouseEnter={() => setHovered(c.point)}
                onMouseLeave={() => setHovered(null)}
              >
                <title>
                  {`${formatDateReadable(c.point.date)}: ${c.point.streams} streams, ${c.point.minutes}m`}
                </title>
              </rect>
            );
          })}
        </svg>
      </div>
    </div>
  );
});

ListeningHeatmapSvg.displayName = 'ListeningHeatmapSvg';
