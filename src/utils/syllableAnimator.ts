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

export function attachSyllableTimeline(
  container: HTMLElement,
  options: {
    isPlaying: boolean;
    isLinePast: boolean;
    getBaseClock: () => { baseTimeMs: number; basePerfMs: number };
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

  const applyAtTime = (nowPerf: number) => {
    const { baseTimeMs, basePerfMs } = options.getBaseClock();
    const currentMs = interpolatePlaybackTimeMs(
      baseTimeMs,
      basePerfMs,
      nowPerf,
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
  };

  // Immediate synchronous pass so initial state is exact even when paused
  applyAtTime(performance.now());

  if (!options.isPlaying || options.isLinePast) {
    return () => {};
  }

  let rafId = 0;
  let disposed = false;

  const tick = (nowPerf: number) => {
    if (disposed || isAppHidden()) {
      rafId = 0;
      return;
    }
    applyAtTime(nowPerf);
    rafId = requestAnimationFrame(tick);
  };

  const startLoop = () => {
    if (disposed || rafId || isAppHidden()) return;
    rafId = requestAnimationFrame(tick);
  };

  const stopLoop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  startLoop();
  const unsubVis = subscribeAppVisibility((hidden) => {
    if (hidden) {
      stopLoop();
    } else {
      applyAtTime(performance.now());
      startLoop();
    }
  });

  return () => {
    disposed = true;
    stopLoop();
    unsubVis();
  };
}
