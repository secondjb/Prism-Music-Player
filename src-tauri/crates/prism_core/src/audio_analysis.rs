use rubato::{InterpolationParameters, InterpolationType, Resampler, SincFixedIn, WindowFunction};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use stratum_dsp::{analyze_audio, AnalysisConfig};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

static BACKGROUND_ANALYSIS_POOL: OnceLock<rayon::ThreadPool> = OnceLock::new();
static ANALYSIS_CANCELLED: AtomicBool = AtomicBool::new(false);
static ANALYSIS_GENERATION: AtomicU64 = AtomicU64::new(0);

#[cfg(target_os = "windows")]
pub fn set_current_thread_low_priority() {
    use windows::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_LOWEST,
    };
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_LOWEST);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_current_thread_low_priority() {}

/// Shared low-priority, concurrency-capped Rayon thread pool for heavy
/// background audio analysis (Key/BPM and ReplayGain) so active audio
/// playback and UI rendering are never starved of CPU or I/O.
pub fn background_analysis_pool() -> &'static rayon::ThreadPool {
    BACKGROUND_ANALYSIS_POOL.get_or_init(|| {
        let total_cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        let threads = (total_cores / 3).clamp(1, 3);
        rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|i| format!("prism-bg-analysis-{}", i))
            .start_handler(|_| set_current_thread_low_priority())
            .build()
            .expect("failed to build background analysis Rayon thread pool")
    })
}

/// Starts a new audio analysis generation, cancelling any earlier run.
pub fn begin_audio_analysis() -> u64 {
    ANALYSIS_CANCELLED.store(false, Ordering::SeqCst);
    ANALYSIS_GENERATION.fetch_add(1, Ordering::SeqCst) + 1
}

/// Cancels any in-flight Key/BPM audio analysis batch.
pub fn cancel_audio_analysis() {
    ANALYSIS_CANCELLED.store(true, Ordering::SeqCst);
    ANALYSIS_GENERATION.fetch_add(1, Ordering::SeqCst);
}

/// Returns true if the given analysis generation has been cancelled or superseded.
pub fn is_audio_analysis_cancelled(generation: u64) -> bool {
    ANALYSIS_CANCELLED.load(Ordering::SeqCst)
        || ANALYSIS_GENERATION.load(Ordering::SeqCst) != generation
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AudioAnalysisResult {
    pub bpm: Option<u32>,
    pub key: Option<String>,
}

/// Analyze audio file waveform to estimate BPM and Key efficiently
pub fn analyze_audio_waveform(path: &Path) -> AudioAnalysisResult {
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return AudioAnalysisResult { bpm: None, key: None },
    };

    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let format_opts: FormatOptions = Default::default();
    let metadata_opts: MetadataOptions = Default::default();
    let decoder_opts: DecoderOptions = Default::default();

    let probed = match symphonia::default::get_probe().format(&hint, mss, &format_opts, &metadata_opts) {
        Ok(p) => p,
        Err(_) => return AudioAnalysisResult { bpm: None, key: None },
    };

    let mut format = probed.format;
    let track = match format.default_track() {
        Some(t) => t,
        None => return AudioAnalysisResult { bpm: None, key: None },
    };

    let sample_rate = track.codec_params.sample_rate.unwrap_or(44100) as u32;
    let duration_secs = track
        .codec_params
        .n_frames
        .map(|f| f as f64 / sample_rate.max(1) as f64)
        .unwrap_or(0.0);
    let track_id = track.id;

    let mut decoder = match symphonia::default::get_codecs().make(&track.codec_params, &decoder_opts) {
        Ok(d) => d,
        Err(_) => return AudioAnalysisResult { bpm: None, key: None },
    };

    // TURBO MODE OPTIMIZATIONS:
    // Seek into chorus/drop region using coarse seek, then collect up to 15 seconds of mono audio
    let seek_secs = if duration_secs > 60.0 {
        45.0
    } else if duration_secs > 20.0 {
        duration_secs * 0.25
    } else {
        0.0
    };
    if seek_secs > 0.0 {
        if format
            .seek(
                symphonia::core::formats::SeekMode::Coarse,
                symphonia::core::formats::SeekTo::Time {
                    time: symphonia::core::units::Time::from(seek_secs),
                    track_id: Some(track_id),
                },
            )
            .is_ok()
        {
            decoder.reset();
        }
    }

    let max_samples = (sample_rate as usize) * 15;
    let mut samples: Vec<f32> = Vec::with_capacity(max_samples);

    // Allocate the sample buffer OUTSIDE the loop to avoid continuous heap allocations
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != track_id {
            continue;
        }

        if let Ok(audio_buf) = decoder.decode(&packet) {
            let spec = *audio_buf.spec();
            let num_channels = spec.channels.count().max(1);
            let num_frames = audio_buf.frames();

            if num_frames == 0 {
                continue;
            }

            // Lazily instantiate and grow buffer capacity if packet dimensions increase
            let needed = num_frames * num_channels;
            if sample_buf.as_ref().map_or(true, |b| b.capacity() < needed) {
                sample_buf = Some(SampleBuffer::<f32>::new(
                    audio_buf.capacity().max(num_frames) as u64,
                    spec,
                ));
            }

            if let Some(buf) = sample_buf.as_mut() {
                buf.copy_interleaved_ref(audio_buf);
                let pcm = buf.samples();

                for frame in 0..num_frames {
                    // Downmix interleaved channels to mono
                    let mut sum = 0.0f32;
                    for c in 0..num_channels {
                        let idx = frame * num_channels + c;
                        if idx < pcm.len() {
                            sum += pcm[idx];
                        }
                    }
                    samples.push(sum / (num_channels as f32));

                    if samples.len() >= max_samples {
                        break;
                    }
                }
            }
        }

        if samples.len() >= max_samples {
            break;
        }
    }

    if samples.len() < (sample_rate as usize) * 3 {
        return AudioAnalysisResult { bpm: None, key: None };
    }

    // High-resolution Audio Anti-Aliased Resampling via Rubato (downsample >48kHz to 44.1kHz)
    let (final_samples, final_sample_rate) = if sample_rate > 48000 {
        let target_sr = 44100u32;
        let resample_ratio = target_sr as f64 / sample_rate as f64;
        let chunk_size = 4096usize;

        let params = InterpolationParameters {
            sinc_len: 128,
            f_cutoff: 0.95,
            interpolation: InterpolationType::Linear,
            oversampling_factor: 256,
            window: WindowFunction::BlackmanHarris2,
        };

        let mut resampler = match SincFixedIn::<f32>::new(
            resample_ratio,
            2.0,
            params,
            chunk_size,
            1,
        ) {
            Ok(r) => r,
            Err(_) => return AudioAnalysisResult { bpm: None, key: None },
        };

        let expected_out_len = ((samples.len() as f64) * resample_ratio).round() as usize;
        let mut out_vec = Vec::with_capacity(expected_out_len + chunk_size);
        let mut out_buf = resampler.output_buffer_allocate();
        let mut pad_buf = vec![0.0f32; chunk_size];

        for chunk in samples.chunks(chunk_size) {
            let input_slice: &[f32] = if chunk.len() == chunk_size {
                chunk
            } else {
                pad_buf[..chunk.len()].copy_from_slice(chunk);
                pad_buf[chunk.len()..].fill(0.0);
                &pad_buf
            };
            let input_waves = [input_slice];
            if resampler.process_into_buffer(&input_waves, &mut out_buf, None).is_err() {
                return AudioAnalysisResult { bpm: None, key: None };
            }
            out_vec.extend_from_slice(&out_buf[0]);
        }

        out_vec.truncate(expected_out_len);
        (out_vec, target_sr)
    } else {
        (samples, sample_rate)
    };

    let config = AnalysisConfig::default();
    match analyze_audio(&final_samples, final_sample_rate, config) {
        Ok(result) => {
            let bpm = if result.bpm > 0.0 && result.bpm.is_finite() {
                let mut bpm_val = result.bpm;
                if bpm_val < 80.0 {
                    bpm_val *= 2.0;
                } else if bpm_val > 190.0 {
                    bpm_val /= 2.0;
                }
                Some(bpm_val.round() as u32)
            } else {
                None
            };

            AudioAnalysisResult {
                bpm,
                key: Some(result.key.name()),
            }
        }
        Err(e) => {
            eprintln!("stratum-dsp analysis failed: {:?}", e);
            AudioAnalysisResult { bpm: None, key: None }
        }
    }
}
