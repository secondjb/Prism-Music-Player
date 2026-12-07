use crate::background::{
    bake_backdrop_for_settings, bake_palette_backdrop, decode_cover_art_bytes_with_palette,
    decode_data_url_bytes,
};
use crate::settings::LyricsSettings;
use crate::theme::AlbumThemePalette;
use gpui::RenderImage;
use prism_core::audio::GlobalAudioEngine;
use prism_core::library_db;
use prism_core::metadata::{self, TrackMetadata};
use prism_core::playback_state;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

/// Lightweight track representation for `prism_gpui` playback, lyrics, and UI.
#[derive(Clone, Debug, PartialEq)]
pub struct Track {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: u64,
    pub replay_gain_db: Option<f32>,
    pub lyrics_raw: Option<String>,
    pub romanized_raw: Option<String>,
    pub translation_raw: Option<String>,
    pub sample_rate: u32,
    pub bit_rate_kbps: Option<u32>,
}

impl Track {
    pub fn from_metadata(meta: TrackMetadata) -> Self {
        Self {
            id: meta.id,
            path: meta.path,
            title: meta.title,
            artist: meta.artist,
            album: meta.album,
            duration_ms: (meta.duration_secs.max(0.0) * 1000.0).round() as u64,
            replay_gain_db: meta.replay_gain_db,
            lyrics_raw: meta.unsynced_lyrics,
            romanized_raw: None,
            translation_raw: None,
            sample_rate: meta.sample_rate,
            bit_rate_kbps: meta.bit_rate_kbps,
        }
    }

    pub fn from_path_fallback(path: &str) -> Self {
        let title = Path::new(path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Unknown Track")
            .to_string();
        Self {
            id: path.to_string(),
            path: path.to_string(),
            title,
            artist: "Unknown Artist".to_string(),
            album: "Unknown Album".to_string(),
            duration_ms: 0,
            replay_gain_db: None,
            lyrics_raw: None,
            romanized_raw: None,
            translation_raw: None,
            sample_rate: 0,
            bit_rate_kbps: None,
        }
    }
}

/// Parsed CLI arguments (`--track <path>`, `--db <app_data_dir>`, `--autoplay`, `--wavy-off`, `--fullscreen`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchArgs {
    pub track_path: Option<String>,
    pub app_data_dir: PathBuf,
    pub autoplay: bool,
    pub wavy_off: bool,
    pub fullscreen: bool,
}

impl Default for LaunchArgs {
    fn default() -> Self {
        Self {
            track_path: None,
            app_data_dir: default_app_data_dir(),
            autoplay: false,
            wavy_off: false,
            fullscreen: false,
        }
    }
}

pub fn default_app_data_dir() -> PathBuf {
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let base = PathBuf::from(appdata);
        let primary = base.join("com.prism.musicplayer");
        if primary.exists() {
            return primary;
        }
        let legacy = base.join("com.secondjb.prism");
        if legacy.exists() {
            return legacy;
        }
        primary
    } else {
        PathBuf::from(".")
    }
}

pub fn parse_launch_args<I, S>(args: I) -> LaunchArgs
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    let mut result = LaunchArgs::default();
    let mut iter = args.into_iter().map(Into::into).skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--track" => {
                if let Some(val) = iter.next() {
                    if !val.trim().is_empty() {
                        result.track_path = Some(val);
                    }
                }
            }
            "--db" => {
                if let Some(val) = iter.next() {
                    if !val.trim().is_empty() {
                        result.app_data_dir = PathBuf::from(val);
                    }
                }
            }
            "--autoplay" => {
                result.autoplay = true;
            }
            "--wavy-off" => {
                result.wavy_off = true;
            }
            "--fullscreen" => {
                result.fullscreen = true;
            }
            _ => {}
        }
    }
    result
}

/// Repeat mode for queue playback.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum RepeatMode {
    Off,
    All,
    One,
}

/// Central GPUI entity binding `prism_core`'s `GlobalAudioEngine` and databases to the UI.
pub struct PlayerState {
    pub engine: Arc<GlobalAudioEngine>,
    pub position_ms: Arc<AtomicU64>,
    pub is_playing: bool,
    pub current_track: Option<Track>,
    pub queue: Vec<Track>,
    pub queue_index: usize,
    pub palette: AlbumThemePalette,
    pub raw_art_bytes: Option<Vec<u8>>,
    pub cover_art: Option<Arc<RenderImage>>,
    pub blurred_bg: Option<Arc<RenderImage>>,
    pub app_data_dir: PathBuf,
    pub volume: f32,
    pub muted: bool,
    pub shuffle_enabled: bool,
    pub repeat_mode: RepeatMode,
    has_started: bool,
}

impl PlayerState {
    pub fn new(args: LaunchArgs) -> Self {
        let engine = Arc::new(GlobalAudioEngine::new());
        let position_ms = engine.position_atomic();
        let mut state = Self {
            engine,
            position_ms,
            is_playing: false,
            current_track: None,
            queue: Vec::new(),
            queue_index: 0,
            palette: AlbumThemePalette::fallback(),
            raw_art_bytes: None,
            cover_art: None,
            blurred_bg: Some(bake_palette_backdrop(&AlbumThemePalette::fallback())),
            app_data_dir: args.app_data_dir.clone(),
            volume: 1.0,
            muted: false,
            shuffle_enabled: false,
            repeat_mode: RepeatMode::Off,
            has_started: false,
        };
        state.load_initial_state(args.track_path.as_deref());
        if args.autoplay {
            state.toggle_play();
            if !state.is_playing {
                // Allow demo/benchmark animation even when no library.db track exists.
                state.is_playing = true;
            }
        }
        state
    }

    pub fn current_position_ms(&self) -> u64 {
        self.position_ms.load(Ordering::Relaxed)
    }

    pub fn rebake_backdrop(&mut self, settings: &LyricsSettings) {
        self.blurred_bg = Some(bake_backdrop_for_settings(
            self.raw_art_bytes.as_deref(),
            &self.palette,
            settings,
        ));
    }

    pub fn toggle_play(&mut self) {
        if self.is_playing {
            self.engine.pause();
            self.is_playing = false;
            return;
        }

        if self.has_started {
            self.engine.resume();
            self.is_playing = true;
            return;
        }

        if let Some(track) = self.current_track.clone() {
            let start_secs = {
                let pos = self.current_position_ms();
                if pos > 0 {
                    Some(pos as f64 / 1000.0)
                } else {
                    None
                }
            };
            let _ = self.engine.play(
                track.path,
                track.replay_gain_db.unwrap_or(0.0),
                start_secs,
                None,
                false,
            );
            self.has_started = true;
            self.is_playing = true;
        }
    }

    pub fn play_track_at(&mut self, index: usize) {
        if index >= self.queue.len() {
            return;
        }
        self.queue_index = index;
        let mut track = self.queue[index].clone();
        self.enrich_track_assets(&mut track);
        self.queue[index] = track.clone();

        let _ = self.engine.play(
            track.path.clone(),
            track.replay_gain_db.unwrap_or(0.0),
            None,
            None,
            false,
        );
        self.current_track = Some(track);
        self.has_started = true;
        self.is_playing = true;
    }

    pub fn next_track(&mut self) {
        if self.queue.is_empty() {
            return;
        }
        let next = (self.queue_index + 1) % self.queue.len();
        self.play_track_at(next);
    }

    pub fn prev_track(&mut self) {
        if self.queue.is_empty() {
            return;
        }
        if self.current_position_ms() > 3000 {
            self.seek_ms(0);
            return;
        }
        let prev = if self.queue_index == 0 {
            self.queue.len() - 1
        } else {
            self.queue_index - 1
        };
        self.play_track_at(prev);
    }

    pub fn seek_ms(&mut self, ms: u64) {
        let clamped = if let Some(ref track) = self.current_track {
            if track.duration_ms > 0 {
                ms.min(track.duration_ms)
            } else {
                ms
            }
        } else {
            ms
        };
        self.engine.seek(clamped as f64 / 1000.0);
    }

    pub fn set_volume(&mut self, vol: f32) {
        let clamped = vol.clamp(0.0, 1.0);
        self.volume = clamped;
        if clamped > 0.0 && self.muted {
            self.muted = false;
        }
        self.engine.set_volume(if self.muted { 0.0 } else { self.volume });
    }

    pub fn toggle_mute(&mut self) {
        self.muted = !self.muted;
        let effective = if self.muted { 0.0 } else { self.volume };
        self.engine.set_volume(effective);
    }

    pub fn toggle_shuffle(&mut self) {
        self.shuffle_enabled = !self.shuffle_enabled;
    }

    pub fn cycle_repeat_mode(&mut self) {
        self.repeat_mode = match self.repeat_mode {
            RepeatMode::Off => RepeatMode::All,
            RepeatMode::All => RepeatMode::One,
            RepeatMode::One => RepeatMode::Off,
        };
    }

    pub fn check_auto_advance(&mut self) {
        if !self.is_playing {
            return;
        }
        let duration_ms = self
            .current_track
            .as_ref()
            .map(|t| t.duration_ms)
            .unwrap_or(0);
        if duration_ms == 0 || self.current_position_ms() < duration_ms {
            return;
        }

        match self.repeat_mode {
            RepeatMode::One => {
                if self.queue_index < self.queue.len() {
                    self.play_track_at(self.queue_index);
                } else {
                    self.seek_ms(0);
                }
            }
            RepeatMode::All => {
                self.next_track();
            }
            RepeatMode::Off => {
                if self.queue_index + 1 < self.queue.len() {
                    self.next_track();
                } else {
                    self.engine.pause();
                    self.is_playing = false;
                }
            }
        }
    }

    fn load_initial_state(&mut self, cli_track: Option<&str>) {
        let library_by_path = self.load_library_map();

        if let Some(track_path) = cli_track {
            let track = self.build_track_from_path(track_path, &library_by_path);
            self.queue = vec![track.clone()];
            self.queue_index = 0;
            self.set_active_track_preview(track, 0);
            return;
        }

        // Load persisted queue & position from playback_state.db if present.
        let pb_path = self.app_data_dir.join("playback_state.db");
        if pb_path.exists() {
            let pb_db = playback_state::init_db(&self.app_data_dir);
            if let Ok(Some(persisted)) = pb_db.load_state() {
                let mut queue: Vec<Track> = persisted
                    .queue
                    .iter()
                    .map(|item| self.build_track_from_path(&item.track_path, &library_by_path))
                    .collect();

                if queue.is_empty() {
                    if let Some(ref current_path) = persisted.current_track_path {
                        queue.push(self.build_track_from_path(current_path, &library_by_path));
                    }
                }

                if !queue.is_empty() {
                    let idx = if persisted.current_index >= 0
                        && (persisted.current_index as usize) < queue.len()
                    {
                        persisted.current_index as usize
                    } else {
                        0
                    };
                    let initial_pos_ms = (persisted.position_secs.max(0.0) * 1000.0).round() as u64;
                    self.queue = queue;
                    self.queue_index = idx;
                    let active = self.queue[idx].clone();
                    self.set_active_track_preview(active, initial_pos_ms);
                    return;
                }
            }
        }

        // Fallback: load first track from library.db if playback_state.db had nothing.
        if !library_by_path.is_empty() {
            if let Ok(all) = library_db::load_all_tracks(&self.app_data_dir) {
                if !all.is_empty() {
                    self.queue = all.into_iter().map(Track::from_metadata).collect();
                    self.queue_index = 0;
                    let active = self.queue[0].clone();
                    self.set_active_track_preview(active, 0);
                }
            }
        }
    }

    fn set_active_track_preview(&mut self, mut track: Track, initial_pos_ms: u64) {
        self.enrich_track_assets(&mut track);
        if initial_pos_ms > 0 {
            self.position_ms.store(initial_pos_ms, Ordering::Relaxed);
        }
        self.current_track = Some(track);
    }

    fn load_library_map(&self) -> HashMap<String, TrackMetadata> {
        let lib_path = self.app_data_dir.join("library.db");
        if !lib_path.exists() {
            return HashMap::new();
        }
        library_db::load_all_tracks(&self.app_data_dir)
            .unwrap_or_default()
            .into_iter()
            .map(|t| (t.path.clone(), t))
            .collect()
    }

    fn build_track_from_path(
        &self,
        path: &str,
        library_by_path: &HashMap<String, TrackMetadata>,
    ) -> Track {
        if let Some(meta) = library_by_path.get(path) {
            return Track::from_metadata(meta.clone());
        }
        if let Some(meta) = metadata::parse_audio_file(Path::new(path)) {
            return Track::from_metadata(meta);
        }
        Track::from_path_fallback(path)
    }

    fn enrich_track_assets(&mut self, track: &mut Track) {
        if track.lyrics_raw.is_none() {
            track.lyrics_raw = metadata::extract_track_lyrics(&track.path);
        }

        let lib_exists = self.app_data_dir.join("library.db").exists();
        if lib_exists && track.romanized_raw.is_none() {
            for key in [&track.id, &track.path] {
                if let Ok(Some(payload)) = library_db::get_romanized_lyrics(&self.app_data_dir, key)
                {
                    track.romanized_raw = Some(payload);
                    break;
                }
            }
        }

        self.palette = self.load_album_palette(track, lib_exists);

        let art_data_url =
            metadata::extract_track_art_with_dir(Some(&self.app_data_dir), &track.path, None);
        self.raw_art_bytes = art_data_url.as_deref().and_then(decode_data_url_bytes);
        if let Some(processed) = self
            .raw_art_bytes
            .as_deref()
            .and_then(|bytes| decode_cover_art_bytes_with_palette(bytes, &self.palette))
        {
            self.cover_art = Some(processed.foreground);
            self.blurred_bg = Some(processed.blurred_bg);
        } else {
            self.cover_art = None;
            self.blurred_bg = Some(bake_palette_backdrop(&self.palette));
        }
    }

    fn load_album_palette(&self, track: &Track, lib_exists: bool) -> AlbumThemePalette {
        if !lib_exists {
            return AlbumThemePalette::fallback();
        }

        let candidates = [
            track.album.clone(),
            format!("{} - {}", track.artist, track.album),
            format!("{}|{}", track.album, track.artist),
            format!("{}::{}", track.artist, track.album),
        ];

        for key in candidates {
            if key.trim().is_empty() {
                continue;
            }
            if let Ok(Some(stops_json)) = library_db::get_album_palette(&self.app_data_dir, &key) {
                if let Ok(stops) = serde_json::from_str::<Vec<String>>(&stops_json) {
                    return AlbumThemePalette::from_hex_stops(&stops);
                }
            }
        }

        AlbumThemePalette::fallback()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_launch_args_extracts_track_and_db() {
        let args = parse_launch_args([
            "prism_gpui.exe",
            "--track",
            "D:\\Music\\song.flac",
            "--db",
            "C:\\Temp\\prism_db",
        ]);
        assert_eq!(args.track_path.as_deref(), Some("D:\\Music\\song.flac"));
        assert_eq!(args.app_data_dir, PathBuf::from("C:\\Temp\\prism_db"));
    }

    #[test]
    fn test_parse_launch_args_defaults_when_empty() {
        let args = parse_launch_args(["prism_gpui.exe"]);
        assert_eq!(args.track_path, None);
        assert_eq!(args.app_data_dir, default_app_data_dir());
    }

    fn test_player_state() -> PlayerState {
        PlayerState::new(LaunchArgs {
            app_data_dir: PathBuf::from("__nonexistent_prism_gpui_test_dir__"),
            ..Default::default()
        })
    }

    #[test]
    fn test_set_volume_clamps_and_unmutes() {
        let mut state = test_player_state();
        assert_eq!(state.volume, 1.0);
        assert!(!state.muted);

        state.set_volume(1.5);
        assert_eq!(state.volume, 1.0);

        state.set_volume(-0.25);
        assert_eq!(state.volume, 0.0);

        state.muted = true;
        state.set_volume(0.42);
        assert!((state.volume - 0.42).abs() < 1e-6);
        assert!(!state.muted);
    }

    #[test]
    fn test_toggle_mute_preserves_volume() {
        let mut state = test_player_state();
        state.set_volume(0.65);
        assert!(!state.muted);

        state.toggle_mute();
        assert!(state.muted);
        assert!((state.volume - 0.65).abs() < 1e-6);

        state.toggle_mute();
        assert!(!state.muted);
        assert!((state.volume - 0.65).abs() < 1e-6);
    }

    #[test]
    fn test_cycle_repeat_mode_and_toggle_shuffle() {
        let mut state = test_player_state();
        assert_eq!(state.repeat_mode, RepeatMode::Off);
        assert!(!state.shuffle_enabled);

        state.cycle_repeat_mode();
        assert_eq!(state.repeat_mode, RepeatMode::All);

        state.cycle_repeat_mode();
        assert_eq!(state.repeat_mode, RepeatMode::One);

        state.cycle_repeat_mode();
        assert_eq!(state.repeat_mode, RepeatMode::Off);

        state.toggle_shuffle();
        assert!(state.shuffle_enabled);
        state.toggle_shuffle();
        assert!(!state.shuffle_enabled);
    }
}
