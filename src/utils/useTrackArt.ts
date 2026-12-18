import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Track } from '../types/player';
import { subscribeAppVisibility } from './windowVisibility';

export interface UseTrackArtOptions {
  thumbnail?: boolean;
  maxSize?: number;
}

const MAX_FULL_ART_CACHE = 4;
const MAX_THUMB_CACHE = 500;

const fullArtCache = new Map<string, string>();
const thumbnailCache = new Map<string, string>();
const thumbPromiseCache = new Map<string, Promise<string>>();
const pendingRequests = new Map<string, Promise<string | null>>();
const blobUrlRefCounts = new Map<string, number>();
const pendingRevokeBlobUrls = new Set<string>();

function revokeIfBlobUrl(url: string | undefined) {
  if (url && url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }
}

function retainBlobUrl(url: string | null | undefined) {
  if (url && url.startsWith('blob:')) {
    blobUrlRefCounts.set(url, (blobUrlRefCounts.get(url) || 0) + 1);
    pendingRevokeBlobUrls.delete(url);
  }
}

function releaseBlobUrl(url: string | null | undefined) {
  if (!url || !url.startsWith('blob:')) return;
  const count = blobUrlRefCounts.get(url) || 0;
  if (count <= 1) {
    blobUrlRefCounts.delete(url);
    if (pendingRevokeBlobUrls.has(url)) {
      pendingRevokeBlobUrls.delete(url);
      revokeIfBlobUrl(url);
    }
  } else {
    blobUrlRefCounts.set(url, count - 1);
  }
}

function scheduleOrRevokeBlobUrl(url: string | undefined) {
  if (!url || !url.startsWith('blob:')) return;
  if ((blobUrlRefCounts.get(url) || 0) > 0) {
    pendingRevokeBlobUrls.add(url);
  } else {
    pendingRevokeBlobUrls.delete(url);
    revokeIfBlobUrl(url);
  }
}

function getFullArt(path: string): string | undefined {
  const existing = fullArtCache.get(path);
  if (existing) {
    fullArtCache.delete(path);
    fullArtCache.set(path, existing);
  }
  return existing;
}

function dataUrlToBlobUrl(dataUrl: string): string {
  if (
    !dataUrl.startsWith('data:') ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof Blob === 'undefined'
  ) {
    return dataUrl;
  }
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return dataUrl;
    const header = dataUrl.slice(5, commaIdx);
    const mime = header.split(';')[0] || 'image/jpeg';
    const b64 = dataUrl.slice(commaIdx + 1);
    const binStr = atob(b64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return dataUrl;
  }
}

function setFullArt(path: string, art: string): string {
  const existing = getFullArt(path);
  if (existing) {
    return existing;
  }
  if (fullArtCache.size >= MAX_FULL_ART_CACHE) {
    const oldestKey = fullArtCache.keys().next().value;
    if (oldestKey) {
      scheduleOrRevokeBlobUrl(fullArtCache.get(oldestKey));
      fullArtCache.delete(oldestKey);
    }
  }
  const stored = dataUrlToBlobUrl(art);
  fullArtCache.set(path, stored);
  return stored;
}

if (typeof window !== 'undefined') {
  subscribeAppVisibility((hidden) => {
    if (hidden) {
      thumbnailCache.clear();
    }
  });
}

export function getCachedTrackThumb(path: string, maxSize = 96): string | null {
  if (!path) return null;
  return thumbnailCache.get(`${path}_thumb_${maxSize}`) ?? null;
}

export async function loadTrackThumb(path: string, maxSize = 96): Promise<string | null> {
  if (!path) return null;
  const thumbKey = `${path}_thumb_${maxSize}`;
  const cached = thumbnailCache.get(thumbKey);
  if (cached) return cached;

  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return null;
  let req = pendingRequests.get(thumbKey);
  if (!req) {
    req = invoke<string | null>('get_track_art', { path, maxSize });
    pendingRequests.set(thumbKey, req);
  }
  try {
    const art = await req;
    pendingRequests.delete(thumbKey);
    if (art) {
      setThumbnail(thumbKey, art);
    }
    return art;
  } catch {
    pendingRequests.delete(thumbKey);
    return null;
  }
}

function setThumbnail(key: string, thumb: string) {
  if (thumbnailCache.has(key)) {
    thumbnailCache.delete(key);
  } else if (thumbnailCache.size >= MAX_THUMB_CACHE) {
    const oldestKey = thumbnailCache.keys().next().value;
    if (oldestKey) thumbnailCache.delete(oldestKey);
  }
  thumbnailCache.set(key, thumb);
}

export function invalidateTrackArtCache(path?: string) {
  if (path) {
    scheduleOrRevokeBlobUrl(fullArtCache.get(path));
    fullArtCache.delete(path);
    pendingRequests.delete(path);
    for (const k of Array.from(thumbnailCache.keys())) {
      if (k.startsWith(path)) {
        thumbnailCache.delete(k);
      }
    }
  } else {
    for (const url of fullArtCache.values()) {
      scheduleOrRevokeBlobUrl(url);
    }
    fullArtCache.clear();
    thumbnailCache.clear();
    thumbPromiseCache.clear();
    pendingRequests.clear();
  }
}

/**
 * Creates a lightweight downscaled JPEG thumbnail (~3KB) from a high-res image data URL.
 * Memoized by source length + sample prefix to prevent re-rendering canvases for identical covers.
 */
function createThumbnail(dataUrl: string, maxSize = 128): Promise<string> {
  if (!dataUrl || dataUrl.length < 4096) return Promise.resolve(dataUrl);

  const memoKey = `${dataUrl.length}_${dataUrl.slice(0, 80)}_${maxSize}`;
  if (thumbPromiseCache.has(memoKey)) {
    return thumbPromiseCache.get(memoKey)!;
  }

  const p = new Promise<string>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      if (w <= maxSize && h <= maxSize) {
        resolve(dataUrl);
        return;
      }
      if (w > h) {
        h = Math.round((h * maxSize) / w);
        w = maxSize;
      } else {
        w = Math.round((w * maxSize) / h);
        h = maxSize;
      }
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, w);
        canvas.height = Math.max(1, h);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'medium';
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
          return;
        }
      } catch {
        // Fallback to source
      }
      resolve(dataUrl);
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });

  thumbPromiseCache.set(memoKey, p);
  p.finally(() => {
    thumbPromiseCache.delete(memoKey);
  });
  return p;
}

export function useTrackArt(
  track: Track | null,
  options?: UseTrackArtOptions
): string | null {
  const isThumbnail = options?.thumbnail ?? false;
  const maxSize = options?.maxSize ?? (isThumbnail ? 128 : undefined);
  const thumbKey = track ? `${track.path}_thumb_${maxSize}` : '';
  const requestKey = track ? (isThumbnail ? thumbKey : track.path) : '';

  const getInitial = (): string | null => {
    if (!track) return null;
    if (isThumbnail) {
      if (thumbnailCache.has(thumbKey)) return thumbnailCache.get(thumbKey)!;
    } else {
      const cached = getFullArt(track.path);
      if (cached) return cached;
    }
    return null;
  };

  const cachedArt = getInitial();
  const [artEntry, setArtEntry] = useState<{ key: string; url: string } | null>(() =>
    cachedArt && requestKey ? { key: requestKey, url: cachedArt } : null
  );

  // Never expose stale artwork from a previous track while the new track's art loads.
  const art = cachedArt ?? (artEntry && artEntry.key === requestKey ? artEntry.url : null);

  useEffect(() => {
    if (!art || !art.startsWith('blob:')) return;
    retainBlobUrl(art);
    return () => {
      releaseBlobUrl(art);
    };
  }, [art]);

  useEffect(() => {
    if (!track) {
      setArtEntry(null);
      return;
    }

    if (isThumbnail && thumbnailCache.has(thumbKey)) {
      setArtEntry({ key: requestKey, url: thumbnailCache.get(thumbKey)! });
      return;
    }

    if (!isThumbnail) {
      const cached = getFullArt(track.path);
      if (cached) {
        setArtEntry({ key: requestKey, url: cached });
        return;
      }
      if (track.embedded_art_base64) {
        const stored = setFullArt(track.path, track.embedded_art_base64);
        setArtEntry({ key: requestKey, url: stored });
        return;
      }
    }

    // Reset while loading new track's uncached art
    setArtEntry(null);

    let isMounted = true;

    if (isThumbnail && track.embedded_art_base64) {
      createThumbnail(track.embedded_art_base64, maxSize).then((thumb) => {
        setThumbnail(thumbKey, thumb);
        if (isMounted) setArtEntry({ key: requestKey, url: thumb });
      });
      return () => {
        isMounted = false;
      };
    }

    if (window.__TAURI_INTERNALS__) {
      let req = pendingRequests.get(requestKey);
      if (!req) {
        req = invoke<string | null>('get_track_art', {
          path: track.path,
          maxSize: isThumbnail ? (maxSize ?? 128) : null,
        });
        pendingRequests.set(requestKey, req);
      }

      req
        .then((fetchedArt) => {
          pendingRequests.delete(requestKey);
          if (!isMounted) return;
          if (!fetchedArt) {
            setArtEntry(null);
            return;
          }
          if (isThumbnail) {
            setThumbnail(thumbKey, fetchedArt);
            setArtEntry({ key: requestKey, url: fetchedArt });
          } else {
            const stored = setFullArt(track.path, fetchedArt);
            setArtEntry({ key: requestKey, url: stored });
          }
        })
        .catch(() => {
          pendingRequests.delete(requestKey);
          if (isMounted) setArtEntry(null);
        });
    }

    return () => {
      isMounted = false;
    };
  }, [track?.id, track?.path, track?.embedded_art_base64, isThumbnail, maxSize, thumbKey, requestKey]);

  return art;
}
