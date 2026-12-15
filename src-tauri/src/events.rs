use prism_core::{CoreEvent, CoreEventSink};
use tauri::{AppHandle, Emitter};

/// Bridges `prism_core::CoreEvent` into Tauri frontend events.
pub struct TauriEventSink(pub AppHandle);

impl CoreEventSink for TauriEventSink {
    fn emit(&self, event: CoreEvent) {
        match event {
            CoreEvent::AudioDeviceChanged(name) => {
                let _ = self.0.emit("audio-device-changed", name);
            }
            CoreEvent::TrackTransitioned => {
                let _ = self.0.emit("track-transitioned", ());
            }
            CoreEvent::TrackFinished => {
                let _ = self.0.emit("track-finished", ());
            }
            CoreEvent::ReplayGainScanProgress(payload) => {
                let _ = self.0.emit("replaygain-scan-progress", payload);
            }
            CoreEvent::P2pClientCountChanged(count) => {
                let _ = self.0.emit("p2p-client-count-changed", count);
            }
            CoreEvent::P2pRequestStateSync => {
                let _ = self.0.emit("p2p-request-state-sync", ());
            }
            CoreEvent::P2pClientPaired {
                device_name,
                client_version,
                device_id,
            } => {
                let _ = self.0.emit(
                    "p2p-client-paired",
                    serde_json::json!({
                        "deviceName": device_name,
                        "clientVersion": client_version,
                        "deviceId": device_id
                    }),
                );
            }
            CoreEvent::P2pSyncModeUpdate {
                stats_only,
                sender_device_id,
            } => {
                let _ = self.0.emit(
                    "p2p-sync-mode-update",
                    serde_json::json!({
                        "statsOnly": stats_only,
                        "senderDeviceId": sender_device_id
                    }),
                );
            }
            CoreEvent::P2pNetworkChanged(host) => {
                let _ = self.0.emit("p2p-network-changed", host);
            }
            CoreEvent::P2pCommand(payload) => {
                let _ = self.0.emit("p2p-command", payload);
            }
            CoreEvent::P2pRemoteStateSync(playback_state) => {
                let _ = self.0.emit("p2p-remote-state-sync", playback_state);
            }
            CoreEvent::P2pSwapDevice { target_device_id } => {
                let _ = self.0.emit(
                    "p2p-swap-device",
                    serde_json::json!({
                        "targetDeviceId": target_device_id
                    }),
                );
            }
            CoreEvent::P2pRoutingSync {
                is_desktop_enabled,
                is_companion_enabled,
                starred_device_id,
            } => {
                let _ = self.0.emit(
                    "p2p-routing-sync",
                    serde_json::json!({
                        "isDesktopEnabled": is_desktop_enabled,
                        "isCompanionEnabled": is_companion_enabled,
                        "starredDeviceId": starred_device_id
                    }),
                );
            }
            CoreEvent::P2pStatsSynced(inserted) => {
                let _ = self.0.emit("p2p-stats-synced", inserted);
            }
            CoreEvent::P2pPlaylistSync(payload) => {
                let _ = self.0.emit("p2p-playlist-sync", payload);
            }
            CoreEvent::P2pManifestReq => {
                let _ = self.0.emit("p2p-manifest-req", ());
            }
            CoreEvent::P2pManifestResp(tracks) => {
                let _ = self.0.emit("p2p-manifest-resp", tracks);
            }
            CoreEvent::P2pTrackNotFound {
                track_title,
                track_artist,
                track_filename,
            } => {
                let _ = self.0.emit(
                    "p2p-track-not-found",
                    serde_json::json!({
                        "trackTitle": track_title,
                        "trackArtist": track_artist,
                        "trackFilename": track_filename
                    }),
                );
            }
            CoreEvent::P2pFileReceived(path) => {
                let _ = self.0.emit("p2p-file-received", path);
            }
        }
    }
}
