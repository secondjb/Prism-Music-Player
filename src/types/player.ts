export interface Track {
  id: string;
  path: string;
  title: string;
  artist: string;
  artists?: string[] | null;
  album: string;
  duration_secs: number;
  sample_rate: number;
  bit_depth: number;
  channels: number;
  bit_rate_kbps?: number | null;
  replay_gain_db?: number | null;
  replay_gain_peak?: number | null;
  replay_gain_album_db?: number | null;
  replay_gain_album_peak?: number | null;
  embedded_art_base64?: string | null;
  unsynced_lyrics?: string | null;
  genre?: string | null;
  year?: number | null;
  date?: string | null;
  key?: string | null;
  bpm?: number | null;
  missing_since?: number | null;
}

export interface LibraryChunkResponse {
  tracks: Track[];
  chunk_index: number;
  total_chunks: number;
  total_tracks: number;
  is_last: boolean;
}

export interface RefreshLibraryResult {
  tracks: Track[];
  added_count: number;
  missing_count: number;
  restored_count: number;
  removed_count: number;
  total_count: number;
  updated_count?: number;
  added_track_names?: string[];
  updated_track_names?: string[];
  removed_track_names?: string[];
}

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

export interface AudioAnalysisResult {
  bpm: number | null;
  key: string | null;
}

export interface AudioAnalysisProgress {
  current: number;
  total: number;
  track_id: string;
  bpm?: number | null;
  key?: string | null;
}

export interface TurboAnalysisProgressPayload {
  path: string;
  bpm: number | null;
  key: string | null;
}

export interface TrackLoudnessResult {
  path: string;
  replay_gain_db: number | null;
  replay_gain_peak: number | null;
  error: string | null;
}

export interface ReplayGainProgressPayload {
  current: number;
  total: number;
  path: string;
  replay_gain_db: number | null;
  replay_gain_peak: number | null;
  error: string | null;
  is_finished: boolean;
}

export interface FilterParams {
  artist?: string | null;
  genre?: string | null;
  min_year?: number | null;
  max_year?: number | null;
  decades?: string[] | null;
  min_bitrate_kbps?: number | null;
  max_bitrate_kbps?: number | null;
  sample_rate?: number | null;
  sample_rates?: number[] | null;
  key?: string | null;
  min_bpm?: number | null;
  max_bpm?: number | null;
  query?: string | null;
  lyrics_types?: string[] | null;
  lyrics_match_mode?: string | null;
}

export type ActiveTab =
  | 'home'
  | 'search'
  | 'library'
  | 'playlists'
  | 'liked'
  | 'albums'
  | 'artists'
  | 'folders'
  | 'lyrics'
  | 'settings'
  | 'filter'
  | 'chat'
  | 'stats'
  | 'artistView'
  | 'albumView'
  | 'sync';

export type BackgroundType =
  | 'dynamic_glow'
  | 'album_art_blur'
  | 'album_art_color'
  | 'custom_photo'
  | 'solid_color'
  | 'amoled_black';
export type LyricsLayoutMode = 'split' | 'centered';
export type LyricsArtSize = 'compact' | 'expanded';

export type RepeatMode = 'off' | 'all' | 'one';

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
  customCoverUri?: string;
}

export interface SleepTimer {
  active: boolean;
  mode: 'time' | 'tracks';
  remainingSeconds: number;
  remainingTracks: number;
}

export type PopoutBackgroundStyle = 'frosted' | 'solid' | 'album_art_color' | 'transparent' | 'album_art_blur';
export type PopoutLayoutMode = 'stacked' | 'split_left' | 'split_right';
export type PopoutFontSize = 'small' | 'balanced' | 'large';

export interface PopoutLyricsSettings {
  showAlbumArt: boolean;
  showSeekbar: boolean;
  showPlaybackControls: boolean;
  showVolumeSlider?: boolean;
  layoutMode: PopoutLayoutMode;
  fontSize: PopoutFontSize;
  backgroundStyle: PopoutBackgroundStyle;
  opacity: number;
  karaokeMode: 'word' | 'line';
  alwaysOnTop: boolean;
  bgBlurAmount?: number;
  bgDimOverlay?: number;
  fontFamily?: string;
}

export type ChatBrainMode = 'auto' | 'rules' | 'smart_match' | 'local_ai';

export interface LocalAiConfig {
  enabled: boolean;
  baseUrl: string;      // e.g. 'http://127.0.0.1:11434/v1'
  model: string;        // e.g. 'qwen2.5:1.5b'
  timeoutMs: number;    // default 5000
}

export interface DjQuery {
  genres: string[];
  genre_match_all?: boolean | null;
  exclude_genres: string[];
  moods: string[];
  mood_match_all?: boolean | null;
  exclude_moods: string[];
  activities: string[];
  languages: string[];
  lang_match_all?: boolean | null;
  exclude_languages: string[];
  vocal_types: string[];
  exclude_versions: string[];
  bpm_min?: number | null;
  bpm_max?: number | null;
  energy_min?: number | null;
  energy_max?: number | null;
  max_lufs_db?: number | null;
  min_lufs_db?: number | null;
  year_min?: number | null;
  year_max?: number | null;
  seed_track_key?: string | null;
  fts_terms: string[];
  target_duration_mins?: number | null;
  sort_by?: string | null;
  limit?: number | null;
}

export type DjAction =
  | { type: 'play_now' }
  | { type: 'queue_next' }
  | { type: 'add_to_queue' }
  | { type: 'create_playlist'; name: string }
  | { type: 'set_sleep_timer'; minutes: number }
  | { type: 'playback_control'; cmd: string }
  | { type: 'query_only' };

export interface DjTrackMatch {
  track_key: string;
  id: string;
  title: string;
  artist: string;
  album: string;
  duration_secs: number;
  bpm?: number | null;
  key_sig?: string | null;
  integrated_lufs?: number | null;
  score: number;
  match_reasons: string[];
}

export interface DjQueryResult {
  tracks: DjTrackMatch[];
  total_matched: number;
  relaxed_filters: string[];
  applied_query: DjQuery;
  fallback_notes: string[];
}

export interface DjChatTurnResponse {
  query: DjQuery;
  action: DjAction;
  result: DjQueryResult;
  brain_used: string;
  fallback_reason?: string | null;
  unrecognized_terms: string[];
  used_fallback_chips: string[];
}
