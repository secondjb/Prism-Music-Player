import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  hasNonLatinScript,
  computeLyricsContentHash,
  computeLyricsCacheKey,
  applyCompactRomanization,
  extractCompactRomanization,
  enrichLyricsWithCache,
  setRomanizerBatchMode,
  isRomanizerBatchMode,
  setRomanizerWorkerFactory,
  terminateRomanizerWorker,
  isRomanizerWorkerActive,
  clearRomanizerMemCache,
  getDefaultDictPath,
  type CompactRomanizationV1,
  type RomanizerWorkerLike,
} from '../utils/japaneseRomanizer';
import type { ParsedLyricLine } from '../utils/lyricsParser';
import type {
  RomanizerWorkerRequest,
  RomanizerWorkerResponse,
} from '../workers/romanizer.worker';

class FakeRomanizerWorker implements RomanizerWorkerLike {
  onmessage: ((ev: MessageEvent<RomanizerWorkerResponse>) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  posted: RomanizerWorkerRequest[] = [];
  terminated = false;

  postMessage(message: RomanizerWorkerRequest): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  respond(response: RomanizerWorkerResponse): void {
    this.onmessage?.({ data: response } as MessageEvent<RomanizerWorkerResponse>);
  }
}

function makeLine(overrides: Partial<ParsedLyricLine> = {}): ParsedLyricLine {
  return {
    id: '0-1000',
    timeMs: 1000,
    startSecs: 1,
    durationMs: 2000,
    durationSecs: 2,
    content: '夢を見ていた',
    syllables: [],
    hasSyllables: false,
    hasExplicitSyllables: false,
    ...overrides,
  };
}

describe('japaneseRomanizer compact storage and ephemeral worker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearRomanizerMemCache();
    setRomanizerBatchMode(false);
    terminateRomanizerWorker();
    setRomanizerWorkerFactory(null);
  });

  afterEach(() => {
    terminateRomanizerWorker();
    setRomanizerWorkerFactory(null);
    clearRomanizerMemCache();
    setRomanizerBatchMode(false);
    vi.useRealTimers();
  });

  it('detects non-Latin scripts accurately and skips pure Latin lyrics', () => {
    expect(hasNonLatinScript(['Hello world', 'Never gonna give you up'])).toBe(false);
    expect(hasNonLatinScript(['こんにちは世界'])).toBe(true);
    expect(hasNonLatinScript(['사랑해요'])).toBe(true);
    expect(hasNonLatinScript(['你好世界'])).toBe(true);
    expect(hasNonLatinScript(['Привет мир'])).toBe(true);
  });

  it('produces content-addressed v2 hashes invariant to trackId and inferWordSync', () => {
    const h1 = computeLyricsContentHash('[00:01.00] 夢');
    const h2 = computeLyricsContentHash('[00:01.00] 夢');
    const h3 = computeLyricsContentHash('[00:01.00] 愛');

    expect(h1).toMatch(/^v2:\d+:[0-9a-f]+$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    const k1 = computeLyricsCacheKey('track-1', '[00:01.00] 夢', false);
    const k2 = computeLyricsCacheKey('track-2', '[00:01.00] 夢', true);
    const k3 = computeLyricsCacheKey('track-1', '[00:01.00] 愛', false);

    expect(k1).toBe(h1);
    expect(k2).toBe(h1);
    expect(k3).toBe(h3);
  });

  it('round-trips compact overlays with extractCompactRomanization and applyCompactRomanization', () => {
    const explicitLine = makeLine({
      id: '0-1000',
      content: '夢を見て',
      hasSyllables: true,
      hasExplicitSyllables: true,
      romanized: 'yume wo mite',
      syllables: [
        { timeMs: 1000, durationMs: 500, text: '夢', romanizedText: 'yume' },
        { timeMs: 1500, durationMs: 500, text: 'を', romanizedText: 'wo' },
        { timeMs: 2000, durationMs: 500, text: '見て', romanizedText: 'mite' },
      ],
    });
    const plainRomLine = makeLine({
      id: '1-3000',
      timeMs: 3000,
      content: '愛している',
      romanized: 'aishite iru',
    });
    const latinLine = makeLine({
      id: '2-5000',
      timeMs: 5000,
      content: 'Hello world',
    });

    const compact = extractCompactRomanization([explicitLine, plainRomLine, latinLine]);
    expect(compact).toEqual({
      v: 1,
      n: 3,
      l: [['yume wo mite', ['yume', 'wo', 'mite']], 'aishite iru', null],
    });

    const rawLines = [
      makeLine({
        id: '0-1000',
        content: '夢を見て',
        hasSyllables: true,
        hasExplicitSyllables: true,
        syllables: [
          { timeMs: 1000, durationMs: 500, text: '夢' },
          { timeMs: 1500, durationMs: 500, text: 'を' },
          { timeMs: 2000, durationMs: 500, text: '見て' },
        ],
      }),
      makeLine({ id: '1-3000', timeMs: 3000, content: '愛している' }),
      makeLine({ id: '2-5000', timeMs: 5000, content: 'Hello world' }),
    ];

    const applied = applyCompactRomanization(rawLines, compact);
    expect(applied).not.toBeNull();
    expect(applied![0].romanized).toBe('yume wo mite');
    expect(applied![0].syllables.map((s) => s.romanizedText)).toEqual(['yume', 'wo', 'mite']);
    expect(applied![1].romanized).toBe('aishite iru');
    expect(applied![2].romanized).toBeUndefined();
  });

  it('guards against line-count mismatch and explicit syllable-count drift', () => {
    const compact: CompactRomanizationV1 = {
      v: 1,
      n: 2,
      l: [['yume wo', ['yume', 'wo']], 'ai'],
    };

    // Line-count mismatch returns null (treated as cache miss)
    expect(applyCompactRomanization([makeLine()], compact)).toBeNull();

    // Explicit syllable count drift falls back cleanly to line.romanized without corrupting syllables
    const mismatched = applyCompactRomanization(
      [
        makeLine({
          content: '夢を見て',
          hasSyllables: true,
          hasExplicitSyllables: true,
          syllables: [{ timeMs: 1000, durationMs: 500, text: '夢を見て' }],
        }),
        makeLine({ content: '愛' }),
      ],
      compact
    );
    expect(mismatched).not.toBeNull();
    expect(mismatched![0].romanized).toBe('yume wo');
    expect(mismatched![0].syllables[0].romanizedText).toBeUndefined();
    expect(mismatched![1].romanized).toBe('ai');
  });

  it('deduplicates concurrent in-flight worker requests for the same content hash', async () => {
    const workers: FakeRomanizerWorker[] = [];
    setRomanizerWorkerFactory(() => {
      const w = new FakeRomanizerWorker();
      workers.push(w);
      return w;
    });

    const lines = [makeLine({ content: '夢を見ていた' })];
    const p1 = enrichLyricsWithCache('track-a', '[00:01.00] 夢を見ていた', lines, false);
    const p2 = enrichLyricsWithCache('track-b', '[00:01.00] 夢を見ていた', lines, true);

    // Allow microtasks for SQLite check to finish
    await Promise.resolve();
    await Promise.resolve();

    expect(workers).toHaveLength(1);
    expect(workers[0].posted).toHaveLength(1);
    expect(isRomanizerWorkerActive()).toBe(true);

    workers[0].respond({
      id: workers[0].posted[0].id,
      compact: { v: 1, n: 1, l: ['yume wo mite ita'] },
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1[0].romanized).toBe('yume wo mite ita');
    expect(r2[0].romanized).toBe('yume wo mite ita');
  });

  it('terminates cleanly on terminateRomanizerWorker() and settles pending requests without hanging', async () => {
    let createdWorker: FakeRomanizerWorker | null = null;
    setRomanizerWorkerFactory(() => {
      createdWorker = new FakeRomanizerWorker();
      return createdWorker;
    });

    const lines = [makeLine({ content: '愛している' })];
    const pendingPromise = enrichLyricsWithCache('track-x', '[00:01.00] 愛している', lines, false);

    await Promise.resolve();
    await Promise.resolve();

    expect(isRomanizerWorkerActive()).toBe(true);
    expect(createdWorker).not.toBeNull();

    terminateRomanizerWorker();

    expect(isRomanizerWorkerActive()).toBe(false);
    expect(createdWorker!.terminated).toBe(true);

    // Should resolve cleanly to un-romanized lines rather than hanging
    const result = await pendingPromise;
    expect(result).toEqual(lines);
  });

  it('auto-terminates after 15s idle and suppresses termination during batch mode', async () => {
    let createdWorker: FakeRomanizerWorker | null = null;
    setRomanizerWorkerFactory(() => {
      createdWorker = new FakeRomanizerWorker();
      return createdWorker;
    });

    setRomanizerBatchMode(true);
    expect(isRomanizerBatchMode()).toBe(true);

    const lines = [makeLine({ content: '桜が咲いた' })];
    const p = enrichLyricsWithCache('track-sakura', '[00:01.00] 桜が咲いた', lines, false);

    await Promise.resolve();
    await Promise.resolve();

    createdWorker!.respond({
      id: createdWorker!.posted[0].id,
      compact: { v: 1, n: 1, l: ['sakura ga saita'] },
    });

    const res = await p;
    expect(res[0].romanized).toBe('sakura ga saita');
    expect(isRomanizerWorkerActive()).toBe(true);

    // Idle timeout must NOT fire while batch mode is active
    vi.advanceTimersByTime(30_000);
    expect(isRomanizerWorkerActive()).toBe(true);
    expect(createdWorker!.terminated).toBe(false);

    // Leaving batch mode schedules the 15s idle auto-terminate
    setRomanizerBatchMode(false);
    expect(isRomanizerBatchMode()).toBe(false);

    vi.advanceTimersByTime(14_999);
    expect(isRomanizerWorkerActive()).toBe(true);

    vi.advanceTimersByTime(1);
    expect(isRomanizerWorkerActive()).toBe(false);
    expect(createdWorker!.terminated).toBe(true);
  });

  it('returns a root-relative dictPath without URL scheme so Kuromoji slash-collapsing cannot break it', () => {
    const dictPath = getDefaultDictPath();
    expect(dictPath.startsWith('/')).toBe(true);
    expect(dictPath).not.toContain('://');
    expect(dictPath.endsWith('/dict')).toBe(true);
  });
});
