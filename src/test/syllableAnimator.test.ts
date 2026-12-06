import { describe, it, expect } from 'vitest';
import {
  computeSyllableState,
  computeNextSyllableTransitionMs,
  interpolatePlaybackTimeMs,
  getSyllableAnimationMetrics,
} from '../utils/syllableAnimator';

describe('syllableAnimator', () => {
  it('computes idle, active, and past states accurately including seeks and line-past override', () => {
    expect(computeSyllableState(500, 1000, 1500, false)).toBe('idle');
    expect(computeSyllableState(1000, 1000, 1500, false)).toBe('active');
    expect(computeSyllableState(1499, 1000, 1500, false)).toBe('active');
    expect(computeSyllableState(1500, 1000, 1500, false)).toBe('past');
    expect(computeSyllableState(500, 1000, 1500, true)).toBe('past');
    expect(computeSyllableState(1000, 1000, 1000, false)).toBe('past');
  });

  it('interpolates playback time only when playing and freezes when paused', () => {
    expect(interpolatePlaybackTimeMs(12000, 1000, 1050, true)).toBe(12050);
    expect(interpolatePlaybackTimeMs(12000, 1000, 1050, false)).toBe(12000);
    expect(interpolatePlaybackTimeMs(12000, 1000, 900, true)).toBe(12000);
  });

  it('returns expected animation metrics for lossless_glow and minimal_wave', () => {
    expect(getSyllableAnimationMetrics('lossless_glow')).toEqual({
      liftPx: -2.5,
      scale: 1.09,
      hasLosslessGlow: true,
    });
    expect(getSyllableAnimationMetrics('minimal_wave')).toEqual({
      liftPx: 0,
      scale: 1.02,
      hasLosslessGlow: false,
    });
  });

  it('computes exact delay to the next syllable boundary and returns null when finished', () => {
    const targets = [
      { startMs: 1000, endMs: 1400 },
      { startMs: 1600, endMs: 2100 },
    ];
    expect(computeNextSyllableTransitionMs(500, targets)).toBe(500);
    expect(computeNextSyllableTransitionMs(1000, targets)).toBe(400);
    expect(computeNextSyllableTransitionMs(1400, targets)).toBe(200);
    expect(computeNextSyllableTransitionMs(1750, targets)).toBe(350);
    expect(computeNextSyllableTransitionMs(2100, targets)).toBeNull();
    expect(computeNextSyllableTransitionMs(2500, targets)).toBeNull();
  });
});
