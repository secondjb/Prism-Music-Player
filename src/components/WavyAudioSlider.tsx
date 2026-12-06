import React, { useRef, useEffect, useState, useCallback, useMemo, useId } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { isAppHidden, subscribeAppVisibility } from '../utils/windowVisibility';
import { buildWaveTilePath } from '../utils/wavySliderPath';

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

interface ThemePalette {
  layer1Light: string;
  layer1Dark: string;
  layer2Dark: string;
  layer2Light: string;
  layer3Light: string;
  layer3Dark: string;
  thumbGlowColor: string;
  thumbSolidColor: string;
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

function shiftTonalRgba(rgb: [number, number, number], lightnessDelta: number, saturationScale = 1.0, alpha = 1.0): string {
  const [h, s, v] = rgbToHsv(rgb[0], rgb[1], rgb[2]);
  const newS = Math.max(0.15, Math.min(1.0, s * saturationScale));
  const newV = Math.max(0.15, Math.min(1.0, v + lightnessDelta));
  const [outR, outG, outB] = hsvToRgb(h, newS, newV);
  return `rgba(${outR}, ${outG}, ${outB}, ${alpha.toFixed(3)})`;
}

function computeThemePalette(): ThemePalette {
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
  const clipId = `wavy-clip-${uid}`;
  const grad1Id = `wavy-g1-${uid}`;
  const grad2Id = `wavy-g2-${uid}`;
  const grad3Id = `wavy-g3-${uid}`;

  const containerRef = useRef<HTMLDivElement>(null);
  const clipRectRef = useRef<SVGRectElement>(null);
  const baseLineRef = useRef<SVGLineElement>(null);
  const thumbGroupRef = useRef<SVGGElement>(null);
  const wave1Ref = useRef<SVGGElement>(null);
  const wave2Ref = useRef<SVGGElement>(null);
  const wave3Ref = useRef<SVGGElement>(null);
  const animsRef = useRef<Animation[]>([]);

  const tooltipRef = useRef<HTMLDivElement>(null);
  const tooltipTextRef = useRef<HTMLSpanElement>(null);

  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [hoverVal, setHoverVal] = useState<number | null>(null);
  const [tooltipX, setTooltipX] = useState<number>(0);
  const [dims, setDims] = useState<{ width: number; height: number }>({ width: 300, height: 24 });
  const [palette, setPalette] = useState<ThemePalette>(() => computeThemePalette());
  const [isHidden, setIsHidden] = useState(() => isAppHidden());

  const isPlaying = usePlayerStore((s) => s.isPlaying);

  const { baseAmp1, baseAmp2, baseAmp3, trackThickness, thumbRadius } = useMemo(() => {
    if (size === 'lg') {
      return { baseAmp1: 12.0, baseAmp2: 9.0, baseAmp3: 6.5, trackThickness: 4.5, thumbRadius: 7.0 };
    }
    if (size === 'sm') {
      return { baseAmp1: 6.5, baseAmp2: 4.8, baseAmp3: 3.5, trackThickness: 3.5, thumbRadius: 5.0 };
    }
    return { baseAmp1: 9.5, baseAmp2: 7.0, baseAmp3: 5.0, trackThickness: 4.0, thumbRadius: 6.0 };
  }, [size]);

  const paddingX = thumbRadius + 4;
  const centerY = dims.height / 2;
  const activeTrackWidth = Math.max(1, dims.width - 2 * paddingX);

  const dimsRef = useRef(dims);
  dimsRef.current = dims;
  const minRef = useRef(min);
  minRef.current = min;
  const maxRef = useRef(max);
  maxRef.current = max;
  const paddingXRef = useRef(paddingX);
  paddingXRef.current = paddingX;
  const isDraggingRef = useRef(isDragging);
  isDraggingRef.current = isDragging;
  const hoverValRef = useRef(hoverVal);
  hoverValRef.current = hoverVal;

  // Imperative DOM position sync (zero React re-renders, zero rAF)
  const applyProgressPosition = useCallback((val: number) => {
    const cMin = minRef.current || 0;
    const cMax = maxRef.current || 1;
    const percent = Math.max(0, Math.min(1, (val - cMin) / (cMax - cMin || 1)));
    const pX = paddingXRef.current;
    const trackW = Math.max(1, dimsRef.current.width - 2 * pX);
    const thumbX = pX + percent * trackW;

    if (clipRectRef.current) {
      clipRectRef.current.setAttribute('width', String(Math.max(0, thumbX - pX + trackThickness)));
    }
    if (baseLineRef.current) {
      baseLineRef.current.setAttribute('x2', String(thumbX));
    }
    if (thumbGroupRef.current) {
      thumbGroupRef.current.style.transform = `translate3d(${thumbX}px, 0, 0)`;
      thumbGroupRef.current.style.display = thumbX > pX ? '' : 'none';
    }
  }, [trackThickness]);

  useEffect(() => {
    if (!isDragging) {
      applyProgressPosition(value);
    }
  }, [value, dims, min, max, isDragging, applyProgressPosition]);

  useEffect(() => {
    if (!subscribeToCurrentTime) return;
    applyProgressPosition(usePlayerStore.getState().currentTime);
    const unsub = usePlayerStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime && !isDraggingRef.current) {
        applyProgressPosition(state.currentTime);
      }
    });
    return unsub;
  }, [subscribeToCurrentTime, applyProgressPosition]);

  // Measure container size via ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateSize = (w: number, h: number) => {
      const nextW = Math.max(1, Math.round(w));
      const nextH = Math.max(1, Math.round(h));
      setDims((prev) => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
    };
    updateSize(el.clientWidth || 300, el.clientHeight || 24);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect) {
          updateSize(entry.contentRect.width, entry.contentRect.height);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track app visibility to pause compositor animations when minimized
  useEffect(() => {
    return subscribeAppVisibility((hidden) => setIsHidden(hidden));
  }, []);

  // Refresh theme palette on theme updates
  useEffect(() => {
    const onThemeChange = () => setPalette(computeThemePalette());
    window.addEventListener('prism-theme-colors-updated', onThemeChange);
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes' && m.attributeName === 'style') {
          onThemeChange();
          break;
        }
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style'],
    });
    return () => {
      window.removeEventListener('prism-theme-colors-updated', onThemeChange);
      observer.disconnect();
    };
  }, []);

  // Precompute periodic wave tile paths once per size change
  const { path1, path2, path3 } = useMemo(() => {
    return {
      path1: buildWaveTilePath(160, baseAmp1, activeTrackWidth + 160, centerY),
      path2: buildWaveTilePath(125, baseAmp2, activeTrackWidth + 125, centerY),
      path3: buildWaveTilePath(95, baseAmp3, activeTrackWidth + 95, centerY),
    };
  }, [activeTrackWidth, baseAmp1, baseAmp2, baseAmp3, centerY]);

  // Attach compositor-driven Web Animations API (WAAPI) timelines once
  useEffect(() => {
    const specs: Array<{ el: SVGGElement | null; wavelength: number; duration: number }> = [
      { el: wave1Ref.current, wavelength: 160, duration: 2400 },
      { el: wave2Ref.current, wavelength: 125, duration: 1800 },
      { el: wave3Ref.current, wavelength: 95, duration: 1300 },
    ];
    const created: Animation[] = [];
    for (const { el, wavelength, duration } of specs) {
      if (el && typeof el.animate === 'function') {
        const anim = el.animate(
          [
            { transform: `translate3d(${-wavelength}px, 0, 0)` },
            { transform: 'translate3d(0px, 0, 0)' },
          ],
          { duration, iterations: Infinity, easing: 'linear' }
        );
        created.push(anim);
      }
    }
    animsRef.current = created;
    return () => {
      for (const anim of created) anim.cancel();
      animsRef.current = [];
    };
  }, []);

  // Pause/resume WAAPI animations cleanly on play/pause/drag/minimize
  useEffect(() => {
    const shouldAnimate = isPlaying && !isDragging && active && !isHidden;
    for (const anim of animsRef.current) {
      if (shouldAnimate) {
        if (anim.playState !== 'running') anim.play();
      } else {
        if (anim.playState === 'running') anim.pause();
      }
    }
  }, [isPlaying, isDragging, active, isHidden]);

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
      const availWidth = Math.max(1, rect.width - 2 * paddingX);
      const ratio = Math.max(0, Math.min(1, clickX / availWidth));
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

      applyProgressPosition(clampedVal);
      setHoverVal(clampedVal);
      setTooltipX(clampedCursorX);
      onChange(clampedVal);

      if (isCommit && onChangeCommitted) {
        onChangeCommitted(clampedVal);
      }
    },
    [min, max, paddingX, formatDisplay, onChange, onChangeCommitted, applyProgressPosition]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const clickX = e.clientX - rect.left - paddingX;
      const availWidth = Math.max(1, rect.width - 2 * paddingX);
      const ratio = Math.max(0, Math.min(1, clickX / availWidth));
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
        applyProgressPosition(clampedVal);
        onChange(clampedVal);
      }
    },
    [min, max, paddingX, isDragging, formatDisplay, onChange, applyProgressPosition]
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

  const displayTooltipVal =
    isDragging && hoverVal !== null ? hoverVal : isHovered && hoverVal !== null ? hoverVal : value;
  const initialTooltipText = formatDisplay(displayTooltipVal);
  const containerHeightClass = size === 'sm' ? 'h-5' : size === 'lg' ? 'h-8' : 'h-6';

  const initialPercent = Math.max(0, Math.min(1, (value - min) / (max - min || 1)));
  const initialThumbX = paddingX + initialPercent * activeTrackWidth;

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

      <svg
        width={dims.width}
        height={dims.height}
        className="w-full h-full block overflow-visible"
      >
        <defs>
          <clipPath id={clipId}>
            <rect
              ref={clipRectRef}
              x={paddingX - trackThickness}
              y={0}
              width={Math.max(0, initialThumbX - paddingX + trackThickness)}
              height={dims.height}
            />
          </clipPath>
          <linearGradient id={grad1Id} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={palette.layer1Light} />
            <stop offset="100%" stopColor={palette.layer1Dark} />
          </linearGradient>
          <linearGradient id={grad2Id} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={palette.layer2Dark} />
            <stop offset="100%" stopColor={palette.layer2Light} />
          </linearGradient>
          <linearGradient id={grad3Id} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={palette.layer3Light} />
            <stop offset="100%" stopColor={palette.layer3Dark} />
          </linearGradient>
        </defs>

        {/* 1. Inactive background track */}
        <line
          x1={paddingX}
          y1={centerY}
          x2={Math.max(paddingX, dims.width - paddingX)}
          y2={centerY}
          stroke="rgba(255, 255, 255, 0.14)"
          strokeWidth={trackThickness}
          strokeLinecap="round"
        />

        {/* 2. Clipped Active Waves & Baseline */}
        <g clipPath={`url(#${clipId})`}>
          <g transform={`translate(${paddingX}, 0)`}>
            <g
              ref={wave1Ref}
              style={{
                opacity: isDragging ? 0.35 : 1,
                willChange: active && isPlaying ? 'transform' : 'auto',
              }}
            >
              <path
                d={path1}
                fill="none"
                stroke={`url(#${grad1Id})`}
                strokeWidth={size === 'sm' ? 1.0 : 1.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
            <g
              ref={wave2Ref}
              style={{
                opacity: isDragging ? 0.35 : 1,
                willChange: active && isPlaying ? 'transform' : 'auto',
              }}
            >
              <path
                d={path2}
                fill="none"
                stroke={`url(#${grad2Id})`}
                strokeWidth={size === 'sm' ? 1.2 : 1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
            <g
              ref={wave3Ref}
              style={{
                opacity: isDragging ? 0.35 : 1,
                willChange: active && isPlaying ? 'transform' : 'auto',
              }}
            >
              <path
                d={path3}
                fill="none"
                stroke={`url(#${grad3Id})`}
                strokeWidth={size === 'sm' ? 1.6 : 2.0}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          </g>

          {/* 3. Crisp Baseline Bar */}
          <line
            ref={baseLineRef}
            x1={paddingX}
            y1={centerY}
            x2={initialThumbX}
            y2={centerY}
            stroke={`url(#${grad3Id})`}
            strokeWidth={trackThickness}
            strokeLinecap="round"
          />
        </g>

        {/* 4. Leading Thumb Indicator */}
        <g
          ref={thumbGroupRef}
          style={{
            transform: `translate3d(${initialThumbX}px, 0, 0)`,
            display: initialThumbX > paddingX ? '' : 'none',
          }}
        >
          <circle cx={0} cy={centerY} r={thumbRadius + 3.5} fill={palette.thumbGlowColor} />
          <circle cx={0} cy={centerY} r={thumbRadius} fill={palette.thumbSolidColor} />
        </g>
      </svg>
    </div>
  );
};
