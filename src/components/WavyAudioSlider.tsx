import React, { useRef, useEffect, useState, useCallback, useMemo, useId } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { isAppHidden, subscribeAppVisibility } from '../utils/windowVisibility';

interface WavyAudioSliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (val: number) => void;
  onChangeCommitted?: (val: number) => void;
  formatTooltip?: (val: number) => string;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  title?: string;
  active?: boolean;
  /** When true, syncs playback position directly from usePlayerStore without React re-renders */
  subscribeToCurrentTime?: boolean;
}

function parseRgb(colorStr: string, fallback: [number, number, number] = [99, 102, 241]): [number, number, number] {
  try {
    const s = colorStr.trim();
    if (s.startsWith('#')) {
      let hex = s.slice(1);
      if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
      const n = parseInt(hex, 16);
      if (!isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    } else if (s.startsWith('rgb')) {
      const match = s.match(/\(([^)]+)\)/);
      if (match) {
        const parts = match[1].split(/[\s,]+/).map(Number).filter((n) => !isNaN(n));
        if (parts.length >= 3) return [parts[0], parts[1], parts[2]];
      }
    }
  } catch {
    // ignore
  }
  return fallback;
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  const s = max === 0 ? 0 : d / max;
  const v = max;
  if (max !== min) {
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h * 360, s, v];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor((h / 60) % 6);
  const f = h / 60 - Math.floor(h / 60);
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r = 0, g = 0, b = 0;
  switch (i) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function shiftTonalRgba(rgb: [number, number, number], lightnessDelta: number, saturationScale: number = 1.0, alpha: number = 1.0): string {
  const [h, s, v] = rgbToHsv(rgb[0], rgb[1], rgb[2]);
  const newS = Math.max(0.15, Math.min(1.0, s * saturationScale));
  const newV = Math.max(0.15, Math.min(1.0, v + lightnessDelta));
  const [outR, outG, outB] = hsvToRgb(h, newS, newV);
  return `rgba(${outR}, ${outG}, ${outB}, ${alpha.toFixed(3)})`;
}

function computeThemePalette() {
  let rawColor1 = '';
  let rawColor2 = '';
  if (typeof document !== 'undefined') {
    rawColor1 = document.documentElement.style.getPropertyValue('--color-stop-1')?.trim() || '';
    rawColor2 = document.documentElement.style.getPropertyValue('--color-stop-2')?.trim() || '';
    if (!rawColor1 || !rawColor2) {
      try {
        const rootStyle = getComputedStyle(document.documentElement);
        rawColor1 = rawColor1 || rootStyle.getPropertyValue('--color-stop-1').trim();
        rawColor2 = rawColor2 || rootStyle.getPropertyValue('--color-stop-2').trim();
      } catch {
        // fallback
      }
    }
  }
  if (!rawColor1 || rawColor1.startsWith('var(')) rawColor1 = '#6366f1';
  if (!rawColor2 || rawColor2.startsWith('var(')) rawColor2 = '#818cf8';

  const primaryRgb = parseRgb(rawColor1, [99, 102, 241]);
  const secondaryRgb = parseRgb(rawColor2, [129, 140, 248]);
  const tertiaryRgb = secondaryRgb;

  return {
    layer1Light: shiftTonalRgba(tertiaryRgb, +0.18, 0.85, 0.42),
    layer1Dark: shiftTonalRgba(tertiaryRgb, -0.15, 1.30, 0.30),
    layer2Dark: shiftTonalRgba(secondaryRgb, -0.16, 1.30, 0.68),
    layer2Light: shiftTonalRgba(secondaryRgb, +0.18, 0.85, 0.58),
    layer3Light: shiftTonalRgba(primaryRgb, +0.20, 0.90, 0.98),
    layer3Dark: shiftTonalRgba(primaryRgb, -0.14, 1.35, 0.90),
    thumbGlowColor: shiftTonalRgba(primaryRgb, -0.10, 1.25, 0.32),
    thumbSolidColor: shiftTonalRgba(primaryRgb, +0.15, 0.95, 1.0),
  };
}

function buildSeamlessWavePath(wavelength: number, amplitude: number, centerY: number): string {
  const step = 4;
  const parts: string[] = [];
  for (let x = 0; x <= wavelength; x += step) {
    const angle = (x / wavelength) * 2 * Math.PI;
    const waveHeight = (0.5 + 0.5 * Math.sin(angle)) * amplitude;
    const y = (centerY - waveHeight).toFixed(2);
    parts.push(x === 0 ? `M 0 ${y}` : `L ${x} ${y}`);
  }
  const endY = (centerY - 0.5 * amplitude).toFixed(2);
  parts.push(`L ${wavelength} ${endY}`);
  return parts.join(' ');
}

export const WavyAudioSlider: React.FC<WavyAudioSliderProps> = ({
  value,
  min = 0,
  max = 100,
  step: _step = 0.1,
  onChange,
  onChangeCommitted,
  formatTooltip,
  className = '',
  size = 'md',
  title,
  active = true,
  subscribeToCurrentTime = false,
}) => {
  const uid = useId().replace(/:/g, '');
  const containerRef = useRef<HTMLDivElement>(null);
  const progressClipRef = useRef<HTMLDivElement>(null);
  const baseBarRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const tooltipTextRef = useRef<HTMLSpanElement>(null);

  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [hoverVal, setHoverVal] = useState<number | null>(null);
  const [tooltipX, setTooltipX] = useState<number>(0);
  const [isHidden, setIsHidden] = useState(() => isAppHidden());
  const [palette, setPalette] = useState(() => computeThemePalette());

  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);

  const thumbRadius = size === 'sm' ? 5 : size === 'lg' ? 7 : 6;
  const paddingX = thumbRadius + 4;
  const trackThickness = size === 'lg' ? 4.5 : size === 'sm' ? 3.5 : 4;
  const containerHeight = size === 'lg' ? 32 : size === 'sm' ? 20 : 24;
  const centerY = containerHeight / 2;

  const isDraggingRef = useRef(isDragging);
  isDraggingRef.current = isDragging;
  const hoverValRef = useRef(hoverVal);
  hoverValRef.current = hoverVal;
  const minRef = useRef(min);
  minRef.current = min;
  const maxRef = useRef(max);
  maxRef.current = max;

  // Apply progress geometry directly to DOM nodes (zero React re-renders on ticks)
  const applyProgressDom = useCallback(
    (val: number) => {
      const cMin = minRef.current || 0;
      const cMax = maxRef.current || 1;
      const pct = Math.max(0, Math.min(1, (val - cMin) / (cMax - cMin || 1)));
      const pctStr = `${(pct * 100).toFixed(3)}%`;

      if (progressClipRef.current) {
        progressClipRef.current.style.width = pctStr;
      }
      if (baseBarRef.current) {
        baseBarRef.current.style.width = pctStr;
      }
      if (thumbRef.current) {
        thumbRef.current.style.left = pctStr;
        thumbRef.current.style.opacity = pct > 0.001 ? '1' : '0';
      }
    },
    []
  );

  useEffect(() => {
    if (!isDraggingRef.current) {
      applyProgressDom(value);
    }
  }, [value, min, max, applyProgressDom]);

  useEffect(() => {
    if (!subscribeToCurrentTime) return;
    applyProgressDom(usePlayerStore.getState().currentTime);
    let lastSec = -1;
    const unsub = usePlayerStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime && !isDraggingRef.current) {
        // Update clip at 1 Hz during playback for minimal GPU/DOM churn
        const sec = Math.floor(state.currentTime);
        if (sec !== lastSec || Math.abs(state.currentTime - prev.currentTime) > 1.2) {
          lastSec = sec;
          applyProgressDom(state.currentTime);
        }
      }
    });
    return unsub;
  }, [subscribeToCurrentTime, applyProgressDom]);

  useEffect(() => {
    return subscribeAppVisibility((hidden) => setIsHidden(hidden));
  }, []);

  useEffect(() => {
    const refreshPalette = () => setPalette(computeThemePalette());
    refreshPalette();
    window.addEventListener('prism-theme-colors-updated', refreshPalette);
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes' && m.attributeName === 'style') {
          refreshPalette();
          break;
        }
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style'],
    });
    return () => {
      window.removeEventListener('prism-theme-colors-updated', refreshPalette);
      observer.disconnect();
    };
  }, [currentTrackId]);

  const formatDisplay = useCallback(
    (val: number) => {
      if (formatTooltip) return formatTooltip(val);
      return `${Math.round(((val - min) / (max - min || 1)) * 100)}%`;
    },
    [formatTooltip, min, max]
  );

  const updateFromPointer = useCallback(
    (clientX: number, isCommit = false) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const clickX = clientX - rect.left - paddingX;
      const availableWidth = Math.max(1, rect.width - 2 * paddingX);
      const ratio = Math.max(0, Math.min(1, clickX / availableWidth));

      const rawVal = min + ratio * (max - min);
      const clampedVal = Math.max(min, Math.min(max, rawVal));

      const rawCursorX = clientX - rect.left;
      const clampedCursorX = Math.max(0, Math.min(rect.width, rawCursorX));

      if (tooltipRef.current) {
        tooltipRef.current.style.left = `${clampedCursorX}px`;
      }
      if (tooltipTextRef.current) {
        tooltipTextRef.current.textContent = formatDisplay(clampedVal);
      }

      applyProgressDom(clampedVal);
      setHoverVal(clampedVal);
      setTooltipX(clampedCursorX);
      onChange(clampedVal);

      if (isCommit && onChangeCommitted) {
        onChangeCommitted(clampedVal);
      }
    },
    [min, max, paddingX, formatDisplay, applyProgressDom, onChange, onChangeCommitted]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const clickX = e.clientX - rect.left - paddingX;
      const availableWidth = Math.max(1, rect.width - 2 * paddingX);
      const ratio = Math.max(0, Math.min(1, clickX / availableWidth));
      const rawVal = min + ratio * (max - min);
      const clampedVal = Math.max(min, Math.min(max, rawVal));

      const rawCursorX = e.clientX - rect.left;
      const clampedCursorX = Math.max(0, Math.min(rect.width, rawCursorX));

      if (tooltipRef.current) {
        tooltipRef.current.style.left = `${clampedCursorX}px`;
      }
      if (tooltipTextRef.current) {
        tooltipTextRef.current.textContent = formatDisplay(clampedVal);
      }

      setHoverVal(clampedVal);
      setTooltipX(clampedCursorX);

      if (isDragging) {
        applyProgressDom(clampedVal);
        onChange(clampedVal);
      }
    },
    [min, max, paddingX, isDragging, formatDisplay, applyProgressDom, onChange]
  );

  const handleMouseLeave = useCallback(() => {
    setIsHovered(false);
    if (!isDragging) setHoverVal(null);
  }, [isDragging]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      setIsDragging(true);
      updateFromPointer(e.clientX, false);
    },
    [updateFromPointer]
  );

  const handleMouseUp = useCallback(
    (e: MouseEvent) => {
      if (isDragging) {
        setIsDragging(false);
        updateFromPointer(e.clientX, true);
      }
    },
    [isDragging, updateFromPointer]
  );

  const handleGlobalMouseMove = useCallback(
    (e: MouseEvent) => {
      if (isDragging) {
        updateFromPointer(e.clientX, false);
      }
    },
    [isDragging, updateFromPointer]
  );

  useEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', handleGlobalMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleGlobalMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [isDragging, handleGlobalMouseMove, handleMouseUp]);

  const waveSpecs = useMemo(() => {
    const amps =
      size === 'lg'
        ? [12.0, 9.0, 6.5]
        : size === 'sm'
        ? [6.5, 4.8, 3.5]
        : [9.5, 7.0, 5.0];
    const strokes = size === 'sm' ? [1.0, 1.2, 1.6] : [1.2, 1.5, 2.0];
    return [
      {
        wavelength: 160,
        path: buildSeamlessWavePath(160, amps[0], centerY),
        strokeWidth: strokes[0],
        anim: 'prismWaveSlide160 2.4s steps(36, end) infinite',
      },
      {
        wavelength: 125,
        path: buildSeamlessWavePath(125, amps[1], centerY),
        strokeWidth: strokes[1],
        anim: 'prismWaveSlide125 1.8s steps(27, end) infinite',
      },
      {
        wavelength: 95,
        path: buildSeamlessWavePath(95, amps[2], centerY),
        strokeWidth: strokes[2],
        anim: 'prismWaveSlide95 1.3s steps(20, end) infinite',
      },
    ];
  }, [size, centerY]);

  const shouldAnimate = active && isPlaying && !isDragging && !isHidden;
  const playState = shouldAnimate ? 'running' : 'paused';

  const displayTooltipVal =
    isDragging && hoverVal !== null ? hoverVal : isHovered && hoverVal !== null ? hoverVal : value;
  const initialTooltipText = formatDisplay(displayTooltipVal);
  const containerHeightClass = size === 'sm' ? 'h-5' : size === 'lg' ? 'h-8' : 'h-6';

  const waveColors = [
    [palette.layer1Light, palette.layer1Dark],
    [palette.layer2Dark, palette.layer2Light],
    [palette.layer3Light, palette.layer3Dark],
  ];

  return (
    <div
      ref={containerRef}
      onMouseEnter={() => setIsHovered(true)}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onMouseDown={handleMouseDown}
      className={`relative flex items-center group cursor-pointer select-none ${containerHeightClass} ${className}`}
      title={title}
    >
      {(isHovered || isDragging) && (
        <div
          ref={tooltipRef}
          style={{
            left: `${tooltipX}px`,
            backgroundColor: 'var(--color-stop-1, #6366f1)',
          }}
          className="absolute -top-7 transform -translate-x-1/2 px-2 py-0.5 rounded-md text-[10px] font-mono font-bold text-white shadow-lg pointer-events-none z-30 whitespace-nowrap"
        >
          <span ref={tooltipTextRef}>{initialTooltipText}</span>
        </div>
      )}

      {/* Track bounds inset by paddingX so thumb never clips */}
      <div
        className="relative w-full h-full flex items-center"
        style={{ marginLeft: `${paddingX}px`, marginRight: `${paddingX}px`, contain: 'layout style' }}
      >
        {/* 1. Inactive background track */}
        <div
          className="absolute left-0 right-0 rounded-full pointer-events-none"
          style={{
            height: `${trackThickness}px`,
            backgroundColor: 'rgba(255, 255, 255, 0.14)',
          }}
        />

        {/* 2. Clipped 15 FPS stepped SVG waves with tapered edge mask (starts & ends at 0) */}
        <div
          ref={progressClipRef}
          className="absolute left-0 top-0 bottom-0 overflow-hidden pointer-events-none"
          style={{
            width: '0%',
            maskImage: 'linear-gradient(to right, transparent 0px, black 28px, black calc(100% - 28px), transparent 100%)',
            WebkitMaskImage: 'linear-gradient(to right, transparent 0px, black 28px, black calc(100% - 28px), transparent 100%)',
            opacity: isDragging ? 0.25 : 1,
          }}
        >
          {waveSpecs.map((wave, idx) => {
            const patId = `prism-wave-pat-${uid}-${idx}`;
            const gradId = `prism-wave-grad-${uid}-${idx}`;
            return (
              <svg
                key={wave.wavelength}
                height={containerHeight}
                className="absolute left-0 top-0 block"
                style={{
                  width: `calc(100% + ${wave.wavelength}px)`,
                  height: `${containerHeight}px`,
                  animation: wave.anim,
                  animationPlayState: playState,
                  willChange: shouldAnimate ? 'transform' : 'auto',
                }}
              >
                <defs>
                  <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor={waveColors[idx][0]} />
                    <stop offset="100%" stopColor={waveColors[idx][1]} />
                  </linearGradient>
                  <pattern
                    id={patId}
                    width={wave.wavelength}
                    height={containerHeight}
                    patternUnits="userSpaceOnUse"
                  >
                    <path
                      d={wave.path}
                      fill="none"
                      stroke={`url(#${gradId})`}
                      strokeWidth={wave.strokeWidth}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </pattern>
                </defs>
                <rect width="100%" height={containerHeight} fill={`url(#${patId})`} />
              </svg>
            );
          })}
        </div>

        {/* 3. Crisp Baseline Bar */}
        <div
          ref={baseBarRef}
          className="absolute left-0 rounded-full pointer-events-none"
          style={{
            width: '0%',
            height: `${trackThickness}px`,
            background: `linear-gradient(to right, ${palette.layer3Light}, ${palette.layer3Dark})`,
          }}
        />

        {/* 4. Leading Thumb Indicator */}
        <div
          ref={thumbRef}
          className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full pointer-events-none"
          style={{
            left: '0%',
            opacity: 0,
            width: `${thumbRadius * 2}px`,
            height: `${thumbRadius * 2}px`,
            backgroundColor: palette.thumbSolidColor,
            boxShadow: `0 0 0 3.5px ${palette.thumbGlowColor}`,
          }}
        />
      </div>
    </div>
  );
};
