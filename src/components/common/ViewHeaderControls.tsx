import React, { useState } from 'react';
import {
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  LayoutGrid,
  List,
} from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
} from '../ui';

export interface SortOption<T extends string = string> {
  id: T;
  label: string;
  defaultDir: 'asc' | 'desc';
}

export interface ViewHeaderControlsProps<T extends string = string> {
  sortOptions: readonly SortOption<T>[] | SortOption<T>[];
  sortKey: T;
  sortDir: 'asc' | 'desc';
  onSortChange: (key: T, dir: 'asc' | 'desc') => void;
  viewMode: 'grid' | 'list';
  onViewModeChange: (mode: 'grid' | 'list') => void;
  title?: string;
  countLabel?: string;
}

export const ViewHeaderControls = <T extends string>({
  sortOptions,
  sortKey,
  sortDir,
  onSortChange,
  viewMode,
  onViewModeChange,
  title,
  countLabel,
}: ViewHeaderControlsProps<T>) => {
  const [menuOpen, setMenuOpen] = useState(false);

  const currentOption = sortOptions.find((o) => o.id === sortKey) || sortOptions[0];

  const handleToggleDir = (e: React.MouseEvent) => {
    e.stopPropagation();
    onSortChange(sortKey, sortDir === 'asc' ? 'desc' : 'asc');
  };

  const handleSelectOption = (opt: SortOption<T>) => {
    if (opt.id === sortKey) {
      onSortChange(opt.id, sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      onSortChange(opt.id, opt.defaultDir);
    }
    setMenuOpen(false);
  };

  return (
    <div className="flex items-center justify-between flex-wrap gap-3 mb-5">
      {/* Title & Count */}
      <div className="flex items-baseline gap-3">
        {title && (
          <h2 className="text-xl font-bold text-white tracking-[-0.01em]">
            {title}
          </h2>
        )}
        {countLabel && (
          <span className="text-xs text-zinc-400 font-semibold">
            {countLabel}
          </span>
        )}
      </div>

      {/* Sort Menu & View Mode Toggle */}
      <div className="flex items-center gap-3">
        {/* Sort Menu Button */}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger
            render={
              <Button
                size="sm"
                className="rounded-xl px-3 py-1.5 text-xs font-semibold gap-1.5 border"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 15%, transparent)',
                  color: 'var(--color-stop-1, #6366f1)',
                  borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
                }}
              />
            }
          >
            <ArrowUpDown size={14} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
            <span>{currentOption?.label}</span>
            <span className="flex items-center gap-1 ml-0.5">
              <span
                role="button"
                tabIndex={-1}
                onClick={handleToggleDir}
                className="flex items-center cursor-pointer"
                aria-label="Toggle sort direction"
              >
                {sortDir === 'desc' ? (
                  <ArrowDown size={14} strokeWidth={2.5} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                ) : (
                  <ArrowUp size={14} strokeWidth={2.5} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                )}
              </span>
              <ChevronDown
                size={14}
                style={{
                  color: 'var(--color-stop-1, #6366f1)',
                  transform: menuOpen ? 'rotate(180deg)' : 'none',
                  transition: 'transform 0.2s',
                }}
              />
            </span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[160px] p-1">
            <div className="block px-3 py-1 font-bold text-zinc-400 text-[10px] uppercase tracking-wider">
              Sort options
            </div>

            {sortOptions.map((opt) => {
              const isActive = sortKey === opt.id;
              return (
                <DropdownMenuItem
                  key={opt.id}
                  onClick={() => handleSelectOption(opt)}
                  className={
                    isActive
                      ? 'flex justify-between bg-accent/15 text-accent font-semibold'
                      : 'flex justify-between text-white font-normal'
                  }
                >
                  <span>{opt.label}</span>
                  {isActive &&
                    (sortDir === 'desc' ? (
                      <ArrowDown size={14} strokeWidth={2.5} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    ) : (
                      <ArrowUp size={14} strokeWidth={2.5} style={{ color: 'var(--color-stop-1, #6366f1)' }} />
                    ))}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* View Mode Toggle (Grid / List) */}
        <ToggleGroup
          value={viewMode}
          onValueChange={(val) => {
            if (val === 'grid' || val === 'list') onViewModeChange(val);
          }}
          size="sm"
          className="bg-white/5 border border-white/10 rounded-xl p-0.5 gap-0.5"
        >
          <Tooltip title="Grid View">
            <ToggleGroupItem
              value="grid"
              aria-label="Grid view"
              className="rounded-lg p-1.5"
            >
              <LayoutGrid size={16} />
            </ToggleGroupItem>
          </Tooltip>
          <Tooltip title="List View">
            <ToggleGroupItem
              value="list"
              aria-label="List view"
              className="rounded-lg p-1.5"
            >
              <List size={16} />
            </ToggleGroupItem>
          </Tooltip>
        </ToggleGroup>
      </div>
    </div>
  );
};
