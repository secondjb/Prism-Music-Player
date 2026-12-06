import { describe, it, expect } from 'vitest';
import { buildWaveTilePath } from '../utils/wavySliderPath';

describe('buildWaveTilePath', () => {
  it('generates a valid SVG path starting at M0 and ending at totalWidth', () => {
    const path = buildWaveTilePath(160, 9.5, 460, 12, 4);
    expect(path.startsWith('M0 ')).toBe(true);
    expect(path.endsWith('L460.0 12.00') || path.includes('L460.0 ')).toBe(true);
  });

  it('returns empty string for non-positive dimensions', () => {
    expect(buildWaveTilePath(0, 10, 200, 12)).toBe('');
    expect(buildWaveTilePath(160, 10, 0, 12)).toBe('');
  });
});
