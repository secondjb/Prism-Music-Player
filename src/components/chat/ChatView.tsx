import React, { useState, useRef, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useShallow } from 'zustand/react/shallow';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Chip from '@mui/material/Chip';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Snackbar from '@mui/material/Snackbar';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Divider from '@mui/material/Divider';
import Popover from '@mui/material/Popover';
import {
  Sparkles,
  Send,
  Play,
  ListPlus,
  FolderPlus,
  Trash2,
  RotateCcw,
  AlertTriangle,
  Info,
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  History,
  Plus,
  Settings,
  Shuffle,
  X,
} from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';
import {
  DjAction,
  DjChatTurnResponse,
  DjQuery,
  DjQueryResult,
  DjTrackMatch,
  Track,
} from '../../types/player';
import {
  DjFilterChip,
  buildFollowUpSuggestions,
  computeTrackKey,
  formatActionSummary,
  formatBrainLabel,
  formatDuration,
  formatTotalDuration,
  getFilterChips,
  mapMatchesToTracks,
  removeFilterChip,
} from './chatActions';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
  query?: DjQuery;
  action?: DjAction;
  result?: DjQueryResult;
  brainUsed?: string;
  fallbackReason?: string | null;
  unrecognizedTerms?: string[];
  usedFallbackChips?: string[];
  error?: string | null;
}

interface SnackbarState {
  open: boolean;
  message: string;
  canUndo: boolean;
}

const STARTER_PROMPTS = [
  'quiet songs for homework',
  'night drive in Tokyo',
  'high-energy workout, no ballads',
  'rainy Sunday coffee shop',
  'instrumental only',
  "queue 10 songs like what's playing",
];

type AddFilterField =
  | 'genres'
  | 'exclude_genres'
  | 'moods'
  | 'exclude_moods'
  | 'activities'
  | 'languages';

const ADD_FILTER_LABELS: Record<AddFilterField, string> = {
  genres: 'Genre',
  exclude_genres: 'Exclude genre',
  moods: 'Mood',
  exclude_moods: 'Exclude mood',
  activities: 'Activity',
  languages: 'Language',
};

const ADD_FILTER_PRESETS: Record<AddFilterField, string[]> = {
  genres: ['pop', 'k-pop', 'j-pop', 'rock', 'classic-rock', 'pop-rock', 'alternative-rock', 'ballad', 'hip-hop', 'r&b', 'indie', 'electronic', 'jazz', 'anime'],
  exclude_genres: ['ballad', 'metal', 'rap', 'country', 'classical', 'edm'],
  moods: ['calm', 'chill', 'upbeat', 'energetic', 'happy', 'sad', 'melancholic', 'nostalgic', 'dark', 'dreamy', 'romantic', 'cozy'],
  exclude_moods: ['sad', 'dark', 'aggressive', 'energetic', 'melancholic'],
  activities: ['workout', 'gaming', 'study', 'focus', 'sleep', 'relax', 'driving', 'commute', 'party', 'coding'],
  languages: ['en', 'ko', 'ja', 'zh', 'es', 'fr'],
};

type ChatRetention = 'off' | 'on_close' | '1d' | '7d' | '30d';

interface SavedConversation {
  id: string;
  title: string;
  savedAt: number;
  messages: ChatMessage[];
}

const SAVED_CHATS_KEY = 'prism-chat-dj-saved';
const RETENTION_KEY = 'prism-chat-dj-retention';
const LOG_MISSED_ENABLED_KEY = 'prism-ray-log-missed-enabled';
const LOG_MISSED_ENTRIES_KEY = 'prism-ray-missed-terms-log';

function recordMissedTermsIfEnabled(prompt: string, unrecognized: string[], brainUsed: string) {
  if (unrecognized.length === 0) return;
  try {
    if (localStorage.getItem(LOG_MISSED_ENABLED_KEY) !== '1') return;
    const raw = localStorage.getItem(LOG_MISSED_ENTRIES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const entries = Array.isArray(list) ? list : [];
    entries.push({
      ts: new Date().toISOString(),
      prompt,
      unrecognized,
      brain_used: brainUsed,
    });
    localStorage.setItem(LOG_MISSED_ENTRIES_KEY, JSON.stringify(entries.slice(-500)));
  } catch {
    // ignore storage errors
  }
}

const RETENTION_LABELS: Record<ChatRetention, string> = {
  off: 'Keep forever',
  on_close: 'Clear on close',
  '1d': 'After 1 day',
  '7d': 'After 7 days',
  '30d': 'After 30 days',
};

function retentionMaxAgeMs(retention: ChatRetention): number | null {
  switch (retention) {
    case '1d':
      return 24 * 60 * 60 * 1000;
    case '7d':
      return 7 * 24 * 60 * 60 * 1000;
    case '30d':
      return 30 * 24 * 60 * 60 * 1000;
    default:
      return null;
  }
}

function loadRetention(): ChatRetention {
  try {
    const raw = localStorage.getItem(RETENTION_KEY);
    if (raw === 'off' || raw === 'on_close' || raw === '1d' || raw === '7d' || raw === '30d') {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'off';
}

function loadSavedConversations(retention: ChatRetention): SavedConversation[] {
  if (retention === 'on_close') return [];
  try {
    const raw = localStorage.getItem(SAVED_CHATS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const maxAge = retentionMaxAgeMs(retention);
    const now = Date.now();
    return parsed.filter(
      (c): c is SavedConversation =>
        Boolean(c && typeof c.id === 'string' && typeof c.title === 'string' && Array.isArray(c.messages)) &&
        (maxAge == null || now - (c.savedAt ?? now) <= maxAge)
    );
  } catch {
    return [];
  }
}

function persistSavedConversations(list: SavedConversation[]) {
  try {
    // Store compact copy (track keys + query/text only) to protect the ~5 MB localStorage quota.
    localStorage.setItem(SAVED_CHATS_KEY, JSON.stringify(list.slice(0, 25)));
  } catch {
    // ignore quota errors
  }
}

function createMessageId(): string {
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function shuffleArray<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export const ChatView: React.FC = () => {
  const {
    tracks,
    currentTrack,
    chatBrainMode,
    localAiConfig,
    setActiveTab,
    playTrack,
    addTracksToQueue,
    playNextTracks,
    createPlaylist,
    addTracksToPlaylist,
    pause,
    resume,
    togglePlay,
    nextTrack,
    previousTrack,
    startSleepTimer,
    saveQueueSnapshot,
    undoQueueSnapshot,
  } = usePlayerStore(
    useShallow((s) => ({
      tracks: s.tracks,
      currentTrack: s.currentTrack,
      chatBrainMode: s.chatBrainMode,
      localAiConfig: s.localAiConfig,
      setActiveTab: s.setActiveTab,
      playTrack: s.playTrack,
      addTracksToQueue: s.addTracksToQueue,
      playNextTracks: s.playNextTracks,
      createPlaylist: s.createPlaylist,
      addTracksToPlaylist: s.addTracksToPlaylist,
      pause: s.pause,
      resume: s.resume,
      togglePlay: s.togglePlay,
      nextTrack: s.nextTrack,
      previousTrack: s.previousTrack,
      startSleepTimer: s.startSleepTimer,
      saveQueueSnapshot: s.saveQueueSnapshot,
      undoQueueSnapshot: s.undoQueueSnapshot,
    }))
  );

  // Kept strictly in memory (NOT persisted to localStorage) to protect the ~5 MB quota.
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [requeryingId, setRequeryingId] = useState<string | null>(null);
  const [lastBrainUsed, setLastBrainUsed] = useState<string>('rules');
  const [lastFallbackReason, setLastFallbackReason] = useState<string | null>(null);
  const [snackbar, setSnackbar] = useState<SnackbarState>({
    open: false,
    message: '',
    canUndo: false,
  });

  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [savePlaylistName, setSavePlaylistName] = useState('');
  const [pendingPlaylistTracks, setPendingPlaylistTracks] = useState<Track[]>([]);
  const [pendingPlaylistTurnId, setPendingPlaylistTurnId] = useState<string | null>(null);

  // Add-filter popover state
  const [addFilterAnchor, setAddFilterAnchor] = useState<HTMLElement | null>(null);
  const [addFilterMsgId, setAddFilterMsgId] = useState<string | null>(null);
  const [addFilterField, setAddFilterField] = useState<AddFilterField>('genres');
  const [addFilterCustomValue, setAddFilterCustomValue] = useState('');

  // Per-turn tactile button feedback states
  const [playingTurnIds, setPlayingTurnIds] = useState<Record<string, boolean>>({});
  const [shuffledTurnIds, setShuffledTurnIds] = useState<Record<string, boolean>>({});
  const [queuedTurnIds, setQueuedTurnIds] = useState<Record<string, boolean>>({});
  const [savedTurnIds, setSavedTurnIds] = useState<Record<string, boolean>>({});
  const [isCurrentPinned, setIsCurrentPinned] = useState(false);
  const feedbackTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  useEffect(() => {
    const timers = feedbackTimersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, []);

  const flashTurnState = useCallback(
    (setter: React.Dispatch<React.SetStateAction<Record<string, boolean>>>, id: string) => {
      setter((prev) => ({ ...prev, [id]: true }));
      const timer = setTimeout(() => {
        setter((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, 1800);
      feedbackTimersRef.current.push(timer);
    },
    []
  );

  // Saved/pinned conversations & auto-delete retention
  const [retention, setRetention] = useState<ChatRetention>(() => loadRetention());
  const [savedChats, setSavedChats] = useState<SavedConversation[]>(() =>
    loadSavedConversations(loadRetention())
  );
  const [historyAnchor, setHistoryAnchor] = useState<HTMLElement | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, isLoading]);

  useEffect(() => {
    try {
      localStorage.setItem(RETENTION_KEY, retention);
    } catch {
      // ignore
    }
    if (retention === 'on_close') {
      try {
        localStorage.removeItem(SAVED_CHATS_KEY);
      } catch {
        // ignore
      }
    } else {
      const pruned = loadSavedConversations(retention);
      setSavedChats(pruned);
      persistSavedConversations(pruned);
    }
  }, [retention]);

  const handleSaveCurrentConversation = useCallback(() => {
    if (messages.length === 0) return;
    const firstUser = messages.find((m) => m.role === 'user')?.text ?? 'Chat DJ session';
    const title = firstUser.length > 42 ? `${firstUser.slice(0, 42)}…` : firstUser;
    const entry: SavedConversation = {
      id: `chat-${Date.now()}`,
      title,
      savedAt: Date.now(),
      messages,
    };
    setSavedChats((prev) => {
      const next = [entry, ...prev].slice(0, 25);
      persistSavedConversations(next);
      return next;
    });
    setIsCurrentPinned(true);
    showToast(`Pinned "${title}"`);
  }, [messages]);

  const handleDeleteSavedConversation = useCallback((id: string) => {
    setSavedChats((prev) => {
      const next = prev.filter((c) => c.id !== id);
      persistSavedConversations(next);
      return next;
    });
  }, []);

  const handleDeleteTurn = useCallback((assistantMsgId: string) => {
    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === assistantMsgId);
      if (idx < 0) return prev;
      const dropStart = idx > 0 && prev[idx - 1].role === 'user' ? idx - 1 : idx;
      return [...prev.slice(0, dropStart), ...prev.slice(idx + 1)];
    });
  }, []);

  const showToast = useCallback((message: string, canUndo = false) => {
    setSnackbar({ open: true, message, canUndo });
  }, []);

  const handlePlayMatches = useCallback(
    (matches: DjTrackMatch[], startTrack?: Track, turnId?: string) => {
      const resolved = mapMatchesToTracks(matches, tracks);
      if (resolved.length === 0) {
        showToast('No matching tracks are currently loaded in the library.');
        return;
      }
      saveQueueSnapshot();
      const shouldShuffle = !startTrack && usePlayerStore.getState().shuffleEnabled && resolved.length > 1;
      const list = shouldShuffle ? shuffleArray(resolved) : resolved;
      const first = startTrack ?? list[0];
      playTrack(first, list);
      if (turnId) flashTurnState(shouldShuffle ? setShuffledTurnIds : setPlayingTurnIds, turnId);
      showToast(
        `${shouldShuffle ? 'Playing shuffled' : 'Playing'} ${list.length} ${list.length === 1 ? 'track' : 'tracks'} from Ray`,
        true
      );
    },
    [tracks, saveQueueSnapshot, playTrack, showToast, flashTurnState]
  );

  const handleShufflePlayMatches = useCallback(
    async (matches: DjTrackMatch[], query?: DjQuery, totalMatched?: number, turnId?: string) => {
      let sourceMatches = matches;
      if (query && totalMatched != null && totalMatched > matches.length) {
        try {
          const fullResult = await invoke<DjQueryResult>('dj_requery', {
            query: { ...query, limit: totalMatched },
          });
          if (Array.isArray(fullResult?.tracks) && fullResult.tracks.length > matches.length) {
            sourceMatches = fullResult.tracks;
          }
        } catch {
          // Fall back to visible matches
        }
      }
      const resolved = mapMatchesToTracks(sourceMatches, tracks);
      if (resolved.length === 0) {
        showToast('No matching tracks are currently loaded in the library.');
        return;
      }
      saveQueueSnapshot();
      const shuffled = shuffleArray(resolved);
      playTrack(shuffled[0], shuffled);
      if (turnId) flashTurnState(setShuffledTurnIds, turnId);
      showToast(`Playing ${shuffled.length} tracks shuffled`, true);
    },
    [tracks, saveQueueSnapshot, playTrack, showToast, flashTurnState]
  );

  const handleQueueMatches = useCallback(
    (matches: DjTrackMatch[], turnId?: string) => {
      const resolved = mapMatchesToTracks(matches, tracks);
      if (resolved.length === 0) {
        showToast('No matching tracks are currently loaded in the library.');
        return;
      }
      const shouldShuffle = usePlayerStore.getState().shuffleEnabled && resolved.length > 1;
      const list = shouldShuffle ? shuffleArray(resolved) : resolved;
      addTracksToQueue(list);
      if (turnId) flashTurnState(setQueuedTurnIds, turnId);
      showToast(
        `Added ${list.length} ${shouldShuffle ? 'shuffled ' : ''}${list.length === 1 ? 'track' : 'tracks'} to queue`
      );
    },
    [tracks, addTracksToQueue, showToast, flashTurnState]
  );

  const createAndPopulatePlaylist = useCallback(
    (name: string, trackList: Track[]) => {
      const trimmed = name.trim();
      if (!trimmed || trackList.length === 0) return;
      createPlaylist(trimmed);
      const updated = usePlayerStore.getState().playlists;
      const created = updated[updated.length - 1];
      if (created) {
        addTracksToPlaylist(
          created.id,
          trackList.map((t) => t.id)
        );
      }
      showToast(
        `Saved "${trimmed}" (${trackList.length} ${trackList.length === 1 ? 'track' : 'tracks'})`
      );
    },
    [createPlaylist, addTracksToPlaylist, showToast]
  );

  const openSavePlaylistDialog = useCallback(
    async (matches: DjTrackMatch[], query?: DjQuery, totalMatched?: number, turnId?: string) => {
      let sourceMatches = matches;
      if (query && totalMatched != null && totalMatched > matches.length) {
        try {
          const fullResult = await invoke<DjQueryResult>('dj_requery', {
            query: { ...query, limit: totalMatched },
          });
          if (Array.isArray(fullResult?.tracks) && fullResult.tracks.length > matches.length) {
            sourceMatches = fullResult.tracks;
          }
        } catch {
          // Fall back to visible matches
        }
      }
      const resolved = mapMatchesToTracks(sourceMatches, tracks);
      if (resolved.length === 0) {
        showToast('No matching tracks to save.');
        return;
      }
      setPendingPlaylistTracks(resolved);
      setPendingPlaylistTurnId(turnId ?? null);
      setSavePlaylistName(`DJ Mix · ${new Date().toLocaleDateString()}`);
      setSaveDialogOpen(true);
    },
    [tracks, showToast]
  );

  const executeReturnedAction = useCallback(
    (action: DjAction, matches: DjTrackMatch[]) => {
      switch (action.type) {
        case 'play_now':
          if (matches.length > 0) handlePlayMatches(matches);
          break;
        case 'queue_next': {
          const resolved = mapMatchesToTracks(matches, tracks);
          if (resolved.length > 0) {
            playNextTracks(resolved);
            showToast(`Queued ${resolved.length} ${resolved.length === 1 ? 'track' : 'tracks'} up next`);
          }
          break;
        }
        case 'add_to_queue':
          if (matches.length > 0) handleQueueMatches(matches);
          break;
        case 'create_playlist': {
          const resolved = mapMatchesToTracks(matches, tracks);
          if (resolved.length > 0) {
            createAndPopulatePlaylist(action.name, resolved);
          }
          break;
        }
        case 'set_sleep_timer':
          startSleepTimer('time', action.minutes);
          showToast(`Sleep timer set for ${action.minutes}m`);
          break;
        case 'playback_control': {
          const cmd = action.cmd.toLowerCase();
          if (cmd === 'pause' || cmd === 'stop') pause();
          else if (cmd === 'resume' || cmd === 'play') resume();
          else if (cmd === 'toggle') togglePlay();
          else if (cmd === 'next' || cmd === 'skip') nextTrack(true);
          else if (cmd === 'previous' || cmd === 'prev') previousTrack();
          break;
        }
        case 'query_only':
        default:
          break;
      }
    },
    [
      tracks,
      handlePlayMatches,
      handleQueueMatches,
      playNextTracks,
      createAndPopulatePlaylist,
      startSleepTimer,
      pause,
      resume,
      togglePlay,
      nextTrack,
      previousTrack,
      showToast,
    ]
  );

  const getPreviousQuery = useCallback((): DjQuery | null => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'assistant' && m.query) {
        return m.query;
      }
    }
    return null;
  }, [messages]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || isLoading) return;

      const userMsg: ChatMessage = {
        id: createMessageId(),
        role: 'user',
        text,
        timestamp: Date.now(),
      };
      const prevQuery = getPreviousQuery();
      const activeTrackKey = currentTrack ? computeTrackKey(currentTrack) : null;

      setMessages((prev) => [...prev, userMsg]);
      setInputValue('');
      setIsLoading(true);

      try {
        const res = await invoke<DjChatTurnResponse>('dj_chat_turn', {
          message: text,
          previousQuery: prevQuery,
          activeTrackKey,
          brainMode: chatBrainMode,
          localAiConfig,
        });

        setLastBrainUsed(res.brain_used);
        setLastFallbackReason(res.fallback_reason ?? null);
        recordMissedTermsIfEnabled(text, res.unrecognized_terms ?? [], res.brain_used);

        const assistantMsg: ChatMessage = {
          id: createMessageId(),
          role: 'assistant',
          text: formatActionSummary(res.action, res.result.total_matched),
          timestamp: Date.now(),
          query: res.query,
          action: res.action,
          result: res.result,
          brainUsed: res.brain_used,
          fallbackReason: res.fallback_reason ?? null,
          unrecognizedTerms: res.unrecognized_terms,
          usedFallbackChips: res.used_fallback_chips,
        };
        setMessages((prev) => [...prev, assistantMsg]);
        executeReturnedAction(res.action, res.result.tracks);
      } catch (err) {
        const errMsg = typeof err === 'string' ? err : err instanceof Error ? err.message : 'Failed to run Chat DJ.';
        setMessages((prev) => [
          ...prev,
          {
            id: createMessageId(),
            role: 'assistant',
            text: 'Could not process that request.',
            timestamp: Date.now(),
            error: errMsg,
          },
        ]);
      } finally {
        setIsLoading(false);
      }
    },
    [
      isLoading,
      getPreviousQuery,
      currentTrack,
      chatBrainMode,
      localAiConfig,
      executeReturnedAction,
    ]
  );

  const runRequeryForMessage = useCallback(
    async (msgId: string, nextQuery: DjQuery) => {
      setRequeryingId(msgId);
      setSavedTurnIds((prev) => {
        if (!prev[msgId]) return prev;
        const copy = { ...prev };
        delete copy[msgId];
        return copy;
      });
      try {
        const nextResult = await invoke<DjQueryResult>('dj_requery', { query: nextQuery });
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  query: nextResult.applied_query,
                  result: nextResult,
                  text: formatActionSummary({ type: 'query_only' }, nextResult.total_matched),
                }
              : m
          )
        );
      } catch (err) {
        const errMsg = typeof err === 'string' ? err : 'Requery failed.';
        showToast(errMsg);
      } finally {
        setRequeryingId(null);
      }
    },
    [showToast]
  );

  const handleRemoveChip = useCallback(
    async (msgId: string, currentQuery: DjQuery, chip: DjFilterChip) => {
      const nextQuery = removeFilterChip(currentQuery, chip);
      await runRequeryForMessage(msgId, nextQuery);
    },
    [runRequeryForMessage]
  );

  const handleAddFilterValue = useCallback(
    async (msgId: string, field: AddFilterField, rawValue: string) => {
      const value = rawValue.trim().toLowerCase();
      if (!value) return;
      const targetMsg = messages.find((m) => m.id === msgId);
      if (!targetMsg?.query) return;
      const existing = targetMsg.query[field] ?? [];
      if (existing.includes(value)) {
        setAddFilterAnchor(null);
        setAddFilterCustomValue('');
        return;
      }
      const nextQuery: DjQuery = {
        ...targetMsg.query,
        [field]: [...existing, value],
      };
      setAddFilterAnchor(null);
      setAddFilterCustomValue('');
      await runRequeryForMessage(msgId, nextQuery);
    },
    [messages, runRequeryForMessage]
  );

  const handleUndoQueue = () => {
    const restored = undoQueueSnapshot();
    setSnackbar({ open: false, message: '', canUndo: false });
    if (restored) {
      showToast('Queue restored');
    }
  };

  const activeBrainLabel = formatBrainLabel(chatBrainMode, lastBrainUsed);
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;

  return (
    <Box
      sx={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 1.5,
        pb: 1.5,
        maxWidth: '980px',
        width: '100%',
        mx: 'auto',
      }}
    >
      {/* Header */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          px: 2,
          py: 1.25,
          borderRadius: '16px',
          bgcolor: 'rgba(24, 24, 27, 0.55)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          backdropFilter: 'blur(18px)',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
          <Box
            sx={{
              width: 34,
              height: 34,
              borderRadius: '10px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, transparent)',
              color: 'var(--color-stop-1, #818cf8)',
              border: '1px solid color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
            }}
          >
            <Sparkles size={18} />
          </Box>
          <Typography variant="subtitle1" sx={{ fontWeight: 700, fontSize: '15px', lineHeight: 1.2 }}>
            Ray
          </Typography>
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <Tooltip
            title={
              lastFallbackReason
                ? lastFallbackReason
                : `Active brain mode: ${chatBrainMode} (handled by ${lastBrainUsed})`
            }
          >
            <Chip
              size="small"
              icon={lastFallbackReason ? <Info size={13} /> : <Sparkles size={13} />}
              label={activeBrainLabel}
              sx={{
                fontSize: '11px',
                fontWeight: 600,
                bgcolor: lastFallbackReason
                  ? 'rgba(245, 158, 11, 0.16)'
                  : 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, rgba(255,255,255,0.06))',
                color: lastFallbackReason ? '#fcd34d' : '#e4e4e7',
                border: '1px solid',
                borderColor: lastFallbackReason
                  ? 'rgba(245, 158, 11, 0.35)'
                  : 'rgba(255, 255, 255, 0.12)',
              }}
            />
          </Tooltip>
          <Tooltip title="Ray settings">
            <IconButton
              size="small"
              onClick={() => {
                try {
                  sessionStorage.setItem('prism_settings_initial_category', 'chat');
                } catch {
                  // ignore
                }
                setActiveTab('settings');
              }}
              sx={{
                color: '#a1a1aa',
                '&:hover': { color: '#ffffff', bgcolor: 'rgba(255,255,255,0.08)' },
              }}
            >
              <Settings size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip title="Saved chats & auto-delete">
            <IconButton
              size="small"
              onClick={(e) => setHistoryAnchor(e.currentTarget)}
              sx={{
                color: '#a1a1aa',
                '&:hover': { color: '#ffffff', bgcolor: 'rgba(255,255,255,0.08)' },
              }}
            >
              <History size={16} />
            </IconButton>
          </Tooltip>
          {messages.length > 0 && (
            <>
              <Tooltip title={isCurrentPinned ? 'Conversation pinned' : 'Pin / save conversation'}>
                <IconButton
                  size="small"
                  onClick={handleSaveCurrentConversation}
                  sx={{
                    color: isCurrentPinned ? 'var(--color-stop-1, #818cf8)' : '#a1a1aa',
                    bgcolor: isCurrentPinned
                      ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)'
                      : 'transparent',
                    '&:hover': {
                      color: '#ffffff',
                      bgcolor: isCurrentPinned
                        ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, transparent)'
                        : 'rgba(255,255,255,0.08)',
                    },
                  }}
                >
                  {isCurrentPinned ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
                </IconButton>
              </Tooltip>
              <Tooltip title="Clear conversation">
                <IconButton
                  size="small"
                  onClick={() => {
                    setMessages([]);
                    setLastFallbackReason(null);
                    setIsCurrentPinned(false);
                    setSavedTurnIds({});
                    setQueuedTurnIds({});
                    setPlayingTurnIds({});
                    showToast('Cleared conversation');
                    setTimeout(() => inputRef.current?.focus(), 0);
                  }}
                  sx={{
                    color: '#a1a1aa',
                    '&:hover': { color: '#f87171', bgcolor: 'rgba(239,68,68,0.12)' },
                  }}
                >
                  <Trash2 size={16} />
                </IconButton>
              </Tooltip>
            </>
          )}
        </Box>
      </Box>

      {/* Saved Chats & Auto-Delete Menu */}
      <Menu
        anchorEl={historyAnchor}
        open={Boolean(historyAnchor)}
        onClose={() => setHistoryAnchor(null)}
        slotProps={{
          paper: {
            sx: {
              bgcolor: '#18181b',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: '14px',
              minWidth: 260,
              maxWidth: 320,
              mt: 0.75,
            },
          },
        }}
      >
        <Box sx={{ px: 2, py: 0.75 }}>
          <Typography variant="caption" sx={{ color: '#a1a1aa', fontWeight: 700, fontSize: '10.5px', textTransform: 'uppercase' }}>
            Auto-delete saved chats
          </Typography>
        </Box>
        {(['off', 'on_close', '1d', '7d', '30d'] as ChatRetention[]).map((opt) => (
          <MenuItem
            key={opt}
            selected={retention === opt}
            onClick={() => setRetention(opt)}
            sx={{ fontSize: '12.5px', py: 0.6 }}
          >
            {RETENTION_LABELS[opt]}
          </MenuItem>
        ))}
        <Divider sx={{ borderColor: 'rgba(255,255,255,0.08)', my: 0.5 }} />
        <Box sx={{ px: 2, py: 0.5 }}>
          <Typography variant="caption" sx={{ color: '#a1a1aa', fontWeight: 700, fontSize: '10.5px', textTransform: 'uppercase' }}>
            Saved ({savedChats.length})
          </Typography>
        </Box>
        {savedChats.length === 0 ? (
          <Box sx={{ px: 2, py: 1 }}>
            <Typography variant="caption" sx={{ color: '#71717a', fontSize: '12px' }}>
              No saved chats yet.
            </Typography>
          </Box>
        ) : (
          savedChats.map((chat) => (
            <MenuItem
              key={chat.id}
              onClick={() => {
                setMessages(chat.messages);
                setHistoryAnchor(null);
              }}
              sx={{
                fontSize: '12.5px',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 1,
              }}
            >
              <Typography noWrap sx={{ fontSize: '12.5px', flex: 1 }}>
                {chat.title}
              </Typography>
              <IconButton
                size="small"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeleteSavedConversation(chat.id);
                }}
                sx={{ color: '#71717a', '&:hover': { color: '#f87171' }, p: 0.25 }}
              >
                <Trash2 size={13} />
              </IconButton>
            </MenuItem>
          ))
        )}
      </Menu>

      {/* Scrollable Conversation Area */}
      <Box
        className="custom-scrollbar"
        onClick={() => {
          if (messages.length === 0) inputRef.current?.focus();
        }}
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 1.5,
          pr: 0.5,
        }}
      >
        {messages.length === 0 ? (
          <Box
            sx={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              gap: 2.5,
              px: 2,
              py: 6,
            }}
          >
            <Box
              sx={{
                width: 48,
                height: 48,
                borderRadius: '14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                color: 'var(--color-stop-1, #818cf8)',
                border: '1px solid color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, transparent)',
              }}
            >
              <Sparkles size={24} />
            </Box>
            <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '20px' }}>
              Ask Ray, your Prism Music curator
            </Typography>

            {/* Centered Landing Input Box */}
            <Box
              component="form"
              autoComplete="off"
              onSubmit={(e: React.FormEvent) => {
                e.preventDefault();
                sendMessage(inputValue);
              }}
              sx={{
                width: '100%',
                maxWidth: 640,
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                px: 1.75,
                py: 0.9,
                borderRadius: '18px',
                bgcolor: 'rgba(24, 24, 27, 0.78)',
                border: '1px solid rgba(255, 255, 255, 0.14)',
                backdropFilter: 'blur(20px)',
                boxShadow: '0 10px 30px rgba(0,0,0,0.28)',
              }}
            >
              <TextField
                inputRef={inputRef}
                autoFocus
                fullWidth
                size="small"
                variant="standard"
                autoComplete="off"
                placeholder="Ask Ray for a vibe, playlist, or queue…"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                disabled={isLoading}
                slotProps={{
                  htmlInput: {
                    autoComplete: 'off',
                    'data-lpignore': 'true',
                    'data-form-type': 'other',
                    spellCheck: false,
                  },
                  input: {
                    disableUnderline: true,
                    sx: {
                      fontSize: '14px',
                      color: '#ffffff',
                      px: 0.75,
                      py: 0.5,
                      '& input:-webkit-autofill': {
                        WebkitBoxShadow: '0 0 0 100px #18181b inset',
                        WebkitTextFillColor: '#ffffff',
                      },
                    },
                  },
                }}
              />
              <IconButton
                type="submit"
                disabled={isLoading || !inputValue.trim()}
                sx={{
                  bgcolor: inputValue.trim() ? 'var(--color-stop-1, #6366f1)' : 'rgba(255,255,255,0.06)',
                  color: inputValue.trim() ? '#ffffff' : '#71717a',
                  borderRadius: '12px',
                  width: 36,
                  height: 36,
                  '&:hover': {
                    bgcolor: inputValue.trim()
                      ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 85%, #ffffff)'
                      : 'rgba(255,255,255,0.1)',
                  },
                }}
              >
                <Send size={16} />
              </IconButton>
            </Box>

            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, justifyContent: 'center', maxWidth: 640 }}>
              {STARTER_PROMPTS.map((prompt) => (
                <Chip
                  key={prompt}
                  label={prompt}
                  clickable
                  onClick={() => sendMessage(prompt)}
                  sx={{
                    fontSize: '12px',
                    fontWeight: 500,
                    bgcolor: 'rgba(255, 255, 255, 0.06)',
                    color: '#e4e4e7',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    '&:hover': {
                      bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, transparent)',
                      borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 45%, transparent)',
                    },
                  }}
                />
              ))}
            </Box>
          </Box>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <Box key={msg.id} sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <Box
                    sx={{
                      maxWidth: '75%',
                      px: 2,
                      py: 1.1,
                      borderRadius: '16px 16px 4px 16px',
                      bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, rgba(24,24,27,0.85))',
                      border: '1px solid color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, rgba(255,255,255,0.08))',
                    }}
                  >
                    <Typography variant="body2" sx={{ fontSize: '13.5px', color: '#ffffff' }}>
                      {msg.text}
                    </Typography>
                  </Box>
                </Box>
              );
            }

            const chips = msg.query ? getFilterChips(msg.query) : [];
            const matches = msg.result?.tracks ?? [];
            const relaxed = msg.result?.relaxed_filters ?? [];
            const fallbackNotes = msg.result?.fallback_notes ?? [];
            const unrecognized = msg.unrecognizedTerms ?? [];
            const fallbackChips = msg.usedFallbackChips ?? [];
            const isLatest = msg.id === lastAssistantId;
            const suggestions =
              isLatest && msg.query ? buildFollowUpSuggestions(msg.query, msg.result?.total_matched ?? 0) : [];
            const isRequerying = requeryingId === msg.id;

            return (
              <Box
                key={msg.id}
                sx={{
                  p: 2,
                  borderRadius: '16px',
                  bgcolor: 'rgba(24, 24, 27, 0.62)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  backdropFilter: 'blur(18px)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 1.25,
                }}
              >
                {/* Assistant Header Row */}
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <Typography variant="body2" sx={{ fontWeight: 600, fontSize: '13.5px', color: '#ffffff' }}>
                      {msg.text}
                    </Typography>
                    {matches.length > 0 && (
                      <Typography variant="caption" sx={{ color: 'text.secondary', fontSize: '11.5px' }}>
                        ({formatTotalDuration(matches)})
                      </Typography>
                    )}
                    {isRequerying && <CircularProgress size={14} sx={{ color: 'var(--color-stop-1, #818cf8)' }} />}
                  </Box>

                  {msg.brainUsed && (
                    <Tooltip title={msg.fallbackReason ?? `Handled by ${msg.brainUsed}`}>
                      <Chip
                        size="small"
                        label={formatBrainLabel(chatBrainMode, msg.brainUsed)}
                        sx={{
                          height: 22,
                          fontSize: '10.5px',
                          fontWeight: 600,
                          bgcolor: 'rgba(255,255,255,0.06)',
                          color: '#a1a1aa',
                          border: '1px solid rgba(255,255,255,0.08)',
                        }}
                      />
                    </Tooltip>
                  )}
                </Box>

                {msg.error && (
                  <Typography variant="caption" sx={{ color: '#fca5a5', fontSize: '12px' }}>
                    {msg.error}
                  </Typography>
                )}

                {/* Removable Filter Chips + AND/OR Match Toggles + Add Filter */}
                {msg.query && (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75 }}>
                    {chips.map((chip) => (
                      <Chip
                        key={chip.id}
                        size="small"
                        label={chip.label}
                        deleteIcon={<X size={12} />}
                        onDelete={() => handleRemoveChip(msg.id, msg.query!, chip)}
                        disabled={isRequerying}
                        sx={{
                          height: 24,
                          fontSize: '11.5px',
                          fontWeight: 500,
                          bgcolor: chip.excluded
                            ? 'rgba(239, 68, 68, 0.14)'
                            : 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, rgba(255,255,255,0.06))',
                          color: chip.excluded ? '#fca5a5' : '#e4e4e7',
                          border: '1px solid',
                          borderColor: chip.excluded
                            ? 'rgba(239, 68, 68, 0.3)'
                            : 'rgba(255, 255, 255, 0.12)',
                          '& .MuiChip-deleteIcon': {
                            color: chip.excluded ? '#fca5a5' : '#a1a1aa',
                            '&:hover': { color: '#ffffff' },
                          },
                        }}
                      />
                    ))}
                    {msg.query.genres.length > 1 && (
                      <Tooltip
                        title={
                          (msg.query.genre_match_all ?? true)
                            ? 'Matching all genres — click to match any'
                            : 'Matching any genre — click to match all'
                        }
                      >
                        <Chip
                          size="small"
                          clickable
                          disabled={isRequerying}
                          label={(msg.query.genre_match_all ?? true) ? 'Genres: All' : 'Genres: Any'}
                          onClick={() =>
                            void runRequeryForMessage(msg.id, {
                              ...msg.query!,
                              genre_match_all: !(msg.query!.genre_match_all ?? true),
                            })
                          }
                          sx={{
                            height: 24,
                            fontSize: '11px',
                            fontWeight: 600,
                            bgcolor: 'rgba(255,255,255,0.06)',
                            color: '#d4d4d8',
                            border: '1px solid rgba(255,255,255,0.16)',
                            '&:hover': {
                              bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                              color: '#ffffff',
                            },
                          }}
                        />
                      </Tooltip>
                    )}
                    {msg.query.languages.length > 1 && (
                      <Tooltip
                        title={
                          (msg.query.lang_match_all ?? false)
                            ? 'Matching all languages — click to match any'
                            : 'Matching any language — click to match all'
                        }
                      >
                        <Chip
                          size="small"
                          clickable
                          disabled={isRequerying}
                          label={(msg.query.lang_match_all ?? false) ? 'Lang: All' : 'Lang: Any'}
                          onClick={() =>
                            void runRequeryForMessage(msg.id, {
                              ...msg.query!,
                              lang_match_all: !(msg.query!.lang_match_all ?? false),
                            })
                          }
                          sx={{
                            height: 24,
                            fontSize: '11px',
                            fontWeight: 600,
                            bgcolor: 'rgba(255,255,255,0.06)',
                            color: '#d4d4d8',
                            border: '1px solid rgba(255,255,255,0.16)',
                            '&:hover': {
                              bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                              color: '#ffffff',
                            },
                          }}
                        />
                      </Tooltip>
                    )}
                    {msg.query.moods.length > 1 && (
                      <Tooltip
                        title={
                          (msg.query.mood_match_all ?? false)
                            ? 'Matching all moods — click to match any'
                            : 'Matching any mood — click to match all'
                        }
                      >
                        <Chip
                          size="small"
                          clickable
                          disabled={isRequerying}
                          label={(msg.query.mood_match_all ?? false) ? 'Moods: All' : 'Moods: Any'}
                          onClick={() =>
                            void runRequeryForMessage(msg.id, {
                              ...msg.query!,
                              mood_match_all: !(msg.query!.mood_match_all ?? false),
                            })
                          }
                          sx={{
                            height: 24,
                            fontSize: '11px',
                            fontWeight: 600,
                            bgcolor: 'rgba(255,255,255,0.06)',
                            color: '#d4d4d8',
                            border: '1px solid rgba(255,255,255,0.16)',
                            '&:hover': {
                              bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                              color: '#ffffff',
                            },
                          }}
                        />
                      </Tooltip>
                    )}
                    <Chip
                      size="small"
                      clickable
                      disabled={isRequerying}
                      icon={<Plus size={12} />}
                      label="Filter"
                      onClick={(e) => {
                        setAddFilterMsgId(msg.id);
                        setAddFilterAnchor(e.currentTarget);
                      }}
                      sx={{
                        height: 24,
                        fontSize: '11px',
                        fontWeight: 600,
                        bgcolor: 'transparent',
                        color: '#a1a1aa',
                        border: '1px dashed rgba(255,255,255,0.2)',
                        '&:hover': {
                          color: '#ffffff',
                          borderStyle: 'solid',
                          bgcolor: 'rgba(255,255,255,0.06)',
                        },
                      }}
                    />
                  </Box>
                )}

                {/* Honest Notes: Unrecognized, Relaxed, Fallbacks */}
                {(unrecognized.length > 0 ||
                  relaxed.length > 0 ||
                  fallbackNotes.length > 0 ||
                  fallbackChips.length > 0 ||
                  msg.fallbackReason) && (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                    {msg.fallbackReason && (
                      <Chip
                        size="small"
                        icon={<Info size={12} />}
                        label={msg.fallbackReason}
                        sx={{
                          height: 22,
                          fontSize: '11px',
                          bgcolor: 'rgba(245, 158, 11, 0.14)',
                          color: '#fcd34d',
                          border: '1px solid rgba(245, 158, 11, 0.28)',
                        }}
                      />
                    )}
                    {unrecognized.map((term) => (
                      <Chip
                        key={`unrec:${term}`}
                        size="small"
                        icon={<AlertTriangle size={12} />}
                        label={`Unrecognized: "${term}"`}
                        sx={{
                          height: 22,
                          fontSize: '11px',
                          bgcolor: 'rgba(245, 158, 11, 0.12)',
                          color: '#fcd34d',
                          border: '1px solid rgba(245, 158, 11, 0.25)',
                        }}
                      />
                    ))}
                    {relaxed.map((rf) => (
                      <Chip
                        key={`relax:${rf}`}
                        size="small"
                        icon={<Info size={12} />}
                        label={`Relaxed: ${rf}`}
                        sx={{
                          height: 22,
                          fontSize: '11px',
                          bgcolor: 'rgba(56, 189, 248, 0.12)',
                          color: '#7dd3fc',
                          border: '1px solid rgba(56, 189, 248, 0.25)',
                        }}
                      />
                    ))}
                    {fallbackChips.map((fc) => (
                      <Chip
                        key={`fbchip:${fc}`}
                        size="small"
                        icon={<Info size={12} />}
                        label={fc}
                        sx={{
                          height: 22,
                          fontSize: '11px',
                          bgcolor: 'rgba(168, 85, 247, 0.14)',
                          color: '#d8b4fe',
                          border: '1px solid rgba(168, 85, 247, 0.28)',
                        }}
                      />
                    ))}
                    {fallbackNotes.map((note) => (
                      <Chip
                        key={`fbnote:${note}`}
                        size="small"
                        icon={<Info size={12} />}
                        label={note}
                        sx={{
                          height: 22,
                          fontSize: '11px',
                          bgcolor: 'rgba(255, 255, 255, 0.06)',
                          color: '#d4d4d8',
                          border: '1px solid rgba(255, 255, 255, 0.12)',
                        }}
                      />
                    ))}
                  </Box>
                )}

                {/* Track Result List */}
                {matches.length > 0 && (
                  <Box
                    className="custom-scrollbar"
                    sx={{
                      maxHeight: 300,
                      overflowY: 'auto',
                      borderRadius: '12px',
                      border: '1px solid rgba(255, 255, 255, 0.06)',
                      bgcolor: 'rgba(9, 9, 11, 0.45)',
                      scrollbarWidth: 'thin',
                      scrollbarColor:
                        'color-mix(in srgb, var(--color-stop-1, #6366f1) 55%, rgba(255,255,255,0.28)) transparent',
                      '&::-webkit-scrollbar': {
                        width: 6,
                      },
                      '&::-webkit-scrollbar-track': {
                        background: 'transparent',
                      },
                      '&::-webkit-scrollbar-thumb': {
                        background:
                          'color-mix(in srgb, var(--color-stop-1, #6366f1) 55%, rgba(255,255,255,0.28))',
                        borderRadius: '9999px',
                      },
                      '&::-webkit-scrollbar-thumb:hover': {
                        background: 'var(--color-stop-1, #6366f1)',
                        boxShadow: '0 0 8px var(--color-stop-1, #6366f1)',
                      },
                    }}
                  >
                    {matches.map((match, idx) => (
                      <Box
                        key={`${match.track_key}-${idx}`}
                        onClick={() => {
                          const resolved = mapMatchesToTracks([match], tracks);
                          handlePlayMatches(matches, resolved[0], msg.id);
                        }}
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 1.25,
                          px: 1.5,
                          py: 0.9,
                          cursor: 'pointer',
                          borderBottom:
                            idx < matches.length - 1 ? '1px solid rgba(255, 255, 255, 0.04)' : 'none',
                          transition: 'background-color 0.12s ease',
                          '&:hover': { bgcolor: 'rgba(255, 255, 255, 0.06)' },
                        }}
                      >
                        <Typography
                          variant="caption"
                          sx={{
                            fontSize: '11px',
                            fontFamily: 'monospace',
                            color: '#71717a',
                            minWidth: 26,
                            textAlign: 'right',
                            flexShrink: 0,
                          }}
                        >
                          {idx + 1}
                        </Typography>
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Typography
                            variant="body2"
                            noWrap
                            sx={{ fontSize: '13px', fontWeight: 500, color: '#ffffff' }}
                          >
                            {match.title}
                          </Typography>
                          <Typography
                            variant="caption"
                            noWrap
                            sx={{ fontSize: '11.5px', color: 'text.secondary', display: 'block' }}
                          >
                            {match.artist}
                            {match.album ? ` · ${match.album}` : ''}
                          </Typography>
                        </Box>

                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.6, flexShrink: 0 }}>
                          {match.bpm != null && (
                            <Box
                              sx={{
                                px: 0.7,
                                py: 0.15,
                                borderRadius: '6px',
                                fontSize: '10px',
                                fontFamily: 'monospace',
                                bgcolor: 'rgba(255,255,255,0.06)',
                                color: '#d4d4d8',
                              }}
                            >
                              {match.bpm} BPM
                            </Box>
                          )}
                          {match.key_sig && (
                            <Box
                              sx={{
                                px: 0.7,
                                py: 0.15,
                                borderRadius: '6px',
                                fontSize: '10px',
                                fontFamily: 'monospace',
                                bgcolor: 'rgba(255,255,255,0.06)',
                                color: '#d4d4d8',
                              }}
                            >
                              {match.key_sig}
                            </Box>
                          )}
                          {match.integrated_lufs != null && (
                            <Box
                              sx={{
                                px: 0.7,
                                py: 0.15,
                                borderRadius: '6px',
                                fontSize: '10px',
                                fontFamily: 'monospace',
                                bgcolor: 'rgba(255,255,255,0.06)',
                                color: '#a1a1aa',
                              }}
                            >
                              {match.integrated_lufs.toFixed(1)} LUFS
                            </Box>
                          )}
                          <Typography
                            variant="caption"
                            sx={{
                              fontSize: '11px',
                              fontFamily: 'monospace',
                              color: '#71717a',
                              minWidth: 34,
                              textAlign: 'right',
                            }}
                          >
                            {formatDuration(match.duration_secs)}
                          </Typography>
                        </Box>
                      </Box>
                    ))}
                    {msg.query && (msg.result?.total_matched ?? 0) > matches.length && (
                      <Box
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 1,
                          py: 1,
                          borderTop: '1px solid rgba(255, 255, 255, 0.06)',
                          bgcolor: 'rgba(255, 255, 255, 0.02)',
                        }}
                      >
                        <Typography variant="caption" sx={{ color: '#a1a1aa', fontSize: '11.5px' }}>
                          Showing {matches.length} of {msg.result!.total_matched}
                        </Typography>
                        <Button
                          size="small"
                          disabled={isRequerying}
                          onClick={() =>
                            void runRequeryForMessage(msg.id, {
                              ...msg.query!,
                              limit: msg.result!.total_matched,
                            })
                          }
                          sx={{
                            textTransform: 'none',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            py: 0.15,
                            px: 1,
                            minWidth: 0,
                            color: 'var(--color-stop-1, #818cf8)',
                            '&:hover': {
                              bgcolor:
                                'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                            },
                          }}
                        >
                          Show all {msg.result!.total_matched}
                        </Button>
                      </Box>
                    )}
                  </Box>
                )}

                {/* Action Buttons */}
                {matches.length > 0 && (() => {
                  const isTurnPlaying = Boolean(playingTurnIds[msg.id]);
                  const isTurnShuffled = Boolean(shuffledTurnIds[msg.id]);
                  const isTurnQueued = Boolean(queuedTurnIds[msg.id]);
                  const isTurnSaved = Boolean(savedTurnIds[msg.id]);
                  return (
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                      <Button
                        size="small"
                        variant="contained"
                        startIcon={isTurnPlaying ? <Check size={14} /> : <Play size={14} />}
                        onClick={() => handlePlayMatches(matches, undefined, msg.id)}
                        sx={{
                          textTransform: 'none',
                          borderRadius: '10px',
                          fontSize: '12px',
                          fontWeight: 600,
                          bgcolor: isTurnPlaying ? '#10b981' : 'var(--color-stop-1, #6366f1)',
                          transition: 'background-color 150ms ease, transform 120ms ease',
                          '&:active': { transform: 'scale(0.97)' },
                          '&:hover': {
                            bgcolor: isTurnPlaying
                              ? '#059669'
                              : 'color-mix(in srgb, var(--color-stop-1, #6366f1) 85%, #ffffff)',
                          },
                        }}
                      >
                        {isTurnPlaying ? 'Playing' : 'Play'}
                      </Button>
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={isTurnShuffled ? <Check size={14} /> : <Shuffle size={14} />}
                        onClick={() =>
                          void handleShufflePlayMatches(
                            matches,
                            msg.query,
                            msg.result?.total_matched,
                            msg.id
                          )
                        }
                        sx={{
                          textTransform: 'none',
                          borderRadius: '10px',
                          fontSize: '12px',
                          fontWeight: 600,
                          color: isTurnShuffled ? '#6ee7b7' : '#e4e4e7',
                          borderColor: isTurnShuffled
                            ? 'rgba(16,185,129,0.55)'
                            : 'rgba(255,255,255,0.16)',
                          bgcolor: isTurnShuffled ? 'rgba(16,185,129,0.14)' : 'transparent',
                          transition: 'background-color 150ms ease, border-color 150ms ease, transform 120ms ease',
                          '&:active': { transform: 'scale(0.97)' },
                          '&:hover': {
                            borderColor: isTurnShuffled
                              ? 'rgba(16,185,129,0.75)'
                              : 'rgba(255,255,255,0.32)',
                            bgcolor: isTurnShuffled
                              ? 'rgba(16,185,129,0.2)'
                              : 'rgba(255,255,255,0.06)',
                          },
                        }}
                      >
                        {isTurnShuffled ? 'Shuffled' : 'Shuffle'}
                      </Button>
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={isTurnQueued ? <Check size={14} /> : <ListPlus size={14} />}
                        onClick={() => handleQueueMatches(matches, msg.id)}
                        sx={{
                          textTransform: 'none',
                          borderRadius: '10px',
                          fontSize: '12px',
                          fontWeight: 600,
                          color: isTurnQueued ? '#6ee7b7' : '#e4e4e7',
                          borderColor: isTurnQueued
                            ? 'rgba(16,185,129,0.55)'
                            : 'rgba(255,255,255,0.16)',
                          bgcolor: isTurnQueued ? 'rgba(16,185,129,0.14)' : 'transparent',
                          transition: 'background-color 150ms ease, border-color 150ms ease, transform 120ms ease',
                          '&:active': { transform: 'scale(0.97)' },
                          '&:hover': {
                            borderColor: isTurnQueued
                              ? 'rgba(16,185,129,0.75)'
                              : 'rgba(255,255,255,0.32)',
                            bgcolor: isTurnQueued
                              ? 'rgba(16,185,129,0.2)'
                              : 'rgba(255,255,255,0.06)',
                          },
                        }}
                      >
                        {isTurnQueued ? 'Queued' : 'Queue'}
                      </Button>
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={
                          isTurnSaved ? <CheckCircle2 size={14} /> : <FolderPlus size={14} />
                        }
                        onClick={() =>
                          void openSavePlaylistDialog(
                            matches,
                            msg.query,
                            msg.result?.total_matched,
                            msg.id
                          )
                        }
                        sx={{
                          textTransform: 'none',
                          borderRadius: '10px',
                          fontSize: '12px',
                          fontWeight: 600,
                          color: isTurnSaved ? '#6ee7b7' : '#e4e4e7',
                          borderColor: isTurnSaved
                            ? 'rgba(16,185,129,0.55)'
                            : 'rgba(255,255,255,0.16)',
                          bgcolor: isTurnSaved ? 'rgba(16,185,129,0.16)' : 'transparent',
                          transition: 'background-color 150ms ease, border-color 150ms ease, transform 120ms ease',
                          '&:active': { transform: 'scale(0.97)' },
                          '&:hover': {
                            borderColor: isTurnSaved
                              ? 'rgba(16,185,129,0.75)'
                              : 'rgba(255,255,255,0.32)',
                            bgcolor: isTurnSaved
                              ? 'rgba(16,185,129,0.22)'
                              : 'rgba(255,255,255,0.06)',
                          },
                        }}
                      >
                        {isTurnSaved
                          ? 'Saved'
                          : (msg.result?.total_matched ?? 0) > matches.length
                          ? `Save all (${msg.result!.total_matched})`
                          : 'Save as playlist'}
                      </Button>
                      <Tooltip title="Delete this turn">
                        <IconButton
                          size="small"
                          onClick={() => handleDeleteTurn(msg.id)}
                          sx={{
                            ml: 'auto',
                            color: '#71717a',
                            '&:hover': { color: '#f87171', bgcolor: 'rgba(239,68,68,0.1)' },
                          }}
                        >
                          <Trash2 size={14} />
                        </IconButton>
                      </Tooltip>
                    </Box>
                  );
                })()}

                {/* Quick Follow-Up Suggestions */}
                {suggestions.length > 0 && (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, pt: 0.25 }}>
                    {suggestions.map((suggestion) => (
                      <Chip
                        key={suggestion}
                        size="small"
                        label={suggestion}
                        clickable
                        onClick={() => sendMessage(suggestion)}
                        sx={{
                          height: 24,
                          fontSize: '11.5px',
                          bgcolor: 'rgba(255, 255, 255, 0.05)',
                          color: '#d4d4d8',
                          border: '1px dashed rgba(255, 255, 255, 0.16)',
                          '&:hover': {
                            bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                            borderStyle: 'solid',
                            color: '#ffffff',
                          },
                        }}
                      />
                    ))}
                  </Box>
                )}
              </Box>
            );
          })
        )}

        {isLoading && (
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1.25,
              px: 2,
              py: 1.25,
              borderRadius: '14px',
              bgcolor: 'rgba(24, 24, 27, 0.5)',
              border: '1px solid rgba(255, 255, 255, 0.06)',
              width: 'fit-content',
            }}
          >
            <CircularProgress size={16} sx={{ color: 'var(--color-stop-1, #818cf8)' }} />
            <Typography variant="body2" sx={{ fontSize: '12.5px', color: 'text.secondary' }}>
              Curating tracks...
            </Typography>
          </Box>
        )}

        <div ref={scrollEndRef} />
      </Box>

      {/* Input Bar (moves to bottom once conversation starts) */}
      {messages.length > 0 && (
        <Box
          component="form"
          autoComplete="off"
          onSubmit={(e: React.FormEvent) => {
            e.preventDefault();
            sendMessage(inputValue);
          }}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 1.5,
            py: 0.75,
            borderRadius: '16px',
            bgcolor: 'rgba(24, 24, 27, 0.72)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            backdropFilter: 'blur(20px)',
          }}
        >
          <TextField
            inputRef={inputRef}
            fullWidth
            size="small"
            variant="standard"
            autoComplete="off"
            placeholder="Ask Ray for a vibe, playlist, or queue…"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            disabled={isLoading}
            slotProps={{
              htmlInput: {
                autoComplete: 'off',
                'data-lpignore': 'true',
                'data-form-type': 'other',
                spellCheck: false,
              },
              input: {
                disableUnderline: true,
                sx: {
                  fontSize: '13.5px',
                  color: '#ffffff',
                  px: 0.75,
                  py: 0.5,
                  '& input:-webkit-autofill': {
                    WebkitBoxShadow: '0 0 0 100px #18181b inset',
                    WebkitTextFillColor: '#ffffff',
                  },
                },
              },
            }}
          />
          <IconButton
            type="submit"
            disabled={isLoading || !inputValue.trim()}
            sx={{
              bgcolor: inputValue.trim() ? 'var(--color-stop-1, #6366f1)' : 'rgba(255,255,255,0.06)',
              color: inputValue.trim() ? '#ffffff' : '#71717a',
              borderRadius: '12px',
              width: 36,
              height: 36,
              '&:hover': {
                bgcolor: inputValue.trim()
                  ? 'color-mix(in srgb, var(--color-stop-1, #6366f1) 85%, #ffffff)'
                  : 'rgba(255,255,255,0.1)',
              },
            }}
          >
            <Send size={16} />
          </IconButton>
        </Box>
      )}

      {/* Add Filter Popover */}
      <Popover
        open={Boolean(addFilterAnchor && addFilterMsgId)}
        anchorEl={addFilterAnchor}
        onClose={() => {
          setAddFilterAnchor(null);
          setAddFilterCustomValue('');
        }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{
          paper: {
            sx: {
              bgcolor: '#18181b',
              border: '1px solid rgba(255,255,255,0.14)',
              borderRadius: '14px',
              p: 1.75,
              width: 310,
              mt: 0.75,
            },
          },
        }}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
          <Typography variant="caption" sx={{ color: '#e4e4e7', fontWeight: 700, fontSize: '12px' }}>
            Add filter
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            {(Object.keys(ADD_FILTER_LABELS) as AddFilterField[]).map((field) => (
              <Chip
                key={field}
                size="small"
                clickable
                label={ADD_FILTER_LABELS[field]}
                onClick={() => setAddFilterField(field)}
                sx={{
                  height: 22,
                  fontSize: '11px',
                  fontWeight: addFilterField === field ? 700 : 500,
                  bgcolor:
                    addFilterField === field
                      ? 'var(--color-stop-1, #6366f1)'
                      : 'rgba(255,255,255,0.06)',
                  color: addFilterField === field ? '#ffffff' : '#d4d4d8',
                }}
              />
            ))}
          </Box>
          <TextField
            size="small"
            fullWidth
            autoComplete="off"
            placeholder={`Custom ${ADD_FILTER_LABELS[addFilterField].toLowerCase()}…`}
            value={addFilterCustomValue}
            onChange={(e) => setAddFilterCustomValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && addFilterMsgId && addFilterCustomValue.trim()) {
                e.preventDefault();
                void handleAddFilterValue(addFilterMsgId, addFilterField, addFilterCustomValue);
              }
            }}
            sx={{
              '& .MuiOutlinedInput-root': {
                color: '#f4f4f5',
                fontSize: '12px',
                borderRadius: '10px',
                bgcolor: 'rgba(255,255,255,0.04)',
                '& fieldset': { borderColor: 'rgba(255,255,255,0.14)' },
                '&.Mui-focused fieldset': { borderColor: 'var(--color-stop-1, #6366f1)' },
              },
            }}
          />
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.6 }}>
            {ADD_FILTER_PRESETS[addFilterField].map((preset) => (
              <Chip
                key={preset}
                size="small"
                clickable
                label={preset}
                onClick={() => {
                  if (addFilterMsgId) {
                    void handleAddFilterValue(addFilterMsgId, addFilterField, preset);
                  }
                }}
                sx={{
                  height: 22,
                  fontSize: '11px',
                  bgcolor: 'rgba(255,255,255,0.06)',
                  color: '#e4e4e7',
                  border: '1px solid rgba(255,255,255,0.1)',
                  '&:hover': {
                    bgcolor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 45%, transparent)',
                  },
                }}
              />
            ))}
          </Box>
        </Box>
      </Popover>

      {/* Queue Undo Snackbar */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={() => setSnackbar((s) => ({ ...s, open: false }))}
        message={snackbar.message}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        action={
          snackbar.canUndo ? (
            <Button
              size="small"
              startIcon={<RotateCcw size={13} />}
              onClick={handleUndoQueue}
              sx={{
                color: 'var(--color-stop-1, #818cf8)',
                fontWeight: 700,
                textTransform: 'none',
              }}
            >
              Undo
            </Button>
          ) : undefined
        }
        slotProps={{
          content: {
            sx: {
              bgcolor: 'rgba(24, 24, 27, 0.96)',
              color: '#ffffff',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              borderRadius: '12px',
              backdropFilter: 'blur(20px)',
            },
          },
        }}
      />

      {/* Save Playlist Dialog */}
      <Dialog
        open={saveDialogOpen}
        onClose={() => setSaveDialogOpen(false)}
        slotProps={{
          paper: {
            sx: {
              bgcolor: '#18181b',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: '16px',
              minWidth: 360,
            },
          },
        }}
      >
        <DialogTitle sx={{ fontSize: '16px', fontWeight: 700 }}>Save as playlist</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="Playlist name"
            value={savePlaylistName}
            onChange={(e) => setSavePlaylistName(e.target.value)}
            sx={{ mt: 1 }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && savePlaylistName.trim()) {
                createAndPopulatePlaylist(savePlaylistName, pendingPlaylistTracks);
                if (pendingPlaylistTurnId) {
                  setSavedTurnIds((prev) => ({ ...prev, [pendingPlaylistTurnId]: true }));
                }
                setSaveDialogOpen(false);
              }
            }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button
            onClick={() => setSaveDialogOpen(false)}
            sx={{ color: '#a1a1aa', textTransform: 'none' }}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={!savePlaylistName.trim()}
            onClick={() => {
              createAndPopulatePlaylist(savePlaylistName, pendingPlaylistTracks);
              if (pendingPlaylistTurnId) {
                setSavedTurnIds((prev) => ({ ...prev, [pendingPlaylistTurnId]: true }));
              }
              setSaveDialogOpen(false);
            }}
            sx={{
              textTransform: 'none',
              borderRadius: '10px',
              bgcolor: 'var(--color-stop-1, #6366f1)',
            }}
          >
            Save ({pendingPlaylistTracks.length})
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};
