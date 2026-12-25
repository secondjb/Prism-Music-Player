import { createContext, useContext, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import { cn } from '../../utils/cn';

export type ToggleGroupSize = 'xs' | 'sm' | 'md';

const ToggleGroupSizeContext = createContext<ToggleGroupSize>('sm');

const TOGGLE_ITEM_SIZES: Record<ToggleGroupSize, string> = {
  xs: 'px-2 py-0.5 text-[11px]',
  sm: 'px-2.5 py-1 text-xs',
  md: 'px-3 py-1.5 text-sm',
};

export interface ToggleGroupProps {
  value: string | string[];
  onValueChange: (val: any) => void;
  exclusive?: boolean;
  size?: ToggleGroupSize;
  className?: string;
  children: ReactNode;
  'aria-label'?: string;
}

export function ToggleGroup({
  value,
  onValueChange,
  exclusive = true,
  size = 'sm',
  className,
  children,
  'aria-label': ariaLabel,
}: ToggleGroupProps) {
  const arrayValue = Array.isArray(value)
    ? value
    : value
      ? [value]
      : [];

  return (
    <ToggleGroupSizeContext.Provider value={size}>
      <BaseToggleGroup
        multiple={!exclusive}
        value={arrayValue}
        aria-label={ariaLabel}
        data-size={size}
        onValueChange={(nextValue: string[]) => {
          if (exclusive) {
            if (nextValue.length === 0) return;
            onValueChange(nextValue[nextValue.length - 1]);
          } else {
            onValueChange(nextValue);
          }
        }}
        className={cn(
          'inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-white/5 p-0.5',
          className
        )}
      >
        {children}
      </BaseToggleGroup>
    </ToggleGroupSizeContext.Provider>
  );
}

export interface ToggleGroupItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  value: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export function ToggleGroupItem({
  value,
  disabled,
  className,
  children,
  ref,
  ...props
}: ToggleGroupItemProps) {
  const size = useContext(ToggleGroupSizeContext);

  return (
    <BaseToggle
      ref={ref}
      value={value}
      disabled={disabled}
      className={cn(
        'inline-flex items-center justify-center rounded-md border border-transparent font-medium text-white/75 transition-colors select-none cursor-pointer',
        TOGGLE_ITEM_SIZES[size],
        'hover:text-white hover:bg-white/10',
        'data-[pressed]:bg-accent/20 data-[pressed]:text-accent data-[pressed]:border-accent/30',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
        'disabled:opacity-50 disabled:pointer-events-none',
        className
      )}
      {...props}
    >
      {children}
    </BaseToggle>
  );
}
