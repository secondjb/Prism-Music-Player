import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Track } from '../../types/player';
import { usePlayerStore } from '../../store/usePlayerStore';
import { getTrackArtists, splitArtistString, normalizeArtistKey } from '../../utils/artistParser';

export interface ArtistLinksProps {
  track?: Track | null;
  artistText?: string | null;
  className?: string;
  linkClassName?: string;
  separatorClassName?: string;
  style?: React.CSSProperties;
  onBeforeNavigate?: () => void;
}

export const ArtistLinks: React.FC<ArtistLinksProps> = ({
  track,
  artistText,
  className = '',
  linkClassName = '',
  separatorClassName = 'text-zinc-500',
  style,
  onBeforeNavigate,
}) => {
  const navigateToArtist = usePlayerStore((s) => s.navigateToArtist);
  const artistOptions = usePlayerStore(
    useShallow((s) => ({
      trackArtistOverrides: s.trackArtistOverrides,
      artistStringOverrides: s.artistStringOverrides,
      knownCommaArtists: s.knownCommaArtists,
      verifiedCommaArtistsCache: s.verifiedCommaArtistsCache,
    }))
  );

  const artists = track
    ? getTrackArtists(track, artistOptions)
    : splitArtistString(artistText, artistOptions);

  const isSingleUnknown =
    artists.length === 1 && normalizeArtistKey(artists[0]) === 'unknown artist';

  if (isSingleUnknown) {
    return (
      <span className={className} style={style}>
        Unknown Artist
      </span>
    );
  }

  return (
    <span className={className} style={style} title={artists.join(', ')}>
      {artists.map((artistName, idx) => (
        <React.Fragment key={`${artistName}-${idx}`}>
          {idx > 0 && <span className={separatorClassName}>, </span>}
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation();
              onBeforeNavigate?.();
              navigateToArtist(artistName);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                onBeforeNavigate?.();
                navigateToArtist(artistName);
              }
            }}
            className={`cursor-pointer hover:underline ${linkClassName}`}
          >
            {artistName}
          </span>
        </React.Fragment>
      ))}
    </span>
  );
};
