import { useEffect, useRef, useCallback } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track, PopoutLyricsSettings } from '../types/player';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface PopoutSyncPayload {
  currentTrack: Track | null;
  isPlaying: boolean;
  duration: number;
  currentTime: number;
  volume: number;
  preferWordSyncedLyrics: boolean;
  inferWordSyncedLyrics: boolean;
  isRomanizationEnabled: boolean;
  romanizationMode: 'below' | 'replace';
  isTranslationEnabled: boolean;
  translationMode: 'below' | 'replace';
  popoutLyricsSettings: PopoutLyricsSettings;
  lyricsAnimationStyle: string;
  lyricsFontFamily: string;
}

export type PopoutMessage =
  | { type: 'REQUEST_SYNC' }
  | { type: 'POPOUT_CLOSED' }
  | { type: 'SYNC_STATE'; payload: PopoutSyncPayload }
  | { type: 'STATE_CHANGE'; payload: Partial<PopoutSyncPayload> }
  | { type: 'COMMAND'; action: 'togglePlay' | 'nextTrack' | 'previousTrack' | 'seek' | 'setVolume' | 'setPopoutSettings' | 'setLyricsAnimationStyle'; value?: any };

const CHANNEL_NAME = 'prism-popout-sync';

/**
 * Hook for main window: broadcasts state updates and handles remote playback commands.
 */
export function useMainWindowPopoutBridge() {
  const channelRef = useRef<BroadcastChannel | null>(null);
  const popoutConnectedRef = useRef(false);

  const getFullPayload = useCallback((): PopoutSyncPayload => {
    const s = usePlayerStore.getState();
    return {
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      duration: s.duration,
      currentTime: s.currentTime,
      volume: s.volume,
      preferWordSyncedLyrics: s.preferWordSyncedLyrics,
      inferWordSyncedLyrics: s.inferWordSyncedLyrics,
      isRomanizationEnabled: s.isRomanizationEnabled,
      romanizationMode: s.romanizationMode,
      isTranslationEnabled: s.isTranslationEnabled,
      translationMode: s.translationMode,
      popoutLyricsSettings: s.popoutLyricsSettings,
      lyricsAnimationStyle: s.lyricsAnimationStyle,
      lyricsFontFamily: s.lyricsFontFamily,
    };
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel(CHANNEL_NAME);
    channelRef.current = bc;

    bc.onmessage = (event: MessageEvent<PopoutMessage>) => {
      const msg = event.data;
      if (!msg || !msg.type) return;

      if (msg.type === 'REQUEST_SYNC') {
        popoutConnectedRef.current = true;
        bc.postMessage({
          type: 'SYNC_STATE',
          payload: getFullPayload(),
        });
      } else if (msg.type === 'POPOUT_CLOSED') {
        popoutConnectedRef.current = false;
      } else if (msg.type === 'COMMAND') {
        popoutConnectedRef.current = true;
        const store = usePlayerStore.getState();
        switch (msg.action) {
          case 'togglePlay':
            store.togglePlay();
            break;
          case 'nextTrack':
            store.nextTrack(true);
            break;
          case 'previousTrack':
            store.previousTrack();
            break;
          case 'seek':
            if (typeof msg.value === 'number') {
              store.seek(msg.value);
            }
            break;
          case 'setVolume':
            if (typeof msg.value === 'number') {
              store.setVolume(msg.value);
            }
            break;
          case 'setPopoutSettings':
            if (msg.value) {
              store.setPopoutLyricsSettings(msg.value);
            }
            break;
          case 'setLyricsAnimationStyle':
            if (typeof msg.value === 'string') {
              store.setLyricsAnimationStyle(msg.value as any);
            }
            break;
        }
      }
    };

    let disposed = false;
    let unlistenClosed: (() => void) | null = null;
    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      listen('lyrics-popout-closed', () => {
        popoutConnectedRef.current = false;
      })
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlistenClosed = fn;
          }
        })
        .catch(() => {});
    }

    // Subscribe directly to store changes so App never re-renders for popout bridging
    const unsubStore = usePlayerStore.subscribe((state, prevState) => {
      if (!popoutConnectedRef.current || !channelRef.current) return;

      const payload: Partial<PopoutSyncPayload> = {};
      let hasChange = false;

      if (state.currentTrack !== prevState.currentTrack) {
        payload.currentTrack = state.currentTrack;
        hasChange = true;
      }
      if (state.isPlaying !== prevState.isPlaying) {
        payload.isPlaying = state.isPlaying;
        hasChange = true;
      }
      if (state.duration !== prevState.duration) {
        payload.duration = state.duration;
        hasChange = true;
      }
      if (state.volume !== prevState.volume) {
        payload.volume = state.volume;
        hasChange = true;
      }
      if (state.preferWordSyncedLyrics !== prevState.preferWordSyncedLyrics) {
        payload.preferWordSyncedLyrics = state.preferWordSyncedLyrics;
        hasChange = true;
      }
      if (state.inferWordSyncedLyrics !== prevState.inferWordSyncedLyrics) {
        payload.inferWordSyncedLyrics = state.inferWordSyncedLyrics;
        hasChange = true;
      }
      if (state.isRomanizationEnabled !== prevState.isRomanizationEnabled) {
        payload.isRomanizationEnabled = state.isRomanizationEnabled;
        hasChange = true;
      }
      if (state.romanizationMode !== prevState.romanizationMode) {
        payload.romanizationMode = state.romanizationMode;
        hasChange = true;
      }
      if (state.isTranslationEnabled !== prevState.isTranslationEnabled) {
        payload.isTranslationEnabled = state.isTranslationEnabled;
        hasChange = true;
      }
      if (state.translationMode !== prevState.translationMode) {
        payload.translationMode = state.translationMode;
        hasChange = true;
      }
      if (state.lyricsAnimationStyle !== prevState.lyricsAnimationStyle) {
        payload.lyricsAnimationStyle = state.lyricsAnimationStyle;
        hasChange = true;
      }
      if (state.lyricsFontFamily !== prevState.lyricsFontFamily) {
        payload.lyricsFontFamily = state.lyricsFontFamily;
        hasChange = true;
      }

      const didSeek = state.lastSeekTime !== prevState.lastSeekTime;
      if (
        state.currentTime !== prevState.currentTime &&
        (!state.isPlaying || didSeek || state.currentTrack !== prevState.currentTrack)
      ) {
        payload.currentTime = state.currentTime;
        hasChange = true;
      }

      if (hasChange) {
        channelRef.current.postMessage({
          type: 'STATE_CHANGE',
          payload,
        });
      }
    });

    return () => {
      disposed = true;
      unsubStore();
      unlistenClosed?.();
      bc.close();
      channelRef.current = null;
    };
  }, [getFullPayload]);
}

/**
 * Hook for pop-out window: maintains synchronized player state and dispatches user actions.
 */
export function usePopoutSync() {
  const channelRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel(CHANNEL_NAME);
    channelRef.current = bc;

    bc.onmessage = (event: MessageEvent<PopoutMessage>) => {
      const msg = event.data;
      if (!msg || !msg.type) return;

      if (msg.type === 'SYNC_STATE' && msg.payload) {
        usePlayerStore.setState({
          currentTrack: msg.payload.currentTrack,
          isPlaying: msg.payload.isPlaying,
          duration: msg.payload.duration,
          currentTime: msg.payload.currentTime,
          volume: msg.payload.volume,
          preferWordSyncedLyrics: msg.payload.preferWordSyncedLyrics,
          inferWordSyncedLyrics: msg.payload.inferWordSyncedLyrics,
          isRomanizationEnabled: msg.payload.isRomanizationEnabled,
          romanizationMode: msg.payload.romanizationMode,
          isTranslationEnabled: msg.payload.isTranslationEnabled,
          translationMode: msg.payload.translationMode,
          lyricsAnimationStyle: (msg.payload.lyricsAnimationStyle as any) || usePlayerStore.getState().lyricsAnimationStyle,
          lyricsFontFamily: msg.payload.lyricsFontFamily || usePlayerStore.getState().lyricsFontFamily,
        });
        if (msg.payload.popoutLyricsSettings) {
          usePlayerStore.getState().setPopoutLyricsSettings(msg.payload.popoutLyricsSettings);
        }
      } else if (msg.type === 'STATE_CHANGE' && msg.payload) {
        usePlayerStore.setState(msg.payload as any);
      }
    };

    // Request initial state on mount
    bc.postMessage({ type: 'REQUEST_SYNC' });

    const handleBeforeUnload = () => {
      bc.postMessage({ type: 'POPOUT_CLOSED' });
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      bc.postMessage({ type: 'POPOUT_CLOSED' });
      bc.close();
      channelRef.current = null;
    };
  }, []);

  const sendCommand = useCallback((action: 'togglePlay' | 'nextTrack' | 'previousTrack' | 'seek' | 'setVolume' | 'setPopoutSettings' | 'setLyricsAnimationStyle', value?: any) => {
    const hasChannel = Boolean(channelRef.current);
    if (channelRef.current) {
      channelRef.current.postMessage({ type: 'COMMAND', action, value });
    }

    if (action === 'setLyricsAnimationStyle' && typeof value === 'string') {
      usePlayerStore.getState().setLyricsAnimationStyle(value as any);
    }

    // Fallback direct Rust invocations only when BroadcastChannel is unavailable
    if (!hasChannel && typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      if (action === 'togglePlay') {
        const currentPlaying = usePlayerStore.getState().isPlaying;
        if (currentPlaying) {
          invoke('pause_audio').catch(() => {});
          usePlayerStore.setState({ isPlaying: false });
        } else {
          invoke('resume_audio').catch(() => {});
          usePlayerStore.setState({ isPlaying: true });
        }
      } else if (action === 'seek' && typeof value === 'number') {
        invoke('seek_audio', { positionSecs: value }).catch(() => {});
        usePlayerStore.setState({ currentTime: value });
      } else if (action === 'setVolume' && typeof value === 'number') {
        invoke('set_volume', { volume: value }).catch(() => {});
        usePlayerStore.setState({ volume: value });
      }
    }
  }, []);

  return { sendCommand };
}
