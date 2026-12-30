import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, ChevronDown, Layers, LayoutGrid, List } from 'lucide-react';
import { cn } from '../../utils/cn';

export type CollectionViewMode = 'grid' | 'list' | 'grouped';

export interface CollectionSortOption {
  value: string;
  label: string;
}

export interface CollectionToolbarProps {
  /** Optional count or summary text shown on the left (e.g., "128 artists"). */
  summary?: React.ReactNode;
  /** Custom left slot overriding or extending the summary badge. */
  leftSlot?: React.ReactNode;
  /** Sort dropdown options. */
  sortOptions?: CollectionSortOption[];
  sortValue?: string;
  sortDirection?: 'asc' | 'desc';
  onSortChange?: (value: string) => void;
  /** View mode toggle (Grid | List | Grouped). */
  viewMode?: CollectionViewMode;
  onViewModeChange?: (mode: CollectionViewMode) => void;
  /** Which view modes to show. Defaults to all three when viewMode is provided. */
  viewModes?: CollectionViewMode[];
  /** Optional right-hand action slot (e.g. "Create Playlist" button). */
  rightAction?: React.ReactNode;
  className?: string;
}

const VIEW_META: Record<CollectionViewMode, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
  grid: { label: 'Grid', icon: LayoutGrid },
  list: { label: 'List', icon: List },
  grouped: { label: 'Grouped', icon: Layers },
};

export const CollectionToolbar: React.FC<CollectionToolbarProps> = ({
  summary,
  leftSlot,
  sortOptions,
  sortValue,
  sortDirection = 'desc',
  onSortChange,
  viewMode,
  onViewModeChange,
  viewModes = ['grid', 'list', 'grouped'],
  rightAction,
  className,
}) => {
  const [sortOpen, setSortOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const activeSort = sortOptions?.find((opt) => opt.value === sortValue) ?? sortOptions?.[0];

  useEffect(() => {
    if (!sortOpen) return;

    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMenuPos({
        top: rect.bottom + 6,
        right: Math.max(8, window.innerWidth - rect.right),
      });
    };

    updatePosition();

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setSortOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSortOpen(false);
    };

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [sortOpen]);

  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3 py-1 mb-3', className)}>
      <div className="flex items-center gap-2.5 min-w-0">
        {leftSlot ?? (
          summary !== undefined && summary !== null ? (
            <span className="text-xs text-zinc-400 tabular-nums truncate">{summary}</span>
          ) : null
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {sortOptions && sortOptions.length > 0 && onSortChange && (
          <>
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setSortOpen((v) => !v)}
              aria-haspopup="listbox"
              aria-expanded={sortOpen}
              title="Click again to reverse order"
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
            >
              {sortDirection === 'asc' ? (
                <ArrowUp className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              ) : (
                <ArrowDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              )}
              <span className="truncate max-w-[140px]">{activeSort?.label ?? 'Sort'}</span>
              <ChevronDown
                className={cn(
                  'w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-150',
                  sortOpen && 'rotate-180'
                )}
              />
            </button>

            {sortOpen &&
              menuPos &&
              typeof document !== 'undefined' &&
              createPortal(
                <div
                  ref={menuRef}
                  role="listbox"
                  style={{ top: menuPos.top, right: menuPos.right }}
                  className="fixed z-50 min-w-[190px] p-1 bg-[#121218]/95 backdrop-blur-xl border border-white/[0.1] rounded-xl shadow-2xl"
                >
                  {sortOptions.map((opt) => {
                    const selected = opt.value === sortValue;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        title={selected ? 'Click again to reverse order' : undefined}
                        onClick={() => {
                          onSortChange(opt.value);
                          setSortOpen(false);
                        }}
                        className={cn(
                          'w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer text-left',
                          selected
                            ? 'bg-white/[0.08] text-zinc-100 font-medium'
                            : 'text-zinc-300 hover:bg-white/[0.05] hover:text-zinc-100'
                        )}
                      >
                        <span className="truncate">{opt.label}</span>
                        {selected && (
                          sortDirection === 'asc' ? (
                            <ArrowUp
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: 'var(--color-stop-1, #a78bfa)' }}
                            />
                          ) : (
                            <ArrowDown
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: 'var(--color-stop-1, #a78bfa)' }}
                            />
                          )
                        )}
                      </button>
                    );
                  })}
                </div>,
                document.body
              )}
          </>
        )}

        {viewMode && onViewModeChange && viewModes.length > 0 && (
          <div
            role="group"
            aria-label="View mode"
            className="inline-flex items-center p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]"
          >
            {viewModes.map((mode) => {
              const { label, icon: Icon } = VIEW_META[mode];
              const active = viewMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onViewModeChange(mode)}
                  aria-label={`${label} view`}
                  aria-pressed={active}
                  title={label}
                  className={cn(
                    'inline-flex items-center justify-center w-7 h-7 rounded-full transition-colors cursor-pointer',
                    active
                      ? 'bg-white/[0.12] text-zinc-100 shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
                  )}
                >
                  <Icon className="w-3.5 h-3.5" />
                </button>
              );
            })}
          </div>
        )}

        {rightAction}
      </div>
    </div>
  );
};
