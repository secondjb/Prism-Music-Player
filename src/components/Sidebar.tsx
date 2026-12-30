import React, { useState } from 'react';
import { FolderPlus, PanelLeftClose } from 'lucide-react';
import { Button, IconButton, Tooltip } from './ui';
import { usePlayerStore } from '../store/usePlayerStore';
import { GeminiLogo } from './GeminiLogo';
import { SidebarNav } from './sidebar/SidebarNav';
import { SidebarContextMenu } from './sidebar/SidebarContextMenu';
import { FolderPickerModal } from './FolderPickerModal';
import { cn } from '../utils/cn';

export const Sidebar: React.FC = () => {
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const addIncludedDirectory = usePlayerStore((s) => s.addIncludedDirectory);
  const includedDirectories = usePlayerStore((s) => s.includedDirectories);
  const isSidebarVisible = usePlayerStore((s) => s.isSidebarVisible);
  const toggleSidebar = usePlayerStore((s) => s.toggleSidebar);

  const [contextMenu, setContextMenu] = useState<{
    pos: { top: number; left: number };
    playlistId: string;
    name: string;
  } | null>(null);
  const [isFolderPickerOpen, setIsFolderPickerOpen] = useState(false);

  const handleQuickAddDirectory = () => {
    setIsFolderPickerOpen(true);
  };

  const handleSelectDirectory = async (selected: string) => {
    await addIncludedDirectory(selected);
    setActiveTab('settings');
  };

  const handleOpenContextMenu = (pos: { top: number; left: number }, playlistId: string, name: string) => {
    setContextMenu({ pos, playlistId, name });
  };

  return (
    <aside
      className={cn(
        'h-full bg-transparent flex flex-col justify-between z-20 shrink-0 select-none overflow-hidden',
        'transition-[width,opacity,padding] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]',
        isSidebarVisible
          ? 'w-64 opacity-100 pointer-events-auto p-4'
          : 'w-0 opacity-0 pointer-events-none p-0',
      )}
    >
      <div className="flex flex-col gap-6 w-56 flex-1 min-h-0">
        {/* App Logo & Collapse Button */}
        <div
          data-tauri-drag-region
          className="flex items-center justify-between px-2 pt-2 shrink-0"
        >
          <div
            onClick={() => setActiveTab('library')}
            className="flex items-center gap-3 cursor-pointer"
          >
            <GeminiLogo className="w-14 h-8 shrink-0" />
            <span
              className="text-2xl font-extrabold tracking-[0.02em] leading-none bg-clip-text text-transparent"
              style={{
                backgroundImage:
                  'linear-gradient(to right, var(--color-stop-1, #6366F1), var(--color-stop-2, #8B5CF6), var(--color-stop-3, #EC4899), var(--color-stop-4, #D946EF), var(--color-stop-5, #3B82F6), var(--color-stop-6, #818CF8))',
              }}
            >
              Prism
            </span>
          </div>

          <Tooltip title="Hide sidebar" side="right">
            <IconButton
              size="sm"
              variant="ghost"
              onClick={toggleSidebar}
              aria-label="Hide sidebar"
              className="text-zinc-400 p-1.5 rounded-lg hover:text-white hover:bg-white/8"
            >
              <PanelLeftClose size={18} />
            </IconButton>
          </Tooltip>
        </div>

        {/* Scrollable Navigation & Playlists */}
        <div className="custom-scrollbar flex flex-col gap-6 flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          {/* Quick Add Library Folder Button (only if 0 folders added) */}
          {includedDirectories.length === 0 && (
            <Button
              variant="primary"
              onClick={handleQuickAddDirectory}
              className="shrink-0 rounded-xl py-2 text-[13px] font-semibold gap-2 shadow-[0_4px_14px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_35%,transparent)]"
            >
              <FolderPlus size={16} />
              <span>Add Library Folder</span>
            </Button>
          )}

          {/* Navigation List */}
          <SidebarNav onOpenContextMenu={handleOpenContextMenu} />
        </div>
      </div>

      {/* Playlist Context Menu */}
      <SidebarContextMenu
        anchorPosition={contextMenu ? contextMenu.pos : null}
        onClose={() => setContextMenu(null)}
        playlistId={contextMenu ? contextMenu.playlistId : null}
        playlistName={contextMenu ? contextMenu.name : ''}
      />

      <FolderPickerModal
        open={isFolderPickerOpen}
        mode="include"
        onClose={() => setIsFolderPickerOpen(false)}
        onSelectPath={handleSelectDirectory}
      />
    </aside>
  );
};
