const TARGET_FRAME_MS = 1000 / 30;

export function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

/**
 * Smoothly scrolls `el.scrollTop` to `targetTop` at 30 FPS instead of native
 * `behavior: 'smooth'` (which runs at 240 FPS on 240 Hz displays and drives
 * excessive DWM compositing). Returns a cancel function.
 */
export function smoothScrollTo30Fps(
  el: HTMLElement,
  targetTop: number,
  durationMs: number = 260
): () => void {
  const startTop = el.scrollTop;
  const delta = targetTop - startTop;
  if (Math.abs(delta) < 1 || durationMs <= 0) {
    el.scrollTop = targetTop;
    return () => {};
  }

  let rafId = 0;
  let cancelled = false;
  const startPerf = performance.now();
  let lastStepPerf = startPerf;

  const step = (now: number) => {
    if (cancelled) return;
    const elapsed = now - startPerf;
    if (elapsed >= durationMs) {
      el.scrollTop = targetTop;
      rafId = 0;
      return;
    }
    if (now - lastStepPerf >= TARGET_FRAME_MS - 1) {
      lastStepPerf = now;
      const eased = easeOutCubic(elapsed / durationMs);
      el.scrollTop = startTop + delta * eased;
    }
    rafId = requestAnimationFrame(step);
  };

  rafId = requestAnimationFrame(step);
  return () => {
    cancelled = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };
}
