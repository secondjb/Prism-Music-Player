import React, { useState } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { PlayerTrackInfo } from './player/PlayerTrackInfo';
import { PlayerControls } from './player/PlayerControls';
import { TrackProgressBar } from './player/TrackProgressBar';
import { PlayerVolumeControl } from './player/PlayerVolumeControl';
import { PlayerActions } from './player/PlayerActions';
import { CreatePlaylistModal } from './CreatePlaylistModal';

export const BottomBar: React.FC = () => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const previousTrack = usePlayerStore((s) => s.previousTrack);
  const isLiked = usePlayerStore((s) =>
    s.currentTrack ? s.likedTrackIds.includes(s.currentTrack.id) : false
  );
  const toggleLikeTrack = usePlayerStore((s) => s.toggleLikeTrack);
  const shuffleEnabled = usePlayerStore((s) => s.shuffleEnabled);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const cycleRepeatMode = usePlayerStore((s) => s.cycleRepeatMode);
  const showAudioSpecs = usePlayerStore((s) => s.showAudioSpecs);
  const showLyricsFullscreen = usePlayerStore((s) => s.showLyricsFullscreen);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const createPlaylist = usePlayerStore((s) => s.createPlaylist);
  const addTrackToPlaylist = usePlayerStore((s) => s.addTrackToPlaylist);

  const [showCreatePlaylistModal, setShowCreatePlaylistModal] = useState(false);

  const isLyricsActive = showLyricsFullscreen || activeTab === 'lyrics';

  const handleCreatePlaylistConfirm = (playlistName: string) => {
    if (currentTrack) {
      createPlaylist(playlistName);
      setTimeout(() => {
        const latest = usePlayerStore.getState().playlists;
        const created = latest.find((p) => p.name === playlistName);
        if (created) {
          addTrackToPlaylist(created.id, currentTrack.id);
        }
      }, 50);
    }
  };

  return (
    <footer
      className="mx-2 mb-2 h-[88px] rounded-2xl flex items-center justify-between gap-2 sm:gap-4 px-4 sm:px-5 md:px-6 border border-white/[0.05] relative z-30 bg-white/[0.03] shadow-[inset_0_1px_0_rgba(255,255,255,0.055),0_8px_28px_rgba(0,0,0,0.28)]"
    >
      {/* 1. Track Info (Left) */}
      <PlayerTrackInfo
        currentTrack={currentTrack}
        isLiked={isLiked}
        onToggleLike={toggleLikeTrack}
        showAudioSpecs={showAudioSpecs}
        onOpenCreatePlaylistModal={() => setShowCreatePlaylistModal(true)}
      />

      {/* 2. Audio Controls & Expressive Seek Bar (Center) */}
      <div className="flex flex-col items-center justify-center gap-1.5 flex-[2] max-w-[640px] min-w-[200px] px-1 sm:px-3 pt-2 pb-1.5 overflow-visible">
        <PlayerControls
          isPlaying={isPlaying}
          onTogglePlay={togglePlay}
          onNextTrack={() => nextTrack()}
          onPreviousTrack={previousTrack}
          shuffleEnabled={shuffleEnabled}
          onToggleShuffle={toggleShuffle}
          repeatMode={repeatMode}
          onCycleRepeatMode={cycleRepeatMode}
        />
        <TrackProgressBar isLyricsActive={isLyricsActive} />
      </div>

      {/* 3. Volume & Extra Actions (Right) */}
      <div className="flex items-center justify-end gap-1 sm:gap-2 md:gap-3 flex-1 max-w-[35%] sm:max-w-[40%] md:max-w-[35%] lg:max-w-[30%] min-w-0 shrink-0">
        <PlayerVolumeControl />
        <PlayerActions />
      </div>

      {/* Create Playlist Modal (when triggered via context menu) */}
      <CreatePlaylistModal
        isOpen={showCreatePlaylistModal}
        onClose={() => setShowCreatePlaylistModal(false)}
        onConfirm={handleCreatePlaylistConfirm}
      />
    </footer>
  );
};
