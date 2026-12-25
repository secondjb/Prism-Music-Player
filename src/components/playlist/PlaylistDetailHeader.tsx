import React, { useState, useRef } from 'react';
import { ArrowLeft, Play, Pencil, Check, Plus, PlusCircle, Camera, Music, RotateCcw, Palette, Heart } from 'lucide-react';
import {
  Button,
  IconButton,
  Tooltip,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '../ui';
import { usePlayerStore } from '../../store/usePlayerStore';
import { Playlist, Track } from '../../types/player';
import { useTrackArt } from '../../utils/useTrackArt';

export interface PlaylistDetailHeaderProps {
  playlistId: string;
  playlistName: string;
  trackCount: number;
  totalDurationSecs: number;
  isLikedPlaylist: boolean;
  playlist?: Playlist;
  firstTrack?: Track;
  onBack: () => void;
  onPlayAll: () => void;
  showAddSongs: boolean;
  onToggleAddSongs: () => void;
}

const PRESET_COLORS = [
  { name: 'Indigo', hex: '#6366f1' },
  { name: 'Violet', hex: '#8b5cf6' },
  { name: 'Pink', hex: '#ec4899' },
  { name: 'Rose', hex: '#f43f5e' },
  { name: 'Emerald', hex: '#10b981' },
  { name: 'Sky', hex: '#0ea5e9' },
  { name: 'Amber', hex: '#f59e0b' },
  { name: 'Zinc', hex: '#71717a' },
];

export const PlaylistDetailHeader: React.FC<PlaylistDetailHeaderProps> = ({
  playlistId,
  playlistName,
  trackCount,
  totalDurationSecs,
  isLikedPlaylist,
  playlist,
  firstTrack,
  onBack,
  onPlayAll,
  showAddSongs,
  onToggleAddSongs,
}) => {
  const renamePlaylist = usePlayerStore((s) => s.renamePlaylist);
  const updatePlaylistCover = usePlayerStore((s) => s.updatePlaylistCover);

  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState(playlistName);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [imgError, setImgError] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const art = useTrackArt(firstTrack || null, { thumbnail: true, maxSize: 256 });

  const handleSaveRename = () => {
    const trimmed = editName.trim();
    if (trimmed && trimmed !== playlistName && !isLikedPlaylist) {
      renamePlaylist(playlistId, trimmed);
    }
    setIsEditing(false);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const rawDataUrl = event.target?.result as string;
      if (!rawDataUrl) return;

      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 512;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.82);
          updatePlaylistCover(playlistId, compressedDataUrl);
          setImgError(false);
        }
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
    setMenuOpen(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSelectColor = (hex: string) => {
    updatePlaylistCover(playlistId, `color:${hex}`);
    setMenuOpen(false);
    setShowColorPicker(false);
  };

  const handleResetCover = () => {
    updatePlaylistCover(playlistId, null);
    setMenuOpen(false);
    setShowColorPicker(false);
    setImgError(false);
  };

  const totalMins = Math.floor(totalDurationSecs / 60);
  const customCover = playlist?.customCoverUri;

  return (
    <div className="flex items-start sm:items-center justify-between flex-wrap gap-4 mb-6 shrink-0">
      <input
        type="file"
        ref={fileInputRef}
        accept="image/*"
        style={{ display: 'none' }}
        onChange={handleFileSelect}
      />

      {/* Back button, Artwork & Playlist Title */}
      <div className="flex items-center gap-4 min-w-0">
        <Tooltip title="Back to Playlists">
          <IconButton
            onClick={onBack}
            aria-label="Back to Playlists"
            className="p-2.5 rounded-xl bg-white/5 border border-white/10 text-white hover:bg-white/[0.12] h-auto w-auto"
          >
            <ArrowLeft size={20} />
          </IconButton>
        </Tooltip>

        {/* Playlist Artwork Box with Edit Hover */}
        {isLikedPlaylist ? (
          <div className="relative w-[72px] h-[72px] rounded-[14px] overflow-hidden shrink-0 border border-white/[0.12] shadow-[0_8px_24px_rgba(0,0,0,0.4)]">
            <div
              className="w-full h-full flex items-center justify-center"
              style={{ background: 'linear-gradient(135deg, #ec4899 0%, #a855f7 100%)' }}
            >
              <Heart size={32} fill="#ffffff" color="#ffffff" />
            </div>
          </div>
        ) : (
          <DropdownMenu
            open={menuOpen}
            onOpenChange={(next) => {
              setMenuOpen(next);
              if (!next) setShowColorPicker(false);
            }}
          >
            <DropdownMenuTrigger
              render={
                <div className="group relative w-[72px] h-[72px] rounded-[14px] overflow-hidden shrink-0 border border-white/[0.12] shadow-[0_8px_24px_rgba(0,0,0,0.4)] cursor-pointer">
                  {customCover && !imgError ? (
                    customCover.startsWith('color:') ? (
                      <div
                        className="w-full h-full flex items-center justify-center"
                        style={{ backgroundColor: customCover.slice(6) }}
                      >
                        <Music size={28} style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
                      </div>
                    ) : (
                      <img
                        src={customCover}
                        alt={playlistName}
                        onError={() => setImgError(true)}
                        className="w-full h-full object-cover"
                      />
                    )
                  ) : art ? (
                    <img
                      src={art}
                      alt={playlistName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div
                      className="w-full h-full flex items-center justify-center"
                      style={{ background: 'linear-gradient(135deg, rgba(99, 102, 241, 0.35) 0%, rgba(139, 92, 246, 0.2) 100%)' }}
                    >
                      <Music size={28} style={{ color: 'rgba(255, 255, 255, 0.6)' }} />
                    </div>
                  )}

                  <div className="absolute inset-0 bg-black/55 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200 backdrop-blur-[2px]">
                    <Camera size={20} color="#ffffff" />
                  </div>
                </div>
              }
            />
            <DropdownMenuContent className="min-w-[180px] p-1">
              <DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
                <Camera size={16} className="text-white shrink-0" />
                <span className="text-[13px]">Upload image</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                closeOnClick={false}
                onClick={() => setShowColorPicker((v) => !v)}
              >
                <Palette size={16} className="text-white shrink-0" />
                <span className="text-[13px]">Set theme color</span>
              </DropdownMenuItem>

              {showColorPicker && (
                <div className="px-2 py-1.5 flex flex-wrap gap-2 max-w-[200px]">
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      onClick={() => handleSelectColor(c.hex)}
                      style={{ backgroundColor: c.hex }}
                      className="w-6 h-6 rounded-full cursor-pointer border-2 border-white/30 hover:scale-115 hover:border-white transition-all duration-150"
                      title={c.name}
                    />
                  ))}
                </div>
              )}

              {customCover && (
                <DropdownMenuItem
                  onClick={handleResetCover}
                  className="text-rose-500 hover:text-rose-400"
                >
                  <RotateCcw size={16} className="shrink-0" />
                  <span className="text-[13px]">Reset to default</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <div className="min-w-0">
          {isEditing && !isLikedPlaylist ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                autoFocus
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveRename();
                  if (e.key === 'Escape') setIsEditing(false);
                }}
                onBlur={handleSaveRename}
                className="text-xl font-bold bg-white/[0.08] border border-accent rounded-lg px-2 py-1 text-white outline-none"
              />
              <IconButton size="sm" onClick={handleSaveRename} aria-label="Save name" className="text-accent">
                <Check size={18} />
              </IconButton>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <h5
                title={playlistName}
                className="font-extrabold text-white tracking-[-0.02em] truncate text-xl sm:text-2xl"
              >
                {playlistName}
              </h5>
              {!isLikedPlaylist && (
                <IconButton
                  size="sm"
                  aria-label="Rename playlist"
                  onClick={() => {
                    setEditName(playlistName);
                    setIsEditing(true);
                  }}
                  className="text-zinc-500 hover:text-white"
                >
                  <Pencil size={15} />
                </IconButton>
              )}
            </div>
          )}

          <span className="text-xs text-zinc-400 font-medium mt-0.5 block">
            {trackCount} track{trackCount !== 1 ? 's' : ''}
            {totalDurationSecs > 0 && ` • ${totalMins} min${totalMins !== 1 ? 's' : ''}`}
          </span>
        </div>
      </div>

      {/* Right Actions: Play All & Add Songs Toggle */}
      <div className="flex items-center gap-3">
        <Button
          variant="primary"
          startIcon={<Play size={16} fill="currentColor" />}
          onClick={onPlayAll}
          disabled={trackCount === 0}
          className="rounded-xl font-bold px-5 py-2"
          style={{
            background: trackCount === 0 ? undefined : 'linear-gradient(135deg, var(--color-stop-1, #6366f1) 0%, var(--color-stop-2, #8b5cf6) 100%)',
          }}
        >
          Play All
        </Button>

        {!isLikedPlaylist && (
          <Tooltip title={showAddSongs ? 'Hide song browser' : 'Add songs to this playlist'}>
            <Button
              variant="outline"
              startIcon={showAddSongs ? <PlusCircle size={16} /> : <Plus size={16} />}
              onClick={onToggleAddSongs}
              className={`rounded-xl font-semibold px-4 py-2 ${
                showAddSongs
                  ? 'border-accent text-accent bg-accent/10 hover:bg-accent/15'
                  : 'border-white/15 text-white hover:border-accent hover:bg-accent/15'
              }`}
            >
              {showAddSongs ? 'Adding Songs' : 'Add Songs'}
            </Button>
          </Tooltip>
        )}
      </div>
    </div>
  );
};
