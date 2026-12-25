import React, { useEffect, useMemo, useRef } from 'react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { ParsedLyricLine, LyricSyllable, isIdenticalLyricText } from '../../utils/lyricsParser';
import { attachSyllableTimeline, getSyllableAnimationMetrics } from '../../utils/syllableAnimator';

interface PlaybackClock {
  baseTimeMs: number;
  basePerfMs: number;
}

const sharedPlaybackClock: PlaybackClock = {
  baseTimeMs: 0,
  basePerfMs: 0,
};
let clockSubscribed = false;
const clockListeners = new Set<() => void>();

function getSharedPlaybackClock(): PlaybackClock {
  if (!clockSubscribed) {
    clockSubscribed = true;
    const initial = usePlayerStore.getState();
    sharedPlaybackClock.baseTimeMs = initial.currentTime * 1000;
    sharedPlaybackClock.basePerfMs = typeof performance !== 'undefined' ? performance.now() : 0;
    usePlayerStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime || state.isPlaying !== prev.isPlaying) {
        sharedPlaybackClock.baseTimeMs = state.currentTime * 1000;
        sharedPlaybackClock.basePerfMs = typeof performance !== 'undefined' ? performance.now() : 0;
        clockListeners.forEach((cb) => cb());
      }
    });
  }
  return sharedPlaybackClock;
}

function subscribeSharedClockChange(cb: () => void): () => void {
  getSharedPlaybackClock();
  clockListeners.add(cb);
  return () => {
    clockListeners.delete(cb);
  };
}

interface SyllableItem {
  syl: LyricSyllable;
  sIdx: number;
}

interface WordGroup {
  wordIndex: number;
  syllables: SyllableItem[];
  hasTrailingSpace: boolean;
}

const renderSyllableTransWords = (
  transWords: string[],
  wordDur: number,
  line: ParsedLyricLine,
  isPast: boolean,
  hasLosslessGlow: boolean
) => {
  return transWords.map((word, wIdx) => {
    const sylStart = line.timeMs + wIdx * wordDur;
    const sylEnd = sylStart + wordDur;

    return (
      <span
        key={`${line.id}-trans-syl-${wIdx}`}
        className={`prism-syl whitespace-nowrap ${wIdx < transWords.length - 1 ? 'mr-[0.28em]' : ''}`}
        data-syl-start={sylStart}
        data-syl-end={sylEnd}
        data-syl-state={isPast ? 'past' : 'idle'}
        data-syl-glow={hasLosslessGlow ? 'true' : undefined}
      >
        {word}
      </span>
    );
  });
};

const renderSyllableGroups = (
  wordGroups: WordGroup[],
  line: ParsedLyricLine,
  isPast: boolean,
  hasLosslessGlow: boolean,
  useRomText = false
) => {
  return wordGroups.map((group) => (
    <span
      key={`${line.id}-word-${group.wordIndex}`}
      className={`inline-flex items-baseline whitespace-nowrap overflow-visible relative ${
        group.hasTrailingSpace ? 'mr-[0.28em]' : ''
      }`}
    >
      {group.syllables.map(({ syl, sIdx }) => {
        const sylStart = syl.timeMs;
        const sylEnd = syl.timeMs + syl.durationMs;

        return (
          <span
            key={`${line.id}-syl-${sIdx}`}
            className="prism-syl"
            data-syl-start={sylStart}
            data-syl-end={sylEnd}
            data-syl-state={isPast ? 'past' : 'idle'}
            data-syl-glow={hasLosslessGlow ? 'true' : undefined}
          >
            {useRomText ? (syl.romanizedText || syl.text) : syl.text}
          </span>
        );
      })}
    </span>
  ));
};

interface SyllableWordsContentProps {
  line: ParsedLyricLine;
  showTrans: boolean;
  translationMode: string;
  showRom: boolean;
  romanizationMode: string;
  wordGroups: WordGroup[];
  lyricsAnimationStyle: string;
  isPast: boolean;
  containerRef?: React.RefObject<HTMLSpanElement | null>;
}

const SyllableWordsContent: React.FC<SyllableWordsContentProps> = ({
  line,
  showTrans,
  translationMode,
  showRom,
  romanizationMode,
  wordGroups,
  lyricsAnimationStyle,
  isPast,
  containerRef,
}) => {
  const metrics = getSyllableAnimationMetrics(lyricsAnimationStyle);

  let content: React.ReactNode;
  if (showTrans && translationMode === 'replace' && line.translation) {
    const transWords = line.translation.trim().split(/\s+/).filter(Boolean);
    const wordDur = line.durationMs / Math.max(1, transWords.length);
    content = renderSyllableTransWords(transWords, wordDur, line, isPast, metrics.hasLosslessGlow);
  } else if (showRom && romanizationMode === 'replace' && line.romanized) {
    const hasSylRom = wordGroups.some((g) => g.syllables.some(({ syl }) => syl.romanizedText));
    if (hasSylRom) {
      content = renderSyllableGroups(wordGroups, line, isPast, metrics.hasLosslessGlow, true);
    } else {
      const romWords = line.romanized.trim().split(/\s+/).filter(Boolean);
      const wordDur = line.durationMs / Math.max(1, romWords.length);
      content = renderSyllableTransWords(romWords, wordDur, line, isPast, metrics.hasLosslessGlow);
    }
  } else {
    content = renderSyllableGroups(wordGroups, line, isPast, metrics.hasLosslessGlow);
  }

  return (
    <span
      ref={containerRef}
      className="inline-flex flex-wrap justify-center items-baseline"
      style={
        {
          '--syl-lift': `${metrics.liftPx}px`,
          '--syl-scale': String(metrics.scale),
        } as React.CSSProperties
      }
    >
      {content}
    </span>
  );
};

const ActiveSyllableWords: React.FC<Omit<SyllableWordsContentProps, 'containerRef'>> = (props) => {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return attachSyllableTimeline(el, {
      isPlaying,
      isLinePast: props.isPast,
      getBaseClock: getSharedPlaybackClock,
      subscribeClockChange: subscribeSharedClockChange,
    });
  }, [
    isPlaying,
    props.isPast,
    props.line.id,
    props.lyricsAnimationStyle,
    props.showTrans,
    props.translationMode,
    props.showRom,
    props.romanizationMode,
  ]);

  return <SyllableWordsContent {...props} containerRef={containerRef} />;
};

const renderSubRomGroups = (
  wordGroups: WordGroup[],
  line: ParsedLyricLine,
  isPast: boolean,
  inactiveFontSize: number
) => {
  const subFontSize = `${Math.max(12, inactiveFontSize * 0.65)}px`;
  const hasSylRom = wordGroups.some((g) => g.syllables.some(({ syl }) => syl.romanizedText));
  if (!hasSylRom && line.romanized) {
    const romWords = line.romanized.trim().split(/\s+/).filter(Boolean);
    const wordDur = line.durationMs / Math.max(1, romWords.length);
    return romWords.map((word, wIdx) => {
      const sylStart = line.timeMs + wIdx * wordDur;
      const sylEnd = sylStart + wordDur;
      const isLast = wIdx === romWords.length - 1;

      return (
        <span
          key={`${line.id}-rom-word-split-${wIdx}`}
          className={`prism-syl-sub ${isPast ? 'prism-syl-sub--dim' : ''}`}
          data-syl-start={sylStart}
          data-syl-end={sylEnd}
          data-syl-state={isPast ? 'past' : 'idle'}
          style={{ fontSize: subFontSize, marginRight: isLast ? 0 : '0.28em' }}
        >
          {word}
        </span>
      );
    });
  }
  return wordGroups.map((group) => (
    <span
      key={`${line.id}-rom-word-${group.wordIndex}`}
      className={`inline-flex items-baseline whitespace-nowrap ${
        group.hasTrailingSpace ? 'mr-[0.28em]' : ''
      }`}
    >
      {group.syllables.map(({ syl, sIdx }) => {
        const sylStart = syl.timeMs;
        const sylEnd = syl.timeMs + syl.durationMs;
        const romText = syl.romanizedText || syl.text;

        return (
          <span
            key={`${line.id}-rom-${sIdx}`}
            className={`prism-syl-sub ${isPast ? 'prism-syl-sub--dim' : ''}`}
            data-syl-start={sylStart}
            data-syl-end={sylEnd}
            data-syl-state={isPast ? 'past' : 'idle'}
            style={{ fontSize: subFontSize }}
          >
            {romText}
          </span>
        );
      })}
    </span>
  ));
};

interface SubRomWordsContentProps {
  line: ParsedLyricLine;
  wordGroups: WordGroup[];
  inactiveFontSize: number;
  isPast: boolean;
  containerRef?: React.RefObject<HTMLSpanElement | null>;
}

const SubRomWordsContent: React.FC<SubRomWordsContentProps> = ({
  line,
  wordGroups,
  inactiveFontSize,
  isPast,
  containerRef,
}) => (
  <span ref={containerRef} className="inline-flex flex-wrap justify-center items-center gap-1">
    {renderSubRomGroups(wordGroups, line, isPast, inactiveFontSize)}
  </span>
);

const ActiveSubRomWords: React.FC<Omit<SubRomWordsContentProps, 'containerRef'>> = (props) => {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return attachSyllableTimeline(el, {
      isPlaying,
      isLinePast: props.isPast,
      getBaseClock: getSharedPlaybackClock,
      subscribeClockChange: subscribeSharedClockChange,
    });
  }, [isPlaying, props.isPast, props.line.id, props.line.romanized]);

  return <SubRomWordsContent {...props} containerRef={containerRef} />;
};

const renderSubTransWords = (
  subTrans: string,
  line: ParsedLyricLine,
  isPast: boolean,
  inactiveFontSize: number
) => {
  const transWords = subTrans.trim().split(/\s+/).filter(Boolean);
  const wordDur = line.durationMs / Math.max(1, transWords.length);
  const subFontSize = `${Math.max(12, inactiveFontSize * 0.65)}px`;
  return transWords.map((word, wIdx) => {
    const sylStart = line.timeMs + wIdx * wordDur;
    const sylEnd = sylStart + wordDur;
    const isLast = wIdx === transWords.length - 1;

    return (
      <span
        key={`${line.id}-trans-${wIdx}`}
        className={`prism-syl-trans ${isPast ? 'prism-syl-trans--dim' : ''}`}
        data-syl-start={sylStart}
        data-syl-end={sylEnd}
        data-syl-state={isPast ? 'past' : 'idle'}
        style={{ fontSize: subFontSize, ...(isLast ? { marginRight: 0 } : {}) }}
      >
        {word}
      </span>
    );
  });
};

interface SubTransWordsContentProps {
  line: ParsedLyricLine;
  subTrans: string;
  inactiveFontSize: number;
  isPast: boolean;
  containerRef?: React.RefObject<HTMLSpanElement | null>;
}

const SubTransWordsContent: React.FC<SubTransWordsContentProps> = ({
  line,
  subTrans,
  inactiveFontSize,
  isPast,
  containerRef,
}) => (
  <span ref={containerRef} className="inline-flex flex-wrap justify-center items-center">
    {renderSubTransWords(subTrans, line, isPast, inactiveFontSize)}
  </span>
);

const ActiveSubTransWords: React.FC<Omit<SubTransWordsContentProps, 'containerRef'>> = (props) => {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return attachSyllableTimeline(el, {
      isPlaying,
      isLinePast: props.isPast,
      getBaseClock: getSharedPlaybackClock,
      subscribeClockChange: subscribeSharedClockChange,
    });
  }, [isPlaying, props.isPast, props.line.id, props.subTrans]);

  return <SubTransWordsContent {...props} containerRef={containerRef} />;
};

export interface LyricLineRowProps {
  line: ParsedLyricLine;
  idx: number;
  isActive: boolean;
  isPast: boolean;
  distance: number;
  isUnsynced: boolean;
  lyricsAnimationStyle: string;
  lyricsFontSizePreset: string;
  isRomanizationEnabled: boolean;
  romanizationMode: string;
  isTranslationEnabled: boolean;
  translationMode: string;
  activeFontSize: number;
  inactiveFontSize: number;
  activeLineRef: React.Ref<HTMLDivElement> | null;
  onSeek: (secs: number, targetIdx?: number) => void;
  compact?: boolean;
  isTransparent?: boolean;
  karaokeMode?: 'word' | 'line';
}

export const LyricLineRow = React.memo<LyricLineRowProps>(
  ({
    line,
    idx,
    isActive,
    isPast,
    distance,
    isUnsynced,
    lyricsAnimationStyle,
    lyricsFontSizePreset,
    isRomanizationEnabled,
    romanizationMode,
    isTranslationEnabled,
    translationMode,
    activeFontSize,
    inactiveFontSize,
    activeLineRef,
    onSeek,
    compact = false,
    isTransparent = false,
    karaokeMode = 'word',
  }) => {
    const showRom = isRomanizationEnabled && Boolean(line.romanized);
    const showTrans =
      isTranslationEnabled &&
      Boolean(line.translation) &&
      !isIdenticalLyricText(line.content, line.translation);

    let mainText = line.content;
    if (showTrans && translationMode === 'replace' && line.translation) {
      mainText = line.translation;
    } else if (showRom && romanizationMode === 'replace' && line.romanized) {
      mainText = line.romanized;
    }

    const subRom = showRom && romanizationMode === 'below' ? line.romanized : null;
    const subTrans = showTrans && translationMode === 'below' ? line.translation : null;

    let scaleTarget = 1;
    let transXTarget = 0;
    let transYTarget = 0;
    let opacityTarget = isActive ? 1 : 0.35;
    let blurAmount = 'none';

    if (!isUnsynced) {
      const isFar = distance >= 2;
      switch (lyricsAnimationStyle) {
        case 'apple_fluid':
          scaleTarget = isActive ? 1.085 : distance === 1 && !isPast ? 0.99 : 0.975;
          transXTarget = isActive ? 4 : isFar ? 0 : isPast ? 0 : -6;
          transYTarget = isActive ? -2 : isFar ? 0 : isPast ? -1 : 3;
          opacityTarget = isActive ? 1 : isFar ? 0.45 : isPast ? 0.45 : distance === 1 ? 0.64 : 0.43;
          break;
        case 'karaoke_pulse':
          scaleTarget = isActive ? 1.1 : distance === 1 && !isPast ? 0.99 : 0.97;
          transXTarget = isActive ? 4 : 0;
          transYTarget = isActive ? -3 : isFar ? 0 : 1;
          opacityTarget = isActive ? 1 : isFar ? 0.45 : isPast ? 0.45 : distance === 1 ? 0.60 : 0.49;
          break;
        case 'kinetic_slide':
          scaleTarget = isActive ? 1.045 : isFar ? 0.975 : isPast ? 0.99 : 0.975;
          transXTarget = isActive ? 0 : isFar ? 0 : isPast ? 14 : -24;
          transYTarget = isActive ? -1 : isFar ? 0 : 1;
          opacityTarget = isActive ? 1 : isFar ? 0.45 : isPast ? 0.45 : 0.42;
          break;
        case 'cinematic_blur':
          scaleTarget = isActive ? 1.065 : distance === 1 && !isPast ? 0.96 : 0.93;
          transYTarget = isActive ? 0 : isFar ? 0 : isPast ? -10 : 10;
          opacityTarget = isActive ? 1 : isFar ? 0.35 : isPast ? 0.45 : distance <= 1 ? 0.58 : 0.28;
          blurAmount = isActive ? 'none' : isFar ? 'none' : isPast ? 'none' : distance === 1 ? 'blur(1.5px)' : 'none';
          break;
        case 'lossless_glow':
          scaleTarget = isActive ? 1.075 : distance === 1 && !isPast ? 0.99 : 0.97;
          transXTarget = isActive ? 3 : 0;
          transYTarget = isActive ? -2 : isFar ? 0 : 1;
          opacityTarget = isActive ? 1 : isFar ? 0.45 : isPast ? 0.45 : distance === 1 ? 0.66 : 0.46;
          break;
        case 'card_pop':
          scaleTarget = isActive ? 1.065 : 0.985;
          transYTarget = isActive ? -5 : isFar ? 0 : 2;
          opacityTarget = isActive ? 1 : isFar ? 0.45 : isPast ? 0.45 : distance === 1 ? 0.60 : 0.48;
          break;
        case 'apple_zoom':
          scaleTarget = isActive ? 1.18 : distance === 1 && !isPast ? 0.94 : 0.88;
          transYTarget = isActive ? -4 : isFar ? 0 : isPast ? -1 : 2;
          opacityTarget = isActive ? 1 : isFar ? 0.35 : isPast ? 0.45 : distance === 1 ? 0.55 : 0.32;
          break;
        case 'minimal_wave':
        default:
          scaleTarget = 1;
          transXTarget = isActive ? 2 : 0;
          transYTarget = isPast ? -1 : isActive ? 0 : 1;
          opacityTarget = isActive ? 1 : isFar ? 0.45 : isPast ? 0.45 : distance === 1 ? 0.58 : 0.38;
          break;
      }
    }

    const isCardPopActive = lyricsAnimationStyle === 'card_pop' && isActive && !isUnsynced;
    const isLosslessGlowActive = lyricsAnimationStyle === 'lossless_glow' && isActive && !isUnsynced;

    let lineGlowStyle: React.CSSProperties | undefined;
    if (isActive && !isUnsynced && !line.hasSyllables) {
      switch (lyricsAnimationStyle) {
        case 'lossless_glow':
          lineGlowStyle = {
            textShadow:
              '0 0 14px var(--color-stop-1, #6366f1), 0 0 28px var(--color-stop-2, #818cf8), 0 0 42px color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
          };
          break;
        case 'apple_fluid':
          lineGlowStyle = {
            textShadow: '0 0 18px color-mix(in srgb, var(--color-stop-1, #6366f1) 32%, transparent)',
          };
          break;
        case 'karaoke_pulse':
          lineGlowStyle = {
            textShadow:
              '0 0 16px color-mix(in srgb, var(--color-stop-1, #ec4899) 65%, white 35%), 0 0 28px color-mix(in srgb, var(--color-stop-2, #818cf8) 40%, transparent)',
          };
          break;
        case 'cinematic_blur':
        case 'apple_zoom':
          lineGlowStyle = {
            textShadow: '0 0 14px rgba(255, 255, 255, 0.4)',
          };
          break;
        default:
          break;
      }
    }

    const wordGroups: WordGroup[] = useMemo(() => {
      if (!line.syllables || line.syllables.length === 0) return [];
      const groups: WordGroup[] = [];
      let currentGroup: SyllableItem[] = [];

      for (let i = 0; i < line.syllables.length; i++) {
        const syl = line.syllables[i];
        currentGroup.push({ syl, sIdx: i });

        const isLast = i === line.syllables.length - 1;
        const hasSpace = Boolean(syl.hasTrailingSpace) || /\s+$/.test(syl.text);
        const isBoundary = hasSpace || isLast;

        if (isBoundary) {
          groups.push({
            wordIndex: groups.length,
            syllables: currentGroup,
            hasTrailingSpace: hasSpace && !isLast,
          });
          currentGroup = [];
        }
      }

      if (currentGroup.length > 0) {
        groups.push({
          wordIndex: groups.length,
          syllables: currentGroup,
          hasTrailingSpace: false,
        });
      }

      return groups;
    }, [line.syllables]);

    if (lyricsFontSizePreset === 'maximum' && !isUnsynced && distance > 1) {
      return null;
    }

    const lineMaxWidth =
      compact
        ? '100%'
        : lyricsFontSizePreset === 'balanced'
        ? 'min(1750px, 95vw)'
        : lyricsFontSizePreset === 'maximum'
        ? 'min(1400px, 94vw)'
        : lyricsFontSizePreset === 'large'
        ? 'min(1100px, 90vw)'
        : 'min(900px, 86vw)';

    const sizeScaleRatio =
      !isActive && !isUnsynced && activeFontSize > 0 && inactiveFontSize !== activeFontSize
        ? inactiveFontSize / activeFontSize
        : 1;
    const effectiveScale = scaleTarget * sizeScaleRatio;

    return (
      <div
        id={`lyric-line-${idx}`}
        ref={isActive && !isUnsynced ? activeLineRef : null}
        className={`text-center cursor-pointer w-full ${
          compact ? 'px-5 py-3 rounded-xl' : 'px-8 sm:px-12 py-3.5 rounded-2xl'
        } flex flex-col items-center justify-center break-words [text-wrap:balance] overflow-visible relative ${
          isUnsynced
            ? 'text-zinc-200 font-medium'
            : isActive
            ? 'font-bold'
            : 'text-zinc-400 hover:text-zinc-200 font-bold'
        }`}
        style={{
          maxWidth: lineMaxWidth,
          fontSize: isUnsynced ? `${inactiveFontSize}px` : `${activeFontSize}px`,
          lineHeight: 1.35,
          opacity: opacityTarget,
          transform: `translate3d(${transXTarget}px, ${transYTarget}px, 0) scale(${effectiveScale})`,
          transformOrigin: 'center center',
          filter: blurAmount,
          willChange: isActive || distance <= 1 ? 'transform, opacity' : 'auto',
          transition: 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease-out',
          position: 'relative',
          zIndex: isLosslessGlowActive ? 30 : isActive && !isUnsynced ? 25 : 1,
          ...(isTransparent
            ? {
                textShadow:
                  '0 1px 4px rgba(0,0,0,0.95), 0 2px 8px rgba(0,0,0,0.9), 0 0 16px rgba(0,0,0,0.85)',
              }
            : {}),
        }}
        onClick={() => {
          if (typeof line.startSecs === 'number' && !isNaN(line.startSecs) && !isUnsynced) {
            onSeek(line.startSecs, idx);
          }
        }}
      >
        {/* Floating Card Pop Background Layer */}
        {isCardPopActive && (
          <div
            className="absolute inset-0 rounded-2xl pointer-events-none -z-10"
            style={{
              backgroundColor: 'rgba(24, 24, 32, 0.72)',
              boxShadow: '0 12px 32px -4px rgba(0, 0, 0, 0.5)',
              border: '1px solid rgba(255, 255, 255, 0.15)',
            }}
          />
        )}

        {/* Granular Syllable / Word rendering with Jumping text */}
        {line.hasSyllables && !isUnsynced && karaokeMode !== 'line' ? (
          <div className="inline-flex flex-wrap justify-center items-baseline text-center max-w-full overflow-visible relative">
            {isActive ? (
              <ActiveSyllableWords
                line={line}
                showTrans={showTrans}
                translationMode={translationMode}
                showRom={showRom}
                romanizationMode={romanizationMode}
                wordGroups={wordGroups}
                lyricsAnimationStyle={lyricsAnimationStyle}
                isPast={isPast}
              />
            ) : (
              <SyllableWordsContent
                line={line}
                showTrans={showTrans}
                translationMode={translationMode}
                showRom={showRom}
                romanizationMode={romanizationMode}
                wordGroups={wordGroups}
                lyricsAnimationStyle={lyricsAnimationStyle}
                isPast={isPast}
              />
            )}
          </div>
        ) : (
          <div
            className={`break-words [text-wrap:balance] ${
              isActive && !(showTrans && translationMode === 'replace')
                ? 'text-white'
                : isPast
                ? 'text-white/45'
                : distance === 1
                ? 'text-white/70'
                : 'text-white/45'
            }`}
            style={{
              ...lineGlowStyle,
              ...(showTrans && translationMode === 'replace'
                ? {
                    color: isActive
                      ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, #ffffff)'
                      : 'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, rgba(255, 255, 255, 0.45))',
                  }
                : {}),
            }}
          >
            {mainText}
          </div>
        )}

        {/* Word-by-Word Romanization Underneath */}
        {subRom && (
          line.hasSyllables && !isUnsynced ? (
            <div className="w-full flex flex-wrap justify-center items-center gap-1 font-mono mt-1.5 select-none text-center">
              {isActive ? (
                <ActiveSubRomWords
                  line={line}
                  wordGroups={wordGroups}
                  inactiveFontSize={inactiveFontSize}
                  isPast={isPast}
                />
              ) : (
                <SubRomWordsContent
                  line={line}
                  wordGroups={wordGroups}
                  inactiveFontSize={inactiveFontSize}
                  isPast={isPast}
                />
              )}
            </div>
          ) : (
            <div
              className="w-full flex items-center justify-center font-mono font-normal mt-1.5 select-none break-words [text-wrap:balance] text-center"
              style={{
                fontSize: `${Math.max(12, inactiveFontSize * 0.65)}px`,
                color: 'rgba(255, 255, 255, 0.6)',
              }}
            >
              <span>{subRom}</span>
            </div>
          )
        )}

        {/* Word-by-Word Translation Underneath */}
        {subTrans && (
          line.hasSyllables && !isUnsynced ? (
            <div className="w-full flex flex-wrap justify-center items-center gap-1 font-sans mt-1.5 select-none text-center">
              {isActive ? (
                <ActiveSubTransWords
                  line={line}
                  subTrans={subTrans}
                  inactiveFontSize={inactiveFontSize}
                  isPast={isPast}
                />
              ) : (
                <SubTransWordsContent
                  line={line}
                  subTrans={subTrans}
                  inactiveFontSize={inactiveFontSize}
                  isPast={isPast}
                />
              )}
            </div>
          ) : (
            <div
              className="w-full flex items-center justify-center font-sans font-normal mt-1.5 select-none break-words [text-wrap:balance] text-center"
              style={{
                fontSize: `${Math.max(12, inactiveFontSize * 0.65)}px`,
                color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 22%, rgba(255, 255, 255, 0.7))',
              }}
            >
              <span>{subTrans}</span>
            </div>
          )
        )}
      </div>
    );
  },
  (prev, next) => {
    if (!prev.isActive && !next.isActive && prev.distance >= 2 && next.distance >= 2) {
      return (
        prev.isPast === next.isPast &&
        prev.isUnsynced === next.isUnsynced &&
        prev.activeFontSize === next.activeFontSize &&
        prev.inactiveFontSize === next.inactiveFontSize &&
        prev.lyricsAnimationStyle === next.lyricsAnimationStyle &&
        prev.lyricsFontSizePreset === next.lyricsFontSizePreset &&
        prev.line === next.line &&
        prev.compact === next.compact &&
        prev.isTransparent === next.isTransparent &&
        prev.karaokeMode === next.karaokeMode &&
        prev.isRomanizationEnabled === next.isRomanizationEnabled &&
        prev.romanizationMode === next.romanizationMode &&
        prev.isTranslationEnabled === next.isTranslationEnabled &&
        prev.translationMode === next.translationMode
      );
    }
    return (
      prev.isActive === next.isActive &&
      prev.isPast === next.isPast &&
      prev.isUnsynced === next.isUnsynced &&
      prev.distance === next.distance &&
      prev.activeFontSize === next.activeFontSize &&
      prev.inactiveFontSize === next.inactiveFontSize &&
      prev.lyricsAnimationStyle === next.lyricsAnimationStyle &&
      prev.lyricsFontSizePreset === next.lyricsFontSizePreset &&
      prev.line === next.line &&
      prev.compact === next.compact &&
      prev.isTransparent === next.isTransparent &&
      prev.karaokeMode === next.karaokeMode &&
      prev.isRomanizationEnabled === next.isRomanizationEnabled &&
      prev.romanizationMode === next.romanizationMode &&
      prev.isTranslationEnabled === next.isTranslationEnabled &&
      prev.translationMode === next.translationMode
    );
  }
);

LyricLineRow.displayName = 'LyricLineRow';
