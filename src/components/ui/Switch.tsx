import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { cn } from '../../utils/cn';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  'aria-label'?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function Switch({
  checked,
  onChange,
  disabled,
  'aria-label': ariaLabel,
  size = 'md',
  className,
}: SwitchProps) {
  const isSm = size === 'sm';

  return (
    <BaseSwitch.Root
      checked={checked}
      onCheckedChange={(nextChecked) => onChange(nextChecked)}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cn(
        'relative inline-flex shrink-0 cursor-pointer items-center rounded-full border border-white/15 bg-white/15 transition-colors outline-none',
        'data-[checked]:border-accent/40 data-[checked]:bg-accent',
        'focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[#141416]',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
        isSm ? 'h-4 w-7' : 'h-5 w-9',
        className,
      )}
    >
      <BaseSwitch.Thumb
        className={cn(
          'pointer-events-none block rounded-full bg-white shadow transition-transform',
          isSm
            ? 'h-3 w-3 translate-x-0.5 data-[checked]:translate-x-[14px]'
            : 'h-3.5 w-3.5 translate-x-0.5 data-[checked]:translate-x-[18px]',
        )}
      />
    </BaseSwitch.Root>
  );
}
