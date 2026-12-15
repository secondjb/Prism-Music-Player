import { useEffect, useState } from 'react';

export const PREBAKED_BLUR_CANVAS_SIZE = 128;

export function computeScaledBlur(blurPx: number): number {
  if (blurPx <= 0) return 0;
  return Math.min(24, Math.max(1, Math.round(blurPx * 0.14)));
}

/**
 * Synchronously pre-renders an already-loaded HTMLImageElement onto a 128x128
 * offscreen canvas with a blur filter and returns a compact JPEG data URL.
 */
export function prebakeBlurDataUrl(img: HTMLImageElement, blurPx: number): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = PREBAKED_BLUR_CANVAS_SIZE;
    canvas.height = PREBAKED_BLUR_CANVAS_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const scaledBlur = computeScaledBlur(blurPx);
    const pad = scaledBlur * 2;
    ctx.filter = scaledBlur > 0 ? `blur(${scaledBlur}px)` : 'none';
    ctx.drawImage(
      img,
      -pad,
      -pad,
      PREBAKED_BLUR_CANVAS_SIZE + pad * 2,
      PREBAKED_BLUR_CANVAS_SIZE + pad * 2
    );

    return canvas.toDataURL('image/jpeg', 0.8);
  } catch {
    return null;
  }
}

/**
 * Pre-renders an image with a blur filter onto a 128x128 offscreen canvas
 * once per (src, blurPx) change, eliminating continuous 4K CSS `filter: blur()`
 * shader passes during WebView2/DWM compositing.
 *
 * Keeps the previous blurred URL visible while a new track's image bakes so
 * rapid skipping never flashes an unblurred image.
 */
export function usePrebakedBlur(
  src: string | null | undefined,
  blurPx: number,
  enabled: boolean = true
): string | null {
  const scaledBlur = computeScaledBlur(blurPx);
  const [bakedUrl, setBakedUrl] = useState<string | null>(() => {
    if (!enabled || !src) return null;
    return scaledBlur <= 0 ? src : null;
  });

  useEffect(() => {
    if (!enabled || !src) {
      setBakedUrl(null);
      return;
    }

    if (scaledBlur <= 0) {
      setBakedUrl(src);
      return;
    }

    let cancelled = false;
    let baked = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';

    const bake = () => {
      if (cancelled || baked) return;
      baked = true;
      const dataUrl = prebakeBlurDataUrl(img, blurPx);
      if (!cancelled) {
        // Only fall back to src if canvas is tainted (e.g. external file), never before load
        setBakedUrl(dataUrl ?? src);
      }
    };

    img.onload = bake;
    img.onerror = () => {
      if (!cancelled) setBakedUrl(null);
    };
    img.src = src;
    if (img.complete && img.naturalWidth > 0) {
      img.onload = null;
      bake();
    }

    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, scaledBlur, enabled]);

  return bakedUrl;
}
