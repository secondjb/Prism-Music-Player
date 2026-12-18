import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Slider from '@mui/material/Slider';
import Switch from '@mui/material/Switch';
import { QRCodeSVG } from 'qrcode.react';
import {
  Smartphone,
  Star,
  Copy,
  Check,
  ChevronDown,
  RefreshCw,
  Database,
  Monitor,
  X,
  ExternalLink,
  Radio,
  Volume2,
  ShieldCheck,
  Laptop,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  KeyRound,
  ClipboardPaste,
  Radar,
  BarChart3,
  Info,
  Trash2,
} from 'lucide-react';
import { usePlayerStore } from '../store/usePlayerStore';
import { DiscoveredPeerDto, SavedRemoteHost } from '../types/sync';
import {
  fetchP2pSyncInfo,
  regenerateP2pToken,
  sendP2pStatsSync,
  setP2pActiveDevice,
  setupAdbReverse,
  broadcastP2pFrame,
  broadcastRoutingSync,
  computeEffectiveStatsOnly,
  getSyncModeStatusMessage,
  discoverP2pPeers,
  resolveP2pPeer,
} from '../utils/p2pSync';
import {
  remoteP2pClient,
  RemoteConnectionStatus,
} from '../utils/remoteP2pClient';

interface CompanionPairingModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: 'share' | 'connect';
}

export const CompanionPairingModal: React.FC<CompanionPairingModalProps> = ({
  open,
  onClose,
  initialTab = 'share',
}) => {
  const p2pSyncInfo = usePlayerStore((s) => s.p2pSyncInfo);
  const setP2pSyncInfo = usePlayerStore((s) => s.setP2pSyncInfo);
  const p2pConnectedClients = usePlayerStore((s) => s.p2pConnectedClients);
  const setP2pActiveDeviceId = usePlayerStore((s) => s.setP2pActiveDeviceId);
  const p2pPairedClients = usePlayerStore((s) => s.p2pPairedClients);
  const removeP2pPairedClient = usePlayerStore((s) => s.removeP2pPairedClient);
  const p2pSavedHosts = usePlayerStore((s) => s.p2pSavedHosts);
  const saveRemoteHost = usePlayerStore((s) => s.saveRemoteHost);
  const removeRemoteHost = usePlayerStore((s) => s.removeRemoteHost);
  const statsOnlySync = usePlayerStore((s) => s.statsOnlySync);
  const setStatsOnlySync = usePlayerStore((s) => s.setStatsOnlySync);
  const peerStatsOnlySync = usePlayerStore((s) => s.peerStatsOnlySync);
  const isDesktopAudioEnabled = usePlayerStore((s) => s.isDesktopAudioEnabled);
  const setIsDesktopAudioEnabled = usePlayerStore((s) => s.setIsDesktopAudioEnabled);
  const isCompanionAudioEnabled = usePlayerStore((s) => s.isCompanionAudioEnabled);
  const setIsCompanionAudioEnabled = usePlayerStore((s) => s.setIsCompanionAudioEnabled);
  const starredDeviceId = usePlayerStore((s) => s.starredDeviceId);
  const setStarredDeviceId = usePlayerStore((s) => s.setStarredDeviceId);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);

  const effectiveStatsOnly = computeEffectiveStatsOnly(statsOnlySync, peerStatsOnlySync);
  const peerStatusMessage = getSyncModeStatusMessage(statsOnlySync, peerStatsOnlySync);

  const [activeTab, setActiveTab] = useState<'share' | 'connect'>(initialTab);
  const [connectionMode, setConnectionMode] = useState<'wifi' | 'usb'>('wifi');
  const [showManualCode, setShowManualCode] = useState(false);
  const [copiedType, setCopiedType] = useState<'uri' | 'string' | 'token' | null>(null);
  const [isRotating, setIsRotating] = useState(false);
  const [isSyncingStats, setIsSyncingStats] = useState(false);
  const [statsSyncMessage, setStatsSyncMessage] = useState<string | null>(null);
  const [isSettingUpAdb, setIsSettingUpAdb] = useState(false);
  const [adbMessage, setAdbMessage] = useState<string | null>(null);

  // Client connection & discovery state (for connecting to another laptop / device)
  const [remoteInput, setRemoteInput] = useState('');
  const [remoteStatus, setRemoteStatus] = useState<RemoteConnectionStatus>(
    remoteP2pClient.getStatus()
  );
  const [discoveredPeers, setDiscoveredPeers] = useState<DiscoveredPeerDto[]>([]);
  const [isScanningPeers, setIsScanningPeers] = useState(false);
  const [resolvingHostId, setResolvingHostId] = useState<string | null>(null);

  const runPeerDiscovery = async () => {
    setIsScanningPeers(true);
    try {
      const peers = await discoverP2pPeers();
      setDiscoveredPeers(peers);
    } catch (e) {
      console.debug('Peer discovery failed:', e);
    } finally {
      setIsScanningPeers(false);
    }
  };

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setShowManualCode(false);
      fetchP2pSyncInfo()
        .then((info) => {
          setP2pSyncInfo(info);
          if (info.device_id) remoteP2pClient.setLocalDeviceId(info.device_id);
        })
        .catch((err) => console.debug('Failed to get sync info:', err));
    }
  }, [open, initialTab, setP2pSyncInfo]);

  useEffect(() => {
    if (open && activeTab === 'connect' && !remoteStatus.isConnected) {
      runPeerDiscovery();
    }
  }, [open, activeTab, remoteStatus.isConnected]);

  useEffect(() => {
    const unsub = remoteP2pClient.subscribe((s) => setRemoteStatus(s));
    return unsub;
  }, []);

  const handleCopy = (text: string, type: 'uri' | 'string' | 'token') => {
    navigator.clipboard.writeText(text);
    setCopiedType(type);
    setTimeout(() => setCopiedType(null), 2500);
  };

  const handleRotateToken = async () => {
    setIsRotating(true);
    try {
      const updated = await regenerateP2pToken();
      setP2pSyncInfo(updated);
    } catch (e) {
      console.error('Failed to rotate pairing token:', e);
    } finally {
      setIsRotating(false);
    }
  };

  const handleSyncStats = async () => {
    setIsSyncingStats(true);
    setStatsSyncMessage(null);
    try {
      const count = await sendP2pStatsSync();
      setStatsSyncMessage(`Successfully broadcasted ${count} listening events to companion!`);
      setTimeout(() => setStatsSyncMessage(null), 4000);
    } catch (e: any) {
      setStatsSyncMessage(`Sync failed: ${e?.message || e}`);
      setTimeout(() => setStatsSyncMessage(null), 4000);
    } finally {
      setIsSyncingStats(false);
    }
  };

  const handleToggleDesktop = (enabled: boolean) => {
    setIsDesktopAudioEnabled(enabled);
    broadcastRoutingSync(enabled, isCompanionAudioEnabled, starredDeviceId);
    if (!enabled && isPlaying) {
      togglePlay();
    } else if (enabled && !isPlaying) {
      togglePlay();
    }
  };

  const handleToggleCompanion = async (enabled: boolean) => {
    setIsCompanionAudioEnabled(enabled);
    broadcastRoutingSync(isDesktopAudioEnabled, enabled, starredDeviceId);
    const target = enabled ? (isDesktopAudioEnabled ? 'both' : 'local') : 'desktop';
    setP2pActiveDeviceId(target);
    try {
      await setP2pActiveDevice(target);
      await broadcastP2pFrame({
        type: 'command',
        action: enabled ? 'PLAY' : 'PAUSE',
      });
    } catch (e) {
      console.error('Failed to update companion audio status:', e);
    }
  };

  const handleSetupAdb = async () => {
    setIsSettingUpAdb(true);
    setAdbMessage(null);
    try {
      const res = await setupAdbReverse();
      setAdbMessage(res.message);
      if (res.success) {
        setConnectionMode('usb');
      }
    } catch (e: any) {
      setAdbMessage(`ADB error: ${e?.message || e}`);
    } finally {
      setIsSettingUpAdb(false);
    }
  };

  const handleConnectRemote = () => {
    if (!remoteInput.trim()) return;
    remoteP2pClient.connect(remoteInput.trim());
  };

  const handleSelectDiscoveredPeer = (peer: DiscoveredPeerDto) => {
    const saved = p2pSavedHosts.find((h) => h.deviceId === peer.deviceId);
    if (saved) {
      const updated: SavedRemoteHost = {
        ...saved,
        host: peer.host,
        port: peer.port,
        deviceName: peer.deviceName,
        lastConnectedAt: Date.now(),
      };
      saveRemoteHost(updated);
      remoteP2pClient.connectSavedHost(updated);
      return;
    }
    setRemoteInput(`${peer.host}:${peer.port}:`);
  };

  const handleReconnectSavedHost = async (saved: SavedRemoteHost) => {
    setResolvingHostId(saved.deviceId);
    try {
      const resolved = await resolveP2pPeer(
        saved.deviceId,
        saved.host,
        saved.port,
        saved.deviceName
      );
      if (resolved) {
        const updated: SavedRemoteHost = {
          ...saved,
          host: resolved.host,
          port: resolved.port,
          deviceName: resolved.deviceName || saved.deviceName,
          lastConnectedAt: Date.now(),
        };
        saveRemoteHost(updated);
        remoteP2pClient.connectSavedHost(updated);
        return;
      }
    } catch {
      // Fallback to direct connect
    } finally {
      setResolvingHostId(null);
    }
    remoteP2pClient.connectSavedHost(saved);
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setRemoteInput(text.trim());
    } catch (e) {
      console.warn('Clipboard read failed:', e);
    }
  };

  const effectiveHost = connectionMode === 'usb' ? '127.0.0.1' : p2pSyncInfo?.host || '127.0.0.1';
  const effectivePort = p2pSyncInfo?.port || 9876;
  const token = p2pSyncInfo?.token || '';
  const deviceName = encodeURIComponent(
    connectionMode === 'usb'
      ? `${p2pSyncInfo?.device_name || 'Prism Desktop'} (USB)`
      : p2pSyncInfo?.device_name || 'Prism Desktop'
  );
  const deviceIdParam = p2pSyncInfo?.device_id
    ? `&deviceId=${encodeURIComponent(p2pSyncInfo.device_id)}`
    : '';

  const pairingUri = `prism://pair?host=${effectiveHost}&port=${effectivePort}&token=${token}&name=${deviceName}${deviceIdParam}`;
  const rawString = `${effectiveHost}:${effectivePort}:${token}`;

  const formatTime = (ms: number) => {
    const s = Math.floor(ms / 1000);
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{
        paper: {
          sx: {
            bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 6%, #111116)',
            color: '#ffffff',
            borderRadius: '20px',
            border: '1px solid color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, rgba(255, 255, 255, 0.08))',
            boxShadow: '0 20px 44px -15px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(255,255,255,0.03) inset',
            overflow: 'hidden',
            backdropFilter: 'blur(20px)',
          },
        },
      }}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-6 pt-6 pb-3 border-b border-white/10">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center border transition-all"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
              color: 'var(--color-stop-1, #6366f1)',
            }}
          >
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-white tracking-tight flex items-center gap-2">
              Prism LAN Sync & Remote
              <span className="relative flex items-center justify-center w-2.5 h-2.5 shrink-0 self-center">
                <span
                  className="animate-ping absolute inset-0 rounded-full opacity-75"
                  style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                />
                <span
                  className="relative rounded-full w-2 h-2 shrink-0"
                  style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                />
              </span>
            </h2>
            <p className="text-xs text-zinc-400">
              Low-latency LAN sync between Android companion or multiple Windows laptops
            </p>
          </div>
        </div>
        <IconButton
          onClick={onClose}
          size="small"
          sx={{ color: '#a1a1aa', '&:hover': { color: '#ffffff', bgcolor: 'rgba(255,255,255,0.08)' } }}
        >
          <X size={18} />
        </IconButton>
      </div>

      {/* Mode Selector Tabs */}
      <div className="px-6 pt-3 pb-1 border-b border-white/5 bg-white/[0.01] flex items-center gap-2">
        <button
          onClick={() => setActiveTab('share')}
          className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-all border ${
            activeTab === 'share'
              ? 'text-white shadow-sm'
              : 'text-white/60 hover:text-white/90 border-transparent'
          }`}
          style={
            activeTab === 'share'
              ? {
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 16%, rgba(255,255,255,0.04))',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                }
              : undefined
          }
        >
          <QrCodeIcon
            className="w-3.5 h-3.5"
            style={{ color: 'var(--color-stop-1, #6366f1)' }}
          />
          <span>Share This Player (Host / QR)</span>
        </button>

        <button
          onClick={() => setActiveTab('connect')}
          className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-all border ${
            activeTab === 'connect'
              ? 'text-white shadow-sm'
              : 'text-white/60 hover:text-white/90 border-transparent'
          }`}
          style={
            activeTab === 'connect'
              ? {
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 16%, rgba(255,255,255,0.04))',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                }
              : undefined
          }
        >
          <Laptop
            className="w-3.5 h-3.5"
            style={{ color: 'var(--color-stop-2, var(--color-stop-1, #6366f1))' }}
          />
          <span>Connect to Remote Laptop (Client)</span>
          {remoteStatus.isConnected && (
            <span
              className="w-2 h-2 rounded-full animate-pulse"
              style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
            />
          )}
        </button>
      </div>

      <DialogContent
        className="custom-scrollbar"
        sx={{
          p: { xs: 3, sm: 4 },
          scrollbarWidth: 'thin',
          scrollbarColor: 'var(--color-stop-1, #6366f1) rgba(255, 255, 255, 0.05)',
        }}
      >
        {activeTab === 'share' ? (
          <div className="flex flex-col items-center">
            {/* Status Badges */}
            <div className="w-full flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-white/[0.03] border border-white/5 mb-4 text-xs text-zinc-300">
              <div className="flex items-center gap-2">
                <Radio className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                <span>
                  Host: <strong className="text-white font-mono">{effectiveHost}:{effectivePort}</strong>
                </span>
              </div>
              <div className="flex items-center gap-3">
                <Chip
                  size="small"
                  label={
                    effectiveStatsOnly
                      ? p2pConnectedClients > 0
                        ? `Stats-Only (${p2pConnectedClients})`
                        : 'Stats-Only Mode'
                      : `${p2pConnectedClients} companion${p2pConnectedClients === 1 ? '' : 's'} paired`
                  }
                  sx={{
                    bgcolor:
                      effectiveStatsOnly || p2pConnectedClients > 0
                        ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)'
                        : 'rgba(255, 255, 255, 0.06)',
                    color:
                      effectiveStatsOnly || p2pConnectedClients > 0
                        ? 'var(--color-stop-1, #818cf8)'
                        : 'rgba(255, 255, 255, 0.65)',
                    border: '1px solid',
                    borderColor:
                      effectiveStatsOnly || p2pConnectedClients > 0
                        ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 38%, transparent)'
                        : 'rgba(255, 255, 255, 0.1)',
                    fontSize: '11px',
                    fontWeight: 600,
                  }}
                />
              </div>
            </div>

            {/* Stats-Only Sync Toggle & Peer Status */}
            <div className="w-full p-3.5 rounded-xl bg-white/[0.03] border border-white/10 mb-4 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-start gap-2 min-w-0">
                  <BarChart3
                    className="w-4 h-4 shrink-0 mt-0.5"
                    style={{ color: 'var(--color-stop-1, #6366f1)' }}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">Stats-Only Sync</div>
                    <div className="text-[11px] text-white/60 leading-snug">
                      Sync listening stats only without showing the other device or syncing/affecting playback
                    </div>
                  </div>
                </div>
                <Switch
                  checked={statsOnlySync}
                  onChange={(e) => setStatsOnlySync(e.target.checked)}
                  size="small"
                  slotProps={{ input: { 'aria-label': 'Stats-Only Sync' } }}
                  sx={{
                    '& .MuiSwitch-switchBase.Mui-checked': {
                      color: 'var(--color-stop-1, #6366f1)',
                    },
                    '& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': {
                      backgroundColor: 'var(--color-stop-1, #6366f1)',
                    },
                  }}
                />
              </div>
              {peerStatusMessage && (
                <div
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 14%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, transparent)',
                    color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)',
                  }}
                >
                  <Info
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--color-stop-1, #6366f1)' }}
                  />
                  <span>{peerStatusMessage}</span>
                </div>
              )}
            </div>

            {/* Connection Mode Switcher */}
            <div className="w-full flex items-center justify-center p-1 rounded-xl bg-white/[0.04] border border-white/5 mb-4">
              <button
                onClick={() => setConnectionMode('wifi')}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all border ${
                  connectionMode === 'wifi'
                    ? 'text-white shadow-sm'
                    : 'text-white/60 hover:text-white/90 border-transparent'
                }`}
                style={
                  connectionMode === 'wifi'
                    ? {
                        backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, rgba(255,255,255,0.04))',
                        borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                      }
                    : undefined
                }
              >
                Wi-Fi LAN
              </button>
              <button
                onClick={() => setConnectionMode('usb')}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 border ${
                  connectionMode === 'usb'
                    ? 'text-white shadow-sm'
                    : 'text-white/60 hover:text-white/90 border-transparent'
                }`}
                style={
                  connectionMode === 'usb'
                    ? {
                        backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, rgba(255,255,255,0.04))',
                        borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                      }
                    : undefined
                }
              >
                USB Cable (Bypass Isolated Wi-Fi)
              </button>
            </div>

            {/* USB Bypass Explainer / ADB Button */}
            {connectionMode === 'usb' && (
              <div
                className="w-full p-3.5 rounded-xl border mb-4 text-xs"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 10%, transparent)',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
                }}
              >
                <div
                  className="font-semibold mb-1 flex items-center justify-between"
                  style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)' }}
                >
                  <span>Apartment / Dorm Wi-Fi Bypass (0ms Latency)</span>
                  <Button
                    size="small"
                    variant="contained"
                    onClick={handleSetupAdb}
                    disabled={isSettingUpAdb}
                    sx={{
                      bgcolor: 'var(--color-stop-1, #6366f1)',
                      color: 'var(--color-stop-1-text, #ffffff)',
                      fontSize: '10px',
                      py: 0.25,
                      px: 1.5,
                      textTransform: 'none',
                      fontWeight: 700,
                      borderRadius: '8px',
                      '&:hover': {
                        bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 82%, black)',
                      },
                    }}
                  >
                    {isSettingUpAdb ? 'Forwarding...' : '1-Click Reverse Proxy'}
                  </Button>
                </div>
                <p className="text-[11px] text-white/75 leading-relaxed mb-1">
                  Routes <code className="font-mono" style={{ color: 'var(--color-stop-1, #818cf8)' }}>localhost:{effectivePort}</code> directly over your USB charging cable. Completely bypasses router AP client isolation.
                </p>
                {adbMessage && (
                  <div
                    className="mt-1.5 text-[11px] font-mono bg-black/40 p-1.5 rounded"
                    style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)' }}
                  >
                    {adbMessage}
                  </div>
                )}
              </div>
            )}

            {/* QR Code Container (high-contrast scannable white inside themed frame) */}
            <div
              className="p-4 bg-white rounded-2xl shadow-2xl border-4 mb-3 transition-transform hover:scale-[1.01]"
              style={{
                borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, rgba(255,255,255,0.12))',
              }}
            >
              <QRCodeSVG
                value={pairingUri}
                size={180}
                level="M"
                includeMargin={false}
                bgColor="#ffffff"
                fgColor="#09090b"
              />
            </div>

            <p className="text-xs text-zinc-400 text-center max-w-sm mb-4">
              Scan with the built-in QR scanner on <strong className="text-white">Prism Android</strong> to pair instantly.
            </p>

            {/* Collapsible Manual Direct Pairing Code Box (Hidden by default until clicked) */}
            <div className="w-full rounded-xl bg-black/40 border border-white/10 mb-4 overflow-hidden">
              <button
                type="button"
                aria-expanded={showManualCode}
                aria-controls="manual-pairing-code-panel"
                onClick={() => setShowManualCode((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left hover:bg-white/[0.04] transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <KeyRound
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--color-stop-1, #6366f1)' }}
                  />
                  <span className="text-xs font-semibold text-white truncate">
                    Manual pairing code
                  </span>
                  {!showManualCode && (
                    <span className="text-[10px] text-white/45 font-mono hidden sm:inline">
                      (hidden)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[10px] text-white/50">
                    {showManualCode ? 'Hide' : 'Show'}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-white/60 transition-transform duration-200 ${
                      showManualCode ? 'rotate-180' : ''
                    }`}
                  />
                </div>
              </button>

              {showManualCode && (
                <div
                  id="manual-pairing-code-panel"
                  className="px-4 pb-4 pt-1 border-t border-white/10 space-y-2.5"
                >
                  <p className="text-[11px] text-white/70 leading-relaxed">
                    If connecting another laptop or a phone without a camera, copy this code and paste it on the other device:
                  </p>

                  <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white/[0.04] border border-white/10 font-mono text-xs">
                    <span
                      className="truncate select-all"
                      style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)' }}
                    >
                      {rawString}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <Tooltip title={copiedType === 'string' ? 'Copied code!' : 'Copy Code (host:port:token)'} arrow>
                        <IconButton
                          size="small"
                          aria-label="Copy pairing code"
                          onClick={() => handleCopy(rawString, 'string')}
                          sx={{
                            color: copiedType === 'string' ? 'var(--color-stop-1, #818cf8)' : 'rgba(255,255,255,0.6)',
                            '&:hover': { color: '#ffffff', bgcolor: 'rgba(255,255,255,0.1)' },
                          }}
                        >
                          {copiedType === 'string' ? <Check size={14} /> : <Copy size={14} />}
                        </IconButton>
                      </Tooltip>
                      <Tooltip title={copiedType === 'uri' ? 'Copied URI!' : 'Copy prism:// URI'} arrow>
                        <IconButton
                          size="small"
                          aria-label="Copy pairing URI"
                          onClick={() => handleCopy(pairingUri, 'uri')}
                          sx={{
                            color: copiedType === 'uri' ? 'var(--color-stop-1, #818cf8)' : 'rgba(255,255,255,0.6)',
                            '&:hover': { color: '#ffffff', bgcolor: 'rgba(255,255,255,0.1)' },
                          }}
                        >
                          {copiedType === 'uri' ? <Check size={14} /> : <ExternalLink size={14} />}
                        </IconButton>
                      </Tooltip>
                    </div>
                  </div>

                  {/* Security Guarantee Box */}
                  <div
                    className="flex items-start gap-2 p-2.5 rounded-lg border text-[11px] text-white/75"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
                      borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
                    }}
                  >
                    <ShieldCheck
                      className="w-4 h-4 shrink-0 mt-0.5"
                      style={{ color: 'var(--color-stop-1, #6366f1)' }}
                    />
                    <div className="leading-snug">
                      <strong style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 65%, white)' }}>
                        Hardened Security Guard:
                      </strong>{' '}
                      The 32-character secret token is never broadcast over mDNS. Only devices holding this code can connect, and actions are strictly sandboxed to playback control.
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Simultaneous Audio Output Routing Checkboxes (hidden in Stats-Only Sync mode) */}
            {!effectiveStatsOnly && (
            <div className="w-full bg-white/[0.03] border border-white/10 rounded-xl p-3.5 mb-4">
              <div className="text-xs font-semibold text-zinc-300 mb-2.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Volume2 className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                  Simultaneous Audio Output Routing
                </span>
                <span className="text-[10px] text-zinc-400">Multi-device sync</span>
              </div>
              <div className="space-y-2">
                <label className="flex items-center justify-between p-2.5 rounded-lg bg-black/25 border border-white/5 cursor-pointer hover:bg-white/[0.05] transition-colors">
                  <div className="flex items-center gap-2.5">
                    <Monitor className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    <div>
                      <div className="text-xs font-medium text-white">This Computer (Speakers / DAC)</div>
                      <div className="text-[10px] text-white/55">Direct bit-perfect WASAPI output</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        setStarredDeviceId('desktop');
                        broadcastRoutingSync(isDesktopAudioEnabled, isCompanionAudioEnabled, 'desktop');
                      }}
                      className="p-1 rounded hover:bg-white/10 transition-colors"
                      title={starredDeviceId === 'desktop' ? 'Starred queue authority' : 'Set as queue authority'}
                    >
                      <Star
                        className="w-4 h-4"
                        style={
                          starredDeviceId === 'desktop'
                            ? { color: 'var(--color-stop-1, #6366f1)', fill: 'var(--color-stop-1, #6366f1)' }
                            : { color: 'rgba(255,255,255,0.4)' }
                        }
                      />
                    </button>
                    <input
                      type="checkbox"
                      checked={isDesktopAudioEnabled}
                      onChange={(e) => handleToggleDesktop(e.target.checked)}
                      className="w-4 h-4 rounded focus:ring-0 cursor-pointer"
                    />
                  </div>
                </label>

                <label className="flex items-center justify-between p-2.5 rounded-lg bg-black/25 border border-white/5 cursor-pointer hover:bg-white/[0.05] transition-colors">
                  <div className="flex items-center gap-2.5">
                    <Smartphone
                      className="w-4 h-4"
                      style={{ color: 'var(--color-stop-2, var(--color-stop-1, #6366f1))' }}
                    />
                    <div>
                      <div className="text-xs font-medium text-white">Companion Phone (Mobile Output)</div>
                      <div className="text-[10px] text-white/55">
                        {p2pConnectedClients > 0
                          ? `${p2pConnectedClients} device(s) synchronized`
                          : 'Plays synchronized audio on paired Android device'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        setStarredDeviceId('companion');
                        broadcastRoutingSync(isDesktopAudioEnabled, isCompanionAudioEnabled, 'companion');
                      }}
                      className="p-1 rounded hover:bg-white/10 transition-colors"
                      title={starredDeviceId === 'companion' ? 'Starred queue authority' : 'Set as queue authority'}
                    >
                      <Star
                        className="w-4 h-4"
                        style={
                          starredDeviceId === 'companion'
                            ? { color: 'var(--color-stop-1, #6366f1)', fill: 'var(--color-stop-1, #6366f1)' }
                            : { color: 'rgba(255,255,255,0.4)' }
                        }
                      />
                    </button>
                    <input
                      type="checkbox"
                      checked={isCompanionAudioEnabled}
                      onChange={(e) => handleToggleCompanion(e.target.checked)}
                      className="w-4 h-4 rounded focus:ring-0 cursor-pointer"
                    />
                  </div>
                </label>
              </div>
            </div>
            )}

            {/* Paired Companion Devices Container */}
            {p2pPairedClients.length > 0 && (
              <div className="w-full bg-white/[0.03] border border-white/10 rounded-xl p-3.5 mb-4 shadow-sm">
                <div className="text-[12px] font-semibold text-zinc-300 mb-2.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Smartphone className="w-3.5 h-3.5 text-zinc-400" />
                    Paired Companion Devices
                  </span>
                  <span className="text-[10px] text-zinc-500 font-normal">{p2pPairedClients.length} paired</span>
                </div>
                <div className="space-y-2 max-h-36 overflow-y-auto custom-scrollbar pr-1.5">
                  {p2pPairedClients.map((client) => (
                    <div
                      key={client.name}
                      className="flex items-center justify-between p-2 rounded-lg bg-black/20 border border-white/5"
                    >
                      <div className="flex items-center gap-2">
                        <Smartphone className="w-4 h-4 text-emerald-400" />
                        <div>
                          <div className="text-xs font-medium text-white">{client.name}</div>
                          <div className="text-[10px] text-zinc-400">Version {client.version}</div>
                        </div>
                      </div>
                      <Tooltip title="Unpair Device" arrow>
                        <IconButton
                          size="small"
                          onClick={async () => {
                            removeP2pPairedClient(client.name);
                            usePlayerStore.getState().setP2pConnectedClients(0);
                            try {
                              if (window.__TAURI_INTERNALS__) {
                                await invoke('unpair_p2p_device', { deviceName: client.name });
                              }
                            } catch (e) {
                              console.warn('Failed to unpair p2p device:', e);
                            }
                          }}
                          sx={{ color: '#ef4444', '&:hover': { bgcolor: 'rgba(239, 68, 68, 0.15)' } }}
                        >
                          <X size={14} />
                        </IconButton>
                      </Tooltip>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Action Row */}
            <div className="w-full grid grid-cols-2 gap-3">
              <Button
                variant="outlined"
                size="small"
                onClick={handleRotateToken}
                disabled={isRotating}
                startIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRotating ? 'animate-spin' : ''}`} />}
                sx={{
                  borderColor: 'rgba(255, 255, 255, 0.12)',
                  color: '#e4e4e7',
                  borderRadius: '12px',
                  py: 1,
                  fontSize: '11px',
                  textTransform: 'none',
                  bgcolor: 'rgba(255, 255, 255, 0.03)',
                  '&:hover': {
                    borderColor: 'rgba(255, 255, 255, 0.25)',
                    bgcolor: 'rgba(255, 255, 255, 0.08)',
                  },
                }}
              >
                Rotate Secret Key
              </Button>

              <Button
                variant="outlined"
                size="small"
                onClick={handleSyncStats}
                disabled={isSyncingStats}
                startIcon={<Database className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />}
                sx={{
                  borderColor: 'rgba(255, 255, 255, 0.12)',
                  color: '#e4e4e7',
                  borderRadius: '12px',
                  py: 1,
                  fontSize: '11px',
                  textTransform: 'none',
                  bgcolor: 'rgba(255, 255, 255, 0.03)',
                  '&:hover': {
                    borderColor: 'rgba(255, 255, 255, 0.25)',
                    bgcolor: 'rgba(255, 255, 255, 0.08)',
                  },
                }}
              >
                Sync Stats Now
              </Button>
            </div>

            {statsSyncMessage && (
              <div
                className="mt-3 text-xs text-center font-medium py-1.5 px-3 rounded-lg w-full border"
                style={{
                  color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)',
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, transparent)',
                }}
              >
                {statsSyncMessage}
              </div>
            )}
          </div>
        ) : (
          /* Connect to Remote Laptop (Client Mode) */
          <div className="flex flex-col space-y-4">
            {!remoteStatus.isConnected ? (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-white/[0.03] border border-white/5 space-y-2">
                  <div className="text-xs font-semibold text-white flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <Laptop className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                      <span>Connect to Another Prism Instance</span>
                    </span>
                    <Button
                      size="small"
                      variant="outlined"
                      onClick={runPeerDiscovery}
                      disabled={isScanningPeers}
                      startIcon={<Radar className={`w-3.5 h-3.5 ${isScanningPeers ? 'animate-spin' : ''}`} />}
                      sx={{
                        borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, rgba(255,255,255,0.12))',
                        color: 'rgba(255,255,255,0.9)',
                        borderRadius: '8px',
                        fontSize: '10px',
                        textTransform: 'none',
                        py: 0.25,
                        px: 1.25,
                        '&:hover': {
                          borderColor: 'var(--color-stop-1, #6366f1)',
                          bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
                        },
                      }}
                    >
                      {isScanningPeers ? 'Scanning LAN...' : 'Scan LAN'}
                    </Button>
                  </div>
                  <p className="text-[11px] text-white/60 leading-relaxed">
                    Discover nearby Prism hosts via mDNS & UDP (:45872), reconnect a saved laptop by device ID, or paste a pairing code (<code className="font-mono" style={{ color: 'var(--color-stop-1, #818cf8)' }}>host:port:token</code>).
                  </p>
                </div>

                {/* Saved Remote Laptops (with Device ID auto-healing reconnect) */}
                {p2pSavedHosts.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10 space-y-2">
                    <div className="text-[11px] font-semibold text-zinc-300 flex items-center justify-between">
                      <span>Saved Remote Hosts</span>
                      <span className="text-[10px] text-zinc-500">Auto-heals IP changes</span>
                    </div>
                    <div className="space-y-1.5 max-h-32 overflow-y-auto custom-scrollbar pr-1">
                      {p2pSavedHosts.map((saved) => (
                        <div
                          key={saved.deviceId}
                          className="flex items-center justify-between gap-2 p-2 rounded-lg bg-black/30 border border-white/5"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">{saved.deviceName}</div>
                            <div className="text-[10px] text-zinc-400 font-mono truncate">
                              {saved.host}:{saved.port} • ID {saved.deviceId.slice(0, 8)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <Button
                              size="small"
                              variant="contained"
                              disabled={resolvingHostId === saved.deviceId}
                              onClick={() => handleReconnectSavedHost(saved)}
                              sx={{
                                bgcolor: 'var(--color-stop-1, #6366f1)',
                                color: '#fff',
                                borderRadius: '8px',
                                fontSize: '10px',
                                textTransform: 'none',
                                py: 0.25,
                                px: 1.25,
                              }}
                            >
                              {resolvingHostId === saved.deviceId ? 'Locating...' : 'Reconnect'}
                            </Button>
                            <IconButton
                              size="small"
                              onClick={() => removeRemoteHost(saved.deviceId)}
                              sx={{ color: '#a1a1aa', '&:hover': { color: '#f87171' } }}
                            >
                              <Trash2 size={13} />
                            </IconButton>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Live mDNS + UDP Discovered Devices */}
                {discoveredPeers.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10 space-y-2">
                    <div className="text-[11px] font-semibold text-white/75 flex items-center justify-between">
                      <span>Discovered on LAN</span>
                      <span
                        className="text-[10px] font-mono"
                        style={{ color: 'var(--color-stop-1, #818cf8)' }}
                      >
                        {discoveredPeers.length} found
                      </span>
                    </div>
                    <div className="space-y-1.5 max-h-36 overflow-y-auto custom-scrollbar pr-1">
                      {discoveredPeers.map((peer) => {
                        const isSaved = p2pSavedHosts.some((h) => h.deviceId === peer.deviceId);
                        return (
                          <div
                            key={peer.deviceId}
                            className="flex items-center justify-between gap-2 p-2 rounded-lg bg-black/30 border border-white/5"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5">
                                <span>{peer.deviceName}</span>
                                <span className="text-[9px] px-1.5 py-0.25 rounded bg-white/10 text-zinc-300 uppercase font-mono">
                                  {peer.discoverySource}
                                </span>
                              </div>
                              <div className="text-[10px] text-zinc-400 font-mono truncate">
                                {peer.host}:{peer.port} • {peer.platform}
                              </div>
                            </div>
                            <Button
                              size="small"
                              variant="outlined"
                              onClick={() => handleSelectDiscoveredPeer(peer)}
                              sx={{
                                borderColor: isSaved
                                  ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 45%, transparent)'
                                  : 'rgba(255, 255, 255, 0.16)',
                                color: isSaved ? 'var(--color-stop-1, #818cf8)' : 'rgba(255,255,255,0.88)',
                                borderRadius: '8px',
                                fontSize: '10px',
                                textTransform: 'none',
                                py: 0.25,
                                px: 1.25,
                              }}
                            >
                              {isSaved ? 'Connect' : 'Use IP'}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <input
                        type="text"
                        placeholder="e.g. 192.168.1.50:9876:abcdef123..."
                        value={remoteInput}
                        onChange={(e) => setRemoteInput(e.target.value)}
                        className="w-full py-2.5 pl-3.5 pr-10 rounded-xl bg-black/40 border border-white/10 text-xs text-white font-mono placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500 transition-colors"
                      />
                      <button
                        onClick={handlePasteClipboard}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white transition-colors"
                        title="Paste from clipboard"
                      >
                        <ClipboardPaste className="w-4 h-4" />
                      </button>
                    </div>

                    <Button
                      variant="contained"
                      onClick={handleConnectRemote}
                      disabled={remoteStatus.isConnecting || !remoteInput.trim()}
                      sx={{
                        bgcolor: 'var(--color-stop-1, #6366f1)',
                        color: '#ffffff',
                        borderRadius: '12px',
                        px: 3,
                        py: 1.25,
                        fontSize: '11px',
                        fontWeight: 700,
                        textTransform: 'none',
                        '&:hover': {
                          bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 80%, black)',
                        },
                      }}
                    >
                      {remoteStatus.isConnecting ? 'Connecting...' : 'Connect'}
                    </Button>
                  </div>

                  {remoteStatus.reconnecting && (
                    <div
                      className="p-2.5 rounded-xl border text-xs"
                      style={{
                        backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
                        borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, transparent)',
                        color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)',
                      }}
                    >
                      Reconnecting to remote Prism host...
                    </div>
                  )}

                  {remoteStatus.error && (
                    <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-300">
                      {remoteStatus.error}
                    </div>
                  )}
                </div>

                <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5 text-[11px] text-zinc-400 space-y-1">
                  <div className="font-semibold text-zinc-300">How to get the code:</div>
                  <ol className="list-decimal list-inside space-y-0.5 text-zinc-400">
                    <li>Open Prism on the host laptop.</li>
                    <li>Click the Companion / Sync icon or open Companion Settings.</li>
                    <li>Under "Manual Pairing Code", click the Copy button.</li>
                    <li>Paste that code here and click Connect.</li>
                  </ol>
                </div>
              </div>
            ) : (
              /* Connected Remote Player State & Controller */
              <div className="space-y-4">
                {/* Connection Status Card */}
                <div
                  className="flex items-center justify-between p-3.5 rounded-xl border"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, transparent)',
                  }}
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className="w-2.5 h-2.5 rounded-full animate-pulse"
                      style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                    />
                    <div>
                      <div
                        className="text-xs font-bold"
                        style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)' }}
                      >
                        Connected to {remoteStatus.serverDeviceName || 'Remote Prism'}
                      </div>
                      <div className="text-[10px] text-white/60 font-mono">
                        {remoteStatus.connectedHost}:{remoteStatus.connectedPort}
                      </div>
                    </div>
                  </div>

                  <Button
                    size="small"
                    variant="outlined"
                    onClick={() => remoteP2pClient.disconnect()}
                    sx={{
                      borderColor: 'rgba(239, 68, 68, 0.4)',
                      color: '#f87171',
                      borderRadius: '8px',
                      fontSize: '10px',
                      textTransform: 'none',
                      py: 0.25,
                      px: 1.5,
                      '&:hover': { bgcolor: 'rgba(239, 68, 68, 0.1)', borderColor: '#ef4444' },
                    }}
                  >
                    Disconnect
                  </Button>
                </div>

                {/* Remote Now Playing Card (hidden when effectiveStatsOnly is active) */}
                {remoteStatus.effectiveStatsOnly ? (
                  <div
                    className="p-5 rounded-2xl border text-center space-y-1.5"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
                      borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, transparent)',
                    }}
                  >
                    <div
                      className="text-xs font-bold flex items-center justify-center gap-1.5"
                      style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 72%, white)' }}
                    >
                      <BarChart3 className="w-4 h-4" />
                      <span>Stats-Only Sync Active</span>
                    </div>
                    <p className="text-[11px] text-white/75">
                      {remoteStatus.syncModeStatusMessage ||
                        'Playback controls and remote Now Playing are isolated in Stats-Only mode.'}
                    </p>
                  </div>
                ) : remoteStatus.remotePlaybackState?.currentTrack ? (
                  <div className="p-4 rounded-2xl bg-black/40 border border-white/10 space-y-4">
                    <div className="flex items-center gap-3">
                      <div className="w-14 h-14 rounded-xl bg-zinc-800 border border-white/10 overflow-hidden shrink-0 flex items-center justify-center text-zinc-500">
                        {remoteStatus.remotePlaybackState.currentTrack.artworkUri ? (
                          <img
                            src={remoteStatus.remotePlaybackState.currentTrack.artworkUri}
                            alt=""
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Volume2 className="w-6 h-6 text-zinc-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-white truncate">
                          {remoteStatus.remotePlaybackState.currentTrack.title}
                        </div>
                        <div className="text-[11px] text-zinc-400 truncate">
                          {remoteStatus.remotePlaybackState.currentTrack.artist}
                        </div>
                        <div className="text-[10px] text-zinc-500 truncate">
                          {remoteStatus.remotePlaybackState.currentTrack.album}
                        </div>
                      </div>
                      <Chip
                        size="small"
                        label={remoteStatus.remotePlaybackState.currentTrack.format || 'AUDIO'}
                        sx={{
                          height: 20,
                          fontSize: '9px',
                          fontWeight: 700,
                          bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                          color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 75%, white)',
                          border: '1px solid color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                        }}
                      />
                    </div>

                    {/* Progress Bar */}
                    <div className="space-y-1">
                      <Slider
                        size="small"
                        min={0}
                        max={remoteStatus.remotePlaybackState.durationMs || 100}
                        value={remoteStatus.remotePlaybackState.positionMs || 0}
                        onChange={(_, val) => {
                          remoteP2pClient.sendCommand('SEEK', {
                            seekPositionMs: val as number,
                          });
                        }}
                        sx={{
                          color: 'var(--color-stop-1, #6366f1)',
                          p: 0.5,
                          '& .MuiSlider-thumb': { width: 10, height: 10 },
                        }}
                      />
                      <div className="flex justify-between text-[10px] font-mono text-zinc-500">
                        <span>{formatTime(remoteStatus.remotePlaybackState.positionMs || 0)}</span>
                        <span>{formatTime(remoteStatus.remotePlaybackState.durationMs || 0)}</span>
                      </div>
                    </div>

                    {/* Playback Controls */}
                    <div className="flex items-center justify-center gap-3 pt-1">
                      <IconButton
                        size="small"
                        onClick={() => remoteP2pClient.sendCommand('TOGGLE_SHUFFLE')}
                        sx={{
                          color: remoteStatus.remotePlaybackState.isShuffled
                            ? 'var(--color-stop-1, #818cf8)'
                            : 'rgba(255,255,255,0.6)',
                        }}
                      >
                        <Shuffle size={16} />
                      </IconButton>

                      <IconButton
                        size="small"
                        onClick={() => remoteP2pClient.sendCommand('SKIP_PREVIOUS')}
                        sx={{ color: '#ffffff' }}
                      >
                        <SkipBack size={18} />
                      </IconButton>

                      <IconButton
                        onClick={() => remoteP2pClient.sendCommand('TOGGLE_PLAY_PAUSE')}
                        sx={{
                          bgcolor: 'var(--color-stop-1, #6366f1)',
                          color: '#ffffff',
                          p: 1.25,
                          '&:hover': {
                            bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 80%, black)',
                          },
                        }}
                      >
                        {remoteStatus.remotePlaybackState.isPlaying ? (
                          <Pause size={18} />
                        ) : (
                          <Play size={18} className="translate-x-0.5" />
                        )}
                      </IconButton>

                      <IconButton
                        size="small"
                        onClick={() => remoteP2pClient.sendCommand('SKIP_NEXT')}
                        sx={{ color: '#ffffff' }}
                      >
                        <SkipForward size={18} />
                      </IconButton>

                      <IconButton
                        size="small"
                        onClick={() => {
                          const current = remoteStatus.remotePlaybackState?.repeatMode;
                          const next = current === 'OFF' ? 'ALL' : current === 'ALL' ? 'ONE' : 'OFF';
                          remoteP2pClient.sendCommand('SET_REPEAT', { repeatMode: next });
                        }}
                        sx={{
                          color:
                            remoteStatus.remotePlaybackState.repeatMode !== 'OFF'
                              ? 'var(--color-stop-1, #818cf8)'
                              : 'rgba(255,255,255,0.6)',
                        }}
                      >
                        {remoteStatus.remotePlaybackState.repeatMode === 'ONE' ? (
                          <Repeat1 size={16} />
                        ) : (
                          <Repeat size={16} />
                        )}
                      </IconButton>
                    </div>

                    {/* Volume Slider */}
                    <div className="flex items-center gap-3 pt-2 border-t border-white/5">
                      <Volume2 size={16} className="text-zinc-400" />
                      <Slider
                        size="small"
                        min={0}
                        max={1}
                        step={0.01}
                        value={remoteStatus.remotePlaybackState.volume ?? 0.8}
                        onChange={(_, val) => {
                          remoteP2pClient.sendCommand('SET_VOLUME', {
                            volume: val as number,
                          });
                        }}
                        sx={{
                          color: '#ffffff',
                          '& .MuiSlider-thumb': { width: 10, height: 10 },
                        }}
                      />
                      <span className="text-[10px] font-mono text-zinc-400 w-8 text-right">
                        {Math.round((remoteStatus.remotePlaybackState.volume ?? 0.8) * 100)}%
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="p-6 rounded-2xl bg-black/30 border border-white/10 text-center text-xs text-zinc-400">
                    Host is connected, waiting for playback state...
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

function QrCodeIcon({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg className={className} style={style} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </svg>
  );
}
