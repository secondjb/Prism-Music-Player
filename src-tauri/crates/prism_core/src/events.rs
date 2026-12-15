use serde::Serialize;

use crate::loudness::ReplayGainProgressPayload;

/// Domain-level events emitted by `prism_core` without any UI/shell framework coupling.
#[derive(Debug, Clone, Serialize)]
pub enum CoreEvent {
    // Audio engine events
    AudioDeviceChanged(String),
    TrackTransitioned,
    TrackFinished,

    // Loudness scan events
    ReplayGainScanProgress(ReplayGainProgressPayload),

    // P2P sync events
    P2pClientCountChanged(usize),
    P2pRequestStateSync,
    P2pClientPaired {
        device_name: String,
        client_version: String,
        device_id: Option<String>,
    },
    P2pSyncModeUpdate {
        stats_only: bool,
        sender_device_id: Option<String>,
    },
    P2pNetworkChanged(String),
    P2pCommand(serde_json::Value),
    P2pRemoteStateSync(serde_json::Value),
    P2pSwapDevice {
        target_device_id: String,
    },
    P2pRoutingSync {
        is_desktop_enabled: bool,
        is_companion_enabled: bool,
        starred_device_id: Option<String>,
    },
    P2pStatsSynced(usize),
    P2pPlaylistSync(serde_json::Value),
    P2pManifestReq,
    P2pManifestResp(serde_json::Value),
    P2pTrackNotFound {
        track_title: String,
        track_artist: String,
        track_filename: String,
    },
    P2pFileReceived(String),
}

/// Sink for receiving domain events from `prism_core`.
pub trait CoreEventSink: Send + Sync {
    fn emit(&self, event: CoreEvent);
}

/// No-op event sink used as the default when no listener is attached.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopEventSink;

impl CoreEventSink for NoopEventSink {
    fn emit(&self, _event: CoreEvent) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    struct RecordingEventSink {
        events: Arc<Mutex<Vec<CoreEvent>>>,
    }

    impl CoreEventSink for RecordingEventSink {
        fn emit(&self, event: CoreEvent) {
            self.events.lock().unwrap().push(event);
        }
    }

    #[test]
    fn test_recording_event_sink_receives_events() {
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let sink: Arc<dyn CoreEventSink> = Arc::new(RecordingEventSink {
            events: Arc::clone(&recorded),
        });

        sink.emit(CoreEvent::AudioDeviceChanged("Speakers (WASAPI)".to_string()));
        sink.emit(CoreEvent::TrackTransitioned);
        sink.emit(CoreEvent::TrackFinished);
        sink.emit(CoreEvent::P2pClientCountChanged(2));
        sink.emit(CoreEvent::P2pStatsSynced(5));

        let events = recorded.lock().unwrap();
        assert_eq!(events.len(), 5);
        assert!(matches!(&events[0], CoreEvent::AudioDeviceChanged(name) if name == "Speakers (WASAPI)"));
        assert!(matches!(&events[1], CoreEvent::TrackTransitioned));
        assert!(matches!(&events[2], CoreEvent::TrackFinished));
        assert!(matches!(&events[3], CoreEvent::P2pClientCountChanged(2)));
        assert!(matches!(&events[4], CoreEvent::P2pStatsSynced(5)));
    }

    #[test]
    fn test_noop_event_sink_does_not_panic() {
        let sink = NoopEventSink;
        sink.emit(CoreEvent::TrackFinished);
        sink.emit(CoreEvent::P2pManifestReq);
    }
}
