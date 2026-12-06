import { describe, it, expect } from 'vitest';
import { easeOutCubic } from '../utils/smoothScroll';

describe('smoothScroll helpers', () => {
  it('computes clamped cubic ease-out values', () => {
    expect(easeOutCubic(-0.5)).toBe(0);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 5);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(1.5)).toBe(1);
  });
});
