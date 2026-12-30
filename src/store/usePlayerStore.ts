import { create } from 'zustand';
import { persist, PersistStorage, StorageValue } from 'zustand/middleware';
import { Track, ActiveTab, SleepTimer, RepeatMode, Playlist, RefreshLibraryResult, BackgroundType, LyricsLayoutMode, LyricsArtSize, PopoutLyricsSettings, ChatBrainMode, LocalAiConfig } from '../types/player';
import { P2pSyncInfo, SavedRemoteHost } from '../types/sync';
import { invoke } from '@tauri-apps/api/core';
import { fetchLatestRelease, UpdateCheckResult } from '../utils/updateChecker';
import { invalidateTrackArtCache } from '../utils/useTrackArt';
import { terminateRomanizerWorker } from '../utils/japaneseRomanizer';
import {
  VerifiedCommaArtistEntry,
  normalizeArtistKey,
  loadLocalVerifiedCommaCache,
  loadPersistedArtistSplitCache,
  savePersistedArtistSplitCache,
} from '../utils/artistParser';

export type TrackColumnId =
  | 'order'
  | 'art'
  | 'title'
  | 'artist'
  | 'album'
  | 'date'
  | 'genre'
  | 'duration'
  | 'bitrate'
  | 'sampleRate'
  | 'bitDepth'
  | 'favorite'
  | 'addToQueue'
  | 'playNext'
  | 'addToPlaylist'
  | 'actions';

export type TrackGridDensity = 'compact' | 'normal' | 'large' | 'extra-large' | 'huge' | 'massive';

export interface GridSortState {
  prop: string;
  order: 'asc' | 'desc';
}

export type ReplayGainMode = 'track' | 'album' | 'off';

export function getEffectiveReplayGain(
  track?: Track | null,
  mode: ReplayGainMode = 'track',
  allTracks?: Track[]
): number {
  if (!track || mode === 'off') return 0;

  // If track object lacks replay gain properties, attempt lookup in allTracks
  let effectiveTrack = track;
  if (
    effectiveTrack.replay_gain_db == null &&
    effectiveTrack.replay_gain_album_db == null &&
    allTracks &&
    allTracks.length > 0
  ) {
    const found = allTracks.find((t) => t.id === track.id || t.path === track.path);
    if (found) effectiveTrack = found;
  }

  // Fallback for tracks without ReplayGain tags:
  // ReplayGain 2.0 targets -18 LUFS. Commercial masters average -10 to -12 LUFS.
  // When an untagged track plays at 0 dB, it is 6 to 9 dB louder than calibrated tracks.
  // Applying an industry-standard preamp fallback (-6.5 dB) prevents volume spikes.
  const UNTAGGED_PREAMP_DB = -6.5;

  if (mode === 'album') {
    if (typeof effectiveTrack.replay_gain_album_db === 'number') return effectiveTrack.replay_gain_album_db;
    if (typeof effectiveTrack.replay_gain_db === 'number') return effectiveTrack.replay_gain_db;
    return UNTAGGED_PREAMP_DB;
  }
  return typeof effectiveTrack.replay_gain_db === 'number' ? effectiveTrack.replay_gain_db : UNTAGGED_PREAMP_DB;
}

export function getLinkedChainTracks(
  trackId: string,
  linkedTracks: Record<string, string[]> = {},
  allTracks: Track[] = []
): Track[] {
  if (!trackId) return [];
  const trackMap = new Map<string, Track>();
  allTracks.forEach((t) => trackMap.set(t.id, t));

  const targetTrack = trackMap.get(trackId);
  if (!targetTrack) return [];

  // Build predecessor lookup
  const predMap = new Map<string, string>();
  for (const [src, targets] of Object.entries(linkedTracks)) {
    if (Array.isArray(targets)) {
      for (const tgt of targets) {
        if (!predMap.has(tgt)) {
          predMap.set(tgt, src);
        }
      }
    }
  }

  // Walk backwards to find head
  let headId = trackId;
  const backVisited = new Set<string>([headId]);
  while (predMap.has(headId)) {
    const parentId = predMap.get(headId)!;
    if (backVisited.has(parentId)) break; // cycle guard
    backVisited.add(parentId);
    headId = parentId;
  }

  // Walk forwards from head
  const chain: Track[] = [];
  const fwdVisited = new Set<string>();
  let currId: string | undefined = headId;

  while (currId && !fwdVisited.has(currId)) {
    fwdVisited.add(currId);
    const trk = trackMap.get(currId);
    if (trk) {
      chain.push(trk);
    }
    const nextList: string[] = (currId ? linkedTracks[currId] : []) || [];
    let nextId: string | undefined = undefined;
    for (const nid of nextList) {
      if (!fwdVisited.has(nid) && trackMap.has(nid)) {
        nextId = nid;
        break;
      }
    }
    currId = nextId;
  }

  return chain.length > 0 ? chain : [targetTrack];
}

export function clusterQueueWithLinks(tracks: Track[], linkedTracks: Record<string, string[]> = {}): Track[] {
  if (!tracks || tracks.length === 0) return [];
  const trackIdSet = new Set(tracks.map((t) => t.id));
  const trackMap = new Map<string, Track>();
  tracks.forEach((t) => trackMap.set(t.id, t));

  // Determine which tracks in this queue have an incoming link from another track in the queue
  const hasIncomingLink = new Set<string>();
  for (const [srcId, targetIds] of Object.entries(linkedTracks)) {
    if (trackIdSet.has(srcId)) {
      for (const tgtId of targetIds) {
        if (trackIdSet.has(tgtId)) {
          hasIncomingLink.add(tgtId);
        }
      }
    }
  }

  const result: Track[] = [];
  const added = new Set<string>();

  for (const t of tracks) {
    if (added.has(t.id)) continue;

    // If this track has an incoming link from another track in the queue that hasn't been added yet,
    // skip it for now - it will be pulled right after its parent!
    if (hasIncomingLink.has(t.id)) {
      continue;
    }

    // Traverse chain starting at t
    let curr: Track | undefined = t;
    while (curr && !added.has(curr.id)) {
      result.push(curr);
      added.add(curr.id);

      const nextIds = linkedTracks[curr.id] || [];
      let nextTrack: Track | undefined = undefined;
      for (const nid of nextIds) {
        if (trackIdSet.has(nid) && !added.has(nid)) {
          nextTrack = trackMap.get(nid);
          break;
        }
      }
      curr = nextTrack;
    }
  }

  // Fallback pass to add any remaining tracks (e.g. isolated cycles)
  for (const t of tracks) {
    if (!added.has(t.id)) {
      result.push(t);
      added.add(t.id);
    }
  }

  return result;
}

export function groupLinkedTracks(
  tracks: Track[],
  linkedTracks: Record<string, string[]> = {},
  alreadyClustered = false
): Track[][] {
  const clustered = alreadyClustered ? tracks : clusterQueueWithLinks(tracks, linkedTracks);
  const clusters: Track[][] = [];
  const processed = new Set<string>();
  const trackMap = new Map<string, Track>();
  clustered.forEach((t) => trackMap.set(t.id, t));

  for (const t of clustered) {
    if (processed.has(t.id)) continue;
    const cluster: Track[] = [t];
    processed.add(t.id);

    let currId = t.id;
    while (linkedTracks[currId] && linkedTracks[currId].length > 0) {
      let nextFound = false;
      for (const nextId of linkedTracks[currId]) {
        if (!processed.has(nextId) && trackMap.has(nextId)) {
          cluster.push(trackMap.get(nextId)!);
          processed.add(nextId);
          currId = nextId;
          nextFound = true;
          break;
        }
      }
      if (!nextFound) break;
    }
    clusters.push(cluster);
  }
  return clusters;
}

export function shuffleLinkedClusters(
  clusters: Track[][],
  currentTrackId?: string,
  rng: () => number = Math.random
): Track[] {
  let currentCluster: Track[] | null = null;
  const remainingClusters: Track[][] = [];

  for (const cluster of clusters) {
    if (currentTrackId && cluster.some((t) => t.id === currentTrackId)) {
      currentCluster = cluster;
    } else {
      remainingClusters.push(cluster);
    }
  }

  for (let i = remainingClusters.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [remainingClusters[i], remainingClusters[j]] = [remainingClusters[j], remainingClusters[i]];
  }

  const finalClusters = currentCluster ? [currentCluster, ...remainingClusters] : remainingClusters;
  return finalClusters.flat();
}

/**
 * Builds a fresh shuffled cycle over `queue` while keeping linked track chains intact
 * and avoiding placing `excludingFirstTrackId` at index 0 when more than one cluster exists.
 */
export function buildReshuffledCycle(
  queue: Track[],
  linkedTracks: Record<string, string[]> = {},
  excludingFirstTrackId?: string,
  rng: () => number = Math.random
): Track[] {
  if (queue.length <= 1) return [...queue];
  const clusters = groupLinkedTracks(queue, linkedTracks);
  if (clusters.length <= 1) return clusters.flat();

  const shuffled = [...clusters];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  if (excludingFirstTrackId && shuffled[0]?.[0]?.id === excludingFirstTrackId) {
    const swapIdx = 1 + Math.floor(rng() * (shuffled.length - 1));
    [shuffled[0], shuffled[swapIdx]] = [shuffled[swapIdx], shuffled[0]];
  }

  return shuffled.flat();
}

export const getEffectiveCrossfadeSecs = (
  targetTrack: Track | null,
  currentTrack: Track | null,
  crossfadeDuration: number,
  alwaysGaplessForLinkedSongs: boolean,
  alwaysGaplessSongIds: string[] = [],
  linkedTracks: Record<string, string[]> = {}
): number | null => {
  if (!targetTrack || crossfadeDuration <= 0) return null;
  if (alwaysGaplessSongIds.includes(targetTrack.id)) return null;
  if (
    alwaysGaplessForLinkedSongs &&
    currentTrack &&
    linkedTracks[currentTrack.id]?.includes(targetTrack.id)
  ) {
    return null;
  }
  return crossfadeDuration;
};

export const defaultPopoutLyricsSettings: PopoutLyricsSettings & { fontFamily?: string } = {
  showAlbumArt: true,
  showSeekbar: true,
  showPlaybackControls: true,
  showVolumeSlider: true,
  layoutMode: 'stacked',
  fontSize: 'balanced',
  fontFamily: 'match',
  backgroundStyle: 'frosted',
  opacity: 0.85,
  karaokeMode: 'word',
  alwaysOnTop: true,
  bgBlurAmount: 80,
  bgDimOverlay: 75,
};

export const getStoredPopoutLyricsSettings = (): PopoutLyricsSettings & { fontFamily?: string } => {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('prism-popout-lyrics-settings');
      if (raw) {
        return { ...defaultPopoutLyricsSettings, ...JSON.parse(raw) };
      }
    }
  } catch {}
  return defaultPopoutLyricsSettings;
};

export interface QueueSnapshot {
  queue: Track[];
  originalQueue: Track[];
  userQueue: Track[];
  currentTrack: Track | null;
  currentIndex: number;
  isPlaying: boolean;
  isPlayingFromUserQueue: boolean;
  shuffleHistory: number[];
  pendingNextCycleQueue: Track[] | null;
}

export const DEFAULT_LOCAL_AI_CONFIG: LocalAiConfig = {
  enabled: true,
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: '',
  timeoutMs: 5000,
};

interface PlayerState {
  // Chat DJ settings (persisted) & queue undo snapshot (in-memory only)
  chatBrainMode: ChatBrainMode;
  setChatBrainMode: (mode: ChatBrainMode) => void;
  localAiConfig: LocalAiConfig;
  setLocalAiConfig: (config: Partial<LocalAiConfig>) => void;
  previousQueueSnapshot: QueueSnapshot | null;
  saveQueueSnapshot: () => void;
  undoQueueSnapshot: () => boolean;
  popoutLyricsSettings: PopoutLyricsSettings & { fontFamily?: string };
  setPopoutLyricsSettings: (settings: Partial<PopoutLyricsSettings & { fontFamily?: string }>) => void;
  audioAnalysisProgress: { current: number; total: number } | null;
  tracks: Track[];
  queue: Track[];
  userQueue: Track[];
  currentIndex: number;
  currentTrack: Track | null;
  isPlaying: boolean;
  volume: number;
  currentTime: number;
  lastSeekTime?: number;
  lastSeekTarget?: number;
  duration: number;
  activeTab: ActiveTab;
  previousTab: ActiveTab;
  searchQuery: string;
  isSidebarVisible: boolean;
  toggleSidebar: () => void;
  setSidebarVisible: (visible: boolean) => void;
  crossfadeDuration: number;
  setCrossfadeDuration: (dur: number) => void;
  isGaplessEnabled: boolean;
  toggleGaplessEnabled: () => void;
  alwaysGaplessForLinkedSongs: boolean;
  toggleAlwaysGaplessForLinkedSongs: () => void;
  alwaysGaplessSongIds: string[];
  toggleSongAlwaysGapless: (songId: string) => void;
  isSongAlwaysGapless: (songId: string) => boolean;
  syncNextTrackToBackend: () => void;
  onTrackTransitioned: () => void;
  replayGainMode: ReplayGainMode;
  setReplayGainMode: (mode: ReplayGainMode) => void;
  backgroundType: BackgroundType;
  customBgPath: string | null;
  customBgColor: string;
  bgBlurAmount: number;
  bgDimOpacity: number;
  setBackgroundType: (type: BackgroundType) => void;
  setCustomBgPath: (path: string | null) => void;
  setCustomBgColor: (color: string) => void;
  setBgBlurAmount: (blur: number) => void;
  setBgDimOpacity: (opacity: number) => void;
  lyricsLayoutMode: LyricsLayoutMode;
  setLyricsLayoutMode: (mode: LyricsLayoutMode) => void;
  lyricsArtSize: LyricsArtSize;
  setLyricsArtSize: (size: LyricsArtSize) => void;
  linkedTracks: Record<string, string[]>;
  linkTracks: (primaryId: string, nextId: string) => void;
  removeLink: (sourceId: string, targetId: string) => void;
  reverseLinkOrder: (trackAId: string, trackBId: string) => void;
  unlinkTrack: (trackId: string) => void;
  isTrackLinked: (trackId: string) => boolean;
  reorderLinkedChain: (orderedTrackIds: string[]) => void;
  addTrackToChain: (
    anchorTrackId: string,
    newTrackId: string,
    position?: 'start' | 'end' | 'before' | 'after'
  ) => void;
  removeTrackFromChain: (trackId: string) => void;
  reverseChain: (trackId: string) => void;
  unlinkChain: (trackId: string) => void;
  playLinkedSuite: (trackId: string) => void;
  linkModalTrack: Track | null;
  setLinkModalTrack: (track: Track | null) => void;
  likedTrackIds: string[];
  sleepTimer: SleepTimer;
  showLyricsFullscreen: boolean;
  isQueueOpen: boolean;
  lrclibAutoFetch: boolean;
  preferOnlineLyrics: boolean;
  isRomanizationEnabled: boolean;
  romanizationMode: 'below' | 'replace';
  isTranslationEnabled: boolean;
  translationMode: 'below' | 'replace';
  targetTranslationLanguage: string;
  showAudioSpecs: boolean;
  showAudioSpecsInLibrary: boolean;
  autoHideLyricsControls: boolean;
  includedDirectories: string[];
  excludedDirectories: string[];
  isScanning: boolean;
  scanStatusMessage: string | null;
  infoModalTrack: Track | null;
  lyricsFontSizePreset: 'normal' | 'balanced' | 'large' | 'maximum' | 'manual';
  lyricsFontSize: number;
  lyricsArtScale: number;
  lyricsFontFamily: string;
  lyricsAnimationStyle:
    | 'apple_fluid'
    | 'karaoke_pulse'
    | 'kinetic_slide'
    | 'cinematic_blur'
    | 'lossless_glow'
    | 'card_pop'
    | 'apple_zoom'
    | 'minimal_wave';
  isWavySeekbarEnabled: boolean;
  autoEmbedLyrics: boolean;
  preferWordSyncedLyrics: boolean;
  inferWordSyncedLyrics: boolean;
  toggleInferWordSyncedLyrics: () => void;
  isStatsCollectionEnabled: boolean;
  showDemoStats: boolean;
  anonymizeStats: boolean;

  // App Updates
  autoCheckUpdates: boolean;
  latestUpdateResult: UpdateCheckResult | null;
  isCheckingUpdate: boolean;
  toggleAutoCheckUpdates: () => void;
  checkAppUpdate: (manual?: boolean) => Promise<UpdateCheckResult | null>;

  // Track Grid View Customization
  visibleTrackColumns: TrackColumnId[];
  trackGridDensity: TrackGridDensity;
  mainGridSortState: GridSortState | null;
  setMainGridSortState: (sort: GridSortState | null) => void;

  // Shuffle & Repeat
  shuffleEnabled: boolean;
  repeatMode: RepeatMode;
  setRepeatMode: (mode: RepeatMode) => void;
  shuffleHistory: number[];
  originalQueue: Track[];
  isPlayingFromUserQueue: boolean;
  pendingNextCycleQueue: Track[] | null;

  // Per-Device Volume Memory
  rememberPerDeviceVolume: boolean;
  deviceVolumes: Record<string, number>;
  activeAudioDeviceName: string | null;
  setRememberPerDeviceVolume: (enabled: boolean) => void;
  setActiveAudioDeviceName: (name: string | null) => void;

  // Android Companion P2P Sync
  p2pSyncInfo: P2pSyncInfo | null;
  p2pActiveDeviceId: string;
  p2pConnectedClients: number;
  p2pPairedClients: Array<{ name: string; version: string; pairedAt: number; deviceId?: string }>;
  p2pSavedHosts: SavedRemoteHost[];
  statsOnlySync: boolean;
  peerStatsOnlySync: boolean;
  isDesktopAudioEnabled: boolean;
  isCompanionAudioEnabled: boolean;
  starredDeviceId: string;
  setStarredDeviceId: (id: string) => void;
  isPairingModalOpen: boolean;
  setIsPairingModalOpen: (open: boolean) => void;
  setP2pSyncInfo: (info: P2pSyncInfo | null) => void;
  setP2pConnectedClients: (count: number) => void;
  setP2pActiveDeviceId: (id: string) => void;
  setStatsOnlySync: (enabled: boolean) => void;
  setPeerStatsOnlySync: (enabled: boolean) => void;
  saveRemoteHost: (host: SavedRemoteHost) => void;
  removeRemoteHost: (deviceId: string) => void;
  setIsDesktopAudioEnabled: (enabled: boolean) => void;
  setIsCompanionAudioEnabled: (enabled: boolean) => void;
  addP2pPairedClient: (client: { name: string; version: string; pairedAt: number; deviceId?: string }) => void;
  removeP2pPairedClient: (nameOrId: string) => void;
  lastActionTimestampMs: number;
  setLastActionTimestampMs: (ts: number) => void;
  reshuffleUpcomingContext: () => void;
  syncIncomingPlaylists: (incomingPlaylists: any[]) => void;

  // Playlists
  playlists: Playlist[];
  activePlaylistId: string | null;

  // Track Multi-Selection
  selectedTrackIds: string[];
  lastSelectedTrackId: string | null;
  lyricsFinderTargetTrackIds: string[] | null;
  setSelectedTrackIds: (ids: string[]) => void;
  setLyricsFinderTargetTrackIds: (ids: string[] | null) => void;
  openLyricsFinderForTracks: (ids: string[]) => void;
  selectSingleTrack: (trackId: string) => void;
  toggleSelectTrack: (trackId: string) => void;
  selectTrackRange: (targetTrackId: string, currentTrackList: Track[], isAdditive?: boolean) => void;
  selectAllTracks: (tracks: Track[]) => void;
  clearSelection: () => void;

  // Batch actions
  addTracksToQueue: (tracks: Track[]) => void;
  playNextTracks: (tracks: Track[]) => void;
  likeMultipleTracks: (trackIds: string[], like: boolean) => void;
  removeTracksFromPlaylist: (playlistId: string, trackIds: string[]) => void;

  // Library folder actions
  addIncludedDirectory: (dir: string) => Promise<void>;
  removeIncludedDirectory: (dir: string) => Promise<void>;
  addExcludedDirectory: (dir: string) => Promise<void>;
  removeExcludedDirectory: (dir: string) => Promise<void>;
  rescanConfiguredLibraries: () => Promise<void>;
  refreshConfiguredLibraries: () => Promise<RefreshLibraryResult | null>;
  purgeMissingTracks: () => Promise<void>;
  isRefreshingLibrary: boolean;
  lastRefreshResult: RefreshLibraryResult | null;
  analyzeAndIndexAudio: () => Promise<void>;
  clearAudioAnalysis: () => Promise<void>;
  setScanStatusMessage: (msg: string | null) => void;
  isScanningReplayGain: boolean;
  replayGainScanProgress: { current: number; total: number; path: string; isFinished?: boolean } | null;
  startReplayGainScan: (options?: {
    untaggedOnly?: boolean;
    includeZeroDb?: boolean;
    writeToFiles?: boolean;
    targetPaths?: string[];
  }) => Promise<void>;
  scanTrackReplayGain: (path: string, writeToFile?: boolean) => Promise<{ gain: number | null; peak: number | null } | null>;
  cancelReplayGainScan: () => Promise<void>;
  setReplayGainScanProgress: (progress: { current: number; total: number; path: string; isFinished?: boolean } | null) => void;
  updateTrackReplayGain: (path: string, gain_db?: number | null, peak?: number | null) => void;

  // Actions
  setTracks: (tracks: Track[]) => void;
  playTrack: (track: Track, contextTracks?: Track[]) => void;
  playIndex: (index: number) => void;
  togglePlay: () => void;
  pause: () => void;
  resume: () => void;
  seek: (seconds: number) => void;
  setVolume: (vol: number) => void;
  nextTrack: (isUserInitiated?: boolean) => void;
  previousTrack: () => void;
  replayCurrentTrack: () => Promise<void>;
  addToQueue: (track: Track) => void;
  playNext: (track: Track) => void;
  removeFromUserQueue: (index: number) => void;
  reorderUserQueue: (fromIndex: number, toIndex: number) => void;
  reorderContextQueue: (fromOffset: number, toOffset: number) => void;
  clearUserQueue: () => void;
  clearQueue: () => void;
  setQueue: (queue: Track[]) => void;
  toggleLikeTrack: (trackId: string) => void;
  setActiveTab: (tab: ActiveTab) => void;
  setSearchQuery: (query: string) => void;
  setShowLyricsFullscreen: (show: boolean) => void;
  setLrclibAutoFetch: (enabled: boolean) => void;
  setPreferOnlineLyrics: (enabled: boolean) => void;
  toggleRomanization: () => void;
  setRomanizationMode: (mode: 'below' | 'replace') => void;
  toggleTranslation: () => void;
  setTranslationMode: (mode: 'below' | 'replace') => void;
  setTargetTranslationLanguage: (lang: string) => void;
  toggleShowAudioSpecs: () => void;
  toggleShowAudioSpecsInLibrary: () => void;
  setInfoModalTrack: (track: Track | null) => void;
  setLyricsFontSizePreset: (preset: 'normal' | 'balanced' | 'large' | 'maximum' | 'manual') => void;
  setLyricsFontSize: (size: number) => void;
  setLyricsArtScale: (scale: number) => void;
  setLyricsFontFamily: (font: string) => void;
  setLyricsAnimationStyle: (
    style:
      | 'apple_fluid'
      | 'karaoke_pulse'
      | 'kinetic_slide'
      | 'cinematic_blur'
      | 'lossless_glow'
      | 'card_pop'
      | 'apple_zoom'
      | 'minimal_wave'
  ) => void;
  toggleWavySeekbar: () => void;
  toggleAutoEmbedLyrics: () => void;
  togglePreferWordSyncedLyrics: () => void;
  toggleAutoHideLyricsControls: () => void;
  toggleStatsCollection: () => void;
  setVisibleTrackColumns: (cols: TrackColumnId[]) => void;
  toggleTrackColumn: (col: TrackColumnId) => void;
  setTrackGridDensity: (density: TrackGridDensity) => void;
  columnOrder: TrackColumnId[];
  setColumnOrder: (order: TrackColumnId[]) => void;
  showSubArtistUnderTitle: boolean;
  setShowSubArtistUnderTitle: (show: boolean) => void;

  // Shuffle & Repeat actions
  toggleShuffle: () => void;
  cycleRepeatMode: () => void;

  // Playlist actions
  createPlaylist: (name: string) => void;
  deletePlaylist: (id: string) => void;
  renamePlaylist: (id: string, name: string) => void;
  updatePlaylistCover: (id: string, customCoverUri: string | null) => void;
  addTrackToPlaylist: (playlistId: string, trackId: string) => void;
  addTracksToPlaylist: (playlistId: string, trackIds: string[]) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  reorderPlaylistTracks: (playlistId: string, fromIdx: number, toIdx: number) => void;
  setActivePlaylistId: (id: string | null) => void;
  playPlaylistNext: (playlistId: string) => void;
  addPlaylistToQueue: (playlistId: string) => void;
  generateDemoPlaylists: () => void;
  toggleShowDemoStats: () => void;
  toggleAnonymizeStats: () => void;

  // Reset & Wipe Action
  wipeDataAndReset: () => Promise<void>;

  // Sleep timer actions
  startSleepTimer: (mode: 'time' | 'tracks', value: number) => void;
  cancelSleepTimer: () => void;
  tickSleepTimerSecond: () => void;
  onTrackFinished: () => void;
  trackFinishCount: number;

  selectedArtist: string | null;
  selectedAlbum: string | null;
  navigateToArtist: (artist: string) => void;
  navigateToAlbum: (album: string) => void;

  // Multi-artist splitting, overrides & artist image preferences
  trackArtistOverrides: Record<string, string[]>;
  artistStringOverrides: Record<string, string[]>;
  knownCommaArtists: string[];
  verifiedCommaArtistsCache: Record<string, VerifiedCommaArtistEntry>;
  autoFetchArtistImages: boolean;
  autoVerifyCommaArtists: boolean;
  setTrackArtistOverride: (trackId: string, artists: string[] | null, applyToRawArtist?: string | null) => void;
  setArtistStringOverride: (rawArtist: string, artists: string[] | null) => void;
  addKnownCommaArtist: (name: string) => void;
  recordVerifiedCommaArtist: (name: string, entry: VerifiedCommaArtistEntry) => void;
  hydrateArtistSplitCache: () => Promise<void>;
  toggleAutoFetchArtistImages: () => void;
  toggleAutoVerifyCommaArtists: () => void;
}

export const normalizePath = (dir: string): string => {
  if (!dir) return '';
  let path = dir.trim();
  try {
    path = decodeURIComponent(path);
  } catch (e) {
    // Ignore decode error
  }
  if (path.includes('primary:')) {
    const relative = path.split('primary:')[1]?.replace(/^\/+/, '') || '';
    return relative ? `/storage/emulated/0/${relative}` : '/storage/emulated/0';
  }
  if (path.includes('raw:')) {
    return path.split('raw:')[1] || path;
  }
  return path;
};

let lastVolumeInvokeTime = 0;
let pendingVolumeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingVolumeVal: number | null = null;

const sendThrottledVolume = (vol: number) => {
  const now = performance.now();
  pendingVolumeVal = vol;
  if (now - lastVolumeInvokeTime >= 16) {
    lastVolumeInvokeTime = now;
    if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
      invoke('set_volume', { volume: vol }).catch(() => {});
    }
  } else if (!pendingVolumeTimer) {
    pendingVolumeTimer = setTimeout(() => {
      pendingVolumeTimer = null;
      lastVolumeInvokeTime = performance.now();
      if (pendingVolumeVal !== null && typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
        invoke('set_volume', { volume: pendingVolumeVal }).catch(() => {});
      }
    }, 16);
  }
};

/**
 * Strip heavy binary and string payloads (unsynced_lyrics and embedded_art_base64)
 * before serializing to localStorage to prevent exceeding the browser's 5MB origin quota.
 */
export const sanitizeTrackForStorage = (t: Track | null | undefined): Track | null => {
  if (!t) return null as any;
  const { unsynced_lyrics, embedded_art_base64, ...rest } = t;
  return rest as Track;
};

const safeLocalStorage = {
  getItem: (name: string): string | null => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name: string, value: string): void => {
    try {
      localStorage.setItem(name, value);
    } catch (e) {
      console.warn(`[usePlayerStore] Failed to save '${name}' to localStorage (quota exceeded or disabled):`, e);
    }
  },
  removeItem: (name: string): void => {
    try {
      localStorage.removeItem(name);
    } catch {}
  },
};

function arePersistedStatesEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is(a[k], b[k])) {
      return false;
    }
  }
  return true;
}

function isVolumeOnlyDiff(
  prev: Record<string, unknown>,
  next: Record<string, unknown>
): boolean {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  let hasVolDiff = false;
  for (let i = 0; i < nextKeys.length; i++) {
    const k = nextKeys[i];
    if (!Object.prototype.hasOwnProperty.call(prev, k)) return false;
    if (!Object.is(prev[k], next[k])) {
      if (k === 'volume' || k === 'deviceVolumes') {
        hasVolDiff = true;
      } else {
        return false;
      }
    }
  }
  return hasVolDiff;
}

function createOptimizedPersistStorage<S extends Record<string, any>>(): PersistStorage<S> {
  let lastPersistedName: string | null = null;
  let lastPersistedState: Record<string, unknown> | null = null;
  let lastPersistedVersion: number | undefined = undefined;
  let pendingWrite: { name: string; value: StorageValue<S> } | null = null;
  let pendingWriteTimer: ReturnType<typeof setTimeout> | null = null;

  const commitWrite = (name: string, value: StorageValue<S>) => {
    try {
      const serialized = JSON.stringify(value);
      safeLocalStorage.setItem(name, serialized);
      lastPersistedName = name;
      lastPersistedState = (value?.state as Record<string, unknown>) ?? null;
      lastPersistedVersion = value?.version;
    } catch (e) {
      console.warn(`[usePlayerStore] Failed to serialize '${name}' for localStorage:`, e);
    }
  };

  const flushPendingWrite = () => {
    if (pendingWriteTimer !== null) {
      clearTimeout(pendingWriteTimer);
      pendingWriteTimer = null;
    }
    if (pendingWrite) {
      const toWrite = pendingWrite;
      pendingWrite = null;
      commitWrite(toWrite.name, toWrite.value);
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', flushPendingWrite);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingWrite();
      }
    });
  }

  return {
    getItem: (name: string): StorageValue<S> | null => {
      const raw = safeLocalStorage.getItem(name);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as StorageValue<S>;
        if (parsed && parsed.state) {
          lastPersistedName = name;
          lastPersistedState = parsed.state as Record<string, unknown>;
          lastPersistedVersion = parsed.version;
        }
        return parsed;
      } catch {
        return null;
      }
    },
    setItem: (name: string, value: StorageValue<S>): void => {
      const nextState = (value?.state as Record<string, unknown>) ?? null;
      if (!nextState) {
        commitWrite(name, value);
        return;
      }

      if (
        pendingWrite &&
        pendingWrite.name === name &&
        pendingWrite.value.version === value.version &&
        arePersistedStatesEqual(pendingWrite.value.state as Record<string, unknown>, nextState)
      ) {
        return;
      }

      if (
        !pendingWrite &&
        lastPersistedName === name &&
        lastPersistedState !== null &&
        lastPersistedVersion === value.version &&
        arePersistedStatesEqual(lastPersistedState, nextState)
      ) {
        return;
      }

      if (
        lastPersistedName === name &&
        lastPersistedState !== null &&
        lastPersistedVersion === value.version &&
        isVolumeOnlyDiff(lastPersistedState, nextState)
      ) {
        pendingWrite = { name, value };
        if (pendingWriteTimer !== null) {
          clearTimeout(pendingWriteTimer);
        }
        pendingWriteTimer = setTimeout(flushPendingWrite, 250);
        return;
      }

      if (pendingWriteTimer !== null) {
        clearTimeout(pendingWriteTimer);
        pendingWriteTimer = null;
      }
      pendingWrite = null;
      commitWrite(name, value);
    },
    removeItem: (name: string): void => {
      if (pendingWriteTimer !== null) {
        clearTimeout(pendingWriteTimer);
        pendingWriteTimer = null;
      }
      pendingWrite = null;
      if (lastPersistedName === name) {
        lastPersistedName = null;
        lastPersistedState = null;
        lastPersistedVersion = undefined;
      }
      safeLocalStorage.removeItem(name);
    },
  };
}

const optimizedPersistStorage = createOptimizedPersistStorage<Partial<PlayerState>>();

function resolvePlaylistTracks(
  playlistId: string,
  tracks: Track[],
  playlists: Playlist[],
  likedTrackIds: string[]
): Track[] {
  if (playlistId === '__liked__' || playlistId === 'liked') {
    const likedSet = new Set(likedTrackIds);
    return tracks.filter((t) => likedSet.has(t.id));
  }
  const pl = playlists.find((p) => p.id === playlistId);
  if (!pl) return [];
  const trackMap = new Map<string, Track>();
  for (const t of tracks) trackMap.set(t.id, t);
  return pl.trackIds
    .map((tid) => trackMap.get(tid))
    .filter((t): t is Track => Boolean(t));
}

let libraryOperationGeneration = 0;

function cancelActiveLibraryOperations(): number {
  libraryOperationGeneration += 1;
  if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
    void invoke('cancel_library_operations').catch(() => {});
  }
  return libraryOperationGeneration;
}

export const usePlayerStore = create<PlayerState>()(
  persist(
    (set, get) => ({
      audioAnalysisProgress: null,
      tracks: [],
      queue: [],
      userQueue: [],
      currentIndex: -1,
      currentTrack: null,
      isPlaying: false,
      volume: 0.8,
      currentTime: 0,
      lastSeekTime: 0,
      lastSeekTarget: 0,
      duration: 0,
      activeTab: 'home',
      previousTab: 'library',
      searchQuery: '',
      isSidebarVisible: true,
      toggleSidebar: () => set((s) => ({ isSidebarVisible: !s.isSidebarVisible })),
      setSidebarVisible: (visible: boolean) => set({ isSidebarVisible: visible }),
      likedTrackIds: [],
      sleepTimer: {
        active: false,
        mode: 'time',
        remainingSeconds: 0,
        remainingTracks: 0,
      },
      trackFinishCount: 0,
      showLyricsFullscreen: false,
      isQueueOpen: false,
      lrclibAutoFetch: true,
      preferOnlineLyrics: false,
      isRomanizationEnabled: true,
      romanizationMode: 'below',
      isTranslationEnabled: true,
      translationMode: 'below',
      targetTranslationLanguage: 'en',
      showAudioSpecs: true,
      showAudioSpecsInLibrary: false,
      autoHideLyricsControls: true,
      includedDirectories: [],
      excludedDirectories: [],
      isScanning: false,
      isRefreshingLibrary: false,
      lastRefreshResult: null,
      scanStatusMessage: null,
      infoModalTrack: null,
      lyricsFontSizePreset: 'normal',
      lyricsFontSize: 24,
      lyricsArtScale: 100,
      lyricsFontFamily: 'system-ui, -apple-system, sans-serif',
      lyricsAnimationStyle: 'minimal_wave',
      isWavySeekbarEnabled: false,
      autoEmbedLyrics: false,
      preferWordSyncedLyrics: true,
      inferWordSyncedLyrics: false,
      isStatsCollectionEnabled: false,
      showDemoStats: false,
      anonymizeStats: false,

      crossfadeDuration: 0,
      setCrossfadeDuration: (dur) => {
        set({ crossfadeDuration: Math.max(0, Math.min(12, dur)) });
      },
      isGaplessEnabled: true,
      toggleGaplessEnabled: () => {
        set((state) => ({ isGaplessEnabled: !state.isGaplessEnabled }));
      },
      alwaysGaplessForLinkedSongs: true,
      toggleAlwaysGaplessForLinkedSongs: () => {
        set((state) => ({ alwaysGaplessForLinkedSongs: !state.alwaysGaplessForLinkedSongs }));
      },
      alwaysGaplessSongIds: [],
      toggleSongAlwaysGapless: (songId: string) => {
        set((state) => {
          const exists = state.alwaysGaplessSongIds.includes(songId);
          return {
            alwaysGaplessSongIds: exists
              ? state.alwaysGaplessSongIds.filter((id) => id !== songId)
              : [...state.alwaysGaplessSongIds, songId],
          };
        });
      },
      isSongAlwaysGapless: (songId: string) => {
        return (get().alwaysGaplessSongIds || []).includes(songId);
      },

      syncNextTrackToBackend: async () => {
        if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) return;
        const {
          currentTrack,
          queue,
          userQueue,
          currentIndex,
          repeatMode,
          shuffleEnabled,
          pendingNextCycleQueue,
          linkedTracks,
          alwaysGaplessForLinkedSongs,
          alwaysGaplessSongIds,
          tracks,
          replayGainMode,
        } = get();

        if (!currentTrack) {
          invoke('set_next_track', { path: null, replayGainDb: null, forceGapless: false }).catch(() => {});
          return;
        }

        let nextTrack: Track | null = null;
        if (userQueue.length > 0) {
          nextTrack = userQueue[0];
        } else if (repeatMode === 'one') {
          nextTrack = currentTrack;
        } else if (currentIndex + 1 < queue.length) {
          nextTrack = queue[currentIndex + 1];
        } else if (repeatMode === 'all' && queue.length > 0) {
          if (shuffleEnabled && queue.length > 1) {
            const prepared =
              pendingNextCycleQueue && pendingNextCycleQueue.length === queue.length
                ? pendingNextCycleQueue
                : buildReshuffledCycle(queue, linkedTracks, currentTrack.id);
            if (prepared !== pendingNextCycleQueue) {
              set({ pendingNextCycleQueue: prepared });
            }
            nextTrack = prepared[0] ?? queue[0];
          } else {
            nextTrack = queue[0];
          }
        }

        if (!nextTrack) {
          invoke('set_next_track', { path: null, replayGainDb: null, forceGapless: false }).catch(() => {});
          return;
        }

        const isNextMarkedAlwaysGapless = (alwaysGaplessSongIds || []).includes(nextTrack.id);
        const isLinkedToNext = Boolean(linkedTracks[currentTrack.id]?.includes(nextTrack.id));
        const isLinkedGapless = alwaysGaplessForLinkedSongs && isLinkedToNext;
        const forceGapless = isNextMarkedAlwaysGapless || isLinkedGapless;
        const gain = getEffectiveReplayGain(nextTrack, replayGainMode, tracks);

        try {
          await invoke('set_next_track', {
            path: nextTrack.path,
            replayGainDb: gain,
            forceGapless,
          });
        } catch (e) {
          console.warn('[usePlayerStore] set_next_track error:', e);
        }
      },

      onTrackTransitioned: () => {
        const {
          userQueue,
          currentIndex,
          queue,
          repeatMode,
          shuffleEnabled,
          pendingNextCycleQueue,
          linkedTracks,
          onTrackFinished,
          sleepTimer,
          pause,
        } = get();
        if (sleepTimer.active && ((sleepTimer.mode === 'tracks' && sleepTimer.remainingTracks <= 1) || (sleepTimer.mode === 'time' && sleepTimer.remainingSeconds <= 1))) {
          pause();
          set({
            sleepTimer: {
              active: false,
              mode: sleepTimer.mode,
              remainingSeconds: 0,
              remainingTracks: 0,
            },
          });
          return;
        }
        onTrackFinished();

        if (userQueue.length > 0) {
          const nextUserTrack = userQueue[0];
          const remainingUserQueue = userQueue.slice(1);
          set({
            userQueue: remainingUserQueue,
            currentTrack: nextUserTrack,
            isPlayingFromUserQueue: true,
            duration: nextUserTrack.duration_secs,
            currentTime: 0,
            isPlaying: true,
          });
          return;
        }

        if (repeatMode === 'one') {
          set({ currentTime: 0 });
          get().syncNextTrackToBackend();
          return;
        }

        const nextIdx = currentIndex + 1;
        if (nextIdx < queue.length) {
          const nextTrack = queue[nextIdx];
          set({
            currentIndex: nextIdx,
            currentTrack: nextTrack,
            isPlayingFromUserQueue: false,
            pendingNextCycleQueue: null,
            duration: nextTrack.duration_secs,
            currentTime: 0,
            isPlaying: true,
          });
        } else if (repeatMode === 'all' && queue.length > 0) {
          if (shuffleEnabled && queue.length > 1) {
            const nextCycle =
              pendingNextCycleQueue && pendingNextCycleQueue.length === queue.length
                ? pendingNextCycleQueue
                : buildReshuffledCycle(queue, linkedTracks, get().currentTrack?.id);
            const nextTrack = nextCycle[0];
            set({
              queue: nextCycle,
              pendingNextCycleQueue: null,
              shuffleHistory: [],
              currentIndex: 0,
              currentTrack: nextTrack,
              isPlayingFromUserQueue: false,
              duration: nextTrack.duration_secs,
              currentTime: 0,
              isPlaying: true,
            });
          } else {
            const nextTrack = queue[0];
            const sameIndexAndTrack = currentIndex === 0 && get().currentTrack === nextTrack;
            set({
              currentIndex: 0,
              currentTrack: nextTrack,
              isPlayingFromUserQueue: false,
              pendingNextCycleQueue: null,
              duration: nextTrack.duration_secs,
              currentTime: 0,
              isPlaying: true,
            });
            if (sameIndexAndTrack) {
              get().syncNextTrackToBackend();
            }
          }
        } else {
          set({ isPlaying: false, currentTime: 0, pendingNextCycleQueue: null });
        }
      },
      replayGainMode: 'track',
      setReplayGainMode: (mode) => {
        set({ replayGainMode: mode });
        const { currentTrack, tracks, isPlaying } = get();
        if (currentTrack && isPlaying && window.__TAURI_INTERNALS__) {
          const gain = getEffectiveReplayGain(currentTrack, mode, tracks);
          invoke('set_replay_gain', { gainDb: gain }).catch(() => {});
        }
      },
      isScanningReplayGain: false,
      replayGainScanProgress: null,

      backgroundType: 'dynamic_glow',
      customBgPath: null,
      customBgColor: '#0f172a',
      bgBlurAmount: 20,
      bgDimOpacity: 0.6,
      setBackgroundType: (type) => set({ backgroundType: type }),
      setCustomBgPath: (path) => set({ customBgPath: path }),
      setCustomBgColor: (color) => set({ customBgColor: color }),
      setBgBlurAmount: (blur) => set({ bgBlurAmount: Math.max(0, Math.min(100, blur)) }),
      setBgDimOpacity: (opacity) => set({ bgDimOpacity: Math.max(0, Math.min(1, opacity)) }),

      lyricsLayoutMode: 'centered',
      setLyricsLayoutMode: (mode) => set({ lyricsLayoutMode: mode }),
      lyricsArtSize: 'compact',
      setLyricsArtSize: (size) => set({ lyricsArtSize: size }),

      chatBrainMode: 'auto',
      setChatBrainMode: (mode) => set({ chatBrainMode: mode }),
      localAiConfig: { ...DEFAULT_LOCAL_AI_CONFIG },
      setLocalAiConfig: (config) =>
        set((state) => ({
          localAiConfig: { ...state.localAiConfig, ...config },
        })),
      previousQueueSnapshot: null,
      saveQueueSnapshot: () => {
        const s = get();
        set({
          previousQueueSnapshot: {
            queue: [...s.queue],
            originalQueue: [...s.originalQueue],
            userQueue: [...s.userQueue],
            currentTrack: s.currentTrack,
            currentIndex: s.currentIndex,
            isPlaying: s.isPlaying,
            isPlayingFromUserQueue: s.isPlayingFromUserQueue,
            shuffleHistory: [...s.shuffleHistory],
            pendingNextCycleQueue: s.pendingNextCycleQueue ? [...s.pendingNextCycleQueue] : null,
          },
        });
      },
      undoQueueSnapshot: () => {
        const snap = get().previousQueueSnapshot;
        if (!snap) return false;
        set({
          queue: snap.queue,
          originalQueue: snap.originalQueue,
          userQueue: snap.userQueue,
          currentTrack: snap.currentTrack,
          currentIndex: snap.currentIndex,
          isPlaying: snap.isPlaying,
          isPlayingFromUserQueue: snap.isPlayingFromUserQueue,
          shuffleHistory: snap.shuffleHistory,
          pendingNextCycleQueue: snap.pendingNextCycleQueue,
          previousQueueSnapshot: null,
        });
        if (window.__TAURI_INTERNALS__) {
          if (snap.currentTrack && snap.isPlaying) {
            const gain = getEffectiveReplayGain(snap.currentTrack, get().replayGainMode, get().tracks);
            invoke('play_audio', {
              path: snap.currentTrack.path,
              replayGainDb: gain,
            }).catch(() => {});
          } else if (!snap.isPlaying) {
            invoke('pause_audio').catch(() => {});
          }
          get().syncNextTrackToBackend();
        }
        return true;
      },

      popoutLyricsSettings: getStoredPopoutLyricsSettings(),
      setPopoutLyricsSettings: (settings) =>
        set((state) => {
          const updated = { ...state.popoutLyricsSettings, ...settings };
          try {
            if (typeof localStorage !== 'undefined') {
              localStorage.setItem('prism-popout-lyrics-settings', JSON.stringify(updated));
            }
          } catch {}
          return { popoutLyricsSettings: updated };
        }),

      linkedTracks: {},
      linkModalTrack: null,
      setLinkModalTrack: (track) => set({ linkModalTrack: track }),
      linkTracks: (primaryId, nextId) =>
        set((state) => {
          if (primaryId === nextId) return state;
          const existing = state.linkedTracks[primaryId] || [];
          if (existing.includes(nextId)) return state;
          return {
            linkedTracks: {
              ...state.linkedTracks,
              [primaryId]: [...existing, nextId],
            },
          };
        }),
      removeLink: (sourceId, targetId) =>
        set((state) => {
          const newLinks = { ...state.linkedTracks };
          if (newLinks[sourceId]) {
            newLinks[sourceId] = newLinks[sourceId].filter((id) => id !== targetId);
            if (newLinks[sourceId].length === 0) delete newLinks[sourceId];
          }
          return { linkedTracks: newLinks };
        }),
      reverseLinkOrder: (trackAId, trackBId) =>
        set((state) => {
          const newLinks = { ...state.linkedTracks };
          if (newLinks[trackAId]?.includes(trackBId)) {
            newLinks[trackAId] = newLinks[trackAId].filter((id) => id !== trackBId);
            if (newLinks[trackAId].length === 0) delete newLinks[trackAId];
            newLinks[trackBId] = [...(newLinks[trackBId] || []), trackAId];
          } else if (newLinks[trackBId]?.includes(trackAId)) {
            newLinks[trackBId] = newLinks[trackBId].filter((id) => id !== trackAId);
            if (newLinks[trackBId].length === 0) delete newLinks[trackBId];
            newLinks[trackAId] = [...(newLinks[trackAId] || []), trackBId];
          }
          return { linkedTracks: newLinks };
        }),
      unlinkTrack: (trackId) =>
        set((state) => {
          const newLinks = { ...state.linkedTracks };
          delete newLinks[trackId];
          Object.keys(newLinks).forEach((k) => {
            newLinks[k] = newLinks[k].filter((id) => id !== trackId);
            if (newLinks[k].length === 0) delete newLinks[k];
          });
          return { linkedTracks: newLinks };
        }),
      isTrackLinked: (trackId) => {
        const { linkedTracks } = get();
        if (linkedTracks[trackId] && linkedTracks[trackId].length > 0) return true;
        return Object.values(linkedTracks).some((targets) => targets.includes(trackId));
      },

      reorderLinkedChain: (orderedTrackIds) =>
        set((state) => {
          if (!orderedTrackIds || orderedTrackIds.length < 2) return state;
          const chainSet = new Set(orderedTrackIds);
          const newLinks: Record<string, string[]> = {};

          // Copy existing links that don't involve internal connections inside this chain
          for (const [src, targets] of Object.entries(state.linkedTracks)) {
            if (chainSet.has(src)) {
              const remaining = targets.filter((t) => !chainSet.has(t));
              if (remaining.length > 0) {
                newLinks[src] = remaining;
              }
            } else {
              newLinks[src] = [...targets];
            }
          }

          // Build sequential links: 0 -> 1 -> 2 -> ... -> n-1
          for (let i = 0; i < orderedTrackIds.length - 1; i++) {
            const fromId = orderedTrackIds[i];
            const toId = orderedTrackIds[i + 1];
            const existing = newLinks[fromId] || [];
            if (!existing.includes(toId)) {
              newLinks[fromId] = [toId, ...existing.filter((id) => id !== toId)];
            }
          }

          return { linkedTracks: newLinks };
        }),

      addTrackToChain: (anchorTrackId, newTrackId, position = 'end') => {
        const { tracks, linkedTracks, reorderLinkedChain } = get();
        if (anchorTrackId === newTrackId) return;
        const currentChain = getLinkedChainTracks(anchorTrackId, linkedTracks, tracks);
        const currentIds = currentChain.map((t) => t.id).filter((id) => id !== newTrackId);

        let newIds: string[];
        if (position === 'start') {
          newIds = [newTrackId, ...currentIds];
        } else if (position === 'before') {
          const anchorIdx = currentIds.indexOf(anchorTrackId);
          if (anchorIdx === -1) {
            newIds = [newTrackId, ...currentIds];
          } else {
            newIds = [...currentIds.slice(0, anchorIdx), newTrackId, ...currentIds.slice(anchorIdx)];
          }
        } else if (position === 'after') {
          const anchorIdx = currentIds.indexOf(anchorTrackId);
          if (anchorIdx === -1) {
            newIds = [...currentIds, newTrackId];
          } else {
            newIds = [...currentIds.slice(0, anchorIdx + 1), newTrackId, ...currentIds.slice(anchorIdx + 1)];
          }
        } else {
          // 'end'
          newIds = [...currentIds, newTrackId];
        }

        reorderLinkedChain(newIds);
      },

      removeTrackFromChain: (trackId) => {
        const { tracks, linkedTracks, reorderLinkedChain, unlinkTrack } = get();
        const currentChain = getLinkedChainTracks(trackId, linkedTracks, tracks);
        if (currentChain.length <= 2) {
          unlinkTrack(trackId);
          return;
        }
        const remainingIds = currentChain.map((t) => t.id).filter((id) => id !== trackId);
        reorderLinkedChain(remainingIds);
      },

      reverseChain: (trackId) => {
        const { tracks, linkedTracks, reorderLinkedChain } = get();
        const currentChain = getLinkedChainTracks(trackId, linkedTracks, tracks);
        if (currentChain.length < 2) return;
        const reversedIds = [...currentChain.map((t) => t.id)].reverse();
        reorderLinkedChain(reversedIds);
      },

      unlinkChain: (trackId) => {
        set((state) => {
          const currentChain = getLinkedChainTracks(trackId, state.linkedTracks, state.tracks);
          if (currentChain.length === 0) return state;
          const chainIds = new Set(currentChain.map((t) => t.id));
          const newLinks: Record<string, string[]> = {};
          for (const [src, targets] of Object.entries(state.linkedTracks)) {
            if (chainIds.has(src)) continue;
            const remaining = targets.filter((id) => !chainIds.has(id));
            if (remaining.length > 0) {
              newLinks[src] = remaining;
            }
          }
          return { linkedTracks: newLinks };
        });
      },

      playLinkedSuite: (trackId) => {
        const { tracks, linkedTracks, playTrack } = get();
        const currentChain = getLinkedChainTracks(trackId, linkedTracks, tracks);
        if (currentChain.length > 0) {
          playTrack(currentChain[0], currentChain);
        }
      },

      selectedArtist: null,
      selectedAlbum: null,
      navigateToArtist: (artist) => set({ selectedArtist: artist, activeTab: 'artistView', infoModalTrack: null }),
      navigateToAlbum: (album) => set({ selectedAlbum: album, activeTab: 'albumView', infoModalTrack: null }),

      trackArtistOverrides: {},
      artistStringOverrides: {},
      knownCommaArtists: [],
      verifiedCommaArtistsCache: loadLocalVerifiedCommaCache(),
      autoFetchArtistImages: true,
      autoVerifyCommaArtists: true,

      setTrackArtistOverride: (trackId, artists, applyToRawArtist) => {
        set((state) => {
          const nextTrackOverrides = { ...state.trackArtistOverrides };
          const cleaned = artists ? artists.map((a) => a.trim()).filter(Boolean) : null;
          if (cleaned && cleaned.length > 0) {
            nextTrackOverrides[trackId] = cleaned;
          } else {
            delete nextTrackOverrides[trackId];
          }

          const nextStringOverrides = { ...state.artistStringOverrides };
          if (applyToRawArtist) {
            const rawKey = normalizeArtistKey(applyToRawArtist);
            if (rawKey) {
              if (cleaned && cleaned.length > 0) {
                nextStringOverrides[rawKey] = cleaned;
              } else {
                delete nextStringOverrides[rawKey];
              }
            }
          }

          void savePersistedArtistSplitCache({
            verifiedCommaArtistsCache: state.verifiedCommaArtistsCache,
            trackArtistOverrides: nextTrackOverrides,
            artistStringOverrides: nextStringOverrides,
            knownCommaArtists: state.knownCommaArtists,
          });

          return {
            trackArtistOverrides: nextTrackOverrides,
            artistStringOverrides: nextStringOverrides,
          };
        });
      },

      setArtistStringOverride: (rawArtist, artists) => {
        const rawKey = normalizeArtistKey(rawArtist);
        if (!rawKey) return;
        set((state) => {
          const nextStringOverrides = { ...state.artistStringOverrides };
          const cleaned = artists ? artists.map((a) => a.trim()).filter(Boolean) : null;
          if (cleaned && cleaned.length > 0) {
            nextStringOverrides[rawKey] = cleaned;
          } else {
            delete nextStringOverrides[rawKey];
          }
          void savePersistedArtistSplitCache({
            verifiedCommaArtistsCache: state.verifiedCommaArtistsCache,
            trackArtistOverrides: state.trackArtistOverrides,
            artistStringOverrides: nextStringOverrides,
            knownCommaArtists: state.knownCommaArtists,
          });
          return { artistStringOverrides: nextStringOverrides };
        });
      },

      addKnownCommaArtist: (name) => {
        const trimmed = name.trim();
        const key = normalizeArtistKey(trimmed);
        if (!trimmed || !key || !trimmed.includes(',')) return;
        set((state) => {
          const exists = state.knownCommaArtists.some((k) => normalizeArtistKey(k) === key);
          const nextKnown = exists ? state.knownCommaArtists : [...state.knownCommaArtists, trimmed];
          const nextVerified = {
            ...state.verifiedCommaArtistsCache,
            [key]: {
              isSingleArtist: true,
              canonicalName: trimmed,
              source: 'manual' as const,
              checkedAt: Date.now(),
            },
          };
          void savePersistedArtistSplitCache({
            verifiedCommaArtistsCache: nextVerified,
            trackArtistOverrides: state.trackArtistOverrides,
            artistStringOverrides: state.artistStringOverrides,
            knownCommaArtists: nextKnown,
          });
          return {
            knownCommaArtists: nextKnown,
            verifiedCommaArtistsCache: nextVerified,
          };
        });
      },

      recordVerifiedCommaArtist: (name, entry) => {
        const key = normalizeArtistKey(name);
        if (!key) return;
        set((state) => {
          const nextVerified = {
            ...state.verifiedCommaArtistsCache,
            [key]: entry,
          };
          void savePersistedArtistSplitCache({
            verifiedCommaArtistsCache: nextVerified,
            trackArtistOverrides: state.trackArtistOverrides,
            artistStringOverrides: state.artistStringOverrides,
            knownCommaArtists: state.knownCommaArtists,
          });
          return { verifiedCommaArtistsCache: nextVerified };
        });
      },

      hydrateArtistSplitCache: async () => {
        const persisted = await loadPersistedArtistSplitCache();
        if (!persisted) return;
        set((state) => ({
          verifiedCommaArtistsCache: {
            ...persisted.verifiedCommaArtistsCache,
            ...state.verifiedCommaArtistsCache,
          },
          trackArtistOverrides: {
            ...persisted.trackArtistOverrides,
            ...state.trackArtistOverrides,
          },
          artistStringOverrides: {
            ...persisted.artistStringOverrides,
            ...state.artistStringOverrides,
          },
          knownCommaArtists: Array.from(
            new Set([...(persisted.knownCommaArtists || []), ...state.knownCommaArtists])
          ),
        }));
      },

      toggleAutoFetchArtistImages: () =>
        set((state) => ({ autoFetchArtistImages: !state.autoFetchArtistImages })),
      toggleAutoVerifyCommaArtists: () =>
        set((state) => ({ autoVerifyCommaArtists: !state.autoVerifyCommaArtists })),

      // Track Grid View Customization
      visibleTrackColumns: [
        'order',
        'art',
        'title',
        'album',
        'artist',
        'duration',
        'favorite',
        'addToQueue',
        'playNext',
        'addToPlaylist',
        'actions',
      ],
      trackGridDensity: 'normal',
      mainGridSortState: null,
      setMainGridSortState: (sort) => set({ mainGridSortState: sort }),

      setVisibleTrackColumns: (cols) => set({ visibleTrackColumns: cols }),
      toggleTrackColumn: (col) =>
        set((state) => {
          const exists = state.visibleTrackColumns.includes(col);
          const updated = exists
            ? state.visibleTrackColumns.filter((c) => c !== col)
            : [...state.visibleTrackColumns, col];
          return { visibleTrackColumns: updated };
        }),
      setTrackGridDensity: (density) => set({ trackGridDensity: density }),

      columnOrder: [
        'order',
        'art',
        'title',
        'album',
        'artist',
        'date',
        'genre',
        'duration',
        'favorite',
        'addToQueue',
        'playNext',
        'addToPlaylist',
        'actions',
      ],
      setColumnOrder: (order) => set({ columnOrder: order }),

      showSubArtistUnderTitle: true,
      setShowSubArtistUnderTitle: (show) => set({ showSubArtistUnderTitle: show }),

      // App Updates
      autoCheckUpdates: true,
      latestUpdateResult: null,
      isCheckingUpdate: false,
      toggleAutoCheckUpdates: () =>
        set((state) => ({ autoCheckUpdates: !state.autoCheckUpdates })),
      checkAppUpdate: async (_manual = false) => {
        set({ isCheckingUpdate: true });
        try {
          const result = await fetchLatestRelease();
          set({ latestUpdateResult: result, isCheckingUpdate: false });
          return result;
        } catch (e) {
          set({ isCheckingUpdate: false });
          return null;
        }
      },

      // Shuffle & Repeat
      shuffleEnabled: false,
      repeatMode: 'off',
      setRepeatMode: (mode) => set({ repeatMode: mode, pendingNextCycleQueue: null }),
      shuffleHistory: [],
      originalQueue: [],
      isPlayingFromUserQueue: false,
      pendingNextCycleQueue: null,

      // Per-Device Volume Memory
      rememberPerDeviceVolume: true,
      deviceVolumes: {},
      activeAudioDeviceName: null,
      setRememberPerDeviceVolume: (enabled) => set({ rememberPerDeviceVolume: enabled }),
      setActiveAudioDeviceName: (name) => {
        if (!name) return;
        const { activeAudioDeviceName, rememberPerDeviceVolume, deviceVolumes, volume } = get();
        if (name === activeAudioDeviceName) return;

        const updatedMap = { ...deviceVolumes };
        if (rememberPerDeviceVolume && activeAudioDeviceName) {
          updatedMap[activeAudioDeviceName] = volume;
        }

        if (rememberPerDeviceVolume && updatedMap[name] !== undefined) {
          const targetVol = updatedMap[name];
          set({ activeAudioDeviceName: name, volume: targetVol, deviceVolumes: updatedMap });
          sendThrottledVolume(targetVol);
        } else {
          updatedMap[name] = volume;
          set({ activeAudioDeviceName: name, deviceVolumes: updatedMap });
        }
      },

  // Android Companion P2P Sync
      p2pSyncInfo: null,
      p2pActiveDeviceId: 'desktop',
      p2pConnectedClients: 0,
      p2pPairedClients: [],
      p2pSavedHosts: [],
      statsOnlySync: false,
      peerStatsOnlySync: false,
      isDesktopAudioEnabled: true,
      isCompanionAudioEnabled: false,
      starredDeviceId: 'desktop',
      setStarredDeviceId: (id) => set({ starredDeviceId: id }),
      isPairingModalOpen: false,
      setIsPairingModalOpen: (open) => set({ isPairingModalOpen: open }),
      setP2pSyncInfo: (info) => set({ p2pSyncInfo: info }),
      setP2pConnectedClients: (count) =>
        set((state) => ({
          p2pConnectedClients: count,
          ...(count <= 0
            ? {
                peerStatsOnlySync: false,
                p2pActiveDeviceId: 'desktop',
                isDesktopAudioEnabled: true,
                isCompanionAudioEnabled: false,
                starredDeviceId: 'desktop',
              }
            : state.statsOnlySync || state.peerStatsOnlySync
              ? {
                  p2pActiveDeviceId: 'desktop',
                  isDesktopAudioEnabled: true,
                  isCompanionAudioEnabled: false,
                  starredDeviceId: 'desktop',
                }
              : {}),
        })),
      setP2pActiveDeviceId: (id) => set({ p2pActiveDeviceId: id }),
      setStatsOnlySync: (enabled) =>
        set(() => ({
          statsOnlySync: enabled,
          ...(enabled
            ? {
                p2pActiveDeviceId: 'desktop',
                isDesktopAudioEnabled: true,
                isCompanionAudioEnabled: false,
                starredDeviceId: 'desktop',
              }
            : {}),
        })),
      setPeerStatsOnlySync: (enabled) =>
        set(() => ({
          peerStatsOnlySync: enabled,
          ...(enabled
            ? {
                p2pActiveDeviceId: 'desktop',
                isDesktopAudioEnabled: true,
                isCompanionAudioEnabled: false,
                starredDeviceId: 'desktop',
              }
            : {}),
        })),
      saveRemoteHost: (host) =>
        set((state) => ({
          p2pSavedHosts: [
            host,
            ...state.p2pSavedHosts.filter(
              (h) => h.deviceId !== host.deviceId && !(h.host === host.host && h.port === host.port)
            ),
          ].slice(0, 12),
        })),
      removeRemoteHost: (deviceId) =>
        set((state) => ({
          p2pSavedHosts: state.p2pSavedHosts.filter((h) => h.deviceId !== deviceId),
        })),
      setIsDesktopAudioEnabled: (enabled) => set({ isDesktopAudioEnabled: enabled }),
      setIsCompanionAudioEnabled: (enabled) => set({ isCompanionAudioEnabled: enabled }),
      addP2pPairedClient: (client) =>
        set((state) => ({
          p2pPairedClients: [
            client,
            ...state.p2pPairedClients.filter((c) =>
              client.deviceId && c.deviceId ? c.deviceId !== client.deviceId : c.name !== client.name
            ),
          ],
        })),
      removeP2pPairedClient: (nameOrId) =>
        set((state) => ({
          p2pPairedClients: state.p2pPairedClients.filter(
            (c) => c.name !== nameOrId && c.deviceId !== nameOrId
          ),
        })),
      lastActionTimestampMs: Date.now(),
      setLastActionTimestampMs: (ts) => set({ lastActionTimestampMs: ts }),

      // Playlists
      playlists: [],
      activePlaylistId: null,

      // Track Multi-Selection
      selectedTrackIds: [],
      lastSelectedTrackId: null,
      lyricsFinderTargetTrackIds: null,

      setScanStatusMessage: (msg) => set({ scanStatusMessage: msg }),

      addIncludedDirectory: async (dir) => {
        cancelActiveLibraryOperations();
        const normalized = normalizePath(dir);
        const { includedDirectories, rescanConfiguredLibraries } = get();
        set({
          audioAnalysisProgress: null,
          isScanningReplayGain: false,
          replayGainScanProgress: null,
        });
        if (!includedDirectories.includes(normalized)) {
          const updated = [...includedDirectories, normalized];
          set({ includedDirectories: updated });
          await rescanConfiguredLibraries();
        } else {
          await rescanConfiguredLibraries();
        }
      },

      removeIncludedDirectory: async (dir) => {
        cancelActiveLibraryOperations();
        const { includedDirectories, rescanConfiguredLibraries } = get();
        const updated = includedDirectories.filter((d) => d !== dir);
        set({
          includedDirectories: updated,
          isScanning: false,
          audioAnalysisProgress: null,
          isScanningReplayGain: false,
          replayGainScanProgress: null,
        });
        await rescanConfiguredLibraries();
      },

      addExcludedDirectory: async (dir) => {
        cancelActiveLibraryOperations();
        const normalized = normalizePath(dir);
        const { excludedDirectories, rescanConfiguredLibraries } = get();
        set({
          audioAnalysisProgress: null,
          isScanningReplayGain: false,
          replayGainScanProgress: null,
        });
        if (!excludedDirectories.includes(normalized)) {
          const updated = [...excludedDirectories, normalized];
          set({ excludedDirectories: updated });
          await rescanConfiguredLibraries();
        }
      },

      removeExcludedDirectory: async (dir) => {
        cancelActiveLibraryOperations();
        const { excludedDirectories, rescanConfiguredLibraries } = get();
        const updated = excludedDirectories.filter((d) => d !== dir);
        set({
          excludedDirectories: updated,
          audioAnalysisProgress: null,
          isScanningReplayGain: false,
          replayGainScanProgress: null,
        });
        await rescanConfiguredLibraries();
      },

      rescanConfiguredLibraries: async () => {
        const opGen = cancelActiveLibraryOperations();
        const { includedDirectories, excludedDirectories, setTracks } = get();
        if (includedDirectories.length === 0) {
          setTracks([]);
          set({
            isScanning: false,
            audioAnalysisProgress: null,
            isScanningReplayGain: false,
            replayGainScanProgress: null,
            scanStatusMessage: 'No music folders configured yet.',
          });
          if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__) {
            try {
              await invoke('save_library', { tracks: [] });
            } catch {}
          }
          return;
        }

        set({
          isScanning: true,
          audioAnalysisProgress: null,
          isScanningReplayGain: false,
          replayGainScanProgress: null,
          scanStatusMessage: `Indexing ${includedDirectories.length} directory path(s)...`,
        });

        try {
          if (window.__TAURI_INTERNALS__) {
            const scannedTracks: Track[] = await invoke('scan_libraries', {
              includedDirs: includedDirectories,
              excludedDirs: excludedDirectories,
            });
            if (opGen !== libraryOperationGeneration) {
              return;
            }
            setTracks(scannedTracks);

            if (scannedTracks.length === 0) {
              set({
                isScanning: false,
                scanStatusMessage: `Scan completed: Found 0 audio files. Please ensure your folder contains supported audio files (MP3, FLAC, M4A, WAV, OGG, AAC, AIFF).`,
              });
            } else {
              set({
                isScanning: false,
                scanStatusMessage: `Success! Loaded ${scannedTracks.length} tracks into library.`,
              });
            }

            // Run background audio waveform analysis to detect missing Key & BPM
            const paths = scannedTracks.map((t) => t.path);
            await invoke('analyze_library_audio', { paths });
            if (opGen !== libraryOperationGeneration) {
              return;
            }

            // Auto-scan ReplayGain for any newly added tracks still missing or at 0.00 dB
            const needsRgScan = scannedTracks.some(
              (t) => t.replay_gain_db == null || Math.abs(t.replay_gain_db) < 0.001
            );
            if (needsRgScan && !get().isScanningReplayGain && opGen === libraryOperationGeneration) {
              void get().startReplayGainScan({
                untaggedOnly: true,
                includeZeroDb: true,
                writeToFiles: false,
              });
            }
          } else {
            set({
              isScanning: false,
              scanStatusMessage: 'Running in standard web mode (Tauri filesystem APIs unavailable).',
            });
          }
        } catch (e: any) {
          if (opGen !== libraryOperationGeneration) {
            return;
          }
          console.warn('Rescan libraries error:', e);
          set({
            isScanning: false,
            scanStatusMessage: `Folder scan warning: ${e?.message || String(e)}`,
          });
        }
      },

      refreshConfiguredLibraries: async () => {
        const { includedDirectories, excludedDirectories, setTracks } = get();
        if (includedDirectories.length === 0) {
          set({
            isRefreshingLibrary: false,
            scanStatusMessage: 'No music folders configured yet to refresh.',
          });
          return null;
        }

        set({
          isRefreshingLibrary: true,
          scanStatusMessage: 'Checking included directories for new or missing tracks...',
        });

        try {
          if (window.__TAURI_INTERNALS__) {
            const res: RefreshLibraryResult = await invoke('refresh_libraries', {
              includedDirs: includedDirectories,
              excludedDirs: excludedDirectories,
            });

            setTracks(res.tracks);
            try {
              await invoke('clear_art_cache');
            } catch {}
            invalidateTrackArtCache();
            const updatedInfo = res.updated_count ? `${res.updated_count} metadata updated, ` : '';
            set({
              isRefreshingLibrary: false,
              lastRefreshResult: res,
              scanStatusMessage: `Refresh complete: +${res.added_count} new song(s) indexed, ${updatedInfo}${res.missing_count} missing, ${res.removed_count} purged.`,
            });
            return res;
          } else {
            set({
              isRefreshingLibrary: false,
              scanStatusMessage: 'Refresh unavailable in standard web browser mode.',
            });
            return null;
          }
        } catch (e: any) {
          console.warn('Refresh libraries error:', e);
          set({
            isRefreshingLibrary: false,
            scanStatusMessage: `Refresh warning: ${e?.message || String(e)}`,
          });
          return null;
        }
      },

      purgeMissingTracks: async () => {
        try {
          if (window.__TAURI_INTERNALS__) {
            const res: RefreshLibraryResult = await invoke('purge_missing_tracks');
            get().setTracks(res.tracks);
            set({
              lastRefreshResult: res,
              scanStatusMessage: `Purged ${res.removed_count} missing track(s) from library.`,
            });
          } else {
            const filtered = get().tracks.filter((t) => !t.missing_since);
            get().setTracks(filtered);
          }
        } catch (e: any) {
          console.warn('Purge missing error:', e);
        }
      },

      analyzeAndIndexAudio: async () => {
        try {
          if (window.__TAURI_INTERNALS__) {
            const paths = get().tracks.map((t) => t.path);
            await invoke('analyze_library_audio', { paths });
          }
        } catch (e) {
          console.warn('Audio analysis error:', e);
        }
      },

      clearAudioAnalysis: async () => {
        try {
          if (window.__TAURI_INTERNALS__) {
            const updatedTracks: Track[] = await invoke('clear_library_audio_analysis');
            set({ tracks: updatedTracks });
          } else {
            const reset = get().tracks.map((t) => ({ ...t, bpm: undefined, key: undefined }));
            set({ tracks: reset });
          }
        } catch (e) {
          console.warn('Clear audio analysis error:', e);
        }
      },

      setReplayGainScanProgress: (progress) => set({ replayGainScanProgress: progress }),

      updateTrackReplayGain: (path, gain_db, peak) => {
        set((state) => {
          const enrich = (t: Track) =>
            t.path === path ? { ...t, replay_gain_db: gain_db, replay_gain_peak: peak } : t;
          const updatedTracks = state.tracks.some((t) => t.path === path)
            ? state.tracks.map(enrich)
            : state.tracks;
          const updatedCurrent =
            state.currentTrack?.path === path
              ? { ...state.currentTrack, replay_gain_db: gain_db, replay_gain_peak: peak }
              : state.currentTrack;
          const updatedInfoModal =
            state.infoModalTrack?.path === path
              ? { ...state.infoModalTrack, replay_gain_db: gain_db, replay_gain_peak: peak }
              : state.infoModalTrack;
          const updatedQueue = state.queue.some((t) => t.path === path)
            ? state.queue.map(enrich)
            : state.queue;
          const updatedUserQueue = state.userQueue.some((t) => t.path === path)
            ? state.userQueue.map(enrich)
            : state.userQueue;

          if (state.currentTrack?.path === path && state.isPlaying && window.__TAURI_INTERNALS__) {
            const gain = getEffectiveReplayGain(updatedCurrent, state.replayGainMode, updatedTracks);
            invoke('set_replay_gain', { gainDb: gain }).catch(() => {});
          }

          return {
            tracks: updatedTracks,
            currentTrack: updatedCurrent,
            infoModalTrack: updatedInfoModal,
            queue: updatedQueue,
            userQueue: updatedUserQueue,
          };
        });
      },

      scanTrackReplayGain: async (path, writeToFile = true) => {
        if (!window.__TAURI_INTERNALS__) return null;
        try {
          const results: Array<{
            path: string;
            replay_gain_db: number | null;
            replay_gain_peak: number | null;
            error: string | null;
          }> = await invoke('scan_replaygain_batch', {
            trackPaths: [path],
            writeToFiles: Boolean(writeToFile),
          });

          if (results && results.length > 0 && results[0].replay_gain_db != null) {
            const res = results[0];
            get().updateTrackReplayGain(path, res.replay_gain_db, res.replay_gain_peak);
            await invoke('save_library', { tracks: get().tracks }).catch(() => {});
            return { gain: res.replay_gain_db, peak: res.replay_gain_peak };
          }
          return null;
        } catch (e) {
          console.warn('Single track ReplayGain scan error:', e);
          return null;
        }
      },

      startReplayGainScan: async (options = {}) => {
        const { untaggedOnly = true, includeZeroDb = true, writeToFiles = false, targetPaths } = options;
        const allTracks = get().tracks;
        let targetTracks: Track[];
        if (targetPaths && targetPaths.length > 0) {
          const targetPathSet = new Set(targetPaths);
          targetTracks = allTracks.filter((t) => targetPathSet.has(t.path));
        } else if (untaggedOnly) {
          targetTracks = allTracks.filter((t) => {
            if (t.replay_gain_db == null) return true;
            if (includeZeroDb && Math.abs(t.replay_gain_db) < 0.001) return true;
            return false;
          });
        } else {
          targetTracks = allTracks;
        }

        if (targetTracks.length === 0) {
          set({ isScanningReplayGain: false, replayGainScanProgress: null });
          return;
        }

        const paths = targetTracks.map((t) => t.path);
        set({
          isScanningReplayGain: true,
          replayGainScanProgress: { current: 0, total: paths.length, path: paths[0] },
        });

        try {
          if (window.__TAURI_INTERNALS__) {
            const results: Array<{
              path: string;
              replay_gain_db: number | null;
              replay_gain_peak: number | null;
              error: string | null;
            }> = await invoke('scan_replaygain_batch', {
              trackPaths: paths,
              writeToFiles: Boolean(writeToFiles),
            });

            const resultMap = new Map<string, { gain: number | null; peak: number | null }>();
            results.forEach((r) => {
              if (r.replay_gain_db != null) {
                resultMap.set(r.path, { gain: r.replay_gain_db, peak: r.replay_gain_peak });
              }
            });

            set((state) => {
              const enrich = (t: Track) => {
                const res = resultMap.get(t.path);
                return res ? { ...t, replay_gain_db: res.gain, replay_gain_peak: res.peak } : t;
              };
              const updatedTracks = state.tracks.map(enrich);
              const updatedCurrent = state.currentTrack ? enrich(state.currentTrack) : state.currentTrack;
              const updatedInfoModal = state.infoModalTrack ? enrich(state.infoModalTrack) : state.infoModalTrack;
              const updatedQueue = state.queue.map(enrich);
              const updatedUserQueue = state.userQueue.map(enrich);

              if (updatedCurrent && state.isPlaying && window.__TAURI_INTERNALS__) {
                const gain = getEffectiveReplayGain(updatedCurrent, state.replayGainMode, updatedTracks);
                invoke('set_replay_gain', { gainDb: gain }).catch(() => {});
              }

              return {
                tracks: updatedTracks,
                currentTrack: updatedCurrent,
                infoModalTrack: updatedInfoModal,
                queue: updatedQueue,
                userQueue: updatedUserQueue,
              };
            });

            await invoke('save_library', { tracks: get().tracks });
          }
        } catch (e) {
          console.warn('ReplayGain batch scan error:', e);
        } finally {
          set({ isScanningReplayGain: false, replayGainScanProgress: null });
        }
      },

      cancelReplayGainScan: async () => {
        try {
          if (window.__TAURI_INTERNALS__) {
            await invoke('cancel_replaygain_scan');
          }
        } catch (e) {
          console.warn('Cancel ReplayGain scan error:', e);
        } finally {
          set({ isScanningReplayGain: false, replayGainScanProgress: null });
        }
      },

      setTracks: (tracks) => {
        const safeTracks = Array.isArray(tracks) ? tracks : [];
        const trackMap = new Map<string, Track>();
        safeTracks.forEach((t) => trackMap.set(t.id, t));

        set((state) => {
          let updatedCurrent = state.currentTrack;
          if (updatedCurrent && trackMap.has(updatedCurrent.id)) {
            updatedCurrent = { ...updatedCurrent, ...trackMap.get(updatedCurrent.id)! };
          }
          const updatedQueue = state.queue.map((t) => trackMap.get(t.id) || t);
          const updatedUserQueue = state.userQueue.map((t) => trackMap.get(t.id) || t);

          return {
            tracks: safeTracks,
            currentTrack: updatedCurrent,
            queue: updatedQueue,
            userQueue: updatedUserQueue,
          };
        });
      },

      playTrack: async (track, contextTracks) => {
        const prevTrack = get().currentTrack;
        try {
          const { shuffleEnabled, linkedTracks } = get();
          let baseQueue = contextTracks && contextTracks.length > 0 ? [...contextTracks] : [track];
          if (!baseQueue.some((t) => t.id === track.id)) {
            baseQueue = [track, ...baseQueue];
          }

          // Cluster linked tracks so linked pairs always appear consecutive in queue
          const clusteredQueue = clusterQueueWithLinks(baseQueue, linkedTracks);
          let index = clusteredQueue.findIndex((t) => t.id === track.id);
          if (index === -1) index = 0;

          let newQueue = clusteredQueue;
          let finalIndex = index;
          let savedOriginal = clusteredQueue;

          if (shuffleEnabled) {
            const clusters = groupLinkedTracks(clusteredQueue, linkedTracks, true);
            newQueue = shuffleLinkedClusters(clusters, track.id);
            finalIndex = newQueue.findIndex((t) => t.id === track.id);
            if (finalIndex === -1) finalIndex = 0;
          }

          set({
            originalQueue: savedOriginal,
            queue: newQueue,
            currentIndex: finalIndex,
            currentTrack: track,
            isPlayingFromUserQueue: false,
            pendingNextCycleQueue: null,
            shuffleHistory: [],
            duration: track.duration_secs,
            currentTime: 0,
            isPlaying: true,
          });
        } catch (e) {
          console.warn('Error setting queue in playTrack:', e);
          set({
            currentTrack: track,
            duration: track.duration_secs,
            currentTime: 0,
            isPlaying: true,
          });
        }

        try {
          if (window.__TAURI_INTERNALS__) {
            const crossfade = getEffectiveCrossfadeSecs(
              track,
              prevTrack,
              get().crossfadeDuration,
              get().alwaysGaplessForLinkedSongs,
              get().alwaysGaplessSongIds,
              get().linkedTracks
            );
            await invoke('set_volume', { volume: get().volume });
            await invoke('play_audio', {
              path: track.path,
              replayGainDb: getEffectiveReplayGain(track, get().replayGainMode, get().tracks),
              crossfadeSecs: crossfade,
            });
            // Re-sync after play_audio because AudioCommand::Play clears pending_next
            // in the Rust engine, which would race with the subscriber's earlier set_next_track.
            get().syncNextTrackToBackend();
          }
        } catch (e) {
          console.warn('Rust play_audio error:', e);
        }
      },

      playIndex: async (index) => {
        const { queue } = get();
        if (index >= 0 && index < queue.length) {
          const track = queue[index];
          const prevTrack = get().currentTrack;
          set({
            currentIndex: index,
            currentTrack: track,
            isPlayingFromUserQueue: false,
            pendingNextCycleQueue: null,
            duration: track.duration_secs,
            currentTime: 0,
            isPlaying: true,
          });
          try {
            if (window.__TAURI_INTERNALS__) {
              const crossfade = getEffectiveCrossfadeSecs(
                track,
                prevTrack,
                get().crossfadeDuration,
                get().alwaysGaplessForLinkedSongs,
                get().alwaysGaplessSongIds,
                get().linkedTracks
              );
              await invoke('set_volume', { volume: get().volume });
              await invoke('play_audio', {
                path: track.path,
                replayGainDb: getEffectiveReplayGain(track, get().replayGainMode, get().tracks),
                crossfadeSecs: crossfade,
              });
              // Re-sync after play_audio because AudioCommand::Play clears pending_next.
              get().syncNextTrackToBackend();
            }
          } catch (e) {
            console.warn('Rust play_audio call pending:', e);
          }
        }
      },

      togglePlay: async () => {
        const { isPlaying, currentTrack, queue, playIndex } = get();
        if (!currentTrack) {
          if (queue.length > 0) {
            playIndex(0);
          }
          return;
        }
        if (isPlaying) {
          await get().pause();
        } else {
          await get().resume();
        }
      },

      pause: async () => {
        set({ isPlaying: false });
        try {
          if (window.__TAURI_INTERNALS__) {
            await invoke('pause_audio');
          }
        } catch (e) {
          console.warn('Rust pause_audio error:', e);
        }
      },

      resume: async () => {
        const { currentTrack, queue, playIndex, currentTime, duration, tracks, replayGainMode } = get();
        if (!currentTrack) {
          if (queue.length > 0) {
            playIndex(0);
          }
          return;
        }
        set({ isPlaying: true });
        try {
          if (window.__TAURI_INTERNALS__) {
            await invoke('set_volume', { volume: get().volume });
            const dur = currentTrack.duration_secs || duration || 0;
            if (dur > 0 && currentTime >= dur - 0.5) {
              set({ currentTime: 0 });
              await invoke('play_audio', {
                path: currentTrack.path,
                replayGainDb: getEffectiveReplayGain(currentTrack, replayGainMode, tracks),
              });
              get().syncNextTrackToBackend();
            } else {
              const [, backendDur] = await invoke<[number, number]>('get_playback_position').catch(() => [0, 0]);
              if (backendDur > 0) {
                await invoke('resume_audio');
              } else {
                await invoke('play_audio', {
                  path: currentTrack.path,
                  replayGainDb: getEffectiveReplayGain(currentTrack, replayGainMode, tracks),
                  startPositionSecs: currentTime > 0 ? currentTime : undefined,
                });
                get().syncNextTrackToBackend();
              }
            }
          }
        } catch (e) {
          console.warn('Rust resume_audio error:', e);
        }
      },

      replayCurrentTrack: async () => {
        const {
          currentTrack,
          tracks,
          replayGainMode,
          crossfadeDuration,
          alwaysGaplessForLinkedSongs,
          alwaysGaplessSongIds,
          linkedTracks,
          onTrackFinished,
          volume,
        } = get();
        if (!currentTrack) return;
        onTrackFinished();
        set({
          currentTime: 0,
          duration: currentTrack.duration_secs || 0,
          isPlaying: true,
        });
        try {
          if (window.__TAURI_INTERNALS__) {
            const crossfade = getEffectiveCrossfadeSecs(
              currentTrack,
              currentTrack,
              crossfadeDuration,
              alwaysGaplessForLinkedSongs,
              alwaysGaplessSongIds,
              linkedTracks
            );
            await invoke('set_volume', { volume });
            await invoke('play_audio', {
              path: currentTrack.path,
              replayGainDb: getEffectiveReplayGain(currentTrack, replayGainMode, tracks),
              crossfadeSecs: crossfade,
            });
            get().syncNextTrackToBackend();
          }
        } catch (e) {
          console.warn('Rust play_audio replay error:', e);
        }
      },

      seek: async (seconds) => {
        const { duration, currentTrack } = get();
        const maxSecs = duration > 0 ? duration : (currentTrack?.duration_secs || 0);
        const clamped = maxSecs > 0.5 ? Math.max(0, Math.min(maxSecs - 0.3, seconds)) : Math.max(0, seconds);
        const now = performance.now();
        set({
          currentTime: clamped,
          lastSeekTime: now,
          lastSeekTarget: clamped,
        });
        try {
          await invoke('seek_audio', { positionSecs: clamped });
        } catch (e) {
          console.warn('Rust seek_audio error:', e);
        }
      },

      setVolume: (vol) => {
        const clamped = Math.max(0, Math.min(1, vol));
        const { rememberPerDeviceVolume, activeAudioDeviceName, deviceVolumes } = get();
        if (rememberPerDeviceVolume && activeAudioDeviceName) {
          set({
            volume: clamped,
            deviceVolumes: {
              ...deviceVolumes,
              [activeAudioDeviceName]: clamped,
            },
          });
        } else {
          set({ volume: clamped });
        }
        sendThrottledVolume(clamped);
      },

      nextTrack: async (isUserInitiated = true) => {
        const {
          userQueue,
          currentIndex,
          queue,
          repeatMode,
          shuffleEnabled,
          pendingNextCycleQueue,
          linkedTracks,
          playIndex,
          onTrackFinished,
          replayCurrentTrack,
          sleepTimer,
          pause,
        } = get();
        if (!isUserInitiated && sleepTimer.active && sleepTimer.mode === 'tracks' && sleepTimer.remainingTracks <= 1) {
          pause();
          set({
            sleepTimer: {
              active: false,
              mode: 'tracks',
              remainingSeconds: 0,
              remainingTracks: 0,
            },
          });
          return;
        }
        onTrackFinished();

        if (repeatMode === 'one') {
          if (isUserInitiated) {
            set({ repeatMode: 'all', pendingNextCycleQueue: null });
          } else {
            replayCurrentTrack();
            return;
          }
        }

        // Priority User Queue takes precedence over context queue
        if (userQueue.length > 0) {
          const nextUserTrack = userQueue[0];
          const remainingUserQueue = userQueue.slice(1);
          const prevTrack = get().currentTrack;
          set({
            userQueue: remainingUserQueue,
            currentTrack: nextUserTrack,
            isPlayingFromUserQueue: true,
            duration: nextUserTrack.duration_secs,
            currentTime: 0,
            isPlaying: true,
          });
          try {
            const crossfade = getEffectiveCrossfadeSecs(
              nextUserTrack,
              prevTrack,
              get().crossfadeDuration,
              get().alwaysGaplessForLinkedSongs,
              get().alwaysGaplessSongIds,
              get().linkedTracks
            );
            await invoke('play_audio', {
              path: nextUserTrack.path,
              replayGainDb: getEffectiveReplayGain(nextUserTrack, get().replayGainMode, get().tracks),
              crossfadeSecs: crossfade,
            });
            get().syncNextTrackToBackend();
          } catch (e) {
            console.warn('Rust play_audio error:', e);
          }
          return;
        }

        if (queue.length === 0) return;

        const effectiveRepeatMode = repeatMode === 'one' ? 'all' : repeatMode;
        const nextIdx = currentIndex + 1;
        if (nextIdx >= queue.length) {
          if (effectiveRepeatMode === 'all') {
            if (shuffleEnabled && queue.length > 1) {
              const nextCycle =
                pendingNextCycleQueue && pendingNextCycleQueue.length === queue.length
                  ? pendingNextCycleQueue
                  : buildReshuffledCycle(queue, linkedTracks, get().currentTrack?.id);
              set({
                queue: nextCycle,
                pendingNextCycleQueue: null,
                shuffleHistory: [],
                isPlayingFromUserQueue: false,
              });
            } else {
              set({ pendingNextCycleQueue: null, isPlayingFromUserQueue: false });
            }
            playIndex(0);
          } else {
            // repeatMode === 'off': stop at end
            set({ isPlaying: false, currentTime: 0, pendingNextCycleQueue: null });
            try {
              await invoke('pause_audio');
            } catch (e) {
              console.warn('Rust pause error:', e);
            }
          }
        } else {
          playIndex(nextIdx);
        }
      },

      previousTrack: () => {
        const {
          currentIndex,
          queue,
          currentTime,
          seek,
          playIndex,
          repeatMode,
          isPlayingFromUserQueue,
        } = get();
        if (currentTime > 3) {
          seek(0);
          return;
        }
        if (repeatMode === 'one') {
          set({ repeatMode: 'all', pendingNextCycleQueue: null });
        }
        if (queue.length === 0) return;

        if (isPlayingFromUserQueue) {
          const resumeIdx = currentIndex >= 0 && currentIndex < queue.length ? currentIndex : queue.length - 1;
          playIndex(resumeIdx);
          return;
        }

        const prevIdx = currentIndex > 0 ? currentIndex - 1 : queue.length - 1;
        playIndex(prevIdx);
      },

      addToQueue: (track) => {
        set((state) => ({
          userQueue: [...state.userQueue, track],
        }));
      },

      playNext: (track) => {
        set((state) => ({
          userQueue: [track, ...state.userQueue],
        }));
      },

      removeFromUserQueue: (index) => {
        set((state) => ({
          userQueue: state.userQueue.filter((_, i) => i !== index),
        }));
      },

      reorderUserQueue: (fromIndex, toIndex) => {
        set((state) => {
          const len = state.userQueue.length;
          if (
            fromIndex < 0 ||
            fromIndex >= len ||
            toIndex < 0 ||
            toIndex >= len ||
            fromIndex === toIndex
          ) {
            return state;
          }
          const newUserQueue = [...state.userQueue];
          const [moved] = newUserQueue.splice(fromIndex, 1);
          newUserQueue.splice(toIndex, 0, moved);
          return { userQueue: newUserQueue, lastActionTimestampMs: Date.now() };
        });
      },

      reorderContextQueue: (fromOffset, toOffset) => {
        if (fromOffset < 0 || toOffset < 0 || fromOffset === toOffset) return;
        const { queue, currentIndex } = get();
        const base = currentIndex >= 0 && currentIndex < queue.length ? currentIndex + 1 : 0;
        const absoluteFrom = base + fromOffset;
        const absoluteTo = base + toOffset;
        if (
          absoluteFrom < 0 ||
          absoluteFrom >= queue.length ||
          absoluteTo < 0 ||
          absoluteTo >= queue.length
        ) {
          return;
        }
        const updated = [...queue];
        const [moved] = updated.splice(absoluteFrom, 1);
        updated.splice(absoluteTo, 0, moved);
        set({ queue: updated, pendingNextCycleQueue: null, lastActionTimestampMs: Date.now() });
      },

      reshuffleUpcomingContext: () => {
        const { queue, currentIndex, linkedTracks, isPlayingFromUserQueue } = get();
        if (queue.length <= 1) return;

        if (currentIndex < 0 || currentIndex >= queue.length) {
          const clusters = groupLinkedTracks(queue, linkedTracks);
          const shuffled = shuffleLinkedClusters(clusters);
          set({ queue: shuffled, pendingNextCycleQueue: null, lastActionTimestampMs: Date.now() });
          return;
        }

        if (currentIndex >= queue.length - 1) return;

        // Keep the current track and any linked followers immediately chained to it pinned
        let splitIdx = currentIndex + 1;
        if (!isPlayingFromUserQueue) {
          while (
            splitIdx < queue.length &&
            linkedTracks[queue[splitIdx - 1].id]?.includes(queue[splitIdx].id)
          ) {
            splitIdx += 1;
          }
        }
        if (splitIdx >= queue.length - 1) return;

        const head = queue.slice(0, splitIdx);
        const upcoming = queue.slice(splitIdx);
        const clusters = groupLinkedTracks(upcoming, linkedTracks);
        const shuffled = shuffleLinkedClusters(clusters);
        set({ queue: [...head, ...shuffled], pendingNextCycleQueue: null, lastActionTimestampMs: Date.now() });
      },

      clearUserQueue: () => set({ userQueue: [] }),

      clearQueue: () => {
        set({
          queue: [],
          userQueue: [],
          originalQueue: [],
          pendingNextCycleQueue: null,
          shuffleHistory: [],
          isPlayingFromUserQueue: false,
          currentIndex: -1,
          currentTrack: null,
          isPlaying: false,
          currentTime: 0,
          duration: 0,
        });
        if (window.__TAURI_INTERNALS__) {
          invoke('stop_audio').catch((e) => console.warn('Rust stop_audio error:', e));
        }
      },

      setQueue: (newQueue) => set({ queue: newQueue }),

      toggleLikeTrack: (trackId) => {
        set((state) => {
          const liked = state.likedTrackIds.includes(trackId);
          const newLiked = liked
            ? state.likedTrackIds.filter((id) => id !== trackId)
            : [...state.likedTrackIds, trackId];

          if (state.activePlaylistId === '__liked__' || state.activePlaylistId === 'liked') {
            if (liked) {
              // Unliking while in liked playlist
              const newOriginalQueue = state.originalQueue.filter((t) => t.id !== trackId);
              const removeIdx = state.queue.findIndex((t) => t.id === trackId);
              const newQueue = state.queue.filter((t) => t.id !== trackId);
              let newCurrentIndex = state.currentIndex;
              if (removeIdx !== -1) {
                if (removeIdx < state.currentIndex) {
                  newCurrentIndex = Math.max(0, state.currentIndex - 1);
                } else if (removeIdx === state.currentIndex) {
                  newCurrentIndex = Math.min(newCurrentIndex, Math.max(0, newQueue.length - 1));
                }
              }
              return {
                likedTrackIds: newLiked,
                originalQueue: newOriginalQueue,
                queue: newQueue,
                currentIndex: newCurrentIndex,
              };
            } else {
              // Liking a track while in liked playlist
              const addedTrack = state.tracks.find((t) => t.id === trackId);
              if (addedTrack) {
                const newOriginalQueue = [...state.originalQueue, addedTrack];
                const newQueue = [...state.queue];
                if (state.shuffleEnabled) {
                  const minIdx = Math.max(0, state.currentIndex + 1);
                  const insertIdx = minIdx + Math.floor(Math.random() * (newQueue.length - minIdx + 1));
                  newQueue.splice(insertIdx, 0, addedTrack);
                } else {
                  newQueue.push(addedTrack);
                }
                return {
                  likedTrackIds: newLiked,
                  originalQueue: newOriginalQueue,
                  queue: newQueue,
                };
              }
            }
          }

          return { likedTrackIds: newLiked };
        });
      },

      setActiveTab: (tab) =>
        set((state) => ({
          activeTab: tab,
          previousTab:
            tab === 'lyrics' && state.activeTab !== 'lyrics'
              ? state.activeTab
              : state.previousTab,
          infoModalTrack: null,
        })),

      setSearchQuery: (query) => set({ searchQuery: query }),

      setShowLyricsFullscreen: (show) =>
        set((state) => ({
          showLyricsFullscreen: show,
          activeTab:
            !show && state.activeTab === 'lyrics'
              ? state.previousTab && state.previousTab !== 'lyrics'
                ? state.previousTab
                : 'library'
              : state.activeTab,
        })),

      setLrclibAutoFetch: (enabled) => set({ lrclibAutoFetch: enabled }),
      setPreferOnlineLyrics: (enabled) => set({ preferOnlineLyrics: enabled }),

      toggleRomanization: () =>
        set((state) => {
          const next = !state.isRomanizationEnabled;
          if (!next) {
            terminateRomanizerWorker();
          }
          return { isRomanizationEnabled: next };
        }),
      setRomanizationMode: (mode) => set({ romanizationMode: mode }),

      toggleTranslation: () => set((state) => ({ isTranslationEnabled: !state.isTranslationEnabled })),
      setTranslationMode: (mode) => set({ translationMode: mode }),
      setTargetTranslationLanguage: (lang) => set({ targetTranslationLanguage: lang }),

      toggleShowAudioSpecs: () => set((state) => ({ showAudioSpecs: !state.showAudioSpecs })),

      toggleShowAudioSpecsInLibrary: () =>
        set((state) => ({ showAudioSpecsInLibrary: !state.showAudioSpecsInLibrary })),

      setInfoModalTrack: (track) => set({ infoModalTrack: track }),
      setLyricsFontSizePreset: (preset) => set({ lyricsFontSizePreset: preset }),
      setLyricsFontSize: (size) => set({ lyricsFontSize: size }),
      setLyricsArtScale: (scale) => set({ lyricsArtScale: scale }),
      setLyricsFontFamily: (font) => set({ lyricsFontFamily: font }),
      setLyricsAnimationStyle: (style) => set({ lyricsAnimationStyle: style }),
      toggleWavySeekbar: () => set((state) => ({ isWavySeekbarEnabled: !state.isWavySeekbarEnabled })),
      toggleAutoEmbedLyrics: () => set((state) => ({ autoEmbedLyrics: !state.autoEmbedLyrics })),
      togglePreferWordSyncedLyrics: () => set((state) => ({ preferWordSyncedLyrics: !state.preferWordSyncedLyrics })),
      toggleInferWordSyncedLyrics: () => set((state) => ({ inferWordSyncedLyrics: !state.inferWordSyncedLyrics })),

      toggleAutoHideLyricsControls: () => set((state) => ({ autoHideLyricsControls: !state.autoHideLyricsControls })),

      toggleStatsCollection: () => set((state) => ({ isStatsCollectionEnabled: !state.isStatsCollectionEnabled })),

      // Shuffle & Repeat
      toggleShuffle: () =>
        set((state) => {
          const newShuffle = !state.shuffleEnabled;
          if (newShuffle) {
            const currentObj = state.currentTrack;
            const sourceQueue = state.queue.length > 0 ? state.queue : state.tracks;
            const clusters = groupLinkedTracks(sourceQueue, state.linkedTracks);
            if (state.isPlayingFromUserQueue || !currentObj) {
              const shuffledQueue = shuffleLinkedClusters(clusters);
              return {
                shuffleEnabled: true,
                originalQueue: [...sourceQueue],
                queue: shuffledQueue,
                currentIndex: -1,
                pendingNextCycleQueue: null,
                shuffleHistory: [],
              };
            }
            const shuffledQueue = shuffleLinkedClusters(clusters, currentObj.id);
            const foundIdx = shuffledQueue.findIndex((t) => t.id === currentObj.id);
            return {
              shuffleEnabled: true,
              originalQueue: [...sourceQueue],
              queue: shuffledQueue,
              currentIndex: foundIdx,
              pendingNextCycleQueue: null,
              shuffleHistory: [],
            };
          } else {
            const rawOrig = state.originalQueue.length > 0 ? state.originalQueue : state.queue;
            const orig = clusterQueueWithLinks(rawOrig, state.linkedTracks);
            if (state.isPlayingFromUserQueue) {
              const anchorTrack =
                state.currentIndex >= 0 && state.currentIndex < state.queue.length
                  ? state.queue[state.currentIndex]
                  : null;
              const restoredIdx = anchorTrack ? orig.findIndex((t) => t.id === anchorTrack.id) : -1;
              return {
                shuffleEnabled: false,
                queue: orig,
                currentIndex: restoredIdx,
                originalQueue: [],
                pendingNextCycleQueue: null,
                shuffleHistory: [],
              };
            }
            const restoredIdx = state.currentTrack
              ? orig.findIndex((t) => t.id === state.currentTrack?.id)
              : 0;
            return {
              shuffleEnabled: false,
              queue: orig,
              currentIndex: restoredIdx >= 0 ? restoredIdx : orig.length > 0 ? 0 : -1,
              originalQueue: [],
              pendingNextCycleQueue: null,
              shuffleHistory: [],
            };
          }
        }),

      cycleRepeatMode: () =>
        set((state) => {
          const modes: RepeatMode[] = ['off', 'all', 'one'];
          const currentIdx = modes.indexOf(state.repeatMode);
          const nextMode = modes[(currentIdx + 1) % modes.length];
          return { repeatMode: nextMode, pendingNextCycleQueue: null };
        }),

      // Playlist actions
      createPlaylist: (name) => {
        const id = `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        set((state) => ({
          playlists: [...state.playlists, { id, name, trackIds: [], createdAt: Date.now() }],
        }));
      },

      deletePlaylist: (id) => {
        set((state) => ({
          playlists: state.playlists.filter((p) => p.id !== id),
          activePlaylistId: state.activePlaylistId === id ? null : state.activePlaylistId,
        }));
      },

      renamePlaylist: (id, name) => {
        set((state) => ({
          playlists: state.playlists.map((p) => (p.id === id ? { ...p, name } : p)),
        }));
      },

      updatePlaylistCover: (id, customCoverUri) => {
        set((state) => ({
          playlists: state.playlists.map((p) =>
            p.id === id ? { ...p, customCoverUri: customCoverUri || undefined } : p
          ),
          lastActionTimestampMs: Date.now(),
        }));
      },

      addTrackToPlaylist: (playlistId, trackId) => {
        set((state) => {
          const playlist = state.playlists.find((p) => p.id === playlistId);
          if (!playlist || playlist.trackIds.includes(trackId)) {
            return state;
          }
          const updatedPlaylists = state.playlists.map((p) =>
            p.id === playlistId ? { ...p, trackIds: [...p.trackIds, trackId] } : p
          );

          if (state.activePlaylistId === playlistId) {
            const addedTrack = state.tracks.find((t) => t.id === trackId);
            if (addedTrack) {
              const newOriginal = [...state.originalQueue, addedTrack];
              const newQueue = [...state.queue];
              if (state.shuffleEnabled) {
                const minIdx = Math.max(0, state.currentIndex + 1);
                const insertIdx = minIdx + Math.floor(Math.random() * (newQueue.length - minIdx + 1));
                newQueue.splice(insertIdx, 0, addedTrack);
              } else {
                newQueue.push(addedTrack);
              }
              return {
                playlists: updatedPlaylists,
                originalQueue: newOriginal,
                queue: newQueue,
              };
            }
          }

          return { playlists: updatedPlaylists };
        });
      },

      addTracksToPlaylist: (playlistId, trackIds) => {
        set((state) => {
          const playlist = state.playlists.find((p) => p.id === playlistId);
          if (!playlist) return state;
          const existingSet = new Set(playlist.trackIds);
          const toAdd: string[] = [];
          for (const tid of trackIds) {
            if (!existingSet.has(tid)) {
              existingSet.add(tid);
              toAdd.push(tid);
            }
          }
          if (toAdd.length === 0) return state;

          const updatedPlaylists = state.playlists.map((p) =>
            p.id === playlistId ? { ...p, trackIds: [...p.trackIds, ...toAdd] } : p
          );

          if (state.activePlaylistId === playlistId) {
            const trackMap = new Map<string, Track>();
            for (const t of state.tracks) {
              trackMap.set(t.id, t);
            }
            const addedTracks = toAdd
              .map((tid) => trackMap.get(tid))
              .filter((t): t is Track => Boolean(t));

            if (addedTracks.length > 0) {
              const newOriginal = [...state.originalQueue, ...addedTracks];
              const newQueue = [...state.queue];
              if (state.shuffleEnabled) {
                const shuffledAdded = [...addedTracks];
                for (let i = shuffledAdded.length - 1; i > 0; i--) {
                  const j = Math.floor(Math.random() * (i + 1));
                  [shuffledAdded[i], shuffledAdded[j]] = [shuffledAdded[j], shuffledAdded[i]];
                }
                const minIdx = Math.max(0, state.currentIndex + 1);
                const insertIdx = minIdx + Math.floor(Math.random() * (newQueue.length - minIdx + 1));
                newQueue.splice(insertIdx, 0, ...shuffledAdded);
              } else {
                newQueue.push(...addedTracks);
              }
              return {
                playlists: updatedPlaylists,
                originalQueue: newOriginal,
                queue: newQueue,
              };
            }
          }

          return { playlists: updatedPlaylists };
        });
      },

      removeTrackFromPlaylist: (playlistId, trackId) => {
        set((state) => {
          const updatedPlaylists = state.playlists.map((p) =>
            p.id === playlistId
              ? { ...p, trackIds: p.trackIds.filter((id) => id !== trackId) }
              : p
          );

          if (state.activePlaylistId === playlistId) {
            const newOriginalQueue = state.originalQueue.filter((t) => t.id !== trackId);
            const removeIdx = state.queue.findIndex((t) => t.id === trackId);
            const newQueue = state.queue.filter((t) => t.id !== trackId);
            let newCurrentIndex = state.currentIndex;
            if (removeIdx !== -1) {
              if (removeIdx < state.currentIndex) {
                newCurrentIndex = Math.max(0, state.currentIndex - 1);
              } else if (removeIdx === state.currentIndex) {
                newCurrentIndex = Math.min(newCurrentIndex, Math.max(0, newQueue.length - 1));
              }
            }
            return {
              playlists: updatedPlaylists,
              originalQueue: newOriginalQueue,
              queue: newQueue,
              currentIndex: newCurrentIndex,
            };
          }

          return { playlists: updatedPlaylists };
        });
      },

      reorderPlaylistTracks: (playlistId, fromIdx, toIdx) => {
        set((state) => ({
          playlists: state.playlists.map((p) => {
            if (p.id !== playlistId) return p;
            const newTrackIds = [...p.trackIds];
            const [moved] = newTrackIds.splice(fromIdx, 1);
            newTrackIds.splice(toIdx, 0, moved);
            return { ...p, trackIds: newTrackIds };
          }),
        }));
      },

      setActivePlaylistId: (id) => set({ activePlaylistId: id }),

      syncIncomingPlaylists: (incomingPlaylists: any[]) => {
        if (!Array.isArray(incomingPlaylists)) return;
        const allTracks = get().tracks || [];
        const trackLookup = new Map<string, string>();
        for (const t of allTracks) {
          const fn = (t.path || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase();
          if (fn) {
            trackLookup.set(fn, t.id);
            const fnWithoutExt = fn.substring(0, fn.lastIndexOf('.')) || fn;
            trackLookup.set(fnWithoutExt, t.id);
          }
          const tit = (t.title || '').toLowerCase().trim();
          if (tit) trackLookup.set(tit, t.id);
          const artist = (t.artist || '').toLowerCase().trim();
          if (tit && artist) trackLookup.set(`${artist} - ${tit}`, t.id);
        }

        const currentPlaylists = get().playlists || [];
        const updated = [...currentPlaylists];

        for (const inc of incomingPlaylists) {
          const resolvedIds: string[] = [];
          if (Array.isArray(inc.tracks)) {
            for (const item of inc.tracks) {
              const fn = (item.filename || '').toLowerCase().trim();
              const fnWithoutExt = fn.substring(0, fn.lastIndexOf('.')) || fn;
              const tit = (item.title || '').toLowerCase().trim();
              const artist = (item.artist || '').toLowerCase().trim();
              const matchedId =
                (fn ? trackLookup.get(fn) : null) ||
                (fnWithoutExt ? trackLookup.get(fnWithoutExt) : null) ||
                (tit && artist ? trackLookup.get(`${artist} - ${tit}`) : null) ||
                (tit ? trackLookup.get(tit) : null);
              if (matchedId && !resolvedIds.includes(matchedId)) {
                resolvedIds.push(matchedId);
              }
            }
          }

          const existingIdx = updated.findIndex(
            (p) => p.id === inc.id || p.name.toLowerCase() === (inc.name || '').toLowerCase()
          );

          let targetCover: string | undefined =
            existingIdx !== -1 ? updated[existingIdx]?.customCoverUri : undefined;
          if (inc.customCoverUri === null) {
            targetCover = undefined;
          } else if (typeof inc.customCoverUri === 'string' && inc.customCoverUri.trim() !== '') {
            targetCover = inc.customCoverUri;
          }

          if (existingIdx !== -1) {
            const existing = updated[existingIdx];
            let newTrackIds = existing.trackIds || [];
            if (resolvedIds.length > 0) {
              newTrackIds = Array.from(new Set([...newTrackIds, ...resolvedIds]));
            }
            updated[existingIdx] = {
              ...existing,
              name: inc.name || existing.name,
              trackIds: newTrackIds,
              customCoverUri: targetCover,
            };
          } else {
            updated.push({
              id: inc.id || `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              name: inc.name,
              trackIds: resolvedIds,
              createdAt: inc.createdAt || Date.now(),
              customCoverUri: targetCover,
            });
          }
        }
        set({ playlists: updated, lastActionTimestampMs: Date.now() });
      },

      // Track Multi-Selection actions
      setSelectedTrackIds: (ids) => set({ selectedTrackIds: ids }),

      setLyricsFinderTargetTrackIds: (ids) =>
        set({
          lyricsFinderTargetTrackIds: ids && ids.length > 0 ? Array.from(new Set(ids)) : null,
        }),

      openLyricsFinderForTracks: (ids) => {
        const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
        try {
          sessionStorage.setItem('prism_settings_initial_category', 'lyrics');
          sessionStorage.setItem('prism_settings_focus_section', 'lyrics_finder');
        } catch {}
        set({
          lyricsFinderTargetTrackIds: uniqueIds.length > 0 ? uniqueIds : null,
          selectedTrackIds: [],
          lastSelectedTrackId: null,
          activeTab: 'settings',
          infoModalTrack: null,
        });
      },

      selectSingleTrack: (trackId) =>
        set({ selectedTrackIds: [trackId], lastSelectedTrackId: trackId }),

      toggleSelectTrack: (trackId) =>
        set((state) => {
          const isSelected = state.selectedTrackIds.includes(trackId);
          const next = isSelected
            ? state.selectedTrackIds.filter((id) => id !== trackId)
            : [...state.selectedTrackIds, trackId];
          return { selectedTrackIds: next, lastSelectedTrackId: trackId };
        }),

      selectTrackRange: (targetTrackId, currentTrackList, isAdditive = false) =>
        set((state) => {
          if (!currentTrackList || currentTrackList.length === 0) return state;
          const targetIdx = currentTrackList.findIndex((t) => t.id === targetTrackId);
          if (targetIdx === -1) return state;

          let anchorIdx = 0;
          if (state.lastSelectedTrackId) {
            const foundAnchor = currentTrackList.findIndex((t) => t.id === state.lastSelectedTrackId);
            if (foundAnchor !== -1) {
              anchorIdx = foundAnchor;
            }
          }

          const start = Math.min(anchorIdx, targetIdx);
          const end = Math.max(anchorIdx, targetIdx);
          const rangeIds = currentTrackList.slice(start, end + 1).map((t) => t.id);

          if (isAdditive) {
            const combined = Array.from(new Set([...state.selectedTrackIds, ...rangeIds]));
            return { selectedTrackIds: combined };
          }

          return {
            selectedTrackIds: rangeIds,
            lastSelectedTrackId: state.lastSelectedTrackId || currentTrackList[anchorIdx]?.id || targetTrackId,
          };
        }),

      selectAllTracks: (tracks) =>
        set({
          selectedTrackIds: tracks.map((t) => t.id),
          lastSelectedTrackId: tracks.length > 0 ? tracks[0].id : null,
        }),

      clearSelection: () => set({ selectedTrackIds: [], lastSelectedTrackId: null }),

      // Batch actions
      addTracksToQueue: (tracks) =>
        set((state) => ({
          userQueue: [...state.userQueue, ...tracks],
        })),

      playNextTracks: (tracks) =>
        set((state) => ({
          userQueue: [...tracks, ...state.userQueue],
        })),

      likeMultipleTracks: (trackIds, like) =>
        set((state) => {
          const currentSet = new Set(state.likedTrackIds);
          if (like) {
            trackIds.forEach((id) => currentSet.add(id));
          } else {
            trackIds.forEach((id) => currentSet.delete(id));
          }
          return { likedTrackIds: Array.from(currentSet) };
        }),

      removeTracksFromPlaylist: (playlistId, trackIds) =>
        set((state) => {
          const removeSet = new Set(trackIds);
          const updatedPlaylists = state.playlists.map((p) =>
            p.id === playlistId
              ? { ...p, trackIds: p.trackIds.filter((id) => !removeSet.has(id)) }
              : p
          );

          if (state.activePlaylistId === playlistId) {
            const newOriginalQueue = state.originalQueue.filter((t) => !removeSet.has(t.id));
            const newQueue = state.queue.filter((t) => !removeSet.has(t.id));

            let newCurrentIndex = state.currentIndex;
            if (state.currentIndex >= 0 && state.currentIndex < state.queue.length) {
              let removedBefore = 0;
              for (let i = 0; i < state.currentIndex; i++) {
                if (removeSet.has(state.queue[i].id)) {
                  removedBefore++;
                }
              }
              newCurrentIndex = Math.max(0, state.currentIndex - removedBefore);
              const currentWasRemoved = state.currentTrack
                ? removeSet.has(state.currentTrack.id)
                : removeSet.has(state.queue[state.currentIndex].id);
              if (currentWasRemoved) {
                newCurrentIndex = Math.min(newCurrentIndex, Math.max(0, newQueue.length - 1));
              }
            }

            return {
              playlists: updatedPlaylists,
              originalQueue: newOriginalQueue,
              queue: newQueue,
              currentIndex: newCurrentIndex,
            };
          }

          return { playlists: updatedPlaylists };
        }),

      playPlaylistNext: (playlistId) => {
        const { tracks, playlists, likedTrackIds, currentTrack, playTrack, shuffleEnabled, linkedTracks } = get();
        const targetTracks = resolvePlaylistTracks(playlistId, tracks, playlists, likedTrackIds);
        if (targetTracks.length === 0) return;

        if (!currentTrack) {
          playTrack(targetTracks[0], targetTracks);
          return;
        }

        const existingIndex = targetTracks.findIndex((t) => t.id === currentTrack.id);
        const baseQueue = existingIndex !== -1 ? targetTracks : [currentTrack, ...targetTracks];
        const clustered = clusterQueueWithLinks(baseQueue, linkedTracks);

        let finalQueue = clustered;
        if (shuffleEnabled) {
          const clusters = groupLinkedTracks(clustered, linkedTracks, true);
          finalQueue = shuffleLinkedClusters(clusters, currentTrack.id);
        }
        const finalIndex = Math.max(0, finalQueue.findIndex((t) => t.id === currentTrack.id));

        set({
          queue: finalQueue,
          originalQueue: clustered,
          currentIndex: finalIndex,
          isPlayingFromUserQueue: false,
          pendingNextCycleQueue: null,
          shuffleHistory: [],
        });
      },

      addPlaylistToQueue: (playlistId) => {
        const { tracks, playlists, likedTrackIds, currentTrack, playTrack } = get();
        const targetTracks = resolvePlaylistTracks(playlistId, tracks, playlists, likedTrackIds);
        if (targetTracks.length === 0) return;

        if (!currentTrack) {
          playTrack(targetTracks[0], targetTracks);
        } else {
          set((state) => ({
            userQueue: [...state.userQueue, ...targetTracks],
          }));
        }
      },

      toggleShowDemoStats: () => set((state) => ({ showDemoStats: !state.showDemoStats })),

      toggleAnonymizeStats: () => set((state) => ({ anonymizeStats: !state.anonymizeStats })),

      generateDemoPlaylists: () => {
        const { tracks, playlists } = get();
        const demoThemes = [
          { name: '🌙 Midnight Synthwave', desc: 'Retrowave, synthpop & night driving' },
          { name: '⚡ High-Energy Flow', desc: 'Uptempo electronic & workout beats' },
          { name: '☕ Lo-Fi Chill & Focus', desc: 'Mellow ambient & study vibes' },
          { name: '✨ Audiophile Mastercuts', desc: 'Lossless hi-res acoustic & orchestral references' },
        ];
        const newPlaylists = [...playlists];
        demoThemes.forEach((theme, idx) => {
          if (!newPlaylists.some((p) => p.name === theme.name)) {
            let trackIds: string[] = [];
            if (tracks.length > 0) {
              const start = (idx * 3) % tracks.length;
              const count = Math.min(6, tracks.length);
              const slice = tracks.slice(start, start + count);
              trackIds = slice.length > 0 ? slice.map((t) => t.id) : tracks.slice(0, 4).map((t) => t.id);
            }
            newPlaylists.push({
              id: `pl-demo-${Date.now()}-${idx}`,
              name: theme.name,
              trackIds,
              createdAt: Date.now() - (idx + 1) * 86400000 * 2,
            });
          }
        });
        set({ playlists: newPlaylists });
      },

      startSleepTimer: (mode, value) => {
        if (mode === 'time') {
          set({
            sleepTimer: {
              active: true,
              mode: 'time',
              remainingSeconds: value * 60,
              remainingTracks: 0,
            },
          });
        } else {
          set({
            sleepTimer: {
              active: true,
              mode: 'tracks',
              remainingSeconds: 0,
              remainingTracks: value,
            },
          });
        }
      },

      cancelSleepTimer: () => {
        set({
          sleepTimer: {
            active: false,
            mode: 'time',
            remainingSeconds: 0,
            remainingTracks: 0,
          },
        });
      },

      tickSleepTimerSecond: () => {
        const { sleepTimer, pause } = get();
        if (!sleepTimer.active || sleepTimer.mode !== 'time') return;
        if (sleepTimer.remainingSeconds <= 1) {
          pause();
          set({
            sleepTimer: {
              active: false,
              mode: 'time',
              remainingSeconds: 0,
              remainingTracks: 0,
            },
          });
        } else {
          set({
            sleepTimer: {
              ...sleepTimer,
              remainingSeconds: sleepTimer.remainingSeconds - 1,
            },
          });
        }
      },

      onTrackFinished: () => {
        set((state) => ({ trackFinishCount: state.trackFinishCount + 1 }));
        const { sleepTimer, pause } = get();
        if (!sleepTimer.active || sleepTimer.mode !== 'tracks') return;
        if (sleepTimer.remainingTracks <= 1) {
          pause();
          set({
            sleepTimer: {
              active: false,
              mode: 'tracks',
              remainingSeconds: 0,
              remainingTracks: 0,
            },
          });
        } else {
          set({
            sleepTimer: {
              ...sleepTimer,
              remainingTracks: sleepTimer.remainingTracks - 1,
            },
          });
        }
      },

      wipeDataAndReset: async () => {
        set({
          tracks: [],
          queue: [],
          userQueue: [],
          currentIndex: -1,
          currentTrack: null,
          isPlaying: false,
          currentTime: 0,
          duration: 0,
          likedTrackIds: [],
          includedDirectories: [],
          excludedDirectories: [],
          searchQuery: '',
          playlists: [],
          activePlaylistId: null,
          sleepTimer: {
            active: false,
            mode: 'time',
            remainingSeconds: 0,
            remainingTracks: 0,
          },
        });
        try {
          if (window.__TAURI_INTERNALS__) {
            await invoke('save_library', { tracks: [] });
            await invoke('pause_audio');
          }
        } catch (e) {
          console.warn('Wipe data error:', e);
        }
      },
    }),
    {
      name: 'prism-music-player-store',
      storage: optimizedPersistStorage,
      partialize: (state) => ({
        likedTrackIds: state.likedTrackIds,
        volume: state.volume,
        rememberPerDeviceVolume: state.rememberPerDeviceVolume,
        deviceVolumes: state.deviceVolumes,
        activeAudioDeviceName: state.activeAudioDeviceName,
        p2pPairedClients: state.p2pPairedClients,
        p2pSavedHosts: state.p2pSavedHosts,
        statsOnlySync: state.statsOnlySync,
        showAudioSpecs: state.showAudioSpecs,
        showAudioSpecsInLibrary: state.showAudioSpecsInLibrary,
        isRomanizationEnabled: state.isRomanizationEnabled,
        romanizationMode: state.romanizationMode,
        isTranslationEnabled: state.isTranslationEnabled,
        translationMode: state.translationMode,
        targetTranslationLanguage: state.targetTranslationLanguage,
        autoHideLyricsControls: state.autoHideLyricsControls,
        isStatsCollectionEnabled: state.isStatsCollectionEnabled,
        showDemoStats: state.showDemoStats,
        anonymizeStats: state.anonymizeStats,
        autoCheckUpdates: state.autoCheckUpdates,
        lrclibAutoFetch: state.lrclibAutoFetch,
        preferOnlineLyrics: state.preferOnlineLyrics,
        lyricsFontSizePreset: state.lyricsFontSizePreset,
        lyricsFontSize: state.lyricsFontSize,
        lyricsArtScale: state.lyricsArtScale,
        lyricsFontFamily: state.lyricsFontFamily,
        lyricsAnimationStyle: state.lyricsAnimationStyle,
        isWavySeekbarEnabled: state.isWavySeekbarEnabled,
        autoEmbedLyrics: state.autoEmbedLyrics,
        preferWordSyncedLyrics: state.preferWordSyncedLyrics,
        inferWordSyncedLyrics: state.inferWordSyncedLyrics,
        includedDirectories: state.includedDirectories,
        excludedDirectories: state.excludedDirectories,
        playlists: state.playlists,
        crossfadeDuration: state.crossfadeDuration,
        isGaplessEnabled: state.isGaplessEnabled,
        alwaysGaplessForLinkedSongs: state.alwaysGaplessForLinkedSongs,
        alwaysGaplessSongIds: state.alwaysGaplessSongIds,
        replayGainMode: state.replayGainMode,
        backgroundType: state.backgroundType,
        customBgPath: state.customBgPath,
        customBgColor: state.customBgColor,
        bgBlurAmount: state.bgBlurAmount,
        bgDimOpacity: state.bgDimOpacity,
        lyricsLayoutMode: state.lyricsLayoutMode,
        lyricsArtSize: state.lyricsArtSize,
        linkedTracks: state.linkedTracks,
        visibleTrackColumns: state.visibleTrackColumns,
        trackGridDensity: state.trackGridDensity,
        columnOrder: state.columnOrder,
        showSubArtistUnderTitle: state.showSubArtistUnderTitle,
        mainGridSortState: state.mainGridSortState,
        isSidebarVisible: state.isSidebarVisible,
        popoutLyricsSettings: state.popoutLyricsSettings,
        trackArtistOverrides: state.trackArtistOverrides,
        artistStringOverrides: state.artistStringOverrides,
        knownCommaArtists: state.knownCommaArtists,
        verifiedCommaArtistsCache: state.verifiedCommaArtistsCache,
        autoFetchArtistImages: state.autoFetchArtistImages,
        autoVerifyCommaArtists: state.autoVerifyCommaArtists,
        chatBrainMode: state.chatBrainMode,
        localAiConfig: state.localAiConfig,
      }),
    }
  )
);


