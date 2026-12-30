import React, { useState, useEffect, useRef } from 'react';
import { Disc } from 'lucide-react';
import { Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';
import { observeVisibility } from '../../utils/sharedIntersectionObserver';
import { MediaTile } from '../common/MediaTile';

export interface AlbumCardProps {
  albumName: string;
  albumTracks: Track[];
  artist: string;
  meta?: string;
  onPlay: () => void;
  onNavigate: () => void;
}

export const AlbumCard: React.FC<AlbumCardProps> = React.memo(({
  albumName,
  albumTracks,
  artist,
  meta,
  onPlay,
  onNavigate,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!cardRef.current) return;
    return observeVisibility(cardRef.current, () => setIsVisible(true));
  }, []);

  const firstTrack = albumTracks[0];
  const art = useTrackArt(isVisible ? firstTrack : null, { thumbnail: true, maxSize: 256 });
  const fallbackMeta = `${albumTracks.length} song${albumTracks.length !== 1 ? 's' : ''}`;

  return (
    <div ref={cardRef} className="min-w-0">
      <MediaTile
        title={albumName}
        subtitle={artist}
        meta={meta ?? fallbackMeta}
        imageUrl={art}
        shape="square"
        fallbackIcon={
          <Disc
            size={44}
            className="opacity-50"
            style={{ color: 'color-mix(in srgb, var(--color-stop-1, #a78bfa) 70%, #d4d4d8)' }}
          />
        }
        onClick={onNavigate}
        onPlay={() => onPlay()}
      />
    </div>
  );
});
