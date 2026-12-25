import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { LyricLineRow, LyricLineRowProps } from '../components/lyrics/LyricLineRow';
import type { ParsedLyricLine } from '../utils/lyricsParser';

const sampleSyllableLine: ParsedLyricLine = {
  id: 'line-0',
  timeMs: 1000,
  startSecs: 1,
  durationMs: 4000,
  durationSecs: 4,
  content: 'Hello world today',
  hasSyllables: true,
  hasExplicitSyllables: true,
  romanized: 'he lo wo rld to day',
  translation: 'Bonjour le monde',
  syllables: [
    { timeMs: 1000, durationMs: 500, text: 'Hel', romanizedText: 'he', hasTrailingSpace: false },
    { timeMs: 1500, durationMs: 500, text: 'lo ', romanizedText: 'lo', hasTrailingSpace: true },
    { timeMs: 2000, durationMs: 500, text: 'wo', romanizedText: 'wo', hasTrailingSpace: false },
    { timeMs: 2500, durationMs: 500, text: 'rld ', romanizedText: 'rld', hasTrailingSpace: true },
    { timeMs: 3000, durationMs: 500, text: 'to', romanizedText: 'to', hasTrailingSpace: false },
    { timeMs: 3500, durationMs: 500, text: 'day', romanizedText: 'day', hasTrailingSpace: true },
  ],
};

function makeProps(overrides: Partial<LyricLineRowProps> = {}): LyricLineRowProps {
  return {
    line: sampleSyllableLine,
    idx: 0,
    isActive: false,
    isPast: false,
    distance: 1,
    isUnsynced: false,
    lyricsAnimationStyle: 'apple_fluid',
    lyricsFontSizePreset: 'balanced',
    isRomanizationEnabled: false,
    romanizationMode: 'below',
    isTranslationEnabled: false,
    translationMode: 'below',
    activeFontSize: 40,
    inactiveFontSize: 28,
    activeLineRef: null,
    onSeek: () => {},
    ...overrides,
  };
}

function extractRootAttrs(html: string): { className: string; style: string } {
  const match = html.match(/^<div\b[^>]*class="([^"]*)"[^>]*style="([^"]*)"/);
  if (!match) {
    throw new Error(`Unable to parse root div attributes from markup: ${html.slice(0, 200)}`);
  }
  return { className: match[1], style: match[2] };
}

function extractMatches(html: string, regex: RegExp): string[] {
  return Array.from(html.matchAll(regex), (m) => m[0]);
}

function countOccurrences(html: string, token: string): number {
  return html.split(token).length - 1;
}

describe('LyricLineRow stable wrapping', () => {
  it('keeps identical fontSize, font-bold weight, and center transformOrigin for active and inactive synced lines', () => {
    const activeHtml = renderToStaticMarkup(<LyricLineRow {...makeProps({ isActive: true, distance: 0 })} />);
    const inactiveHtml = renderToStaticMarkup(<LyricLineRow {...makeProps({ isActive: false, distance: 1 })} />);
    const unsyncedHtml = renderToStaticMarkup(<LyricLineRow {...makeProps({ isActive: false, isUnsynced: true, distance: 1 })} />);

    const active = extractRootAttrs(activeHtml);
    const inactive = extractRootAttrs(inactiveHtml);
    const unsynced = extractRootAttrs(unsyncedHtml);

    expect(active.className).toContain('font-bold');
    expect(inactive.className).toContain('font-bold');
    expect(active.className).not.toContain('font-extrabold');
    expect(inactive.className).not.toContain('font-medium');
    expect(unsynced.className).toContain('font-medium');

    expect(active.style).toContain('font-size:40px');
    expect(inactive.style).toContain('font-size:40px');
    expect(unsynced.style).toContain('font-size:28px');

    expect(active.style).toContain('transform-origin:center center');
    expect(inactive.style).toContain('transform-origin:center center');
  });

  it('renders identical word-group DOM structure for main text, romanization below, and translation below across active and inactive states', () => {
    const activeHtml = renderToStaticMarkup(
      <LyricLineRow
        {...makeProps({
          isActive: true,
          distance: 0,
          isRomanizationEnabled: true,
          romanizationMode: 'below',
          isTranslationEnabled: true,
          translationMode: 'below',
        })}
      />
    );
    const inactiveHtml = renderToStaticMarkup(
      <LyricLineRow
        {...makeProps({
          isActive: false,
          distance: 1,
          isRomanizationEnabled: true,
          romanizationMode: 'below',
          isTranslationEnabled: true,
          translationMode: 'below',
        })}
      />
    );

    // Same flex-wrap containers for main, romanization, and translation
    expect(countOccurrences(activeHtml, 'inline-flex flex-wrap justify-center items-baseline')).toBe(
      countOccurrences(inactiveHtml, 'inline-flex flex-wrap justify-center items-baseline')
    );
    expect(countOccurrences(activeHtml, 'inline-flex flex-wrap justify-center items-center gap-1')).toBe(
      countOccurrences(inactiveHtml, 'inline-flex flex-wrap justify-center items-center gap-1')
    );
    expect(countOccurrences(activeHtml, 'inline-flex flex-wrap justify-center items-center"')).toBe(
      countOccurrences(inactiveHtml, 'inline-flex flex-wrap justify-center items-center"')
    );

    // Same syllable and subline span counts
    const mainSylActive = extractMatches(activeHtml, /class="prism-syl"/g);
    const mainSylInactive = extractMatches(inactiveHtml, /class="prism-syl"/g);
    expect(mainSylActive.length).toBe(6);
    expect(mainSylInactive.length).toBe(mainSylActive.length);

    const romSylActive = extractMatches(activeHtml, /class="prism-syl-sub\s*"/g);
    const romSylInactive = extractMatches(inactiveHtml, /class="prism-syl-sub\s*"/g);
    expect(romSylActive.length).toBe(6);
    expect(romSylInactive.length).toBe(romSylActive.length);

    const transSylActive = extractMatches(activeHtml, /class="prism-syl-trans\s*"/g);
    const transSylInactive = extractMatches(inactiveHtml, /class="prism-syl-trans\s*"/g);
    expect(transSylActive.length).toBe(3);
    expect(transSylInactive.length).toBe(transSylActive.length);

    // Word-group trailing space margin is identical and omitted on final word group even if source has trailing space
    const mainWordSpansInactive = extractMatches(
      inactiveHtml,
      /<span class="inline-flex items-baseline whitespace-nowrap overflow-visible relative[^"]*"/g
    );
    expect(mainWordSpansInactive).toHaveLength(3);
    expect(mainWordSpansInactive[0]).toContain('mr-[0.28em]');
    expect(mainWordSpansInactive[1]).toContain('mr-[0.28em]');
    expect(mainWordSpansInactive[2]).not.toContain('mr-[0.28em]');

    const romWordSpansInactive = extractMatches(
      inactiveHtml,
      /<span class="inline-flex items-baseline whitespace-nowrap[^"]*"/g
    ).filter((s) => !s.includes('overflow-visible'));
    expect(romWordSpansInactive).toHaveLength(3);
    expect(romWordSpansInactive[0]).toContain('mr-[0.28em]');
    expect(romWordSpansInactive[1]).toContain('mr-[0.28em]');
    expect(romWordSpansInactive[2]).not.toContain('mr-[0.28em]');

    // Inactive syllable lines must not fall back to the balanced single-span wrapper
    expect(inactiveHtml).not.toContain('class="prism-syl break-words [text-wrap:balance]"');
  });

  it('omits trailing right margin on the last word in translation/romanization replace word-split mode and subTrans mode', () => {
    const transReplaceHtml = renderToStaticMarkup(
      <LyricLineRow
        {...makeProps({
          isActive: false,
          isTranslationEnabled: true,
          translationMode: 'replace',
        })}
      />
    );
    const transReplaceSpans = extractMatches(
      transReplaceHtml,
      /<span class="prism-syl whitespace-nowrap[^"]*"[^>]*>[^<]*<\/span>/g
    );
    expect(transReplaceSpans).toHaveLength(3);
    expect(transReplaceSpans[0]).toContain('mr-[0.28em]');
    expect(transReplaceSpans[1]).toContain('mr-[0.28em]');
    expect(transReplaceSpans[2]).not.toContain('mr-[0.28em]');

    // Romanization replace without per-syllable romanizedText uses word-split path
    const romNoSylLine: ParsedLyricLine = {
      ...sampleSyllableLine,
      id: 'line-rom-nosyl',
      romanized: 'One two three',
      syllables: sampleSyllableLine.syllables.map(({ romanizedText: _r, ...rest }) => rest),
    };
    const romReplaceHtml = renderToStaticMarkup(
      <LyricLineRow
        {...makeProps({
          line: romNoSylLine,
          isActive: false,
          isRomanizationEnabled: true,
          romanizationMode: 'replace',
        })}
      />
    );
    const romReplaceSpans = extractMatches(
      romReplaceHtml,
      /<span class="prism-syl whitespace-nowrap[^"]*"[^>]*>[^<]*<\/span>/g
    );
    expect(romReplaceSpans).toHaveLength(3);
    expect(romReplaceSpans[0]).toContain('mr-[0.28em]');
    expect(romReplaceSpans[1]).toContain('mr-[0.28em]');
    expect(romReplaceSpans[2]).not.toContain('mr-[0.28em]');

    // Sub-translation words override .prism-syl-trans CSS margin-right only on the last word
    const subTransHtml = renderToStaticMarkup(
      <LyricLineRow
        {...makeProps({
          isActive: false,
          isTranslationEnabled: true,
          translationMode: 'below',
        })}
      />
    );
    const subTransSpans = extractMatches(
      subTransHtml,
      /<span class="prism-syl-trans[^"]*"[^>]*>[^<]*<\/span>/g
    );
    expect(subTransSpans).toHaveLength(3);
    expect(subTransSpans[0]).not.toContain('margin-right:0');
    expect(subTransSpans[1]).not.toContain('margin-right:0');
    expect(subTransSpans[2]).toContain('margin-right:0');
  });

  it('distributes line.romanized words in below mode for inferred word-sync lines lacking per-syllable romanizedText', () => {
    const inferredCjkLine: ParsedLyricLine = {
      id: 'line-cjk-inferred',
      timeMs: 1000,
      startSecs: 1,
      durationMs: 3000,
      durationSecs: 3,
      content: '夢を見ていた',
      hasSyllables: true,
      hasExplicitSyllables: false,
      romanized: 'yume wo mite ita',
      syllables: [
        { timeMs: 1000, durationMs: 1000, text: '夢を', hasTrailingSpace: true },
        { timeMs: 2000, durationMs: 1000, text: '見て', hasTrailingSpace: true },
        { timeMs: 3000, durationMs: 1000, text: 'いた', hasTrailingSpace: false },
      ],
    };

    const html = renderToStaticMarkup(
      <LyricLineRow
        {...makeProps({
          line: inferredCjkLine,
          isActive: false,
          isRomanizationEnabled: true,
          romanizationMode: 'below',
        })}
      />
    );

    const subRomMatches = extractMatches(
      html,
      /<span class="prism-syl-sub\s*"[^>]*>[^<]*<\/span>/g
    );
    expect(subRomMatches).toHaveLength(4);
    expect(subRomMatches.map((s) => s.replace(/<[^>]+>/g, ''))).toEqual([
      'yume',
      'wo',
      'mite',
      'ita',
    ]);
    // Must NOT fall back to original CJK inside sub-romanization spans
    expect(subRomMatches.join('')).not.toContain('夢を');
    expect(subRomMatches.join('')).not.toContain('見て');
    // Omit trailing margin only on last word
    expect(subRomMatches[0]).toContain('margin-right:0.28em');
    expect(subRomMatches[3]).toContain('margin-right:0');
  });
});
