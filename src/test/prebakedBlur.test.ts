import { describe, it, expect } from 'vitest';
import { computeScaledBlur, PREBAKED_BLUR_CANVAS_SIZE } from '../utils/usePrebakedBlur';

describe('usePrebakedBlur helpers', () => {
  it('uses a compact 128x128 canvas and scales blur proportionally', () => {
    expect(PREBAKED_BLUR_CANVAS_SIZE).toBe(128);
    expect(computeScaledBlur(0)).toBe(0);
    expect(computeScaledBlur(-10)).toBe(0);
    expect(computeScaledBlur(1)).toBe(1);
    expect(computeScaledBlur(60)).toBe(8);
    expect(computeScaledBlur(90)).toBe(13);
    expect(computeScaledBlur(400)).toBe(24);
  });
});
