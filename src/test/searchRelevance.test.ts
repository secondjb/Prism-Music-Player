import { describe, expect, it } from 'vitest';
import { filterAndSortTracksByRelevance, scoreTrackSearchRelevance } from '../utils/searchRelevance';
import type { Track } from '../types/player';

function makeTrack(id: string, fields: Partial<Track>): Track {
  return {
    id,
    path: `C:\\Music\\${id}.flac`,
    title: 'Default Title',
    artist: 'Default Artist',
    album: 'Default Album',
    duration_secs: 200,
    sample_rate: 44100,
    bit_depth: 16,
    channels: 2,
    ...fields,
  };
}

describe('Search Relevance Sorting', () => {
  it('ranks Title > Artist > Album > Lyrics strictly regardless of match position', () => {
    const lyricsTrack = makeTrack('lyrics-hit', {
      title: 'Unrelated Song',
      artist: 'Someone Else',
      album: 'Random Record',
      unsynced_lyrics: '[00:10.00] Midnight drives and neon lights',
    });
    const albumTrack = makeTrack('album-hit', {
      title: 'Track Three',
      artist: 'Another Artist',
      album: 'After Midnight Sessions',
    });
    const artistTrack = makeTrack('artist-hit', {
      title: 'Opening Theme',
      artist: 'Midnight',
      album: 'First LP',
    });
    const titleSubTrack = makeTrack('title-sub', {
      title: 'Beforemidnight',
      artist: 'Other',
      album: 'Other',
    });
    const titleWordTrack = makeTrack('title-word', {
      title: 'City at Midnight',
      artist: 'Other',
      album: 'Other',
    });
    const titlePrefixTrack = makeTrack('title-prefix', {
      title: 'Midnight City',
      artist: 'M83',
      album: 'Hurry Up',
    });
    const titleExactTrack = makeTrack('title-exact', {
      title: 'Midnight',
      artist: 'Coldplay',
      album: 'Ghost Stories',
    });

    const input = [
      lyricsTrack,
      albumTrack,
      artistTrack,
      titleSubTrack,
      titleWordTrack,
      titlePrefixTrack,
      titleExactTrack,
    ];

    const ranked = filterAndSortTracksByRelevance(input, 'midnight', {
      lyricsMatchIds: new Set(['lyrics-hit']),
      allowInlineLyricsFallback: true,
    });

    expect(ranked.map((t) => t.id)).toEqual([
      'title-exact',
      'title-prefix',
      'title-word',
      'title-sub',
      'artist-hit',
      'album-hit',
      'lyrics-hit',
    ]);
  });

  it('ensures lyrics matches NEVER outrank title, artist, or album matches', () => {
    const tracks = [
      makeTrack('lyric-1', {
        title: 'Zebra',
        artist: 'Alpha',
        album: 'Beta',
        unsynced_lyrics: 'starlight starlight starlight',
      }),
      makeTrack('album-1', {
        title: 'Track 1',
        artist: 'Band',
        album: 'My Starlight Anthology',
      }),
      makeTrack('artist-1', {
        title: 'Track 2',
        artist: 'DJ Starlight, Guest',
        album: 'Mixtape',
      }),
      makeTrack('title-1', {
        title: 'Superstarlight',
        artist: 'Unknown',
        album: 'Unknown',
      }),
    ];

    const ranked = filterAndSortTracksByRelevance(tracks, 'starlight', {
      lyricsMatchIds: new Set(['lyric-1']),
    });

    expect(ranked.map((t) => t.id)).toEqual(['title-1', 'artist-1', 'album-1', 'lyric-1']);
  });

  it('scores individual split artists accurately (exact artist beats substring artist)', () => {
    const exactSplitArtist = makeTrack('split-exact', {
      title: 'Track A',
      artist: 'Pharrell Williams, Tyler, The Creator',
      album: 'Collab',
    });
    const substringArtist = makeTrack('artist-sub', {
      title: 'Track B',
      artist: 'The Creator Collective',
      album: 'Other',
    });

    const ranked = filterAndSortTracksByRelevance(
      [substringArtist, exactSplitArtist],
      'Tyler, The Creator'
    );
    expect(ranked.map((t) => t.id)).toEqual(['split-exact']);

    const exactScore = scoreTrackSearchRelevance(exactSplitArtist, 'Tyler, The Creator');
    const prefixArtist = makeTrack('artist-prefix', {
      title: 'Track C',
      artist: 'Tyler, The Creator & Friends',
      album: 'Other',
    });
    const prefixScore = scoreTrackSearchRelevance(prefixArtist, 'Tyler, The Creator');
    expect(exactScore!.score).toBeGreaterThan(prefixScore!.score);
  });
});
