import React, { useMemo, useState } from 'react';

export interface ListeningClockSvgProps {
  title: string;
  subtitle?: string;
  data: number[]; // length 24 (hours 0..23)
  unit: 'streams' | 'minutes';
  accentColor?: string;
}

const CX = 150;
const CY = 150;
const INNER_R = 46;
const MAX_R = 116;
const LABEL_R = 132;
const GAP_DEG = 1.6;
const SLICE_DEG = 360 / 24;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeRingWedge(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  startDeg: number,
  endDeg: number
): string {
  const p1 = polarToCartesian(cx, cy, outerR, startDeg);
  const p2 = polarToCartesian(cx, cy, outerR, endDeg);
  const p3 = polarToCartesian(cx, cy, innerR, endDeg);
  const p4 = polarToCartesian(cx, cy, innerR, startDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;

  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${innerR.toFixed(2)} ${innerR.toFixed(2)} 0 ${largeArc} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function formatHourRange(hour: number): string {
  const h1 = String(hour).padStart(2, '0');
  const h2 = String((hour + 1) % 24).padStart(2, '0');
  return `${h1}:00 – ${h2}:00`;
}

function formatValue(val: number, unit: 'streams' | 'minutes'): string {
  if (unit === 'minutes') {
    if (val >= 60) {
      const h = Math.floor(val / 60);
      const m = Math.round(val % 60);
      return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    return `${Math.round(val)}m`;
  }
  return val.toLocaleString();
}

export const ListeningClockSvg: React.FC<ListeningClockSvgProps> = React.memo(({
  title,
  subtitle,
  data,
  unit,
  accentColor = 'var(--color-stop-1, #6366f1)',
}) => {
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);

  const { maxVal, totalVal, peakHour, wedges } = useMemo(() => {
    const safe = data.length === 24 ? data : new Array<number>(24).fill(0);
    let max = 0;
    let total = 0;
    let peak = 0;

    for (let h = 0; h < 24; h++) {
      const v = Math.max(0, safe[h] || 0);
      total += v;
      if (v > max) {
        max = v;
        peak = h;
      }
    }

    const built = safe.map((raw, hour) => {
      const value = Math.max(0, raw || 0);
      const ratio = max > 0 ? value / max : 0;
      const startDeg = hour * SLICE_DEG + GAP_DEG / 2;
      const endDeg = (hour + 1) * SLICE_DEG - GAP_DEG / 2;
      const outerR = value > 0 ? INNER_R + Math.max(6, ratio * (MAX_R - INNER_R)) : INNER_R + 3;
      return {
        hour,
        value,
        ratio,
        path: describeRingWedge(CX, CY, INNER_R, outerR, startDeg, endDeg),
        hitPath: describeRingWedge(CX, CY, INNER_R - 4, MAX_R + 6, hour * SLICE_DEG, (hour + 1) * SLICE_DEG),
      };
    });

    return { maxVal: max, totalVal: total, peakHour: peak, wedges: built };
  }, [data]);

  const activeHour = hoveredHour !== null ? hoveredHour : null;
  const activeValue = activeHour !== null ? wedges[activeHour].value : totalVal;
  const activeLabel =
    activeHour !== null
      ? formatHourRange(activeHour)
      : maxVal > 0
      ? `Peak ${String(peakHour).padStart(2, '0')}:00`
      : 'No activity';

  const ringRadii = [
    INNER_R + (MAX_R - INNER_R) * 0.33,
    INNER_R + (MAX_R - INNER_R) * 0.66,
    MAX_R,
  ];

  const cardinalHours = [0, 6, 12, 18];

  return (
    <div className="flex flex-col rounded-2xl bg-white/[0.03] border border-white/[0.06] p-4 min-w-0">
      {/* Header */}
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-white truncate">{title}</h3>
          {subtitle && (
            <p className="text-[11px] text-zinc-400 truncate mt-0.5">{subtitle}</p>
          )}
        </div>
        <div className="text-right shrink-0 tabular-nums">
          <span className="text-[11px] font-medium text-zinc-300">
            {activeHour !== null
              ? formatHourRange(activeHour)
              : maxVal > 0
              ? `Peak ${String(peakHour).padStart(2, '0')}:00`
              : '—'}
          </span>
          <div className="text-[11px] text-zinc-500">
            {formatValue(activeValue, unit)}
            {activeHour !== null && unit === 'streams' ? ' streams' : ''}
          </div>
        </div>
      </div>

      {/* Polar SVG Clock */}
      <div className="relative flex items-center justify-center w-full aspect-square max-w-[276px] mx-auto my-1">
        <svg
          viewBox="0 0 300 300"
          className="w-full h-full select-none overflow-visible"
          role="img"
          aria-label={title}
        >
          {/* Subtle radial guide rings */}
          {ringRadii.map((r, i) => (
            <circle
              key={i}
              cx={CX}
              cy={CY}
              r={r}
              fill="none"
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="1"
              strokeDasharray={i === 2 ? undefined : '2 4'}
            />
          ))}

          {/* Inner dial circle */}
          <circle
            cx={CX}
            cy={CY}
            r={INNER_R - 2}
            fill="rgba(255,255,255,0.02)"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="1"
          />

          {/* 24 Hour Wedges */}
          {wedges.map((w) => {
            const isHovered = hoveredHour === w.hour;
            const isDimmed = hoveredHour !== null && !isHovered;
            const fillColor =
              w.value > 0
                ? `color-mix(in srgb, ${accentColor} ${Math.round(
                    28 + w.ratio * 72
                  )}%, rgba(255,255,255,0.08))`
                : 'rgba(255,255,255,0.045)';

            return (
              <g key={w.hour}>
                <path
                  d={w.path}
                  fill={fillColor}
                  opacity={isDimmed ? 0.35 : 1}
                  stroke={isHovered ? '#ffffff' : 'transparent'}
                  strokeWidth={isHovered ? 1.25 : 0}
                  style={{
                    transition: 'opacity 140ms ease, filter 140ms ease',
                    filter: isHovered ? `drop-shadow(0 0 6px ${accentColor})` : undefined,
                  }}
                />
                {/* Invisible wider hit area for effortless hovering */}
                <path
                  d={w.hitPath}
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredHour(w.hour)}
                  onMouseLeave={() => setHoveredHour(null)}
                >
                  <title>{`${formatHourRange(w.hour)}: ${formatValue(w.value, unit)}${unit === 'streams' ? ' streams' : ''}`}</title>
                </path>
              </g>
            );
          })}

          {/* Subtle tick marks for every 3 hours */}
          {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => {
            const pIn = polarToCartesian(CX, CY, MAX_R + 2, h * SLICE_DEG);
            const pOut = polarToCartesian(CX, CY, MAX_R + (h % 6 === 0 ? 7 : 4.5), h * SLICE_DEG);
            return (
              <line
                key={h}
                x1={pIn.x}
                y1={pIn.y}
                x2={pOut.x}
                y2={pOut.y}
                stroke={h % 6 === 0 ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.14)'}
                strokeWidth={h % 6 === 0 ? 1.5 : 1}
                strokeLinecap="round"
              />
            );
          })}

          {/* Cardinal hour labels: 0, 6, 12, 18 */}
          {cardinalHours.map((h) => {
            const pos = polarToCartesian(CX, CY, LABEL_R, h * SLICE_DEG);
            return (
              <text
                key={h}
                x={pos.x}
                y={pos.y}
                textAnchor="middle"
                dominantBaseline="central"
                fill="rgba(255,255,255,0.55)"
                fontSize="11"
                fontWeight="600"
                className="tabular-nums"
              >
                {h}
              </text>
            );
          })}

          {/* Center readout */}
          <text
            x={CX}
            y={CY - 6}
            textAnchor="middle"
            dominantBaseline="central"
            fill="#ffffff"
            fontSize="16"
            fontWeight="700"
            className="tabular-nums"
          >
            {formatValue(activeValue, unit)}
          </text>
          <text
            x={CX}
            y={CY + 13}
            textAnchor="middle"
            dominantBaseline="central"
            fill="rgba(255,255,255,0.48)"
            fontSize="9.5"
            fontWeight="500"
          >
            {activeHour !== null ? `${String(activeHour).padStart(2, '0')}h` : unit === 'streams' ? 'total plays' : 'total time'}
          </text>
        </svg>
      </div>

      {/* Footer note */}
      <div className="flex items-center justify-between text-[10.5px] text-zinc-500 mt-1 px-1">
        <span>{activeLabel}</span>
        <span>24h local clock</span>
      </div>
    </div>
  );
});

ListeningClockSvg.displayName = 'ListeningClockSvg';
