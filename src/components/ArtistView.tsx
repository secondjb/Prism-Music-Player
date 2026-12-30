import React, { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track } from '../types/player';
import { ArtistDetailHeader } from './artists/ArtistDetailHeader';
import { ArtistAlbumSection } from './artists/ArtistAlbumSection';
import { trackHasArtist } from '../utils/artistParser';

export const ArtistView: React.FC = () => {
  const selectedArtist = usePlayerStore((s) => s.selectedArtist);
  const tracks = usePlayerStore((s) => s.tracks);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const artistSplitOptions = usePlayerStore(
    useShallow((s) => ({
      trackArtistOverrides: s.trackArtistOverrides,
      artistStringOverrides: s.artistStringOverrides,
      knownCommaArtists: s.knownCommaArtists,
      verifiedCommaArtistsCache: s.verifiedCommaArtistsCache,
    }))
  );

  const artistTracks = useMemo(() => {
    if (!selectedArtist) return [];
    return tracks.filter((t) => trackHasArtist(t, selectedArtist, artistSplitOptions));
  }, [tracks, selectedArtist, artistSplitOptions]);

  if (!selectedArtist) return null;

  const albumsMap: Record<string, Track[]> = {};
  artistTracks.forEach((track) => {
    const albumName = track.album || 'Unknown Album';
    if (!albumsMap[albumName]) {
      albumsMap[albumName] = [];
    }
    albumsMap[albumName].push(track);
  });

  const sortedAlbums = Object.keys(albumsMap).sort();

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="shrink-0">
        <ArtistDetailHeader
          artistName={selectedArtist}
          totalSongs={artistTracks.length}
          fallbackTrack={artistTracks[0] ?? null}
          onBack={() => setActiveTab('artists')}
        />
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto pr-1 pb-16 pt-4 custom-scrollbar">
        <div className="flex flex-col gap-2">
          {sortedAlbums.map((albumName) => (
            <ArtistAlbumSection
              key={albumName}
              albumName={albumName}
              tracks={albumsMap[albumName]}
              artistName={selectedArtist}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
