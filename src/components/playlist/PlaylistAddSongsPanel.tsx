import React from 'react';
import { Search, Plus, Check, X } from 'lucide-react';
import { IconButton, Input } from '../ui';
import { Track } from '../../types/player';

export interface PlaylistAddSongsPanelProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  candidateTracks: Track[];
  playlistTrackIds: string[];
  onAddTrack: (trackId: string) => void;
  onClose: () => void;
}

export const PlaylistAddSongsPanel: React.FC<PlaylistAddSongsPanelProps> = ({
  searchQuery,
  onSearchChange,
  candidateTracks,
  playlistTrackIds,
  onAddTrack,
  onClose,
}) => {
  return (
    <div className="bg-[rgba(20,20,26,0.75)] backdrop-blur-xl border border-white/10 rounded-2xl p-4 mb-5 flex flex-col gap-3 max-h-[320px]">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-bold text-white">
          Add Songs to Playlist
        </span>
        <IconButton size="xs" onClick={onClose} aria-label="Close" className="text-zinc-400 hover:text-white">
          <X size={16} />
        </IconButton>
      </div>

      {/* Search Input */}
      <Input
        fullWidth
        value={searchQuery}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder="Search songs to add..."
        startAdornment={<Search size={18} className="text-zinc-400" />}
        endAdornment={
          searchQuery ? (
            <IconButton
              size="xs"
              aria-label="Clear search"
              onClick={() => onSearchChange('')}
              className="p-0.5 text-zinc-400 hover:text-white"
            >
              <X size={14} />
            </IconButton>
          ) : undefined
        }
        className="rounded-[10px] border-white/10 bg-white/5 text-xs"
      />

      {/* Candidate Track List */}
      <div className="overflow-y-auto flex-1 pr-1 flex flex-col gap-1 custom-scrollbar">
        {candidateTracks.slice(0, 30).map((t) => {
          const inPlaylist = playlistTrackIds.includes(t.id);

          return (
            <div
              key={t.id}
              className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-white/[0.03] hover:bg-white/[0.07]"
            >
              <div className="min-w-0 flex-1 mr-4">
                <div className="text-xs font-semibold text-white truncate">
                  {t.title}
                </div>
                <div className="text-[11px] text-zinc-400 truncate">
                  {t.artist || 'Unknown Artist'}
                </div>
              </div>

              <IconButton
                size="xs"
                aria-label={inPlaylist ? `${t.title} in playlist` : `Add ${t.title}`}
                onClick={() => onAddTrack(t.id)}
                className={`p-1.5 rounded-lg h-auto w-auto hover:bg-accent hover:text-white ${
                  inPlaylist ? 'bg-accent/20 text-accent' : 'bg-white/[0.08] text-white'
                }`}
              >
                {inPlaylist ? <Check size={14} /> : <Plus size={14} />}
              </IconButton>
            </div>
          );
        })}
      </div>
    </div>
  );
};
