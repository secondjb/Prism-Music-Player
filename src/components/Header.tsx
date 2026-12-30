import React from 'react';
import { Search, Smartphone, X, PanelLeft } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { IconButton, Tooltip, Badge, Input } from './ui';
import { WindowControls } from './WindowControls';
import { usePlayerStore } from '../store/usePlayerStore';
import { computeEffectiveStatsOnly } from '../utils/p2pSync';
import { cn } from '../utils/cn';

export const Header: React.FC = () => {
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const previousTab = usePlayerStore((s) => s.previousTab);
  const isSidebarVisible = usePlayerStore((s) => s.isSidebarVisible);
  const toggleSidebar = usePlayerStore((s) => s.toggleSidebar);
  const p2pConnectedClients = usePlayerStore((s) => s.p2pConnectedClients);
  const statsOnlySync = usePlayerStore((s) => s.statsOnlySync);
  const peerStatsOnlySync = usePlayerStore((s) => s.peerStatsOnlySync);
  const effectiveStatsOnly = computeEffectiveStatsOnly(statsOnlySync, peerStatsOnlySync);
  const showActiveCompanionBadge = p2pConnectedClients > 0 && !effectiveStatsOnly;

  const tracks = usePlayerStore((s) => s.tracks);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const searchWrapperRef = React.useRef<HTMLDivElement>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  };

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    const active = document.activeElement as HTMLElement | null;
    if (
      searchWrapperRef.current &&
      !searchWrapperRef.current.contains(e.target as Node) &&
      active &&
      searchWrapperRef.current.contains(active)
    ) {
      active.blur();
    }
  };

  const getTitle = () => {
    switch (activeTab) {
      case 'library':
      case 'home':
        return 'Music Library';
      case 'liked':
        return 'Liked Songs';
      case 'albums':
        return 'Albums';
      case 'albumView':
        return 'Album Details';
      case 'artists':
        return 'Artists';
      case 'artistView':
        return 'Artist Details';
      case 'playlists':
        return 'Playlists';
      case 'filter':
        return 'Advanced Filter';
      case 'stats':
        return 'Listening Stats';
      case 'chat':
        return 'Ray Curator';
      case 'settings':
        return 'Settings';
      case 'lyrics':
        return 'Lyrics';
      case 'folders':
        return 'Local Folders';
      case 'sync':
        return 'Companion Sync';
      default:
        return 'Music Library';
    }
  };

  const trackCount = activeTab === 'liked' ? likedTrackIds.length : tracks.length;

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return;
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      getCurrentWindow().toggleMaximize().catch(() => {});
    }
  };

  return (
    <header
      data-tauri-drag-region
      onMouseDown={handleHeaderMouseDown}
      onDoubleClick={handleHeaderDoubleClick}
      className="w-full py-2.5 px-4 sm:px-6 flex items-center justify-between z-10 shrink-0 gap-4"
    >
      {/* Title & Count Badge */}
      <div className="flex items-center gap-3 sm:gap-4 min-w-0">
        {!isSidebarVisible && (
          <Tooltip title="Show sidebar">
            <IconButton
              size="sm"
              variant="subtle"
              onClick={toggleSidebar}
              aria-label="Show sidebar"
              className="text-zinc-400 p-1.5 mr-1 rounded-lg border border-white/10 bg-white/5 hover:text-white hover:bg-white/12"
            >
              <PanelLeft size={18} />
            </IconButton>
          </Tooltip>
        )}

        <h1 className="text-xl font-semibold tracking-tight text-zinc-50 truncate">
          {getTitle()}
        </h1>

        {(activeTab === 'library' || activeTab === 'home' || activeTab === 'liked') && (
          <span className="hidden sm:inline-block px-2.5 py-0.5 rounded-full text-xs font-medium text-zinc-400 tabular-nums shrink-0 bg-white/[0.05] border border-white/[0.07]">
            {trackCount} tracks
          </span>
        )}
      </div>

      {/* Search Input & Settings Button */}
      <div className="flex items-center gap-3 sm:gap-4 shrink-0">
        <div ref={searchWrapperRef}>
          <Input
            value={searchQuery}
            onChange={handleChange}
            placeholder="Search your library"
            title="Search tracks, artists, albums, lyrics, or type 'replaygain:0' / 'replaygain:missing' to find untagged tracks"
            startAdornment={<Search size={18} className="text-zinc-400" />}
            endAdornment={
              searchQuery ? (
                <IconButton
                  size="sm"
                  variant="ghost"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="p-0.5 text-zinc-400 hover:text-white"
                >
                  <X size={14} />
                </IconButton>
              ) : undefined
            }
            className={cn(
              'relative focus-within:w-72 transition-all duration-200 rounded-xl bg-white/[0.04] hover:bg-white/[0.06] px-3 py-1',
              searchQuery.trim()
                ? 'w-72 border-accent shadow-[0_0_12px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]'
                : 'w-44 sm:w-48 border-white/[0.08]',
            )}
            inputClassName="h-7 text-[13px] placeholder:text-zinc-500"
          />
        </div>

        {/* Android Companion Pairing Button */}
        <Tooltip
          title={
            effectiveStatsOnly
              ? 'Companion Sync (Stats-Only Mode)'
              : 'Android Companion Pairing & Remote'
          }
        >
          <IconButton
            onClick={() => {
              if (activeTab === 'sync') {
                setActiveTab(previousTab && previousTab !== 'sync' ? previousTab : 'library');
              } else {
                setActiveTab('sync');
              }
            }}
            aria-label="Android Companion Pairing & Remote"
            className={cn(
              'border border-white/[0.08] rounded-xl p-2',
              activeTab === 'sync' || showActiveCompanionBadge
                ? 'text-white bg-accent hover:bg-[color-mix(in_srgb,var(--color-stop-1,#4f46e5)_85%,black)]'
                : 'text-zinc-400 bg-white/[0.04] hover:bg-white/[0.08] hover:text-white',
            )}
          >
            <Badge
              count={p2pConnectedClients}
              invisible={!showActiveCompanionBadge}
            >
              <Smartphone size={20} />
            </Badge>
          </IconButton>
        </Tooltip>

        <div className="h-4 w-px bg-white/[0.08] mx-0.5 shrink-0" />

        <WindowControls />
      </div>
    </header>
  );
};
