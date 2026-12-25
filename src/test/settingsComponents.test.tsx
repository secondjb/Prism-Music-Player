import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AudioSettingsSection } from '../components/settings/AudioSettingsSection';
import { ChatSettingsSection } from '../components/settings/ChatSettingsSection';
import { usePlayerStore } from '../store/usePlayerStore';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(() => Promise.resolve(null)),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

describe('Settings components without MUI ThemeProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePlayerStore.setState({
      tracks: [],
      isGaplessEnabled: true,
      crossfadeDuration: 0,
      replayGainMode: 'off',
      rememberPerDeviceVolume: false,
      chatBrainMode: 'auto',
      localAiConfig: {
        enabled: false,
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: '',
        timeoutMs: 15000,
      },
    });
  });

  it('AudioSettingsSection renders sliders and checkboxes and updates store', () => {
    const onNotifyReplayGain = vi.fn();

    render(
      <AudioSettingsSection
        isCollapsed={false}
        onToggleCollapse={() => {}}
        shouldShow={true}
        onNotifyReplayGain={onNotifyReplayGain}
      />
    );

    const gaplessCheckbox = screen.getByRole('checkbox', { name: 'Gapless Playback' });
    expect(gaplessCheckbox).toBeInTheDocument();
    expect(gaplessCheckbox).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(gaplessCheckbox);
    expect(usePlayerStore.getState().isGaplessEnabled).toBe(false);

    const perDeviceCheckbox = screen.getByRole('checkbox', {
      name: 'Per-Device Volume Memory',
    });
    expect(perDeviceCheckbox).toBeInTheDocument();
    expect(perDeviceCheckbox).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(perDeviceCheckbox);
    expect(usePlayerStore.getState().rememberPerDeviceVolume).toBe(true);

    const crossfadeSlider = screen.getByRole('slider', { name: 'Crossfade Duration' });
    expect(crossfadeSlider).toBeInTheDocument();
    expect(crossfadeSlider).toHaveAttribute('aria-valuenow', '0');
  });

  it('ChatSettingsSection renders inputs and buttons cleanly without MUI ThemeProvider', () => {
    render(
      <ChatSettingsSection
        isCollapsed={false}
        onToggleCollapse={() => {}}
        shouldShow={true}
      />
    );

    expect(screen.getByText('Chat DJ Brain')).toBeInTheDocument();
    expect(screen.getByLabelText('Custom loopback URL (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('Model name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Auto-Detect/i })).toBeInTheDocument();

    const urlInput = screen.getByLabelText('Custom loopback URL (optional)');
    fireEvent.change(urlInput, { target: { value: 'https://invalid.example.com' } });
    expect(urlInput).toHaveAttribute('aria-invalid', 'true');
  });
});
