// Shim `window` so Kuromoji's browser analyzer path executes inside a Web Worker.
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = globalThis;
}

import type { CompactRomanizationV1 } from '../utils/japaneseRomanizer';

export interface RomanizerWorkerLineInput {
  content: string;
  explicitSyllables: string[];
}

export interface RomanizerWorkerRequest {
  id: number;
  lines: RomanizerWorkerLineInput[];
  dictPath: string;
}

export interface RomanizerWorkerResponse {
  id: number;
  compact?: CompactRomanizationV1;
  error?: string;
}

const NON_LATIN_SCRIPT_REGEX =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\u1100-\u11ff\u0400-\u04ff]/;
const KANJI_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const KANA_REGEX = /[\u3040-\u30ff]/;
const HANGUL_REGEX = /[\uac00-\ud7af]/;
const RUBY_REGEX = /<ruby>(.*?)<rp>\(<\/rp><rt>(.*?)<\/rt><rp>\)<\/rp><\/ruby>/g;

let kuroshiroInstance: any = null;
let kuroshiroPromise: Promise<any> | null = null;
let kuroshiroDictPath: string | null = null;

let lyricRomanizerModPromise: Promise<any> | null = null;
let sharedRomanizerPromise: Promise<any> | null = null;
let sharedRomanizerDictPath: string | null = null;

let transliterateFn: ((text: string) => string) | null = null;

function normalizeLyricsText(text: string): string {
  if (!text) return '';
  return text.normalize('NFKC');
}

async function getTransliterate(): Promise<(text: string) => string> {
  if (!transliterateFn) {
    const mod = await import('transliteration');
    transliterateFn = mod.transliterate;
  }
  return transliterateFn;
}

async function getKuroshiro(dictPath: string): Promise<any> {
  if (kuroshiroInstance && kuroshiroDictPath === dictPath) return kuroshiroInstance;
  if (!kuroshiroPromise || kuroshiroDictPath !== dictPath) {
    kuroshiroDictPath = dictPath;
    kuroshiroInstance = null;
    kuroshiroPromise = (async () => {
      const [KuroshiroMod, KuromojiMod] = await Promise.all([
        import('@sglkc/kuroshiro'),
        import('@sglkc/kuroshiro-analyzer-kuromoji'),
      ]);
      const Kuroshiro = (KuroshiroMod as any).default || KuroshiroMod;
      const KuromojiAnalyzer = (KuromojiMod as any).default || KuromojiMod;
      const k = new Kuroshiro();
      const a = new KuromojiAnalyzer({ dictPath });
      await k.init(a);
      kuroshiroInstance = k;
      return k;
    })().catch((err) => {
      kuroshiroPromise = null;
      kuroshiroDictPath = null;
      throw err;
    });
  }
  return kuroshiroPromise;
}

async function getLyricRomanizerModule(): Promise<any> {
  if (!lyricRomanizerModPromise) {
    lyricRomanizerModPromise = import('lyric-romanizer').catch((err) => {
      lyricRomanizerModPromise = null;
      throw err;
    });
  }
  return lyricRomanizerModPromise;
}

async function getSharedRomanizer(japaneseDictPath: string): Promise<any> {
  if (!sharedRomanizerPromise || sharedRomanizerDictPath !== japaneseDictPath) {
    sharedRomanizerDictPath = japaneseDictPath;
    sharedRomanizerPromise = getLyricRomanizerModule()
      .then((mod) => mod.createRomanizer({ japaneseDictPath }))
      .catch((err) => {
        sharedRomanizerPromise = null;
        sharedRomanizerDictPath = null;
        throw err;
      });
  }
  return sharedRomanizerPromise;
}

interface RubyPart {
  kanji: string;
  kana: string;
}

function splitRuby(kanji: string, kana: string): RubyPart[] {
  if (kanji.length <= 1) return [{ kanji, kana }];

  // 2-kanji compound with 4-kana reading (e.g. 関係 -> かん・けい, 曖昧 -> あい・まい)
  if (kanji.length === 2 && kana.length === 4) {
    return [
      { kanji: kanji[0], kana: kana.slice(0, 2) },
      { kanji: kanji[1], kana: kana.slice(2) },
    ];
  }

  // 2-kanji compound with 2-kana reading
  if (kanji.length === 2 && kana.length === 2) {
    return [
      { kanji: kanji[0], kana: kana.slice(0, 1) },
      { kanji: kanji[1], kana: kana.slice(1) },
    ];
  }

  // 1-to-1 matching if lengths match
  if (kanji.length === kana.length) {
    return kanji.split('').map((kChar, idx) => ({ kanji: kChar, kana: kana[idx] }));
  }

  return [{ kanji, kana }];
}

function encodeLineResult(
  normContent: string,
  lineRom: string | undefined,
  explicitSyllables: string[],
  syllableRoms: Array<string | null> | undefined
): string | [string, Array<string | null>] | null {
  const hasLineRom = Boolean(lineRom && lineRom !== normContent);
  const hasExplicit = explicitSyllables.length > 0 && Array.isArray(syllableRoms);
  const hasAnySylRom = Boolean(hasExplicit && syllableRoms!.some((s) => s !== null));

  if (!hasLineRom && !hasAnySylRom) {
    return null;
  }

  if (hasExplicit && hasAnySylRom) {
    return [hasLineRom ? lineRom! : normContent, syllableRoms!];
  }

  return lineRom!;
}

async function romanizeJapaneseLine(
  normContent: string,
  explicitSyllables: string[],
  dictPath: string
): Promise<string | [string, Array<string | null>] | null> {
  try {
    const [k, transliterate] = await Promise.all([getKuroshiro(dictPath), getTransliterate()]);

    // Full line furigana gives contextual readings for all kanji compounds and verbs
    const furi = await k.convert(normContent, { to: 'hiragana', mode: 'furigana' });

    // Extract all ruby replacements (Kanji -> Kana)
    const replacements: RubyPart[] = [];
    let match: RegExpExecArray | null;
    const re = new RegExp(RUBY_REGEX.source, 'g');
    while ((match = re.exec(furi)) !== null) {
      const parts = splitRuby(match[1], match[2]);
      replacements.push(...parts);
    }

    // Full line in kana
    const lineKana = furi.replace(RUBY_REGEX, (_: string, __: string, rt: string) => rt);
    let lineRom = await k.convert(lineKana, { to: 'romaji', mode: 'spaced' });

    // Clean formatting and ensure no raw Kanji remain
    lineRom = lineRom.replace(/\s+/g, ' ').trim();
    if (KANJI_REGEX.test(lineRom)) {
      lineRom = transliterate(lineRom);
    }

    if (explicitSyllables.length === 0) {
      return encodeLineResult(normContent, lineRom, explicitSyllables, undefined);
    }

    // Map each explicit syllable contextually
    let repIdx = 0;
    const syllableRoms = await Promise.all(
      explicitSyllables.map(async (rawSyl): Promise<string | null> => {
        let s = normalizeLyricsText(rawSyl);
        if (!s.trim() || !NON_LATIN_SCRIPT_REGEX.test(s)) {
          return null;
        }
        // Replace any kanji in this syllable with its contextual kana reading
        while (repIdx < replacements.length && s.includes(replacements[repIdx].kanji)) {
          s = s.replace(replacements[repIdx].kanji, replacements[repIdx].kana);
          repIdx++;
        }

        try {
          let sRom = await k.convert(s, { to: 'romaji', mode: 'spaced' });
          sRom = sRom.replace(/\s+/g, ' ').trim();
          if (KANJI_REGEX.test(sRom)) {
            sRom = transliterate(sRom);
          }
          return sRom || null;
        } catch {
          const fallback = transliterate(s).trim();
          return fallback || null;
        }
      })
    );

    return encodeLineResult(normContent, lineRom, explicitSyllables, syllableRoms);
  } catch {
    const transliterate = await getTransliterate();
    const fallbackRom = transliterate(normContent);
    const fallbackSyllables =
      explicitSyllables.length > 0
        ? explicitSyllables.map((rawSyl) => {
            const sylNorm = normalizeLyricsText(rawSyl);
            if (!sylNorm.trim() || !NON_LATIN_SCRIPT_REGEX.test(sylNorm)) return null;
            return transliterate(sylNorm).trim() || null;
          })
        : undefined;
    return encodeLineResult(normContent, fallbackRom, explicitSyllables, fallbackSyllables);
  }
}

async function processLines(
  lines: RomanizerWorkerLineInput[],
  dictPath: string
): Promise<CompactRomanizationV1> {
  const normalizedLines = lines.map((l) => normalizeLyricsText(l.content));

  // Lightweight script check so Japanese-only tracks NEVER load lyric-romanizer
  let trackHasKana = false;
  let needsLyricRomanizer = false;
  for (let i = 0; i < normalizedLines.length; i++) {
    const text = normalizedLines[i];
    if (!text.trim() || !NON_LATIN_SCRIPT_REGEX.test(text)) continue;
    if (KANA_REGEX.test(text)) {
      trackHasKana = true;
    }
  }
  if (!trackHasKana) {
    for (let i = 0; i < normalizedLines.length; i++) {
      const text = normalizedLines[i];
      if (!text.trim() || !NON_LATIN_SCRIPT_REGEX.test(text)) continue;
      needsLyricRomanizer = true;
      break;
    }
  } else {
    for (let i = 0; i < normalizedLines.length; i++) {
      const text = normalizedLines[i];
      if (!text.trim() || !NON_LATIN_SCRIPT_REGEX.test(text)) continue;
      const hasKana = KANA_REGEX.test(text);
      const hasKanji = KANJI_REGEX.test(text);
      const hasHangul = HANGUL_REGEX.test(text);
      const definitelyJapanese = hasKana || (hasKanji && !hasHangul);
      if (!definitelyJapanese) {
        needsLyricRomanizer = true;
        break;
      }
    }
  }

  let trackScript = trackHasKana ? 'japanese' : 'other';
  let romanizerMod: any = null;
  let activeRomanizer: any = null;

  if (needsLyricRomanizer) {
    const [mod, rom] = await Promise.all([
      getLyricRomanizerModule(),
      getSharedRomanizer(dictPath),
    ]);
    romanizerMod = mod;
    activeRomanizer = rom;
    trackScript = trackHasKana ? 'japanese' : mod.detectScript(normalizedLines);
  }

  const l: CompactRomanizationV1['l'] = await Promise.all(
    lines.map(async (line, idx): Promise<string | [string, Array<string | null>] | null> => {
      const normContent = normalizedLines[idx];
      if (!normContent.trim() || !NON_LATIN_SCRIPT_REGEX.test(normContent)) {
        return null;
      }

      const hasKana = KANA_REGEX.test(normContent);
      const hasKanji = KANJI_REGEX.test(normContent);
      const hasHangul = HANGUL_REGEX.test(normContent);

      const lineScript: string = romanizerMod
        ? romanizerMod.detectScript([normContent])
        : hasKana || hasKanji
        ? 'japanese'
        : 'other';

      const isJapaneseLine =
        hasKana ||
        lineScript === 'japanese' ||
        (trackScript === 'japanese' && hasKanji && !hasHangul);

      if (isJapaneseLine) {
        return romanizeJapaneseLine(normContent, line.explicitSyllables, dictPath);
      }

      // Korean / Chinese / Cyrillic / other non-Latin scripts
      const effectiveScript =
        hasHangul || lineScript === 'korean'
          ? 'korean'
          : lineScript === 'other' && trackScript !== 'other' && trackScript !== 'latin'
          ? trackScript
          : lineScript;

      const romOptions =
        effectiveScript && effectiveScript !== 'latin' && effectiveScript !== 'other'
          ? { script: effectiveScript }
          : undefined;

      try {
        const transliterate = await getTransliterate();
        let rom = await activeRomanizer.romanizeLine(normContent, romOptions);
        if (KANJI_REGEX.test(rom)) {
          rom = transliterate(rom);
        }

        const syllableRoms =
          line.explicitSyllables.length > 0
            ? await Promise.all(
                line.explicitSyllables.map(async (rawSyl): Promise<string | null> => {
                  const sylNorm = normalizeLyricsText(rawSyl);
                  if (!sylNorm.trim() || !NON_LATIN_SCRIPT_REGEX.test(sylNorm)) {
                    return null;
                  }
                  try {
                    let r = await activeRomanizer.romanizeLine(sylNorm, romOptions);
                    if (KANJI_REGEX.test(r)) {
                      r = transliterate(r);
                    }
                    return r && r !== sylNorm ? r : null;
                  } catch {
                    const fb = transliterate(sylNorm).trim();
                    return fb && fb !== sylNorm ? fb : null;
                  }
                })
              )
            : undefined;

        return encodeLineResult(
          normContent,
          rom !== normContent ? rom : undefined,
          line.explicitSyllables,
          syllableRoms
        );
      } catch {
        return null;
      }
    })
  );

  return {
    v: 1,
    n: lines.length,
    l,
  };
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<RomanizerWorkerRequest>) => void) | null;
  postMessage: (msg: RomanizerWorkerResponse) => void;
};

workerScope.onmessage = async (ev: MessageEvent<RomanizerWorkerRequest>) => {
  const { id, lines, dictPath } = ev.data;
  try {
    const compact = await processLines(lines, dictPath);
    workerScope.postMessage({ id, compact });
  } catch (err) {
    workerScope.postMessage({
      id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
