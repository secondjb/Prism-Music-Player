import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider, ToastProvider } from '../components/ui';
import { LyricsPopoutView } from '../components/lyrics/LyricsPopoutView';
import { CompanionPairingModal } from '../components/CompanionPairingModal';
import { LyricsSettingsModal } from '../components/lyrics/LyricsSettingsModal';

describe('Modals and Lyrics components (no MUI ThemeProvider)', () => {
  it('LyricsPopoutView controls render inside TooltipProvider without MUI ThemeProvider', () => {
    render(
      <TooltipProvider>
        <ToastProvider>
          <LyricsPopoutView />
        </ToastProvider>
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: /minimize/i })).toBeInTheDocument();
  });

  it('CompanionPairingModal opens and closes cleanly on Escape without MUI ThemeProvider', () => {
    const onClose = vi.fn();

    render(
      <TooltipProvider>
        <CompanionPairingModal open onClose={onClose} />
      </TooltipProvider>,
    );

    expect(screen.getByText(/Prism LAN Sync & Remote/i)).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('LyricsSettingsModal checkboxes render and toggle cleanly without MUI ThemeProvider', () => {
    const toggleWavySeekbar = vi.fn();

    render(
      <TooltipProvider>
        <LyricsSettingsModal
          isOpen
          onClose={vi.fn()}
          backgroundType="album_art_blur"
          setBackgroundType={vi.fn()}
          customBgPath={null}
          setCustomBgPath={vi.fn()}
          customBgColor="#09090b"
          setCustomBgColor={vi.fn()}
          bgBlurAmount={40}
          setBgBlurAmount={vi.fn()}
          bgDimOpacity={0.5}
          setBgDimOpacity={vi.fn()}
          lyricsLayoutMode="centered"
          setLyricsLayoutMode={vi.fn()}
          lyricsAnimationStyle="spring"
          setLyricsAnimationStyle={vi.fn()}
          lyricsFontFamily="Inter"
          setLyricsFontFamily={vi.fn()}
          lyricsFontSizePreset="balanced"
          setLyricsFontSizePreset={vi.fn()}
          activeFontSize={32}
          setLyricsFontSize={vi.fn()}
          isWavySeekbarEnabled={false}
          toggleWavySeekbar={toggleWavySeekbar}
          showAudioSpecs={false}
          toggleShowAudioSpecs={vi.fn()}
          autoHideLyricsControls={false}
          toggleAutoHideLyricsControls={vi.fn()}
          isRomanizationEnabled={false}
          romanizationMode="below"
          handleRomanizationChange={vi.fn()}
          isTranslationEnabled={false}
          translationMode="below"
          handleTranslationChange={vi.fn()}
          preferWordSyncedLyrics={false}
          togglePreferWordSyncedLyrics={vi.fn()}
          inferWordSyncedLyrics={false}
          toggleInferWordSyncedLyrics={vi.fn()}
          lrclibAutoFetch={false}
          setLrclibAutoFetch={vi.fn()}
          preferOnlineLyrics={false}
          setPreferOnlineLyrics={vi.fn()}
          autoEmbedLyrics={false}
          toggleAutoEmbedLyrics={vi.fn()}
          handleManualRefresh={vi.fn().mockResolvedValue(undefined)}
          handleEmbedLyrics={vi.fn().mockResolvedValue(undefined)}
          isLoading={false}
          isEmbedding={false}
          embedSuccess={false}
          rawLrc=""
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Typography/i }));
    const checkbox = screen.getByRole('checkbox', { name: /Wavy Seekbar/i });
    expect(checkbox).toBeInTheDocument();
    fireEvent.click(checkbox);
    expect(toggleWavySeekbar).toHaveBeenCalledTimes(1);
  });
});
