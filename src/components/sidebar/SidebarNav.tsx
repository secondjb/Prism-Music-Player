import React, { useState } from 'react';
import {
  Library,
  Heart,
  Disc,
  Folder,
  Music,
  Mic2,
  Settings,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  BarChart2,
  User,
  Sparkles,
} from 'lucide-react';
import { ActiveTab } from '../../types/player';
import { usePlayerStore } from '../../store/usePlayerStore';
import { SidebarPlaylists } from './SidebarPlaylists';
import { cn } from '../../utils/cn';

export interface SidebarNavProps {
  onOpenContextMenu: (pos: { top: number; left: number }, id: string, name: string) => void;
}

export const SidebarNav: React.FC<SidebarNavProps> = ({ onOpenContextMenu }) => {
  const activeTab = usePlayerStore((s) => s.activeTab);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const setActivePlaylistId = usePlayerStore((s) => s.setActivePlaylistId);
  const latestUpdateResult = usePlayerStore((s) => s.latestUpdateResult);

  const [showPlaylists, setShowPlaylists] = useState(false);

  const navItems: { id: ActiveTab; label: string; icon: React.ReactNode }[] = [
    { id: 'library', label: 'All Tracks', icon: <Library size={18} /> },
    { id: 'chat', label: 'Curator', icon: <Sparkles size={18} /> },
    { id: 'filter', label: 'Advanced Filter', icon: <SlidersHorizontal size={18} /> },
    { id: 'artists', label: 'Artists', icon: <User size={18} /> },
    { id: 'albums', label: 'Albums', icon: <Disc size={18} /> },
    { id: 'liked', label: 'Liked Songs', icon: <Heart size={18} /> },
    { id: 'playlists', label: 'Playlists', icon: <Music size={18} /> },
    { id: 'folders', label: 'Folders', icon: <Folder size={18} /> },
    { id: 'lyrics', label: 'Karaoke & Lyrics', icon: <Mic2 size={18} /> },
    { id: 'stats', label: 'Listening Stats', icon: <BarChart2 size={18} /> },
    { id: 'settings', label: 'Library & Settings', icon: <Settings size={18} /> },
  ];

  const handleNavClick = (id: ActiveTab) => {
    setActiveTab(id);
    if (id === 'playlists') {
      setActivePlaylistId(null);
    }
    if (id === 'artists') {
      usePlayerStore.setState({ selectedArtist: null });
    }
    if (id === 'albums') {
      usePlayerStore.setState({ selectedAlbum: null });
    }
  };

  return (
    <nav className="flex flex-col gap-0.5">
      {navItems.map((item) => {
        const isActive =
          activeTab === item.id || (item.id === 'library' && activeTab === 'home');
        const isPlaylists = item.id === 'playlists';

        return (
          <div key={item.id} className="flex flex-col">
            <button
              type="button"
              onClick={() => handleNavClick(item.id)}
              className={cn(
                'relative flex items-center justify-between px-3.5 py-2.5 rounded-xl border-0 cursor-pointer text-left transition-all duration-150',
                isActive
                  ? 'bg-white/[0.08] text-white font-medium'
                  : 'bg-transparent text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]',
              )}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-1 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full"
                  style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                />
              )}
              <div className="flex items-center gap-3">
                <span
                  className="flex items-center"
                  style={{ color: isActive ? 'var(--color-stop-1, #6366f1)' : '#a1a1aa' }}
                >
                  {item.icon}
                </span>
                <span className={cn('text-[13px]', isActive ? 'font-medium' : 'font-normal')}>
                  {item.label}
                </span>
              </div>

              {item.id === 'settings' && latestUpdateResult?.hasUpdate && (
                <span
                  className="px-1.5 py-0.5 rounded-[10px] text-[10px] font-bold text-white animate-pulse"
                  style={{ backgroundColor: 'var(--color-stop-1, #6366f1)' }}
                >
                  Update
                </span>
              )}

              {isPlaylists && (
                <span
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowPlaylists(!showPlaylists);
                  }}
                  className="p-1 rounded-md text-zinc-500 flex items-center hover:text-white hover:bg-white/10"
                >
                  {showPlaylists ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                </span>
              )}
            </button>

            {/* Expandable Playlists Subtree */}
            {isPlaylists && showPlaylists && (
              <SidebarPlaylists onOpenContextMenu={onOpenContextMenu} />
            )}
          </div>
        );
      })}
    </nav>
  );
};
