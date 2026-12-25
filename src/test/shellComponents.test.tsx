import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TooltipProvider } from '../components/ui';
import { BatchActionPill } from '../components/BatchActionPill';
import { PlayerContextMenu } from '../components/player/PlayerContextMenu';
import { QueueDrawer } from '../components/QueueDrawer';
import { usePlayerStore } from '../store/usePlayerStore';
import type { Track } from '../types/player';

const sampleTracks: Track[] = [
  {
    id: 'track-1',
    path: 'C:/Music/track-1.flac',
    title: 'First Track',
    artist: 'Artist One',
    album: 'Album One',
    duration_secs: 200,
    sample_rate: 44100,
    bit_depth: 16,
    channels: 2,
  },
  {
    id: 'track-2',
    path: 'C:/Music/track-2.flac',
    title: 'Second Track',
    artist: 'Artist Two',
    album: 'Album Two',
    duration_secs: 240,
    sample_rate: 48000,
    bit_depth: 24,
    channels: 2,
  },
];

describe('Shell components (no MUI ThemeProvider)', () => {
  beforeEach(() => {
    usePlayerStore.setState({
      tracks: sampleTracks,
      queue: sampleTracks,
      userQueue: [],
      currentTrack: sampleTracks[0],
      currentIndex: 0,
      selectedTrackIds: ['track-1', 'track-2'],
      likedTrackIds: [],
      playlists: [],
      activeTab: 'library',
      activePlaylistId: null,
    });
  });

  it('BatchActionPill renders selection count and triggers action buttons without ThemeProvider', () => {
    const clearSpy = vi.fn();
    usePlayerStore.setState({ clearSelection: clearSpy });

    render(
      <TooltipProvider>
        <BatchActionPill />
      </TooltipProvider>,
    );

    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('Selected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^play$/i }));
    expect(usePlayerStore.getState().queue).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: /clear selection/i }));
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it('PlayerContextMenu opens at coordinate anchor and dispatches item click cleanly', () => {
    const onAddToQueue = vi.fn();
    const onClose = vi.fn();

    render(
      <PlayerContextMenu
        open
        anchorPosition={{ top: 120, left: 240 }}
        onClose={onClose}
        track={sampleTracks[0]}
        isLiked={false}
        onToggleLike={vi.fn()}
        playlists={[]}
        onAddToPlaylist={vi.fn()}
        onCreatePlaylist={vi.fn()}
        onAddToQueue={onAddToQueue}
        onPlayNext={vi.fn()}
        onOpenDetails={vi.fn()}
      />,
    );

    expect(screen.getByText('First Track')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Add to Queue'));
    expect(onAddToQueue).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('QueueDrawer renders when open and closes on Escape without ThemeProvider', () => {
    const onClose = vi.fn();

    render(
      <TooltipProvider>
        <QueueDrawer isOpen onClose={onClose} />
      </TooltipProvider>,
    );

    expect(screen.getByText('Play Queue')).toBeInTheDocument();
    expect(screen.getByText('First Track')).toBeInTheDocument();

    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
