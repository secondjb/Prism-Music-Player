import React, { useState, useRef, useCallback, useEffect } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { isAppHidden, subscribeAppVisibility } from '../utils/windowVisibility';

interface AudioSliderProps {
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
  subscribeToCurrentTime?: boolean;
}

export const AudioSlider: React.FC<AudioSliderProps> = ({
  value,
  min = 0,
  max = 100,
  step: _step = 0.01,
  onChange,
  onChangeCommitted,
  formatTooltip,
  className = '',
  size = 'md',
  title,
  subscribeToCurrentTime = false,
}) => {
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const tooltipTextRef = useRef<HTMLSpanElement>(null);
  const activeBarRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);

  const isDraggingRef = useRef<boolean>(false);
  const hoverValRef = useRef<number | null>(null);
  const tooltipXRef = useRef<number>(0);
  const containerWidthRef = useRef<number>(200);
  const pendingValRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const paddingX = size === 'sm' ? 8 : size === 'lg' ? 12 : 10;
  const effectiveVal = isDragging && hoverValRef.current !== null ? hoverValRef.current : value;
  const propRatio = Math.max(0, Math.min(1, (effectiveVal - min) / (max - min || 1)));

  const latestRatioRef = useRef<number>(
    subscribeToCurrentTime
      ? Math.max(0, Math.min(1, ((usePlayerStore.getState().currentTime || 0) - min) / (max - min || 1)))
      : propRatio
  );
  if (!subscribeToCurrentTime || isDragging) {
    latestRatioRef.current = propRatio;
  }
  const renderRatio = latestRatioRef.current;

  const applyVisualRatio = useCallback(
    (r: number) => {
      const clamped = Math.max(0, Math.min(1, r));
      latestRatioRef.current = clamped;
      if (activeBarRef.current) {
        activeBarRef.current.style.transform = `scaleX(${clamped})`;
      }
      if (thumbRef.current) {
        const trackWidth = Math.max(1, containerWidthRef.current - 2 * paddingX);
        thumbRef.current.style.transform = `translate3d(${clamped * trackWidth}px, 0, 0)`;
      }
    },
    [paddingX]
  );

  // Cache container clientWidth via ResizeObserver to avoid layout reads during render
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = (w: number) => {
      if (w > 0 && w !== containerWidthRef.current) {
        containerWidthRef.current = w;
        applyVisualRatio(latestRatioRef.current);
      }
    };

    updateWidth(el.clientWidth);

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          updateWidth(entry.contentRect.width);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [applyVisualRatio]);

  // Smooth ~5 Hz (200ms) direct-DOM progress updates when subscribeToCurrentTime is enabled,
  // avoiding both 1 Hz stepping and 239 Hz CSS transitions.
  useEffect(() => {
    if (!subscribeToCurrentTime) return;

    let timerId: number | null = null;
    let lastSyncVal = usePlayerStore.getState().currentTime || 0;
    let lastSyncPerf = performance.now();

    const syncFromStore = () => {
      if (isDraggingRef.current) return;
      const state = usePlayerStore.getState();
      const baseVal = state.currentTime || 0;
      const elapsedSec = state.isPlaying ? (performance.now() - lastSyncPerf) / 1000 : 0;
      const val = state.isPlaying ? Math.min(max, Math.max(min, lastSyncVal + elapsedSec)) : baseVal;
      applyVisualRatio((val - min) / (max - min || 1));
    };

    const startOrStopTimer = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
      if (!isAppHidden() && usePlayerStore.getState().isPlaying) {
        timerId = window.setInterval(syncFromStore, 200);
      }
    };

    const unsubStore = usePlayerStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime || state.isPlaying !== prev.isPlaying) {
        lastSyncVal = state.currentTime || 0;
        lastSyncPerf = performance.now();
        syncFromStore();
      }
      if (state.isPlaying !== prev.isPlaying) {
        startOrStopTimer();
      }
    });

    syncFromStore();
    startOrStopTimer();
    const unsubVis = subscribeAppVisibility(startOrStopTimer);

    return () => {
      if (timerId !== null) window.clearInterval(timerId);
      unsubStore();
      unsubVis();
    };
  }, [subscribeToCurrentTime, min, max, applyVisualRatio]);

  const formatDisplay = useCallback(
    (val: number) => {
      if (formatTooltip) return formatTooltip(val);
      return `${Math.round(((val - min) / (max - min || 1)) * 100)}%`;
    },
    [formatTooltip, min, max]
  );

  const syncTooltipFromPointer = useCallback(
    (clientX: number): { clampedVal: number; ratio: number; availableWidth: number } | null => {
      if (!containerRef.current) return null;
      const rect = containerRef.current.getBoundingClientRect();
      containerWidthRef.current = rect.width;
      const clickX = clientX - rect.left - paddingX;
      const availableWidth = Math.max(1, rect.width - 2 * paddingX);
      const ratio = Math.max(0, Math.min(1, clickX / availableWidth));
      const rawVal = min + ratio * (max - min);
      const clampedVal = Math.max(min, Math.min(max, rawVal));

      const rawCursorX = clientX - rect.left;
      const clampedCursorX = Math.max(0, Math.min(rect.width, rawCursorX));

      hoverValRef.current = clampedVal;
      tooltipXRef.current = clampedCursorX;

      if (tooltipRef.current) {
        tooltipRef.current.style.left = `${clampedCursorX}px`;
      }
      if (tooltipTextRef.current) {
        tooltipTextRef.current.textContent = formatDisplay(clampedVal);
      }

      return { clampedVal, ratio, availableWidth };
    },
    [min, max, paddingX, formatDisplay]
  );

  const updateFromPointer = useCallback(
    (clientX: number, isCommit = false) => {
      const metrics = syncTooltipFromPointer(clientX);
      if (!metrics) return;
      const { clampedVal, ratio, availableWidth } = metrics;

      latestRatioRef.current = ratio;
      if (activeBarRef.current) {
        activeBarRef.current.style.transform = `scaleX(${ratio})`;
      }
      if (thumbRef.current) {
        thumbRef.current.style.transform = `translate3d(${ratio * availableWidth}px, 0, 0)`;
      }

      // 2. React state & onChange throttling to requestAnimationFrame (prevents React frame flooding)
      if (isCommit) {
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        pendingValRef.current = null;
        hoverValRef.current = null;
        setIsDragging(false);
        isDraggingRef.current = false;
        onChange(clampedVal);
        if (onChangeCommitted) {
          onChangeCommitted(clampedVal);
        }
      } else {
        pendingValRef.current = clampedVal;
        if (rafIdRef.current === null) {
          rafIdRef.current = requestAnimationFrame(() => {
            rafIdRef.current = null;
            if (pendingValRef.current !== null) {
              onChange(pendingValRef.current);
            }
          });
        }
      }
    },
    [syncTooltipFromPointer, onChange, onChangeCommitted]
  );

  const handleMouseEnter = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      syncTooltipFromPointer(e.clientX);
      setIsHovered(true);
    },
    [syncTooltipFromPointer]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      // Global mouse move handles active dragging
      if (isDraggingRef.current) return;
      syncTooltipFromPointer(e.clientX);
    },
    [syncTooltipFromPointer]
  );

  const handleMouseLeave = useCallback(() => {
    setIsHovered(false);
    if (!isDraggingRef.current) hoverValRef.current = null;
  }, []);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      setIsDragging(true);
      isDraggingRef.current = true;
      updateFromPointer(e.clientX, false);
    },
    [updateFromPointer]
  );

  const handleMouseUp = useCallback(
    (e: MouseEvent) => {
      if (isDraggingRef.current) {
        updateFromPointer(e.clientX, true);
      }
    },
    [updateFromPointer]
  );

  const handleGlobalMouseMove = useCallback(
    (e: MouseEvent) => {
      if (isDraggingRef.current) {
        updateFromPointer(e.clientX, false);
      }
    },
    [updateFromPointer]
  );

  useEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', handleGlobalMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleGlobalMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      };
    }
  }, [isDragging, handleGlobalMouseMove, handleMouseUp]);

  const displayTooltipVal =
    (isDragging || isHovered) && hoverValRef.current !== null
      ? hoverValRef.current
      : subscribeToCurrentTime
      ? usePlayerStore.getState().currentTime
      : value;
  const initialTooltipText = formatDisplay(displayTooltipVal);

  const trackHeightClass = size === 'sm' ? 'h-[3.5px]' : size === 'lg' ? 'h-[5px]' : 'h-[4px]';
  const containerHeightClass = size === 'sm' ? 'h-5' : size === 'lg' ? 'h-8' : 'h-6';
  const haloSizeClass = size === 'sm' ? 'w-4 h-4 -ml-2 -mt-2' : size === 'lg' ? 'w-6 h-6 -ml-3 -mt-3' : 'w-5 h-5 -ml-2.5 -mt-2.5';
  const thumbSizeClass = size === 'sm' ? 'w-2.5 h-2.5 -ml-[5px] -mt-[5px]' : size === 'lg' ? 'w-3.5 h-3.5 -ml-[7px] -mt-[7px]' : 'w-3 h-3 -ml-1.5 -mt-1.5';

  return (
    <div
      ref={containerRef}
      onMouseEnter={handleMouseEnter}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onMouseDown={handleMouseDown}
      className={`relative flex items-center group cursor-pointer select-none ${containerHeightClass} ${className}`}
      title={title}
    >
      {/* Floating Hover/Drag Tooltip - Zero Latency Hardware/DOM Sync */}
      {(isHovered || isDragging) && (
        <div
          ref={tooltipRef}
          style={{
            left: `${tooltipXRef.current}px`,
            backgroundColor: 'var(--color-stop-1, #6366f1)',
          }}
          className="absolute -top-7 transform -translate-x-1/2 px-2 py-0.5 rounded-md text-[10px] font-mono font-bold text-white shadow-lg pointer-events-none z-30 whitespace-nowrap"
        >
          <span ref={tooltipTextRef}>{initialTooltipText}</span>
        </div>
      )}

      {/* Material 3 Capsule Inactive Background Track with Horizontal Padding Margin */}
      <div
        className="w-full relative"
        style={{ paddingLeft: `${paddingX}px`, paddingRight: `${paddingX}px` }}
      >
        <div className={`w-full ${trackHeightClass} rounded-full bg-white/15 relative overflow-hidden`}>
          {/* Material 3 Active Capsule Fill with Dynamic Theme Gradient */}
          <div
            ref={activeBarRef}
            className="w-full h-full rounded-full"
            style={{
              transformOrigin: 'left center',
              transform: `scaleX(${renderRatio})`,
              background: 'linear-gradient(to right, var(--color-stop-1, #6366f1), var(--color-stop-2, #818cf8))',
            }}
          />
        </div>
      </div>

      {/* Material 3 Leading Thumb Indicator with Frosted Glow Halo */}
      <div
        ref={thumbRef}
        className="absolute top-1/2 pointer-events-none z-10"
        style={{
          left: `${paddingX}px`,
          transform: `translate3d(${renderRatio * Math.max(1, containerWidthRef.current - 2 * paddingX)}px, 0, 0)`,
        }}
      >
        {/* Soft Theme Glow Halo */}
        <div
          className={`absolute top-0 left-0 rounded-full transition-transform duration-100 ${haloSizeClass} ${
            isHovered || isDragging ? 'scale-125 opacity-100' : 'opacity-85'
          }`}
          style={{
            backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
          }}
        />
        {/* Solid Center Thumb */}
        <div
          className={`absolute top-0 left-0 rounded-full bg-white shadow-md transition-transform duration-100 ${thumbSizeClass} ${
            isHovered || isDragging ? 'scale-110' : ''
          }`}
        />
      </div>
    </div>
  );
};
