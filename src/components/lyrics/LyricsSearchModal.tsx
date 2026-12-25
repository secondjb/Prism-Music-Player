import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Search, X, Check, Music2, Sparkles, Globe, ChevronDown, ChevronUp } from 'lucide-react';
import { searchAllLyricSources, LyricSearchResultItem, LYRIC_PROVIDERS } from '../../utils/lrclibFetcher';
import { Track } from '../../types/player';
import { Button, Chip, Dialog, DialogBody, DialogHeader, IconButton, Spinner, TextField } from '../ui';
import { cn } from '../../utils/cn';

export interface LyricsSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentTrack: Track | null;
  onApplyLyrics: (lyrics: string, sourceName?: string) => void;
}

export const LyricsSearchModal: React.FC<LyricsSearchModalProps> = ({
  isOpen,
  onClose,
  currentTrack,
  onApplyLyrics,
}) => {
  const [searchTitle, setSearchTitle] = useState('');
  const [searchArtist, setSearchArtist] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [results, setResults] = useState<LyricSearchResultItem[]>([]);
  const [settledCount, setSettledCount] = useState(0);
  const [hasSearched, setHasSearched] = useState(false);
  const [expandedProvider, setExpandedProvider] = useState<string | null>(null);
  const [appliedProvider, setAppliedProvider] = useState<string | null>(null);

  const totalProviders = LYRIC_PROVIDERS.length;
  const abortControllerRef = useRef<AbortController | null>(null);

  // Sync inputs when opened
  useEffect(() => {
    if (isOpen && currentTrack) {
      setSearchTitle(currentTrack.title || '');
      setSearchArtist(currentTrack.artist || '');
      setResults([]);
      setSettledCount(0);
      setHasSearched(false);
      setExpandedProvider(null);
      setAppliedProvider(null);
      // Auto-trigger search on initial open
      performSearch(currentTrack.title || '', currentTrack.artist || '');
    }
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [isOpen, currentTrack?.id]);

  const performSearch = async (title: string, artist: string) => {
    if (!title.trim()) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsSearching(true);
    setHasSearched(true);
    setResults([]);
    setSettledCount(0);
    setExpandedProvider(null);
    setAppliedProvider(null);

    try {
      await searchAllLyricSources(
        title.trim(),
        artist.trim(),
        currentTrack?.album,
        currentTrack?.duration_secs,
        controller.signal,
        {
          onResult: (item) => {
            if (controller.signal.aborted) return;
            setResults((prev) => {
              if (prev.some((existing) => existing.provider === item.provider)) {
                return prev;
              }
              return [...prev, item];
            });
          },
          onProviderSettled: () => {
            if (controller.signal.aborted) return;
            setSettledCount((prev) => prev + 1);
          },
        }
      );
    } catch {
      // Keep any results that already streamed in
    } finally {
      if (!controller.signal.aborted) {
        setIsSearching(false);
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    performSearch(searchTitle, searchArtist);
  };

  const handleApply = (item: LyricSearchResultItem) => {
    setAppliedProvider(item.provider);
    onApplyLyrics(item.lyrics, item.provider);
    setTimeout(() => {
      onClose();
    }, 600);
  };

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      maxWidth="md"
      className="bg-[rgba(18,18,24,0.96)] border-white/12 rounded-[20px] overflow-hidden shadow-[0_25px_50px_-12px_rgba(0,0,0,0.75)]"
    >
      <DialogHeader className="px-6 py-4 border-b border-white/8">
        <div className="flex items-center gap-3.5">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
              color: 'var(--color-stop-1, #6366f1)',
            }}
          >
            <Search size={20} />
          </div>
          <div className="flex flex-col justify-center">
            <h2 className="font-bold text-[1.05rem] leading-tight text-white tracking-tight">
              Search Online Lyrics
            </h2>
            <span className="text-zinc-400 text-xs font-normal leading-snug mt-0.5">
              Queries Apple Music, Kugou, BetterLyrics, Unison, NetEase & LRCLIB
            </span>
          </div>
        </div>
        <IconButton
          onClick={onClose}
          size="sm"
          aria-label="close"
          className="text-zinc-400 hover:text-white hover:bg-white/8"
        >
          <X size={18} />
        </IconButton>
      </DialogHeader>

      <DialogBody className="px-6 pt-5 pb-6">
        {/* Search Input Form */}
        <form onSubmit={handleSubmit} className="mb-5 mt-1">
          <div className="flex flex-col gap-3.5">
            <div className="flex flex-col sm:flex-row gap-3">
              <TextField
                label="Song Title"
                value={searchTitle}
                onChange={(e) => setSearchTitle(e.target.value)}
                placeholder="e.g. Yellow"
                autoFocus
                className="flex-1"
              />
              <TextField
                label="Artist Name"
                value={searchArtist}
                onChange={(e) => setSearchArtist(e.target.value)}
                placeholder="e.g. Coldplay"
                className="flex-1"
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              disabled={isSearching || !searchTitle.trim()}
              startIcon={
                isSearching ? (
                  <Spinner size={16} className="text-current" />
                ) : (
                  <Search size={16} />
                )
              }
              className="py-2.5 h-auto rounded-xl font-semibold text-sm text-[var(--color-stop-1-text,#ffffff)] hover:brightness-110 disabled:bg-white/10 disabled:text-zinc-500"
            >
              {isSearching ? 'Searching Providers...' : 'Search Sources'}
            </Button>
          </div>
        </form>

        {/* Results Area */}
        <div className="min-h-[220px] max-h-[380px] overflow-y-auto pr-1 custom-scrollbar">
          {isSearching && results.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 gap-3 text-zinc-400">
              <Spinner size={32} className="text-accent" />
              <p className="text-sm font-medium text-zinc-400">
                Querying Apple Music, Kugou, BetterLyrics, Unison, NetEase & LRCLIB...
              </p>
              <span className="text-xs text-zinc-500">
                Checked {settledCount} of {totalProviders} providers
              </span>
            </div>
          ) : results.length > 0 ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs text-zinc-400 font-semibold uppercase tracking-wider">
                  Found {results.length} Lyric Source{results.length === 1 ? '' : 's'}
                </span>
                {isSearching && (
                  <div className="flex items-center gap-1.5">
                    <Spinner size={12} className="text-accent" />
                    <span className="text-zinc-400 text-[0.7rem]">
                      Checking remaining ({settledCount}/{totalProviders})...
                    </span>
                  </div>
                )}
              </div>
              {results.map((item) => {
                const isExpanded = expandedProvider === item.provider;
                const isApplied = appliedProvider === item.provider;

                return (
                  <div
                    key={item.provider}
                    className={cn(
                      'p-3.5 rounded-[14px] border transition-all duration-200',
                      isApplied
                        ? 'bg-emerald-500/12 border-emerald-500 hover:bg-emerald-500/15'
                        : 'bg-white/4 border-white/8 hover:bg-white/7 hover:border-white/18'
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center flex-wrap gap-1.5 mb-1.5">
                          <Chip
                            label={item.provider}
                            size="sm"
                            className="h-6 text-[0.725rem] font-bold bg-accent/25 text-white border-accent/40"
                          />
                          {item.hasWordSync && (
                            <Chip
                              icon={<Sparkles size={12} />}
                              label="Word Synced"
                              size="sm"
                              className="h-6 text-[0.7rem] font-semibold bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                            />
                          )}
                          {item.isSynced && !item.hasWordSync && (
                            <Chip
                              label="Line Synced"
                              size="sm"
                              className="h-6 text-[0.7rem] font-semibold bg-blue-500/15 text-blue-400 border-blue-500/30"
                            />
                          )}
                          {item.hasTranslation && (
                            <Chip
                              icon={<Globe size={12} />}
                              label="Translation"
                              size="sm"
                              className="h-6 text-[0.7rem] font-semibold bg-purple-500/15 text-purple-300 border-purple-500/30"
                            />
                          )}
                        </div>

                        {item.sampleLine && (
                          <p className="text-white/85 text-[0.8rem] italic leading-snug overflow-hidden text-ellipsis whitespace-nowrap max-w-[380px]">
                            "{item.sampleLine}"
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <IconButton
                          size="sm"
                          onClick={() => setExpandedProvider(isExpanded ? null : item.provider)}
                          className="text-zinc-400 hover:text-white hover:bg-white/8"
                        >
                          {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                        </IconButton>

                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleApply(item)}
                          startIcon={isApplied ? <Check size={14} /> : undefined}
                          className={cn(
                            'rounded-[10px] font-semibold text-[0.8rem] py-1.5 px-3.5 h-auto text-white hover:brightness-110',
                            isApplied && 'bg-emerald-500 hover:bg-emerald-500'
                          )}
                        >
                          {isApplied ? 'Applied!' : 'Apply'}
                        </Button>
                      </div>
                    </div>

                    {/* Expandable Preview */}
                    <AnimatePresence>
                      {isExpanded && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.2 }}
                        >
                          <div className="mt-3 pt-3 border-t border-white/8 max-h-[180px] overflow-y-auto font-mono text-xs text-zinc-400 leading-relaxed whitespace-pre-wrap bg-black/25 p-3 rounded-lg">
                            {item.lyrics.slice(0, 1000)}
                            {item.lyrics.length > 1000 ? '\n... (truncated for preview)' : ''}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
            </div>
          ) : hasSearched ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-zinc-400 gap-3">
              <Music2 size={40} className="opacity-25" />
              <p className="text-sm font-semibold text-white">
                No lyrics matched this query
              </p>
              <p className="text-xs max-w-[360px] leading-relaxed text-zinc-400">
                Try simplifying the song title (e.g. remove "feat.", remaster tags, or punctuation) or search with title only.
              </p>
            </div>
          ) : null}
        </div>
      </DialogBody>
    </Dialog>
  );
};
