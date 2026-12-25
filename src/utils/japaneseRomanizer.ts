import { invoke } from '@tauri-apps/api/core';
import type { ParsedLyricLine } from './lyricsParser';
import type {
  RomanizerWorkerRequest,
  RomanizerWorkerResponse,
} from '../workers/romanizer.worker';

/**
 * Compact overlay storing ONLY romanization diffs (no timestamps/IDs/original text).
 * Tuple form:
 *   - string: line-level romanized text (no explicit syllables)
 *   - [lineRom, syllableRoms[]]: line-level romanized text + per-explicit-syllable romanizations
 *   - null: line is Latin or unchanged
 */
export interface CompactRomanizationV1 {
  v: 1;
  n: number;
  l: Array<string | [string, Array<string | null>] | null>;
}

export interface RomanizerWorkerLike {
  postMessage(message: RomanizerWorkerRequest): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent<RomanizerWorkerResponse>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
}

export type RomanizerWorkerFactory = () => RomanizerWorkerLike;

const IDLE_TERMINATE_MS = 15_000;
const MAX_MEM_ROMANIZED_CACHE = 10;

const NON_LATIN_SCRIPT_REGEX =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\u1100-\u11ff\u0400-\u04ff]/;

export const KANJI_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
export const KANA_REGEX = /[\u3040-\u30ff]/;
export const HANGUL_REGEX = /[\uac00-\ud7af]/;
export const RUBY_REGEX = /<ruby>(.*?)<rp>\(<\/rp><rt>(.*?)<\/rt><rp>\)<\/rp><\/ruby>/g;

let workerFactory: RomanizerWorkerFactory | null = null;
let worker: RomanizerWorkerLike | null = null;
let nextRequestId = 1;
let idleTerminateTimer: ReturnType<typeof setTimeout> | null = null;
let batchModeActive = false;

const pendingRequests = new Map<
  number,
  { resolve: (compact: CompactRomanizationV1 | null) => void; reject: (err: Error) => void }
>();
const inFlightByHash = new Map<string, Promise<CompactRomanizationV1 | null>>();
const memRomanizedCache = new Map<string, CompactRomanizationV1>();

export function normalizeLyricsText(text: string): string {
  if (!text) return '';
  return text.normalize('NFKC');
}

export function hasNonLatinScript(lines: string[]): boolean {
  for (let i = 0; i < lines.length; i++) {
    if (NON_LATIN_SCRIPT_REGEX.test(lines[i])) return true;
  }
  return false;
}

/**
 * Content-only cache key (`v2:<length>:<fnv1a32Hex>`).
 * Independent of `trackId` and `inferWordSync` so identical lyrics across duplicates,
 * re-scans, or windows share a single compact cache entry.
 */
export function computeLyricsContentHash(rawLrc: string): string {
  const normalized = normalizeLyricsText(rawLrc);
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `v2:${normalized.length}:${(hash >>> 0).toString(16)}`;
}

/**
 * Backwards-compatible wrapper that delegates to content-only hashing
 * (ignores `trackId` and `inferWordSync`).
 */
export function computeLyricsCacheKey(
  _trackId: string,
  rawLrc: string,
  _inferWordSync?: boolean
): string {
  return computeLyricsContentHash(rawLrc);
}

/**
 * Pure rehydration of `ParsedLyricLine[]` using a `CompactRomanizationV1` overlay.
 * Returns `null` if line count or schema version mismatches (caller treats as cache miss).
 * For tuple entries, only maps per-syllable `romanizedText` when `line.hasExplicitSyllables`
 * is true and syllable counts match; otherwise falls back cleanly to `line.romanized`.
 */
export function applyCompactRomanization(
  formatted: ParsedLyricLine[],
  compact: CompactRomanizationV1
): ParsedLyricLine[] | null {
  if (
    !compact ||
    compact.v !== 1 ||
    !Array.isArray(compact.l) ||
    formatted.length !== compact.n ||
    compact.l.length !== compact.n
  ) {
    return null;
  }

  return formatted.map((line, idx) => {
    const normContent = normalizeLyricsText(line.content);
    const entry = compact.l[idx];

    if (entry === null || entry === undefined) {
      return normContent === line.content ? line : { ...line, content: normContent };
    }

    if (typeof entry === 'string') {
      return {
        ...line,
        content: normContent,
        romanized: entry !== normContent ? entry : undefined,
      };
    }

    if (Array.isArray(entry)) {
      const [lineRom, syllableRoms] = entry;
      const romanized =
        typeof lineRom === 'string' && lineRom.length > 0 && lineRom !== normContent
          ? lineRom
          : undefined;

      if (
        line.hasExplicitSyllables &&
        Array.isArray(syllableRoms) &&
        line.syllables.length === syllableRoms.length
      ) {
        const syllables = line.syllables.map((syl, sIdx) => {
          const sylNorm = normalizeLyricsText(syl.text);
          const romText = syllableRoms[sIdx];
          return {
            ...syl,
            text: sylNorm,
            romanizedText:
              typeof romText === 'string' && romText.length > 0 ? romText : undefined,
          };
        });
        return {
          ...line,
          content: normContent,
          romanized,
          syllables,
        };
      }

      // Syllable count drifted or inferred word-sync line: keep line-level romanized safely
      return {
        ...line,
        content: normContent,
        romanized,
      };
    }

    return normContent === line.content ? line : { ...line, content: normContent };
  });
}

/**
 * Extracts a `CompactRomanizationV1` overlay from enriched `ParsedLyricLine[]`.
 */
export function extractCompactRomanization(enriched: ParsedLyricLine[]): CompactRomanizationV1 {
  const l: CompactRomanizationV1['l'] = enriched.map((line) => {
    const normContent = normalizeLyricsText(line.content);
    const hasRom =
      typeof line.romanized === 'string' &&
      line.romanized.length > 0 &&
      line.romanized !== normContent;
    const hasExplicit = Boolean(line.hasExplicitSyllables) && line.syllables.length > 0;
    const sylRoms = hasExplicit
      ? line.syllables.map((s) =>
          typeof s.romanizedText === 'string' && s.romanizedText.length > 0
            ? s.romanizedText
            : null
        )
      : null;
    const hasAnySylRom = Boolean(sylRoms && sylRoms.some((s) => s !== null));

    if (!hasRom && !hasAnySylRom) return null;
    if (sylRoms && hasAnySylRom) {
      return [hasRom ? line.romanized! : normContent, sylRoms];
    }
    return line.romanized ?? null;
  });

  return { v: 1, n: enriched.length, l };
}

export function setRomanizerWorkerFactory(factory: RomanizerWorkerFactory | null): void {
  workerFactory = factory;
}

export function isRomanizerWorkerActive(): boolean {
  return worker !== null;
}

export function clearRomanizerMemCache(): void {
  memRomanizedCache.clear();
}

export function setRomanizerBatchMode(active: boolean): void {
  batchModeActive = active;
  if (active && idleTerminateTimer) {
    clearTimeout(idleTerminateTimer);
    idleTerminateTimer = null;
  } else if (!active) {
    scheduleIdleTerminate();
  }
}

export function isRomanizerBatchMode(): boolean {
  return batchModeActive;
}

function rejectAllPending(reason: string): void {
  if (pendingRequests.size === 0) return;
  const err = new Error(reason);
  const entries = Array.from(pendingRequests.values());
  pendingRequests.clear();
  for (const pending of entries) {
    pending.reject(err);
  }
}

/**
 * Deterministically destroys the ephemeral romanizer Web Worker (returning OS RAM)
 * and immediately rejects any pending requests so callers never hang.
 */
export function terminateRomanizerWorker(): void {
  if (idleTerminateTimer) {
    clearTimeout(idleTerminateTimer);
    idleTerminateTimer = null;
  }

  if (worker) {
    const activeWorker = worker;
    worker = null;
    activeWorker.onmessage = null;
    activeWorker.onerror = null;
    activeWorker.terminate();
  }

  inFlightByHash.clear();
  rejectAllPending('Romanizer worker terminated');
}

/** Backwards-compatible alias for `terminateRomanizerWorker`. */
export const unloadRomanizerEngines = terminateRomanizerWorker;

function scheduleIdleTerminate(): void {
  if (batchModeActive || pendingRequests.size > 0 || !worker) return;
  if (idleTerminateTimer) clearTimeout(idleTerminateTimer);
  idleTerminateTimer = setTimeout(() => {
    idleTerminateTimer = null;
    if (!batchModeActive && pendingRequests.size === 0 && worker) {
      terminateRomanizerWorker();
    }
  }, IDLE_TERMINATE_MS);
}

function setMemRomanizedCache(key: string, compact: CompactRomanizationV1): void {
  if (memRomanizedCache.has(key)) memRomanizedCache.delete(key);
  else if (memRomanizedCache.size >= MAX_MEM_ROMANIZED_CACHE) {
    const oldest = memRomanizedCache.keys().next().value;
    if (oldest) memRomanizedCache.delete(oldest);
  }
  memRomanizedCache.set(key, compact);
}

export function getDefaultDictPath(): string {
  if (typeof window === 'undefined') return '/dict';
  try {
    // Use pathname (not .href) because Kuromoji's DictionaryLoader joins paths with
    // `.replace(/\/{1,}/g, '/')`, which mangles `http://` or `tauri://` into `http:/`.
    const pathname = new URL('./dict', window.location.href).pathname;
    return pathname.startsWith('/') ? pathname : `/${pathname}`;
  } catch {
    return '/dict';
  }
}

function getOrCreateWorker(): RomanizerWorkerLike {
  if (worker) return worker;

  const created: RomanizerWorkerLike = workerFactory
    ? workerFactory()
    : new Worker(new URL('../workers/romanizer.worker.ts', import.meta.url), {
        type: 'module',
      });

  created.onmessage = (ev: MessageEvent<RomanizerWorkerResponse>) => {
    const data = ev.data;
    if (!data || typeof data.id !== 'number') return;
    const pending = pendingRequests.get(data.id);
    if (!pending) return;
    pendingRequests.delete(data.id);
    if (data.error) {
      pending.reject(new Error(data.error));
    } else {
      pending.resolve(data.compact ?? null);
    }
  };

  created.onerror = (ev: ErrorEvent) => {
    const msg = ev?.message || 'Romanizer worker error';
    if (worker === created) {
      worker = null;
    }
    created.onmessage = null;
    created.onerror = null;
    try {
      created.terminate();
    } catch {
      // ignore
    }
    inFlightByHash.clear();
    rejectAllPending(msg);
  };

  worker = created;
  return created;
}

async function readCompactFromSqlite(cacheKey: string): Promise<CompactRomanizationV1 | null> {
  if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) {
    return null;
  }
  try {
    const diskJson = await invoke<string | null>('get_cached_romanized_lyrics', { cacheKey });
    if (!diskJson) return null;
    const parsed = JSON.parse(diskJson) as CompactRomanizationV1;
    if (parsed && parsed.v === 1 && Array.isArray(parsed.l) && typeof parsed.n === 'number') {
      return parsed;
    }
  } catch {
    // Treat corrupt/legacy cache as miss
  }
  return null;
}

function saveCompactToSqlite(cacheKey: string, compact: CompactRomanizationV1): void {
  if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) {
    return;
  }
  invoke('save_cached_romanized_lyrics', {
    cacheKey,
    payloadJson: JSON.stringify(compact),
  }).catch(() => {});
}

function runWorkerRomanization(
  cacheKey: string,
  formatted: ParsedLyricLine[]
): Promise<CompactRomanizationV1 | null> {
  const existing = inFlightByHash.get(cacheKey);
  if (existing) {
    return existing;
  }

  if (idleTerminateTimer) {
    clearTimeout(idleTerminateTimer);
    idleTerminateTimer = null;
  }

  const requestLines = formatted.map((line) => ({
    content: line.content,
    explicitSyllables: line.hasExplicitSyllables ? line.syllables.map((s) => s.text) : [],
  }));
  const dictPath = getDefaultDictPath();

  const promise = new Promise<CompactRomanizationV1 | null>((resolve, reject) => {
    let w: RomanizerWorkerLike;
    try {
      w = getOrCreateWorker();
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const id = nextRequestId++;
    pendingRequests.set(id, { resolve, reject });

    try {
      w.postMessage({ id, lines: requestLines, dictPath });
    } catch (err) {
      pendingRequests.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  }).finally(() => {
    if (inFlightByHash.get(cacheKey) === promise) {
      inFlightByHash.delete(cacheKey);
    }
    scheduleIdleTerminate();
  });

  inFlightByHash.set(cacheKey, promise);
  return promise;
}

export interface EnrichLyricsOptions {
  /** Optional delay before spawning a worker on cache miss, re-checking SQLite once after waiting. */
  deferMs?: number;
}

export async function enrichLyricsWithCache(
  _trackId: string,
  rawLrc: string,
  formatted: ParsedLyricLine[],
  _inferWordSync: boolean,
  options?: EnrichLyricsOptions
): Promise<ParsedLyricLine[]> {
  const allContents = formatted.map((l) => l.content);
  if (!hasNonLatinScript(allContents)) {
    return formatted;
  }

  const cacheKey = computeLyricsContentHash(rawLrc);

  // 1. Bounded in-memory LRU check
  const memHit = memRomanizedCache.get(cacheKey);
  if (memHit) {
    const applied = applyCompactRomanization(formatted, memHit);
    if (applied) {
      setMemRomanizedCache(cacheKey, memHit);
      return applied;
    }
    memRomanizedCache.delete(cacheKey);
  }

  // 2. Persistent SQLite compact cache check
  const diskHit = await readCompactFromSqlite(cacheKey);
  if (diskHit) {
    const applied = applyCompactRomanization(formatted, diskHit);
    if (applied) {
      setMemRomanizedCache(cacheKey, diskHit);
      return applied;
    }
  }

  // 3. Optional brief yield (used by popout window) to avoid dual-worker races
  if (options?.deferMs && options.deferMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, options.deferMs));

    const deferredMem = memRomanizedCache.get(cacheKey);
    if (deferredMem) {
      const applied = applyCompactRomanization(formatted, deferredMem);
      if (applied) {
        setMemRomanizedCache(cacheKey, deferredMem);
        return applied;
      }
    }

    const deferredDisk = await readCompactFromSqlite(cacheKey);
    if (deferredDisk) {
      const applied = applyCompactRomanization(formatted, deferredDisk);
      if (applied) {
        setMemRomanizedCache(cacheKey, deferredDisk);
        return applied;
      }
    }
  }

  // 4. Compute via ephemeral self-destructing Web Worker
  try {
    const compact = await runWorkerRomanization(cacheKey, formatted);
    if (!compact) return formatted;
    const applied = applyCompactRomanization(formatted, compact);
    if (!applied) return formatted;
    setMemRomanizedCache(cacheKey, compact);
    saveCompactToSqlite(cacheKey, compact);
    return applied;
  } catch {
    // Worker terminated mid-flight or failed; degrade cleanly without hanging
    return formatted;
  }
}
