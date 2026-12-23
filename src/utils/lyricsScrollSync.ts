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

export interface LyricsScrollTargetParams {
  activeInterludeKey: string | null;
  activeIndex: number;
  activeLineIndices?: Iterable<number>;
  lineIdPrefix?: string;
}

/**
 * Resolves the DOM element id for the currently active lyrics target,
 * treating instrumental interludes identically to lyric lines.
 */
export function resolveLyricsScrollElementId({
  activeInterludeKey,
  activeIndex,
  activeLineIndices,
  lineIdPrefix = 'lyric-line-',
}: LyricsScrollTargetParams): string | null {
  if (activeInterludeKey) {
    return activeInterludeKey;
  }

  let primaryIndex = -1;
  if (activeLineIndices) {
    for (const idx of activeLineIndices) {
      if (Number.isInteger(idx) && idx >= 0 && (primaryIndex === -1 || idx < primaryIndex)) {
        primaryIndex = idx;
      }
    }
  }

  if (primaryIndex === -1 && activeIndex >= 0) {
    primaryIndex = activeIndex;
  }

  return primaryIndex >= 0 ? `${lineIdPrefix}${primaryIndex}` : null;
}

/**
 * Computes the clamped scrollTop that vertically centers a target element
 * inside its scroll container using viewport-relative bounding rects.
 */
export function computeCenteredScrollTopFromMetrics(
  containerScrollTop: number,
  containerTop: number,
  containerHeight: number,
  targetTop: number,
  targetHeight: number
): number {
  const targetTopInContent = targetTop - containerTop + containerScrollTop;
  return Math.max(0, targetTopInContent - containerHeight / 2 + targetHeight / 2);
}

/**
 * Reads DOM geometry for a container and target element and computes the
 * centered scrollTop (falling back to offsetTop when rects are unavailable).
 */
export function computeElementCenteredScrollTop(
  containerEl: HTMLElement,
  targetEl: HTMLElement
): number {
  const containerRect = containerEl.getBoundingClientRect();
  const targetRect = targetEl.getBoundingClientRect();
  if (containerRect.height > 0 && targetRect.height >= 0) {
    return computeCenteredScrollTopFromMetrics(
      containerEl.scrollTop,
      containerRect.top,
      containerRect.height,
      targetRect.top,
      targetRect.height
    );
  }
  return Math.max(
    0,
    targetEl.offsetTop - containerEl.clientHeight / 2 + targetEl.clientHeight / 2
  );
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
