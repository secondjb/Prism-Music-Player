import React, { useState } from 'react';
import {
  Settings2,
  X,
  Palette,
  Type as TypeIcon,
  Languages,
  Activity,
  Waves,
  Globe,
  RefreshCw,
  Save,
  Check,
  Search,
  ChevronRight,
} from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import { convertFileSrc } from '@tauri-apps/api/core';
import { M3Selector } from '../M3Selector';
import { BACKGROUND_OPTIONS, FONT_OPTIONS, ANIMATION_OPTIONS } from './types';
import { Checkbox, IconButton, Tooltip } from '../ui';
import { cn } from '../../utils/cn';

const SETTINGS_FONT_OPTIONS = [
  {
    id: "'Rubik', 'Plus Jakarta Sans', system-ui, sans-serif",
    name: 'Application Default',
    desc: 'Rubik & Plus Jakarta Sans',
    fontFamily: "'Rubik', 'Plus Jakarta Sans', system-ui, sans-serif",
  },
  ...FONT_OPTIONS,
];

export interface LyricsSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  backgroundType: string;
  setBackgroundType: (val: any) => void;
  customBgPath: string | null;
  setCustomBgPath: (path: string | null) => void;
  customBgColor: string;
  setCustomBgColor: (color: string) => void;
  bgBlurAmount: number;
  setBgBlurAmount: (blur: number) => void;
  bgDimOpacity: number;
  setBgDimOpacity: (opacity: number) => void;
  lyricsLayoutMode: 'centered' | 'split';
  setLyricsLayoutMode: (mode: 'centered' | 'split') => void;
  lyricsAnimationStyle: string;
  setLyricsAnimationStyle: (style: any) => void;
  lyricsFontFamily: string;
  setLyricsFontFamily: (font: string) => void;
  lyricsFontSizePreset: string;
  setLyricsFontSizePreset: (preset: any) => void;
  activeFontSize: number;
  setLyricsFontSize: (size: number) => void;
  isWavySeekbarEnabled: boolean;
  toggleWavySeekbar: () => void;
  showAudioSpecs: boolean;
  toggleShowAudioSpecs: () => void;
  autoHideLyricsControls: boolean;
  toggleAutoHideLyricsControls: () => void;
  isRomanizationEnabled: boolean;
  romanizationMode: string;
  handleRomanizationChange: (state: 'off' | 'below' | 'replace') => void;
  isTranslationEnabled: boolean;
  translationMode: string;
  handleTranslationChange: (state: 'off' | 'below' | 'replace') => void;
  preferWordSyncedLyrics: boolean;
  togglePreferWordSyncedLyrics: () => void;
  inferWordSyncedLyrics: boolean;
  toggleInferWordSyncedLyrics: () => void;
  lrclibAutoFetch: boolean;
  setLrclibAutoFetch: (enabled: boolean) => void;
  preferOnlineLyrics: boolean;
  setPreferOnlineLyrics: (enabled: boolean) => void;
  autoEmbedLyrics: boolean;
  toggleAutoEmbedLyrics: () => void;
  handleManualRefresh: () => Promise<void>;
  handleEmbedLyrics: () => Promise<void>;
  isLoading: boolean;
  isEmbedding: boolean;
  embedSuccess: boolean;
  rawLrc: string;
  onOpenSearch?: () => void;
}

export const LyricsSettingsModal: React.FC<LyricsSettingsModalProps> = ({
  isOpen,
  onClose,
  backgroundType,
  setBackgroundType,
  customBgPath,
  setCustomBgPath,
  customBgColor,
  setCustomBgColor,
  bgBlurAmount,
  setBgBlurAmount,
  bgDimOpacity,
  setBgDimOpacity,
  lyricsLayoutMode,
  setLyricsLayoutMode,
  lyricsAnimationStyle,
  setLyricsAnimationStyle,
  lyricsFontFamily,
  setLyricsFontFamily,
  lyricsFontSizePreset,
  setLyricsFontSizePreset,
  activeFontSize,
  setLyricsFontSize,
  isWavySeekbarEnabled,
  toggleWavySeekbar,
  showAudioSpecs,
  toggleShowAudioSpecs,
  autoHideLyricsControls,
  toggleAutoHideLyricsControls,
  isRomanizationEnabled,
  romanizationMode,
  handleRomanizationChange,
  isTranslationEnabled,
  translationMode,
  handleTranslationChange,
  preferWordSyncedLyrics,
  togglePreferWordSyncedLyrics,
  inferWordSyncedLyrics,
  toggleInferWordSyncedLyrics,
  lrclibAutoFetch,
  setLrclibAutoFetch,
  preferOnlineLyrics,
  setPreferOnlineLyrics,
  autoEmbedLyrics,
  toggleAutoEmbedLyrics,
  handleManualRefresh,
  handleEmbedLyrics,
  isLoading,
  isEmbedding,
  embedSuccess,
  rawLrc,
  onOpenSearch,
}) => {
  const [settingsTab, setSettingsTab] = useState<'atmosphere' | 'typography' | 'sync'>('atmosphere');

  const currentRomanizationState = !isRomanizationEnabled ? 'off' : romanizationMode;
  const currentTranslationState = !isTranslationEnabled ? 'off' : translationMode;

  return (
    <>
      {isOpen && (
        <div
          className="absolute right-8 top-20 w-[360px] max-h-[82vh] overflow-y-auto custom-scrollbar prism-modal-surface rounded-2xl p-3 z-50 flex flex-col gap-2.5 text-xs text-zinc-200"
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-white/[0.06] pb-1.5">
            <h3 className="font-bold text-white flex items-center gap-2 flex-1 text-[0.925rem]">
              <Settings2 className="w-4 h-4 text-accent" />
              Lyrics & Visual Settings
            </h3>
            <div className="flex items-center gap-1">
              {onOpenSearch && (
                <Tooltip title="Search Online Lyrics">
                  <IconButton
                    onClick={onOpenSearch}
                    size="xs"
                    className="text-zinc-400 hover:text-white hover:bg-white/10 rounded-lg"
                  >
                    <Search className="w-4 h-4" />
                  </IconButton>
                </Tooltip>
              )}
              <IconButton
                onClick={onClose}
                size="xs"
                className="text-zinc-400 hover:text-white hover:bg-white/10 rounded-lg"
              >
                <X className="w-4 h-4" />
              </IconButton>
            </div>
          </div>

          {/* Tab Navigation */}
          <div className="flex items-center gap-1 bg-white/[0.03] p-1 rounded-[10px] border border-white/[0.06]">
            {(['atmosphere', 'typography', 'sync'] as const).map((tab) => {
              const isActive = settingsTab === tab;
              const labels = {
                atmosphere: { icon: <Palette className="w-3.5 h-3.5" />, label: 'Atmosphere' },
                typography: { icon: <TypeIcon className="w-3.5 h-3.5" />, label: 'Typography' },
                sync: { icon: <Languages className="w-3.5 h-3.5" />, label: 'Sync & Lang' },
              };
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setSettingsTab(tab)}
                  className={cn(
                    'flex-1 h-[30px] px-1.5 rounded-[7px] text-[11.5px] font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer border-0',
                    isActive
                      ? 'bg-accent text-[var(--color-stop-1-text,#ffffff)] shadow-md'
                      : 'bg-transparent text-zinc-400 hover:text-white'
                  )}
                >
                  {labels[tab].icon}
                  <span>{labels[tab].label}</span>
                </button>
              );
            })}
          </div>

          {/* TAB 1: ATMOSPHERE */}
          {settingsTab === 'atmosphere' && (
            <div className="flex flex-col gap-2">
              <M3Selector
                label="Background Theme"
                icon={<Palette className="w-3.5 h-3.5" />}
                value={backgroundType}
                onChange={(val) => setBackgroundType(val)}
                options={BACKGROUND_OPTIONS}
              />

              {/* Custom Photo Wallpaper */}
              {backgroundType === 'custom_photo' && (
                <div className="flex flex-col gap-1.5 p-2.5 rounded-[10px] bg-white/5 border border-white/5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-300 font-medium text-xs">Custom Photo</span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const selected = await open({
                            multiple: false,
                            filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
                          });
                          if (selected && typeof selected === 'string') {
                            const assetUrl = (window as any).__TAURI_INTERNALS__ ? convertFileSrc(selected) : selected;
                            setCustomBgPath(assetUrl);
                          }
                        } catch (e) {
                          console.warn('Pick background image error:', e);
                        }
                      }}
                      className="px-2.5 py-1 rounded-md text-white text-[11px] font-semibold border-0 cursor-pointer bg-accent"
                    >
                      Choose Image...
                    </button>
                  </div>
                  {customBgPath && (
                    <span className="text-zinc-500 overflow-hidden text-ellipsis whitespace-nowrap text-[11px]">
                      {customBgPath}
                    </span>
                  )}
                </div>
              )}

              {/* Solid Color Tint */}
              {backgroundType === 'solid_color' && (
                <div className="flex flex-col gap-1.5 p-2.5 rounded-[10px] bg-white/5 border border-white/5">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300 font-medium text-xs">Color Tint</span>
                    <input
                      type="color"
                      value={customBgColor}
                      onChange={(e) => setCustomBgColor(e.target.value)}
                      className="w-6 h-6 rounded-md cursor-pointer bg-transparent border-0"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {['#09090b', '#0f172a', '#18181b', '#1e1b4b', '#311042', '#064e3b'].map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setCustomBgColor(hex)}
                        className={cn(
                          'w-5 h-5 rounded-full cursor-pointer transition-transform',
                          customBgColor.toLowerCase() === hex
                            ? 'border-2 border-white scale-120'
                            : 'border border-white/20'
                        )}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Blur & Dim Sliders */}
              {(backgroundType === 'album_art_blur' || backgroundType === 'custom_photo') && (
                <div className="flex flex-col gap-2 p-2.5 rounded-[10px] bg-white/5 border border-white/5">
                  <div className="flex flex-col gap-1">
                    <div className="flex justify-between text-xs text-zinc-300">
                      <span>Blur Amount</span>
                      <span className="font-mono">{bgBlurAmount}px</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={2}
                      value={bgBlurAmount}
                      onChange={(e) => setBgBlurAmount(parseInt(e.target.value, 10))}
                      className="w-full h-1.5 bg-white/10 rounded-lg appearance-none cursor-pointer accent-[var(--color-stop-1,#6366f1)]"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <div className="flex justify-between text-xs text-zinc-300">
                      <span>Dim Tint Overlay</span>
                      <span className="font-mono tabular-nums">{Math.round(bgDimOpacity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={0.9}
                      step={0.05}
                      value={bgDimOpacity}
                      onChange={(e) => setBgDimOpacity(parseFloat(e.target.value))}
                      className="w-full h-1.5 bg-white/10 rounded-lg appearance-none cursor-pointer accent-[var(--color-stop-1,#6366f1)]"
                    />
                  </div>
                </div>
              )}

              {/* Lyrics Layout Mode */}
              <div className="flex flex-col gap-1.5">
                <span className="text-zinc-300 font-semibold text-xs">Screen Layout</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['centered', 'split'] as const).map((mode) => {
                    const isSel = lyricsLayoutMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setLyricsLayoutMode(mode)}
                        className={cn(
                          'py-1.5 px-2 rounded-lg text-[11.5px] font-semibold cursor-pointer transition-all',
                          isSel
                            ? 'border-0 bg-accent text-[var(--color-stop-1-text,#ffffff)]'
                            : 'border border-white/5 bg-white/5 text-zinc-400 hover:bg-white/10 hover:text-white'
                        )}
                      >
                        {mode === 'centered' ? 'Centered Focus' : 'Side-by-Side Split'}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: TYPOGRAPHY */}
          {settingsTab === 'typography' && (
            <div className="flex flex-col gap-2">
              <M3Selector
                label="Lyric Animation Style"
                icon={<Activity className="w-3.5 h-3.5" />}
                value={lyricsAnimationStyle}
                onChange={(val) => setLyricsAnimationStyle(val)}
                options={ANIMATION_OPTIONS}
              />

              <M3Selector
                label="Lyrics Typography & Font"
                icon={<TypeIcon className="w-3.5 h-3.5" />}
                value={lyricsFontFamily}
                onChange={(val) => setLyricsFontFamily(val)}
                options={SETTINGS_FONT_OPTIONS}
              />

              {/* Lyrics Size Presets */}
              <div className="flex flex-col gap-1.5">
                <span className="text-zinc-300 font-semibold text-xs">Lyrics Size Preset</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['normal', 'balanced', 'large', 'maximum'] as const).map((preset) => {
                    const isSel = lyricsFontSizePreset === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setLyricsFontSizePreset(preset)}
                        className={cn(
                          'py-1.5 px-2 rounded-lg text-[11.5px] font-semibold capitalize cursor-pointer transition-all',
                          isSel
                            ? 'border-0 bg-accent text-[var(--color-stop-1-text,#ffffff)]'
                            : 'border border-white/5 bg-white/5 text-zinc-400 hover:bg-white/10 hover:text-white'
                        )}
                      >
                        {preset === 'maximum' ? 'Max Space' : preset}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Manual Font Size Slider */}
              <div className="flex flex-col gap-1.5 p-2.5 rounded-[10px] bg-white/5 border border-white/5">
                <div className="flex justify-between text-xs text-zinc-300">
                  <span>Manual Font Size</span>
                  <span className="font-mono font-bold text-accent">
                    {Math.round(activeFontSize)}px
                  </span>
                </div>
                <input
                  type="range"
                  min={18}
                  max={150}
                  step={1}
                  value={activeFontSize}
                  onChange={(e) => {
                    setLyricsFontSizePreset('manual');
                    setLyricsFontSize(parseInt(e.target.value, 10));
                  }}
                  style={{
                    background: `linear-gradient(to right, var(--color-stop-1, #6366f1) 0%, var(--color-stop-2, #818cf8) ${
                      ((activeFontSize - 18) / (150 - 18)) * 100
                    }%, #27272a ${((activeFontSize - 18) / (150 - 18)) * 100}%)`,
                  }}
                  className="w-full h-1.5 rounded-full appearance-none cursor-pointer slider-m3"
                />
              </div>

              {/* Checkboxes */}
              <div className="flex items-center justify-between py-1.5 px-2.5 rounded-[10px] bg-white/5 border border-white/5">
                <div className="flex items-center gap-2">
                  <Waves className="w-4 h-4 text-accent" />
                  <span className="text-white font-medium text-xs">Wavy Seekbar</span>
                </div>
                <Checkbox
                  checked={isWavySeekbarEnabled}
                  onChange={() => toggleWavySeekbar()}
                  size="sm"
                  aria-label="Wavy Seekbar"
                />
              </div>

              <div className="flex items-center justify-between py-1.5 px-2.5 rounded-[10px] bg-white/5 border border-white/5">
                <div className="flex flex-col">
                  <span className="text-white font-medium text-xs">Audio Specs Badge</span>
                  <span className="text-zinc-400 text-[10.5px]">FLAC sample rate & bit depth</span>
                </div>
                <Checkbox
                  checked={showAudioSpecs}
                  onChange={() => toggleShowAudioSpecs()}
                  size="sm"
                  aria-label="Audio Specs Badge"
                />
              </div>

              <div className="flex items-center justify-between py-1.5 px-2.5 rounded-[10px] bg-white/5 border border-white/5">
                <div className="flex flex-col">
                  <span className="text-white font-medium text-xs">Auto-hide Controls</span>
                  <span className="text-zinc-400 text-[10.5px]">Fade buttons during playback</span>
                </div>
                <Checkbox
                  checked={autoHideLyricsControls}
                  onChange={() => toggleAutoHideLyricsControls()}
                  size="sm"
                  aria-label="Auto-hide Controls"
                />
              </div>
            </div>
          )}

          {/* TAB 3: SYNC & LANGUAGES */}
          {settingsTab === 'sync' && (
            <div className="flex flex-col gap-1.5">
              {/* Romanization */}
              <div className="flex flex-col gap-1.5 p-2 rounded-[10px] bg-white/5 border border-white/6">
                <div className="flex items-center gap-1.5">
                  <Languages className="w-4 h-4 text-accent" />
                  <span className="text-white font-semibold text-xs">Lyric Romanization</span>
                </div>
                <div className="grid grid-cols-3 gap-1 bg-black/40 p-1 rounded-lg border border-white/8">
                  {(['off', 'below', 'replace'] as const).map((mode) => {
                    const isSel = currentRomanizationState === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => handleRomanizationChange(mode)}
                        className={cn(
                          'py-1 rounded-md text-[11px] font-semibold capitalize border-0 cursor-pointer transition-all',
                          isSel
                            ? 'bg-accent text-[var(--color-stop-1-text,#ffffff)]'
                            : 'bg-transparent text-zinc-400 hover:text-white'
                        )}
                      >
                        {mode}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Translation */}
              <div className="flex flex-col gap-1.5 p-2 rounded-[10px] bg-white/5 border border-white/6">
                <div className="flex items-center gap-1.5">
                  <Globe className="w-4 h-4 text-accent" />
                  <span className="text-white font-semibold text-xs">Lyric Translation</span>
                </div>
                <div className="grid grid-cols-3 gap-1 bg-black/40 p-1 rounded-lg border border-white/8">
                  {(['off', 'below', 'replace'] as const).map((mode) => {
                    const isSel = currentTranslationState === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => handleTranslationChange(mode)}
                        className={cn(
                          'py-1 rounded-md text-[11px] font-semibold capitalize border-0 cursor-pointer transition-all',
                          isSel
                            ? 'bg-accent text-[var(--color-stop-1-text,#ffffff)]'
                            : 'bg-transparent text-zinc-400 hover:text-white'
                        )}
                      >
                        {mode}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Sync Options Checkboxes */}
              <div className="flex items-center justify-between py-1.5 px-2.5 rounded-[10px] bg-white/5">
                <div className="flex flex-col">
                  <span className="text-white font-medium text-xs">Prefer Word/Syllable Sync</span>
                  <span className="text-zinc-400 text-[10.5px] leading-tight">Query rich syllable timing</span>
                </div>
                <Checkbox
                  checked={preferWordSyncedLyrics}
                  onChange={() => togglePreferWordSyncedLyrics()}
                  size="sm"
                  aria-label="Prefer Word/Syllable Sync"
                />
              </div>

              <div className="flex items-center justify-between py-1.5 px-2.5 rounded-[10px] bg-white/5">
                <div className="flex flex-col">
                  <span className="text-white font-medium text-xs">Infer Word-by-Word Sync</span>
                  <span className="text-zinc-400 text-[10.5px] leading-tight">Estimate word timing</span>
                </div>
                <Checkbox
                  checked={inferWordSyncedLyrics}
                  onChange={() => toggleInferWordSyncedLyrics()}
                  size="sm"
                  aria-label="Infer Word-by-Word Sync"
                />
              </div>

              <div className="flex items-center justify-between py-1.5 px-2.5 rounded-[10px] bg-white/5">
                <div className="flex flex-col">
                  <span className="text-white font-medium text-xs">Auto-fetch Online Lyrics</span>
                  <span className="text-zinc-400 text-[10.5px] leading-tight">Search online database</span>
                </div>
                <Checkbox
                  checked={lrclibAutoFetch}
                  onChange={(checked) => setLrclibAutoFetch(checked)}
                  size="sm"
                  aria-label="Auto-fetch Online Lyrics"
                />
              </div>

              <div className="flex items-center justify-between py-1.5 px-2.5 rounded-[10px] bg-white/5">
                <div className="flex flex-col">
                  <span className="text-white font-medium text-xs">Prefer Online Over Embedded</span>
                  <span className="text-zinc-400 text-[10.5px] leading-tight">Prioritize online synced</span>
                </div>
                <Checkbox
                  checked={preferOnlineLyrics}
                  onChange={(checked) => setPreferOnlineLyrics(checked)}
                  size="sm"
                  aria-label="Prefer Online Over Embedded"
                />
              </div>

              <div className="flex items-center justify-between py-1.5 px-2.5 rounded-[10px] bg-white/5">
                <div className="flex flex-col">
                  <span className="text-white font-medium text-xs">Auto-embed to Audio</span>
                  <span className="text-zinc-400 text-[10.5px] leading-tight">Save fetched lyrics to file</span>
                </div>
                <Checkbox
                  checked={autoEmbedLyrics}
                  onChange={() => toggleAutoEmbedLyrics()}
                  size="sm"
                  aria-label="Auto-embed to Audio"
                />
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col gap-1.5 pt-1">
                {onOpenSearch && (
                  <button
                    type="button"
                    onClick={onOpenSearch}
                    className="flex items-center justify-between w-full py-2 px-2.5 rounded-[10px] border border-white/12 bg-white/6 text-white cursor-pointer transition-all hover:bg-white/12 hover:border-accent"
                  >
                    <div className="flex items-center gap-2">
                      <div className="w-[26px] h-[26px] rounded-[7px] flex items-center justify-center bg-accent/25 text-accent">
                        <Search className="w-3.5 h-3.5" />
                      </div>
                      <div className="text-left">
                        <span className="block font-semibold text-[11.5px] text-white">
                          Search Online Lyrics
                        </span>
                        <span className="text-zinc-400 text-[10px]">
                          Apple Music, Kugou, BetterLyrics, Unison
                        </span>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-zinc-400" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleManualRefresh}
                  className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11.5px] font-semibold border-0 bg-accent text-[var(--color-stop-1-text,#ffffff)] cursor-pointer hover:brightness-110"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                  Refresh Online Lyrics
                </button>

                <button
                  type="button"
                  onClick={handleEmbedLyrics}
                  disabled={isEmbedding || !rawLrc.trim()}
                  className={cn(
                    'flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11.5px] font-semibold border-0 text-[var(--color-stop-1-text,#ffffff)] cursor-pointer hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed',
                    embedSuccess ? 'bg-emerald-500' : 'bg-accent'
                  )}
                >
                  {embedSuccess ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Embedded to File!
                    </>
                  ) : (
                    <>
                      <Save className={`w-3.5 h-3.5 ${isEmbedding ? 'animate-pulse' : ''}`} />
                      {isEmbedding ? 'Embedding...' : 'Embed Lyrics to File'}
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};
