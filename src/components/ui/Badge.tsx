import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../utils/cn';

export interface BadgeProps {
  count?: number | string;
  max?: number;
  dot?: boolean;
  invisible?: boolean;
  children: ReactNode;
  className?: string;
}

export function Badge({
  count,
  max = 99,
  dot = false,
  invisible = false,
  children,
  className,
}: BadgeProps) {
  const shouldHide =
    invisible || (!dot && (count === undefined || count === 0 || count === ''));
  const displayCount =
    typeof count === 'number' && count > max ? `${max}+` : count;

  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      {children}
      {!shouldHide &&
        (dot ? (
          <span
            data-badge-dot="true"
            className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent ring-2 ring-black/60"
          />
        ) : (
          <span className="absolute top-0 -right-1 translate-x-1/2 -translate-y-1/2 inline-flex min-w-4 h-4 px-1 items-center justify-center rounded-full bg-accent text-[10px] font-semibold leading-none text-white">
            {displayCount}
          </span>
        ))}
    </span>
  );
}

export type ChipVariant = 'default' | 'accent' | 'outline' | 'success' | 'danger';
export type ChipSize = 'xs' | 'sm';

export interface ChipProps {
  label: ReactNode;
  variant?: ChipVariant;
  size?: ChipSize;
  icon?: ReactNode;
  onDelete?: () => void;
  onClick?: () => void;
  className?: string;
}

const CHIP_VARIANTS: Record<ChipVariant, string> = {
  default: 'bg-white/10 text-white/90 border border-white/10',
  accent: 'bg-accent/20 text-accent border border-accent/35',
  outline: 'bg-transparent text-white/85 border border-white/20',
  success: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30',
  danger: 'bg-red-500/15 text-red-300 border border-red-500/30',
};

const CHIP_SIZES: Record<ChipSize, string> = {
  xs: 'h-5 px-2 text-[11px] gap-1',
  sm: 'h-6 px-2.5 text-xs gap-1.5',
};

export function Chip({
  label,
  variant = 'default',
  size = 'sm',
  icon,
  onDelete,
  onClick,
  className,
}: ChipProps) {
  const isInteractive = Boolean(onClick);

  return (
    <span
      role={isInteractive ? 'button' : undefined}
      tabIndex={isInteractive ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        isInteractive
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
      className={cn(
        'inline-flex items-center rounded-full font-medium whitespace-nowrap select-none transition-colors',
        isInteractive && 'cursor-pointer hover:brightness-110',
        CHIP_VARIANTS[variant],
        CHIP_SIZES[size],
        className
      )}
    >
      {icon && <span className="inline-flex shrink-0 items-center">{icon}</span>}
      <span>{label}</span>
      {onDelete && (
        <button
          type="button"
          aria-label="Remove"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full hover:bg-white/20 transition-colors cursor-pointer"
        >
          <X className="h-2.5 w-2.5" />
        </button>
      )}
    </span>
  );
}
