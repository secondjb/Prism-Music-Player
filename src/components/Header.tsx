import React from 'react';
import { Search, Settings, Smartphone, X, PanelLeft } from 'lucide-react';
import { IconButton, Tooltip, Badge, Input } from './ui';
import { usePlayerStore } from '../store/usePlayerStore';
import { computeEffectiveStatsOnly } from '../utils/p2pSync';
import { cn } from '../utils/cn';

export const Header: React.FC = () => {
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const isSidebarVisible = usePlayerStore((s) => s.isSidebarVisible);
  const toggleSidebar = usePlayerStore((s) => s.toggleSidebar);
  const p2pConnectedClients = usePlayerStore((s) => s.p2pConnectedClients);
  const statsOnlySync = usePlayerStore((s) => s.statsOnlySync);
  const peerStatsOnlySync = usePlayerStore((s) => s.peerStatsOnlySync);
  const effectiveStatsOnly = computeEffectiveStatsOnly(statsOnlySync, peerStatsOnlySync);
  const showActiveCompanionBadge = p2pConnectedClients > 0 && !effectiveStatsOnly;
  const isPairingModalOpen = usePlayerStore((s) => s.isPairingModalOpen);
  const setIsPairingModalOpen = usePlayerStore((s) => s.setIsPairingModalOpen);

  const tracks = usePlayerStore((s) => s.tracks);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  };

  const getTitle = () => {
    switch (activeTab) {
      case 'library':
        return 'Music Library';
      case 'albums':
        return 'Albums';
      case 'artists':
        return 'Artists';
      case 'artistView':
        return 'Artist Details';
      case 'albumView':
        return 'Album Details';
      case 'liked':
        return 'Liked Songs';
      case 'playlists':
        return 'Playlists';
      case 'folders':
        return 'Local Folders';
      case 'lyrics':
        return 'Karaoke & Lyrics';
      case 'settings':
        return 'Library & Settings';
      default:
        return 'Music Library';
    }
  };

  const trackCount = activeTab === 'liked' ? likedTrackIds.length : tracks.length;

  return (
    <header className="w-full py-3 sm:py-4 px-4 sm:px-8 flex items-center justify-between z-10 shrink-0 gap-4">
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

        <h1 className="font-bold text-white tracking-[-0.02em] text-xl sm:text-2xl truncate">
          {getTitle()}
        </h1>

        {(activeTab === 'library' || activeTab === 'liked') && (
          <span
            className="hidden sm:inline-block px-2.5 py-0.5 rounded-full text-[11px] sm:text-xs font-mono font-semibold shrink-0 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 20%, transparent)',
              color: 'var(--color-stop-1, #6366f1)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 40%, transparent)',
            }}
          >
            {trackCount} tracks
          </span>
        )}
      </div>

      {/* Search Input & Settings Button */}
      <div className="flex items-center gap-3 sm:gap-4 shrink-0">
        <div
          className={cn(
            'relative w-[180px] sm:w-[240px] md:w-[300px] rounded-xl bg-white/5 border flex items-center px-3 py-1 transition-[border-color,box-shadow] duration-200',
            'focus-within:border-accent focus-within:shadow-[0_0_12px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]',
            searchQuery.trim()
              ? 'border-accent shadow-[0_0_12px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]'
              : 'border-white/10',
          )}
        >
          <Search size={20} className="text-zinc-400 mr-2 shrink-0" />
          <Input
            value={searchQuery}
            onChange={handleChange}
            placeholder="Search tracks, artists, or 'replaygain:0'..."
            title="Search tracks, artists, albums, or type 'replaygain:0' / 'replaygain:missing' to find tracks without tags or at 0.00 dB"
            className="bg-transparent border-0 p-0 text-[13px] text-white placeholder:text-zinc-500 shadow-none ring-0 focus:ring-0 focus:border-0 focus:outline-none focus-visible:ring-0"
          />
          {searchQuery && (
            <IconButton
              size="sm"
              variant="ghost"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="p-0.5 text-zinc-400 hover:text-white"
            >
              <X size={14} />
            </IconButton>
          )}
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
            onClick={() => setIsPairingModalOpen(true)}
            aria-label="Android Companion Pairing & Remote"
            className={cn(
              'border border-white/10 rounded-xl p-2',
              isPairingModalOpen || showActiveCompanionBadge
                ? 'text-white bg-accent hover:bg-[color-mix(in_srgb,var(--color-stop-1,#4f46e5)_85%,black)]'
                : 'text-zinc-400 bg-white/5 hover:bg-white/12 hover:text-white',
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

        {/* Settings Button */}
        <Tooltip title="Library Folders & Settings">
          <IconButton
            onClick={() => setActiveTab('settings')}
            aria-label="Library Folders & Settings"
            className={cn(
              'border border-white/10 rounded-xl p-2',
              activeTab === 'settings'
                ? 'text-white bg-accent hover:bg-[color-mix(in_srgb,var(--color-stop-1,#4f46e5)_85%,black)]'
                : 'text-zinc-400 bg-white/5 hover:bg-white/12 hover:text-white',
            )}
          >
            <Settings size={20} />
          </IconButton>
        </Tooltip>
      </div>
    </header>
  );
};
