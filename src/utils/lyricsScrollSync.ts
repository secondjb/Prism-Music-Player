/**
 * Event-driven helpers for keeping lyrics views centered on the active line
 * after layout, typography, fullscreen, or container-resize events without polling.
 */

export const DEFAULT_LYRICS_RESYNC_THRESHOLD_PX = 14;

export function computeScrollDelta(currentScrollTop: number, targetScrollTop: number): number {
  return Math.abs(currentScrollTop - targetScrollTop);
}

export function shouldResyncLyricsScroll(
  currentScrollTop: number,
  targetScrollTop: number,
  thresholdPx: number = DEFAULT_LYRICS_RESYNC_THRESHOLD_PX
): boolean {
  if (!Number.isFinite(currentScrollTop) || !Number.isFinite(targetScrollTop)) {
    return false;
  }
  return computeScrollDelta(currentScrollTop, targetScrollTop) >= thresholdPx;
}

export interface CoalescedRafScheduler {
  schedule: () => void;
  cancel: () => void;
}

/**
 * Coalesces bursts of resize/layout/font events into at most one requestAnimationFrame call.
 */
export function createCoalescedRafScheduler(
  callback: () => void,
  raf: (cb: FrameRequestCallback) => number = (cb) => requestAnimationFrame(cb),
  cancelRaf: (id: number) => void = (id) => cancelAnimationFrame(id)
): CoalescedRafScheduler {
  let frameId: number | null = null;

  return {
    schedule() {
      if (frameId !== null) return;
      frameId = raf(() => {
        frameId = null;
        callback();
      });
    },
    cancel() {
      if (frameId !== null) {
        cancelRaf(frameId);
        frameId = null;
      }
    },
  };
}
