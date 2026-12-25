import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '../../utils/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
export type ButtonSize = 'xs' | 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  startIcon?: ReactNode;
  endIcon?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-white hover:bg-accent/90 border border-transparent',
  secondary: 'bg-white/10 text-white hover:bg-white/15 border border-white/10',
  ghost: 'bg-transparent text-white/80 hover:text-white hover:bg-white/10 border border-transparent',
  danger: 'bg-red-500/90 text-white hover:bg-red-500 border border-transparent',
  outline: 'bg-transparent text-white/90 border border-white/20 hover:border-accent/60 hover:text-accent',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: 'h-6 px-2 text-xs gap-1 rounded-md',
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-lg',
  md: 'h-9 px-4 text-sm gap-2 rounded-lg',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  startIcon,
  endIcon,
  type = 'button',
  className,
  children,
  ref,
  ...props
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex items-center justify-center font-medium transition-colors select-none cursor-pointer',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
        'disabled:opacity-50 disabled:pointer-events-none',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className
      )}
      {...props}
    >
      {startIcon && <span className="inline-flex shrink-0 items-center">{startIcon}</span>}
      {children}
      {endIcon && <span className="inline-flex shrink-0 items-center">{endIcon}</span>}
    </button>
  );
}

export type IconButtonVariant = 'ghost' | 'subtle' | 'accent';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: ButtonSize;
  active?: boolean;
  variant?: IconButtonVariant;
  ref?: Ref<HTMLButtonElement>;
}

const ICON_BUTTON_VARIANTS: Record<IconButtonVariant, string> = {
  ghost: 'bg-transparent text-white/75 hover:text-white hover:bg-white/10',
  subtle: 'bg-white/8 text-white/85 hover:bg-white/15 hover:text-white',
  accent: 'bg-accent/15 text-accent hover:bg-accent/25 border border-accent/30',
};

const ICON_BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: 'h-6 w-6 rounded-md',
  sm: 'h-8 w-8 rounded-lg',
  md: 'h-9 w-9 rounded-lg',
};

export function IconButton({
  size = 'md',
  active,
  variant = 'ghost',
  type = 'button',
  className,
  ref,
  ...props
}: IconButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      data-active={active ? 'true' : undefined}
      className={cn(
        'inline-flex items-center justify-center shrink-0 transition-colors select-none cursor-pointer',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
        'disabled:opacity-50 disabled:pointer-events-none',
        'data-[active=true]:text-accent data-[active=true]:bg-accent/15',
        ICON_BUTTON_VARIANTS[variant],
        ICON_BUTTON_SIZES[size],
        className
      )}
      {...props}
    />
  );
}
