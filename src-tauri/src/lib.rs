pub mod commands;
pub mod events;
#[cfg(target_os = "windows")]
pub mod taskbar;

pub use prism_core::{
    audio, audio_analysis, library_db, loudness, metadata, playback_state, stats, sync,
};

use audio::GlobalAudioEngine;
use commands::MediaControlState;
use events::TauriEventSink;
use souvlaki::{MediaControlEvent, MediaControls, MediaPlayback, PlatformConfig};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

#[no_mangle]
pub extern "C" fn __cxa_pure_virtual() {
    eprintln!("C++ __cxa_pure_virtual called");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--js-flags=--optimize-for-size",
        );
    }
    // Limit Rayon's global thread pool to leave at least 1-2 CPU cores free
    // for the OS and the frontend WebView, preventing system UI stutter.
    let total_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let rayon_threads = if total_cores <= 2 {
        1
    } else if total_cores <= 4 {
        total_cores - 1
    } else {
        total_cores - 2
    };

    if let Err(e) = rayon::ThreadPoolBuilder::new()
        .num_threads(rayon_threads)
        .thread_name(|i| format!("prism-rayon-{}", i))
        .build_global()
    {
        eprintln!("[Rayon] Global thread pool initialization: {}", e);
    }

    let engine = GlobalAudioEngine::new();
    let engine_warm = engine.clone();
    let engine_setup = engine.clone();

    let sync_state = std::sync::Arc::new(sync::SyncState::new(9876));
    let sync_state_server = sync_state.clone();
    let main_minimized_state = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

    tauri::Builder::default()
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let event_sink: Arc<dyn prism_core::CoreEventSink> =
                Arc::new(TauriEventSink(app_handle.clone()));
            engine_setup.set_event_sink(event_sink.clone());

            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            let stats_db = Arc::new(stats::init_db(&app_data_dir));
            app.manage(stats_db.clone());
            app.manage(Arc::new(playback_state::init_db(&app_data_dir)));

            // Initialize P2P LAN WebSocket sync server & mDNS beacon
            sync::start_p2p_sync_server(event_sink, sync_state_server, Some(stats_db));

            #[cfg(desktop)]
            {
                #[cfg(target_os = "windows")]
                let raw_hwnd = app
                    .get_webview_window("main")
                    .or_else(|| app.webview_windows().values().next().cloned())
                    .and_then(|w| w.hwnd().ok())
                    .map(|h| h.0 as isize);

                #[cfg(target_os = "windows")]
                if let Some(hwnd_val) = raw_hwnd {
                    let taskbar_app = app.handle().clone();
                    if let Err(e) = taskbar::init_taskbar(&taskbar_app, hwnd_val) {
                        eprintln!("[Taskbar] Failed to initialize thumbnail buttons: {}", e);
                    }
                }

                #[cfg(target_os = "windows")]
                let controls_opt = if let Some(h) = raw_hwnd {
                    let config = PlatformConfig {
                        dbus_name: "prism_music_player",
                        display_name: "Prism Music Player",
                        hwnd: Some(h as *mut std::ffi::c_void),
                    };
                    MediaControls::new(config).ok()
                } else {
                    None
                };

                #[cfg(not(target_os = "windows"))]
                let controls_opt = {
                    let config = PlatformConfig {
                        dbus_name: "prism_music_player",
                        display_name: "Prism Music Player",
                        hwnd: None,
                    };
                    MediaControls::new(config).ok()
                };

                if let Some(mut controls) = controls_opt {
                    if controls
                        .attach(move |event| {
                            let event_name = match event {
                                MediaControlEvent::Play => "play",
                                MediaControlEvent::Pause => "pause",
                                MediaControlEvent::Toggle => "toggle",
                                MediaControlEvent::Next => "next",
                                MediaControlEvent::Previous => "previous",
                                _ => return,
                            };
                            let _ = app_handle.emit("media-control", event_name);
                        })
                        .is_ok()
                    {
                        let _ = controls.set_playback(MediaPlayback::Stopped);
                        app.manage(MediaControlState(Mutex::new(Some(controls))));
                    } else {
                        app.manage(MediaControlState(Mutex::new(None)));
                    }
                } else {
                    app.manage(MediaControlState(Mutex::new(None)));
                }
            }

            #[cfg(not(desktop))]
            {
                app.manage(MediaControlState(Mutex::new(None)));
            }

            #[cfg(debug_assertions)]
            {
                if let Some(main_window) = app.get_webview_window("main") {
                    main_window.open_devtools();
                }
            }

            // Pre-warm audio devices cache asynchronously on startup so device modal opens instantly (<1ms)
            std::thread::spawn(move || {
                let _ = engine_warm.get_output_details(false);
            });

            Ok(())
        })
        .manage(engine)
        .manage(sync_state)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(move |window, event| {
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Resized(_) => {
                        if let Ok(minimized) = window.is_minimized() {
                            let prev = main_minimized_state.swap(minimized, std::sync::atomic::Ordering::Relaxed);
                            if prev != minimized {
                                let _ = window.emit("window-minimized-changed", minimized);
                                if minimized {
                                    if let Some(db_state) = window.try_state::<Arc<playback_state::PlaybackStateDb>>() {
                                        if let Ok(guard) = db_state.db.lock() {
                                            if let Some(ref conn) = *guard {
                                                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                                            }
                                        }
                                    }
                                    if let Ok(app_data_dir) = window.app_handle().path().app_data_dir() {
                                        library_db::checkpoint_wal(&app_data_dir);
                                    }
                                    #[cfg(target_os = "windows")]
                                    unsafe {
                                        use windows::Win32::System::ProcessStatus::K32EmptyWorkingSet;
                                        use windows::Win32::System::Threading::GetCurrentProcess;
                                        let _ = K32EmptyWorkingSet(GetCurrentProcess());
                                    }
                                }
                            }
                        }
                    }
                    tauri::WindowEvent::CloseRequested { .. } => {
                        if let Some(db_state) = window.try_state::<Arc<playback_state::PlaybackStateDb>>() {
                            playback_state::flush_engine_position_on_exit(
                                &db_state,
                                &window.state::<GlobalAudioEngine>(),
                            );
                            if let Ok(guard) = db_state.db.lock() {
                                if let Some(ref conn) = *guard {
                                    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                                }
                            }
                        }
                        if let Ok(app_data_dir) = window.app_handle().path().app_data_dir() {
                            library_db::checkpoint_wal(&app_data_dir);
                        }
                        if let Some(ss) = window.try_state::<Arc<sync::SyncState>>() {
                            ss.shutdown_mdns();
                        }
                        std::process::exit(0);
                    }
                    _ => {}
                }
            } else if window.label() == "lyrics-popout" {
                if let tauri::WindowEvent::Destroyed = event {
                    let _ = window.app_handle().emit("lyrics-popout-closed", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::scan_directory,
            commands::scan_libraries,
            commands::cancel_library_operations,
            commands::get_stale_library_cache_counts,
            commands::prune_stale_library_cache,
            commands::validate_directory_path,
            commands::refresh_libraries,
            commands::purge_missing_tracks,
            commands::scan_sample_folder,
            commands::save_library,
            commands::load_library,
            commands::load_library_chunk,
            commands::get_track_art,
            commands::clear_art_cache,
            commands::get_track_lyrics,
            commands::embed_lyrics,
            commands::get_cached_romanized_lyrics,
            commands::save_cached_romanized_lyrics,
            commands::get_cached_album_palette,
            commands::save_cached_album_palette,
            commands::search_tracks_by_lyrics,
            commands::get_artist_image,
            commands::clear_artist_image_cache,
            commands::get_artist_split_cache,
            commands::save_artist_split_cache,
            commands::export_tracks_for_curation,
            commands::import_curated_tags,
            commands::get_curation_stats,
            commands::analyze_library_lyric_metrics,
            commands::get_lyric_metrics_stats,
            commands::play_audio,
            commands::set_next_track,
            commands::pause_audio,
            commands::resume_audio,
            commands::stop_audio,
            commands::update_media_controls_playback,
            commands::set_taskbar_playback_state,
            commands::update_media_controls_metadata,
            commands::seek_audio,
            commands::set_volume,
            commands::set_replay_gain,
            commands::get_playback_position,
            commands::get_audio_output_details,
            commands::set_audio_output_device,
            commands::filter_tracks,
            commands::dj_chat_turn,
            commands::dj_requery,
            commands::detect_local_ai_servers,
            commands::get_smart_match_status,
            commands::download_smart_match_model,
            commands::delete_smart_match_model,
            commands::rebuild_smart_match_index,
            commands::analyze_library_audio,
            commands::cancel_library_audio_analysis,
            commands::clear_library_audio_analysis,
            commands::analyze_library_batch_turbo,
            commands::analyze_track_audio,
            commands::scan_replaygain_batch,
            commands::cancel_replaygain_scan,
            commands::calculate_single_track_gain,
            commands::log_listening_event,
            commands::fetch_listening_events,
            commands::delete_listening_history,
            commands::save_playback_queue,
            commands::save_playback_position,
            commands::load_playback_state,
            commands::open_lyrics_popout,
            commands::close_lyrics_popout,
            commands::toggle_lyrics_popout,
            commands::get_p2p_sync_info,
            commands::regenerate_p2p_pairing_token,
            commands::broadcast_p2p_frame,
            commands::send_p2p_stats_sync,
            commands::set_p2p_active_device,
            commands::setup_adb_reverse,
            commands::send_p2p_file,
            commands::unpair_p2p_device,
            commands::set_p2p_stats_only_sync,
            commands::get_p2p_stats_only_sync,
            commands::discover_p2p_peers,
            commands::resolve_p2p_peer,
            log_frontend_message
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
fn log_frontend_message(level: String, message: String) {
    eprintln!("[Frontend:{}] {}", level, message);
}

