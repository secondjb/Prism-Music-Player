import React, { useState, useMemo } from 'react';
import {
  Mic2,
  Minimize2,
  Target,
  RefreshCw,
  PictureInPicture2,
  Search,
} from 'lucide-react';
import { IconButton, Tooltip } from '../ui';
import { cn } from '../../utils/cn';
import { invoke } from '@tauri-apps/api/core';
import { Track, RepeatMode } from '../../types/player';
import { usePlayerStore } from '../../store/usePlayerStore';
import { MarqueeText } from '../MarqueeText';
import { ArtistLinks } from '../common/ArtistLinks';
import { LyricsSeekbar } from './LyricsSeekbar';
import { LyricLineRow } from './LyricLineRow';
import { InterludeIndicator } from '../InterludeIndicator';
import { ParsedLyricLine } from '../../utils/lyricsParser';
import { InterludeGap } from './types';
import { PlayerControls } from '../player/PlayerControls';
import { PlayerVolumeControl } from '../player/PlayerVolumeControl';

export interface LyricsSplitLayoutProps {
  currentTrack: Track | null;
  trackArt: string | null;
  setLyricsLayoutMode: (mode: 'centered' | 'split') => void;
  setShowLyricsFullscreen: (show: boolean) => void;
  duration: number;
  isWavySeekbarEnabled: boolean;
  handleSeek: (secs: number, targetIdx?: number) => void;
  controlsVisible: boolean;
  toggleShuffle: () => void;
  shuffleEnabled: boolean;
  previousTrack: () => void;
  togglePlay: () => void;
  isPlaying: boolean;
  nextTrack: () => void;
  cycleRepeatMode: () => void;
  repeatMode: RepeatMode;
  volRefCallback: (node: HTMLDivElement | null) => void;
  setVolume: (vol: number) => void;
  volume?: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  isScrollbarVisible: boolean;
  isUserScrolled: boolean;
  setIsUserScrolled: (val: boolean) => void;
  scrollToActive: (force?: boolean) => void;
  lastScrolledMaxLineRef: React.MutableRefObject<number>;
  lastScrollTargetRef: React.MutableRefObject<number>;
  lastScrolledInterludeRef: React.MutableRefObject<string | null>;
  isLoading: boolean;
  lines: ParsedLyricLine[];
  activeInterlude: InterludeGap | null;
  activeLineIndices: Set<number>;
  activeIndex: number;
  isCurrentLinePassed: boolean;
  interludeList: InterludeGap[];
  lyricsFontSizePreset: string;
  splitActiveFontSize: number;
  splitInactiveFontSize: number;
  lyricsAnimationStyle: string;
  isRomanizationEnabled: boolean;
  romanizationMode: string;
  isTranslationEnabled: boolean;
  translationMode: string;
  activeLineRef: React.RefObject<HTMLDivElement | null>;
  handleManualRefresh: () => Promise<void>;
  handleClose: () => void;
  onOpenSearch?: () => void;
}

const LyricsVolumeBox: React.FC<{
  volRefCallback: (node: HTMLDivElement | null) => void;
  setVolume: (vol: number) => void;
  volume?: number;
}> = React.memo(({ volRefCallback, setVolume, volume: propVolume }) => {
  const storeVolume = usePlayerStore((s) => s.volume);
  const volume = propVolume !== undefined ? propVolume : storeVolume;
  return (
    <div ref={volRefCallback} className="flex items-center min-w-0 shrink">
      <PlayerVolumeControl
        volume={volume}
        setVolume={setVolume}
        width={{ xs: 110, sm: 130, md: 155 }}
        showAlways
      />
    </div>
  );
});

export const LyricsSplitLayout: React.FC<LyricsSplitLayoutProps> = ({
  currentTrack,
  trackArt,
  setLyricsLayoutMode,
  setShowLyricsFullscreen,
  handleClose,
  duration,
  isWavySeekbarEnabled,
  handleSeek,
  controlsVisible,
  toggleShuffle,
  shuffleEnabled,
  previousTrack,
  togglePlay,
  isPlaying,
  nextTrack,
  cycleRepeatMode,
  repeatMode,
  volRefCallback,
  setVolume,
  volume,
  containerRef,
  isScrollbarVisible,
  isUserScrolled,
  setIsUserScrolled,
  scrollToActive,
  lastScrolledMaxLineRef,
  lastScrollTargetRef,
  lastScrolledInterludeRef,
  isLoading,
  lines,
  activeInterlude,
  activeLineIndices,
  activeIndex,
  isCurrentLinePassed,
  interludeList,
  lyricsFontSizePreset,
  splitActiveFontSize,
  splitInactiveFontSize,
  lyricsAnimationStyle,
  isRomanizationEnabled,
  romanizationMode,
  isTranslationEnabled,
  translationMode,
  activeLineRef,
  handleManualRefresh,
  onOpenSearch,
}) => {
  const [artAspectRatio, setArtAspectRatio] = useState<number | null>(null);

  const interludeByInsertIndex = useMemo(() => {
    const map = new Map<number, InterludeGap>();
    for (const item of interludeList) {
      map.set(item.insertIndex, item);
    }
    return map;
  }, [interludeList]);

  const handlePopout = () => {
    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      invoke('open_lyrics_popout').catch((e) => console.warn('Failed to open lyrics popout:', e));
    }
  };

  return (
    <div className="flex-1 grid grid-cols-2 min-h-0 w-full h-full overflow-hidden z-10">
      {/* Left Column (50%): Dynamic Album Art, Track Info, Seekbar & Controls that never overflow */}
      {currentTrack && (
        <div className="h-full w-full min-w-0 min-h-0 flex flex-col items-center justify-between px-4 sm:px-8 lg:px-12 py-4 overflow-hidden">
          {/* Top / Center Box: Album Artwork (flex: 1, dynamic scale, always strictly 1:1 square) */}
          <div className="flex-1 min-h-0 min-w-0 w-full flex items-center justify-center p-2 sm:p-4 overflow-hidden">
            <div
              onClick={() => setLyricsLayoutMode('centered')}
              className="group relative h-full max-h-full max-w-full w-auto rounded-[clamp(1rem,2vw,1.5rem)] overflow-hidden shadow-none border-0 outline-none select-none cursor-pointer transition-all duration-300 bg-transparent flex items-center justify-center hover:scale-[1.01]"
              style={{ aspectRatio: trackArt && artAspectRatio ? `${artAspectRatio}` : '1 / 1' }}
            >
              {trackArt ? (
                <img
                  src={trackArt}
                  alt={currentTrack.title}
                  onLoad={(e) => {
                    const el = e.currentTarget;
                    if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                      setArtAspectRatio(el.naturalWidth / el.naturalHeight);
                    }
                  }}
                  className="w-full h-full object-contain block rounded-[clamp(1rem,2vw,1.5rem)]"
                />
              ) : (
                <div className="w-full h-full bg-zinc-900 flex items-center justify-center text-zinc-500">
                  <Mic2 className="w-16 h-16" />
                </div>
              )}

              {/* Hover Overlay Button */}
              <div className="opacity-0 group-hover:opacity-100 transition-opacity absolute inset-0 flex items-center justify-center pointer-events-none bg-black/25">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLyricsLayoutMode('centered');
                  }}
                  className="pointer-events-auto flex items-center gap-2 px-4 py-2.5 rounded-full bg-black/80 hover:bg-black/95 text-white text-xs font-semibold shadow-2xl border border-white/25 hover:scale-105 active:scale-95 transition-all backdrop-blur-md cursor-pointer"
                  title="Minimize back to Fullscreen View"
                >
                  <Minimize2 className="w-4 h-4 text-indigo-400" />
                  <span>Fullscreen View</span>
                </button>
              </div>
            </div>
          </div>

          {/* Bottom Area: Track Info, Seekbar & Controls (flexShrink: 0 so it never gets cut off) */}
          <div className="shrink-0 w-full max-w-[min(860px,100%)] flex flex-col min-w-0 pt-2 sm:pt-3 pb-1">
            <div className="flex flex-col gap-1.5 min-w-0 w-full">
              <MarqueeText
                text={currentTrack.title}
                className="font-black text-white text-[clamp(1.6rem,2.8vw,2.75rem)] drop-shadow-lg leading-tight tracking-tight"
              />
              <span className="font-bold text-zinc-200 text-[clamp(1.05rem,1.6vw,1.4rem)] overflow-hidden text-ellipsis whitespace-nowrap">
                <ArtistLinks
                  track={currentTrack}
                  onBeforeNavigate={() => setShowLyricsFullscreen(false)}
                  linkClassName="hover:text-[var(--color-stop-1,#6366f1)]"
                />
              </span>
              {currentTrack.album && (
                <span
                  onClick={() => {
                    if (currentTrack.album && currentTrack.album !== 'Unknown Album') {
                      setShowLyricsFullscreen(false);
                      usePlayerStore.getState().navigateToAlbum(currentTrack.album);
                    }
                  }}
                  className="text-zinc-400 font-medium text-[clamp(0.9rem,1.3vw,1.15rem)] overflow-hidden text-ellipsis whitespace-nowrap cursor-pointer hover:underline hover:text-[var(--color-stop-1,#6366f1)]"
                >
                  {currentTrack.album} {currentTrack.year ? `• ${currentTrack.year}` : ''}
                </span>
              )}
            </div>

            {/* Seekbar */}
            <LyricsSeekbar
              duration={duration}
              isWavySeekbarEnabled={isWavySeekbarEnabled}
              onSeek={handleSeek}
              size="lg"
              className="mt-3.5 sm:mt-5"
            />

            {/* Controls */}
            <div
              className={cn(
                'w-full flex flex-col transition-opacity duration-300',
                controlsVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
              )}
            >
              <div className="w-full flex items-center justify-between mt-[clamp(0.45rem,1.4vh,0.95rem)] pt-[clamp(0.45rem,1.4vh,0.95rem)] border-t border-white/10">
                <PlayerControls
                  isPlaying={isPlaying}
                  onTogglePlay={togglePlay}
                  onNextTrack={nextTrack}
                  onPreviousTrack={previousTrack}
                  shuffleEnabled={shuffleEnabled}
                  onToggleShuffle={toggleShuffle}
                  repeatMode={repeatMode}
                  onCycleRepeatMode={cycleRepeatMode}
                  size="lg"
                  playButtonColor="primary"
                />

                <LyricsVolumeBox
                  volRefCallback={volRefCallback}
                  setVolume={setVolume}
                  volume={volume}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Right Column (50%): Scrolling Lyrics */}
      <div
        ref={containerRef}
        style={{ willChange: 'scroll-position' }}
        className={`h-full w-full min-w-0 overflow-y-auto custom-scrollbar ${
          !isScrollbarVisible ? 'scrollbar-hidden' : ''
        } flex flex-col items-center justify-start gap-6 pt-[16vh] pb-[22vh] px-8 sm:px-12 lg:px-16 z-20 relative`}
      >
        {isUserScrolled && lines.length > 0 && lines[0].startSecs !== -1 && (
          <button
            onClick={() => {
              lastScrolledMaxLineRef.current = -1;
              lastScrollTargetRef.current = 0;
              lastScrolledInterludeRef.current = null;
              setIsUserScrolled(false);
              scrollToActive(true);
            }}
            style={{
              background: 'linear-gradient(135deg, var(--color-stop-1, #6366f1), var(--color-stop-2, #818cf8))',
              boxShadow: 'none',
              border: 'none',
            }}
            className="fixed bottom-10 right-20 z-30 flex items-center gap-2 px-5 py-2.5 rounded-full text-white text-xs font-semibold backdrop-blur-md transition-all animate-in fade-in slide-in-from-bottom-3 cursor-pointer hover:brightness-110 active:scale-95"
          >
            <Target className="w-4 h-4" />
            <span>Re-sync to music</span>
          </button>
        )}

        {isLoading && lines.length === 0 ? (
          <div className="flex flex-col items-center gap-3 my-auto mx-auto">
            <RefreshCw
              className="w-8 h-8 animate-spin"
              style={{ color: 'var(--color-stop-1, #6366f1)' }}
            />
            <span className="text-sm text-zinc-400 font-medium">Loading synchronized lyrics...</span>
          </div>
        ) : lines.length === 0 ? (
          <div className="flex flex-col items-start gap-3 my-auto max-w-md">
            <Mic2 className="w-12 h-12 text-zinc-600" />
            <h4 className="text-lg font-bold text-white">No lyrics found</h4>
            <p className="text-xs text-zinc-400">
              No synced lyrics were found for this song. Search online databases or search manually.
            </p>
            <div className="flex items-center gap-2 mt-2">
              <button
                onClick={handleManualRefresh}
                style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                className="px-4 py-2 rounded-xl text-white text-xs font-semibold transition-all hover:brightness-110 active:scale-95 flex items-center gap-1.5 cursor-pointer shadow-md"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Auto-Search Online</span>
              </button>
              {onOpenSearch && (
                <button
                  onClick={onOpenSearch}
                  className="px-4 py-2 rounded-xl text-white text-xs font-semibold transition-all bg-white/10 hover:bg-white/15 border border-white/15 active:scale-95 flex items-center gap-1.5 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>Manual Search</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          lines.map((line, idx) => {
            const isUnsynced = line.startSecs === -1;
            const isActive = !isUnsynced && !activeInterlude && activeLineIndices.has(idx);
            const isPast =
              !isActive &&
              ((activeInterlude && idx < activeInterlude.insertIndex) ||
                (!activeInterlude && activeIndex >= 0 && idx < activeIndex) ||
                (idx === activeIndex && !isActive && isCurrentLinePassed));
            const rawDistance = isActive
              ? 0
              : activeInterlude
              ? idx < activeInterlude.insertIndex
                ? Math.abs(activeInterlude.insertIndex - idx)
                : Math.abs(idx - activeInterlude.insertIndex + 1)
              : Math.abs(idx - (activeIndex >= 0 ? activeIndex : 0));
            const distance = Math.min(2, rawDistance);

            const interludeBefore = !isUnsynced
              ? interludeByInsertIndex.get(idx) ?? null
              : null;

            return (
              <React.Fragment key={line.id}>
                {interludeBefore && (
                  <InterludeIndicator
                    key={interludeBefore.key}
                    id={interludeBefore.key}
                    startSecs={interludeBefore.startSecs}
                    endSecs={interludeBefore.endSecs}
                    isPlaying={isPlaying}
                    isActive={activeInterlude?.key === interludeBefore.key}
                    isPast={activeIndex >= interludeBefore.insertIndex}
                    distance={
                      activeInterlude?.key === interludeBefore.key
                        ? 0
                        : Math.min(2, Math.abs(idx - (activeIndex >= 0 ? activeIndex : 0)))
                    }
                    lyricsFontSizePreset={lyricsFontSizePreset}
                    activeFontSize={splitActiveFontSize}
                    onSeek={handleSeek}
                  />
                )}
                <LyricLineRow
                  line={line}
                  idx={idx}
                  isActive={isActive}
                  isPast={isPast}
                  distance={distance}
                  isUnsynced={isUnsynced}
                  lyricsAnimationStyle={lyricsAnimationStyle}
                  lyricsFontSizePreset={lyricsFontSizePreset}
                  isRomanizationEnabled={isRomanizationEnabled}
                  romanizationMode={romanizationMode}
                  isTranslationEnabled={isTranslationEnabled}
                  translationMode={translationMode}
                  activeFontSize={splitActiveFontSize}
                  inactiveFontSize={splitInactiveFontSize}
                  activeLineRef={activeLineRef}
                  onSeek={handleSeek}
                />
              </React.Fragment>
            );
          })
        )}
      </div>

      {/* Pop Out & Exit Lyrics / Karaoke Toggle Buttons (Exact bottom-right corner matching main page bottom bar) */}
      <div
        className={cn(
          'fixed bottom-[22px] right-4 sm:right-6 z-40 flex items-center gap-3 transition-all duration-300',
          controlsVisible
            ? 'opacity-100 translate-y-0 pointer-events-auto'
            : 'opacity-0 translate-y-2.5 pointer-events-none'
        )}
      >
        <Tooltip title="Pop Out Lyrics (Mini Player)">
          <IconButton
            size="sm"
            onClick={handlePopout}
            className="h-9 w-9 p-2 rounded-xl text-white/85 bg-white/6 border border-white/10 backdrop-blur-md transition-transform hover:bg-white/14 hover:scale-105 active:scale-95"
          >
            <PictureInPicture2 size={20} />
          </IconButton>
        </Tooltip>
        <Tooltip title="Exit Lyrics View">
          <IconButton
            size="sm"
            onClick={handleClose}
            className="h-9 w-9 p-2 rounded-xl text-white bg-accent hover:bg-accent hover:brightness-110 hover:scale-105 active:scale-95 shadow-[0_0_14px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_40%,transparent)]"
          >
            <Mic2 size={20} />
          </IconButton>
        </Tooltip>
      </div>
    </div>
  );
};
