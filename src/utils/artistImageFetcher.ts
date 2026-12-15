import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { Track } from '../types/player';
import { useTrackArt } from './useTrackArt';
import { normalizeArtistKey } from './artistParser';
import { usePlayerStore } from '../store/usePlayerStore';

export interface ArtistImageResult {
  imageUrl: string | null;
  isArtistPhoto: boolean;
  isLoading: boolean;
}

interface NegCacheEntry {
  status: 'not_found' | 'error';
  checkedAt: number;
  retryAfter: number;
  failureCount: number;
}

interface PosBrowserCacheEntry {
  url: string;
  checkedAt: number;
}

const MAX_MEMORY_CACHE = 300;
const NEG_CACHE_STORAGE_KEY = 'prism_artist_image_neg_cache_v1';
const POS_BROWSER_CACHE_KEY = 'prism_artist_image_pos_cache_v1';
const NOT_FOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const POSITIVE_BROWSER_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const BASE_ERROR_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes
const MAX_ERROR_BACKOFF_MS = 24 * 60 * 60 * 1000; // 24 hours
const MIN_REQUEST_INTERVAL_MS = 350;

const memoryImageCache = new Map<string, string>();
const inFlightRequests = new Map<string, Promise<string | null>>();

let requestQueue: Promise<void> = Promise.resolve();
let lastRequestTimestamp = 0;

function isInvalidArtistName(name: string | null | undefined): boolean {
  if (!name) return true;
  const key = normalizeArtistKey(name);
  return (
    !key ||
    key === 'unknown' ||
    key === '<unknown>' ||
    key === 'unknown artist' ||
    key === 'various artists'
  );
}

function setMemoryCache(key: string, url: string) {
  if (memoryImageCache.has(key)) {
    memoryImageCache.delete(key);
  } else if (memoryImageCache.size >= MAX_MEMORY_CACHE) {
    const oldest = memoryImageCache.keys().next().value;
    if (oldest) memoryImageCache.delete(oldest);
  }
  memoryImageCache.set(key, url);
}

function loadNegCache(): Record<string, NegCacheEntry> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(NEG_CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveNegCache(cache: Record<string, NegCacheEntry>) {
  try {
    if (typeof localStorage === 'undefined') return;
    // Keep bounded to 1000 entries
    const entries = Object.entries(cache);
    if (entries.length > 1000) {
      entries.sort((a, b) => (b[1]?.checkedAt || 0) - (a[1]?.checkedAt || 0));
      cache = Object.fromEntries(entries.slice(0, 800));
    }
    localStorage.setItem(NEG_CACHE_STORAGE_KEY, JSON.stringify(cache));
  } catch {}
}

function loadPosBrowserCache(): Record<string, PosBrowserCacheEntry> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(POS_BROWSER_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePosBrowserCache(cache: Record<string, PosBrowserCacheEntry>) {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = Object.entries(cache);
    if (entries.length > 500) {
      entries.sort((a, b) => (b[1]?.checkedAt || 0) - (a[1]?.checkedAt || 0));
      cache = Object.fromEntries(entries.slice(0, 400));
    }
    localStorage.setItem(POS_BROWSER_CACHE_KEY, JSON.stringify(cache));
  } catch {}
}

export function clearArtistImageFrontendCache(): void {
  memoryImageCache.clear();
  inFlightRequests.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(NEG_CACHE_STORAGE_KEY);
      localStorage.removeItem(POS_BROWSER_CACHE_KEY);
    }
  } catch {}
}

export function getCachedArtistImage(artistName: string | null | undefined): string | null {
  if (isInvalidArtistName(artistName)) return null;
  const key = normalizeArtistKey(artistName!);
  return memoryImageCache.get(key) ?? null;
}

export function computeErrorBackoffMs(failureCount: number): number {
  const clamped = Math.max(1, Math.min(10, failureCount));
  return Math.min(MAX_ERROR_BACKOFF_MS, BASE_ERROR_BACKOFF_MS * Math.pow(2, clamped - 1));
}

async function acquireRateLimitedSlot(): Promise<void> {
  let release: () => void = () => {};
  const slot = new Promise<void>((res) => {
    release = res;
  });
  const prev = requestQueue;
  requestQueue = slot;
  try {
    await prev;
  } catch {}

  const elapsed = Date.now() - lastRequestTimestamp;
  if (elapsed < MIN_REQUEST_INTERVAL_MS) {
    await new Promise((r) => setTimeout(r, MIN_REQUEST_INTERVAL_MS - elapsed));
  }
  lastRequestTimestamp = Date.now();
  setTimeout(release, MIN_REQUEST_INTERVAL_MS);
}

const MUSIC_HINT_RE = /\b(singer|rapper|musician|band|duo|group|dj|producer|songwriter|composer|vocalist|rock|pop|hip[- ]hop|jazz|electronic|album|discography|musical)\b/i;

async function fetchWikipediaArtistImage(artistName: string): Promise<{ url: string | null; status: 'found' | 'not_found' | 'error' }> {
  const candidates = [
    artistName.trim().replace(/\s+/g, '_'),
    `${artistName.trim().replace(/\s+/g, '_')}_(musician)`,
    `${artistName.trim().replace(/\s+/g, '_')}_(band)`,
    `${artistName.trim().replace(/\s+/g, '_')}_(singer)`,
  ];

  let sawTransientError = false;
  for (let i = 0; i < candidates.length; i++) {
    const slug = encodeURIComponent(candidates[i]);
    const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const resp = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (resp.status === 429 || resp.status >= 500) {
        sawTransientError = true;
        break;
      }
      if (!resp.ok) continue;
      const data = await resp.json();
      if (data?.type === 'disambiguation') continue;
      const thumb = data?.thumbnail?.source || data?.originalimage?.source;
      if (!thumb || typeof thumb !== 'string') continue;

      // For untyped page title (i === 0), verify it's music-related if description/extract exists
      if (i === 0) {
        const desc = `${data?.description || ''} ${data?.extract || ''}`;
        if (desc.trim() && !MUSIC_HINT_RE.test(desc)) {
          continue;
        }
      }
      return { url: thumb, status: 'found' };
    } catch {
      clearTimeout(timer);
      sawTransientError = true;
      break;
    }
  }

  return { url: null, status: sawTransientError ? 'error' : 'not_found' };
}

/**
 * Fetches and locally caches an artist image from public APIs.
 * - In Tauri desktop: delegates to Rust backend (`get_artist_image`), which queries Deezer (matching Android)
 *   with Wikipedia fallback, persists JPEGs atomically to `app_data_dir/artist_images/`, and stores
 *   negative-cache / backoff entries in SQLite (`library.db`).
 * - In browser/Vitest fallback: uses rate-limited Wikipedia REST API with `localStorage` positive + negative cache.
 * - Respects `navigator.onLine === false` and `allowNetwork` flag for offline safety.
 */
export async function fetchArtistImage(
  artistName: string,
  options?: { forceRefresh?: boolean; allowNetwork?: boolean }
): Promise<string | null> {
  if (isInvalidArtistName(artistName)) return null;
  const trimmed = artistName.trim();
  const key = normalizeArtistKey(trimmed);
  const forceRefresh = options?.forceRefresh ?? false;
  const allowNetwork = options?.allowNetwork ?? true;

  if (!forceRefresh) {
    const mem = memoryImageCache.get(key);
    if (mem) return mem;
  }

  const existingReq = !forceRefresh ? inFlightRequests.get(key) : undefined;
  if (existingReq) return existingReq;

  const isTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);

  const task = (async (): Promise<string | null> => {
    if (isTauri) {
      try {
        const res = await invoke<string | null>('get_artist_image', {
          artistName: trimmed,
          forceRefresh,
          allowNetwork,
        });
        if (res) {
          setMemoryCache(key, res);
          return res;
        }
        return null;
      } catch {
        return null;
      }
    }

    // Browser / unit-test mode fallback
    const posCache = loadPosBrowserCache();
    if (!forceRefresh && posCache[key] && Date.now() - posCache[key].checkedAt < POSITIVE_BROWSER_TTL_MS) {
      setMemoryCache(key, posCache[key].url);
      return posCache[key].url;
    }

    const negCache = loadNegCache();
    const negEntry = negCache[key];
    if (!forceRefresh && negEntry && Date.now() < negEntry.retryAfter) {
      return null;
    }

    if (!allowNetwork || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return null;
    }

    await acquireRateLimitedSlot();
    const result = await fetchWikipediaArtistImage(trimmed);

    if (result.url) {
      setMemoryCache(key, result.url);
      posCache[key] = { url: result.url, checkedAt: Date.now() };
      savePosBrowserCache(posCache);
      if (negCache[key]) {
        delete negCache[key];
        saveNegCache(negCache);
      }
      return result.url;
    }

    const prevFailures = negEntry?.failureCount || 0;
    const nextFailures = result.status === 'error' ? prevFailures + 1 : 0;
    const retryAfter =
      result.status === 'not_found'
        ? Date.now() + NOT_FOUND_TTL_MS
        : Date.now() + computeErrorBackoffMs(nextFailures);

    negCache[key] = {
      status: result.status === 'error' ? 'error' : 'not_found',
      checkedAt: Date.now(),
      retryAfter,
      failureCount: nextFailures,
    };
    saveNegCache(negCache);
    return null;
  })();

  inFlightRequests.set(key, task);
  try {
    return await task;
  } finally {
    inFlightRequests.delete(key);
  }
}

/**
 * React hook resolving an artist portrait from public APIs + local disk/DB cache,
 * falling back cleanly to the artist's local track/album art while offline or unfound.
 */
export function useArtistImage(
  artistName: string | null | undefined,
  fallbackTrack: Track | null,
  options?: { maxSize?: number }
): ArtistImageResult {
  const autoFetchArtistImages = usePlayerStore((s) => s.autoFetchArtistImages);
  const fallbackArt = useTrackArt(fallbackTrack, {
    thumbnail: true,
    maxSize: options?.maxSize ?? 256,
  });

  const validName = !isInvalidArtistName(artistName) ? artistName!.trim() : null;
  const cached = validName ? getCachedArtistImage(validName) : null;

  const [fetchedUrl, setFetchedUrl] = useState<string | null>(cached);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  useEffect(() => {
    if (!validName) {
      setFetchedUrl(null);
      setIsLoading(false);
      return;
    }

    const immediate = getCachedArtistImage(validName);
    if (immediate) {
      setFetchedUrl(immediate);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    fetchArtistImage(validName, { allowNetwork: autoFetchArtistImages })
      .then((url) => {
        if (!cancelled) {
          setFetchedUrl(url);
          setIsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetchedUrl(null);
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [validName, autoFetchArtistImages]);

  if (fetchedUrl) {
    return { imageUrl: fetchedUrl, isArtistPhoto: true, isLoading: false };
  }
  return { imageUrl: fallbackArt, isArtistPhoto: false, isLoading };
}
