import React, { useState, useEffect, useRef } from 'react';
import { User } from 'lucide-react';
import { Track } from '../../types/player';
import { useArtistImage } from '../../utils/artistImageFetcher';
import { observeVisibility } from '../../utils/sharedIntersectionObserver';
import { MediaTile } from '../common/MediaTile';

export interface ArtistCardProps {
  artistName: string;
  artistTracks: Track[];
  meta?: string;
  onPlay: () => void;
  onNavigate: () => void;
}

export const ArtistCard: React.FC<ArtistCardProps> = React.memo(({
  artistName,
  artistTracks,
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

  const firstTrack = artistTracks[0];
  const { imageUrl: art } = useArtistImage(
    isVisible ? artistName : null,
    isVisible ? firstTrack : null,
    { maxSize: 256 }
  );

  const fallbackMeta = `${artistTracks.length} song${artistTracks.length !== 1 ? 's' : ''}`;

  return (
    <div ref={cardRef} className="min-w-0">
      <MediaTile
        title={artistName}
        meta={meta ?? fallbackMeta}
        imageUrl={art}
        shape="circle"
        fallbackIcon={
          <User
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
