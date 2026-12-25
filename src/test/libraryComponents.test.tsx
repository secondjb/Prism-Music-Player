import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PlaylistContextMenu } from '../components/playlist/PlaylistContextMenu';
import { PlaylistAddSongsPanel } from '../components/playlist/PlaylistAddSongsPanel';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipProvider,
} from '../components/ui';
import type { Playlist, Track } from '../types/player';

const samplePlaylist: Playlist = {
  id: 'pl-1',
  name: 'Late Night Vibes',
  trackIds: ['t-1'],
  createdAt: 1700000000000,
};

const sampleTracks: Track[] = [
  {
    id: 't-1',
    path: '/music/one.flac',
    title: 'Midnight Echo',
    artist: 'Luna',
    album: 'Nocturne',
    duration_secs: 210,
    sample_rate: 44100,
    bit_depth: 16,
    channels: 2,
  },
  {
    id: 't-2',
    path: '/music/two.flac',
    title: 'Solar Drift',
    artist: 'Orion',
    album: 'Horizon',
    duration_secs: 185,
    sample_rate: 44100,
    bit_depth: 16,
    channels: 2,
  },
];

describe('libraryComponents (MUI-free)', () => {
  it('PlaylistContextMenu opens at coordinate anchor and dispatches item clicks without MUI ThemeProvider', () => {
    const onClose = vi.fn();
    const onPlay = vi.fn();
    const onPlayNext = vi.fn();
    const onAddToQueue = vi.fn();
    const onRename = vi.fn();
    const onDelete = vi.fn();

    render(
      <PlaylistContextMenu
        anchorPosition={{ top: 120, left: 240 }}
        onClose={onClose}
        playlist={samplePlaylist}
        onPlay={onPlay}
        onPlayNext={onPlayNext}
        onAddToQueue={onAddToQueue}
        onRename={onRename}
        onDelete={onDelete}
      />,
    );

    expect(screen.getByText('Late Night Vibes')).toBeTruthy();
    const playNowItem = screen.getByText('Play Now');
    fireEvent.click(playNowItem);

    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPlay).toHaveBeenCalledWith(samplePlaylist);
    expect(onClose).toHaveBeenCalled();
  });

  it('PlaylistAddSongsPanel renders search input and filters/selects cleanly without MUI ThemeProvider', () => {
    const onAddTrack = vi.fn();
    const onClose = vi.fn();

    const Wrapper: React.FC = () => {
      const [query, setQuery] = useState('');
      const filtered = sampleTracks.filter(
        (t) =>
          t.title.toLowerCase().includes(query.toLowerCase()) ||
          t.artist.toLowerCase().includes(query.toLowerCase()),
      );
      return (
        <PlaylistAddSongsPanel
          searchQuery={query}
          onSearchChange={setQuery}
          candidateTracks={filtered}
          playlistTrackIds={['t-1']}
          onAddTrack={onAddTrack}
          onClose={onClose}
        />
      );
    };

    render(<Wrapper />);

    const input = screen.getByPlaceholderText('Search songs to add...');
    expect(screen.getByText('Midnight Echo')).toBeTruthy();
    expect(screen.getByText('Solar Drift')).toBeTruthy();

    fireEvent.change(input, { target: { value: 'Solar' } });
    expect(screen.queryByText('Midnight Echo')).toBeNull();
    expect(screen.getByText('Solar Drift')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add Solar Drift' }));
    expect(onAddTrack).toHaveBeenCalledWith('t-2');
  });

  it('DropdownMenuItem with closeOnClick={false} keeps menu open when clicked', () => {
    const onItemClick = vi.fn();

    render(
      <DropdownMenu open>
        <DropdownMenuTrigger render={<button type="button">Open Menu</button>} />
        <DropdownMenuContent>
          <DropdownMenuItem closeOnClick={false} onClick={onItemClick}>
            Set theme color
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const item = screen.getByText('Set theme color');
    fireEvent.click(item);

    expect(onItemClick).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Set theme color')).toBeTruthy();
  });

  it('Tooltip wrapping ToggleGroupItem shows tooltip content on focus', async () => {
    render(
      <TooltipProvider delay={0}>
        <ToggleGroup value="grid" onValueChange={vi.fn()} exclusive>
          <Tooltip title="Grid View" delay={0}>
            <ToggleGroupItem value="grid" aria-label="Grid view">
              Grid
            </ToggleGroupItem>
          </Tooltip>
        </ToggleGroup>
      </TooltipProvider>,
    );

    const button = screen.getByRole('button', { name: 'Grid view' });
    fireEvent.focus(button);

    expect(await screen.findByText('Grid View')).toBeTruthy();
  });
});
