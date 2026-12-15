import { beforeEach, describe, expect, it, vi } from 'vitest';

const memStore = new Map<string, string>();
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = {
    getItem: (key: string) => memStore.get(key) ?? null,
    setItem: (key: string, value: string) => memStore.set(key, value),
    removeItem: (key: string) => memStore.delete(key),
    clear: () => memStore.clear(),
    key: (i: number) => Array.from(memStore.keys())[i] ?? null,
    get length() {
      return memStore.size;
    },
  } as any;
}

if (typeof globalThis.window === 'undefined') {
  (globalThis as any).window = {};
}

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));

import {
  clearArtistImageFrontendCache,
  computeErrorBackoffMs,
  fetchArtistImage,
  getCachedArtistImage,
} from '../utils/artistImageFetcher';

describe('Artist Image Fetcher & Local Cache', () => {
  beforeEach(() => {
    memStore.clear();
    invokeMock.mockReset();
    clearArtistImageFrontendCache();
    delete (globalThis.window as any).__TAURI_INTERNALS__;
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true },
      configurable: true,
    });
  });

  it('rejects empty and placeholder artist names immediately', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as any;

    expect(await fetchArtistImage('')).toBeNull();
    expect(await fetchArtistImage('Unknown Artist')).toBeNull();
    expect(await fetchArtistImage('<unknown>')).toBeNull();
    expect(await fetchArtistImage('Various Artists')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fetches from public API in browser mode, caches in memory and localStorage', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        type: 'standard',
        description: 'French electronic music duo',
        thumbnail: { source: 'https://upload.wikimedia.org/daft_punk.jpg' },
      }),
    });
    globalThis.fetch = fetchMock as any;

    const first = await fetchArtistImage('Daft Punk');
    expect(first).toBe('https://upload.wikimedia.org/daft_punk.jpg');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getCachedArtistImage('daft   punk')).toBe('https://upload.wikimedia.org/daft_punk.jpg');

    // Second call uses memory cache without hitting network
    const second = await fetchArtistImage('Daft Punk');
    expect(second).toBe('https://upload.wikimedia.org/daft_punk.jpg');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('caches misses negatively and avoids repeated network calls within retry window', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    });
    globalThis.fetch = fetchMock as any;

    const first = await fetchArtistImage('Nonexistent Indie Band 999');
    expect(first).toBeNull();
    const initialCalls = fetchMock.mock.calls.length;
    expect(initialCalls).toBeGreaterThan(0);

    // Subsequent call must be short-circuited by negative cache
    const second = await fetchArtistImage('Nonexistent Indie Band 999');
    expect(second).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(initialCalls);
  });

  it('respects offline state (navigator.onLine === false) and exponential backoff bounds', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: false },
      configurable: true,
    });
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as any;

    expect(await fetchArtistImage('Coldplay')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    expect(computeErrorBackoffMs(1)).toBe(5 * 60 * 1000);
    expect(computeErrorBackoffMs(2)).toBe(10 * 60 * 1000);
    expect(computeErrorBackoffMs(20)).toBe(24 * 60 * 60 * 1000);
  });

  it('delegates to Tauri get_artist_image command when __TAURI_INTERNALS__ is present', async () => {
    (globalThis.window as any).__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValueOnce('data:image/jpeg;base64,MOCKDATA');

    const img = await fetchArtistImage('Tyler, The Creator');
    expect(img).toBe('data:image/jpeg;base64,MOCKDATA');
    expect(invokeMock).toHaveBeenCalledWith('get_artist_image', {
      artistName: 'Tyler, The Creator',
      forceRefresh: false,
      allowNetwork: true,
    });

    // Cached in frontend memory for subsequent lookups
    const cached = await fetchArtistImage('tyler, the creator');
    expect(cached).toBe('data:image/jpeg;base64,MOCKDATA');
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
