import { describe, it, expect } from 'vitest';
import {
  extractPaletteFromPixels,
  rgbToOklch,
  oklchToRgb,
  circularHueDifference,
  DEFAULT_COLOR_STOPS,
  getContrastTextColor,
} from '../utils/colorExtractor';

function parseRgb(color: string): [number, number, number] {
  const match = color.match(/rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)/i);
  if (!match) throw new Error(`Expected rgb(...) string, got: ${color}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function makePixelBuffer(entries: Array<{ rgb: [number, number, number]; count: number; alpha?: number }>): Uint8ClampedArray {
  const total = entries.reduce((sum, e) => sum + e.count, 0);
  const buf = new Uint8ClampedArray(total * 4);
  let offset = 0;
  for (const entry of entries) {
    const a = entry.alpha ?? 255;
    for (let i = 0; i < entry.count; i++) {
      buf[offset++] = entry.rgb[0];
      buf[offset++] = entry.rgb[1];
      buf[offset++] = entry.rgb[2];
      buf[offset++] = a;
    }
  }
  return buf;
}

describe('colorExtractor OKLCH perceptual pipeline', () => {
  it('round-trips representative sRGB colors through OKLCH accurately', () => {
    const samples: Array<[number, number, number]> = [
      [59, 130, 246], // Blue #3B82F6
      [239, 68, 68],  // Red #EF4444
      [139, 92, 246], // Purple #8B5CF6
      [16, 185, 129], // Emerald #10B981
    ];

    for (const [r, g, b] of samples) {
      const oklch = rgbToOklch(r, g, b);
      const [rr, gg, bb] = oklchToRgb(oklch.l, oklch.c, oklch.h);
      expect(Math.abs(rr - r)).toBeLessThanOrEqual(2);
      expect(Math.abs(gg - g)).toBeLessThanOrEqual(2);
      expect(Math.abs(bb - b)).toBeLessThanOrEqual(2);
    }
  });

  it('computes shortest circular hue difference across 0/360 boundary', () => {
    expect(circularHueDifference(355, 5)).toBeCloseTo(10, 5);
    expect(circularHueDifference(10, 350)).toBeCloseTo(20, 5);
    expect(circularHueDifference(250, 260)).toBeCloseTo(10, 5);
  });

  it('keeps blue album covers blue and does not drift to green', () => {
    // Dominant blue cover with dark muted teal shadows and a tiny neon green speck
    const pixels = makePixelBuffer([
      { rgb: [38, 108, 224], count: 650 }, // dominant blue
      { rgb: [18, 42, 72], count: 220 },   // dark navy/blue shadow
      { rgb: [16, 48, 52], count: 100 },   // subtle dark teal shadow
      { rgb: [34, 211, 102], count: 20 },  // tiny green speck (2%)
      { rgb: [235, 240, 248], count: 10 }, // bright highlight
    ]);

    const stops = extractPaletteFromPixels(pixels);
    expect(stops).toHaveLength(6);

    const primary = rgbToOklch(...parseRgb(stops[0]));
    expect(primary.h).toBeGreaterThanOrEqual(235);
    expect(primary.h).toBeLessThanOrEqual(280);

    // Every generated stop should stay in the cool blue/indigo/violet family, never green (115..195 deg)
    for (const stop of stops) {
      const [r, g, b] = parseRgb(stop);
      const { h } = rgbToOklch(r, g, b);
      const isGreen = h >= 115 && h <= 195;
      expect(isGreen, `Stop ${stop} drifted green (OKLCH hue ${h.toFixed(1)}°)`).toBe(false);
      expect(b).toBeGreaterThan(g);
    }
  });

  it('handles warm red/coral hues cleanly across the 0/360 boundary', () => {
    const pixels = makePixelBuffer([
      { rgb: [220, 48, 56], count: 700 },
      { rgb: [235, 92, 66], count: 200 },
      { rgb: [30, 14, 16], count: 100 },
    ]);

    const stops = extractPaletteFromPixels(pixels);
    expect(stops).toHaveLength(6);
    const [r, g, b] = parseRgb(stops[0]);
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
  });

  it('preserves a strong genuine secondary accent when present', () => {
    const pixels = makePixelBuffer([
      { rgb: [40, 96, 224], count: 550 },  // dominant blue
      { rgb: [236, 72, 153], count: 350 }, // strong pink accent
      { rgb: [20, 20, 28], count: 100 },
    ]);

    const stops = extractPaletteFromPixels(pixels);
    const h1 = rgbToOklch(...parseRgb(stops[0])).h;
    const h2 = rgbToOklch(...parseRgb(stops[1])).h;
    expect(circularHueDifference(h1, h2)).toBeGreaterThanOrEqual(28);
  });

  it('falls back to DEFAULT_COLOR_STOPS for monochrome/dark images', () => {
    const pixels = makePixelBuffer([
      { rgb: [12, 12, 14], count: 500 },
      { rgb: [128, 128, 128], count: 300 },
      { rgb: [248, 248, 248], count: 200 },
    ]);

    const stops = extractPaletteFromPixels(pixels);
    expect(stops).toEqual(DEFAULT_COLOR_STOPS);
  });

  it('extracts gold stops for dark-star gold covers like Hamilton', () => {
    const pixels = makePixelBuffer([
      { rgb: [184, 130, 42], count: 480 }, // antique gold background
      { rgb: [148, 96, 28], count: 220 },  // deeper bronze
      { rgb: [12, 10, 8], count: 300 },    // black star silhouette
    ]);

    const stops = extractPaletteFromPixels(pixels);
    const [r, g, b] = parseRgb(stops[0]);
    const { h } = rgbToOklch(r, g, b);
    expect(h).toBeGreaterThanOrEqual(45);
    expect(h).toBeLessThanOrEqual(105);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
  });

  it('extracts rose-pink stops for pink-on-black covers like Pretty Savage', () => {
    const pixels = makePixelBuffer([
      { rgb: [14, 10, 12], count: 800 },   // dark black background
      { rgb: [212, 128, 152], count: 160 }, // pink crown
      { rgb: [176, 98, 122], count: 40 },   // deeper rose shading
    ]);

    const stops = extractPaletteFromPixels(pixels);
    const [r, g, b] = parseRgb(stops[0]);
    const { h } = rgbToOklch(r, g, b);
    const isPinkOrRose = h <= 45 || h >= 320;
    expect(isPinkOrRose, `Expected pink/rose hue, got ${h.toFixed(1)}°`).toBe(true);
    expect(r).toBeGreaterThan(g);
  });

  it('computes legible contrast text colors', () => {
    expect(getContrastTextColor('#ffffff')).toBe('#09090b');
    expect(getContrastTextColor('#111827')).toBe('#ffffff');
    expect(getContrastTextColor('rgb(240, 240, 240)')).toBe('#09090b');
    expect(getContrastTextColor('rgb(20, 40, 120)')).toBe('#ffffff');
  });
});
