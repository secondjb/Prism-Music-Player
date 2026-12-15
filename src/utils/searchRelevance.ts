import type { Track } from '../types/player';
import { getTrackArtists, type ArtistSplitOptions } from './artistParser';

/**
 * Search relevance tier weights.
 * Guarantees strict ordering:
 *   Title match > Artist match > Album match > Lyrics match
 * regardless of sub-tier match quality (even a substring title match outranks an exact artist match,
 * and an album substring match strictly outranks any lyrics match).
 */
const TIER_BASE = {
  TITLE: 4000,
  ARTIST: 3000,
  ALBUM: 2000,
  MULTI_FIELD: 1500,
  LYRICS: 1000,
} as const;

const MATCH_QUALITY = {
  EXACT: 400,
  PREFIX: 300,
  WORD_BOUNDARY: 200,
  SUBSTRING: 100,
} as const;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getWordBoundaryRegex(query: string): RegExp {
  const escaped = escapeRegex(query);
  // Use unicode/word boundary fallback so queries starting with punctuation/symbols don't break
  return new RegExp(`(?:^|[\\s\\(\\[\\{\"'\\-_/.,:;!?])${escaped}`, 'i');
}

function scoreFieldMatch(
  fieldValue: string | null | undefined,
  normalizedQuery: string,
  wordBoundaryRe: RegExp
): number {
  if (!fieldValue) return 0;
  const normalizedField = fieldValue.trim().toLowerCase();
  if (!normalizedField) return 0;

  if (normalizedField === normalizedQuery) {
    return MATCH_QUALITY.EXACT;
  }
  if (normalizedField.startsWith(normalizedQuery)) {
    // Shorter fields that start with the query are closer matches
    const closenessBonus = Math.max(0, 50 - Math.min(50, normalizedField.length - normalizedQuery.length));
    return MATCH_QUALITY.PREFIX + closenessBonus;
  }
  if (wordBoundaryRe.test(normalizedField)) {
    const idx = normalizedField.indexOf(normalizedQuery);
    const posBonus = idx >= 0 ? Math.max(0, 40 - Math.min(40, idx)) : 0;
    return MATCH_QUALITY.WORD_BOUNDARY + posBonus;
  }
  const subIdx = normalizedField.indexOf(normalizedQuery);
  if (subIdx !== -1) {
    const posBonus = Math.max(0, 40 - Math.min(40, subIdx));
    return MATCH_QUALITY.SUBSTRING + posBonus;
  }
  return 0;
}

export interface SearchScoreResult {
  score: number;
  tier: 'title' | 'artist' | 'album' | 'multi' | 'lyrics';
}

/**
 * Computes search relevance score for a single track.
 * Returns null if the track does not match `query` in metadata or lyrics.
 */
export function scoreTrackSearchRelevance(
  track: Track,
  query: string,
  options?: {
    lyricsMatchIds?: Set<string>;
    allowInlineLyricsFallback?: boolean;
    artistOptions?: ArtistSplitOptions;
  }
): SearchScoreResult | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;

  const wordBoundaryRe = getWordBoundaryRegex(q);

  // Tier 1: Title match (exact > prefix > word-boundary > substring)
  const titleScore = scoreFieldMatch(track.title, q, wordBoundaryRe);
  if (titleScore > 0) {
    return { score: TIER_BASE.TITLE + titleScore, tier: 'title' };
  }

  // Tier 2: Artist match (checks individual split artists as well as raw artist string)
  const splitArtists = getTrackArtists(track, options?.artistOptions);
  let bestArtistScore = scoreFieldMatch(track.artist, q, wordBoundaryRe);
  for (const individual of splitArtists) {
    const s = scoreFieldMatch(individual, q, wordBoundaryRe);
    if (s > bestArtistScore) bestArtistScore = s;
  }
  if (bestArtistScore > 0) {
    return { score: TIER_BASE.ARTIST + bestArtistScore, tier: 'artist' };
  }

  // Tier 3: Album match
  const albumScore = scoreFieldMatch(track.album, q, wordBoundaryRe);
  if (albumScore > 0) {
    return { score: TIER_BASE.ALBUM + albumScore, tier: 'album' };
  }

  // Tier 3.5: Multi-token metadata match across title + artist + album (all tokens must appear in metadata)
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const titleLower = (track.title || '').toLowerCase();
    const artistLower = (track.artist || '').toLowerCase();
    const albumLower = (track.album || '').toLowerCase();
    const combined = `${titleLower} ${artistLower} ${albumLower}`;
    if (tokens.every((tok) => combined.includes(tok))) {
      // Bonus for tokens hitting title > artist > album
      let tokenBonus = 0;
      for (const tok of tokens) {
        if (titleLower.includes(tok)) tokenBonus += 30;
        else if (artistLower.includes(tok)) tokenBonus += 20;
        else tokenBonus += 10;
      }
      return { score: TIER_BASE.MULTI_FIELD + Math.min(300, tokenBonus), tier: 'multi' };
    }
  }

  // Tier 4: Lyrics match (ALWAYS strictly below Title, Artist, and Album)
  const hasDbLyricHit = options?.lyricsMatchIds?.has(track.id) ?? false;
  let lyricScore = hasDbLyricHit ? MATCH_QUALITY.SUBSTRING : 0;

  if (track.unsynced_lyrics && (hasDbLyricHit || options?.allowInlineLyricsFallback)) {
    const cleanLyrics = track.unsynced_lyrics.replace(/\[\d+:\d+(?:\.\d+)?\]/g, ' ');
    const inlineScore = scoreFieldMatch(cleanLyrics, q, wordBoundaryRe);
    if (inlineScore > lyricScore) lyricScore = inlineScore;
  }

  if (lyricScore > 0) {
    return { score: TIER_BASE.LYRICS + lyricScore, tier: 'lyrics' };
  }

  return null;
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Filters and sorts tracks by search relevance:
 * Title (exact > prefix > word-boundary > substring) > Artist > Album > Multi-token metadata > Lyrics.
 * Ties preserve deterministic tie-breakers (alphabetical title, then original order).
 */
export function filterAndSortTracksByRelevance(
  tracks: Track[],
  query: string,
  options?: {
    lyricsMatchIds?: Set<string>;
    allowInlineLyricsFallback?: boolean;
    artistOptions?: ArtistSplitOptions;
  }
): Track[] {
  const q = query.trim();
  if (!q) return tracks;

  const scored: Array<{ track: Track; score: number; index: number }> = [];
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    const res = scoreTrackSearchRelevance(track, q, options);
    if (res) {
      scored.push({ track, score: res.score, index: i });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const titleCmp = NATURAL_COLLATOR.compare(a.track.title || '', b.track.title || '');
    if (titleCmp !== 0) return titleCmp;
    return a.index - b.index;
  });

  return scored.map((entry) => entry.track);
}
