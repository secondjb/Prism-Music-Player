import React, { useState, useMemo } from 'react';
import { PlusCircle } from 'lucide-react';
import { Button } from './ui';
import { usePlayerStore } from '../store/usePlayerStore';
import { Track, Playlist } from '../types/player';
import { TrackTableView } from './TrackTableView';
import { PlaylistCard } from './playlist/PlaylistCard';
import { PlaylistListRow } from './playlist/PlaylistListRow';
import { PlaylistDetailHeader } from './playlist/PlaylistDetailHeader';
import { PlaylistAddSongsPanel } from './playlist/PlaylistAddSongsPanel';
import { PlaylistContextMenu } from './playlist/PlaylistContextMenu';
import { CreatePlaylistModal } from './CreatePlaylistModal';
import { CollectionToolbar, CollectionViewMode } from './common/CollectionToolbar';

export const PlaylistView: React.FC = () => {
  const tracks = usePlayerStore((s) => s.tracks);
  const playlists = usePlayerStore((s) => s.playlists);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const activePlaylistId = usePlayerStore((s) => s.activePlaylistId);
  const setActivePlaylistId = usePlayerStore((s) => s.setActivePlaylistId);
  const createPlaylist = usePlayerStore((s) => s.createPlaylist);
  const deletePlaylist = usePlayerStore((s) => s.deletePlaylist);
  const addTrackToPlaylist = usePlayerStore((s) => s.addTrackToPlaylist);
  const removeTrackFromPlaylist = usePlayerStore((s) => s.removeTrackFromPlaylist);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playPlaylistNext = usePlayerStore((s) => s.playPlaylistNext);
  const addPlaylistToQueue = usePlayerStore((s) => s.addPlaylistToQueue);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    pos: { top: number; left: number };
    playlist: Playlist;
  } | null>(null);
  const [showAddSongs, setShowAddSongs] = useState(false);
  const [addSongsQuery, setAddSongsQuery] = useState('');
  const [dragOverCardId, setDragOverCardId] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<CollectionViewMode>(() => {
    const saved = localStorage.getItem('prism_playlist_view_mode');
    return saved === 'list' ? 'list' : 'grid';
  });

  const handleToggleViewMode = (mode: CollectionViewMode) => {
    setViewMode(mode);
    localStorage.setItem('prism_playlist_view_mode', mode);
  };

  const trackById = useMemo(() => new Map(tracks.map((t) => [t.id, t])), [tracks]);

  // Liked songs virtual playlist
  const likedTracks = useMemo(() => {
    return tracks.filter((t) => likedTrackIds.includes(t.id));
  }, [tracks, likedTrackIds]);

  const activePlaylist = useMemo(() => {
    if (activePlaylistId === '__liked__') {
      return { id: '__liked__', name: 'Liked Songs', trackIds: likedTrackIds, createdAt: 0 } as Playlist;
    }
    return playlists.find((p) => p.id === activePlaylistId) || null;
  }, [activePlaylistId, playlists, likedTrackIds]);

  const handlePlayPlaylist = (pl: Playlist, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    let plTracks: Track[] = [];
    if (pl.id === '__liked__') {
      plTracks = likedTracks;
    } else {
      plTracks = pl.trackIds
        .map((tid) => trackById.get(tid))
        .filter((t): t is Track => Boolean(t));
    }
    if (plTracks.length > 0) {
      const isShuffle = usePlayerStore.getState().shuffleEnabled;
      if (isShuffle && plTracks.length > 1) {
        const shuffled = [...plTracks];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        playTrack(shuffled[0], shuffled);
      } else {
        playTrack(plTracks[0], plTracks);
      }
    }
  };

  const handleDropOnPlaylist = (e: React.DragEvent, plId: string) => {
    e.preventDefault();
    setDragOverCardId(null);
    try {
      const data = JSON.parse(e.dataTransfer.getData('text/plain'));
      if (data.type === 'tracks' && Array.isArray(data.ids)) {
        if (plId === '__liked__') {
          const state = usePlayerStore.getState();
          data.ids.forEach((id: string) => {
            if (!state.likedTrackIds.includes(id)) {
              state.toggleLikeTrack(id);
            }
          });
        } else {
          data.ids.forEach((id: string) => addTrackToPlaylist(plId, id));
        }
      }
    } catch {}
  };

  // If viewing playlist details
  if (activePlaylist) {
    const isLiked = activePlaylist.id === '__liked__';
    const playlistTracks = isLiked
      ? likedTracks
      : activePlaylist.trackIds
          .map((tid) => trackById.get(tid))
          .filter((t): t is Track => Boolean(t));

    const totalDuration = playlistTracks.reduce((acc, t) => acc + (t.duration_secs || 0), 0);

    const searchFilter = addSongsQuery.trim().toLowerCase();
    const candidateTracks = searchFilter
      ? tracks.filter(
          (t) =>
            t.title.toLowerCase().includes(searchFilter) ||
            (t.artist && t.artist.toLowerCase().includes(searchFilter)) ||
            (t.album && t.album.toLowerCase().includes(searchFilter))
        )
      : tracks;

    return (
      <div className="w-full h-full flex flex-col overflow-hidden pr-2">
        <PlaylistDetailHeader
          playlistId={activePlaylist.id}
          playlistName={activePlaylist.name}
          trackCount={playlistTracks.length}
          totalDurationSecs={totalDuration}
          isLikedPlaylist={isLiked}
          playlist={activePlaylist}
          firstTrack={playlistTracks[0]}
          onBack={() => {
            setActivePlaylistId(null);
            setShowAddSongs(false);
            setAddSongsQuery('');
          }}
          onPlayAll={() => handlePlayPlaylist(activePlaylist)}
          showAddSongs={showAddSongs}
          onToggleAddSongs={() => setShowAddSongs(!showAddSongs)}
        />

        {showAddSongs && !isLiked && (
          <PlaylistAddSongsPanel
            searchQuery={addSongsQuery}
            onSearchChange={setAddSongsQuery}
            candidateTracks={candidateTracks}
            playlistTrackIds={activePlaylist.trackIds}
            onAddTrack={(tid) => addTrackToPlaylist(activePlaylist.id, tid)}
            onClose={() => setShowAddSongs(false)}
          />
        )}

        <div className="flex-1 min-h-0">
          <TrackTableView
            tracks={playlistTracks}
            playlistId={activePlaylist.id}
            onRemoveFromPlaylist={isLiked ? (tid) => usePlayerStore.getState().toggleLikeTrack(tid) : (tid) => removeTrackFromPlaylist(activePlaylist.id, tid)}
          />
        </div>
      </div>
    );
  }

  // Playlist Grid / List Index View
  return (
    <div className="w-full h-full flex flex-col overflow-hidden">
      {/* Toolbar */}
      <CollectionToolbar
        summary={`${playlists.length + 1} playlists`}
        viewMode={viewMode}
        onViewModeChange={handleToggleViewMode}
        viewModes={['grid', 'list']}
        rightAction={
          <Button
            variant="primary"
            onClick={() => setShowCreateModal(true)}
            startIcon={<PlusCircle size={15} />}
            className="rounded-full py-1.5 px-3.5 text-xs font-semibold"
          >
            Create Playlist
          </Button>
        }
      />

      {/* Grid or List of Playlists */}
      <div className="overflow-y-auto flex-1 pr-1 custom-scrollbar">
        {viewMode === 'grid' ? (
          <div className="grid gap-3 pb-6 grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))] md:grid-cols-[repeat(auto-fill,minmax(184px,1fr))]">
            {/* Liked Songs Pseudo-Playlist Card */}
            <PlaylistCard
              playlist={{ id: '__liked__', name: 'Liked Songs', trackIds: likedTrackIds, createdAt: 0 }}
              tracks={likedTracks}
              isLiked
              onPlay={(e) => handlePlayPlaylist({ id: '__liked__', name: 'Liked Songs', trackIds: likedTrackIds, createdAt: 0 }, e)}
              onClick={() => setActivePlaylistId('__liked__')}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu({
                  pos: { top: e.clientY, left: e.clientX },
                  playlist: { id: '__liked__', name: 'Liked Songs', trackIds: likedTrackIds, createdAt: 0 },
                });
              }}
              onDrop={(e) => handleDropOnPlaylist(e, '__liked__')}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverCardId('__liked__');
              }}
              onDragLeave={() => setDragOverCardId(null)}
              isDragOver={dragOverCardId === '__liked__'}
            />

            {/* User Playlists Cards */}
            {playlists.map((pl) => {
              const plTracks = pl.trackIds
                .map((tid) => trackById.get(tid))
                .filter((t): t is Track => Boolean(t));

              return (
                <PlaylistCard
                  key={pl.id}
                  playlist={pl}
                  tracks={plTracks}
                  onPlay={(e) => handlePlayPlaylist(pl, e)}
                  onClick={() => setActivePlaylistId(pl.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({
                      pos: { top: e.clientY, left: e.clientX },
                      playlist: pl,
                    });
                  }}
                  onDrop={(e) => handleDropOnPlaylist(e, pl.id)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverCardId(pl.id);
                  }}
                  onDragLeave={() => setDragOverCardId(null)}
                  isDragOver={dragOverCardId === pl.id}
                />
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col gap-1 pb-6">
            {/* Liked Songs Row */}
            <PlaylistListRow
              playlist={{ id: '__liked__', name: 'Liked Songs', trackIds: likedTrackIds, createdAt: 0 }}
              tracks={likedTracks}
              isLiked
              onPlay={(e) => handlePlayPlaylist({ id: '__liked__', name: 'Liked Songs', trackIds: likedTrackIds, createdAt: 0 }, e)}
              onClick={() => setActivePlaylistId('__liked__')}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu({
                  pos: { top: e.clientY, left: e.clientX },
                  playlist: { id: '__liked__', name: 'Liked Songs', trackIds: likedTrackIds, createdAt: 0 },
                });
              }}
              onDrop={(e) => handleDropOnPlaylist(e, '__liked__')}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverCardId('__liked__');
              }}
              onDragLeave={() => setDragOverCardId(null)}
              isDragOver={dragOverCardId === '__liked__'}
            />

            {playlists.map((pl) => {
              const plTracks = pl.trackIds
                .map((tid) => trackById.get(tid))
                .filter((t): t is Track => Boolean(t));

              return (
                <PlaylistListRow
                  key={pl.id}
                  playlist={pl}
                  tracks={plTracks}
                  onPlay={(e) => handlePlayPlaylist(pl, e)}
                  onClick={() => setActivePlaylistId(pl.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({
                      pos: { top: e.clientY, left: e.clientX },
                      playlist: pl,
                    });
                  }}
                  onDrop={(e) => handleDropOnPlaylist(e, pl.id)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverCardId(pl.id);
                  }}
                  onDragLeave={() => setDragOverCardId(null)}
                  isDragOver={dragOverCardId === pl.id}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* Playlist Context Menu */}
      <PlaylistContextMenu
        anchorPosition={contextMenu ? contextMenu.pos : null}
        onClose={() => setContextMenu(null)}
        playlist={contextMenu ? contextMenu.playlist : null}
        onPlay={handlePlayPlaylist}
        onPlayNext={playPlaylistNext}
        onAddToQueue={addPlaylistToQueue}
        onRename={() => {
          if (contextMenu) {
            const nextName = window.prompt('Rename playlist:', contextMenu.playlist.name);
            if (nextName && nextName.trim()) {
              usePlayerStore.getState().renamePlaylist(contextMenu.playlist.id, nextName.trim());
            }
          }
        }}
        onDelete={(plId) => {
          if (window.confirm('Are you sure you want to delete this playlist?')) {
            deletePlaylist(plId);
          }
        }}
      />

      {/* Create Playlist Modal */}
      <CreatePlaylistModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onConfirm={(name) => createPlaylist(name)}
      />
    </div>
  );
};
