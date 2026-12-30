import React from 'react';
import {
  Mic2,
  Settings2,
  X,
  Languages,
  Globe,
  Maximize2,
  Minimize2,
  PictureInPicture2,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Track } from '../../types/player';
import { IconButton, Tooltip } from '../ui';
import { cn } from '../../utils/cn';

export interface LyricsHeaderProps {
  controlsVisible: boolean;
  isUnsynced: boolean;
  isWordSynced: boolean;
  inferWordSyncedLyrics: boolean;
  showAudioSpecs: boolean;
  currentTrack: Track | null;
  isRomanizationEnabled: boolean;
  toggleRomanization: () => void;
  isTranslationEnabled: boolean;
  toggleTranslation: () => void;
  showSettings: boolean;
  setShowSettings: (show: boolean | ((prev: boolean) => boolean)) => void;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  handleClose: () => void;
}

export const LyricsHeader: React.FC<LyricsHeaderProps> = ({
  controlsVisible,
  isUnsynced,
  isWordSynced,
  inferWordSyncedLyrics,
  showAudioSpecs,
  currentTrack,
  isRomanizationEnabled,
  toggleRomanization,
  isTranslationEnabled,
  toggleTranslation,
  showSettings,
  setShowSettings,
  isFullscreen,
  toggleFullscreen,
  handleClose,
}) => {
  const toggleBtnClass = (active: boolean) =>
    cn(
      'h-10 w-10 rounded-xl border transition-colors',
      active
        ? 'border-transparent bg-accent text-[var(--color-stop-1-text,#ffffff)] shadow-lg hover:bg-accent hover:text-white'
        : 'border-white/10 bg-transparent text-zinc-400 hover:bg-white/10 hover:text-white'
    );

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isFullscreen) return;
    if ((e.target as HTMLElement).closest('button')) return;
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      getCurrentWindow().toggleMaximize().catch(() => {});
    }
  };

  return (
    <div
      data-tauri-drag-region={!isFullscreen ? true : undefined}
      onDoubleClick={handleHeaderDoubleClick}
      className={`flex items-center justify-between z-10 transition-[opacity,transform] duration-300 ease-out ${
        controlsVisible ? 'opacity-100 translate-y-0 pointer-events-auto' : 'opacity-0 -translate-y-5 pointer-events-none'
      }`}
    >
      <div
        data-tauri-drag-region={!isFullscreen ? true : undefined}
        className="flex flex-row items-center gap-3"
      >
        <div
          className="w-10 h-10 rounded-xl flex items-center justify-center border"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
            color: 'var(--color-stop-1, #6366f1)',
            borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
          }}
        >
          <Mic2 className="w-5 h-5" />
        </div>

        <div className="min-w-0">
          <div
            className="font-bold text-white text-base overflow-hidden text-ellipsis whitespace-nowrap"
            title={
              isUnsynced
                ? 'Plain unsynced lyrics'
                : isWordSynced
                ? 'Native word-by-word timestamps from LRC file'
                : inferWordSyncedLyrics
                ? 'Line-synced lyrics (word timing is inferred)'
                : 'Line-synced lyrics'
            }
          >
            {isUnsynced
              ? 'Unsynced Lyrics'
              : isWordSynced
              ? 'Word Synced Lyrics'
              : 'Synced Lyrics'}
          </div>
        </div>

        {showAudioSpecs && currentTrack && (
          <div className="ml-3 text-xs font-mono text-zinc-400 bg-white/5 px-3 py-1 rounded-[10px] border border-white/10 shrink-0">
            {currentTrack.bit_rate_kbps ? `${currentTrack.bit_rate_kbps} kb/s • ` : ''}
            {(currentTrack.sample_rate / 1000).toFixed(1)} kHz
          </div>
        )}
      </div>

      {/* Draggable empty spacer */}
      <div
        data-tauri-drag-region={!isFullscreen ? true : undefined}
        className="flex-1 h-10 min-w-[24px]"
      />

      <div className="flex flex-row items-center gap-2">
        {/* Romanization Toggle */}
        <Tooltip title={isRomanizationEnabled ? 'Romanization Enabled' : 'Romanization Disabled'}>
          <IconButton
            onClick={toggleRomanization}
            className={toggleBtnClass(isRomanizationEnabled)}
          >
            <Languages className="w-5 h-5" />
          </IconButton>
        </Tooltip>

        {/* Translation Toggle */}
        <Tooltip title={isTranslationEnabled ? 'Translation Enabled' : 'Translation Disabled'}>
          <IconButton
            onClick={toggleTranslation}
            className={toggleBtnClass(isTranslationEnabled)}
          >
            <Globe className="w-5 h-5" />
          </IconButton>
        </Tooltip>

        {/* Settings Toggle */}
        <Tooltip title="Lyrics & Visual Settings">
          <IconButton
            onClick={() => setShowSettings((prev) => !prev)}
            className={toggleBtnClass(showSettings)}
          >
            <Settings2 className="w-5 h-5" />
          </IconButton>
        </Tooltip>

        {/* Pop Out Mini Player Toggle */}
        <Tooltip title="Pop Out Lyrics (Mini Player)">
          <IconButton
            onClick={() => {
              if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
                invoke('open_lyrics_popout').catch((e) => console.warn('Failed to open lyrics popout:', e));
              }
            }}
            className={toggleBtnClass(false)}
          >
            <PictureInPicture2 className="w-5 h-5" />
          </IconButton>
        </Tooltip>

        {/* Fullscreen Toggle */}
        <Tooltip title={isFullscreen ? 'Exit Fullscreen (F11)' : 'Fullscreen (F11)'}>
          <IconButton
            onClick={toggleFullscreen}
            className={toggleBtnClass(isFullscreen)}
          >
            {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
          </IconButton>
        </Tooltip>

        {/* Close Button */}
        <Tooltip title="Close Lyrics View">
          <IconButton
            onClick={handleClose}
            className={toggleBtnClass(false)}
          >
            <X className="w-5 h-5" />
          </IconButton>
        </Tooltip>
      </div>
    </div>
  );
};
