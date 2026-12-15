import { invoke } from '@tauri-apps/api/core';
import type { Track } from '../types/player';

export interface VerifiedCommaArtistEntry {
  isSingleArtist: boolean;
  canonicalName?: string;
  source?: 'itunes' | 'musicbrainz' | 'manual';
  checkedAt: number;
}

export interface ArtistSplitOptions {
  trackArtistOverrides?: Record<string, string[]>;
  artistStringOverrides?: Record<string, string[]>;
  knownCommaArtists?: string[];
  verifiedCommaArtistsCache?: Record<string, VerifiedCommaArtistEntry>;
}

/**
 * Curated canonical list of well-known artists/bands whose names legitimately contain commas.
 * Stored in lowercase for matching; canonical casing is preserved if exact match or original text casing.
 */
export const CANONICAL_COMMA_ARTISTS: readonly string[] = [
  'Tyler, The Creator',
  'Earth, Wind & Fire',
  'Earth, Wind, and Fire',
  'Crosby, Stills, Nash & Young',
  'Crosby, Stills & Nash',
  'Black Country, New Road',
  'Emerson, Lake & Palmer',
  'Emerson, Lake & Powell',
  'Blood, Sweat & Tears',
  'Peter, Paul and Mary',
  'Peter, Paul & Mary',
  'Hamilton, Joe Frank & Reynolds',
  'Dave Dee, Dozy, Beaky, Mick & Tich',
  'Anderson, Bruford, Wakeman, Howe',
  'Beck, Bogert & Appice',
  'West, Bruce and Laing',
  'Bell, Book & Candle',
  'Up, Bustle and Out',
  'Now, Now',
  'Now, Now Every Children',
  'Oh, Sleeper',
  'You, Me, and Everyone We Know',
  'Here, Here and Here',
  'Me, Myself & I',
  'Red, Hot & Blue',
  '10,000 Maniacs',
  'Sammy Davis, Jr.',
  'Grover Washington, Jr.',
  'Hank Williams, Jr.',
  'Harry Connick, Jr.',
  'Robert Downey, Jr.',
  'J.B. Lenoir',
  'Bongos, Bass and Bob',
  'Hello, Goodbye',
  'Slow, Children, Playing',
  'Oh, Hush!',
  'Wait, What?',
  'No, Really',
  'Sorry, Mom',
];

/**
 * Known artist names containing slashes that must NOT be split on `/`.
 */
const PROTECTED_SLASH_ARTISTS: readonly string[] = [
  'AC/DC',
  'K/DA',
  'A/N',
  'N/A',
];

const NEGATIVE_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const POSITIVE_CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const LOCAL_STORAGE_CACHE_KEY = 'prism_verified_comma_artists_v1';

// Rate-limiting state for online artist verification (shared across calls)
let verificationQueue: Promise<void> = Promise.resolve();
let lastVerificationCallMs = 0;
let verificationCooldownUntilMs = 0;
const MIN_VERIFICATION_INTERVAL_MS = 1500;
const inFlightVerifications = new Map<string, Promise<VerifiedCommaArtistEntry | null>>();

export function normalizeArtistKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function dedupeArtists(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const cleaned = raw.trim().replace(/^[\s,;]+|[\s,;]+$/g, '');
    if (!cleaned) continue;
    const key = normalizeArtistKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function collectKnownCommaArtists(options?: ArtistSplitOptions): string[] {
  const map = new Map<string, string>();
  for (const canonical of CANONICAL_COMMA_ARTISTS) {
    map.set(normalizeArtistKey(canonical), canonical);
  }
  if (options?.knownCommaArtists) {
    for (const custom of options.knownCommaArtists) {
      const trimmed = custom.trim();
      if (trimmed && trimmed.includes(',')) {
        map.set(normalizeArtistKey(trimmed), trimmed);
      }
    }
  }
  if (options?.verifiedCommaArtistsCache) {
    for (const [key, entry] of Object.entries(options.verifiedCommaArtistsCache)) {
      if (entry?.isSingleArtist) {
        const name = (entry.canonicalName || key).trim();
        if (name && name.includes(',')) {
          map.set(normalizeArtistKey(name), name);
        }
      }
    }
  }
  // Sort longest first so "Crosby, Stills, Nash & Young" matches before "Crosby, Stills & Nash"
  return Array.from(map.values()).sort((a, b) => b.length - a.length);
}

/**
 * Splits a raw artist tag string into individual artist names while preserving
 * comma-containing canonical/verified/suffix artist names and avoiding false splits.
 */
export function splitArtistString(
  rawArtist: string | null | undefined,
  options?: ArtistSplitOptions
): string[] {
  if (!rawArtist || typeof rawArtist !== 'string') return ['Unknown Artist'];

  // Handle null-separated multi-value strings that survived intact
  if (rawArtist.includes('\0')) {
    const nullParts = rawArtist
      .split('\0')
      .map((s) => s.trim())
      .filter(Boolean);
    if (nullParts.length > 1) {
      return dedupeArtists(nullParts);
    }
  }

  const trimmed = rawArtist.trim();
  if (!trimmed || normalizeArtistKey(trimmed) === 'unknown artist' || trimmed === '<unknown>') {
    return ['Unknown Artist'];
  }

  const rawKey = normalizeArtistKey(trimmed);

  // 1. Check raw-string-level manual override first
  const stringOverride = options?.artistStringOverrides?.[rawKey];
  if (Array.isArray(stringOverride) && stringOverride.length > 0) {
    const cleaned = dedupeArtists(stringOverride);
    if (cleaned.length > 0) return cleaned;
  }

  const protectedKnown = collectKnownCommaArtists(options);

  // 2. If the entire trimmed string is a known comma-containing artist, return directly
  for (const known of protectedKnown) {
    if (normalizeArtistKey(known) === rawKey) {
      return [trimmed];
    }
  }

  // 3. Protect known comma-artists, slash-artists, numeric commas, and name suffixes
  const tokens: string[] = [];
  let working = trimmed;

  const stashToken = (val: string): string => {
    const idx = tokens.length;
    tokens.push(val);
    return `\uE000ARTIST_${idx}\uE001`;
  };

  for (const slashName of PROTECTED_SLASH_ARTISTS) {
    const re = new RegExp(`(?<=^|[\\s,;/(\\[])(${escapeRegExp(slashName)})(?=$|[\\s,;/)\\]])`, 'gi');
    working = working.replace(re, (m) => stashToken(m));
  }

  for (const known of protectedKnown) {
    const re = new RegExp(`(?<=^|[\\s,;/(\\[])(${escapeRegExp(known)})(?=$|[\\s,;/)\\]])`, 'gi');
    working = working.replace(re, (m) => stashToken(m));
  }

  // Protect numeric commas like "10,000 Maniacs" or "1,200"
  working = working.replace(/(\d),(\d{3})(?!\d)/g, '$1\uE002COMMA\uE003$2');

  // Protect trailing name suffixes: ", Jr.", ", Sr.", ", II", ", III", ", IV", ", Ph.D.", ", Inc.", ", Ltd."
  working = working.replace(
    /,\s*(Jr\.?|Sr\.?|II|III|IV|Ph\.?D\.?|M\.?D\.?|Inc\.?|Ltd\.?)(?=$|[\s,;/)\]])/gi,
    (_m, suffix) => `\uE002COMMA\uE003 ${suffix}`
  );

  // Normalize parenthetical/bracketed features: "Artist A (feat. Artist B, Artist C)" -> "Artist A ; Artist B, Artist C"
  working = working.replace(/[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+([^\)\]]+)[\)\]]/gi, ' ; $1 ');

  // Normalize inline "feat.", "ft.", "featuring"
  working = working.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/gi, ' ; ');

  // Split on semicolons, spaced slashes (" / "), CJK delimiters, and remaining commas
  const rawParts = working.split(/\s*(?:;|；|、|，|,|\s+\/\s+)\s*/);

  const restored = rawParts
    .map((part) => {
      let val = part.replace(/\uE002COMMA\uE003/g, ',');
      val = val.replace(/\uE000ARTIST_(\d+)\uE001/g, (_m, idxStr) => tokens[Number(idxStr)] ?? '');
      return val.trim();
    })
    .filter(Boolean);

  const deduped = dedupeArtists(restored);
  return deduped.length > 0 ? deduped : ['Unknown Artist'];
}

/**
 * Resolves the authoritative list of artists for a Track.
 * Priority:
 *  1. Per-track manual override (`trackArtistOverrides[track.id]`)
 *  2. Per-raw-string manual override (`artistStringOverrides[normalizeArtistKey(track.artist)]`)
 *  3. Explicit multi-value metadata tags (`track.artists` from ID3v2.4 null-separated / Vorbis ARTIST/ARTISTS)
 *  4. Smart string splitting with canonical/cached comma-artist preservation
 */
export function getTrackArtists(
  track: Pick<Track, 'id' | 'artist' | 'artists'> | null | undefined,
  options?: ArtistSplitOptions
): string[] {
  if (!track) return ['Unknown Artist'];

  const trackOverride = track.id ? options?.trackArtistOverrides?.[track.id] : undefined;
  if (Array.isArray(trackOverride) && trackOverride.length > 0) {
    const cleaned = dedupeArtists(trackOverride);
    if (cleaned.length > 0) return cleaned;
  }

  const rawKey = track.artist ? normalizeArtistKey(track.artist) : '';
  if (rawKey && options?.artistStringOverrides?.[rawKey]?.length) {
    const cleaned = dedupeArtists(options.artistStringOverrides[rawKey]);
    if (cleaned.length > 0) return cleaned;
  }

  if (Array.isArray(track.artists) && track.artists.length > 0) {
    const cleaned = dedupeArtists(track.artists);
    if (cleaned.length > 0) return cleaned;
  }

  return splitArtistString(track.artist, options);
}

/**
 * Checks whether a track matches a target artist name (exact case-insensitive match against resolved artists).
 */
export function trackHasArtist(
  track: Pick<Track, 'id' | 'artist' | 'artists'>,
  targetArtist: string,
  options?: ArtistSplitOptions
): boolean {
  const targetKey = normalizeArtistKey(targetArtist);
  if (!targetKey) return false;
  return getTrackArtists(track, options).some((a) => normalizeArtistKey(a) === targetKey);
}

/**
 * Returns true if a raw artist string contains an unprotected comma that isn't already resolved
 * by explicit multi-value tags, manual overrides, canonical exceptions, or cache.
 */
export function isAmbiguousCommaArtist(
  artistText: string | null | undefined,
  options?: ArtistSplitOptions
): boolean {
  if (!artistText || !artistText.includes(',')) return false;
  const trimmed = artistText.trim();
  const key = normalizeArtistKey(trimmed);
  if (!key || key === 'unknown artist') return false;
  if (options?.artistStringOverrides?.[key]) return false;
  if (options?.verifiedCommaArtistsCache?.[key]) {
    const entry = options.verifiedCommaArtistsCache[key];
    const age = Date.now() - entry.checkedAt;
    const ttl = entry.isSingleArtist ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
    if (age < ttl) return false;
  }
  const known = collectKnownCommaArtists(options);
  if (known.some((k) => normalizeArtistKey(k) === key)) return false;

  // Check if stripping suffixes/numeric commas leaves any unprotected comma
  const stripped = trimmed
    .replace(/(\d),(\d{3})(?!\d)/g, '$1$2')
    .replace(/,\s*(Jr\.?|Sr\.?|II|III|IV|Ph\.?D\.?|M\.?D\.?|Inc\.?|Ltd\.?)(?=$|[\s,;/)\]])/gi, '');
  return stripped.includes(',');
}

export function loadLocalVerifiedCommaCache(): Record<string, VerifiedCommaArtistEntry> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(LOCAL_STORAGE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveLocalVerifiedCommaCache(cache: Record<string, VerifiedCommaArtistEntry>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LOCAL_STORAGE_CACHE_KEY, JSON.stringify(cache));
  } catch {}
}

export async function loadPersistedArtistSplitCache(): Promise<{
  verifiedCommaArtistsCache?: Record<string, VerifiedCommaArtistEntry>;
  trackArtistOverrides?: Record<string, string[]>;
  artistStringOverrides?: Record<string, string[]>;
  knownCommaArtists?: string[];
} | null> {
  if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
    try {
      const json = await invoke<string | null>('get_artist_split_cache');
      if (json) {
        const parsed = JSON.parse(json);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {}
  }
  return null;
}

export async function savePersistedArtistSplitCache(payload: {
  verifiedCommaArtistsCache: Record<string, VerifiedCommaArtistEntry>;
  trackArtistOverrides: Record<string, string[]>;
  artistStringOverrides: Record<string, string[]>;
  knownCommaArtists: string[];
}): Promise<void> {
  saveLocalVerifiedCommaCache(payload.verifiedCommaArtistsCache);
  if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
    try {
      await invoke('save_artist_split_cache', { payloadJson: JSON.stringify(payload) });
    } catch {}
  }
}

async function acquireVerificationSlot(): Promise<boolean> {
  let release: () => void = () => {};
  const slot = new Promise<void>((res) => {
    release = res;
  });
  const prev = verificationQueue;
  verificationQueue = slot;
  try {
    await prev;
  } catch {}

  if (Date.now() < verificationCooldownUntilMs) {
    release();
    return false;
  }

  const elapsed = Date.now() - lastVerificationCallMs;
  if (elapsed < MIN_VERIFICATION_INTERVAL_MS) {
    await new Promise((r) => setTimeout(r, MIN_VERIFICATION_INTERVAL_MS - elapsed));
  }
  lastVerificationCallMs = Date.now();
  setTimeout(release, MIN_VERIFICATION_INTERVAL_MS);
  return true;
}

async function fetchWithTimeout(url: string, headers: Record<string, string>, timeoutMs = 4500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies against public APIs (iTunes Search `musicArtist`, fallback MusicBrainz `artist`)
 * whether a comma-containing candidate string is a legitimate single artist entity.
 * Includes rate-limiting, negative caching, and offline safety.
 */
export async function verifyCommaArtistOnline(
  candidateName: string,
  existingCache?: Record<string, VerifiedCommaArtistEntry>
): Promise<VerifiedCommaArtistEntry | null> {
  const trimmed = candidateName.trim();
  const key = normalizeArtistKey(trimmed);
  if (!trimmed || !trimmed.includes(',')) return null;

  // Check valid cached entry first
  const cached = existingCache?.[key];
  if (cached) {
    const ttl = cached.isSingleArtist ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
    if (Date.now() - cached.checkedAt < ttl) {
      return cached;
    }
  }

  // Offline safety
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }

  const inFlight = inFlightVerifications.get(key);
  if (inFlight) return inFlight;

  const task = (async (): Promise<VerifiedCommaArtistEntry | null> => {
    const slotOk = await acquireVerificationSlot();
    if (!slotOk) return null;

    // 1. Try iTunes Search API (entity=musicArtist)
    try {
      const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(trimmed)}&entity=musicArtist&limit=5`;
      const resp = await fetchWithTimeout(itunesUrl, { Accept: 'application/json' });
      if (resp.status === 403 || resp.status === 429) {
        verificationCooldownUntilMs = Date.now() + 60_000;
      } else if (resp.ok) {
        const data = await resp.json();
        const results = Array.isArray(data?.results) ? data.results : [];
        const exact = results.find(
          (r: any) => typeof r?.artistName === 'string' && normalizeArtistKey(r.artistName) === key
        );
        if (exact) {
          return {
            isSingleArtist: true,
            canonicalName: exact.artistName.trim(),
            source: 'itunes',
            checkedAt: Date.now(),
          };
        }
      }
    } catch {
      // Network error or timeout — fall through to MusicBrainz or return null safely
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return null;
      }
    }

    // 2. Fallback: MusicBrainz artist search
    try {
      const mbUrl = `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(`"${trimmed}"`)}&fmt=json&limit=5`;
      const resp = await fetchWithTimeout(mbUrl, {
        Accept: 'application/json',
        'User-Agent': 'PrismMusicPlayer/0.4.0 (https://github.com/secondjb/Prism-Music-Player)',
      });
      if (resp.status === 503 || resp.status === 429) {
        verificationCooldownUntilMs = Date.now() + 60_000;
        return null;
      }
      if (resp.ok) {
        const data = await resp.json();
        const artists = Array.isArray(data?.artists) ? data.artists : [];
        const exact = artists.find(
          (a: any) => typeof a?.name === 'string' && normalizeArtistKey(a.name) === key
        );
        if (exact) {
          return {
            isSingleArtist: true,
            canonicalName: exact.name.trim(),
            source: 'musicbrainz',
            checkedAt: Date.now(),
          };
        }
        return {
          isSingleArtist: false,
          source: 'musicbrainz',
          checkedAt: Date.now(),
        };
      }
    } catch {
      return null;
    }

    return null;
  })();

  inFlightVerifications.set(key, task);
  try {
    return await task;
  } finally {
    inFlightVerifications.delete(key);
  }
}
