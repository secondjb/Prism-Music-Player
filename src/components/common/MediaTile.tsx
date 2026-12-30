import React from 'react';
import { Disc3, Play } from 'lucide-react';
import { cn } from '../../utils/cn';

export interface MediaTileProps {
  title: string;
  subtitle?: string;
  meta?: string;
  imageUrl?: string | null;
  shape?: 'square' | 'circle';
  fallbackIcon?: React.ReactNode;
  badge?: React.ReactNode;
  onClick?: () => void;
  onPlay?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
  className?: string;
}

export const MediaTile: React.FC<MediaTileProps> = React.memo(({
  title,
  subtitle,
  meta,
  imageUrl,
  shape = 'square',
  fallbackIcon,
  badge,
  onClick,
  onPlay,
  onContextMenu,
  className,
}) => {
  const isCircle = shape === 'circle';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.();
        }
      }}
      className={cn(
        'group flex flex-col p-2.5 rounded-2xl transition-colors duration-150 hover:bg-white/[0.05] cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25',
        className
      )}
    >
      <div className="relative aspect-square w-full">
        <div
          className={cn(
            'relative w-full h-full overflow-hidden ring-1 ring-white/[0.09] bg-white/[0.03] shadow-[0_8px_24px_rgba(0,0,0,0.28)]',
            isCircle ? 'rounded-full' : 'rounded-xl'
          )}
        >
          {imageUrl ? (
            <img
              src={imageUrl}
              alt={title}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-zinc-500 bg-white/[0.02]">
              {fallbackIcon ?? <Disc3 className="w-10 h-10 opacity-40" />}
            </div>
          )}

          {badge && (
            <div className="absolute top-2 left-2 z-10 pointer-events-none">
              {badge}
            </div>
          )}
        </div>

        {onPlay && (
          <button
            type="button"
            aria-label={`Play ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onPlay(e);
            }}
            className={cn(
              'absolute z-20 w-10 h-10 rounded-full flex items-center justify-center text-white shadow-xl cursor-pointer',
              'opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 focus-visible:opacity-100 focus-visible:translate-y-0',
              'transition-all duration-200 ease-out hover:scale-105 active:scale-95',
              isCircle ? 'bottom-1.5 right-1.5' : 'bottom-2 right-2'
            )}
            style={{ background: 'var(--color-stop-1, #7c3aed)' }}
          >
            <Play className="w-4 h-4 fill-current translate-x-[1px]" />
          </button>
        )}
      </div>

      <div className={cn('min-w-0', isCircle && 'text-center')}>
        <div className="text-[13px] font-semibold text-zinc-100 truncate mt-2.5">
          {title}
        </div>
        {subtitle && (
          <div className="text-xs text-zinc-400 truncate mt-0.5">
            {subtitle}
          </div>
        )}
        {meta && (
          <div className="text-[11px] text-zinc-500 tabular-nums truncate mt-0.5">
            {meta}
          </div>
        )}
      </div>
    </div>
  );
});
