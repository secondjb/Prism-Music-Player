import React, { useState, useRef, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useShallow } from 'zustand/react/shallow';
import {
  Button,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  INPUT_FOCUS_WITHIN_CLASS,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  TextField,
  Toast,
  Tooltip,
} from '../ui';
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
  const [openFilterMsgId, setOpenFilterMsgId] = useState<string | null>(null);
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
        setOpenFilterMsgId(null);
        setAddFilterCustomValue('');
        return;
      }
      const nextQuery: DjQuery = {
        ...targetMsg.query,
        [field]: [...existing, value],
      };
      setOpenFilterMsgId(null);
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
    <div className="flex-1 min-h-0 flex flex-col gap-3 pb-3 max-w-[980px] w-full mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 rounded-2xl bg-white/[0.03] border border-white/[0.07] backdrop-blur-xl">
        <div className="flex items-center gap-2.5">
          <div
            className="w-[34px] h-[34px] rounded-[10px] flex items-center justify-center border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 24%, transparent)',
              color: 'var(--color-stop-1, #818cf8)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
            }}
          >
            <Sparkles size={18} />
          </div>
          <span className="font-bold text-[15px] leading-[1.2] text-white">Ray</span>
        </div>

        <div className="flex items-center gap-1.5">
          <Tooltip
            title={
              lastFallbackReason
                ? lastFallbackReason
                : `Active brain mode: ${chatBrainMode} (handled by ${lastBrainUsed})`
            }
          >
            <Chip
              size="sm"
              icon={lastFallbackReason ? <Info size={13} /> : <Sparkles size={13} />}
              label={activeBrainLabel}
              className={
                lastFallbackReason
                  ? 'text-[11px] font-semibold bg-amber-500/16 text-amber-300 border-amber-500/35'
                  : 'text-[11px] font-semibold bg-accent/18 text-zinc-200 border-white/12'
              }
            />
          </Tooltip>
          <Tooltip title="Ray settings">
            <IconButton
              size="sm"
              onClick={() => {
                try {
                  sessionStorage.setItem('prism_settings_initial_category', 'chat');
                } catch {
                  // ignore
                }
                setActiveTab('settings');
              }}
              className="text-zinc-400 hover:text-white hover:bg-white/8"
            >
              <Settings size={16} />
            </IconButton>
          </Tooltip>

          {/* Saved Chats & Auto-Delete Menu */}
          <DropdownMenu>
            <Tooltip title="Saved chats & auto-delete">
              <DropdownMenuTrigger
                render={
                  <IconButton size="sm" className="text-zinc-400 hover:text-white hover:bg-white/8">
                    <History size={16} />
                  </IconButton>
                }
              />
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-[260px] max-w-[320px] bg-[#121218]/92 backdrop-blur-xl border border-white/[0.1] rounded-2xl shadow-2xl">
              <div className="px-3 py-1.5">
                <span className="text-zinc-400 font-bold text-[10.5px] uppercase tracking-wider">
                  Auto-delete saved chats
                </span>
              </div>
              {(['off', 'on_close', '1d', '7d', '30d'] as ChatRetention[]).map((opt) => (
                <DropdownMenuItem
                  key={opt}
                  closeOnClick={false}
                  onClick={() => setRetention(opt)}
                  className={
                    retention === opt
                      ? 'text-[12.5px] py-1.5 bg-accent/20 text-white font-semibold'
                      : 'text-[12.5px] py-1.5'
                  }
                >
                  {RETENTION_LABELS[opt]}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <div className="px-3 py-1">
                <span className="text-zinc-400 font-bold text-[10.5px] uppercase tracking-wider">
                  Saved ({savedChats.length})
                </span>
              </div>
              {savedChats.length === 0 ? (
                <div className="px-3 py-2">
                  <span className="text-zinc-500 text-xs">No saved chats yet.</span>
                </div>
              ) : (
                savedChats.map((chat) => (
                  <DropdownMenuItem
                    key={chat.id}
                    onClick={() => setMessages(chat.messages)}
                    className="text-[12.5px] flex justify-between gap-2"
                  >
                    <span className="text-[12.5px] flex-1 truncate">{chat.title}</span>
                    <IconButton
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteSavedConversation(chat.id);
                      }}
                      className="text-zinc-500 hover:text-red-400 p-0.5 h-6 w-6"
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {messages.length > 0 && (
            <>
              <Tooltip title={isCurrentPinned ? 'Conversation pinned' : 'Pin / save conversation'}>
                <IconButton
                  size="sm"
                  onClick={handleSaveCurrentConversation}
                  className={
                    isCurrentPinned
                      ? 'text-accent bg-accent/18 hover:text-white hover:bg-accent/28'
                      : 'text-zinc-400 hover:text-white hover:bg-white/8'
                  }
                >
                  {isCurrentPinned ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
                </IconButton>
              </Tooltip>
              <Tooltip title="Clear conversation">
                <IconButton
                  size="sm"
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
                  className="text-zinc-400 hover:text-red-400 hover:bg-red-500/12"
                >
                  <Trash2 size={16} />
                </IconButton>
              </Tooltip>
            </>
          )}
        </div>
      </div>

      {/* Scrollable Conversation Area */}
      <div
        className="custom-scrollbar flex-1 min-h-0 overflow-y-auto flex flex-col gap-3 pr-1"
        onClick={() => {
          if (messages.length === 0) inputRef.current?.focus();
        }}
      >
        {messages.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-5 px-4 py-12">
            <div
              className="w-12 h-12 rounded-[14px] flex items-center justify-center border"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                color: 'var(--color-stop-1, #818cf8)',
                borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 30%, transparent)',
              }}
            >
              <Sparkles size={24} />
            </div>
            <h2 className="font-bold text-xl text-white">Ask Ray, your Prism Music curator</h2>

            {/* Centered Landing Input Box */}
            <form
              autoComplete="off"
              onSubmit={(e: React.FormEvent) => {
                e.preventDefault();
                sendMessage(inputValue);
              }}
              className={`w-full max-w-[640px] flex items-center gap-2 px-3.5 py-2 rounded-[18px] bg-white/[0.04] border border-white/[0.1] backdrop-blur-xl shadow-[0_10px_30px_rgba(0,0,0,0.22)] hover:bg-white/[0.06] transition-colors ${INPUT_FOCUS_WITHIN_CLASS}`}
            >
              <input
                ref={inputRef}
                autoFocus
                type="text"
                autoComplete="off"
                data-lpignore="true"
                data-form-type="other"
                spellCheck={false}
                placeholder="Ask Ray for a vibe, playlist, or queue…"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                disabled={isLoading}
                className="prism-input-bare w-full bg-transparent border-0 shadow-none ring-0 text-sm text-white placeholder:text-zinc-500 px-1.5 py-1 focus:outline-none focus:ring-0 focus:border-0 disabled:opacity-50"
              />
              <IconButton
                type="submit"
                disabled={isLoading || !inputValue.trim()}
                className={
                  inputValue.trim()
                    ? 'bg-accent text-white rounded-xl w-9 h-9 hover:brightness-110'
                    : 'bg-white/6 text-zinc-500 rounded-xl w-9 h-9 hover:bg-white/10'
                }
              >
                <Send size={16} />
              </IconButton>
            </form>

            <div className="flex flex-wrap gap-2 justify-center max-w-[640px]">
              {STARTER_PROMPTS.map((prompt) => (
                <Chip
                  key={prompt}
                  label={prompt}
                  onClick={() => sendMessage(prompt)}
                  className="text-xs font-medium bg-white/6 text-zinc-200 border-white/10 hover:bg-accent/24 hover:border-accent/45"
                />
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div
                    className="max-w-[75%] px-4 py-2 rounded-[16px_16px_4px_16px] border"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--color-stop-1, #6366f1) 28%, rgba(24,24,27,0.85))',
                      borderColor:
                        'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, rgba(255,255,255,0.08))',
                    }}
                  >
                    <p className="text-[13.5px] text-white">{msg.text}</p>
                  </div>
                </div>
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
              <div
                key={msg.id}
                className="p-4 rounded-2xl bg-white/[0.03] border border-white/[0.07] backdrop-blur-xl flex flex-col gap-2.5"
              >
                {/* Assistant Header Row */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-[13.5px] text-white">{msg.text}</span>
                    {matches.length > 0 && (
                      <span className="text-zinc-400 text-[11.5px]">
                        ({formatTotalDuration(matches)})
                      </span>
                    )}
                    {isRequerying && <Spinner size={14} className="text-accent" />}
                  </div>

                  {msg.brainUsed && (
                    <Tooltip title={msg.fallbackReason ?? `Handled by ${msg.brainUsed}`}>
                      <Chip
                        size="xs"
                        label={formatBrainLabel(chatBrainMode, msg.brainUsed)}
                        className="h-[22px] text-[10.5px] font-semibold bg-white/6 text-zinc-400 border-white/8"
                      />
                    </Tooltip>
                  )}
                </div>

                {msg.error && <span className="text-red-300 text-xs">{msg.error}</span>}

                {/* Removable Filter Chips + AND/OR Match Toggles + Add Filter */}
                {msg.query && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {chips.map((chip) => (
                      <Chip
                        key={chip.id}
                        size="sm"
                        label={chip.label}
                        variant={chip.excluded ? 'danger' : 'accent'}
                        onDelete={
                          isRequerying ? undefined : () => handleRemoveChip(msg.id, msg.query!, chip)
                        }
                        className={`h-6 text-[11.5px] font-medium ${isRequerying ? 'opacity-50 pointer-events-none' : ''}`}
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
                          size="sm"
                          label={(msg.query.genre_match_all ?? true) ? 'Genres: All' : 'Genres: Any'}
                          onClick={
                            isRequerying
                              ? undefined
                              : () =>
                                  void runRequeryForMessage(msg.id, {
                                    ...msg.query!,
                                    genre_match_all: !(msg.query!.genre_match_all ?? true),
                                  })
                          }
                          className={`h-6 text-[11px] font-semibold bg-white/6 text-zinc-300 border-white/16 hover:bg-accent/20 hover:text-white ${isRequerying ? 'opacity-50 pointer-events-none' : ''}`}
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
                          size="sm"
                          label={(msg.query.lang_match_all ?? false) ? 'Lang: All' : 'Lang: Any'}
                          onClick={
                            isRequerying
                              ? undefined
                              : () =>
                                  void runRequeryForMessage(msg.id, {
                                    ...msg.query!,
                                    lang_match_all: !(msg.query!.lang_match_all ?? false),
                                  })
                          }
                          className={`h-6 text-[11px] font-semibold bg-white/6 text-zinc-300 border-white/16 hover:bg-accent/20 hover:text-white ${isRequerying ? 'opacity-50 pointer-events-none' : ''}`}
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
                          size="sm"
                          label={(msg.query.mood_match_all ?? false) ? 'Moods: All' : 'Moods: Any'}
                          onClick={
                            isRequerying
                              ? undefined
                              : () =>
                                  void runRequeryForMessage(msg.id, {
                                    ...msg.query!,
                                    mood_match_all: !(msg.query!.mood_match_all ?? false),
                                  })
                          }
                          className={`h-6 text-[11px] font-semibold bg-white/6 text-zinc-300 border-white/16 hover:bg-accent/20 hover:text-white ${isRequerying ? 'opacity-50 pointer-events-none' : ''}`}
                        />
                      </Tooltip>
                    )}

                    <Popover
                      open={openFilterMsgId === msg.id}
                      onOpenChange={(nextOpen) => {
                        if (nextOpen) {
                          setOpenFilterMsgId(msg.id);
                        } else {
                          setOpenFilterMsgId(null);
                          setAddFilterCustomValue('');
                        }
                      }}
                    >
                      <PopoverTrigger
                        render={
                          <button
                            type="button"
                            disabled={isRequerying}
                            className="inline-flex items-center gap-1 h-6 px-2.5 rounded-full text-[11px] font-semibold bg-transparent text-zinc-400 border border-dashed border-white/20 hover:text-white hover:border-solid hover:bg-white/6 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <Plus size={12} />
                            <span>Filter</span>
                          </button>
                        }
                      />
                      <PopoverContent align="start" className="w-[310px] p-3.5 bg-[#121218]/92 backdrop-blur-xl border border-white/[0.1] rounded-2xl shadow-2xl">
                        <div className="flex flex-col gap-2.5">
                          <span className="text-zinc-200 font-bold text-xs">Add filter</span>
                          <div className="flex flex-wrap gap-1">
                            {(Object.keys(ADD_FILTER_LABELS) as AddFilterField[]).map((field) => (
                              <Chip
                                key={field}
                                size="xs"
                                label={ADD_FILTER_LABELS[field]}
                                onClick={() => setAddFilterField(field)}
                                className={
                                  addFilterField === field
                                    ? 'h-[22px] text-[11px] font-bold bg-accent text-white border-transparent'
                                    : 'h-[22px] text-[11px] font-medium bg-white/6 text-zinc-300 border-transparent'
                                }
                              />
                            ))}
                          </div>
                          <TextField
                            fullWidth
                            autoComplete="off"
                            placeholder={`Custom ${ADD_FILTER_LABELS[addFilterField].toLowerCase()}…`}
                            value={addFilterCustomValue}
                            onChange={(e) => setAddFilterCustomValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && addFilterCustomValue.trim()) {
                                e.preventDefault();
                                void handleAddFilterValue(msg.id, addFilterField, addFilterCustomValue);
                              }
                            }}
                          />
                          <div className="flex flex-wrap gap-1.5">
                            {ADD_FILTER_PRESETS[addFilterField].map((preset) => (
                              <Chip
                                key={preset}
                                size="xs"
                                label={preset}
                                onClick={() => {
                                  void handleAddFilterValue(msg.id, addFilterField, preset);
                                }}
                                className="h-[22px] text-[11px] bg-white/6 text-zinc-200 border-white/10 hover:bg-accent/24 hover:border-accent/45"
                              />
                            ))}
                          </div>
                        </div>
                      </PopoverContent>
                    </Popover>
                  </div>
                )}

                {/* Honest Notes: Unrecognized, Relaxed, Fallbacks */}
                {(unrecognized.length > 0 ||
                  relaxed.length > 0 ||
                  fallbackNotes.length > 0 ||
                  fallbackChips.length > 0 ||
                  msg.fallbackReason) && (
                  <div className="flex flex-wrap gap-1.5">
                    {msg.fallbackReason && (
                      <Chip
                        size="xs"
                        icon={<Info size={12} />}
                        label={msg.fallbackReason}
                        className="h-[22px] text-[11px] bg-amber-500/14 text-amber-300 border-amber-500/28"
                      />
                    )}
                    {unrecognized.map((term) => (
                      <Chip
                        key={`unrec:${term}`}
                        size="xs"
                        icon={<AlertTriangle size={12} />}
                        label={`Unrecognized: "${term}"`}
                        className="h-[22px] text-[11px] bg-amber-500/12 text-amber-300 border-amber-500/25"
                      />
                    ))}
                    {relaxed.map((rf) => (
                      <Chip
                        key={`relax:${rf}`}
                        size="xs"
                        icon={<Info size={12} />}
                        label={`Relaxed: ${rf}`}
                        className="h-[22px] text-[11px] bg-sky-400/12 text-sky-300 border-sky-400/25"
                      />
                    ))}
                    {fallbackChips.map((fc) => (
                      <Chip
                        key={`fbchip:${fc}`}
                        size="xs"
                        icon={<Info size={12} />}
                        label={fc}
                        className="h-[22px] text-[11px] bg-accent/15 text-accent border-accent/30"
                      />
                    ))}
                    {fallbackNotes.map((note) => (
                      <Chip
                        key={`fbnote:${note}`}
                        size="xs"
                        icon={<Info size={12} />}
                        label={note}
                        className="h-[22px] text-[11px] bg-white/6 text-zinc-300 border-white/12"
                      />
                    ))}
                  </div>
                )}

                {/* Track Result List */}
                {matches.length > 0 && (
                  <div className="custom-scrollbar max-h-[300px] overflow-y-auto rounded-xl border border-white/[0.07] bg-white/[0.02]">
                    {matches.map((match, idx) => (
                      <div
                        key={`${match.track_key}-${idx}`}
                        onClick={() => {
                          const resolved = mapMatchesToTracks([match], tracks);
                          handlePlayMatches(matches, resolved[0], msg.id);
                        }}
                        className={`flex items-center justify-between gap-2.5 px-3 py-1.5 cursor-pointer transition-colors hover:bg-white/[0.06] ${
                          idx < matches.length - 1 ? 'border-b border-white/[0.05]' : ''
                        }`}
                      >
                        <span className="text-[11px] font-mono text-zinc-500 min-w-[26px] text-right shrink-0">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-white truncate">
                            {match.title}
                          </div>
                          <div className="text-[11.5px] text-zinc-400 truncate">
                            {match.artist}
                            {match.album ? ` · ${match.album}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {match.bpm != null && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono bg-white/6 text-zinc-300">
                              {match.bpm} BPM
                            </span>
                          )}
                          {match.key_sig && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono bg-white/6 text-zinc-300">
                              {match.key_sig}
                            </span>
                          )}
                          {match.integrated_lufs != null && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono bg-white/6 text-zinc-400">
                              {match.integrated_lufs.toFixed(1)} LUFS
                            </span>
                          )}
                          <span className="text-[11px] font-mono text-zinc-500 min-w-[34px] text-right">
                            {formatDuration(match.duration_secs)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {msg.query && (msg.result?.total_matched ?? 0) > matches.length && (
                      <div className="flex items-center justify-center gap-2 py-2 border-t border-white/6 bg-white/[0.02]">
                        <span className="text-zinc-400 text-[11.5px]">
                          Showing {matches.length} of {msg.result!.total_matched}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isRequerying}
                          onClick={() =>
                            void runRequeryForMessage(msg.id, {
                              ...msg.query!,
                              limit: msg.result!.total_matched,
                            })
                          }
                          className="text-[11.5px] font-semibold py-0.5 px-2 h-auto text-accent hover:bg-accent/18"
                        >
                          Show all {msg.result!.total_matched}
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {/* Action Buttons */}
                {matches.length > 0 && (() => {
                  const isTurnPlaying = Boolean(playingTurnIds[msg.id]);
                  const isTurnShuffled = Boolean(shuffledTurnIds[msg.id]);
                  const isTurnQueued = Boolean(queuedTurnIds[msg.id]);
                  const isTurnSaved = Boolean(savedTurnIds[msg.id]);
                  return (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="primary"
                        startIcon={isTurnPlaying ? <Check size={14} /> : <Play size={14} />}
                        onClick={() => handlePlayMatches(matches, undefined, msg.id)}
                        className={`rounded-[10px] text-xs font-semibold active:scale-[0.97] ${
                          isTurnPlaying ? 'bg-emerald-500 hover:bg-emerald-600' : ''
                        }`}
                      >
                        {isTurnPlaying ? 'Playing' : 'Play'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        startIcon={isTurnShuffled ? <Check size={14} /> : <Shuffle size={14} />}
                        onClick={() =>
                          void handleShufflePlayMatches(
                            matches,
                            msg.query,
                            msg.result?.total_matched,
                            msg.id
                          )
                        }
                        className={`rounded-[10px] text-xs font-semibold active:scale-[0.97] ${
                          isTurnShuffled
                            ? 'text-emerald-300 border-emerald-500/55 bg-emerald-500/14 hover:border-emerald-500/75 hover:bg-emerald-500/20'
                            : 'text-zinc-200 border-white/16 hover:border-white/32 hover:bg-white/6'
                        }`}
                      >
                        {isTurnShuffled ? 'Shuffled' : 'Shuffle'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        startIcon={isTurnQueued ? <Check size={14} /> : <ListPlus size={14} />}
                        onClick={() => handleQueueMatches(matches, msg.id)}
                        className={`rounded-[10px] text-xs font-semibold active:scale-[0.97] ${
                          isTurnQueued
                            ? 'text-emerald-300 border-emerald-500/55 bg-emerald-500/14 hover:border-emerald-500/75 hover:bg-emerald-500/20'
                            : 'text-zinc-200 border-white/16 hover:border-white/32 hover:bg-white/6'
                        }`}
                      >
                        {isTurnQueued ? 'Queued' : 'Queue'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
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
                        className={`rounded-[10px] text-xs font-semibold active:scale-[0.97] ${
                          isTurnSaved
                            ? 'text-emerald-300 border-emerald-500/55 bg-emerald-500/16 hover:border-emerald-500/75 hover:bg-emerald-500/22'
                            : 'text-zinc-200 border-white/16 hover:border-white/32 hover:bg-white/6'
                        }`}
                      >
                        {isTurnSaved
                          ? 'Saved'
                          : (msg.result?.total_matched ?? 0) > matches.length
                          ? `Save all (${msg.result!.total_matched})`
                          : 'Save as playlist'}
                      </Button>
                      <Tooltip title="Delete this turn">
                        <IconButton
                          size="sm"
                          onClick={() => handleDeleteTurn(msg.id)}
                          className="ml-auto text-zinc-500 hover:text-red-400 hover:bg-red-500/10"
                        >
                          <Trash2 size={14} />
                        </IconButton>
                      </Tooltip>
                    </div>
                  );
                })()}

                {/* Quick Follow-Up Suggestions */}
                {suggestions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {suggestions.map((suggestion) => (
                      <Chip
                        key={suggestion}
                        size="sm"
                        label={suggestion}
                        onClick={() => sendMessage(suggestion)}
                        className="h-6 text-[11.5px] bg-white/5 text-zinc-300 border-dashed border-white/16 hover:bg-accent/20 hover:border-solid hover:text-white"
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}

        {isLoading && (
          <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-[14px] bg-white/[0.03] border border-white/[0.07] backdrop-blur-xl w-fit">
            <Spinner size={16} className="text-accent" />
            <span className="text-[12.5px] text-zinc-400">Curating tracks...</span>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Input Bar (moves to bottom once conversation starts) */}
      {messages.length > 0 && (
        <form
          autoComplete="off"
          onSubmit={(e: React.FormEvent) => {
            e.preventDefault();
            sendMessage(inputValue);
          }}
          className={`flex items-center gap-2 px-3 py-1.5 rounded-2xl bg-white/[0.04] border border-white/[0.1] backdrop-blur-xl hover:bg-white/[0.06] transition-colors ${INPUT_FOCUS_WITHIN_CLASS}`}
        >
          <input
            ref={inputRef}
            type="text"
            autoComplete="off"
            data-lpignore="true"
            data-form-type="other"
            spellCheck={false}
            placeholder="Ask Ray for a vibe, playlist, or queue…"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            disabled={isLoading}
            className="prism-input-bare w-full bg-transparent border-0 shadow-none ring-0 text-[13.5px] text-white placeholder:text-zinc-500 px-1.5 py-1 focus:outline-none focus:ring-0 focus:border-0 disabled:opacity-50"
          />
          <IconButton
            type="submit"
            disabled={isLoading || !inputValue.trim()}
            className={
              inputValue.trim()
                ? 'bg-accent text-white rounded-xl w-9 h-9 hover:brightness-110'
                : 'bg-white/6 text-zinc-500 rounded-xl w-9 h-9 hover:bg-white/10'
            }
          >
            <Send size={16} />
          </IconButton>
        </form>
      )}

      {/* Queue Undo Toast */}
      <Toast
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={() => setSnackbar((s) => ({ ...s, open: false }))}
        message={snackbar.message}
        action={
          snackbar.canUndo ? (
            <Button
              size="sm"
              variant="ghost"
              startIcon={<RotateCcw size={13} />}
              onClick={handleUndoQueue}
              className="text-accent font-bold"
            >
              Undo
            </Button>
          ) : undefined
        }
      />

      {/* Save Playlist Dialog */}
      <Dialog open={saveDialogOpen} onClose={() => setSaveDialogOpen(false)} maxWidth="sm" className="bg-[#121218]/92 backdrop-blur-xl border border-white/[0.1] rounded-2xl shadow-2xl">
        <DialogHeader>Save as playlist</DialogHeader>
        <DialogBody>
          <TextField
            autoFocus
            fullWidth
            label="Playlist name"
            value={savePlaylistName}
            onChange={(e) => setSavePlaylistName(e.target.value)}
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
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setSaveDialogOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!savePlaylistName.trim()}
            onClick={() => {
              createAndPopulatePlaylist(savePlaylistName, pendingPlaylistTracks);
              if (pendingPlaylistTurnId) {
                setSavedTurnIds((prev) => ({ ...prev, [pendingPlaylistTurnId]: true }));
              }
              setSaveDialogOpen(false);
            }}
          >
            Save ({pendingPlaylistTracks.length})
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
};
