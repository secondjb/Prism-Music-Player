import React, { useEffect, useState, useCallback, useRef } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import {
  setP2pActiveDevice,
  broadcastP2pFrame,
  broadcastRoutingSync,
  computeEffectiveStatsOnly,
} from '../utils/p2pSync';
import { invoke } from '@tauri-apps/api/core';
import {
  Speaker,
  Star,
  X,
  Smartphone,
  Monitor,
  Check,
  Music2,
  RefreshCw,
  Volume2,
  EyeOff,
  Eye,
  ArrowRight,
} from 'lucide-react';

export interface AudioDeviceInfo {
  name: string;
  is_default: boolean;
  is_active: boolean;
  default_sample_rate: number;
  default_channels: number;
  default_format: string;
  min_sample_rate: number;
  max_sample_rate: number;
  supported_channels: number[];
  supported_formats: string[];
}

export interface AudioOutputDetails {
  devices: AudioDeviceInfo[];
  active_device_name: string;
  active_sample_rate: number;
  active_channels: number;
  active_format: string;
  is_playing: boolean;
}

const STORAGE_KEY_HIDDEN_DEVICES = 'prism_hidden_audio_devices';

interface AudioDeviceModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const AudioDeviceModal: React.FC<AudioDeviceModalProps> = ({ isOpen, onClose }) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isDesktopAudioEnabled = usePlayerStore((s) => s.isDesktopAudioEnabled);
  const setIsDesktopAudioEnabled = usePlayerStore((s) => s.setIsDesktopAudioEnabled);
  const isCompanionAudioEnabled = usePlayerStore((s) => s.isCompanionAudioEnabled);
  const setIsCompanionAudioEnabled = usePlayerStore((s) => s.setIsCompanionAudioEnabled);
  const starredDeviceId = usePlayerStore((s) => s.starredDeviceId);
  const setStarredDeviceId = usePlayerStore((s) => s.setStarredDeviceId);
  const p2pConnectedClients = usePlayerStore((s) => s.p2pConnectedClients);
  const statsOnlySync = usePlayerStore((s) => s.statsOnlySync);
  const peerStatsOnlySync = usePlayerStore((s) => s.peerStatsOnlySync);
  const effectiveStatsOnly = computeEffectiveStatsOnly(statsOnlySync, peerStatsOnlySync);
  const setP2pActiveDeviceId = usePlayerStore((s) => s.setP2pActiveDeviceId);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);

  const [details, setDetails] = useState<AudioOutputDetails | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [switchingDeviceName, setSwitchingDeviceName] = useState<string | null>(null);

  const activeSwitchSeqRef = useRef(0);

  const [hiddenDeviceNames, setHiddenDeviceNames] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_HIDDEN_DEVICES);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (modalRef.current && !modalRef.current.contains(target as Node)) {
        if (target && target.closest('[data-audio-speaker-btn]')) {
          return;
        }
        onClose();
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [isOpen, onClose]);

  const toggleHideDevice = (e: React.MouseEvent, devName: string) => {
    e.stopPropagation();
    setHiddenDeviceNames((prev) => {
      const next = prev.includes(devName)
        ? prev.filter((name) => name !== devName)
        : [...prev, devName];
      try {
        localStorage.setItem(STORAGE_KEY_HIDDEN_DEVICES, JSON.stringify(next));
      } catch (err) {
        console.warn('Failed to save hidden devices to localStorage', err);
      }
      return next;
    });
  };

  const fetchDetails = useCallback(async (force = false) => {
    if (!window.__TAURI_INTERNALS__) return;
    try {
      if (force) setIsLoading(true);
      const res = await invoke<AudioOutputDetails>('get_audio_output_details', { forceRefresh: force });
      setDetails(res);
      if (res && res.active_device_name) {
        usePlayerStore.getState().setActiveAudioDeviceName(res.active_device_name);
      }
    } catch (e) {
      console.warn('Failed to fetch audio output details:', e);
    } finally {
      if (force) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      fetchDetails(true);
    }
  }, [isOpen, fetchDetails]);

  const handleSelectDevice = async (dev: AudioDeviceInfo) => {
    if (switchingDeviceName === dev.name) {
      return;
    }

    const currentSeq = ++activeSwitchSeqRef.current;
    setSwitchingDeviceName(dev.name);
    usePlayerStore.getState().setActiveAudioDeviceName(dev.name);

    setDetails((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        active_device_name: dev.name,
        active_sample_rate:
          currentTrack?.sample_rate &&
          currentTrack.sample_rate >= dev.min_sample_rate &&
          currentTrack.sample_rate <= dev.max_sample_rate
            ? currentTrack.sample_rate
            : dev.max_sample_rate > dev.default_sample_rate
            ? dev.max_sample_rate
            : dev.default_sample_rate,
        active_channels: dev.default_channels,
        active_format: dev.default_format,
        devices: prev.devices.map((d) => ({
          ...d,
          is_active: d.name === dev.name,
        })),
      };
    });

    try {
      const targetName = dev.is_default ? null : dev.name;
      await invoke('set_audio_output_device', { deviceName: targetName });

      if (currentSeq !== activeSwitchSeqRef.current) {
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, 300));

      if (currentSeq !== activeSwitchSeqRef.current) return;

      const updated = await invoke<AudioOutputDetails>('get_audio_output_details', { forceRefresh: true });
      if (currentSeq === activeSwitchSeqRef.current) {
        setDetails(updated);
        setSwitchingDeviceName(null);
      }
    } catch (e) {
      if (currentSeq === activeSwitchSeqRef.current) {
        console.warn('Failed to set audio output device:', e);
        setSwitchingDeviceName(null);
      }
    }
  };

  if (!isOpen) return null;

  const fileExt = currentTrack?.path
    ? currentTrack.path.split('.').pop()?.toUpperCase() || 'AUDIO'
    : 'FLAC';

  const trackRateKhz = currentTrack?.sample_rate ? (currentTrack.sample_rate / 1000).toFixed(1) : '44.1';
  const trackBitDepth = currentTrack?.bit_depth || 16;
  const trackBitrate = currentTrack?.bit_rate_kbps ? `${currentTrack.bit_rate_kbps} kbps` : null;

  const activeDeviceRateKhz = details?.active_sample_rate
    ? (details.active_sample_rate / 1000).toFixed(1)
    : '48.0';

  const isBitPerfect =
    currentTrack &&
    details &&
    details.active_sample_rate > 0 &&
    currentTrack.sample_rate === details.active_sample_rate;

  const isHiRes =
    (currentTrack?.sample_rate && currentTrack.sample_rate >= 88200) ||
    trackBitDepth >= 24;

  const allDevices = details?.devices || [];
  const visibleDevices = allDevices.filter((d) => !hiddenDeviceNames.includes(d.name));
  const hiddenDevices = allDevices.filter((d) => hiddenDeviceNames.includes(d.name));
  const hiddenCount = hiddenDevices.length;

  return (
    <div
      ref={modalRef}
      className="fixed bottom-28 right-6 w-[420px] max-w-[calc(100vw-2rem)] z-50 p-0 animate-in fade-in zoom-in-95 duration-150"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="w-full rounded-2xl overflow-hidden flex flex-col max-h-[76vh] prism-modal-surface">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/[0.07]">
          <div className="flex items-center gap-2 min-w-0">
            <Speaker
              className="w-4 h-4 shrink-0"
              style={{ color: 'var(--color-stop-1, #6366f1)' }}
            />
            <h2 className="text-sm font-semibold leading-none text-white tracking-tight truncate">
              Audio Output
            </h2>
            {isHiRes && (
              <span
                className="inline-flex items-center leading-none text-[10px] font-semibold px-2 py-1 rounded-md tabular-nums shrink-0"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                  color: 'var(--color-stop-1, #6366f1)',
                }}
              >
                Hi-Res
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => fetchDetails(true)}
              disabled={isLoading}
              className="p-1.5 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] transition-colors disabled:opacity-40"
              title="Rescan audio devices"
              aria-label="Rescan audio devices"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] transition-colors"
              title="Close"
              aria-label="Close"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex flex-col overflow-y-auto custom-scrollbar p-4 gap-4">
          {/* Active Playback Quality Card */}
          <div className="rounded-xl bg-white/[0.04] border border-white/[0.08] p-3.5 flex flex-col gap-3">
            {currentTrack ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-white truncate">
                      {currentTrack.title}
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                      {currentTrack.artist || 'Unknown Artist'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white/[0.08] text-zinc-200 tabular-nums">
                      {fileExt}
                    </span>
                    {trackBitrate && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-300 tabular-nums">
                        {trackBitrate}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-lg bg-black/25 border border-white/[0.06] px-2.5 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-medium">
                      Source Audio
                    </div>
                    <div className="text-xs font-semibold text-white tabular-nums mt-0.5">
                      {trackRateKhz} kHz
                    </div>
                    <div className="text-[10px] text-zinc-400 tabular-nums">
                      {trackBitDepth}-bit · {(currentTrack.channels || 2) === 1 ? 'Mono' : 'Stereo'}
                    </div>
                  </div>

                  <div
                    className="rounded-lg border px-2.5 py-2"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 10%, transparent)',
                      borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, transparent)',
                    }}
                  >
                    <div className="text-[10px] uppercase tracking-wider text-zinc-400 font-medium">
                      Output Stream
                    </div>
                    <div
                      className="text-xs font-semibold tabular-nums mt-0.5"
                      style={{ color: isBitPerfect ? '#34d399' : 'var(--color-stop-1, #6366f1)' }}
                    >
                      {activeDeviceRateKhz} kHz
                    </div>
                    <div className="text-[10px] text-zinc-300 tabular-nums">
                      {details?.active_format || 'F32'} · {(details?.active_channels || 2) === 1 ? 'Mono' : 'Stereo'}
                    </div>
                  </div>
                </div>

                {!isBitPerfect && details && details.active_sample_rate > 0 && (
                  <div className="flex items-center gap-1.5 text-[10px] text-zinc-400 tabular-nums">
                    <ArrowRight className="w-3 h-3 text-zinc-500 shrink-0" />
                    <span>Resampled to {activeDeviceRateKhz} kHz device clock</span>
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center gap-2.5 text-xs text-zinc-400">
                <Music2 className="w-4 h-4 text-zinc-600 shrink-0" />
                <span className="tabular-nums">
                  Engine ready · {activeDeviceRateKhz} kHz {details?.active_format || 'F32'}
                </span>
              </div>
            )}
          </div>

          {/* Output Routing (hidden in Stats-Only Sync mode) */}
          {!effectiveStatsOnly && (
            <div className="flex flex-col gap-1.5">
              <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500 px-0.5">
                Output Routing
              </div>
              <div className="rounded-xl bg-white/[0.03] border border-white/[0.07] divide-y divide-white/[0.06] overflow-hidden">
                <label className="flex items-center justify-between px-3 py-2.5 hover:bg-white/[0.04] transition-colors cursor-pointer">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Monitor className="w-4 h-4 text-zinc-400 shrink-0" />
                    <span className="text-xs font-medium text-zinc-200 truncate">
                      This Computer
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        setStarredDeviceId('desktop');
                        broadcastRoutingSync(isDesktopAudioEnabled, isCompanionAudioEnabled, 'desktop');
                      }}
                      className="p-1 rounded-md hover:bg-white/[0.06] transition-colors"
                      title={starredDeviceId === 'desktop' ? 'Queue authority' : 'Set as queue authority'}
                      aria-label="Set This Computer as queue authority"
                    >
                      <Star
                        className="w-3.5 h-3.5 transition-colors"
                        style={
                          starredDeviceId === 'desktop'
                            ? {
                                color: 'var(--color-stop-1, #6366f1)',
                                fill: 'var(--color-stop-1, #6366f1)',
                              }
                            : { color: '#52525b' }
                        }
                      />
                    </button>
                    <input
                      type="checkbox"
                      checked={isDesktopAudioEnabled}
                      onChange={(e) => {
                        const en = e.target.checked;
                        setIsDesktopAudioEnabled(en);
                        broadcastRoutingSync(en, isCompanionAudioEnabled, starredDeviceId);
                        if (!en && isPlaying) togglePlay();
                        else if (en && !isPlaying) togglePlay();
                      }}
                      className="w-3.5 h-3.5 rounded cursor-pointer"
                      style={{ accentColor: 'var(--color-stop-1, #6366f1)' }}
                    />
                  </div>
                </label>

                <label className="flex items-center justify-between px-3 py-2.5 hover:bg-white/[0.04] transition-colors cursor-pointer">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Smartphone className="w-4 h-4 text-zinc-400 shrink-0" />
                    <div className="flex items-baseline gap-2 min-w-0">
                      <span className="text-xs font-medium text-zinc-200 truncate">
                        Companion Phone
                      </span>
                      {p2pConnectedClients > 0 && (
                        <span className="text-[10px] text-zinc-500 tabular-nums shrink-0">
                          {p2pConnectedClients} synced
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        setStarredDeviceId('companion');
                        broadcastRoutingSync(isDesktopAudioEnabled, isCompanionAudioEnabled, 'companion');
                      }}
                      className="p-1 rounded-md hover:bg-white/[0.06] transition-colors"
                      title={starredDeviceId === 'companion' ? 'Queue authority' : 'Set as queue authority'}
                      aria-label="Set Companion Phone as queue authority"
                    >
                      <Star
                        className="w-3.5 h-3.5 transition-colors"
                        style={
                          starredDeviceId === 'companion'
                            ? {
                                color: 'var(--color-stop-1, #6366f1)',
                                fill: 'var(--color-stop-1, #6366f1)',
                              }
                            : { color: '#52525b' }
                        }
                      />
                    </button>
                    <input
                      type="checkbox"
                      checked={isCompanionAudioEnabled}
                      onChange={async (e) => {
                        const en = e.target.checked;
                        setIsCompanionAudioEnabled(en);
                        broadcastRoutingSync(isDesktopAudioEnabled, en, starredDeviceId);
                        const target = en ? (isDesktopAudioEnabled ? 'both' : 'local') : 'desktop';
                        setP2pActiveDeviceId(target);
                        try {
                          await setP2pActiveDevice(target);
                          await broadcastP2pFrame({
                            type: 'command',
                            action: en ? 'PLAY' : 'PAUSE',
                          });
                        } catch (err) {
                          console.error('Failed to set companion target:', err);
                        }
                      }}
                      className="w-3.5 h-3.5 rounded cursor-pointer"
                      style={{ accentColor: 'var(--color-stop-1, #6366f1)' }}
                    />
                  </div>
                </label>
              </div>
            </div>
          )}

          {/* Output Devices & Capabilities */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                Output Devices & Capabilities
              </span>
              <span className="text-[10px] text-zinc-500 tabular-nums">
                {visibleDevices.length}
              </span>
            </div>

            {allDevices.length > 0 ? (
              <div className="flex flex-col gap-2">
                {visibleDevices.map((dev) => {
                  const isActive = dev.is_active || dev.name === details?.active_device_name;
                  const minKhz = Math.round(dev.min_sample_rate / 1000);
                  const maxKhz = Math.round(dev.max_sample_rate / 1000);
                  const deviceIsHiRes = dev.max_sample_rate >= 88200;
                  const formatsLabel = dev.supported_formats?.length
                    ? dev.supported_formats.join(', ')
                    : dev.default_format || 'F32';
                  const channelsLabel = dev.supported_channels?.length
                    ? dev.supported_channels.map((c) => `${c}ch`).join(', ')
                    : `${dev.default_channels}ch`;

                  return (
                    <div
                      key={dev.name}
                      onClick={() => handleSelectDevice(dev)}
                      className={`rounded-xl p-3 border flex flex-col gap-2.5 transition-all group ${
                        isActive
                          ? 'cursor-default'
                          : 'bg-white/[0.03] border-white/[0.07] hover:bg-white/[0.06] hover:border-white/[0.14] cursor-pointer'
                      }`}
                      style={
                        isActive
                          ? {
                              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 14%, transparent)',
                              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 38%, transparent)',
                            }
                          : undefined
                      }
                    >
                      {/* Top Row */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <Volume2
                            className="w-3.5 h-3.5 shrink-0"
                            style={{
                              color: isActive ? 'var(--color-stop-1, #6366f1)' : '#71717a',
                            }}
                          />
                          <div
                            className={`text-xs font-medium truncate ${
                              isActive ? 'text-white' : 'text-zinc-200 group-hover:text-white'
                            }`}
                            title={dev.name}
                          >
                            {dev.name}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {dev.is_default && !isActive && (
                            <span className="text-[9px] font-medium px-1.5 py-0.5 rounded-full bg-white/[0.07] text-zinc-300">
                              Default
                            </span>
                          )}
                          {isActive ? (
                            <span
                              className="text-[10px] font-medium px-2 py-0.5 rounded-full flex items-center gap-1"
                              style={{
                                backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, transparent)',
                                color: 'var(--color-stop-1, #6366f1)',
                              }}
                            >
                              <Check className="w-2.5 h-2.5" />
                              Active
                            </span>
                          ) : switchingDeviceName === dev.name ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin text-zinc-400" />
                          ) : (
                            <span className="text-[9px] font-medium px-1.5 py-0.5 rounded-full bg-white/[0.05] text-zinc-400 opacity-0 group-hover:opacity-100 transition-opacity">
                              Click to use
                            </span>
                          )}

                          <button
                            onClick={(e) => toggleHideDevice(e, dev.name)}
                            className="p-1 text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.08] rounded-md transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100"
                            title="Hide this audio output"
                            aria-label={`Hide ${dev.name}`}
                          >
                            <EyeOff className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* 2-Column Spec Grid */}
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-2 border-t border-white/[0.06] text-[10px]">
                        <div>
                          <div className="text-zinc-500">Supported Quality</div>
                          <div className="text-zinc-200 tabular-nums mt-0.5">
                            {minKhz === maxKhz ? `${maxKhz} kHz` : `${minKhz}–${maxKhz} kHz`}
                            {deviceIsHiRes ? ' · Hi-Res' : ''}
                          </div>
                        </div>
                        <div>
                          <div className="text-zinc-500">Capabilities</div>
                          <div className="text-zinc-200 tabular-nums mt-0.5">
                            {dev.is_default ? 'System Default' : 'WASAPI Output'}
                          </div>
                        </div>
                        <div>
                          <div className="text-zinc-500">Channels</div>
                          <div className="text-zinc-300 tabular-nums mt-0.5 truncate" title={channelsLabel}>
                            {channelsLabel}
                          </div>
                        </div>
                        <div>
                          <div className="text-zinc-500">Formats</div>
                          <div className="text-zinc-300 tabular-nums mt-0.5 truncate" title={formatsLabel}>
                            {formatsLabel}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {showHidden &&
                  hiddenDevices.map((dev) => {
                    const isActive = dev.is_active || dev.name === details?.active_device_name;
                    return (
                      <div
                        key={`hidden-${dev.name}`}
                        className="px-3 py-2 rounded-xl border border-white/[0.06] flex items-center justify-between gap-2 bg-white/[0.02] opacity-70 hover:opacity-100 transition-opacity"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Volume2 className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                          <span className="text-xs text-zinc-400 truncate" title={dev.name}>
                            {dev.name}
                          </span>
                          {isActive && (
                            <span
                              className="text-[9px] font-medium px-1.5 py-0.5 rounded-full"
                              style={{
                                backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                                color: 'var(--color-stop-1, #6366f1)',
                              }}
                            >
                              Active
                            </span>
                          )}
                        </div>
                        <button
                          onClick={(e) => toggleHideDevice(e, dev.name)}
                          className="px-2 py-0.5 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300 hover:text-white text-[10px] font-medium flex items-center gap-1 transition-colors shrink-0"
                          title="Unhide this audio output"
                        >
                          <Eye className="w-3 h-3" />
                          Show
                        </button>
                      </div>
                    );
                  })}

                {hiddenCount > 0 && (
                  <button
                    onClick={() => setShowHidden(!showHidden)}
                    className="w-full py-2 px-3 rounded-xl text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.04] text-[11px] font-medium transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {showHidden ? (
                      <>
                        <Eye className="w-3 h-3" />
                        <span>Hide {hiddenCount} hidden</span>
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3 h-3" />
                        <span>
                          {hiddenCount} hidden device{hiddenCount > 1 ? 's' : ''}
                        </span>
                      </>
                    )}
                  </button>
                )}
              </div>
            ) : (
              <div className="text-xs text-zinc-500 px-4 py-6 text-center rounded-xl bg-white/[0.02] border border-white/[0.05]">
                Loading audio devices…
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
