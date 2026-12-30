import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '../../utils/cn';

export const INPUT_FOCUS_WITHIN_CLASS =
  'transition-[border-color,box-shadow] duration-200 focus-within:border-accent focus-within:shadow-[0_0_12px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]';

export const INPUT_ACTIVE_GLOW_CLASS =
  'border-accent shadow-[0_0_12px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  startAdornment?: ReactNode;
  endAdornment?: ReactNode;
  error?: boolean;
  fullWidth?: boolean;
  inputClassName?: string;
  ref?: Ref<HTMLInputElement>;
}

export function Input({
  startAdornment,
  endAdornment,
  error = false,
  fullWidth = false,
  className,
  inputClassName,
  ref,
  ...props
}: InputProps) {
  return (
    <div
      className={cn(
        'inline-flex items-center gap-2 rounded-lg border bg-white/5 px-3 text-sm text-white',
        INPUT_FOCUS_WITHIN_CLASS,
        error ? 'border-red-500/70' : 'border-white/15',
        fullWidth && 'w-full',
        className
      )}
    >
      {startAdornment && (
        <span className="inline-flex shrink-0 items-center text-white/60">
          {startAdornment}
        </span>
      )}
      <input
        ref={ref}
        aria-invalid={error || undefined}
        className={cn(
          'prism-input-bare h-9 w-full bg-transparent border-0 p-0 text-sm text-white placeholder:text-white/40 shadow-none ring-0 focus:outline-none focus:ring-0 focus:border-0 disabled:opacity-50',
          inputClassName
        )}
        {...props}
      />
      {endAdornment && (
        <span className="inline-flex shrink-0 items-center text-white/60">
          {endAdornment}
        </span>
      )}
    </div>
  );
}

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  helperText?: string;
  error?: boolean;
  multiline?: boolean;
  rows?: number;
  fullWidth?: boolean;
  ref?: Ref<HTMLInputElement | HTMLTextAreaElement>;
}

export function TextField({
  label,
  helperText,
  error = false,
  multiline = false,
  rows = 3,
  fullWidth = false,
  id,
  className,
  ref,
  ...props
}: TextFieldProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;

  const baseControlClasses = cn(
    'rounded-lg border bg-white/5 px-3 text-sm text-white placeholder:text-white/40 transition-[border-color,box-shadow] duration-200',
    'focus:outline-none focus:border-accent focus:shadow-[0_0_12px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]',
    'disabled:opacity-50',
    error ? 'border-red-500/70' : 'border-white/15',
    fullWidth && 'w-full'
  );

  return (
    <div className={cn('flex flex-col gap-1.5', fullWidth && 'w-full', className)}>
      {label && (
        <label htmlFor={fieldId} className="text-xs font-medium text-white/80">
          {label}
        </label>
      )}
      {multiline ? (
        <textarea
          ref={ref as Ref<HTMLTextAreaElement>}
          id={fieldId}
          rows={rows}
          aria-invalid={error || undefined}
          className={cn(baseControlClasses, 'py-2 resize-y')}
          {...(props as TextareaHTMLAttributes<HTMLTextAreaElement>)}
        />
      ) : (
        <input
          ref={ref as Ref<HTMLInputElement>}
          id={fieldId}
          aria-invalid={error || undefined}
          className={cn(baseControlClasses, 'h-9')}
          {...props}
        />
      )}
      {helperText && (
        <span
          className={cn(
            'text-xs',
            error ? 'text-red-400' : 'text-white/55'
          )}
        >
          {helperText}
        </span>
      )}
    </div>
  );
}
