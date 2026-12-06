import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  hasNonLatinScript,
  computeLyricsCacheKey,
  setRomanizerBatchMode,
  isRomanizerBatchMode,
} from '../utils/japaneseRomanizer';

describe('japaneseRomanizer cache and gating', () => {
  beforeEach(() => {
    setRomanizerBatchMode(false);
  });

  it('detects non-Latin scripts accurately and skips pure Latin lyrics', () => {
    expect(hasNonLatinScript(['Hello world', 'Never gonna give you up'])).toBe(false);
    expect(hasNonLatinScript(['こんにちは世界'])).toBe(true);
    expect(hasNonLatinScript(['사랑해요'])).toBe(true);
    expect(hasNonLatinScript(['你好世界'])).toBe(true);
    expect(hasNonLatinScript(['Привет мир'])).toBe(true);
  });

  it('produces deterministic cache keys that change when lyrics or inferWordSync change', () => {
    const k1 = computeLyricsCacheKey('track-1', '[00:01.00] 夢', false);
    const k2 = computeLyricsCacheKey('track-1', '[00:01.00] 夢', false);
    const k3 = computeLyricsCacheKey('track-1', '[00:01.00] 愛', false);
    const k4 = computeLyricsCacheKey('track-1', '[00:01.00] 夢', true);

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(k4);
  });

  it('toggles batch mode for WordSyncedLyricsFinder', () => {
    expect(isRomanizerBatchMode()).toBe(false);
    setRomanizerBatchMode(true);
    expect(isRomanizerBatchMode()).toBe(true);
    setRomanizerBatchMode(false);
    expect(isRomanizerBatchMode()).toBe(false);
  });
});
