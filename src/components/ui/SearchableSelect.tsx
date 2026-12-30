import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { cn } from '../../utils/cn';

export interface SearchableSelectOption {
  value: string;
  label: string;
  count?: number;
}

export interface SearchableSelectProps {
  value?: string;
  onChange?: (val: string) => void;
  multiple?: boolean;
  values?: string[];
  onChangeValues?: (next: string[]) => void;
  options: SearchableSelectOption[];
  placeholder?: string;
  allLabel?: string;
  searchPlaceholder?: string;
  className?: string;
}

export const SearchableSelect: React.FC<SearchableSelectProps> = ({
  value = '',
  onChange,
  multiple = false,
  values = [],
  onChangeValues,
  options,
  placeholder = 'Select...',
  allLabel,
  searchPlaceholder = 'Search...',
  className,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const showSearch = options.length > 8;

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value]
  );

  const selectedSet = useMemo(() => new Set(values), [values]);

  const displayLabel = useMemo(() => {
    if (multiple) {
      if (values.length === 0) return allLabel ?? placeholder;
      const labels = values.map((v) => options.find((opt) => opt.value === v)?.label ?? v);
      if (labels.length === 1) return labels[0];
      if (labels.length === 2) return `${labels[0]}, ${labels[1]}`;
      return `${labels.length} selected`;
    }
    return selectedOption
      ? selectedOption.label
      : value === '' && allLabel
        ? allLabel
        : placeholder;
  }, [multiple, values, options, selectedOption, value, allLabel, placeholder]);

  const isPlaceholderStyle = multiple
    ? values.length === 0 && !allLabel
    : !selectedOption && !allLabel;

  const toggleMultiValue = (val: string) => {
    if (!onChangeValues) return;
    if (selectedSet.has(val)) {
      onChangeValues(values.filter((v) => v !== val));
    } else {
      onChangeValues([...values, val]);
    }
  };

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q));
  }, [options, query]);

  const computePos = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(rect.width, 200);
    const left = Math.min(Math.max(8, rect.left), Math.max(8, vw - width - 8));
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(320, openUp ? spaceAbove : spaceBelow));
    const top = openUp ? Math.max(8, rect.top - Math.min(maxHeight, 320) - 6) : rect.bottom + 6;
    setPosition({ top, left, width, maxHeight });
  };

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }

    computePos();

    if (showSearch) {
      const id = window.requestAnimationFrame(() => searchRef.current?.focus());
      return () => window.cancelAnimationFrame(id);
    }
  }, [open, showSearch]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleResizeOrScroll = () => {
      computePos();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResizeOrScroll);
    window.addEventListener('scroll', handleResizeOrScroll, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResizeOrScroll);
      window.removeEventListener('scroll', handleResizeOrScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cn(
          'bg-white/[0.04] hover:bg-white/[0.07] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-zinc-200 flex items-center justify-between gap-2 transition-colors cursor-pointer min-w-[140px]',
          className
        )}
      >
        <span className={cn('truncate', isPlaceholderStyle && 'text-zinc-400')}>
          {displayLabel}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {multiple && values.length > 0 && onChangeValues && (
            <span
              role="button"
              tabIndex={-1}
              aria-label="Clear selection"
              onClick={(e) => {
                e.stopPropagation();
                onChangeValues([]);
              }}
              className="p-0.5 rounded hover:bg-white/[0.12] text-zinc-400 hover:text-zinc-100 transition-colors cursor-pointer"
            >
              <X className="w-3 h-3" />
            </span>
          )}
          <ChevronDown
            className={cn(
              'w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-150',
              open && 'rotate-180'
            )}
          />
        </span>
      </button>

      {open &&
        position &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-multiselectable={multiple || undefined}
            style={{
              top: position.top,
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight,
            }}
            className="fixed z-50 flex flex-col bg-[#121218]/95 backdrop-blur-xl border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden"
          >
            {showSearch && (
              <div className="p-2 border-b border-white/[0.06] shrink-0">
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 pointer-events-none" />
                  <input
                    ref={searchRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={searchPlaceholder}
                    className="w-full h-7 pl-8 pr-7 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-white/20"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                      className="absolute right-2 text-zinc-500 hover:text-zinc-300 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="p-1 overflow-y-auto custom-scrollbar flex-1">
              {allLabel && !query.trim() && (
                <button
                  type="button"
                  role="option"
                  aria-selected={multiple ? values.length === 0 : value === ''}
                  onClick={() => {
                    if (multiple) {
                      onChangeValues?.([]);
                    } else {
                      onChange?.('');
                      setOpen(false);
                    }
                  }}
                  className={cn(
                    'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer text-left',
                    (multiple ? values.length === 0 : value === '')
                      ? 'bg-white/[0.08] text-zinc-100 font-medium'
                      : 'text-zinc-300 hover:bg-white/[0.05] hover:text-zinc-100'
                  )}
                >
                  <span className="truncate">{allLabel}</span>
                  {(multiple ? values.length === 0 : value === '') && (
                    <Check
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: 'var(--color-stop-1, #a78bfa)' }}
                    />
                  )}
                </button>
              )}

              {filteredOptions.map((opt) => {
                const selected = multiple ? selectedSet.has(opt.value) : opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      if (multiple) {
                        toggleMultiValue(opt.value);
                      } else {
                        onChange?.(opt.value);
                        setOpen(false);
                      }
                    }}
                    className={cn(
                      'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer text-left',
                      selected
                        ? 'bg-white/[0.08] text-zinc-100 font-medium'
                        : 'text-zinc-300 hover:bg-white/[0.05] hover:text-zinc-100'
                    )}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {multiple && (
                        <span
                          className={cn(
                            'w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center shrink-0 transition-colors',
                            selected ? 'border-transparent' : 'border-white/20 bg-white/[0.03]'
                          )}
                          style={
                            selected
                              ? { backgroundColor: 'var(--color-stop-1, #a78bfa)' }
                              : undefined
                          }
                        >
                          {selected && <Check className="w-2.5 h-2.5 text-white stroke-[3]" />}
                        </span>
                      )}
                      <span className="truncate">{opt.label}</span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {opt.count !== undefined && (
                        <span className="text-[11px] text-zinc-500 tabular-nums">{opt.count}</span>
                      )}
                      {!multiple && selected && (
                        <Check
                          className="w-3.5 h-3.5"
                          style={{ color: 'var(--color-stop-1, #a78bfa)' }}
                        />
                      )}
                    </span>
                  </button>
                );
              })}

              {filteredOptions.length === 0 && (
                <div className="px-2.5 py-4 text-center text-xs text-zinc-500">
                  No matches found
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
