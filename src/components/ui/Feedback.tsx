import type { ReactNode } from 'react';
import { cn } from '../../utils/cn';

export interface SpinnerProps {
  size?: number;
  className?: string;
}

export function Spinner({ size = 20, className }: SpinnerProps) {
  return (
    <svg
      role="status"
      aria-label="Loading"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={cn('animate-spin text-accent', className)}
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="3"
        className="opacity-25"
      />
      <path
        d="M12 2a10 10 0 0 1 10 10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export interface ProgressBarProps {
  value?: number;
  indeterminate?: boolean;
  className?: string;
}

export function ProgressBar({
  value = 0,
  indeterminate = false,
  className,
}: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, value));

  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : clamped}
      className={cn(
        'relative h-1.5 w-full overflow-hidden rounded-full bg-white/10',
        className
      )}
    >
      <div
        className={cn(
          'h-full rounded-full bg-accent transition-all duration-200',
          indeterminate && 'w-1/3 animate-pulse'
        )}
        style={indeterminate ? undefined : { width: `${clamped}%` }}
      />
    </div>
  );
}

export type AlertSeverity = 'info' | 'warning' | 'error' | 'success';

export interface AlertProps {
  severity?: AlertSeverity;
  children: ReactNode;
  className?: string;
}

const ALERT_STYLES: Record<AlertSeverity, string> = {
  info: 'bg-accent/15 border-accent/35 text-white/90',
  warning: 'bg-amber-500/15 border-amber-500/35 text-amber-200',
  error: 'bg-red-500/15 border-red-500/35 text-red-200',
  success: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200',
};

export function Alert({
  severity = 'info',
  children,
  className,
}: AlertProps) {
  return (
    <div
      role="alert"
      className={cn(
        'rounded-lg border px-3 py-2 text-sm',
        ALERT_STYLES[severity],
        className
      )}
    >
      {children}
    </div>
  );
}

export interface DividerProps {
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}

export function Divider({
  orientation = 'horizontal',
  className,
}: DividerProps) {
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      className={cn(
        'shrink-0 bg-white/10',
        orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
        className
      )}
    />
  );
}
