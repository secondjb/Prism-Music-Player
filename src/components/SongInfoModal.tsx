import React, { useEffect, useState, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { usePlayerStore, getLinkedChainTracks } from '../store/usePlayerStore';
import { useTrackArt } from '../utils/useTrackArt';
import { Track } from '../types/player';
import { ArtistLinks } from './common/ArtistLinks';
import {
  getTrackArtists,
  normalizeArtistKey,
  verifyCommaArtistOnline,
} from '../utils/artistParser';
import { filterAndSortTracksByRelevance } from '../utils/searchRelevance';
import {
  X,
  Music,
  Info,
  Globe,
  ShieldAlert,
  ExternalLink,
  HardDrive,
  FileText,
  Link2,
  ArrowLeftRight,
  Plus,
  Trash2,
  Search,
  GripVertical,
  ChevronUp,
  ChevronDown,
  Play,
  Unlink,
  Check,
  Activity,
  Radio,
  Volume2,
  Pencil,
  RotateCcw,
} from 'lucide-react';
import Checkbox from '@mui/material/Checkbox';
import { fetchListeningEvents } from '../utils/stats';

const LinkedTrackThumbnail: React.FC<{ track: Track }> = ({ track }) => {
  const art = useTrackArt(track, { thumbnail: true, maxSize: 96 });
  if (art) {
    return <img src={art} alt={track.title} className="w-10 h-10 rounded-xl object-cover shrink-0" />;
  }
  return (
    <div className="w-10 h-10 rounded-xl bg-zinc-800 flex items-center justify-center shrink-0 text-zinc-500">
      <Music className="w-4 h-4" />
    </div>
  );
};

const formatDuration = (seconds: number): string => {
  if (!seconds || seconds <= 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

const formatListeningTime = (seconds: number): string => {
  if (!seconds || seconds <= 0) return '0 mins';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
};

export function formatRelativeReleaseDate(rawDate: string | number | undefined | null): string | null {
  if (!rawDate) return null;
  const str = String(rawDate).trim();
  if (!str || str.toLowerCase() === 'n/a' || str.toLowerCase() === 'unknown') return null;

  const isYearOnly = /^\d{4}$/.test(str);
  let targetDate: Date;
  if (isYearOnly) {
    targetDate = new Date(parseInt(str, 10), 0, 1);
  } else {
    targetDate = new Date(str);
  }

  if (isNaN(targetDate.getTime())) return null;

  const now = new Date();
  const diffMs = now.getTime() - targetDate.getTime();
  if (diffMs < 0) {
    return 'Upcoming release';
  }

  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const diffYears = diffDays / 365.25;

  if (diffYears > 3) {
    const roundedYears = Math.floor(diffYears);
    return `${roundedYears} year${roundedYears === 1 ? '' : 's'} ago`;
  }

  if (isYearOnly) {
    const roundedYears = Math.floor(diffYears);
    if (roundedYears <= 0) return 'This year';
    return `${roundedYears} year${roundedYears === 1 ? '' : 's'} ago`;
  }

  // Under 3 years: include months, weeks, days
  if (diffYears >= 1) {
    const years = Math.floor(diffYears);
    const remMonths = Math.floor((diffDays - years * 365.25) / 30.4375);
    if (remMonths > 0) {
      return `${years} yr${years === 1 ? '' : 's'}, ${remMonths} mo${remMonths === 1 ? '' : 's'} ago`;
    }
    return `${years} year${years === 1 ? '' : 's'} ago`;
  }

  if (diffDays >= 30) {
    const months = Math.floor(diffDays / 30.4375);
    const remWeeks = Math.floor((diffDays - months * 30.4375) / 7);
    if (remWeeks > 0) {
      return `${months} mo${months === 1 ? '' : 's'}, ${remWeeks} wk${remWeeks === 1 ? '' : 's'} ago`;
    }
    return `${months} month${months === 1 ? '' : 's'} ago`;
  }

  if (diffDays >= 7) {
    const weeks = Math.floor(diffDays / 7);
    const remDays = diffDays % 7;
    if (remDays > 0) {
      return `${weeks} wk${weeks === 1 ? '' : 's'}, ${remDays} day${remDays === 1 ? '' : 's'} ago`;
    }
    return `${weeks} week${weeks === 1 ? '' : 's'} ago`;
  }

  if (diffDays > 1) {
    return `${diffDays} days ago`;
  }

  if (diffDays === 1) {
    return 'Yesterday';
  }

  return 'Today';
}

export function formatRelativeEventDate(dateInput: string | Date | undefined | null): string {
  if (!dateInput) return 'Never';
  const targetDate = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (isNaN(targetDate.getTime())) return 'Unknown';

  const now = new Date();
  const diffMs = now.getTime() - targetDate.getTime();
  const diffSecs = Math.floor(Math.max(0, diffMs) / 1000);
  const diffMins = Math.floor(diffSecs / 60);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSecs < 60) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo ago`;
  const y = Math.floor(diffDays / 365);
  return `${y}y ago`;
}

interface ITunesResult {
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  releaseDate?: string;
  primaryGenreName?: string;
  trackExplicitness?: string;
  trackViewUrl?: string;
  trackTimeMillis?: number;
}

export const SongInfoModal: React.FC = () => {
  const infoModalTrack = usePlayerStore((s) => s.infoModalTrack);
  const setInfoModalTrack = usePlayerStore((s) => s.setInfoModalTrack);
  const linkedTracks = usePlayerStore((s) => s.linkedTracks);
  const reorderLinkedChain = usePlayerStore((s) => s.reorderLinkedChain);
  const addTrackToChain = usePlayerStore((s) => s.addTrackToChain);
  const removeTrackFromChain = usePlayerStore((s) => s.removeTrackFromChain);
  const reverseChain = usePlayerStore((s) => s.reverseChain);
  const unlinkChain = usePlayerStore((s) => s.unlinkChain);
  const playLinkedSuite = usePlayerStore((s) => s.playLinkedSuite);
  const toggleSongAlwaysGapless = usePlayerStore((s) => s.toggleSongAlwaysGapless);
  const alwaysGaplessSongIds = usePlayerStore((s) => s.alwaysGaplessSongIds);
  const tracks = usePlayerStore((s) => s.tracks);
  const scanTrackReplayGain = usePlayerStore((s) => s.scanTrackReplayGain);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const setGlobalSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const setTrackArtistOverride = usePlayerStore((s) => s.setTrackArtistOverride);
  const addKnownCommaArtist = usePlayerStore((s) => s.addKnownCommaArtist);
  const recordVerifiedCommaArtist = usePlayerStore((s) => s.recordVerifiedCommaArtist);
  const artistSplitOptions = usePlayerStore(
    useShallow((s) => ({
      trackArtistOverrides: s.trackArtistOverrides,
      artistStringOverrides: s.artistStringOverrides,
      knownCommaArtists: s.knownCommaArtists,
      verifiedCommaArtistsCache: s.verifiedCommaArtistsCache,
    }))
  );

  // Manual Artist Split / Override Editor state
  const [isEditingArtists, setIsEditingArtists] = useState(false);
  const [draftArtists, setDraftArtists] = useState<string[]>([]);
  const [newArtistChipInput, setNewArtistChipInput] = useState('');
  const [applyArtistToMatchingRaw, setApplyArtistToMatchingRaw] = useState(true);
  const [isVerifyingArtistOnline, setIsVerifyingArtistOnline] = useState(false);
  const [artistEditNotice, setArtistEditNotice] = useState<string | null>(null);

  const [onlineData, setOnlineData] = useState<ITunesResult | null>(null);
  const [isLoadingOnline, setIsLoadingOnline] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);

  // Embedded Song Linking Search & Add state
  const [searchQuery, setSearchQuery] = useState('');
  const [linkSuccessMsg, setLinkSuccessMsg] = useState<string | null>(null);

  // Single-track ReplayGain scan state
  const [isScanningRg, setIsScanningRg] = useState(false);
  const [rgScanFeedback, setRgScanFeedback] = useState<string | null>(null);

  // Drag-and-drop state for linked sequence
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const activeTrack = useMemo(() => {
    if (!infoModalTrack) return null;
    return tracks.find((t) => t.id === infoModalTrack.id || t.path === infoModalTrack.path) || infoModalTrack;
  }, [tracks, infoModalTrack]);

  const trackArt = useTrackArt(activeTrack || infoModalTrack);

  const [statsLoaded, setStatsLoaded] = useState(false);
  const [songStats, setSongStats] = useState<{
    playCount: number;
    totalListeningSeconds: number;
    firstPlayed: string | null;
    lastPlayed: string | null;
  } | null>(null);

  useEffect(() => {
    if (!activeTrack) {
      setSongStats(null);
      setStatsLoaded(false);
      return;
    }

    let isMounted = true;
    (async () => {
      try {
        const events = await fetchListeningEvents();
        if (!isMounted) return;
        const normTrackTitle = activeTrack.title.trim().toLowerCase();
        const normTrackArtist = (activeTrack.artist || '').trim().toLowerCase();

        const matching = events.filter((e) => {
          const matchTitle = (e.song_title || '').trim().toLowerCase() === normTrackTitle;
          if (!matchTitle) return false;
          if (!normTrackArtist || normTrackArtist === 'unknown artist') return true;
          return (e.artist_name || '').trim().toLowerCase() === normTrackArtist;
        });

        if (matching.length === 0) {
          setSongStats({
            playCount: 0,
            totalListeningSeconds: 0,
            firstPlayed: null,
            lastPlayed: null,
          });
        } else {
          matching.sort((a, b) => new Date(a.played_at).getTime() - new Date(b.played_at).getTime());
          const totalMs = matching.reduce((acc, cur) => acc + (cur.duration_ms || (activeTrack.duration_secs * 1000)), 0);
          setSongStats({
            playCount: matching.length,
            totalListeningSeconds: Math.floor(totalMs / 1000),
            firstPlayed: matching[0].played_at,
            lastPlayed: matching[matching.length - 1].played_at,
          });
        }
        setStatsLoaded(true);
      } catch (err) {
        console.warn('Failed to load listening stats for song info:', err);
        if (isMounted) setStatsLoaded(true);
      }
    })();

    return () => {
      isMounted = false;
    };
  }, [activeTrack?.id, activeTrack?.title, activeTrack?.artist]);

  const handleScanThisTrackRg = async () => {
    const target = activeTrack || infoModalTrack;
    if (!target || isScanningRg) return;
    setIsScanningRg(true);
    setRgScanFeedback(null);
    try {
      const res = await scanTrackReplayGain(target.path, true);
      if (res && typeof res.gain === 'number') {
        setRgScanFeedback(`Loudness analyzed: ${res.gain > 0 ? '+' : ''}${res.gain.toFixed(2)} dB`);
      } else {
        setRgScanFeedback('Scan completed');
      }
    } catch {
      setRgScanFeedback('Failed to analyze track loudness');
    } finally {
      setIsScanningRg(false);
      setTimeout(() => setRgScanFeedback(null), 4000);
    }
  };

  const handleSearchUntaggedRg = () => {
    setInfoModalTrack(null);
    setGlobalSearchQuery('replaygain:0');
    setActiveTab('library');
  };

  const localRelativeDate = useMemo(() => {
    const raw = (activeTrack || infoModalTrack)?.date || (activeTrack || infoModalTrack)?.year;
    return formatRelativeReleaseDate(raw);
  }, [activeTrack, infoModalTrack]);

  const onlineRelativeDate = useMemo(() => {
    return formatRelativeReleaseDate(onlineData?.releaseDate);
  }, [onlineData?.releaseDate]);

  useEffect(() => {
    if (!infoModalTrack) {
      setOnlineData(null);
      setOnlineError(null);
      setSearchQuery('');
      setLinkSuccessMsg(null);
      setDraggedIndex(null);
      setDragOverIndex(null);
      return;
    }

    const fetchOnlineMetadata = async () => {
      setIsLoadingOnline(true);
      setOnlineError(null);
      try {
        const query = `${infoModalTrack.artist} ${infoModalTrack.title}`;
        const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=1`);
        if (!res.ok) throw new Error('Failed to fetch from iTunes API');
        const json = await res.json();
        if (json.results && json.results.length > 0) {
          setOnlineData(json.results[0]);
        } else {
          setOnlineData(null);
          setOnlineError('No matching track found on iTunes database.');
        }
      } catch (err: any) {
        setOnlineError('Network error or API unavailable.');
      } finally {
        setIsLoadingOnline(false);
      }
    };

    fetchOnlineMetadata();
  }, [infoModalTrack]);

  useEffect(() => {
    setIsEditingArtists(false);
    setNewArtistChipInput('');
    setArtistEditNotice(null);
  }, [infoModalTrack?.id]);

  const resolvedArtists = useMemo(() => {
    const target = activeTrack || infoModalTrack;
    return target ? getTrackArtists(target, artistSplitOptions) : [];
  }, [activeTrack, infoModalTrack, artistSplitOptions]);

  const hasArtistOverride = useMemo(() => {
    const target = activeTrack || infoModalTrack;
    if (!target) return false;
    const rawKey = target.artist ? normalizeArtistKey(target.artist) : '';
    return Boolean(
      artistSplitOptions.trackArtistOverrides?.[target.id] ||
        (rawKey && artistSplitOptions.artistStringOverrides?.[rawKey])
    );
  }, [activeTrack, infoModalTrack, artistSplitOptions]);

  const openArtistEditor = () => {
    setDraftArtists(resolvedArtists.length > 0 ? [...resolvedArtists] : []);
    setNewArtistChipInput('');
    setArtistEditNotice(null);
    setIsEditingArtists(true);
  };

  const handleSaveArtistOverride = () => {
    const target = activeTrack || infoModalTrack;
    if (!target) return;
    const cleaned = draftArtists.map((a) => a.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      setArtistEditNotice('Add at least one artist name.');
      return;
    }
    if (cleaned.length === 1 && cleaned[0].includes(',')) {
      addKnownCommaArtist(cleaned[0]);
    }
    setTrackArtistOverride(
      target.id,
      cleaned,
      applyArtistToMatchingRaw ? target.artist : null
    );
    setIsEditingArtists(false);
    setArtistEditNotice('Saved artist split override.');
    setTimeout(() => setArtistEditNotice(null), 3000);
  };

  const handleResetArtistOverride = () => {
    const target = activeTrack || infoModalTrack;
    if (!target) return;
    setTrackArtistOverride(target.id, null, target.artist);
    setIsEditingArtists(false);
    setArtistEditNotice('Reset to automatic tag detection.');
    setTimeout(() => setArtistEditNotice(null), 3000);
  };

  const handleVerifyArtistOnline = async () => {
    const target = activeTrack || infoModalTrack;
    if (!target?.artist || isVerifyingArtistOnline) return;
    setIsVerifyingArtistOnline(true);
    setArtistEditNotice(null);
    try {
      const res = await verifyCommaArtistOnline(target.artist);
      if (res) {
        recordVerifiedCommaArtist(target.artist, res);
        if (res.isSingleArtist) {
          const singleName = res.canonicalName || target.artist.trim();
          setDraftArtists([singleName]);
          setArtistEditNotice(`Verified single artist on ${res.source || 'public API'}: "${singleName}"`);
        } else {
          setArtistEditNotice('Not found as a single artist entity online — edit chips manually if needed.');
        }
      } else {
        setArtistEditNotice('Online verification unavailable (offline or rate-limited).');
      }
    } finally {
      setIsVerifyingArtistOnline(false);
    }
  };

  const candidateTracks = useMemo(() => {
    if (!infoModalTrack || !searchQuery.trim()) return [];
    const pool = tracks.filter((t) => t.id !== infoModalTrack.id);
    return filterAndSortTracksByRelevance(pool, searchQuery, {
      artistOptions: artistSplitOptions,
    }).slice(0, 10);
  }, [tracks, infoModalTrack, searchQuery, artistSplitOptions]);

  // Full ordered chain of tracks in this suite
  const linkedChain = useMemo(() => {
    if (!infoModalTrack) return [];
    return getLinkedChainTracks(infoModalTrack.id, linkedTracks, tracks);
  }, [infoModalTrack, linkedTracks, tracks]);

  const isSuiteLinked = linkedChain.length > 1;

  const totalSuiteDuration = useMemo(() => {
    return linkedChain.reduce((acc, t) => acc + (t.duration_secs || 0), 0);
  }, [linkedChain]);

  const handleMoveItem = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= linkedChain.length) return;
    const updated = [...linkedChain];
    const [moved] = updated.splice(fromIdx, 1);
    updated.splice(toIdx, 0, moved);
    reorderLinkedChain(updated.map((t) => t.id));
  };

  const handleDrop = (targetIdx: number) => {
    if (draggedIndex === null || draggedIndex === targetIdx) {
      setDraggedIndex(null);
      setDragOverIndex(null);
      return;
    }
    handleMoveItem(draggedIndex, targetIdx);
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  if (!infoModalTrack) return null;

  const highResArt = onlineData?.artworkUrl100
    ? onlineData.artworkUrl100.replace('100x100bb.jpg', '600x600bb.jpg')
    : null;

  const displayArt = trackArt || highResArt; // Prioritize local PC art first

  return (
    <div className="w-full h-full overflow-y-auto animate-fade-in text-zinc-100 flex flex-col custom-scrollbar pr-2">
      {/* Top Header */}
      <div className="flex items-center justify-between py-2 shrink-0 border-b border-white/10 pb-4 mb-2">
        <div className="flex items-center gap-3">
          <div
            className="p-2.5 rounded-xl border flex items-center justify-center shadow-lg shrink-0"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
              color: 'var(--color-stop-1, #6366f1)',
            }}
          >
            <Info className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-lg text-white">Track Metadata & Info</h3>
            <p className="text-xs text-zinc-400 truncate max-w-xl">{infoModalTrack.title}</p>
          </div>
        </div>
        <button
          onClick={() => setInfoModalTrack(null)}
          className="p-2.5 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
          title="Back / Close"
        >
          <X className="w-6 h-6" />
        </button>
      </div>

      {/* Main Content */}
      <div className="flex-1 w-full max-w-7xl mx-auto py-4 sm:py-6 flex flex-col xl:flex-row gap-6 xl:gap-10 items-start">
        {/* Left Side: Huge Cover Art & Basic Info (responsive on small/medium vs large) */}
        <div className="w-full xl:w-[360px] 2xl:w-[420px] shrink-0 flex flex-col sm:flex-row xl:flex-col gap-5 sm:gap-6 items-center sm:items-start">
          <div className="w-44 h-44 sm:w-56 sm:h-56 xl:w-full xl:h-auto aspect-square rounded-2xl sm:rounded-3xl overflow-hidden bg-zinc-900 border border-white/10 shadow-2xl relative shrink-0">
            {displayArt ? (
              <img
                src={displayArt}
                alt={infoModalTrack.title}
                className="w-full h-full object-cover"
              />
            ) : (
              <div
                className="w-full h-full flex items-center justify-center"
                style={{ backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)' }}
              >
                <Music className="w-20 h-20 sm:w-28 sm:h-28 xl:w-32 xl:h-32" style={{ color: 'var(--color-stop-1, #6366f1)', opacity: 0.5 }} />
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1 min-w-0 flex-1 w-full text-center sm:text-left">
            <h2 className="text-2xl sm:text-3xl xl:text-4xl font-black text-white drop-shadow-sm truncate">{(activeTrack || infoModalTrack).title}</h2>
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 mt-0.5 sm:mt-1">
              <p
                className="text-lg sm:text-xl xl:text-2xl font-bold truncate"
                style={{ color: 'var(--color-stop-1, #6366f1)' }}
              >
                <ArtistLinks
                  track={activeTrack || infoModalTrack}
                  onBeforeNavigate={() => setInfoModalTrack(null)}
                  separatorClassName="text-zinc-400 font-normal"
                />
              </p>
              <button
                type="button"
                onClick={() => (isEditingArtists ? setIsEditingArtists(false) : openArtistEditor())}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-white/5 hover:bg-white/15 border border-white/10 text-zinc-300 hover:text-white transition-colors cursor-pointer shrink-0"
                title="Edit how multi-artist or comma-containing artist tags are split"
              >
                <Pencil className="w-3 h-3" />
                <span>{isEditingArtists ? 'Close Editor' : 'Edit Split'}</span>
              </button>
              {hasArtistOverride && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  Override
                </span>
              )}
            </div>
            {artistEditNotice && (
              <p className="text-xs text-emerald-400 mt-0.5">{artistEditNotice}</p>
            )}
            {isEditingArtists && (
              <div className="mt-2 p-3.5 rounded-2xl bg-black/45 border border-white/15 flex flex-col gap-2.5 text-left">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                    Artist Split Override
                  </span>
                  <span className="text-[11px] font-mono text-zinc-500 truncate max-w-[200px]" title={(activeTrack || infoModalTrack).artist}>
                    Raw: {(activeTrack || infoModalTrack).artist}
                  </span>
                </div>

                {Array.isArray((activeTrack || infoModalTrack).artists) && (activeTrack || infoModalTrack).artists!.length > 0 && (
                  <p className="text-[11px] text-zinc-400">
                    File multi-value tags: {(activeTrack || infoModalTrack).artists!.join(' | ')}
                  </p>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {draftArtists.map((chip, idx) => (
                    <span
                      key={`${chip}-${idx}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-white/10 border border-white/15 text-white"
                    >
                      <span>{chip}</span>
                      <button
                        type="button"
                        onClick={() => setDraftArtists((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-zinc-400 hover:text-red-400 cursor-pointer"
                        title="Remove artist"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newArtistChipInput}
                    onChange={(e) => setNewArtistChipInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newArtistChipInput.trim()) {
                        e.preventDefault();
                        setDraftArtists((prev) => [...prev, newArtistChipInput.trim()]);
                        setNewArtistChipInput('');
                      }
                    }}
                    placeholder="Add individual artist (e.g. Tyler, The Creator)"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-white/15 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-indigo-400"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newArtistChipInput.trim()) return;
                      setDraftArtists((prev) => [...prev, newArtistChipInput.trim()]);
                      setNewArtistChipInput('');
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white cursor-pointer"
                  >
                    Add
                  </button>
                </div>

                {(activeTrack || infoModalTrack).artist?.includes(',') && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDraftArtists([(activeTrack || infoModalTrack).artist.trim()])}
                      className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-zinc-200 cursor-pointer"
                    >
                      Keep as Single Artist
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraftArtists(
                          (activeTrack || infoModalTrack).artist
                            .split(/\s*[,;]\s*/)
                            .map((s) => s.trim())
                            .filter(Boolean)
                        )
                      }
                      className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-zinc-200 cursor-pointer"
                    >
                      Split on Commas
                    </button>
                    <button
                      type="button"
                      onClick={handleVerifyArtistOnline}
                      disabled={isVerifyingArtistOnline}
                      className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-indigo-300 cursor-pointer disabled:opacity-50"
                    >
                      {isVerifyingArtistOnline ? 'Verifying...' : 'Verify Online'}
                    </button>
                  </div>
                )}

                <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer select-none">
                  <Checkbox
                    checked={applyArtistToMatchingRaw}
                    onChange={(e) => setApplyArtistToMatchingRaw(e.target.checked)}
                    size="small"
                    sx={{ p: 0, color: 'var(--color-stop-1, #6366f1)', '&.Mui-checked': { color: 'var(--color-stop-1, #6366f1)' } }}
                  />
                  <span>Apply to all tracks with this artist tag</span>
                </label>

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/10">
                  <button
                    type="button"
                    onClick={handleResetArtistOverride}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveArtistOverride}
                    className="px-3 py-1 rounded-lg text-xs font-bold text-white cursor-pointer"
                    style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                  >
                    Save Split
                  </button>
                </div>
              </div>
            )}
            <p 
              className="text-sm sm:text-base text-zinc-400 mt-0.5 sm:mt-1 cursor-pointer hover:underline hover:text-white truncate"
              onClick={() => {
                if ((activeTrack || infoModalTrack).album && (activeTrack || infoModalTrack).album !== 'Unknown Album') {
                  usePlayerStore.getState().navigateToAlbum((activeTrack || infoModalTrack).album);
                  setInfoModalTrack(null);
                }
              }}
            >
              {(activeTrack || infoModalTrack).album || 'Unknown Album'}
            </p>

            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 mt-2 text-xs font-mono text-zinc-300">
              {(activeTrack || infoModalTrack).bit_rate_kbps && (
                <span
                  className="px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-lg border font-bold"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                    color: 'var(--color-stop-1, #6366f1)',
                  }}
                >
                  {(activeTrack || infoModalTrack).bit_rate_kbps} kbps
                </span>
              )}
              {(activeTrack || infoModalTrack).sample_rate && (
                <span
                  className="px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-lg border font-bold"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--color-stop-3, #ec4899) 20%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--color-stop-3, #ec4899) 40%, transparent)',
                    color: 'var(--color-stop-3, #ec4899)',
                  }}
                >
                  {((activeTrack || infoModalTrack).sample_rate / 1000).toFixed(1)} kHz
                </span>
              )}
              {(activeTrack || infoModalTrack).bit_depth && (
                <span className="px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-lg bg-white/10 border border-white/10">
                  {(activeTrack || infoModalTrack).bit_depth}-bit
                </span>
              )}
              {(activeTrack || infoModalTrack).channels && (
                <span className="px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-lg bg-white/10 border border-white/10">
                  {(activeTrack || infoModalTrack).channels} ch
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right Side: Detailed Metadata Grid */}
        <div className="flex-1 w-full min-w-0 flex flex-col gap-6 sm:gap-8">
          {/* Local Audio File Specs */}
          <section className="flex flex-col gap-4">
            <div
              className="flex items-center gap-3 border-b border-white/10 pb-3"
              style={{ color: 'var(--color-stop-1, #6366f1)' }}
            >
              <HardDrive className="w-6 h-6" />
              <h3 className="text-lg font-bold text-white">Local File Technical Specs & ID3 Tags</h3>
            </div>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Local Genre</span>
                <span className="text-xl font-medium text-white">{(activeTrack || infoModalTrack).genre || 'N/A'}</span>
              </div>

              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Local Release Year / Date</span>
                <span className="text-xl font-mono text-white flex items-baseline gap-2 flex-wrap">
                  <span>{(activeTrack || infoModalTrack).date || ((activeTrack || infoModalTrack).year ? String((activeTrack || infoModalTrack).year) : 'N/A')}</span>
                  {localRelativeDate && (
                    <span className="text-xs font-sans font-medium text-zinc-400">
                      • {localRelativeDate}
                    </span>
                  )}
                </span>
              </div>

              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Musical Key</span>
                <span className="text-xl font-mono font-bold" style={{ color: 'var(--color-stop-1, #6366f1)' }}>
                  {(activeTrack || infoModalTrack).key || 'N/A'}
                </span>
              </div>

              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">BPM (Beats Per Minute)</span>
                <span className="text-xl font-mono font-bold" style={{ color: 'var(--color-stop-3, #ec4899)' }}>
                  {(activeTrack || infoModalTrack).bpm ? `${(activeTrack || infoModalTrack).bpm} BPM` : 'N/A'}
                </span>
              </div>

              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Duration</span>
                <span className="text-xl font-mono text-white">{formatDuration((activeTrack || infoModalTrack).duration_secs)}</span>
              </div>

              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest flex items-center gap-1.5">
                      <Volume2 className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                      ReplayGain (Track / Album)
                    </span>
                    {typeof (activeTrack || infoModalTrack).replay_gain_db === 'number' &&
                    Math.abs((activeTrack || infoModalTrack).replay_gain_db!) < 0.001 ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        0.00 dB (Dummy / Unanalyzed)
                      </span>
                    ) : (activeTrack || infoModalTrack).replay_gain_db == null ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-zinc-700/50 text-zinc-400 border border-white/10">
                        Untagged
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                        Calibrated
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-xl font-mono text-white">
                      {typeof (activeTrack || infoModalTrack).replay_gain_db === 'number'
                        ? `${(activeTrack || infoModalTrack).replay_gain_db! > 0 ? '+' : ''}${(activeTrack || infoModalTrack).replay_gain_db!.toFixed(2)} dB`
                        : (typeof (activeTrack || infoModalTrack).replay_gain_album_db === 'number' ? 'None (Track)' : 'None')}
                    </span>
                    {typeof (activeTrack || infoModalTrack).replay_gain_album_db === 'number' && (
                      <span className="text-sm font-mono text-zinc-400">
                        [Album: {(activeTrack || infoModalTrack).replay_gain_album_db! > 0 ? '+' : ''}{(activeTrack || infoModalTrack).replay_gain_album_db!.toFixed(2)} dB]
                      </span>
                    )}
                  </div>
                  {rgScanFeedback && (
                    <span className="text-[11px] text-emerald-400 font-mono animate-in fade-in duration-150">
                      ✓ {rgScanFeedback}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 pt-1 border-t border-white/5 flex-wrap">
                  <button
                    type="button"
                    onClick={handleScanThisTrackRg}
                    disabled={isScanningRg}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold shadow-sm transition-all hover:scale-105 active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{
                      backgroundColor: 'var(--color-stop-1, #6366f1)',
                      color: 'var(--color-stop-1-text, #ffffff)',
                    }}
                    title="Calculate EBU R128 loudness and embed tags for this track"
                  >
                    <Volume2 className={`w-3 h-3 ${isScanningRg ? 'animate-spin' : ''}`} />
                    <span>{isScanningRg ? 'Calculating Loudness...' : 'Scan / Fix Loudness'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleSearchUntaggedRg}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium text-zinc-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/5 transition-colors cursor-pointer"
                    title="Search and view all tracks without ReplayGain tags or at 0.00 dB in your library"
                  >
                    <Search className="w-3 h-3 text-zinc-400" />
                    <span>Find Untagged & 0.00 dB</span>
                  </button>
                </div>
              </div>

              {/* Per-Track Always Gapless Playback Toggle */}
              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col justify-between gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                      Always Gapless Entry
                    </span>
                    <span className="text-[11px] text-zinc-400 leading-tight">
                      Never crossfade into this track (overrides global crossfade)
                    </span>
                  </div>
                  <Checkbox
                    checked={Boolean((activeTrack || infoModalTrack)?.id && alwaysGaplessSongIds?.includes((activeTrack || infoModalTrack).id))}
                    onChange={() => {
                      const id = (activeTrack || infoModalTrack)?.id;
                      if (id) toggleSongAlwaysGapless(id);
                    }}
                    size="small"
                    sx={{
                      color: 'var(--color-stop-1, #6366f1)',
                      '&.Mui-checked': { color: 'var(--color-stop-1, #6366f1)' },
                      p: 0,
                    }}
                  />
                </div>
                <span
                  className="text-xs font-mono font-bold"
                  style={{
                    color: Boolean((activeTrack || infoModalTrack)?.id && alwaysGaplessSongIds?.includes((activeTrack || infoModalTrack).id))
                      ? 'var(--color-stop-1, #6366f1)'
                      : '#71717a',
                  }}
                >
                  {Boolean((activeTrack || infoModalTrack)?.id && alwaysGaplessSongIds?.includes((activeTrack || infoModalTrack).id))
                    ? 'Always Gapless Enabled'
                    : 'Follows Global Crossfade'}
                </span>
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-2">
              <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest flex items-center gap-2">
                <FileText className="w-4 h-4" /> Full File Path
              </span>
              <p className="text-sm font-mono text-zinc-300 bg-black/40 p-4 rounded-xl break-all border border-white/5 select-all">
                {(activeTrack || infoModalTrack).path}
              </p>
            </div>
          </section>

          {/* Individual Song Listening Statistics */}
          <section className="flex flex-col gap-4">
            <div
              className="flex items-center gap-3 border-b border-white/10 pb-3"
              style={{ color: 'var(--color-stop-1, #6366f1)' }}
            >
              <Activity className="w-6 h-6" />
              <h3 className="text-lg font-bold text-white">Listening Statistics</h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Total Plays</span>
                <span className="text-2xl font-mono font-bold text-white">
                  {statsLoaded ? (songStats?.playCount ?? 0) : '...'}
                </span>
                <span className="text-[11px] text-zinc-500">
                  {songStats?.playCount === 1 ? '1 play recorded' : `${songStats?.playCount ?? 0} plays recorded`}
                </span>
              </div>

              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Time Listened</span>
                <span className="text-2xl font-mono font-bold text-white">
                  {statsLoaded ? formatListeningTime(songStats?.totalListeningSeconds ?? 0) : '...'}
                </span>
                <span className="text-[11px] text-zinc-500">
                  {songStats?.totalListeningSeconds ? `${Math.floor(songStats.totalListeningSeconds / 60)} minutes total` : 'No listening history'}
                </span>
              </div>

              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">First Played</span>
                <span className="text-base font-medium text-white truncate" title={songStats?.firstPlayed ? new Date(songStats.firstPlayed).toLocaleString() : undefined}>
                  {statsLoaded ? (songStats?.firstPlayed ? new Date(songStats.firstPlayed).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Never') : '...'}
                </span>
                {songStats?.firstPlayed && (
                  <span className="text-[11px] text-zinc-400">
                    {formatRelativeEventDate(songStats.firstPlayed)}
                  </span>
                )}
              </div>

              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Last Played</span>
                <span className="text-base font-medium text-white truncate" title={songStats?.lastPlayed ? new Date(songStats.lastPlayed).toLocaleString() : undefined}>
                  {statsLoaded ? (songStats?.lastPlayed ? new Date(songStats.lastPlayed).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Never') : '...'}
                </span>
                {songStats?.lastPlayed && (
                  <span className="text-[11px] text-zinc-400">
                    {formatRelativeEventDate(songStats.lastPlayed)}
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* Linked Songs & Segue Sequences */}
          <section className="flex flex-col gap-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-white/10 pb-3">
              <div className="flex items-start gap-3">
                <Link2 className="w-6 h-6 shrink-0 mt-0.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                <div className="flex flex-col min-w-0">
                  <h3 className="text-lg font-bold text-white leading-tight">Linked Song Suite / Multi-Track Sequence</h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Chains can be as long as you want. Drag handles to reorder sequence, queue together when shuffling, and play gaplessly.
                  </p>
                </div>
              </div>

              {isSuiteLinked && (
                <div className="flex items-center gap-2 shrink-0 self-start md:self-auto flex-wrap">
                  <button
                    type="button"
                    onClick={() => playLinkedSuite(infoModalTrack.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-white shadow-md transition-all hover:scale-105 active:scale-95 cursor-pointer"
                    style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                    title="Play this linked suite from the beginning"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Play Suite</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => reverseChain(infoModalTrack.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-zinc-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-all cursor-pointer"
                    title="Reverse the entire suite order"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                    <span>Reverse Suite</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => unlinkChain(infoModalTrack.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-red-400 hover:text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 transition-all cursor-pointer"
                    title="Unlink all tracks in this suite"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    <span>Unlink All</span>
                  </button>
                </div>
              )}
            </div>

            {/* Current Suite Ordered List with Drag Handles */}
            {isSuiteLinked ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                    Sequential Playback Order (Drag handles or use arrows to rearrange)
                  </span>
                  <span
                    className="text-xs font-semibold px-2.5 py-0.5 rounded-full border shadow-sm shrink-0"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                      borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                      color: 'var(--color-stop-1, #6366f1)',
                    }}
                  >
                    {linkedChain.length} Tracks • {formatDuration(totalSuiteDuration)}
                  </span>
                </div>

                <div className="flex flex-col gap-2">
                  {linkedChain.map((chainTrack, idx) => {
                    const isViewing = chainTrack.id === infoModalTrack.id;
                    const isDragging = draggedIndex === idx;
                    const isOver = dragOverIndex === idx;

                    return (
                      <div
                        key={chainTrack.id}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData('text/plain', String(idx));
                          setDraggedIndex(idx);
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          if (dragOverIndex !== idx) setDragOverIndex(idx);
                        }}
                        onDragLeave={() => {
                          if (dragOverIndex === idx) setDragOverIndex(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          handleDrop(idx);
                        }}
                        onDragEnd={() => {
                          setDraggedIndex(null);
                          setDragOverIndex(null);
                        }}
                        className={`group relative p-3 rounded-2xl flex items-center justify-between gap-3 transition-all ${
                          isViewing
                            ? 'bg-white/10 border-2'
                            : 'bg-white/5 border hover:bg-white/[0.08]'
                        } ${
                          isDragging
                            ? 'opacity-40 scale-95 border-dashed'
                            : ''
                        }`}
                        style={{
                          borderColor: isViewing
                            ? 'var(--color-stop-1, #6366f1)'
                            : isOver || isDragging
                            ? 'var(--color-stop-1, #6366f1)'
                            : 'rgba(255, 255, 255, 0.1)',
                          boxShadow: isViewing
                            ? '0 0 14px color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)'
                            : isOver
                            ? '0 0 10px color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)'
                            : undefined,
                        }}
                      >
                        {/* Drag Handle & Step Order */}
                        <div className="flex items-center gap-2 shrink-0">
                          <div
                            className="p-1 rounded-md text-zinc-500 group-hover:text-zinc-300 cursor-grab active:cursor-grabbing hover:bg-white/10 transition-colors"
                            title="Drag to reorder in sequence"
                          >
                            <GripVertical className="w-4 h-4" />
                          </div>

                          <span
                            className="text-xs font-mono font-bold w-6 h-6 rounded-lg flex items-center justify-center border shrink-0"
                            style={
                              isViewing
                                ? {
                                    backgroundColor: 'var(--color-stop-1, #6366f1)',
                                    borderColor: 'var(--color-stop-1, #6366f1)',
                                    color: '#fff',
                                  }
                                : {
                                    backgroundColor: 'rgba(255, 255, 255, 0.05)',
                                    borderColor: 'rgba(255, 255, 255, 0.1)',
                                    color: '#cbd5e1',
                                  }
                            }
                          >
                            {idx + 1}
                          </span>
                        </div>

                        {/* Track Info */}
                        <div
                          className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer overflow-hidden"
                          onClick={() => setInfoModalTrack(chainTrack)}
                          title="Click to switch details view to this track"
                        >
                          <LinkedTrackThumbnail track={chainTrack} />
                          <div className="flex flex-col min-w-0 flex-1 overflow-hidden">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="text-sm font-bold truncate text-white group-hover:underline"
                                style={isViewing ? { color: 'var(--color-stop-1, #6366f1)' } : undefined}
                              >
                                {chainTrack.title}
                              </span>
                              {isViewing && (
                                <span
                                  className="text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0"
                                  style={{
                                    backgroundColor:
                                      'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                                    borderColor:
                                      'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
                                    color: 'var(--color-stop-1, #6366f1)',
                                  }}
                                >
                                  Current
                                </span>
                              )}
                            </div>
                            <span className="text-xs text-zinc-400 truncate mt-0.5">
                              <ArtistLinks
                                track={chainTrack}
                                onBeforeNavigate={() => setInfoModalTrack(null)}
                                linkClassName="hover:text-indigo-400"
                              />{' '}
                              {chainTrack.album ? `• ${chainTrack.album}` : ''}
                            </span>
                          </div>
                        </div>

                        {/* Controls: Up/Down Buttons, Duration, and Remove */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-xs font-mono text-zinc-400 mr-2 hidden sm:inline">
                            {formatDuration(chainTrack.duration_secs)}
                          </span>

                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveItem(idx, idx - 1)}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-20 disabled:cursor-not-allowed transition-colors cursor-pointer"
                            title="Move Up"
                          >
                            <ChevronUp className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            disabled={idx === linkedChain.length - 1}
                            onClick={() => handleMoveItem(idx, idx + 1)}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-20 disabled:cursor-not-allowed transition-colors cursor-pointer"
                            title="Move Down"
                          >
                            <ChevronDown className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => removeTrackFromChain(chainTrack.id)}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-red-500/10 transition-colors ml-1 cursor-pointer"
                            title="Remove this track from the suite"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col items-center justify-center gap-1.5 text-center text-zinc-400">
                <Link2 className="w-6 h-6 text-zinc-600 mb-0.5" />
                <span className="text-xs font-medium text-zinc-300">
                  No songs currently linked to this track
                </span>
                <span className="text-[11px] text-zinc-500 max-w-md">
                  Use the search box below to build a multi-song suite. You can link as many songs as you want and drag them to reorder.
                </span>
              </div>
            )}

            {/* Embedded Song Search & Add to Suite Box */}
            <div className="p-4 rounded-2xl bg-white/5 border border-white/10 flex flex-col gap-3 mt-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5" style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                  Search & Add Songs to Suite
                </span>
              </div>

              <div className="relative flex items-center">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setLinkSuccessMsg(null);
                  }}
                  placeholder="Type song title, artist, or album to search and add to this suite..."
                  className="w-full pl-10 pr-10 py-2.5 bg-black/40 rounded-xl border border-white/10 text-white text-xs placeholder:text-zinc-500 focus:outline-none transition-all"
                  style={{
                    borderColor: searchQuery.trim()
                      ? 'var(--color-stop-1, #6366f1)'
                      : 'rgba(255, 255, 255, 0.1)',
                  }}
                  onFocus={(e) => {
                    e.currentTarget.style.borderColor = 'var(--color-stop-1, #6366f1)';
                    e.currentTarget.style.boxShadow =
                      '0 0 12px color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)';
                  }}
                  onBlur={(e) => {
                    e.currentTarget.style.borderColor = searchQuery.trim()
                      ? 'var(--color-stop-1, #6366f1)'
                      : 'rgba(255, 255, 255, 0.1)';
                    e.currentTarget.style.boxShadow = '';
                  }}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-3 text-zinc-400 hover:text-white p-1 rounded-md"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {linkSuccessMsg && (
                <div className="px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-xs font-medium animate-in fade-in flex items-center gap-2">
                  <Check className="w-3.5 h-3.5" />
                  <span>{linkSuccessMsg}</span>
                </div>
              )}

              {/* Real-time Matching Search Results */}
              {searchQuery.trim() && (
                <div className="flex flex-col gap-2 max-h-64 overflow-y-auto custom-scrollbar pr-1 pt-1 max-w-full">
                  {candidateTracks.length === 0 ? (
                    <div className="p-4 text-center text-xs text-zinc-400">
                      No tracks found matching "{searchQuery}"
                    </div>
                  ) : (
                    candidateTracks.map((candidate) => {
                      const isInChain = linkedChain.some((t) => t.id === candidate.id);

                      return (
                        <div
                          key={candidate.id}
                          className="p-2.5 rounded-xl bg-black/30 border border-white/5 hover:border-white/15 flex items-center justify-between gap-3 transition-colors max-w-full min-w-0"
                        >
                          <div
                            className="flex items-center gap-3 min-w-0 flex-1 overflow-hidden cursor-pointer group/cand"
                            onClick={() => setInfoModalTrack(candidate)}
                            title="Click to view details for this track"
                          >
                            <LinkedTrackThumbnail track={candidate} />
                            <div className="flex flex-col min-w-0 flex-1 overflow-hidden">
                              <span className="text-xs font-bold text-white truncate block w-full group-hover/cand:underline">
                                {candidate.title}
                              </span>
                              <span className="text-[11px] text-zinc-400 truncate block w-full">
                                <ArtistLinks
                                  track={candidate}
                                  onBeforeNavigate={() => setInfoModalTrack(null)}
                                  linkClassName="hover:text-indigo-400"
                                />{' '}
                                {candidate.album ? `• ${candidate.album}` : ''}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-xs font-mono text-zinc-500 hidden sm:inline">
                              {formatDuration(candidate.duration_secs)}
                            </span>

                            {isInChain ? (
                              <span
                                className="px-2.5 py-1 rounded-lg text-xs font-semibold border flex items-center gap-1"
                                style={{
                                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
                                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                                  color: 'var(--color-stop-1, #6366f1)',
                                }}
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>In Suite</span>
                              </span>
                            ) : isSuiteLinked ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    addTrackToChain(infoModalTrack.id, candidate.id, 'start');
                                    setLinkSuccessMsg(`Added "${candidate.title}" to the beginning of the suite.`);
                                    setSearchQuery('');
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-zinc-200 hover:text-white bg-white/10 hover:bg-white/20 border border-white/10 transition-all cursor-pointer flex items-center gap-1"
                                  title="Add as first track in suite (#1)"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  <span>+ Start</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    addTrackToChain(infoModalTrack.id, candidate.id, 'end');
                                    setLinkSuccessMsg(`Added "${candidate.title}" to the end of the suite.`);
                                    setSearchQuery('');
                                  }}
                                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white shadow-sm transition-transform active:scale-95 cursor-pointer flex items-center gap-1.5"
                                  style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                                  title="Add as next track in suite"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  <span>+ Add to End</span>
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    addTrackToChain(infoModalTrack.id, candidate.id, 'before');
                                    setLinkSuccessMsg(`Linked: "${candidate.title}" will play before "${infoModalTrack.title}".`);
                                    setSearchQuery('');
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-zinc-200 hover:text-white bg-white/10 hover:bg-white/20 border border-white/10 transition-all cursor-pointer flex items-center gap-1"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  <span>Play Before</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    addTrackToChain(infoModalTrack.id, candidate.id, 'after');
                                    setLinkSuccessMsg(`Linked: "${infoModalTrack.title}" will play into "${candidate.title}".`);
                                    setSearchQuery('');
                                  }}
                                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white shadow-sm transition-transform active:scale-95 cursor-pointer flex items-center gap-1.5"
                                  style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  <span>Play After</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </section>


          {/* iTunes API Info */}
          <section className="flex flex-col gap-4 mt-4">
            <div
              className="flex items-center gap-3 border-b border-white/10 pb-3"
              style={{ color: 'var(--color-stop-3, #ec4899)' }}
            >
              <Globe className="w-6 h-6" />
              <h3 className="text-lg font-bold text-white">Public Release API Info (iTunes)</h3>
            </div>

            {isLoadingOnline ? (
              <div className="flex items-center gap-4 text-zinc-400 p-8">
                <div
                  className="w-6 h-6 border-2 border-t-transparent rounded-full animate-spin"
                  style={{ borderColor: 'var(--color-stop-1, #6366f1)', borderTopColor: 'transparent' }}
                />
                <span>Fetching online metadata...</span>
              </div>
            ) : onlineError ? (
              <div className="p-6 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-300 flex items-center gap-4">
                <ShieldAlert className="w-8 h-8 shrink-0" />
                <span className="font-medium">{onlineError}</span>
              </div>
            ) : onlineData ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                  <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Official Release Date</span>
                  <span className="text-lg text-white font-medium flex items-baseline gap-2 flex-wrap">
                    <span>
                      {onlineData.releaseDate ? new Date(onlineData.releaseDate).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : 'Unknown'}
                    </span>
                    {onlineRelativeDate && (
                      <span className="text-xs text-zinc-400 font-normal">
                        • {onlineRelativeDate}
                      </span>
                    )}
                  </span>
                </div>
                
                <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                  <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Primary Genre</span>
                  <span className="text-lg text-white font-medium">{onlineData.primaryGenreName || 'Unknown'}</span>
                </div>

                <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                  <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Content Rating</span>
                  <div className="mt-1 flex">
                    <span
                      className={`font-bold uppercase text-xs px-3 py-1 rounded-lg ${
                        onlineData.trackExplicitness === 'explicit'
                          ? 'bg-red-500/20 text-red-400 border border-red-500/30'
                          : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                      }`}
                    >
                      {onlineData.trackExplicitness || 'Clean'}
                    </span>
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-white/5 border border-white/5 flex flex-col gap-1">
                  <span className="text-xs text-zinc-400 font-bold uppercase tracking-widest">Collection / Album</span>
                  <span className="text-lg text-white font-medium truncate">{onlineData.collectionName || 'Unknown'}</span>
                </div>

                {onlineData.trackViewUrl && (
                  <div className="sm:col-span-2 pt-2">
                    <a
                      href={onlineData.trackViewUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 px-5 py-3 rounded-xl font-bold transition-all border shadow-md hover:brightness-110"
                      style={{
                        backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 25%, transparent)',
                        borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 45%, transparent)',
                        color: 'white',
                      }}
                    >
                      <span>Open on Apple Music</span>
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-6 text-zinc-500 italic">No online data found.</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
