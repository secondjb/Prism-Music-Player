import { useEffect, useState } from 'react';

const CANVAS_SIZE = 256;

/**
 * Pre-renders an image with a blur filter onto a small 256x256 offscreen canvas
 * once per (src, blurPx) change, eliminating continuous 4K CSS `filter: blur()`
 * shader passes during WebView2/DWM compositing.
 */
export function usePrebakedBlur(
  src: string | null | undefined,
  blurPx: number,
  enabled: boolean = true
): string | null {
  const [bakedUrl, setBakedUrl] = useState<string | null>(src || null);

  useEffect(() => {
    if (!enabled || !src) {
      setBakedUrl(src || null);
      return;
    }

    if (blurPx <= 0) {
      setBakedUrl(src);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    const img = new Image();
    img.crossOrigin = 'anonymous';

    const bake = () => {
      if (cancelled) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = CANVAS_SIZE;
        canvas.height = CANVAS_SIZE;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setBakedUrl(src);
          return;
        }

        // Scale CSS blur radius to the 256px canvas so visual softness matches fullscreen
        const scaledBlur = Math.min(48, Math.max(1, Math.round(blurPx * 0.22)));
        const pad = scaledBlur * 2;
        ctx.filter = `blur(${scaledBlur}px)`;
        ctx.drawImage(img, -pad, -pad, CANVAS_SIZE + pad * 2, CANVAS_SIZE + pad * 2);

        canvas.toBlob(
          (blob) => {
            if (cancelled) return;
            if (blob) {
              objectUrl = URL.createObjectURL(blob);
              setBakedUrl(objectUrl);
            } else {
              setBakedUrl(src);
            }
          },
          'image/jpeg',
          0.85
        );
      } catch {
        // Fallback to original src if canvas is tainted (e.g. external custom photo)
        if (!cancelled) setBakedUrl(src);
      }
    };

    img.onload = bake;
    img.onerror = () => {
      if (!cancelled) setBakedUrl(src);
    };
    img.src = src;
    if (img.complete && img.naturalWidth > 0) {
      bake();
    }

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [src, blurPx, enabled]);

  return bakedUrl;
}
