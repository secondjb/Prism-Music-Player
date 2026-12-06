import { describe, it, expect } from 'vitest';
import {
  buildLyricTimingIndex,
  computeActiveLyricState,
  InterludeGap,
} from '../components/lyrics/types';
import { ParsedLyricLine } from '../utils/lyricsParser';

const makeLine = (
  id: string,
  startSecs: number,
  durationSecs: number,
  content: string
): ParsedLyricLine => ({
  id,
  timeMs: startSecs * 1000,
  startSecs,
  durationMs: durationSecs * 1000,
  durationSecs,
  content,
  hasSyllables: false,
  syllables: [],
});

describe('buildLyricTimingIndex & computeActiveLyricState', () => {
  const lines: ParsedLyricLine[] = [
    makeLine('l0', 5, 3, 'First vocal line'),
    makeLine('l1', 6.0, 3, 'Overlapping second line'),
    makeLine('l2', 18, 3, 'After interlude line'),
  ];

  const interludes: InterludeGap[] = [
    { key: 'intro', startSecs: 0, endSecs: 5, insertIndex: 0 },
    { key: 'mid', startSecs: 9.0, endSecs: 18, insertIndex: 2 },
  ];

  it('produces identical results with and without precomputed LyricTimingIndex', () => {
    const index = buildLyricTimingIndex(lines, interludes);
    const sampleTimes = [0, 2.5, 5, 6.5, 8, 10.4, 12, 18.5, 21.5, 25];

    for (const t of sampleTimes) {
      const unindexed = computeActiveLyricState(t, lines, interludes);
      const indexed = computeActiveLyricState(t, lines, interludes, index);
      expect(indexed).toEqual(unindexed);
    }
  });

  it('detects intro interlude, overlapping lines, mid interlude, and grace period', () => {
    const index = buildLyricTimingIndex(lines, interludes);

    expect(computeActiveLyricState(2, lines, interludes, index)).toEqual({
      activeIndex: -1,
      activeLinesKey: '',
      activeInterludeKey: 'intro',
      isCurrentLinePassed: false,
    });

    expect(computeActiveLyricState(6.5, lines, interludes, index)).toEqual({
      activeIndex: 1,
      activeLinesKey: '0,1',
      activeInterludeKey: null,
      isCurrentLinePassed: false,
    });

    expect(computeActiveLyricState(12, lines, interludes, index)).toEqual({
      activeIndex: 1,
      activeLinesKey: '',
      activeInterludeKey: 'mid',
      isCurrentLinePassed: true,
    });

    expect(computeActiveLyricState(25, lines, interludes, index)).toEqual({
      activeIndex: 2,
      activeLinesKey: '',
      activeInterludeKey: null,
      isCurrentLinePassed: true,
    });
  });
});
