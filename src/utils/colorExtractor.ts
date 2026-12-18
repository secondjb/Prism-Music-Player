// Utility to extract perceptually accurate dynamic colors from album art using
// OKLCH color space and Material Color Utilities-inspired quantization & scoring
// (inspired by MaterialKolor / shub39/Grit).
import { invoke } from '@tauri-apps/api/core';

const MAX_PALETTE_CACHE = 32;
const PALETTE_CACHE_VERSION = 'oklch-v2';
const paletteMemCache = new Map<string, string[]>();

function toVersionedCacheKey(albumKey: string): string {
  return `${PALETTE_CACHE_VERSION}::${albumKey}`;
}

function setPaletteMemCache(key: string, stops: string[]) {
  if (paletteMemCache.has(key)) paletteMemCache.delete(key);
  else if (paletteMemCache.size >= MAX_PALETTE_CACHE) {
    const oldest = paletteMemCache.keys().next().value;
    if (oldest) paletteMemCache.delete(oldest);
  }
  paletteMemCache.set(key, stops);
}

// --- Perceptual Color Space Conversions (sRGB <-> Linear RGB <-> Oklab <-> OKLCH) ---

export interface OklchColor {
  /** Perceived lightness in [0, 1] */
  l: number;
  /** Perceived chroma >= 0 (typically 0..0.37 for sRGB) */
  c: number;
  /** Hue angle in degrees [0, 360) */
  h: number;
}

function srgbChannelToLinear(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  const srgb =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(srgb * 255);
}

/**
 * Converts sRGB [0..255] to Björn Ottosson's perceptually uniform OKLCH color space.
 */
export function rgbToOklch(r: number, g: number, b: number): OklchColor {
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);

  const l_ = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m_ = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s_ = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const lCbrt = Math.cbrt(l_);
  const mCbrt = Math.cbrt(m_);
  const sCbrt = Math.cbrt(s_);

  const L = 0.2104542553 * lCbrt + 0.793617785 * mCbrt - 0.0040720468 * sCbrt;
  const a = 1.9779984951 * lCbrt - 2.428592205 * mCbrt + 0.4505937099 * sCbrt;
  const bk = 0.0259040371 * lCbrt + 0.7827717662 * mCbrt - 0.808675766 * sCbrt;

  const C = Math.sqrt(a * a + bk * bk);
  let h = (Math.atan2(bk, a) * 180) / Math.PI;
  if (h < 0) h += 360;

  return { l: L, c: C, h };
}

function oklchToLinearRgb(l: number, c: number, hDeg: number): [number, number, number] {
  const hRad = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(hRad);
  const bk = c * Math.sin(hRad);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * bk;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * bk;
  const s_ = l - 0.0894841775 * a - 1.291485548 * bk;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const r = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const b = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  return [r, g, b];
}

function isInSrgbGamut(r: number, g: number, b: number): boolean {
  const eps = 0.0005;
  return r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;
}

/**
 * Converts OKLCH to sRGB [0..255] with binary-search chroma reduction to stay
 * cleanly inside the sRGB gamut without shifting perceived hue.
 */
export function oklchToRgb(l: number, c: number, hDeg: number): [number, number, number] {
  const clampedL = Math.max(0, Math.min(1, l));
  const normH = ((hDeg % 360) + 360) % 360;
  let linear = oklchToLinearRgb(clampedL, Math.max(0, c), normH);

  if (!isInSrgbGamut(linear[0], linear[1], linear[2])) {
    let low = 0;
    let high = Math.max(0, c);
    for (let i = 0; i < 16; i++) {
      const mid = (low + high) / 2;
      const candidate = oklchToLinearRgb(clampedL, mid, normH);
      if (isInSrgbGamut(candidate[0], candidate[1], candidate[2])) {
        low = mid;
        linear = candidate;
      } else {
        high = mid;
      }
    }
    linear = oklchToLinearRgb(clampedL, low, normH);
  }

  return [
    linearChannelToSrgb(linear[0]),
    linearChannelToSrgb(linear[1]),
    linearChannelToSrgb(linear[2]),
  ];
}

function oklchToRgbString(l: number, c: number, hDeg: number): string {
  const [r, g, b] = oklchToRgb(l, c, hDeg);
  return `rgb(${r}, ${g}, ${b})`;
}

/** Shortest angular distance between two hues in degrees [0, 180]. */
export function circularHueDifference(h1: number, h2: number): number {
  const diff = Math.abs((((h1 - h2) % 360) + 540) % 360 - 180);
  return diff;
}

function normalizeHue(h: number): number {
  return ((h % 360) + 360) % 360;
}

// --- Material Color Utilities-inspired Quantization & Scoring ---

const TARGET_CHROMA = 0.17;
const WEIGHT_PROPORTION = 0.7;
const WEIGHT_CHROMA_ABOVE = 0.3;
const WEIGHT_CHROMA_BELOW = 0.12;
const MIN_CHROMA_FILTER = 0.035;
const MIN_EXCITED_PROPORTION = 0.01;
const HUE_WINDOW_HALF_DEG = 15;
const MIN_ACCENT_HUE_SEPARATION = 28;
const MIN_SECONDARY_PROPORTION = 0.06;

interface QuantizedCluster {
  rSum: number;
  gSum: number;
  bSum: number;
  count: number;
}

interface ScoredCandidate {
  l: number;
  c: number;
  h: number;
  proportion: number;
  excitedProportion: number;
  score: number;
}

/**
 * Extracts 6 perceptually accurate, dark-UI-friendly RGB color stops from raw
 * RGBA pixel data using 15-bit RGB centroid quantization, circular OKLCH hue
 * proportion smoothing, and Material Color Utilities-style scoring.
 *
 * Returns `DEFAULT_COLOR_STOPS` if the image is predominantly monochrome/dark.
 */
export function extractPaletteFromPixels(imgData: Uint8ClampedArray | number[]): string[] {
  // Step 1: 5-bit per channel RGB quantization (compact, deterministic, Wu/Celebi-like pre-quantization)
  const clusters = new Map<number, QuantizedCluster>();
  let totalVisiblePixels = 0;

  for (let i = 0; i < imgData.length; i += 4) {
    const a = imgData[i + 3];
    if (a < 128) continue;

    const r = imgData[i];
    const g = imgData[i + 1];
    const b = imgData[i + 2];
    totalVisiblePixels++;

    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const existing = clusters.get(key);
    if (existing) {
      existing.rSum += r;
      existing.gSum += g;
      existing.bSum += b;
      existing.count++;
    } else {
      clusters.set(key, { rSum: r, gSum: g, bSum: b, count: 1 });
    }
  }

  if (totalVisiblePixels === 0 || clusters.size === 0) {
    return [...DEFAULT_COLOR_STOPS];
  }

  // Step 2: Convert centroids to OKLCH and build a 360-degree hue proportion histogram
  const hueProportions = new Float64Array(360);
  const candidates: Array<{ l: number; c: number; h: number; proportion: number }> = [];
  let chromaticPixels = 0;

  for (const cluster of clusters.values()) {
    const r = cluster.rSum / cluster.count;
    const g = cluster.gSum / cluster.count;
    const b = cluster.bSum / cluster.count;
    const oklch = rgbToOklch(r, g, b);

    // Filter out near-black, near-white, and achromatic grays
    if (oklch.l < 0.16 || oklch.l > 0.94 || oklch.c < MIN_CHROMA_FILTER) {
      continue;
    }

    const proportion = cluster.count / totalVisiblePixels;
    const hueIdx = Math.floor(normalizeHue(oklch.h)) % 360;
    hueProportions[hueIdx] += proportion;
    candidates.push({ l: oklch.l, c: oklch.c, h: oklch.h, proportion });
    chromaticPixels += cluster.count;
  }

  if (candidates.length === 0 || chromaticPixels < Math.max(8, totalVisiblePixels * 0.015)) {
    return [...DEFAULT_COLOR_STOPS];
  }

  // Step 3: Smooth excited hue proportion over a circular +/-15 degree window
  const excitedProportions = new Float64Array(360);
  for (let hue = 0; hue < 360; hue++) {
    const prop = hueProportions[hue];
    if (prop === 0) continue;
    for (let offset = -HUE_WINDOW_HALF_DEG; offset <= HUE_WINDOW_HALF_DEG; offset++) {
      const targetHue = (hue + offset + 360) % 360;
      excitedProportions[targetHue] += prop;
    }
  }

  // Step 4: Score candidates (Material Color Utilities Score formula adapted to OKLCH)
  const scored: ScoredCandidate[] = [];
  for (const cand of candidates) {
    const hueIdx = Math.floor(normalizeHue(cand.h)) % 360;
    const excited = excitedProportions[hueIdx];
    if (cand.c < MIN_CHROMA_FILTER || excited < MIN_EXCITED_PROPORTION) {
      continue;
    }

    // Weight excited proportion strongly so dominant colors (e.g. a blue sky/cover)
    // beat tiny saturated edge pixels (e.g. a green sticker or dark teal noise).
    const proportionScore = excited * 100 * WEIGHT_PROPORTION;
    const chromaWeight = cand.c < TARGET_CHROMA ? WEIGHT_CHROMA_BELOW : WEIGHT_CHROMA_ABOVE;
    const chromaScore = (cand.c - TARGET_CHROMA) * 100 * chromaWeight;

    // Gentle midtone lightness bonus so neither muddy shadows nor washed highlights win
    const lightnessBonus = (1 - Math.min(1, Math.abs(cand.l - 0.56) * 1.4)) * 4;

    scored.push({
      ...cand,
      excitedProportion: excited,
      score: proportionScore + chromaScore + lightnessBonus,
    });
  }

  if (scored.length === 0) {
    return [...DEFAULT_COLOR_STOPS];
  }

  scored.sort((a, b) => b.score - a.score);

  // Step 5: Select primary seed and genuinely distinct secondary/tertiary accents
  const primary = scored[0];
  let secondary: ScoredCandidate | null = null;
  let tertiary: ScoredCandidate | null = null;

  for (let i = 1; i < scored.length; i++) {
    const cand = scored[i];
    if (cand.excitedProportion < MIN_SECONDARY_PROPORTION) continue;

    if (!secondary && circularHueDifference(cand.h, primary.h) >= MIN_ACCENT_HUE_SEPARATION) {
      secondary = cand;
    } else if (
      secondary &&
      !tertiary &&
      circularHueDifference(cand.h, primary.h) >= MIN_ACCENT_HUE_SEPARATION &&
      circularHueDifference(cand.h, secondary.h) >= MIN_ACCENT_HUE_SEPARATION
    ) {
      tertiary = cand;
      break;
    }
  }

  // Step 6: Build 6 harmonic dark-UI stops in OKLCH (inspired by MaterialKolor TonalSpot).
  // Use tight tonal shifts instead of wide +/-45 deg HSL offsets so blue covers
  // stay blue/indigo/violet rather than drifting into teal/green.
  const baseL = Math.max(0.58, Math.min(0.7, primary.l * 0.35 + 0.42));
  const baseC = Math.max(0.11, Math.min(0.22, primary.c * 1.05));
  const baseH = normalizeHue(primary.h);

  const clampAccentL = (l: number) => Math.max(0.56, Math.min(0.72, l * 0.35 + 0.42));
  const clampAccentC = (c: number) => Math.max(0.1, Math.min(0.21, c));

  // If the primary color is in the blue/indigo band (225..295 deg in OKLCH),
  // keep synthetic analogous shifts biased toward blue/indigo/violet (>= 225 deg)
  // rather than dipping down toward cyan-green.
  const isBlueFamily = baseH >= 225 && baseH <= 295;
  const shiftHue = (delta: number): number => {
    const h = normalizeHue(baseH + delta);
    if (isBlueFamily && h < 225 && h > 130) {
      return normalizeHue(baseH + Math.abs(delta));
    }
    return h;
  };

  const stop1 = oklchToRgbString(baseL, baseC, baseH);
  const stop2 = secondary
    ? oklchToRgbString(clampAccentL(secondary.l), clampAccentC(secondary.c), secondary.h)
    : oklchToRgbString(baseL + 0.02, baseC * 0.94, shiftHue(18));
  const stop3 = tertiary
    ? oklchToRgbString(clampAccentL(tertiary.l), clampAccentC(tertiary.c), tertiary.h)
    : oklchToRgbString(baseL + 0.03, baseC * 0.9, shiftHue(-14));
  const stop4 = oklchToRgbString(Math.min(0.76, baseL + 0.06), baseC * 0.88, shiftHue(26));
  const stop5 = oklchToRgbString(Math.max(0.5, baseL - 0.08), baseC * 0.96, shiftHue(-10));
  const stop6 = oklchToRgbString(Math.min(0.78, baseL + 0.1), baseC * 0.82, shiftHue(8));

  return [stop1, stop2, stop3, stop4, stop5, stop6];
}

// Default smooth, rich Prism color stops (Indigo -> Purple -> Pink -> Fuchsia -> Blue -> Violet)
export const DEFAULT_COLOR_STOPS = [
  '#6366F1', // Indigo
  '#8B5CF6', // Purple
  '#EC4899', // Pink
  '#D946EF', // Fuchsia
  '#3B82F6', // Blue
  '#818CF8', // Light Indigo
];

/**
 * Fast, zero-dependency YIQ relative luminance calculation to determine
 * whether dark (#09090b) or light (#ffffff) text should be used for optimal contrast.
 */
export function getContrastTextColor(color: string): string {
  let r = 0;
  let g = 0;
  let b = 0;

  if (color.startsWith('#')) {
    let hex = color.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((c) => c + c)
        .join('');
    }
    const num = parseInt(hex, 16);
    r = (num >> 16) & 255;
    g = (num >> 8) & 255;
    b = num & 255;
  } else if (color.startsWith('rgb')) {
    const match = color.match(/\d+/g);
    if (match && match.length >= 3) {
      r = parseInt(match[0], 10);
      g = parseInt(match[1], 10);
      b = parseInt(match[2], 10);
    }
  }

  // YIQ luminance formula ((r * 299) + (g * 587) + (b * 114)) / 1000
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 145 ? '#09090b' : '#ffffff';
}

const STORAGE_KEY = 'prism-last-color-stops';

function applyColorStops(stops: string[], saveToStorage = true): void {
  if (typeof document !== 'undefined') {
    stops.forEach((color, idx) => {
      const contrastText = getContrastTextColor(color);
      document.documentElement.style.setProperty(`--color-stop-${idx + 1}`, color);
      document.documentElement.style.setProperty(`--color-stop-${idx + 1}-text`, contrastText);
    });
  }
  if (saveToStorage && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stops));
    } catch {}
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('prism-theme-colors-updated', { detail: { stops } }));
  }
}

export function initSavedColorStops(): void {
  if (typeof localStorage !== 'undefined') {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length >= 6) {
          applyColorStops(parsed, false);
          return;
        }
      }
    } catch {}
  }
  applyColorStops(DEFAULT_COLOR_STOPS, false);
}

// Immediately apply saved color stops upon module evaluation to prevent default blue flash
initSavedColorStops();

let currentExtractRequestId = 0;

export function updateLogoGradientFromImage(imageSrc?: string | null, albumKey?: string | null): void {
  const requestId = ++currentExtractRequestId;
  if (!imageSrc) {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY)) {
      return;
    }
    applyColorStops(DEFAULT_COLOR_STOPS, false);
    return;
  }

  if (albumKey) {
    const versionedKey = toVersionedCacheKey(albumKey);
    const memHit = paletteMemCache.get(versionedKey);
    if (memHit) {
      setPaletteMemCache(versionedKey, memHit);
      applyColorStops(memHit);
      return;
    }

    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      invoke<string | null>('get_cached_album_palette', { albumKey: versionedKey })
        .then((json) => {
          if (requestId !== currentExtractRequestId) return;
          if (json) {
            try {
              const parsed = JSON.parse(json);
              if (Array.isArray(parsed) && parsed.length === 6) {
                setPaletteMemCache(versionedKey, parsed);
                applyColorStops(parsed);
                return;
              }
            } catch {}
          }
          extractFromImageSrc(imageSrc, requestId, albumKey);
        })
        .catch(() => {
          if (requestId === currentExtractRequestId) {
            extractFromImageSrc(imageSrc, requestId, albumKey);
          }
        });
      return;
    }
  }

  extractFromImageSrc(imageSrc, requestId, albumKey);
}

function extractFromImageSrc(imageSrc: string, requestId: number, albumKey?: string | null): void {
  const img = new Image();
  img.crossOrigin = 'Anonymous';
  img.onload = () => {
    if (requestId !== currentExtractRequestId) return;
    try {
      const sampleSize = 64;
      const canvas = document.createElement('canvas');
      canvas.width = sampleSize;
      canvas.height = sampleSize;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
      const imgData = ctx.getImageData(0, 0, sampleSize, sampleSize).data;
      const finalStops = extractPaletteFromPixels(imgData);

      applyColorStops(finalStops);
      if (albumKey) {
        const versionedKey = toVersionedCacheKey(albumKey);
        setPaletteMemCache(versionedKey, finalStops);
        if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
          invoke('save_cached_album_palette', {
            albumKey: versionedKey,
            stopsJson: JSON.stringify(finalStops),
          }).catch(() => {});
        }
      }
    } catch (e) {
      console.warn('Failed to extract album art colors:', e);
    }
  };
  img.onerror = () => {
    if (requestId !== currentExtractRequestId) return;
    if (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY)) {
      return;
    }
    applyColorStops(DEFAULT_COLOR_STOPS, false);
  };
  img.src = imageSrc;
}
