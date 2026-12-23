import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useShallow } from 'zustand/react/shallow';
import {
  ChevronDown,
  Copy,
  Check,
  Download,
  Upload,
  RefreshCw,
  Trash2,
  Cpu,
  Sparkles,
  Server,
  ShieldCheck,
  ShieldAlert,
  ExternalLink,
  MessageSquareText,
  AlertCircle,
} from 'lucide-react';
import TextField from '@mui/material/TextField';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Alert from '@mui/material/Alert';
import { usePlayerStore } from '../../store/usePlayerStore';
import type { ChatBrainMode } from '../../types/player';
import {
  BRAIN_OPTIONS,
  SMART_MATCH_DOCS_URL,
  buildExternalAiTaggingPrompt,
  formatCurationStats,
  isLoopbackHttpUrl,
  parseCuratedTagsImportJson,
  type CurationStats,
  type LocalAiServerInfo,
  type SmartMatchDownloadProgress,
  type SmartMatchStatus,
} from './chatSettingsHelpers';

interface ChatSettingsSectionProps {
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  shouldShow: boolean;
}

const COMPACT_FIELD_SX = {
  '& .MuiOutlinedInput-root': {
    color: '#f4f4f5',
    fontSize: '0.75rem',
    borderRadius: '0.75rem',
    backgroundColor: 'rgba(255,255,255,0.04)',
    '& fieldset': { borderColor: 'rgba(255,255,255,0.1)' },
    '&:hover fieldset': { borderColor: 'rgba(255,255,255,0.22)' },
    '&.Mui-focused fieldset': { borderColor: 'var(--color-stop-1, #6366f1)' },
    '&.Mui-error fieldset': { borderColor: '#f87171' },
  },
  '& .MuiInputLabel-root': {
    color: '#a1a1aa',
    fontSize: '0.75rem',
    '&.Mui-focused': { color: 'var(--color-stop-1, #6366f1)' },
    '&.Mui-error': { color: '#f87171' },
  },
  '& .MuiFormHelperText-root': {
    fontSize: '0.6875rem',
    color: '#a1a1aa',
  },
};

const OUTLINED_ACTION_BTN_SX = {
  textTransform: 'none',
  fontSize: '0.75rem',
  borderRadius: '0.65rem',
  borderColor: 'rgba(255,255,255,0.18)',
  color: '#ffffff',
  flexShrink: 0,
  whiteSpace: 'nowrap',
  '&:hover': {
    borderColor: 'rgba(255,255,255,0.34)',
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
};

export const ChatSettingsSection: React.FC<ChatSettingsSectionProps> = ({
  isCollapsed,
  onToggleCollapse,
  shouldShow,
}) => {
  const { chatBrainMode, setChatBrainMode, localAiConfig, setLocalAiConfig } = usePlayerStore(
    useShallow((s) => ({
      chatBrainMode: s.chatBrainMode,
      setChatBrainMode: s.setChatBrainMode,
      localAiConfig: s.localAiConfig,
      setLocalAiConfig: s.setLocalAiConfig,
    }))
  );

  // Local AI detection state
  const [customUrl, setCustomUrl] = React.useState(localAiConfig.baseUrl);
  const [detectedServers, setDetectedServers] = React.useState<LocalAiServerInfo[]>([]);
  const [isDetectingServers, setIsDetectingServers] = React.useState(false);
  const [localAiStatusMsg, setLocalAiStatusMsg] = React.useState<string | null>(null);
  const [localAiError, setLocalAiError] = React.useState<string | null>(null);

  // Smart Match (ONNX) state
  const [smartMatchStatus, setSmartMatchStatus] = React.useState<SmartMatchStatus | null>(null);
  const [smartMatchUnavailable, setSmartMatchUnavailable] = React.useState(false);
  const [isSmartMatchBusy, setIsSmartMatchBusy] = React.useState(false);
  const [isDownloadingModel, setIsDownloadingModel] = React.useState(false);
  const [downloadProgress, setDownloadProgress] = React.useState<SmartMatchDownloadProgress | null>(null);
  const [smartMatchNotice, setSmartMatchNotice] = React.useState<string | null>(null);

  // Curation stats & backup/import state
  const [curationStats, setCurationStats] = React.useState<CurationStats | null>(null);
  const [isLoadingStats, setIsLoadingStats] = React.useState(false);
  const [lyricMetricsStats, setLyricMetricsStats] = React.useState<{
    total_tracks: number;
    analyzed_tracks: number;
    word_synced_tracks: number;
    line_synced_tracks: number;
    unsynced_tracks: number;
    missing_tracks: number;
  } | null>(null);
  const [isAnalyzingLyrics, setIsAnalyzingLyrics] = React.useState(false);
  const [curationFeedback, setCurationFeedback] = React.useState<{
    severity: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [isExporting, setIsExporting] = React.useState(false);
  const [isImporting, setIsImporting] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  // Opt-in developer logging of unrecognized terms
  const [logMissedEnabled, setLogMissedEnabled] = React.useState<boolean>(() => {
    try {
      return localStorage.getItem('prism-ray-log-missed-enabled') === '1';
    } catch {
      return false;
    }
  });
  const [missedLogCount, setMissedLogCount] = React.useState<number>(() => {
    try {
      const raw = localStorage.getItem('prism-ray-missed-terms-log');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      return 0;
    }
  });

  const handleToggleLogMissed = () => {
    const next = !logMissedEnabled;
    setLogMissedEnabled(next);
    try {
      localStorage.setItem('prism-ray-log-missed-enabled', next ? '1' : '0');
    } catch {
      // ignore
    }
  };

  const handleExportMissedLog = () => {
    try {
      const raw = localStorage.getItem('prism-ray-missed-terms-log') ?? '[]';
      const blob = new Blob([raw], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `prism-ray-missed-terms-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  };

  const handleClearMissedLog = () => {
    try {
      localStorage.removeItem('prism-ray-missed-terms-log');
    } catch {
      // ignore
    }
    setMissedLogCount(0);
  };

  // Copyable External AI Tagging Prompt state
  const [copiedPrompt, setCopiedPrompt] = React.useState(false);
  const copyTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    setCustomUrl(localAiConfig.baseUrl);
  }, [localAiConfig.baseUrl]);

  React.useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    };
  }, []);

  const loadCurationStats = React.useCallback(async () => {
    setIsLoadingStats(true);
    try {
      const stats = await invoke<CurationStats>('get_curation_stats');
      setCurationStats(stats);
    } catch (err) {
      setCurationStats(null);
      setCurationFeedback({
        severity: 'error',
        text: `Could not load curation stats: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsLoadingStats(false);
    }
  }, []);

  const loadSmartMatchStatus = React.useCallback(async () => {
    try {
      const status = await invoke<SmartMatchStatus>('get_smart_match_status');
      setSmartMatchStatus(status);
      setSmartMatchUnavailable(false);
    } catch {
      setSmartMatchStatus(null);
      setSmartMatchUnavailable(true);
    }
  }, []);

  const loadLyricMetricsStats = React.useCallback(async () => {
    try {
      const lm = await invoke<{
        total_tracks: number;
        analyzed_tracks: number;
        word_synced_tracks: number;
        line_synced_tracks: number;
        unsynced_tracks: number;
        missing_tracks: number;
      }>('get_lyric_metrics_stats');
      setLyricMetricsStats(lm);
    } catch {
      setLyricMetricsStats(null);
    }
  }, []);

  const handleAnalyzeLyrics = async () => {
    setIsAnalyzingLyrics(true);
    setCurationFeedback(null);
    try {
      const stats = await invoke<{
        total_tracks: number;
        analyzed_tracks: number;
        word_synced_tracks: number;
        line_synced_tracks: number;
        unsynced_tracks: number;
        missing_tracks: number;
      }>('analyze_library_lyric_metrics');
      setLyricMetricsStats(stats);
      setCurationFeedback({
        severity: 'success',
        text: `Analyzed ${stats.analyzed_tracks.toLocaleString()} tracks (${stats.word_synced_tracks} word/TTML, ${stats.line_synced_tracks} line-synced, ${stats.unsynced_tracks} unsynced).`,
      });
    } catch (err) {
      setCurationFeedback({
        severity: 'error',
        text: `Lyric analysis failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsAnalyzingLyrics(false);
    }
  };

  React.useEffect(() => {
    if (!shouldShow || isCollapsed) return;
    void loadCurationStats();
    void loadSmartMatchStatus();
    void loadLyricMetricsStats();
  }, [shouldShow, isCollapsed, loadCurationStats, loadSmartMatchStatus, loadLyricMetricsStats]);

  React.useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<SmartMatchDownloadProgress>('smart-match-download-progress', (event) => {
      setDownloadProgress(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleDetectServers = async () => {
    setIsDetectingServers(true);
    setLocalAiError(null);
    setLocalAiStatusMsg(null);
    const trimmedCustom = customUrl.trim();
    if (trimmedCustom && !isLoopbackHttpUrl(trimmedCustom)) {
      setLocalAiError('Only plain http:// loopback URLs (127.0.0.1, localhost, or [::1]) are allowed.');
      setIsDetectingServers(false);
      return;
    }

    try {
      const servers = await invoke<LocalAiServerInfo[]>('detect_local_ai_servers', {
        customUrl: trimmedCustom || undefined,
      });
      setDetectedServers(Array.isArray(servers) ? servers : []);
      const reachable = (servers ?? []).filter((s) => s.reachable);
      if (reachable.length > 0) {
        setLocalAiStatusMsg(`Detected ${reachable.length} reachable local server${reachable.length === 1 ? '' : 's'}.`);
        if (!localAiConfig.model && reachable[0].models.length > 0) {
          setLocalAiConfig({
            enabled: true,
            baseUrl: reachable[0].base_url,
            model: reachable[0].models[0],
          });
        }
      } else {
        setLocalAiStatusMsg('No local AI servers responded on loopback ports (11434, 1234, 8080, 1337).');
      }
    } catch (err) {
      setLocalAiError(
        `Local AI detection unavailable: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsDetectingServers(false);
    }
  };

  const handleSelectServer = (server: LocalAiServerInfo) => {
    const nextModel = server.models.includes(localAiConfig.model)
      ? localAiConfig.model
      : server.models[0] ?? localAiConfig.model;
    setLocalAiConfig({
      enabled: true,
      baseUrl: server.base_url,
      model: nextModel,
    });
    setCustomUrl(server.base_url);
  };

  const handleDownloadSmartMatchModel = async () => {
    setIsDownloadingModel(true);
    setSmartMatchNotice(null);
    setDownloadProgress({
      step: 1,
      total_steps: 4,
      file: 'all-MiniLM-L6-v2.onnx',
      message: 'Starting download from Hugging Face & Microsoft GitHub...',
    });
    try {
      const indexed = await invoke<number>('download_smart_match_model');
      setSmartMatchNotice(`Installed and indexed ${indexed.toLocaleString()} tracks.`);
      await loadSmartMatchStatus();
    } catch (err) {
      setSmartMatchNotice(
        `Download failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsDownloadingModel(false);
      setDownloadProgress(null);
    }
  };

  const handleRebuildSmartMatchIndex = async () => {
    setIsSmartMatchBusy(true);
    setSmartMatchNotice(null);
    try {
      await invoke('rebuild_smart_match_index');
      setSmartMatchNotice('Smart Match index rebuild completed.');
      await loadSmartMatchStatus();
    } catch (err) {
      setSmartMatchNotice(
        `Could not rebuild index: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsSmartMatchBusy(false);
    }
  };

  const handleDeleteSmartMatchModel = async () => {
    if (!window.confirm('Delete the downloaded Smart Match ONNX model files from app data?')) {
      return;
    }
    setIsSmartMatchBusy(true);
    setSmartMatchNotice(null);
    try {
      await invoke('delete_smart_match_model');
      setSmartMatchNotice('Smart Match model files removed.');
      await loadSmartMatchStatus();
    } catch (err) {
      setSmartMatchNotice(
        `Could not delete model: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsSmartMatchBusy(false);
    }
  };

  const handleExportBackupJson = async () => {
    setIsExporting(true);
    setCurationFeedback(null);
    try {
      const collected: unknown[] = [];
      let afterTrackKey: string | undefined;
      for (let pageIndex = 0; pageIndex < 500; pageIndex++) {
        const page = await invoke<{
          tracks?: unknown[];
          next_after_track_key?: string | null;
        }>('export_tracks_for_curation', {
          onlyUncurated: false,
          afterTrackKey: afterTrackKey ?? null,
          limit: 40,
        });
        const tracks = Array.isArray(page?.tracks) ? page.tracks : [];
        collected.push(...tracks);
        if (!page?.next_after_track_key || tracks.length === 0) break;
        afterTrackKey = page.next_after_track_key;
      }

      const payload = JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          count: collected.length,
          tracks: collected,
        },
        null,
        2
      );
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `prism-curation-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);

      setCurationFeedback({
        severity: 'success',
        text: `Exported ${collected.length.toLocaleString()} track records to JSON.`,
      });
    } catch (err) {
      setCurationFeedback({
        severity: 'error',
        text: `Export failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleImportFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setIsImporting(true);
    setCurationFeedback(null);
    try {
      const raw = await file.text();
      const parsed = parseCuratedTagsImportJson(raw);
      if (!parsed.ok) {
        setCurationFeedback({ severity: 'error', text: parsed.error });
        return;
      }

      const summary = await invoke<{
        updated: number;
        skipped_user_edited: number;
        rejected_keys: string[];
        remaining_uncurated: number;
      }>('import_curated_tags', {
        tags: parsed.tags,
        force: false,
      });

      const rejectedNote =
        summary.rejected_keys.length > 0
          ? `, ${summary.rejected_keys.length} rejected`
          : '';
      setCurationFeedback({
        severity: 'success',
        text: `Imported tags: ${summary.updated} updated, ${summary.skipped_user_edited} user-edited protected${rejectedNote} (${summary.remaining_uncurated} uncurated remaining).`,
      });
      await loadCurationStats();
    } catch (err) {
      setCurationFeedback({
        severity: 'error',
        text: `Import failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleCopyExternalPrompt = async () => {
    const prompt = buildExternalAiTaggingPrompt({ batchSize: 30 });
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = prompt;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    setCopiedPrompt(true);
    if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    copyTimeoutRef.current = setTimeout(() => setCopiedPrompt(false), 2500);
  };

  if (!shouldShow) return null;

  const formattedStats = formatCurationStats(curationStats);
  const activeBrainOption = BRAIN_OPTIONS.find((b) => b.id === chatBrainMode) ?? BRAIN_OPTIONS[0];
  const isModelInstalled = Boolean(
    smartMatchStatus?.available ??
      smartMatchStatus?.model_installed ??
      smartMatchStatus?.installed
  );
  const indexedTrackCount =
    smartMatchStatus?.indexed_track_count ?? smartMatchStatus?.indexed_tracks ?? null;
  const hasAnyModelFiles = Boolean(
    smartMatchStatus?.model_present ||
      smartMatchStatus?.tokenizer_present ||
      smartMatchStatus?.ort_runtime_present
  );
  const checksumVerified = Boolean(smartMatchStatus?.checksum_verified);
  const reachableServerCount = detectedServers.filter((s) => s.reachable).length;
  const availableModels = Array.from(
    new Set([
      ...detectedServers.flatMap((s) => s.models),
      ...(localAiConfig.model ? [localAiConfig.model] : []),
    ])
  );
  const customUrlValid = !customUrl.trim() || isLoopbackHttpUrl(customUrl);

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
            <MessageSquareText className="w-4.5 h-4.5" />
          </div>
          <div className="flex flex-col min-w-0">
            <h3 className="text-sm font-bold text-white">Ray (Curator)</h3>
            <p className="text-xs text-zinc-400 truncate">
              Brain selection, Smart Match ONNX & MCP tagging
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden sm:inline-flex px-2.5 py-1 rounded-full text-[11px] font-mono font-bold bg-white/5 border border-white/10 text-zinc-300">
            {activeBrainOption.label.replace(' (Recommended)', '')}
          </span>
          <ChevronDown
            className={`w-4 h-4 text-zinc-400 transition-transform duration-200 ${
              !isCollapsed ? 'rotate-180' : ''
            }`}
          />
        </div>
      </div>

      {/* Accordion Content */}
      {!isCollapsed && (
        <div className="p-5 pt-0 border-t border-white/5 flex flex-col gap-5 mt-1">
          {/* 1. Brain Selector */}
          <div className="flex flex-col gap-2.5 pt-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                <span className="text-xs font-semibold text-white">Chat DJ Brain</span>
              </div>
              <span className="text-[11px] text-zinc-400">Zero cloud API keys · Offline-first</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {BRAIN_OPTIONS.map((option) => {
                const isSelected = chatBrainMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setChatBrainMode(option.id as ChatBrainMode)}
                    className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer flex flex-col gap-1 ${
                      isSelected
                        ? 'shadow-md'
                        : 'bg-white/5 border-white/5 hover:bg-white/[0.08] hover:border-white/10'
                    }`}
                    style={
                      isSelected
                        ? {
                            backgroundColor:
                              'color-mix(in srgb, var(--color-stop-1, #6366f1) 16%, rgba(24,24,27,0.75))',
                            borderColor:
                              'color-mix(in srgb, var(--color-stop-1, #6366f1) 55%, transparent)',
                          }
                        : undefined
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-white">{option.label}</span>
                      <Chip
                        label={option.badge}
                        size="small"
                        sx={{
                          height: 20,
                          fontSize: '0.625rem',
                          fontWeight: 700,
                          color: isSelected ? '#ffffff' : '#d4d4d8',
                          backgroundColor: isSelected
                            ? 'var(--color-stop-1, #6366f1)'
                            : 'rgba(255,255,255,0.08)',
                        }}
                      />
                    </div>
                    <p className="text-[11px] text-zinc-400 leading-snug">{option.description}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Local AI (Loopback Only) */}
          <div className="p-4 rounded-xl bg-white/5 border border-white/5 flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-start gap-2.5 min-w-0">
                <Server
                  className="w-4 h-4 shrink-0 mt-0.5"
                  style={{ color: 'var(--color-stop-1, #6366f1)' }}
                />
                <div className="flex flex-col min-w-0">
                  <span className="text-xs font-semibold text-white">Local AI Server</span>
                  <span className="text-[11px] text-zinc-400">
                    Loopback only (<code>127.0.0.1</code>, <code>localhost</code>, <code>[::1]</code>).
                  </span>
                </div>
              </div>
              <Button
                variant="outlined"
                size="small"
                onClick={handleDetectServers}
                disabled={isDetectingServers}
                startIcon={
                  <RefreshCw className={`w-3.5 h-3.5 ${isDetectingServers ? 'animate-spin' : ''}`} />
                }
                sx={OUTLINED_ACTION_BTN_SX}
              >
                {isDetectingServers ? 'Detecting…' : 'Auto-Detect'}
              </Button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <TextField
                label="Custom loopback URL (optional)"
                placeholder="http://127.0.0.1:11434/v1"
                value={customUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  setCustomUrl(val);
                  if (!val.trim() || isLoopbackHttpUrl(val)) {
                    setLocalAiConfig({ baseUrl: val.trim() || 'http://127.0.0.1:11434/v1' });
                  }
                }}
                error={!customUrlValid}
                helperText={
                  !customUrlValid
                    ? 'Use plain http:// with 127.0.0.1, localhost, or [::1].'
                    : 'Plain http:// loopback addresses only.'
                }
                size="small"
                fullWidth
                slotProps={{
                  htmlInput: { spellCheck: false },
                }}
                sx={COMPACT_FIELD_SX}
              />

              <TextField
                label="Model name"
                placeholder="e.g. qwen2.5:1.5b"
                value={localAiConfig.model}
                onChange={(e) => setLocalAiConfig({ model: e.target.value })}
                helperText={
                  availableModels.length > 0
                    ? `${availableModels.length} detected model${availableModels.length === 1 ? '' : 's'} — click a chip below or type manually.`
                    : 'Type a model ID or click Auto-Detect Servers.'
                }
                size="small"
                fullWidth
                slotProps={{
                  htmlInput: {
                    list: 'prism-local-ai-models',
                    spellCheck: false,
                  },
                }}
                sx={COMPACT_FIELD_SX}
              />
              <datalist id="prism-local-ai-models">
                {availableModels.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            </div>

            {detectedServers.length > 0 && (
              <div className="flex flex-col gap-2">
                <span className="text-[11px] font-semibold text-zinc-300">Detected Servers</span>
                <div className="flex flex-wrap gap-2">
                  {detectedServers.map((server) => {
                    const isSelected = localAiConfig.baseUrl === server.base_url;
                    return (
                      <button
                        key={`${server.name}-${server.base_url}`}
                        type="button"
                        onClick={() => handleSelectServer(server)}
                        className={`h-7 px-3 rounded-lg border text-[11px] inline-flex items-center gap-2 transition-colors cursor-pointer ${
                          isSelected
                            ? 'text-white'
                            : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10'
                        }`}
                        style={
                          isSelected
                            ? {
                                borderColor:
                                  'color-mix(in srgb, var(--color-stop-1, #6366f1) 60%, transparent)',
                                backgroundColor:
                                  'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, rgba(24,24,27,0.65))',
                              }
                            : undefined
                        }
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            server.reachable ? 'bg-emerald-400' : 'bg-zinc-500'
                          }`}
                        />
                        <span className="font-semibold text-[11px] leading-none">{server.name}</span>
                        <span className="font-mono text-[11px] leading-none text-zinc-400">
                          {server.base_url}
                        </span>
                        {server.models.length > 0 && (
                          <span className="text-[11px] leading-none text-zinc-400">
                            ({server.models.length})
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {availableModels.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {availableModels.slice(0, 12).map((model) => (
                  <Chip
                    key={model}
                    label={model}
                    size="small"
                    onClick={() => setLocalAiConfig({ model, enabled: true })}
                    sx={{
                      fontSize: '0.6875rem',
                      fontFamily: 'monospace',
                      color: localAiConfig.model === model ? '#ffffff' : '#d4d4d8',
                      backgroundColor:
                        localAiConfig.model === model
                          ? 'var(--color-stop-1, #6366f1)'
                          : 'rgba(255,255,255,0.08)',
                    }}
                  />
                ))}
              </div>
            )}

            {localAiStatusMsg && (
              <p
                className={`text-[11px] ${
                  reachableServerCount > 0 ? 'text-emerald-300/90' : 'text-zinc-400'
                }`}
              >
                {localAiStatusMsg}
              </p>
            )}
            {localAiError && (
              <div className="flex items-start gap-2 text-[11px] text-amber-300">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{localAiError}</span>
              </div>
            )}
          </div>

          {/* 3. Smart Match (ONNX) */}
          <div className="p-4 rounded-xl bg-white/5 border border-white/5 flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                <Sparkles
                  className="w-4 h-4 shrink-0"
                  style={{ color: 'var(--color-stop-2, #8b5cf6)' }}
                />
                <span className="text-xs font-semibold text-white">Smart Match (ONNX)</span>
                <Chip
                  label={
                    smartMatchUnavailable
                      ? 'Unavailable'
                      : isModelInstalled
                      ? 'Ready'
                      : hasAnyModelFiles
                      ? 'Checksum Mismatch'
                      : 'Not Installed'
                  }
                  size="small"
                  sx={{
                    height: 20,
                    fontSize: '0.625rem',
                    fontWeight: 700,
                    color: isModelInstalled
                      ? '#6ee7b7'
                      : hasAnyModelFiles
                      ? '#fca5a5'
                      : '#d4d4d8',
                    backgroundColor: isModelInstalled
                      ? 'rgba(16,185,129,0.16)'
                      : hasAnyModelFiles
                      ? 'rgba(239,68,68,0.16)'
                      : 'rgba(255,255,255,0.08)',
                  }}
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Button
                  variant="outlined"
                  size="small"
                  onClick={handleRebuildSmartMatchIndex}
                  disabled={isSmartMatchBusy || isDownloadingModel || smartMatchUnavailable || !isModelInstalled}
                  startIcon={
                    <RefreshCw className={`w-3.5 h-3.5 ${isSmartMatchBusy ? 'animate-spin' : ''}`} />
                  }
                  sx={OUTLINED_ACTION_BTN_SX}
                >
                  Rebuild Index
                </Button>
                <Button
                  variant="outlined"
                  size="small"
                  color="error"
                  onClick={handleDeleteSmartMatchModel}
                  disabled={isSmartMatchBusy || isDownloadingModel || smartMatchUnavailable || !hasAnyModelFiles}
                  startIcon={<Trash2 className="w-3.5 h-3.5" />}
                  sx={{
                    textTransform: 'none',
                    fontSize: '0.75rem',
                    borderRadius: '0.65rem',
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  Delete Model
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
              <div className="p-2.5 rounded-lg bg-black/20 border border-white/5 min-w-0">
                <span className="text-zinc-500 block">Status</span>
                <span
                  className="text-zinc-200 font-semibold block break-words leading-snug"
                  style={{ overflowWrap: 'anywhere' }}
                >
                  {smartMatchStatus?.status_message ??
                    (smartMatchUnavailable
                      ? 'Backend unavailable'
                      : isModelInstalled
                      ? 'Ready'
                      : 'Not downloaded')}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-black/20 border border-white/5 min-w-0">
                <span className="text-zinc-500 block">Indexed Tracks</span>
                <span className="text-zinc-200 font-mono font-semibold">
                  {indexedTrackCount != null ? indexedTrackCount.toLocaleString() : '—'}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-black/20 border border-white/5 min-w-0">
                <span className="text-zinc-500 block">Integrity</span>
                <span className="text-zinc-200 font-semibold inline-flex items-center gap-1">
                  {checksumVerified ? (
                    <>
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      SHA-256 verified
                    </>
                  ) : hasAnyModelFiles ? (
                    <>
                      <ShieldAlert className="w-3.5 h-3.5 text-red-400 shrink-0" />
                      SHA-256 mismatch
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      SHA-256 pinned
                    </>
                  )}
                </span>
              </div>
            </div>

            {/* Dedicated Download Section */}
            <div className="p-3 rounded-lg bg-black/20 border border-white/5 flex flex-col gap-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex flex-col min-w-0">
                  <span className="text-xs font-semibold text-white">Model Download (~33 MB)</span>
                  <span className="text-[11px] text-zinc-400 leading-snug">
                    Downloads directly from official sources: Hugging Face (<code>all-MiniLM-L6-v2</code>,
                    Apache-2.0) and Microsoft GitHub (<code>onnxruntime.dll</code>, MIT). Verified by SHA-256
                    before install.
                  </span>
                </div>
                <Button
                  variant="contained"
                  size="small"
                  onClick={handleDownloadSmartMatchModel}
                  disabled={isDownloadingModel || isSmartMatchBusy || smartMatchUnavailable}
                  startIcon={
                    isDownloadingModel ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )
                  }
                  sx={{
                    textTransform: 'none',
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    borderRadius: '0.65rem',
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                    backgroundColor: 'var(--color-stop-1, #6366f1)',
                    color: 'var(--color-stop-1-text, #ffffff)',
                    '&:hover': {
                      backgroundColor: 'var(--color-stop-1, #6366f1)',
                      filter: 'brightness(1.1)',
                    },
                  }}
                >
                  {isDownloadingModel
                    ? 'Downloading…'
                    : isModelInstalled
                    ? 'Re-download'
                    : 'Download Model'}
                </Button>
              </div>

              {downloadProgress && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[11px] text-zinc-300">
                    <span>{downloadProgress.message}</span>
                    <span className="font-mono text-zinc-400">
                      {downloadProgress.step}/{downloadProgress.total_steps}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.round(
                          (downloadProgress.step / downloadProgress.total_steps) * 100
                        )}%`,
                        backgroundColor: 'var(--color-stop-1, #6366f1)',
                      }}
                    />
                  </div>
                </div>
              )}

              <a
                href={SMART_MATCH_DOCS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white transition-colors w-fit"
              >
                Manual setup & SHA-256 guide on GitHub
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {smartMatchNotice && (
              <p className="text-[11px] text-zinc-300 break-words" style={{ overflowWrap: 'anywhere' }}>
                {smartMatchNotice}
              </p>
            )}
          </div>

          {/* 4. Curated Tags Stats, Backup/Import & Safe MCP Prompt */}
          <div className="p-4 rounded-xl bg-white/5 border border-white/5 flex flex-col gap-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex flex-col">
                <span className="text-xs font-semibold text-white">Curated Tags & MCP</span>
                <span className="text-[11px] text-zinc-400">
                  Stored in SQLite + JSON backup. Audio files are never modified.
                </span>
              </div>
              <Button
                variant="outlined"
                size="small"
                onClick={() => void loadCurationStats()}
                disabled={isLoadingStats}
                startIcon={
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStats ? 'animate-spin' : ''}`} />
                }
                sx={OUTLINED_ACTION_BTN_SX}
              >
                Refresh Stats
              </Button>
            </div>

            {/* Stats Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
              <div className="p-3 rounded-lg bg-black/20 border border-white/5">
                <span className="text-zinc-500 block">Coverage</span>
                <span className="text-white font-mono font-bold text-xs">{formattedStats.summary}</span>
                <div className="w-full h-1.5 rounded-full bg-white/10 mt-2 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${formattedStats.percentage}%`,
                      backgroundColor: 'var(--color-stop-1, #6366f1)',
                    }}
                  />
                </div>
              </div>
              <div className="p-3 rounded-lg bg-black/20 border border-white/5">
                <span className="text-zinc-500 block">Protected User Edits</span>
                <span className="text-white font-mono font-bold text-xs">
                  {formattedStats.userEditedLabel}
                </span>
                <span className="text-[10px] text-zinc-400 block mt-1">
                  Skipped unless force=true
                </span>
              </div>
              <div className="p-3 rounded-lg bg-black/20 border border-white/5">
                <span className="text-zinc-500 block">Last Backup</span>
                <span className="text-white font-semibold text-xs truncate block">
                  {formattedStats.lastBackupLabel}
                </span>
                <span className="text-[10px] text-zinc-400 block mt-1">
                  curated_tags_backup.json
                </span>
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                variant="contained"
                size="small"
                onClick={handleCopyExternalPrompt}
                startIcon={
                  copiedPrompt ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />
                }
                sx={{
                  textTransform: 'none',
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  borderRadius: '0.65rem',
                  backgroundColor: 'var(--color-stop-1, #6366f1)',
                  color: 'var(--color-stop-1-text, #ffffff)',
                  '&:hover': {
                    backgroundColor: 'var(--color-stop-1, #6366f1)',
                    filter: 'brightness(1.1)',
                  },
                }}
              >
                {copiedPrompt
                  ? 'Copied External AI Tagging Prompt!'
                  : 'Copy External AI Tagging Prompt'}
              </Button>

              <Button
                variant="outlined"
                size="small"
                onClick={handleExportBackupJson}
                disabled={isExporting}
                startIcon={<Download className="w-3.5 h-3.5" />}
                sx={{
                  textTransform: 'none',
                  fontSize: '0.75rem',
                  borderRadius: '0.65rem',
                  borderColor: 'rgba(255,255,255,0.18)',
                  color: '#ffffff',
                }}
              >
                {isExporting ? 'Exporting…' : 'Export Backup JSON'}
              </Button>

              <Button
                variant="outlined"
                size="small"
                onClick={handleAnalyzeLyrics}
                disabled={isAnalyzingLyrics}
                startIcon={
                  <RefreshCw className={`w-3.5 h-3.5 ${isAnalyzingLyrics ? 'animate-spin' : ''}`} />
                }
                sx={OUTLINED_ACTION_BTN_SX}
              >
                {isAnalyzingLyrics ? 'Analyzing…' : 'Analyze Lyrics'}
              </Button>
              <Button
                variant="outlined"
                size="small"
                onClick={() => fileInputRef.current?.click()}
                disabled={isImporting}
                startIcon={<Upload className="w-3.5 h-3.5" />}
                sx={{
                  textTransform: 'none',
                  fontSize: '0.75rem',
                  borderRadius: '0.65rem',
                  borderColor: 'rgba(255,255,255,0.18)',
                  color: '#ffffff',
                }}
              >
                {isImporting ? 'Importing…' : 'Import JSON'}
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={handleImportFileChange}
              />
            </div>

            <p className="text-[11px] text-zinc-400 leading-snug">
              MCP-only (<code>25–40</code> tracks/batch, <code>force: false</code>). Optional minimal server:{' '}
              <code>prism_mcp --mode curate</code>.
              {lyricMetricsStats && (
                <>
                  {' '}
                  · Lyrics indexed:{' '}
                  <code>
                    {lyricMetricsStats.analyzed_tracks.toLocaleString()}/
                    {lyricMetricsStats.total_tracks.toLocaleString()}
                  </code>{' '}
                  ({lyricMetricsStats.word_synced_tracks} word/TTML,{' '}
                  {lyricMetricsStats.line_synced_tracks} line)
                </>
              )}
            </p>

            {curationFeedback && (
              <Alert
                severity={curationFeedback.severity}
                onClose={() => setCurationFeedback(null)}
                sx={{
                  borderRadius: '0.75rem',
                  fontSize: '0.75rem',
                  py: 0.25,
                }}
              >
                {curationFeedback.text}
              </Alert>
            )}
          </div>

          {/* 5. Developer: Log Unrecognized Terms (Opt-in) */}
          <div className="p-4 rounded-xl bg-white/5 border border-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-semibold text-white">
                Log unrecognized terms (Developer)
              </span>
              <span className="text-[11px] text-zinc-400">
                Locally stores prompts with missed keywords ({missedLogCount} logged, opt-in).
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <Button
                variant={logMissedEnabled ? 'contained' : 'outlined'}
                size="small"
                onClick={handleToggleLogMissed}
                sx={
                  logMissedEnabled
                    ? {
                        textTransform: 'none',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        borderRadius: '0.65rem',
                        backgroundColor: 'var(--color-stop-1, #6366f1)',
                        color: '#ffffff',
                      }
                    : OUTLINED_ACTION_BTN_SX
                }
              >
                {logMissedEnabled ? 'Logging On' : 'Enable'}
              </Button>
              <Button
                variant="outlined"
                size="small"
                onClick={handleExportMissedLog}
                disabled={missedLogCount === 0}
                startIcon={<Download className="w-3.5 h-3.5" />}
                sx={OUTLINED_ACTION_BTN_SX}
              >
                Export
              </Button>
              <Button
                variant="outlined"
                size="small"
                color="error"
                onClick={handleClearMissedLog}
                disabled={missedLogCount === 0}
                sx={{
                  textTransform: 'none',
                  fontSize: '0.75rem',
                  borderRadius: '0.65rem',
                }}
              >
                Clear
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
