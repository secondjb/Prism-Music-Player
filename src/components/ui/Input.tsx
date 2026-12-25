import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '../../utils/cn';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  startAdornment?: ReactNode;
  endAdornment?: ReactNode;
  error?: boolean;
  fullWidth?: boolean;
  ref?: Ref<HTMLInputElement>;
}

export function Input({
  startAdornment,
  endAdornment,
  error = false,
  fullWidth = false,
  className,
  ref,
  ...props
}: InputProps) {
  return (
    <div
      className={cn(
        'inline-flex items-center gap-2 rounded-lg border bg-white/5 px-3 text-sm text-white transition-colors',
        'focus-within:border-accent/70 focus-within:ring-1 focus-within:ring-accent/40',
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
        className="h-9 w-full bg-transparent text-sm text-white placeholder:text-white/40 focus:outline-none disabled:opacity-50"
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
    'rounded-lg border bg-white/5 px-3 text-sm text-white placeholder:text-white/40 transition-colors',
    'focus:outline-none focus:border-accent/70 focus:ring-1 focus:ring-accent/40',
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
