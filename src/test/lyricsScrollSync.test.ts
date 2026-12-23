import { describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_LYRICS_RESYNC_THRESHOLD_PX,
  computeCenteredScrollTopFromMetrics,
  computeScrollDelta,
  shouldResyncLyricsScroll,
  createCoalescedRafScheduler,
  resolveLyricsScrollElementId,
} from '../utils/lyricsScrollSync';

describe('lyricsScrollSync', () => {
  it('computes absolute scroll drift between current and target positions', () => {
    expect(computeScrollDelta(100, 140)).toBe(40);
    expect(computeScrollDelta(180, 120)).toBe(60);
    expect(computeScrollDelta(250, 250)).toBe(0);
  });

  it('decides whether a re-sync is needed against the pixel threshold', () => {
    expect(shouldResyncLyricsScroll(100, 100 + DEFAULT_LYRICS_RESYNC_THRESHOLD_PX - 1)).toBe(false);
    expect(shouldResyncLyricsScroll(100, 100 + DEFAULT_LYRICS_RESYNC_THRESHOLD_PX)).toBe(true);
    expect(shouldResyncLyricsScroll(200, 150, 10)).toBe(true);
    expect(shouldResyncLyricsScroll(200, 195, 10)).toBe(false);
    expect(shouldResyncLyricsScroll(Number.NaN, 100)).toBe(false);
    expect(shouldResyncLyricsScroll(100, Number.POSITIVE_INFINITY)).toBe(false);
  });

  it('coalesces rapid layout/resize triggers into a single animation frame', () => {
    const callbacks: FrameRequestCallback[] = [];
    const raf = vi.fn((cb: FrameRequestCallback) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    const cancelRaf = vi.fn();
    const run = vi.fn();

    const scheduler = createCoalescedRafScheduler(run, raf, cancelRaf);
    scheduler.schedule();
    scheduler.schedule();
    scheduler.schedule();

    expect(raf).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();

    callbacks.shift()?.(16);
    expect(run).toHaveBeenCalledTimes(1);

    // After the frame fires, a subsequent event schedules a fresh frame
    scheduler.schedule();
    expect(raf).toHaveBeenCalledTimes(2);
    callbacks.shift()?.(32);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('cancels a pending scheduled frame cleanly', () => {
    const callbacks: FrameRequestCallback[] = [];
    const raf = vi.fn((cb: FrameRequestCallback) => {
      callbacks.push(cb);
      return 42;
    });
    const cancelRaf = vi.fn();
    const run = vi.fn();

    const scheduler = createCoalescedRafScheduler(run, raf, cancelRaf);
    scheduler.schedule();
    scheduler.cancel();

    expect(cancelRaf).toHaveBeenCalledWith(42);
    // Calling cancel again is a no-op
    scheduler.cancel();
    expect(cancelRaf).toHaveBeenCalledTimes(1);
  });

  it('resolves instrumental interludes with priority over lyric lines', () => {
    expect(
      resolveLyricsScrollElementId({
        activeInterludeKey: 'lyric-interlude-4',
        activeIndex: 4,
        activeLineIndices: [4, 5],
      })
    ).toBe('lyric-interlude-4');

    expect(
      resolveLyricsScrollElementId({
        activeInterludeKey: 'interlude-intro',
        activeIndex: -1,
      })
    ).toBe('interlude-intro');
  });

  it('resolves the lowest active lyric line index when no interlude is active', () => {
    expect(
      resolveLyricsScrollElementId({
        activeInterludeKey: null,
        activeIndex: 7,
        activeLineIndices: new Set([6, 5]),
      })
    ).toBe('lyric-line-5');

    expect(
      resolveLyricsScrollElementId({
        activeInterludeKey: null,
        activeIndex: 3,
        activeLineIndices: [],
      })
    ).toBe('lyric-line-3');

    expect(
      resolveLyricsScrollElementId({
        activeInterludeKey: null,
        activeIndex: -1,
        activeLineIndices: [],
      })
    ).toBeNull();
  });

  it('computes centered scrollTop using container and target metrics and clamps at 0', () => {
    // Container top=100, height=500, scrollTop=200; target top=650, height=60
    // targetTopInContent = 650 - 100 + 200 = 750; centered = 750 - 250 + 30 = 530
    expect(computeCenteredScrollTopFromMetrics(200, 100, 500, 650, 60)).toBe(530);
    // Clamps to 0 when target is near the top
    expect(computeCenteredScrollTopFromMetrics(0, 0, 600, 20, 40)).toBe(0);
  });
});
