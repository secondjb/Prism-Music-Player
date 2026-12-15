import { isAppHidden, subscribeAppVisibility } from './windowVisibility';

export type SyllableVisualState = 'idle' | 'active' | 'past';

export interface SyllableTarget {
  el: HTMLElement;
  startMs: number;
  endMs: number;
  state: SyllableVisualState | '';
}

export interface SyllableAnimationMetrics {
  liftPx: number;
  scale: number;
  hasLosslessGlow: boolean;
}

export function computeSyllableState(
  currentTimeMs: number,
  startMs: number,
  endMs: number,
  isLinePast: boolean
): SyllableVisualState {
  if (isLinePast) return 'past';
  if (currentTimeMs < 0) return 'idle';
  if (currentTimeMs >= endMs) return 'past';
  if (currentTimeMs >= startMs) return 'active';
  return 'idle';
}

export function interpolatePlaybackTimeMs(
  baseTimeMs: number,
  basePerfMs: number,
  nowPerfMs: number,
  isPlaying: boolean
): number {
  if (!isPlaying) return baseTimeMs;
  const elapsed = Math.max(0, nowPerfMs - basePerfMs);
  return baseTimeMs + elapsed;
}

export function getSyllableAnimationMetrics(style: string): SyllableAnimationMetrics {
  switch (style) {
    case 'karaoke_pulse':
      return { liftPx: -4, scale: 1.15, hasLosslessGlow: false };
    case 'card_pop':
    case 'apple_zoom':
      return { liftPx: -3.5, scale: 1.12, hasLosslessGlow: false };
    case 'apple_fluid':
      return { liftPx: -2.5, scale: 1.09, hasLosslessGlow: false };
    case 'lossless_glow':
      return { liftPx: -2.5, scale: 1.09, hasLosslessGlow: true };
    case 'kinetic_slide':
      return { liftPx: -2, scale: 1.07, hasLosslessGlow: false };
    case 'cinematic_blur':
      return { liftPx: -1.5, scale: 1.05, hasLosslessGlow: false };
    case 'minimal_wave':
    default:
      return { liftPx: 0, scale: 1.02, hasLosslessGlow: false };
  }
}

export function computeNextSyllableTransitionMs(
  currentTimeMs: number,
  targets: ReadonlyArray<{ startMs: number; endMs: number }>
): number | null {
  let nextTs = Infinity;
  for (let i = 0; i < targets.length; i++) {
    const { startMs, endMs } = targets[i];
    if (startMs > currentTimeMs && startMs < nextTs) {
      nextTs = startMs;
    }
    if (endMs > currentTimeMs && endMs < nextTs) {
      nextTs = endMs;
    }
  }
  if (!Number.isFinite(nextTs)) return null;
  return Math.max(0, nextTs - currentTimeMs);
}

export function attachSyllableTimeline(
  container: HTMLElement,
  options: {
    isPlaying: boolean;
    isLinePast: boolean;
    getBaseClock: () => { baseTimeMs: number; basePerfMs: number };
    subscribeClockChange?: (cb: () => void) => () => void;
  }
): () => void {
  const nodes = container.querySelectorAll<HTMLElement>('[data-syl-start][data-syl-end]');
  const targets: SyllableTarget[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const startMs = Number(el.dataset.sylStart);
    const endMs = Number(el.dataset.sylEnd);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
      targets.push({
        el,
        startMs,
        endMs,
        state: (el.dataset.sylState as SyllableVisualState | undefined) ?? '',
      });
    }
  }

  if (targets.length === 0) {
    return () => {};
  }

  let timerId: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearTimer = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const applyAndSchedule = () => {
    if (disposed) return;
    clearTimer();

    const { baseTimeMs, basePerfMs } = options.getBaseClock();
    const currentMs = interpolatePlaybackTimeMs(
      baseTimeMs,
      basePerfMs,
      performance.now(),
      options.isPlaying
    );

    for (let i = 0; i < targets.length; i++) {
      const item = targets[i];
      const nextState = computeSyllableState(
        currentMs,
        item.startMs,
        item.endMs,
        options.isLinePast
      );
      if (nextState !== item.state) {
        item.state = nextState;
        item.el.dataset.sylState = nextState;
      }
    }

    if (!options.isPlaying || options.isLinePast || isAppHidden()) {
      return;
    }

    const delayMs = computeNextSyllableTransitionMs(currentMs, targets);
    if (delayMs !== null) {
      timerId = setTimeout(applyAndSchedule, Math.max(4, Math.ceil(delayMs)));
    }
  };

  // Immediate synchronous pass so initial state is exact even when paused
  applyAndSchedule();

  if (options.isLinePast) {
    return () => {
      disposed = true;
      clearTimer();
    };
  }

  const unsubClock = options.subscribeClockChange
    ? options.subscribeClockChange(applyAndSchedule)
    : () => {};

  const unsubVis = options.isPlaying
    ? subscribeAppVisibility((hidden) => {
        if (hidden) {
          clearTimer();
        } else {
          applyAndSchedule();
        }
      })
    : () => {};

  return () => {
    disposed = true;
    clearTimer();
    unsubClock();
    unsubVis();
  };
}
