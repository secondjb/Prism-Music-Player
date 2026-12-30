use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, StreamConfig};
use parking_lot::Mutex;
use rubato::{InterpolationParameters, InterpolationType, Resampler, SincFixedIn, WindowFunction};
use std::collections::VecDeque;
use std::fs::File;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use crate::events::{CoreEvent, CoreEventSink, NoopEventSink};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AudioDeviceInfo {
    pub name: String,
    pub is_default: bool,
    pub is_active: bool,
    pub default_sample_rate: u32,
    pub default_channels: u16,
    pub default_format: String,
    pub min_sample_rate: u32,
    pub max_sample_rate: u32,
    pub supported_channels: Vec<u16>,
    pub supported_formats: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AudioOutputDetails {
    pub devices: Vec<AudioDeviceInfo>,
    pub active_device_name: String,
    pub active_sample_rate: u32,
    pub active_channels: u16,
    pub active_format: String,
    pub is_playing: bool,
}

pub struct AudioPlayerState {
    pub is_playing: Arc<AtomicBool>,
    pub volume: Arc<Mutex<f32>>,
    pub replay_gain_db: Arc<Mutex<f32>>,
    pub current_position_ms: Arc<AtomicU64>,
    pub current_duration_ms: Arc<AtomicU64>,
    pub selected_device_name: Arc<Mutex<Option<String>>>,
    pub active_device_name: Arc<Mutex<String>>,
    pub active_sample_rate: Arc<Mutex<u32>>,
    pub active_channels: Arc<Mutex<u16>>,
    pub active_format: Arc<Mutex<String>>,
    pub device_caps_cache: Arc<Mutex<std::collections::HashMap<String, (u32, u32, Vec<u16>, Vec<String>)>>>,
    pub cached_devices: Arc<Mutex<Option<(std::time::Instant, Vec<AudioDeviceInfo>)>>>,
}

impl AudioPlayerState {
    pub fn new() -> Self {
        Self {
            is_playing: Arc::new(AtomicBool::new(false)),
            volume: Arc::new(Mutex::new(0.8)),
            replay_gain_db: Arc::new(Mutex::new(0.0)),
            current_position_ms: Arc::new(AtomicU64::new(0)),
            current_duration_ms: Arc::new(AtomicU64::new(0)),
            selected_device_name: Arc::new(Mutex::new(None)),
            active_device_name: Arc::new(Mutex::new(String::new())),
            active_sample_rate: Arc::new(Mutex::new(0)),
            active_channels: Arc::new(Mutex::new(0)),
            active_format: Arc::new(Mutex::new(String::new())),
            device_caps_cache: Arc::new(Mutex::new(std::collections::HashMap::new())),
            cached_devices: Arc::new(Mutex::new(None)),
        }
    }
}

pub enum AudioCommand {
    Play {
        path: String,
        replay_gain_db: f32,
        start_position_secs: Option<f64>,
        crossfade_secs: Option<f32>,
        force_gapless: bool,
        init_paused: bool,
    },
    SetNextTrack {
        path: Option<String>,
        replay_gain_db: Option<f32>,
        force_gapless: bool,
    },
    Pause,
    Resume,
    Stop,
    Seek {
        position_secs: f64,
    },
    SetVolume {
        volume: f32,
    },
    SetReplayGain {
        gain_db: f32,
    },
    SetOutputDevice {
        device_name: Option<String>,
    },
    DeviceTopologyChanged,
}

pub struct TrackDecoder {
    pub path: String,
    pub track_id: u32,
    pub input_sample_rate: u32,
    pub input_channels: usize,
    pub target_sample_rate: u32,
    pub target_channels: usize,
    pub total_duration_secs: f64,
    pub replay_gain_db: f32,
    format: Box<dyn symphonia::core::formats::FormatReader>,
    decoder: Box<dyn symphonia::core::codecs::Decoder>,
    sample_buf: Option<symphonia::core::audio::SampleBuffer<f32>>,
    resampler: Option<SincFixedIn<f32>>,
    resampler_chunk_size: usize,
    resampler_in_buffer: Vec<Vec<f32>>,
    resampler_out_buffer: Vec<Vec<f32>>,
    ready_samples: VecDeque<f32>,
    delay_frames_remaining: usize,
    valid_frames_remaining: Option<u64>,
    frames_emitted: u64,
    time_base: Option<symphonia::core::units::TimeBase>,
    pub eof: bool,
}

impl TrackDecoder {
    pub fn open(
        path_str: &str,
        replay_gain_db: f32,
        start_position_secs: Option<f64>,
        target_sample_rate: u32,
        target_channels: usize,
    ) -> Result<Self, String> {
        let p = Path::new(path_str);
        let f = File::open(p).map_err(|e| format!("Failed to open file '{}': {}", path_str, e))?;
        let source_box: Box<dyn symphonia::core::io::MediaSource> = Box::new(f);

        let mss = MediaSourceStream::new(source_box, Default::default());
        let mut hint = Hint::new();
        if let Some(ext) = p.extension() {
            hint.with_extension(&ext.to_string_lossy());
        }

        let meta_opts: MetadataOptions = Default::default();
        let fmt_opts: FormatOptions = Default::default();
        let probed = symphonia::default::get_probe()
            .format(&hint, mss, &fmt_opts, &meta_opts)
            .map_err(|e| format!("Unsupported format for '{}': {}", path_str, e))?;

        let mut format = probed.format;
        let track = format
            .default_track()
            .ok_or_else(|| "No default audio track".to_string())?;

        let track_id = track.id;
        let input_sample_rate = track.codec_params.sample_rate.unwrap_or(44100);
        let input_channels = track.codec_params.channels.map(|c| c.count().max(1)).unwrap_or(2);
        let time_base = track.codec_params.time_base;
        let delay_frames = track.codec_params.delay.unwrap_or(0) as usize;
        let padding_frames = track.codec_params.padding.unwrap_or(0) as u64;
        let total_frames = track.codec_params.n_frames;

        let total_duration_secs = total_frames
            .map(|f| f as f64 / input_sample_rate as f64)
            .unwrap_or(0.0);

        let valid_frames_remaining = total_frames.map(|n| n.saturating_sub(delay_frames as u64 + padding_frames));

        let dec_opts: DecoderOptions = Default::default();
        let mut decoder = symphonia::default::get_codecs()
            .make(&track.codec_params, &dec_opts)
            .map_err(|e| format!("Decoder creation error: {}", e))?;

        let mut initial_frames_emitted = 0u64;
        let mut actual_delay_frames = delay_frames;
        if let Some(start_secs) = start_position_secs.filter(|&s| s > 0.0) {
            let clamped_secs = if total_duration_secs > 0.5 {
                start_secs.clamp(0.0, total_duration_secs - 0.3)
            } else {
                start_secs.max(0.0)
            };
            let seek_res = format.seek(
                symphonia::core::formats::SeekMode::Accurate,
                symphonia::core::formats::SeekTo::Time {
                    time: symphonia::core::units::Time::from(clamped_secs),
                    track_id: Some(track_id),
                },
            ).or_else(|_| {
                format.seek(
                    symphonia::core::formats::SeekMode::Coarse,
                    symphonia::core::formats::SeekTo::Time {
                        time: symphonia::core::units::Time::from(clamped_secs),
                        track_id: Some(track_id),
                    },
                )
            });
            decoder.reset();
            if let Ok(seeked) = seek_res {
                initial_frames_emitted = if let Some(tb) = time_base {
                    let t = tb.calc_time(seeked.actual_ts);
                    ((t.seconds as f64 + t.frac) * input_sample_rate as f64) as u64
                } else {
                    (clamped_secs * input_sample_rate as f64) as u64
                };
                actual_delay_frames = 0;
            }
        }

        let chunk_size = 1024;
        let (resampler, resampler_in_buffer, resampler_out_buffer) = if input_sample_rate != target_sample_rate {
            let r = Self::build_resampler(input_sample_rate, target_sample_rate, chunk_size, target_channels)?;
            let in_buf = vec![Vec::with_capacity(chunk_size * 2); target_channels];
            let out_buf = r.output_buffer_allocate();
            (Some(r), in_buf, out_buf)
        } else {
            (None, Vec::new(), Vec::new())
        };

        Ok(Self {
            path: path_str.to_string(),
            track_id,
            input_sample_rate,
            input_channels,
            target_sample_rate,
            target_channels,
            total_duration_secs,
            replay_gain_db,
            format,
            decoder,
            sample_buf: None,
            resampler,
            resampler_chunk_size: chunk_size,
            resampler_in_buffer,
            resampler_out_buffer,
            ready_samples: VecDeque::with_capacity(8192),
            delay_frames_remaining: actual_delay_frames,
            valid_frames_remaining,
            frames_emitted: initial_frames_emitted,
            time_base,
            eof: false,
        })
    }

    fn build_resampler(
        in_rate: u32,
        out_rate: u32,
        chunk_size: usize,
        channels: usize,
    ) -> Result<SincFixedIn<f32>, String> {
        let resample_ratio = out_rate as f64 / in_rate as f64;
        let params = InterpolationParameters {
            sinc_len: 128,
            f_cutoff: 0.95,
            interpolation: InterpolationType::Cubic,
            oversampling_factor: 256,
            window: WindowFunction::BlackmanHarris2,
        };
        SincFixedIn::<f32>::new(resample_ratio, 2.0, params, chunk_size, channels)
            .map_err(|e| format!("Failed to create resampler: {:?}", e))
    }

    pub fn reconfigure_target(&mut self, new_sample_rate: u32, new_channels: usize) -> Result<(), String> {
        self.target_sample_rate = new_sample_rate;
        self.target_channels = new_channels;
        self.ready_samples.clear();

        if self.input_sample_rate != new_sample_rate {
            let r = Self::build_resampler(
                self.input_sample_rate,
                new_sample_rate,
                self.resampler_chunk_size,
                new_channels,
            )?;
            self.resampler_in_buffer = vec![Vec::with_capacity(self.resampler_chunk_size * 2); new_channels];
            self.resampler_out_buffer = r.output_buffer_allocate();
            self.resampler = Some(r);
        } else {
            self.resampler = None;
            self.resampler_in_buffer.clear();
            self.resampler_out_buffer.clear();
        }
        Ok(())
    }

    pub fn seek(&mut self, position_secs: f64) -> Result<(), String> {
        self.ready_samples.clear();
        for b in &mut self.resampler_in_buffer {
            b.clear();
        }
        if self.resampler.is_some() {
            if let Ok(r) = Self::build_resampler(
                self.input_sample_rate,
                self.target_sample_rate,
                self.resampler_chunk_size,
                self.target_channels,
            ) {
                self.resampler = Some(r);
            }
        }
        self.delay_frames_remaining = 0;

        let clamped_secs = if self.total_duration_secs > 0.5 {
            position_secs.clamp(0.0, self.total_duration_secs - 0.3)
        } else {
            position_secs.max(0.0)
        };

        let seek_res = self.format.seek(
            symphonia::core::formats::SeekMode::Accurate,
            symphonia::core::formats::SeekTo::Time {
                time: symphonia::core::units::Time::from(clamped_secs),
                track_id: Some(self.track_id),
            },
        ).or_else(|_| {
            self.format.seek(
                symphonia::core::formats::SeekMode::Coarse,
                symphonia::core::formats::SeekTo::Time {
                    time: symphonia::core::units::Time::from(clamped_secs),
                    track_id: Some(self.track_id),
                },
            )
        });

        self.decoder.reset();

        match seek_res {
            Ok(seeked) => {
                self.frames_emitted = if let Some(tb) = self.time_base {
                    let t = tb.calc_time(seeked.actual_ts);
                    ((t.seconds as f64 + t.frac) * self.input_sample_rate as f64) as u64
                } else {
                    (clamped_secs * self.input_sample_rate as f64) as u64
                };
                self.eof = false;
            }
            Err(e) => {
                if self.total_duration_secs > 0.0 && clamped_secs >= (self.total_duration_secs - 2.0) {
                    self.eof = true;
                    self.frames_emitted = (self.total_duration_secs * self.input_sample_rate as f64) as u64;
                } else {
                    let _ = self.format.seek(
                        symphonia::core::formats::SeekMode::Coarse,
                        symphonia::core::formats::SeekTo::Time {
                            time: symphonia::core::units::Time::from(0.0),
                            track_id: Some(self.track_id),
                        },
                    );
                    self.decoder.reset();
                    self.frames_emitted = 0;
                    self.eof = false;
                }
                return Err(format!("Seek error: {}", e));
            }
        }
        Ok(())
    }

    pub fn current_position_secs(&self) -> f64 {
        if self.input_sample_rate > 0 {
            self.frames_emitted as f64 / self.input_sample_rate as f64
        } else {
            0.0
        }
    }

    fn feed_frames_static(
        resampler: &mut Option<SincFixedIn<f32>>,
        resampler_chunk_size: usize,
        resampler_in_buffer: &mut Vec<Vec<f32>>,
        resampler_out_buffer: &mut Vec<Vec<f32>>,
        ready_samples: &mut VecDeque<f32>,
        input_channels: usize,
        target_channels: usize,
        slice: &[f32],
        frames_to_take: usize,
    ) {
        if let Some(ref mut res) = resampler {
            let chunk_size = resampler_chunk_size;
            for f in 0..frames_to_take {
                for c in 0..target_channels {
                    let s = if input_channels == 1 {
                        slice[f]
                    } else if c < input_channels {
                        slice[f * input_channels + c]
                    } else {
                        slice[f * input_channels + (c % input_channels)]
                    };
                    resampler_in_buffer[c].push(s);
                }
            }

            const MAX_STACK_CH: usize = 8;
            while resampler_in_buffer[0].len() >= chunk_size {
                let res_ok = if target_channels <= MAX_STACK_CH {
                    let mut chunk_slices: [&[f32]; MAX_STACK_CH] = [&[]; MAX_STACK_CH];
                    for (dst, ch) in chunk_slices[..target_channels]
                        .iter_mut()
                        .zip(resampler_in_buffer.iter())
                    {
                        *dst = &ch[..chunk_size];
                    }
                    res.process_into_buffer(&chunk_slices[..target_channels], resampler_out_buffer, None)
                        .is_ok()
                } else {
                    let chunk_slices: Vec<&[f32]> = resampler_in_buffer
                        .iter()
                        .map(|ch| &ch[..chunk_size])
                        .collect();
                    res.process_into_buffer(&chunk_slices, resampler_out_buffer, None)
                        .is_ok()
                };
                for ch in resampler_in_buffer.iter_mut() {
                    ch.drain(..chunk_size);
                }

                if res_ok {
                    let out_len = resampler_out_buffer[0].len();
                    for f in 0..out_len {
                        for c in 0..target_channels {
                            ready_samples.push_back(resampler_out_buffer[c][f]);
                        }
                    }
                }
            }
        } else {
            // Direct Bit-Perfect / Sample-matched bypass
            for f in 0..frames_to_take {
                for c in 0..target_channels {
                    let s = if input_channels == 1 {
                        slice[f]
                    } else if c < input_channels {
                        slice[f * input_channels + c]
                    } else {
                        slice[f * input_channels + (c % input_channels)]
                    };
                    ready_samples.push_back(s);
                }
            }
        }
    }

    fn flush_resampler(&mut self) {
        if let Some(ref mut resampler) = self.resampler {
            let avail = self.resampler_in_buffer[0].len();
            if avail > 0 {
                let needed = self.resampler_chunk_size;
                let _pad = needed.saturating_sub(avail);
                for c in 0..self.target_channels {
                    self.resampler_in_buffer[c].resize(needed, 0.0);
                }
                if resampler.process_into_buffer(&self.resampler_in_buffer, &mut self.resampler_out_buffer, None).is_ok() {
                    let out_len = self.resampler_out_buffer[0].len();
                    let ratio = avail as f64 / needed as f64;
                    let valid_out = ((out_len as f64) * ratio).round() as usize;
                    for f in 0..valid_out.min(out_len) {
                        for c in 0..self.target_channels {
                            self.ready_samples.push_back(self.resampler_out_buffer[c][f]);
                        }
                    }
                }
                for c in 0..self.target_channels {
                    self.resampler_in_buffer[c].clear();
                }
            }
        }
    }

    pub fn fill_ready_samples(&mut self, target_count: usize) {
        while self.ready_samples.len() < target_count && !self.eof {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(_) => {
                    self.flush_resampler();
                    self.eof = true;
                    break;
                }
            };

            if packet.track_id() != self.track_id {
                continue;
            }

            let decoded = match self.decoder.decode(&packet) {
                Ok(d) => d,
                Err(symphonia::core::errors::Error::DecodeError(_)) => continue,
                Err(_) => {
                    self.flush_resampler();
                    self.eof = true;
                    break;
                }
            };

            let ch_count = decoded.spec().channels.count().max(1);
            self.input_channels = ch_count;
            let needed = decoded.frames() * ch_count;
            if self.sample_buf.as_ref().map_or(true, |b| b.capacity() < needed) {
                self.sample_buf = Some(symphonia::core::audio::SampleBuffer::<f32>::new(
                    decoded.capacity().max(decoded.frames()) as u64,
                    *decoded.spec(),
                ));
            }

            self.sample_buf.as_mut().unwrap().copy_interleaved_ref(decoded);
            let raw_samples = self.sample_buf.as_ref().unwrap().samples();
            let num_frames = raw_samples.len() / ch_count;

            // 1. Gapless delay trimming
            let (start_frame, frames_after_delay) = if self.delay_frames_remaining > 0 {
                if num_frames <= self.delay_frames_remaining {
                    self.delay_frames_remaining -= num_frames;
                    continue;
                } else {
                    let skipped = self.delay_frames_remaining;
                    self.delay_frames_remaining = 0;
                    (skipped, num_frames - skipped)
                }
            } else {
                (0, num_frames)
            };

            // 2. Gapless padding trimming & duration clamp
            let frames_to_take = if let Some(limit) = self.valid_frames_remaining {
                if self.frames_emitted + frames_after_delay as u64 >= limit {
                    self.eof = true;
                    (limit.saturating_sub(self.frames_emitted)) as usize
                } else {
                    frames_after_delay
                }
            } else if self.total_duration_secs > 0.0 {
                let max_frames = (self.total_duration_secs * self.input_sample_rate as f64) as u64;
                if self.frames_emitted + frames_after_delay as u64 >= max_frames {
                    self.eof = true;
                    (max_frames.saturating_sub(self.frames_emitted)) as usize
                } else {
                    frames_after_delay
                }
            } else {
                frames_after_delay
            };

            self.frames_emitted += frames_to_take as u64;

            if frames_to_take == 0 {
                if self.eof {
                    self.flush_resampler();
                    break;
                }
                continue;
            }

            let valid_start = start_frame * ch_count;
            let valid_end = valid_start + frames_to_take * ch_count;
            let slice = &self.sample_buf.as_ref().unwrap().samples()[valid_start..valid_end];
            Self::feed_frames_static(
                &mut self.resampler,
                self.resampler_chunk_size,
                &mut self.resampler_in_buffer,
                &mut self.resampler_out_buffer,
                &mut self.ready_samples,
                ch_count,
                self.target_channels,
                slice,
                frames_to_take,
            );

            if self.eof {
                self.flush_resampler();
                break;
            }
        }
    }

    pub fn pop_sample(&mut self) -> Option<f32> {
        if self.ready_samples.is_empty() {
            self.fill_ready_samples(1024 * self.target_channels);
        }
        self.ready_samples.pop_front()
    }
}

pub struct CrossfadeState {
    pub total_frames: usize,
    pub current_frame: usize,
}

#[derive(Clone)]
pub struct GlobalAudioEngine {
    pub state: Arc<Mutex<AudioPlayerState>>,
    pub thread_handle: Arc<Mutex<Option<thread::JoinHandle<()>>>>,
    pub current_position_ms: Arc<AtomicU64>,
    pub current_duration_ms: Arc<AtomicU64>,
    cmd_tx: crossbeam_channel::Sender<AudioCommand>,
    event_sink: Arc<Mutex<Arc<dyn CoreEventSink>>>,
}

unsafe impl Send for GlobalAudioEngine {}
unsafe impl Sync for GlobalAudioEngine {}

impl GlobalAudioEngine {
    pub fn new() -> Self {
        let player_state = AudioPlayerState::new();
        let current_position_ms = Arc::clone(&player_state.current_position_ms);
        let current_duration_ms = Arc::clone(&player_state.current_duration_ms);
        let state_arc = Arc::new(Mutex::new(player_state));

        let (cmd_tx, cmd_rx) = crossbeam_channel::unbounded::<AudioCommand>();
        let event_sink_arc: Arc<Mutex<Arc<dyn CoreEventSink>>> =
            Arc::new(Mutex::new(Arc::new(NoopEventSink)));

        let state_worker = Arc::clone(&state_arc);
        let event_sink_worker = Arc::clone(&event_sink_arc);
        let cmd_tx_worker = cmd_tx.clone();

        let thread_handle = thread::spawn(move || {
            #[cfg(target_os = "windows")]
            unsafe {
                use windows::Win32::System::Threading::{
                    GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL,
                };
                let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL);
            }
            run_audio_engine(cmd_rx, cmd_tx_worker, state_worker, event_sink_worker);
        });

        Self {
            state: state_arc,
            thread_handle: Arc::new(Mutex::new(Some(thread_handle))),
            current_position_ms,
            current_duration_ms,
            cmd_tx,
            event_sink: event_sink_arc,
        }
    }

    pub fn set_event_sink(&self, sink: Arc<dyn CoreEventSink>) {
        *self.event_sink.lock() = sink;
    }

    pub fn position_atomic(&self) -> Arc<AtomicU64> {
        Arc::clone(&self.current_position_ms)
    }

    pub fn play(
        &self,
        file_path: String,
        replay_gain_db: f32,
        start_position_secs: Option<f64>,
        crossfade_secs: Option<f32>,
        init_paused: bool,
    ) -> Result<(), String> {
        let _ = self.cmd_tx.send(AudioCommand::Play {
            path: file_path,
            replay_gain_db,
            start_position_secs,
            crossfade_secs,
            force_gapless: false,
            init_paused,
        });
        Ok(())
    }

    pub fn set_next_track(
        &self,
        path: Option<String>,
        replay_gain_db: Option<f32>,
        force_gapless: Option<bool>,
    ) {
        let _ = self.cmd_tx.send(AudioCommand::SetNextTrack {
            path,
            replay_gain_db,
            force_gapless: force_gapless.unwrap_or(false),
        });
    }

    pub fn pause(&self) {
        let _ = self.cmd_tx.send(AudioCommand::Pause);
    }

    pub fn resume(&self) {
        let _ = self.cmd_tx.send(AudioCommand::Resume);
    }

    pub fn stop(&self) {
        self.current_position_ms.store(0, Ordering::Relaxed);
        self.current_duration_ms.store(0, Ordering::Relaxed);
        let _ = self.cmd_tx.send(AudioCommand::Stop);
    }

    #[inline]
    pub fn seek(&self, position_secs: f64) {
        let pos_ms = (position_secs.max(0.0) * 1000.0) as u64;
        self.current_position_ms.store(pos_ms, Ordering::Relaxed);
        let _ = self.cmd_tx.send(AudioCommand::Seek { position_secs });
    }

    pub fn set_volume(&self, vol: f32) {
        let clamped = vol.clamp(0.0, 1.0);
        let state = self.state.lock();
        *state.volume.lock() = clamped;
        let _ = self.cmd_tx.send(AudioCommand::SetVolume { volume: clamped });
    }

    pub fn set_replay_gain(&self, gain_db: f32) {
        let state = self.state.lock();
        *state.replay_gain_db.lock() = gain_db;
        let _ = self.cmd_tx.send(AudioCommand::SetReplayGain { gain_db });
    }

    #[inline]
    pub fn get_position(&self) -> (f64, f64) {
        let pos = self.current_position_ms.load(Ordering::Relaxed) as f64 / 1000.0;
        let dur = self.current_duration_ms.load(Ordering::Relaxed) as f64 / 1000.0;
        (pos, dur)
    }

    pub fn get_output_details(&self, force_refresh: bool) -> Result<AudioOutputDetails, String> {
        let host = cpal::default_host();
        let state = self.state.lock();
        let is_playing = state.is_playing.load(Ordering::SeqCst);
        let active_name = state.active_device_name.lock().clone();
        let active_rate = *state.active_sample_rate.lock();
        let active_ch = *state.active_channels.lock();
        let active_fmt = state.active_format.lock().clone();
        let selected_name = state.selected_device_name.lock().clone();
        let caps_cache_arc = Arc::clone(&state.device_caps_cache);
        let cached_devices_arc = Arc::clone(&state.cached_devices);
        drop(state);

        let default_dev = host.default_output_device();
        let default_name = default_dev.as_ref().and_then(|d| d.name().ok());

        let mut cached_guard = cached_devices_arc.lock();
        let device_infos: Vec<AudioDeviceInfo> = if !force_refresh
            && cached_guard.is_some()
            && cached_guard.as_ref().unwrap().0.elapsed() < Duration::from_secs(2)
        {
            let mut list = cached_guard.as_ref().unwrap().1.clone();
            for dev in list.iter_mut() {
                dev.is_default = default_name.as_ref().map(|dn| dn == &dev.name).unwrap_or(false);
                dev.is_active = if let Some(ref sel) = selected_name {
                    sel == &dev.name
                } else if !active_name.is_empty() {
                    active_name == dev.name
                } else {
                    dev.is_default
                };
            }
            list
        } else {
            let mut list = Vec::new();
            if let Ok(devices) = host.output_devices() {
                let mut caps_cache = caps_cache_arc.lock();
                for dev in devices {
                    if let Ok(name) = dev.name() {
                        let is_default = default_name.as_ref().map(|dn| dn == &name).unwrap_or(false);
                        let is_active = if let Some(ref sel) = selected_name {
                            sel == &name
                        } else if !active_name.is_empty() {
                            active_name == name
                        } else {
                            is_default
                        };

                        let mut default_sample_rate = 48000;
                        let mut default_channels = 2;
                        let mut default_format = "F32".to_string();

                        if let Ok(cfg) = dev.default_output_config() {
                            default_sample_rate = cfg.sample_rate().0;
                            default_channels = cfg.channels();
                            default_format = format!("{:?}", cfg.sample_format());
                        }

                        let (min_sample_rate, max_sample_rate, supported_channels, supported_formats) =
                            if let Some(cached) = caps_cache.get(&name) {
                                cached.clone()
                            } else {
                                let mut min_r = default_sample_rate;
                                let mut max_r = default_sample_rate;
                                let mut supported_channels_set = std::collections::BTreeSet::new();
                                let mut supported_formats_set = std::collections::BTreeSet::new();

                                if let Ok(configs) = dev.supported_output_configs() {
                                    for c in configs {
                                        let c_min = c.min_sample_rate().0;
                                        let c_max = c.max_sample_rate().0;
                                        if min_r == 0 || c_min < min_r {
                                            min_r = c_min;
                                        }
                                        if c_max > max_r {
                                            max_r = c_max;
                                        }
                                        supported_channels_set.insert(c.channels());
                                        supported_formats_set.insert(format!("{:?}", c.sample_format()));
                                    }
                                }

                                if supported_formats_set.is_empty() {
                                    supported_formats_set.insert(default_format.clone());
                                }
                                if supported_channels_set.is_empty() {
                                    supported_channels_set.insert(default_channels);
                                }

                                let entry = (
                                    min_r,
                                    max_r,
                                    supported_channels_set.into_iter().collect(),
                                    supported_formats_set.into_iter().collect(),
                                );
                                caps_cache.insert(name.clone(), entry.clone());
                                entry
                            };

                        list.push(AudioDeviceInfo {
                            name,
                            is_default,
                            is_active,
                            default_sample_rate,
                            default_channels,
                            default_format,
                            min_sample_rate,
                            max_sample_rate,
                            supported_channels,
                            supported_formats,
                        });
                    }
                }
            }
            *cached_guard = Some((std::time::Instant::now(), list.clone()));
            list
        };
        drop(cached_guard);

        let (final_active_name, final_rate, final_ch, final_fmt) = if let Some(ref sel) = selected_name {
            if let Some(d) = device_infos.iter().find(|d| &d.name == sel) {
                let rate = if active_rate > 0 {
                    active_rate
                } else if d.max_sample_rate > d.default_sample_rate {
                    d.max_sample_rate
                } else {
                    d.default_sample_rate
                };
                let ch = if active_ch > 0 { active_ch } else { d.default_channels };
                let fmt = if !active_fmt.is_empty() { active_fmt.clone() } else { d.default_format.clone() };
                (d.name.clone(), rate, ch, fmt)
            } else {
                (sel.clone(), active_rate, active_ch, active_fmt)
            }
        } else if !active_name.is_empty() {
            (active_name, active_rate, active_ch, active_fmt)
        } else if let Some(ref d) = default_dev {
            let name = d.name().unwrap_or_else(|_| "Default Device".to_string());
            if let Ok(cfg) = d.default_output_config() {
                let rate = if active_rate > 0 { active_rate } else { cfg.sample_rate().0 };
                (name, rate, cfg.channels(), format!("{:?}", cfg.sample_format()))
            } else {
                (name, 48000, 2, "F32".to_string())
            }
        } else {
            ("No Device Found".to_string(), 0, 0, "".to_string())
        };

        Ok(AudioOutputDetails {
            devices: device_infos,
            active_device_name: final_active_name,
            active_sample_rate: final_rate,
            active_channels: final_ch,
            active_format: final_fmt,
            is_playing,
        })
    }

    pub fn set_output_device(&self, device_name: Option<String>) {
        let state = self.state.lock();
        *state.selected_device_name.lock() = device_name.clone();
        drop(state);

        let _ = self.cmd_tx.send(AudioCommand::SetOutputDevice { device_name });
    }
}

#[inline]
fn db_to_linear(db: f32) -> f32 {
    let clamped = if db.is_finite() {
        db.clamp(-30.0, 24.0)
    } else {
        0.0
    };
    10.0f32.powf(clamped / 20.0)
}

#[inline]
fn consume_ring_buffer<T: Copy, F: FnMut(f32) -> T>(
    consumer: &mut rtrb::Consumer<f32>,
    fc: &AtomicU64,
    fa: &AtomicU64,
    last_flush: &mut u64,
    data: &mut [T],
    silence: T,
    mut convert: F,
) {
    let cur_flush = fc.load(Ordering::Relaxed);
    if cur_flush != *last_flush {
        *last_flush = cur_flush;
        let avail = consumer.slots();
        if avail > 0 {
            if let Ok(chunk) = consumer.read_chunk(avail) {
                chunk.commit_all();
            }
        }
        fa.store(cur_flush, Ordering::Release);
    }

    let avail = consumer.slots().min(data.len());
    if avail > 0 {
        if let Ok(chunk) = consumer.read_chunk(avail) {
            let (s1, s2) = chunk.as_slices();
            let n1 = s1.len();
            for (dst, &src) in data[..n1].iter_mut().zip(s1.iter()) {
                *dst = convert(src);
            }
            for (dst, &src) in data[n1..avail].iter_mut().zip(s2.iter()) {
                *dst = convert(src);
            }
            chunk.commit_all();
        }
    }
    if avail < data.len() {
        data[avail..].fill(silence);
    }
}

#[inline]
fn should_finish_eof_drain(free_slots: usize, capacity: usize, elapsed: Duration) -> bool {
    free_slots >= capacity || elapsed >= Duration::from_millis(750)
}

fn create_cpal_stream(
    device_name_opt: Option<&str>,
    flush_counter: Arc<AtomicU64>,
    flush_ack: Arc<AtomicU64>,
    device_changed: Arc<AtomicBool>,
    cmd_tx: crossbeam_channel::Sender<AudioCommand>,
) -> Result<(cpal::Stream, rtrb::Producer<f32>, String, u32, usize, String, usize), String> {
    let host = cpal::default_host();
    let device = match device_name_opt {
        Some(sel_name) => {
            let mut matched = None;
            if let Ok(devices) = host.output_devices() {
                for d in devices {
                    if let Ok(name) = d.name() {
                        if &name == sel_name {
                            matched = Some(d);
                            break;
                        }
                    }
                }
            }
            matched.or_else(|| host.default_output_device())
        }
        None => host.default_output_device(),
    }.ok_or_else(|| "No output audio device found".to_string())?;

    let dev_name = device.name().unwrap_or_else(|_| "Default Device".to_string());
    let default_config = device
        .default_output_config()
        .map_err(|e| format!("Failed to get default output config: {}", e))?;

    let target_sample_rate = default_config.sample_rate().0;
    let target_channels = default_config.channels() as usize;
    let stream_config: StreamConfig = default_config.clone().into();
    let sample_format = default_config.sample_format();
    let format_str = format!("{:?}", sample_format);

    // Buffer capacity: ~500ms headroom
    let ring_buffer_capacity = (target_sample_rate as usize * target_channels / 2).max(16384);
    let (producer, mut consumer) = rtrb::RingBuffer::<f32>::new(ring_buffer_capacity);

    let dc = Arc::clone(&device_changed);
    let cmd_tx_err = cmd_tx;
    let err_fn = move |err| {
        eprintln!("CPAL Stream error: {}", err);
        dc.store(true, Ordering::SeqCst);
        let _ = cmd_tx_err.try_send(AudioCommand::DeviceTopologyChanged);
    };

    let fc = Arc::clone(&flush_counter);
    let fa = Arc::clone(&flush_ack);
    let mut last_flush = fc.load(Ordering::Relaxed);
    fa.store(last_flush, Ordering::Release);

    let stream = match sample_format {
        SampleFormat::F32 => device.build_output_stream(
            &stream_config,
            move |data: &mut [f32], _| {
                consume_ring_buffer(&mut consumer, &fc, &fa, &mut last_flush, data, 0.0, |s| s);
            },
            err_fn,
            None,
        ),
        SampleFormat::I16 => device.build_output_stream(
            &stream_config,
            move |data: &mut [i16], _| {
                consume_ring_buffer(&mut consumer, &fc, &fa, &mut last_flush, data, 0, |s| {
                    (s * i16::MAX as f32) as i16
                });
            },
            err_fn,
            None,
        ),
        SampleFormat::U16 => device.build_output_stream(
            &stream_config,
            move |data: &mut [u16], _| {
                consume_ring_buffer(
                    &mut consumer,
                    &fc,
                    &fa,
                    &mut last_flush,
                    data,
                    (0.5 * u16::MAX as f32) as u16,
                    |s| ((s + 1.0) * 0.5 * u16::MAX as f32) as u16,
                );
            },
            err_fn,
            None,
        ),
        _ => return Err("Unsupported sample format".into()),
    }.map_err(|e| format!("Failed to build output stream: {}", e))?;

    stream.play().map_err(|e| format!("Failed to play stream: {}", e))?;
    Ok((
        stream,
        producer,
        dev_name,
        target_sample_rate,
        target_channels,
        format_str,
        ring_buffer_capacity,
    ))
}

#[cfg(target_os = "windows")]
mod win_device_notify {
    use super::{AudioCommand, AudioDeviceInfo};
    use parking_lot::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Instant;
    use windows::core::{implement, PCWSTR};
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IMMDeviceEnumerator, IMMNotificationClient,
        IMMNotificationClient_Impl, MMDeviceEnumerator, DEVICE_STATE, EDataFlow, ERole,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    #[implement(IMMNotificationClient)]
    struct DeviceNotifyClient {
        topology_changed: Arc<AtomicBool>,
        cached_devices: Arc<Mutex<Option<(Instant, Vec<AudioDeviceInfo>)>>>,
        cmd_tx: crossbeam_channel::Sender<AudioCommand>,
    }

    impl DeviceNotifyClient {
        fn notify(&self, wake_stream: bool) {
            *self.cached_devices.lock() = None;
            if wake_stream {
                self.topology_changed.store(true, Ordering::SeqCst);
            }
            let _ = self.cmd_tx.send(AudioCommand::DeviceTopologyChanged);
        }
    }

    impl IMMNotificationClient_Impl for DeviceNotifyClient_Impl {
        fn OnDeviceStateChanged(
            &self,
            _pwstrdeviceid: &PCWSTR,
            _dwnewstate: DEVICE_STATE,
        ) -> windows::core::Result<()> {
            self.notify(true);
            Ok(())
        }

        fn OnDeviceAdded(&self, _pwstrdeviceid: &PCWSTR) -> windows::core::Result<()> {
            self.notify(false);
            Ok(())
        }

        fn OnDeviceRemoved(&self, _pwstrdeviceid: &PCWSTR) -> windows::core::Result<()> {
            self.notify(true);
            Ok(())
        }

        fn OnDefaultDeviceChanged(
            &self,
            flow: EDataFlow,
            role: ERole,
            _pwstrdefaultdeviceid: &PCWSTR,
        ) -> windows::core::Result<()> {
            if flow == eRender && role == eMultimedia {
                self.notify(true);
            }
            Ok(())
        }

        fn OnPropertyValueChanged(
            &self,
            _pwstrdeviceid: &PCWSTR,
            _key: &windows::Win32::UI::Shell::PropertiesSystem::PROPERTYKEY,
        ) -> windows::core::Result<()> {
            Ok(())
        }
    }

    pub fn start_watcher(
        topology_changed: Arc<AtomicBool>,
        cached_devices: Arc<Mutex<Option<(Instant, Vec<AudioDeviceInfo>)>>>,
        cmd_tx: crossbeam_channel::Sender<AudioCommand>,
    ) -> bool {
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<bool>();
        std::thread::Builder::new()
            .name("prism-audio-device-notify".to_string())
            .spawn(move || unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                if hr.is_err() {
                    let _ = ready_tx.send(false);
                    return;
                }
                let enumerator: windows::core::Result<IMMDeviceEnumerator> =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL);
                let Ok(enumerator) = enumerator else {
                    let _ = ready_tx.send(false);
                    return;
                };
                let client: IMMNotificationClient = DeviceNotifyClient {
                    topology_changed,
                    cached_devices,
                    cmd_tx,
                }
                .into();
                if enumerator.RegisterEndpointNotificationCallback(&client).is_ok() {
                    let _ = ready_tx.send(true);
                    loop {
                        std::thread::park();
                    }
                } else {
                    let _ = ready_tx.send(false);
                }
            })
            .ok();

        ready_rx.recv_timeout(std::time::Duration::from_millis(500)).unwrap_or(false)
    }
}

fn run_audio_engine(
    cmd_rx: crossbeam_channel::Receiver<AudioCommand>,
    cmd_tx: crossbeam_channel::Sender<AudioCommand>,
    state: Arc<Mutex<AudioPlayerState>>,
    event_sink: Arc<Mutex<Arc<dyn CoreEventSink>>>,
) {
    let flush_counter = Arc::new(AtomicU64::new(0));
    let flush_ack = Arc::new(AtomicU64::new(0));
    let mut pending_flush: Option<(u64, std::time::Instant)> = None;
    let device_changed = Arc::new(AtomicBool::new(false));
    let topology_changed = Arc::new(AtomicBool::new(false));

    let (current_stream_init, mut producer, mut active_dev_name, mut target_sample_rate, mut target_channels, active_fmt_init, mut ring_buffer_capacity) =
        match create_cpal_stream(
            None,
            Arc::clone(&flush_counter),
            Arc::clone(&flush_ack),
            Arc::clone(&device_changed),
            cmd_tx.clone(),
        ) {
            Ok(res) => (Some(res.0), Some(res.1), res.2, res.3, res.4, res.5, res.6),
            Err(e) => {
                eprintln!("Initial CPAL initialization failed: {}", e);
                (None, None, String::new(), 48000, 2, String::new(), 0)
            }
        };
    let mut _current_stream = current_stream_init;
    // Start paused until playback begins so WASAPI doesn't render silence while idle
    if let Some(ref stream) = _current_stream {
        let _ = stream.pause();
    }
    let mut stream_is_playing = false;

    let (is_playing_atomic, pos_ms_atomic, dur_ms_atomic, selected_device_name_arc, cached_devices_arc) = {
        let s = state.lock();
        *s.active_device_name.lock() = active_dev_name.clone();
        *s.active_sample_rate.lock() = target_sample_rate;
        *s.active_channels.lock() = target_channels as u16;
        *s.active_format.lock() = active_fmt_init;
        (
            Arc::clone(&s.is_playing),
            Arc::clone(&s.current_position_ms),
            Arc::clone(&s.current_duration_ms),
            Arc::clone(&s.selected_device_name),
            Arc::clone(&s.cached_devices),
        )
    };

    #[cfg(target_os = "windows")]
    let has_event_watcher = win_device_notify::start_watcher(
        Arc::clone(&topology_changed),
        Arc::clone(&cached_devices_arc),
        cmd_tx.clone(),
    );
    #[cfg(not(target_os = "windows"))]
    let has_event_watcher = false;
    let _ = &cached_devices_arc;

    let mut current_track: Option<TrackDecoder> = None;
    let mut incoming_track: Option<TrackDecoder> = None;
    let mut crossfade_state: Option<CrossfadeState> = None;
    let mut pending_next: Option<(String, f32, bool)> = None;
    let mut configured_crossfade_secs: f32 = 0.0;
    let mut is_playing = false;
    let mut draining_eof = false;
    let mut drain_started: Option<std::time::Instant> = None;
    let mut master_volume = 0.8f32;
    let mut last_device_check = std::time::Instant::now();
    let mut staging_buf: Vec<f32> = Vec::with_capacity(512 * 8);

    loop {
        // Drain commands (block with 0% CPU when idle and event-driven watcher is active;
        // if playback is active without a producer due to transient device replug, retry every 250ms)
        let first_cmd = if producer.is_none() && is_playing {
            match cmd_rx.recv_timeout(Duration::from_millis(250)) {
                Ok(cmd) => Some(cmd),
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => None,
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
            }
        } else if !is_playing || (current_track.is_none() && !draining_eof) || producer.is_none() {
            if has_event_watcher {
                match cmd_rx.recv() {
                    Ok(cmd) => Some(cmd),
                    Err(_) => break,
                }
            } else {
                match cmd_rx.recv_timeout(Duration::from_secs(5)) {
                    Ok(cmd) => Some(cmd),
                    Err(crossbeam_channel::RecvTimeoutError::Timeout) => None,
                    Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                }
            }
        } else {
            cmd_rx.try_recv().ok()
        };

        let mut saw_topology_cmd = false;
        if let Some(cmd) = first_cmd {
            let mut current_cmd = Some(cmd);
            while let Some(c) = current_cmd {
                match c {
                    AudioCommand::Play {
                        path,
                        replay_gain_db,
                        start_position_secs,
                        crossfade_secs,
                        force_gapless: _,
                        init_paused,
                    } => {
                        let fade_s = crossfade_secs.unwrap_or(0.0);
                        configured_crossfade_secs = fade_s;

                        // Fast path: if the requested track is already loaded, seek and resume without reloading
                        if let Some(ref mut cur) = current_track {
                            if cur.path == path {
                                let epoch = flush_counter.fetch_add(1, Ordering::SeqCst) + 1;
                                pending_flush = Some((epoch, std::time::Instant::now()));
                                cur.replay_gain_db = replay_gain_db;
                                let _ = cur.seek(start_position_secs.unwrap_or(0.0));
                                let dur_ms = (cur.total_duration_secs * 1000.0) as u64;
                                dur_ms_atomic.store(dur_ms, Ordering::Relaxed);
                                let pos_ms = (cur.current_position_secs() * 1000.0) as u64;
                                pos_ms_atomic.store(pos_ms, Ordering::Relaxed);
                                if !init_paused {
                                    is_playing = true;
                                    is_playing_atomic.store(true, Ordering::SeqCst);
                                } else {
                                    is_playing = false;
                                    is_playing_atomic.store(false, Ordering::SeqCst);
                                }
                                incoming_track = None;
                                crossfade_state = None;
                                pending_next = None;
                                draining_eof = false;
                                drain_started = None;
                                current_cmd = cmd_rx.try_recv().ok();
                                continue;
                            }
                        }

                        // Instant switch: manual skip or play must NEVER crossfade.
                        let epoch = flush_counter.fetch_add(1, Ordering::SeqCst) + 1;
                        pending_flush = Some((epoch, std::time::Instant::now()));
                        incoming_track = None;
                        crossfade_state = None;
                        pending_next = None;
                        draining_eof = false;
                        drain_started = None;
                        match TrackDecoder::open(&path, replay_gain_db, start_position_secs, target_sample_rate, target_channels) {
                            Ok(t) => {
                                let dur_ms = (t.total_duration_secs * 1000.0) as u64;
                                dur_ms_atomic.store(dur_ms, Ordering::Relaxed);
                                let start_pos_ms = if t.input_sample_rate > 0 {
                                    (t.frames_emitted as f64 / t.input_sample_rate as f64 * 1000.0) as u64
                                } else {
                                    start_position_secs.map(|sec| (sec * 1000.0) as u64).unwrap_or(0)
                                };
                                pos_ms_atomic.store(start_pos_ms, Ordering::Relaxed);
                                current_track = Some(t);
                                if !init_paused {
                                    is_playing = true;
                                    is_playing_atomic.store(true, Ordering::SeqCst);
                                } else {
                                    is_playing = false;
                                    is_playing_atomic.store(false, Ordering::SeqCst);
                                }
                            }
                            Err(e) => eprintln!("Failed to open track: {}", e),
                        }
                    }
                    AudioCommand::SetNextTrack { path, replay_gain_db, force_gapless } => {
                        if let Some(p) = path {
                            if crossfade_state.is_none()
                                && incoming_track.as_ref().is_some_and(|inc| inc.path != p)
                            {
                                incoming_track = None;
                            }
                            pending_next = Some((p, replay_gain_db.unwrap_or(0.0), force_gapless));
                        } else {
                            pending_next = None;
                            if crossfade_state.is_none() {
                                incoming_track = None;
                            }
                        }
                    }
                    AudioCommand::Pause => {
                        is_playing = false;
                        is_playing_atomic.store(false, Ordering::SeqCst);
                    }
                    AudioCommand::Resume => {
                        is_playing = true;
                        is_playing_atomic.store(true, Ordering::SeqCst);
                    }
                    AudioCommand::Stop => {
                        let epoch = flush_counter.fetch_add(1, Ordering::SeqCst) + 1;
                        pending_flush = Some((epoch, std::time::Instant::now()));
                        is_playing = false;
                        current_track = None;
                        incoming_track = None;
                        crossfade_state = None;
                        pending_next = None;
                        draining_eof = false;
                        drain_started = None;
                        is_playing_atomic.store(false, Ordering::SeqCst);
                        pos_ms_atomic.store(0, Ordering::Relaxed);
                        dur_ms_atomic.store(0, Ordering::Relaxed);
                    }
                    AudioCommand::Seek { position_secs } => {
                        let epoch = flush_counter.fetch_add(1, Ordering::SeqCst) + 1;
                        pending_flush = Some((epoch, std::time::Instant::now()));
                        incoming_track = None;
                        crossfade_state = None;
                        if let Some(ref mut cur) = current_track {
                            let _ = cur.seek(position_secs);
                            let pos_ms = (cur.current_position_secs() * 1000.0) as u64;
                            pos_ms_atomic.store(pos_ms, Ordering::Relaxed);
                        }
                    }
                    AudioCommand::SetVolume { volume } => {
                        master_volume = volume;
                    }
                    AudioCommand::SetReplayGain { gain_db } => {
                        if let Some(ref mut cur) = current_track {
                            cur.replay_gain_db = gain_db;
                        }
                    }
                    AudioCommand::SetOutputDevice { device_name } => {
                        _current_stream = None;
                        producer = None;
                        flush_counter.fetch_add(1, Ordering::SeqCst);
                        pending_flush = None;

                        match create_cpal_stream(
                            device_name.as_deref(),
                            Arc::clone(&flush_counter),
                            Arc::clone(&flush_ack),
                            Arc::clone(&device_changed),
                            cmd_tx.clone(),
                        ) {
                            Ok(res) => {
                                _current_stream = Some(res.0);
                                producer = Some(res.1);
                                active_dev_name = res.2;
                                target_sample_rate = res.3;
                                target_channels = res.4;
                                ring_buffer_capacity = res.6;
                                draining_eof = false;
                                drain_started = None;
                                stream_is_playing = true;
                                if !is_playing {
                                    if let Some(ref stream) = _current_stream {
                                        let _ = stream.pause();
                                    }
                                    stream_is_playing = false;
                                }

                                {
                                    let s = state.lock();
                                    *s.active_device_name.lock() = active_dev_name.clone();
                                    *s.active_sample_rate.lock() = target_sample_rate;
                                    *s.active_channels.lock() = target_channels as u16;
                                    *s.active_format.lock() = res.5;
                                }

                                if let Some(ref mut cur) = current_track {
                                    let _ = cur.reconfigure_target(target_sample_rate, target_channels);
                                }
                                if let Some(ref mut inc) = incoming_track {
                                    let _ = inc.reconfigure_target(target_sample_rate, target_channels);
                                }

                                event_sink.lock().emit(CoreEvent::AudioDeviceChanged(active_dev_name.clone()));
                            }
                            Err(e) => eprintln!("Failed to switch output device: {}", e),
                        }
                    }
                    AudioCommand::DeviceTopologyChanged => {
                        saw_topology_cmd = true;
                    }
                }
                current_cmd = cmd_rx.try_recv().ok();
            }
        }

        // Automatic device migration detection (CPAL error or Windows IMMNotificationClient event)
        let dev_err = device_changed.swap(false, Ordering::SeqCst);
        let topo_ev = topology_changed.swap(false, Ordering::SeqCst);
        let is_system_default = selected_device_name_arc.lock().is_none();
        let mut need_auto_switch = dev_err;

        let should_check_default = if has_event_watcher {
            topo_ev && is_system_default
        } else {
            let device_check_interval = if is_playing {
                Duration::from_millis(1000)
            } else {
                Duration::from_millis(5000)
            };
            !need_auto_switch && is_system_default && last_device_check.elapsed() >= device_check_interval
        };

        if !need_auto_switch && should_check_default {
            last_device_check = std::time::Instant::now();
            if let Some(def_dev) = cpal::default_host().default_output_device() {
                if let Ok(name) = def_dev.name() {
                    if !active_dev_name.is_empty() && name != active_dev_name {
                        need_auto_switch = true;
                    }
                }
            }
        }

        if need_auto_switch {
            let sel_name = selected_device_name_arc.lock().clone();
            _current_stream = None;
            producer = None;
            flush_counter.fetch_add(1, Ordering::SeqCst);
            pending_flush = None;

            match create_cpal_stream(
                sel_name.as_deref(),
                Arc::clone(&flush_counter),
                Arc::clone(&flush_ack),
                Arc::clone(&device_changed),
                cmd_tx.clone(),
            ) {
                Ok(res) => {
                    _current_stream = Some(res.0);
                    producer = Some(res.1);
                    active_dev_name = res.2;
                    target_sample_rate = res.3;
                    target_channels = res.4;
                    ring_buffer_capacity = res.6;
                    draining_eof = false;
                    drain_started = None;
                    stream_is_playing = true;
                    if !is_playing {
                        if let Some(ref stream) = _current_stream {
                            let _ = stream.pause();
                        }
                        stream_is_playing = false;
                    }

                    {
                        let s = state.lock();
                        *s.active_device_name.lock() = active_dev_name.clone();
                        *s.active_sample_rate.lock() = target_sample_rate;
                        *s.active_channels.lock() = target_channels as u16;
                        *s.active_format.lock() = res.5;
                    }

                    if let Some(ref mut cur) = current_track {
                        let _ = cur.reconfigure_target(target_sample_rate, target_channels);
                    }
                    if let Some(ref mut inc) = incoming_track {
                        let _ = inc.reconfigure_target(target_sample_rate, target_channels);
                    }
                    event_sink.lock().emit(CoreEvent::AudioDeviceChanged(active_dev_name.clone()));
                    println!("Successfully migrated audio stream to device: {}", active_dev_name);
                }
                Err(e) => {
                    eprintln!("Failed to migrate audio stream to new device: {}", e);
                    device_changed.store(true, Ordering::SeqCst);
                }
            }
        } else if saw_topology_cmd && !active_dev_name.is_empty() {
            event_sink.lock().emit(CoreEvent::AudioDeviceChanged(active_dev_name.clone()));
        }

        // Idle when paused or stopped; pause CPAL stream to stop WASAPI audio thread wakeups
        if !is_playing || (current_track.is_none() && !draining_eof) || producer.is_none() {
            if stream_is_playing {
                if let Some(ref stream) = _current_stream {
                    let _ = stream.pause();
                }
                stream_is_playing = false;
            }
            continue;
        }

        if !stream_is_playing {
            if let Some(ref stream) = _current_stream {
                let _ = stream.play();
            }
            stream_is_playing = true;
            if let Some((_, ref mut since)) = pending_flush {
                *since = std::time::Instant::now();
            }
        }

        if let Some((epoch, since)) = pending_flush {
            if flush_ack.load(Ordering::Acquire) == epoch || since.elapsed() >= Duration::from_millis(40) {
                pending_flush = None;
            } else {
                thread::sleep(Duration::from_millis(2));
                continue;
            }
        }

        if draining_eof {
            let free_slots = producer.as_ref().unwrap().slots();
            let elapsed = drain_started.map(|t| t.elapsed()).unwrap_or_default();
            if should_finish_eof_drain(free_slots, ring_buffer_capacity, elapsed) {
                draining_eof = false;
                drain_started = None;
                is_playing = false;
                is_playing_atomic.store(false, Ordering::SeqCst);
                if stream_is_playing {
                    if let Some(ref stream) = _current_stream {
                        let _ = stream.pause();
                    }
                    stream_is_playing = false;
                }
                event_sink.lock().emit(CoreEvent::TrackFinished);
            } else {
                thread::sleep(Duration::from_millis(10));
            }
            continue;
        }

        let cur = current_track.as_mut().unwrap();
        let cur_pos = cur.current_position_secs();
        let remaining_secs = cur.total_duration_secs - cur_pos;

        // Lazy On-Demand Preload: only within 12s of track ending
        if incoming_track.is_none() && pending_next.is_some() && (remaining_secs <= 12.0 || cur.eof) {
            let (next_path, next_gain, _) = pending_next.as_ref().unwrap().clone();
            match TrackDecoder::open(&next_path, next_gain, None, target_sample_rate, target_channels) {
                Ok(inc) => {
                    incoming_track = Some(inc);
                }
                Err(e) => {
                    eprintln!("Failed to preload next track '{}': {}", next_path, e);
                    pending_next = None;
                }
            }
        }

        // Auto trigger crossfade if configured and nearing end (natural end transition only, never if next is gapless)
        let is_gapless = pending_next.as_ref().map(|(_, _, g)| *g).unwrap_or(false);
        if crossfade_state.is_none() && incoming_track.is_some() && configured_crossfade_secs > 0.0 && !is_gapless {
            if remaining_secs <= (configured_crossfade_secs as f64) {
                let total_f = (configured_crossfade_secs * target_sample_rate as f32) as usize;
                crossfade_state = Some(CrossfadeState {
                    total_frames: total_f.max(1),
                    current_frame: 0,
                });
                if let Some(ref inc) = incoming_track {
                    let dur_ms = (inc.total_duration_secs * 1000.0) as u64;
                    dur_ms_atomic.store(dur_ms, Ordering::Relaxed);
                }
                event_sink.lock().emit(CoreEvent::TrackTransitioned);
            }
        }

        let prod = producer.as_mut().unwrap();
        let slots = prod.slots();
        if slots < target_channels * 64 {
            // SPSC ring buffer has plenty of headroom; yield gracefully
            thread::sleep(Duration::from_millis(10));
            continue;
        }

        let frames_to_generate = (slots / target_channels).min(512);
        let mut track_ended = false;
        let cur_gain_precomputed = current_track
            .as_ref()
            .map(|t| db_to_linear(t.replay_gain_db))
            .unwrap_or(1.0);
        let inc_gain_precomputed = incoming_track
            .as_ref()
            .map(|t| db_to_linear(t.replay_gain_db))
            .unwrap_or(1.0);

        staging_buf.clear();

        for _ in 0..frames_to_generate {
            if let Some(ref mut xfade) = crossfade_state {
                let t = xfade.current_frame as f32 / xfade.total_frames as f32;
                let theta = t * (std::f32::consts::PI / 2.0);
                let g_a = theta.cos();
                let g_b = theta.sin();

                for _ in 0..target_channels {
                    let s_a = current_track.as_mut().unwrap().pop_sample().unwrap_or(0.0) * cur_gain_precomputed * g_a;
                    let s_b = incoming_track.as_mut().unwrap().pop_sample().unwrap_or(0.0) * inc_gain_precomputed * g_b;
                    let mixed = ((s_a + s_b) * master_volume).clamp(-1.0, 1.0);
                    staging_buf.push(mixed);
                }

                xfade.current_frame += 1;
                if xfade.current_frame >= xfade.total_frames {
                    // Crossfade complete: transition to incoming track
                    crossfade_state = None;
                    current_track = incoming_track.take();
                    pending_next = None;
                    let new_dur_ms = (current_track.as_ref().unwrap().total_duration_secs * 1000.0) as u64;
                    dur_ms_atomic.store(new_dur_ms, Ordering::Relaxed);
                    break;
                }
            } else {
                let cur_trk = current_track.as_mut().unwrap();
                let frame_start = staging_buf.len();
                let mut eof_in_frame = false;

                for _ in 0..target_channels {
                    match cur_trk.pop_sample() {
                        Some(s) => {
                            let out = (s * cur_gain_precomputed * master_volume).clamp(-1.0, 1.0);
                            staging_buf.push(out);
                        }
                        None => {
                            eof_in_frame = true;
                            break;
                        }
                    }
                }

                if eof_in_frame {
                    staging_buf.truncate(frame_start);
                    if incoming_track.is_some() {
                        // True Gapless Transition on the immediate frame!
                        current_track = incoming_track.take();
                        pending_next = None;
                        let new_dur_ms = (current_track.as_ref().unwrap().total_duration_secs * 1000.0) as u64;
                        dur_ms_atomic.store(new_dur_ms, Ordering::Relaxed);
                        event_sink.lock().emit(CoreEvent::TrackTransitioned);
                        break;
                    } else {
                        track_ended = true;
                        break;
                    }
                }
            }
        }

        if !staging_buf.is_empty() {
            let n = staging_buf.len();
            if let Ok(mut chunk) = prod.write_chunk(n) {
                let (s1, s2) = chunk.as_mut_slices();
                let mid = s1.len();
                s1.copy_from_slice(&staging_buf[..mid]);
                s2.copy_from_slice(&staging_buf[mid..]);
                chunk.commit_all();
            }
        }

        if crossfade_state.is_some() {
            if let Some(ref inc) = incoming_track {
                let pos_ms = (inc.current_position_secs() * 1000.0) as u64;
                pos_ms_atomic.store(pos_ms, Ordering::Relaxed);
            }
        } else if let Some(ref cur_active) = current_track {
            let pos_ms = (cur_active.current_position_secs() * 1000.0) as u64;
            pos_ms_atomic.store(pos_ms, Ordering::Relaxed);
        }

        if track_ended {
            current_track = None;
            // Keep the CPAL stream running until any remaining samples in the ring buffer
            // (~500ms headroom) finish playing out before pausing and signaling TrackFinished.
            draining_eof = true;
            drain_started = Some(std::time::Instant::now());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_equal_power_crossfade_curve() {
        for step in 0..=1000 {
            let t = step as f32 / 1000.0;
            let theta = t * (std::f32::consts::PI / 2.0);
            let g_a = theta.cos();
            let g_b = theta.sin();
            let sum_of_squares = g_a * g_a + g_b * g_b;
            assert!(
                (sum_of_squares - 1.0).abs() < 1e-6,
                "Equal-power condition failed at t = {}: sum = {}",
                t,
                sum_of_squares
            );
        }
    }

    #[test]
    fn test_rubato_multi_rate_resampling() {
        let test_rates = [
            (44100, 48000),
            (48000, 44100),
            (88200, 48000),
            (96000, 44100),
            (96000, 48000),
            (176400, 48000),
            (192000, 48000),
            (192000, 44100),
        ];

        let chunk_size = 1024;
        let channels = 2;

        for (in_rate, out_rate) in test_rates {
            let ratio = out_rate as f64 / in_rate as f64;
            let params = InterpolationParameters {
                sinc_len: 64,
                f_cutoff: 0.95,
                interpolation: InterpolationType::Linear,
                oversampling_factor: 128,
                window: WindowFunction::Blackman2,
            };

            let mut resampler = SincFixedIn::<f32>::new(
                ratio,
                2.0,
                params,
                chunk_size,
                channels,
            ).unwrap();

            let dummy_input: Vec<Vec<f32>> = vec![vec![0.5f32; chunk_size]; channels];
            let mut dummy_output = resampler.output_buffer_allocate();

            let res = resampler.process_into_buffer(&dummy_input, &mut dummy_output, None);
            assert!(res.is_ok(), "Failed resampling from {} to {}", in_rate, out_rate);
            assert!(!dummy_output[0].is_empty(), "Output empty for {} to {}", in_rate, out_rate);
        }
    }

    #[test]
    fn test_track_decoder_resume_past_halfway_plays_to_end() {
        // Create a minimal 4-second 44100Hz 16-bit stereo PCM WAV in temp dir
        let sample_rate: u32 = 44100;
        let channels: u16 = 2;
        let duration_secs: u32 = 4;
        let total_frames = sample_rate * duration_secs;
        let data_bytes = total_frames * channels as u32 * 2;
        let mut wav = Vec::with_capacity(44 + data_bytes as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&channels.to_le_bytes());
        wav.extend_from_slice(&sample_rate.to_le_bytes());
        wav.extend_from_slice(&(sample_rate * channels as u32 * 2).to_le_bytes());
        wav.extend_from_slice(&(channels * 2).to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_bytes.to_le_bytes());
        wav.resize(44 + data_bytes as usize, 0);

        let wav_path = std::env::temp_dir().join(format!("prism_resume_test_{}.wav", std::process::id()));
        std::fs::write(&wav_path, &wav).unwrap();

        let mut decoder = TrackDecoder::open(
            wav_path.to_str().unwrap(),
            0.0,
            Some(2.5), // Resume past 50% of 4.0s track
            sample_rate,
            channels as usize,
        )
        .unwrap();

        let mut popped_samples = 0usize;
        while decoder.pop_sample().is_some() {
            popped_samples += 1;
        }
        let popped_frames = popped_samples / channels as usize;
        let _ = std::fs::remove_file(&wav_path);

        // Expect ~1.5 seconds (~66,150 frames) remaining, NOT 0 frames
        assert!(
            popped_frames >= 60_000,
            "Expected >= 60000 remaining frames when resuming at 2.5s of 4.0s, got {}",
            popped_frames
        );
    }

    #[test]
    fn test_should_finish_eof_drain() {
        let cap = 48_000;
        // Ring buffer still has unplayed samples and safety timeout hasn't elapsed
        assert!(!should_finish_eof_drain(cap - 24_000, cap, Duration::from_millis(100)));
        assert!(!should_finish_eof_drain(cap - 1, cap, Duration::from_millis(499)));
        // Ring buffer fully consumed by audio callback
        assert!(should_finish_eof_drain(cap, cap, Duration::from_millis(10)));
        // Safety cap prevents hanging if audio device stalls
        assert!(should_finish_eof_drain(cap - 1024, cap, Duration::from_millis(750)));
    }
}
