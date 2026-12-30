import React from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { TrackList } from './TrackList';
import { useTrackArt } from '../utils/useTrackArt';
import { AlbumDetailHeader } from './albums/AlbumDetailHeader';

export const AlbumView: React.FC = () => {
  const selectedAlbum = usePlayerStore((s) => s.selectedAlbum);
  const tracks = usePlayerStore((s) => s.tracks);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const setQueue = usePlayerStore((s) => s.setQueue);
  const playIndex = usePlayerStore((s) => s.playIndex);

  if (!selectedAlbum) return null;

  const albumTracks = tracks.filter((t) => t.album === selectedAlbum || (!t.album && selectedAlbum === 'Unknown Album'));
  const firstTrack = albumTracks[0];
  const artistName = firstTrack?.artist || 'Unknown Artist';
  const art = useTrackArt(firstTrack);

  const playAlbum = () => {
    setQueue(albumTracks);
    playIndex(0);
  };

  return (
    <div className="flex flex-col h-full overflow-y-auto pr-1 pb-16 custom-scrollbar">
      <AlbumDetailHeader
        albumName={selectedAlbum}
        artistName={artistName}
        songCount={albumTracks.length}
        artUrl={art}
        onPlayAlbum={playAlbum}
        onBack={() => setActiveTab('albums')}
      />

      <div className="px-1 sm:px-2 pt-2 pb-12">
        <TrackList tracks={albumTracks} hideControls autoHeight />
      </div>
    </div>
  );
};
