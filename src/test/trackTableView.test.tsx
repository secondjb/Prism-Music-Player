import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { TrackTableView } from '../components/TrackTableView';
import { usePlayerStore } from '../store/usePlayerStore';
import type { Track } from '../types/player';

vi.mock('../utils/useTrackArt', () => ({
  getCachedTrackThumb: () => null,
  loadTrackThumb: () => Promise.resolve(null),
}));

const sampleTracks: Track[] = [
  {
    id: 't1',
    path: '/music/alpha.flac',
    title: 'Alpha',
    artist: 'Artist One',
    album: 'Album A',
    duration_secs: 185,
    year: 2022,
    genre: 'Electronic',
    bit_rate_kbps: 1000,
    sample_rate: 44100,
    bit_depth: 16,
  } as Track,
  {
    id: 't2',
    path: '/music/gamma.flac',
    title: 'Gamma',
    artist: 'Artist Two',
    album: 'Album B',
    duration_secs: 240,
    year: 2023,
    genre: 'Indie',
    bit_rate_kbps: 950,
    sample_rate: 48000,
    bit_depth: 24,
  } as Track,
  {
    id: 't3',
    path: '/music/beta.flac',
    title: 'Beta',
    artist: 'Artist Three',
    album: 'Album C',
    duration_secs: 120,
    year: 2021,
    genre: 'Ambient',
    bit_rate_kbps: 800,
    sample_rate: 44100,
    bit_depth: 16,
  } as Track,
];

describe('TrackTableView', () => {
  beforeEach(() => {
    usePlayerStore.setState({
      tracks: sampleTracks,
      currentTrack: null,
      isPlaying: false,
      selectedTrackIds: [],
      likedTrackIds: [],
      linkedTracks: {},
      playlists: [],
      searchQuery: '',
      mainGridSortState: null,
      visibleTrackColumns: ['order', 'art', 'title', 'album', 'artist', 'duration', 'favorite'],
      columnOrder: ['order', 'art', 'title', 'album', 'artist', 'duration', 'favorite'],
      trackGridDensity: 'normal',
      showSubArtistUnderTitle: false,
      activeTab: 'songs',
    });
  });

  it('renders tracks with title, artist, album, and formatted duration', () => {
    render(<TrackTableView tracks={sampleTracks} />);
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Artist One')).toBeInTheDocument();
    expect(screen.getByText('Album A')).toBeInTheDocument();
    expect(screen.getByText('3:05')).toBeInTheDocument();
  });

  it('renders empty state when no tracks are passed', () => {
    render(<TrackTableView tracks={[]} />);
    expect(screen.getByText('No tracks available')).toBeInTheDocument();
  });

  it('hides duplicate Songs count chip when playlistId is absent and shows it in playlists', () => {
    const { rerender } = render(<TrackTableView tracks={sampleTracks} />);
    expect(screen.queryByText('Songs')).not.toBeInTheDocument();

    rerender(<TrackTableView tracks={sampleTracks} playlistId="pl-1" />);
    const songsLabel = screen.getByText('Songs');
    expect(songsLabel).toBeInTheDocument();
    expect(songsLabel.nextElementSibling).toHaveTextContent('3');
  });

  it('sorts rows when clicking the Title column header', () => {
    render(<TrackTableView tracks={sampleTracks} />);
    const titleHeader = screen.getByRole('columnheader', { name: /Title/i });
    fireEvent.click(titleHeader);

    const rows = screen.getAllByRole('row').filter((r) => r.getAttribute('data-prism-row') === 'true');
    expect(rows[0]).toHaveTextContent('Alpha');
    expect(rows[1]).toHaveTextContent('Beta');
    expect(rows[2]).toHaveTextContent('Gamma');

    fireEvent.click(titleHeader);
    const rowsDesc = screen.getAllByRole('row').filter((r) => r.getAttribute('data-prism-row') === 'true');
    expect(rowsDesc[0]).toHaveTextContent('Gamma');
    expect(rowsDesc[1]).toHaveTextContent('Beta');
    expect(rowsDesc[2]).toHaveTextContent('Alpha');
  });

  it('supports single-click and ctrl-click multi-selection', () => {
    render(<TrackTableView tracks={sampleTracks} />);
    const rows = screen.getAllByRole('row').filter((r) => r.getAttribute('data-prism-row') === 'true');

    fireEvent.click(rows[0]);
    expect(usePlayerStore.getState().selectedTrackIds).toEqual(['t1']);

    fireEvent.click(rows[2], { ctrlKey: true });
    expect(usePlayerStore.getState().selectedTrackIds).toEqual(['t1', 't3']);
  });

  it('calls playTrack when clicking the row play button', () => {
    const playTrackSpy = vi.fn();
    usePlayerStore.setState({ playTrack: playTrackSpy });

    render(<TrackTableView tracks={sampleTracks} />);
    const playBtn = screen.getByRole('button', { name: 'Play Alpha' });
    fireEvent.click(playBtn);

    expect(playTrackSpy).toHaveBeenCalledTimes(1);
    expect(playTrackSpy).toHaveBeenCalledWith(sampleTracks[0], expect.any(Array));
  });

  it('respects visibleTrackColumns', () => {
    usePlayerStore.setState({
      visibleTrackColumns: ['order', 'title', 'duration'],
    });
    render(<TrackTableView tracks={sampleTracks} />);
    expect(screen.getByRole('columnheader', { name: /Title/i })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Album/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Artist/i })).not.toBeInTheDocument();
  });
});
