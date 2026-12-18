import React, { useState } from 'react';
import {
  Smartphone,
  ChevronDown,
  RefreshCw,
  QrCode,
  Radio,
  Database,
  Monitor,
  Check,
  Copy,
  ShieldCheck,
  KeyRound,
  BarChart3,
  Info,
} from 'lucide-react';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Tooltip from '@mui/material/Tooltip';
import IconButton from '@mui/material/IconButton';
import Switch from '@mui/material/Switch';
import { usePlayerStore } from '../../store/usePlayerStore';
import {
  computeEffectiveStatsOnly,
  getSyncModeStatusMessage,
  regenerateP2pToken,
  sendP2pStatsSync,
  setP2pActiveDevice,
} from '../../utils/p2pSync';

interface CompanionSyncSectionProps {
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  shouldShow: boolean;
  onOpenPairingModal: () => void;
}

export const CompanionSyncSection: React.FC<CompanionSyncSectionProps> = ({
  isCollapsed,
  onToggleCollapse,
  shouldShow,
  onOpenPairingModal,
}) => {
  const p2pSyncInfo = usePlayerStore((s) => s.p2pSyncInfo);
  const setP2pSyncInfo = usePlayerStore((s) => s.setP2pSyncInfo);
  const p2pConnectedClients = usePlayerStore((s) => s.p2pConnectedClients);
  const p2pActiveDeviceId = usePlayerStore((s) => s.p2pActiveDeviceId);
  const setP2pActiveDeviceId = usePlayerStore((s) => s.setP2pActiveDeviceId);
  const statsOnlySync = usePlayerStore((s) => s.statsOnlySync);
  const setStatsOnlySync = usePlayerStore((s) => s.setStatsOnlySync);
  const peerStatsOnlySync = usePlayerStore((s) => s.peerStatsOnlySync);

  const [isRotating, setIsRotating] = useState(false);
  const [isSyncingStats, setIsSyncingStats] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showManualCode, setShowManualCode] = useState(false);

  if (!shouldShow) return null;

  const effectiveStatsOnly = computeEffectiveStatsOnly(statsOnlySync, peerStatsOnlySync);
  const peerStatusMessage = getSyncModeStatusMessage(statsOnlySync, peerStatsOnlySync);

  const handleRotateSecret = async () => {
    setIsRotating(true);
    try {
      const updated = await regenerateP2pToken();
      setP2pSyncInfo(updated);
    } catch (e) {
      console.error(e);
    } finally {
      setIsRotating(false);
    }
  };

  const handleSyncStats = async () => {
    setIsSyncingStats(true);
    setSyncFeedback(null);
    try {
      const count = await sendP2pStatsSync();
      setSyncFeedback(`Broadcasted ${count} listening events to companions.`);
      setTimeout(() => setSyncFeedback(null), 4000);
    } catch (e: any) {
      setSyncFeedback(`Sync failed: ${e?.message || e}`);
      setTimeout(() => setSyncFeedback(null), 4000);
    } finally {
      setIsSyncingStats(false);
    }
  };

  const handleSwapTarget = async () => {
    if (effectiveStatsOnly) return;
    const next = p2pActiveDeviceId === 'desktop' ? 'local' : 'desktop';
    setP2pActiveDeviceId(next);
    try {
      await setP2pActiveDevice(next);
    } catch (e) {
      console.error(e);
    }
  };

  const rawString =
    p2pSyncInfo?.raw_pairing_string ||
    `${p2pSyncInfo?.host || '127.0.0.1'}:9876:${p2pSyncInfo?.token || ''}`;

  const chipLabel = effectiveStatsOnly
    ? p2pConnectedClients > 0
      ? `Stats-Only (${p2pConnectedClients})`
      : 'Stats-Only'
    : p2pConnectedClients > 0
      ? `${p2pConnectedClients} Active`
      : 'Ready';

  return (
    <div className="glass-card rounded-2xl border border-white/10 shadow-xl transition-all shrink-0">
      {/* Accordion Header */}
      <div
        onClick={onToggleCollapse}
        className={`flex items-center justify-between p-5 cursor-pointer hover:bg-white/[0.02] transition-colors select-none ${
          isCollapsed ? 'rounded-2xl' : 'rounded-t-2xl'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0 pr-2">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
              color: 'var(--color-stop-1, #6366f1)',
            }}
          >
            <Smartphone className="w-4.5 h-4.5" />
          </div>
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-white">Android Companion & P2P Sync</h3>
              <Chip
                size="small"
                label={chipLabel}
                sx={{
                  height: 20,
                  fontSize: '10px',
                  fontWeight: 600,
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
                      : 'rgba(255, 255, 255, 0.08)',
                }}
              />
            </div>
            <p className="text-xs text-zinc-400 truncate">
              mDNS & UDP LAN discovery, QR pairing, remote control, and listening history synchronization
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <ChevronDown
            className={`w-4 h-4 text-zinc-400 transition-transform duration-200 ${
              isCollapsed ? '' : 'rotate-180'
            }`}
          />
        </div>
      </div>

      {/* Accordion Body */}
      {!isCollapsed && (
        <div className="p-5 border-t border-white/5 space-y-5">
          {/* Status Row */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/5 flex flex-col justify-between">
              <div className="text-[11px] font-medium text-zinc-400 mb-1 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                <span>LAN Server & Discovery</span>
              </div>
              <div className="text-xs font-semibold text-white font-mono truncate">
                ws://{p2pSyncInfo?.host || '127.0.0.1'}:{p2pSyncInfo?.port || 9876}/prism-sync
              </div>
              {p2pSyncInfo?.device_id && (
                <div className="text-[10px] text-zinc-500 font-mono mt-1 truncate">
                  ID: {p2pSyncInfo.device_id.slice(0, 8)} • mDNS + UDP :45872
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/5 flex flex-col justify-between">
              <div className="text-[11px] font-medium text-zinc-400 mb-1 flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-2, var(--color-stop-1, #6366f1))' }} />
                <span>{effectiveStatsOnly ? 'Connected Peers (Stats)' : 'Connected Companions'}</span>
              </div>
              <div className="text-xs font-semibold text-white">
                {p2pConnectedClients} device{p2pConnectedClients === 1 ? '' : 's'} connected
              </div>
            </div>

            {effectiveStatsOnly ? (
              <div
                className="p-3.5 rounded-xl border flex flex-col justify-between"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, transparent)',
                }}
              >
                <div
                  className="text-[11px] font-medium mb-1 flex items-center gap-1.5"
                  style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 72%, white)' }}
                >
                  <BarChart3 className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                  <span>Sync Mode</span>
                </div>
                <div className="text-xs font-semibold text-white">
                  Stats-Only (Playback Isolated)
                </div>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/5 flex flex-col justify-between">
                <div className="text-[11px] font-medium text-white/60 mb-1 flex items-center gap-1.5">
                  {p2pActiveDeviceId === 'desktop' ? (
                    <Monitor className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                  ) : (
                    <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-2, var(--color-stop-1, #6366f1))' }} />
                  )}
                  <span>Active Audio Output</span>
                </div>
                <div className="text-xs font-semibold text-white capitalize">
                  {p2pActiveDeviceId === 'desktop' ? 'Windows Desktop' : 'Android Companion'}
                </div>
              </div>
            )}
          </div>

          {/* Stats-Only Sync Preference Toggle */}
          <div className="p-4 rounded-xl bg-white/[0.03] border border-white/10 space-y-2.5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-start gap-2.5 min-w-0">
                <BarChart3
                  className="w-4 h-4 shrink-0 mt-0.5"
                  style={{ color: 'var(--color-stop-1, #6366f1)' }}
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white">Stats-Only Sync</div>
                  <div className="text-[11px] text-zinc-400 leading-snug">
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
                className="flex items-center gap-2 px-3 py-2 rounded-lg border text-[11px] font-medium"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 14%, transparent)',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, transparent)',
                  color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)',
                }}
              >
                <Info className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                <span>{peerStatusMessage}</span>
              </div>
            )}
          </div>

          {/* Quick Pairing & Connect Card */}
          <div className="p-4 rounded-xl bg-black/30 border border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0 text-white">
                <QrCode className="w-5 h-5" />
              </div>
              <div>
                <div className="text-xs font-bold text-white mb-0.5">Quick Pairing & Discovery</div>
                <div className="text-[11px] text-zinc-400">
                  Scan QR with your phone, or discover nearby Prism laptops on LAN automatically.
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <Button
                variant="contained"
                size="small"
                onClick={onOpenPairingModal}
                startIcon={<QrCode className="w-3.5 h-3.5" />}
                sx={{
                  bgcolor: 'var(--color-stop-1, #6366f1)',
                  color: '#ffffff',
                  borderRadius: '10px',
                  px: 2,
                  py: 0.75,
                  fontSize: '11px',
                  fontWeight: 600,
                  textTransform: 'none',
                  '&:hover': {
                    bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 80%, black)',
                  },
                }}
              >
                Pair / Connect Device
              </Button>
            </div>
          </div>

          {/* Collapsible Manual Pairing Code (Hidden by default until clicked) */}
          <div className="rounded-xl bg-white/[0.02] border border-white/10 overflow-hidden text-xs">
            <button
              type="button"
              aria-expanded={showManualCode}
              aria-controls="settings-manual-pairing-code-panel"
              onClick={() => setShowManualCode((prev) => !prev)}
              className="w-full flex items-center justify-between gap-2 p-3.5 text-left hover:bg-white/[0.04] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <KeyRound
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: 'var(--color-stop-1, #6366f1)' }}
                />
                <span className="text-[11px] font-semibold text-white truncate">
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
                id="settings-manual-pairing-code-panel"
                className="px-3.5 pb-3.5 pt-2 border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div
                  className="font-mono truncate select-all min-w-0 flex-1"
                  style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)' }}
                >
                  {rawString}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Tooltip title={copied ? 'Copied code!' : 'Copy Code (host:port:token)'} arrow>
                    <IconButton
                      size="small"
                      aria-label="Copy pairing code"
                      onClick={() => {
                        navigator.clipboard.writeText(rawString);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      }}
                      sx={{
                        color: copied ? 'var(--color-stop-1, #818cf8)' : 'rgba(255,255,255,0.6)',
                      }}
                    >
                      {copied ? <Check size={14} /> : <Copy size={14} />}
                    </IconButton>
                  </Tooltip>

                  <Tooltip title="Regenerate Pairing Token" arrow>
                    <IconButton
                      size="small"
                      aria-label="Regenerate pairing token"
                      onClick={handleRotateSecret}
                      disabled={isRotating}
                      sx={{ color: 'rgba(255,255,255,0.6)' }}
                    >
                      <RefreshCw size={14} className={isRotating ? 'animate-spin' : ''} />
                    </IconButton>
                  </Tooltip>
                </div>
              </div>
            )}
          </div>

          {/* Hardened Security Assurance Banner */}
          <div
            className="flex items-center gap-2 p-2.5 rounded-xl border text-[11px] text-white/75"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 12%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
            }}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            <span>
              <strong>Hardened LAN Isolation:</strong> The 32-character authentication secret is never broadcast over mDNS or UDP discovery. Only devices holding this exact pairing code can connect.
            </span>
          </div>

          {/* Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            <div className="flex items-center gap-2">
              <Button
                variant="outlined"
                size="small"
                onClick={handleSyncStats}
                disabled={isSyncingStats}
                startIcon={<Database className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />}
                sx={{
                  borderColor: 'rgba(255, 255, 255, 0.12)',
                  color: '#e4e4e7',
                  borderRadius: '10px',
                  py: 0.75,
                  fontSize: '11px',
                  textTransform: 'none',
                  bgcolor: 'rgba(255, 255, 255, 0.03)',
                  '&:hover': {
                    borderColor: 'rgba(255, 255, 255, 0.25)',
                    bgcolor: 'rgba(255, 255, 255, 0.08)',
                  },
                }}
              >
                Sync Stats to Companion
              </Button>

              {!effectiveStatsOnly && (
                <Button
                  variant="outlined"
                  size="small"
                  onClick={handleSwapTarget}
                  startIcon={
                    p2pActiveDeviceId === 'desktop' ? (
                      <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    ) : (
                      <Monitor className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    )
                  }
                  sx={{
                    borderColor: 'rgba(255, 255, 255, 0.12)',
                    color: '#e4e4e7',
                    borderRadius: '10px',
                    py: 0.75,
                    fontSize: '11px',
                    textTransform: 'none',
                    bgcolor: 'rgba(255, 255, 255, 0.03)',
                    '&:hover': {
                      borderColor: 'rgba(255, 255, 255, 0.25)',
                      bgcolor: 'rgba(255, 255, 255, 0.08)',
                    },
                  }}
                >
                  {p2pActiveDeviceId === 'desktop' ? 'Switch Audio to Companion' : 'Switch Audio to Desktop'}
                </Button>
              )}
            </div>

            {syncFeedback && (
              <span
                className="text-xs font-medium"
                style={{ color: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 70%, white)' }}
              >
                {syncFeedback}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
