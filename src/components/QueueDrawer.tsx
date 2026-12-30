import React, { useEffect, useState } from 'react';
import { ListMusic, X, Trash2, Shuffle } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { IconButton, Tooltip } from './ui';
import { usePlayerStore, getEffectiveReplayGain } from '../store/usePlayerStore';
import { Track } from '../types/player';
import { QueueItemRow } from './queue/QueueItemRow';
import { QueueContextMenu } from './queue/QueueContextMenu';

export interface QueueDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

const formatTotalDuration = (seconds: number): string => {
  if (!seconds || seconds <= 0) return '0s';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins}m`;
  return `${mins}m ${secs}s`;
};

const QueueDrawerContent: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const userQueue = usePlayerStore((s) => s.userQueue);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const removeFromUserQueue = usePlayerStore((s) => s.removeFromUserQueue);
  const reorderUserQueue = usePlayerStore((s) => s.reorderUserQueue);
  const reorderContextQueue = usePlayerStore((s) => s.reorderContextQueue);
  const playIndex = usePlayerStore((s) => s.playIndex);
  const reshuffleUpcomingContext = usePlayerStore((s) => s.reshuffleUpcomingContext);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const playlists = usePlayerStore((s) => s.playlists);
  const addTrackToPlaylist = usePlayerStore((s) => s.addTrackToPlaylist);
  const createPlaylist = usePlayerStore((s) => s.createPlaylist);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const toggleLikeTrack = usePlayerStore((s) => s.toggleLikeTrack);
  const playNext = usePlayerStore((s) => s.playNext);
  const setInfoModalTrack = usePlayerStore((s) => s.setInfoModalTrack);

  const [draggedType, setDraggedType] = useState<'user' | 'context' | null>(null);
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null);
  const [dragOverInfo, setDragOverInfo] = useState<{ idx: number; pos: 'top' | 'bottom' } | null>(null);

  const [contextMenu, setContextMenu] = useState<{
    pos: { top: number; left: number };
    track: Track;
    canRemove: boolean;
    removeAction: () => void;
  } | null>(null);

  const upcomingContext = queue.slice(currentIndex + 1);
  const totalUpcoming = userQueue.length + upcomingContext.length;
  const userQueueDuration = userQueue.reduce((acc, t) => acc + (t.duration_secs || 0), 0);

  const handlePlayUserQueueIndex = (idx: number) => {
    const targetTrack = userQueue[idx];
    if (targetTrack) {
      const remainingUserQueue = userQueue.filter((_, i) => i !== idx);
      usePlayerStore.setState({
        userQueue: remainingUserQueue,
        currentTrack: targetTrack,
        isPlayingFromUserQueue: true,
        duration: targetTrack.duration_secs,
        currentTime: 0,
        isPlaying: true,
      });
      invoke('play_audio', {
        path: targetTrack.path,
        replayGainDb: getEffectiveReplayGain(
          targetTrack,
          usePlayerStore.getState().replayGainMode,
          usePlayerStore.getState().tracks
        ),
      })
        .then(() => {
          usePlayerStore.getState().syncNextTrackToBackend();
        })
        .catch(() => {});
    }
  };

  const handlePlayUpcomingIndex = (offsetIndex: number) => {
    const absoluteIndex = currentIndex + 1 + offsetIndex;
    playIndex(absoluteIndex);
  };

  const handleUserDragStart = (idx: number) => {
    setDraggedType('user');
    setDraggedIdx(idx);
  };

  const handleUserDragOver = (idx: number) => {
    if (draggedType === 'user' && draggedIdx !== null && draggedIdx !== idx) {
      const computedPos = draggedIdx < idx ? 'bottom' : 'top';
      setDragOverInfo({ idx, pos: computedPos });
    }
  };

  const handleUserDragEnd = () => {
    setDraggedType(null);
    setDraggedIdx(null);
    setDragOverInfo(null);
  };

  const handleUserDrop = (targetIdx: number) => {
    if (draggedType === 'user' && draggedIdx !== null && draggedIdx !== targetIdx) {
      if (targetIdx >= 0 && targetIdx < userQueue.length) {
        reorderUserQueue(draggedIdx, targetIdx);
      }
    }
    handleUserDragEnd();
  };

  const handleCtxDragStart = (idx: number) => {
    setDraggedType('context');
    setDraggedIdx(idx);
  };

  const handleCtxDragOver = (idx: number) => {
    if (draggedType === 'context' && draggedIdx !== null && draggedIdx !== idx) {
      const computedPos = draggedIdx < idx ? 'bottom' : 'top';
      setDragOverInfo({ idx, pos: computedPos });
    }
  };

  const handleCtxDragEnd = () => {
    setDraggedType(null);
    setDraggedIdx(null);
    setDragOverInfo(null);
  };

  const handleCtxDrop = (targetIdx: number) => {
    if (draggedType === 'context' && draggedIdx !== null && draggedIdx !== targetIdx) {
      if (targetIdx >= 0 && targetIdx < upcomingContext.length) {
        reorderContextQueue(draggedIdx, targetIdx);
      }
    }
    handleCtxDragEnd();
  };

  return (
    <>
      {/* Drawer Header */}
      <div className="flex items-center justify-between pb-3.5 border-b border-white/[0.06]">
        <div className="flex items-center gap-2.5 min-w-0">
          <ListMusic
            size={16}
            className="shrink-0"
            style={{ color: 'var(--color-stop-1, #6366f1)' }}
          />
          <h2 className="font-semibold text-white text-sm tracking-tight leading-tight">
            Play Queue
          </h2>
          <span className="text-xs text-zinc-500 tabular-nums shrink-0">
            {totalUpcoming.toLocaleString()} next
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {upcomingContext.length > 1 && (
            <Tooltip title="Reshuffle Upcoming Play Queue">
              <IconButton
                size="sm"
                variant="ghost"
                onClick={reshuffleUpcomingContext}
                aria-label="Reshuffle Upcoming Play Queue"
                className="text-zinc-400 hover:text-white hover:bg-white/[0.06]"
              >
                <Shuffle size={15} />
              </IconButton>
            </Tooltip>
          )}

          {(queue.length > 0 || userQueue.length > 0) && (
            <Tooltip title="Clear Queue">
              <IconButton
                size="sm"
                variant="ghost"
                onClick={clearQueue}
                aria-label="Clear Queue"
                className="text-zinc-400 hover:text-rose-400 hover:bg-white/[0.06]"
              >
                <Trash2 size={15} />
              </IconButton>
            </Tooltip>
          )}

          <IconButton
            size="sm"
            variant="ghost"
            onClick={onClose}
            aria-label="Close Queue"
            className="text-zinc-400 hover:text-white hover:bg-white/[0.06]"
          >
            <X size={16} />
          </IconButton>
        </div>
      </div>

      {/* Queue Scrollable Body */}
      <div className="flex-1 overflow-y-auto my-3 flex flex-col gap-5 custom-scrollbar">
        {/* 1. Now Playing Section */}
        {currentTrack && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider px-1">
              Now Playing
            </span>
            <div
              className="rounded-xl overflow-hidden"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 14%, transparent)',
              }}
            >
              <QueueItemRow
                track={currentTrack}
                idx={-1}
                isPlaying
                onPlay={() => {}}
                onRemove={() => {}}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setContextMenu({
                    pos: { top: e.clientY, left: e.clientX },
                    track: currentTrack,
                    canRemove: false,
                    removeAction: () => {},
                  });
                }}
              />
            </div>
          </div>
        )}

        {/* 2. Priority User Queue Section ("Next Up") */}
        {userQueue.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between px-1">
              <span
                className="text-[10px] font-medium uppercase tracking-wider"
                style={{ color: 'var(--color-stop-1, #6366f1)' }}
              >
                Next Up
              </span>
              <span className="text-[10px] tabular-nums text-zinc-500">
                {formatTotalDuration(userQueueDuration)}
              </span>
            </div>

            <div className="flex flex-col divide-y divide-white/[0.05]">
              {userQueue.slice(0, 100).map((t, idx) => (
                <QueueItemRow
                  key={`user-q-${t.id}-${idx}`}
                  track={t}
                  idx={idx}
                  isPlaying={false}
                  onPlay={() => handlePlayUserQueueIndex(idx)}
                  onRemove={() => removeFromUserQueue(idx)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({
                      pos: { top: e.clientY, left: e.clientX },
                      track: t,
                      canRemove: true,
                      removeAction: () => removeFromUserQueue(idx),
                    });
                  }}
                  onDragStart={handleUserDragStart}
                  onDragOverRow={handleUserDragOver}
                  onDragEnd={handleUserDragEnd}
                  onDrop={handleUserDrop}
                  isDragging={draggedType === 'user' && draggedIdx === idx}
                  dropIndicator={draggedType === 'user' && dragOverInfo?.idx === idx && draggedIdx !== idx ? dragOverInfo.pos : null}
                />
              ))}
              {userQueue.length > 100 && (
                <div className="py-2 text-center text-[11px] text-zinc-500 tabular-nums">
                  +{userQueue.length - 100} more queued
                </div>
              )}
            </div>
          </div>
        )}

        {/* 3. Upcoming Context Queue Section */}
        {upcomingContext.length > 0 && (
          <div className="flex flex-col gap-1.5 flex-1 min-h-0">
            <span className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider px-1">
              Next from Queue
            </span>

            <div className="flex flex-col divide-y divide-white/[0.05]">
              {upcomingContext.slice(0, 100).map((t, idx) => (
                <QueueItemRow
                  key={`ctx-${t.id}-${idx}`}
                  track={t}
                  idx={idx}
                  isPlaying={false}
                  onPlay={() => handlePlayUpcomingIndex(idx)}
                  onRemove={() => {
                    const actualIdx = currentIndex + 1 + idx;
                    const newQ = queue.filter((_, i) => i !== actualIdx);
                    usePlayerStore.setState({ queue: newQ });
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({
                      pos: { top: e.clientY, left: e.clientX },
                      track: t,
                      canRemove: true,
                      removeAction: () => {
                        const actualIdx = currentIndex + 1 + idx;
                        const newQ = queue.filter((_, i) => i !== actualIdx);
                        usePlayerStore.setState({ queue: newQ });
                      },
                    });
                  }}
                  onDragStart={handleCtxDragStart}
                  onDragOverRow={handleCtxDragOver}
                  onDragEnd={handleCtxDragEnd}
                  onDrop={handleCtxDrop}
                  isDragging={draggedType === 'context' && draggedIdx === idx}
                  dropIndicator={draggedType === 'context' && dragOverInfo?.idx === idx && draggedIdx !== idx ? dragOverInfo.pos : null}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Queue Context Menu */}
      <QueueContextMenu
        anchorPosition={contextMenu ? contextMenu.pos : null}
        onClose={() => setContextMenu(null)}
        track={contextMenu ? contextMenu.track : null}
        isLiked={contextMenu ? likedTrackIds.includes(contextMenu.track.id) : false}
        onToggleLike={toggleLikeTrack}
        playlists={playlists}
        onAddToPlaylist={addTrackToPlaylist}
        onCreatePlaylist={() => {
          const name = window.prompt('Create new playlist:');
          if (name && name.trim()) {
            createPlaylist(name.trim());
          }
        }}
        onPlayNow={() => {
          if (contextMenu) {
            usePlayerStore.getState().playTrack(contextMenu.track);
          }
        }}
        onPlayNext={() => {
          if (contextMenu) {
            playNext(contextMenu.track);
          }
        }}
        onRemove={() => {
          if (contextMenu) {
            contextMenu.removeAction();
          }
        }}
        onOpenDetails={() => {
          if (contextMenu) {
            setInfoModalTrack(contextMenu.track);
          }
        }}
        canRemove={contextMenu ? contextMenu.canRemove : false}
      />
    </>
  );
};

export const QueueDrawer: React.FC<QueueDrawerProps> = ({ isOpen, onClose }) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <aside
      role="dialog"
      aria-label="Play Queue"
      className="fixed right-4 top-14 bottom-[102px] w-[380px] sm:w-[410px] max-w-[calc(100vw-2rem)] rounded-2xl z-40 flex flex-col overflow-hidden p-5 prism-modal-surface animate-in fade-in slide-in-from-right-4 duration-150"
    >
      <QueueDrawerContent onClose={onClose} />
    </aside>
  );
};
