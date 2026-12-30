import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, Check, X, SlidersHorizontal } from 'lucide-react';
import { Switch } from './ui';
import {
  COLUMN_LABELS,
  TrackColumnId,
  TrackGridDensity,
  ALL_COLUMN_IDS,
  LOCKED_COLUMN_IDS,
} from '../hooks/useTrackTableState';

interface ColumnConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  density: TrackGridDensity;
  onDensityChange: (density: TrackGridDensity) => void;
  showSubArtistUnderTitle: boolean;
  onToggleSubArtist: (show: boolean) => void;
  onResetGrid: () => void;
  visibleTrackColumns: TrackColumnId[];
  onToggleColumn: (col: TrackColumnId) => void;
}

const DENSITY_OPTIONS: { key: TrackGridDensity; label: string; height: string }[] = [
  { key: 'compact', label: 'Compact', height: '36px' },
  { key: 'normal', label: 'Normal', height: '64px' },
  { key: 'large', label: 'Large', height: '74px' },
  { key: 'extra-large', label: 'XL', height: '84px' },
  { key: 'huge', label: 'Huge', height: '96px' },
  { key: 'massive', label: 'Massive', height: '120px' },
];

export const ColumnConfigModal: React.FC<ColumnConfigModalProps> = ({
  isOpen,
  onClose,
  density,
  onDensityChange,
  showSubArtistUnderTitle,
  onToggleSubArtist,
  onResetGrid,
  visibleTrackColumns,
  onToggleColumn,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const configurableColumns = ALL_COLUMN_IDS.filter((id) => !LOCKED_COLUMN_IDS.includes(id));

  return createPortal(
    <>
      <div className="fixed inset-0 z-[999] bg-transparent" onClick={onClose} />

      <div className="fixed right-8 top-20 w-[340px] sm:w-[360px] prism-modal-surface rounded-2xl p-4 z-[1000] flex flex-col gap-3.5 text-xs animate-in fade-in zoom-in-95 duration-150 text-white">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-2.5">
          <div className="flex items-center gap-2 font-semibold text-sm text-white">
            <SlidersHorizontal
              className="w-4 h-4 shrink-0"
              style={{ color: 'var(--color-stop-1, #6366f1)' }}
            />
            <span>Table Customization</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onResetGrid}
              title="Reset grid defaults"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-400 hover:text-white px-2 py-1 rounded-lg hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reset</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close table customization"
              className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Row Density */}
        <div className="flex flex-col gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Row Density
          </span>
          <div className="grid grid-cols-6 gap-1 rounded-xl bg-white/[0.03] border border-white/[0.06] p-1">
            {DENSITY_OPTIONS.map((d) => {
              const active = density === d.key;
              return (
                <button
                  key={d.key}
                  type="button"
                  onClick={() => onDensityChange(d.key)}
                  className={`py-1.5 px-0.5 rounded-lg text-[10px] transition-all text-center cursor-pointer flex flex-col items-center justify-center gap-0.5 border ${
                    active
                      ? 'text-white font-semibold'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
                  }`}
                  style={
                    active
                      ? {
                          backgroundColor:
                            'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
                          borderColor:
                            'color-mix(in srgb, var(--color-stop-1, #6366f1) 42%, transparent)',
                        }
                      : undefined
                  }
                >
                  <span className="truncate w-full text-center leading-tight">{d.label}</span>
                  <span className="text-[9px] font-mono opacity-75 leading-tight">{d.height}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Artist under Song Title */}
        <div className="flex items-center justify-between py-2.5 border-y border-white/[0.08]">
          <span className="text-xs font-medium text-zinc-200">Artist under Song Title</span>
          <Switch
            size="sm"
            checked={showSubArtistUnderTitle}
            onChange={onToggleSubArtist}
            aria-label="Artist under Song Title"
          />
        </div>

        {/* Visible Columns */}
        <div className="flex flex-col gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Visible Columns
          </span>
          <div className="grid grid-cols-2 gap-1.5">
            {configurableColumns.map((colId) => {
              const isVisible = visibleTrackColumns.includes(colId);
              const label = COLUMN_LABELS[colId];

              return (
                <button
                  key={colId}
                  type="button"
                  onClick={() => onToggleColumn(colId)}
                  aria-pressed={isVisible}
                  className={`flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg text-left text-[11px] transition-colors cursor-pointer border ${
                    isVisible
                      ? 'text-white font-medium'
                      : 'bg-white/[0.03] border-white/[0.06] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06]'
                  }`}
                  style={
                    isVisible
                      ? {
                          backgroundColor:
                            'color-mix(in srgb, var(--color-stop-1, #6366f1) 14%, transparent)',
                          borderColor:
                            'color-mix(in srgb, var(--color-stop-1, #6366f1) 36%, transparent)',
                        }
                      : undefined
                  }
                >
                  <span className="truncate">{label}</span>
                  {isVisible && (
                    <Check
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: 'var(--color-stop-1, #6366f1)' }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </>,
    document.body
  );
};
