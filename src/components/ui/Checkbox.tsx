import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Check, Minus } from 'lucide-react';
import { cn } from '../../utils/cn';

export interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  indeterminate?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function Checkbox({
  checked,
  onChange,
  indeterminate,
  disabled,
  'aria-label': ariaLabel,
  size = 'md',
  className,
}: CheckboxProps) {
  const isSm = size === 'sm';

  return (
    <BaseCheckbox.Root
      checked={checked}
      indeterminate={indeterminate}
      onCheckedChange={(nextChecked) => onChange(nextChecked)}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/25 bg-white/5 text-white transition-colors outline-none',
        'data-[checked]:border-accent data-[checked]:bg-accent',
        'data-[indeterminate]:border-accent data-[indeterminate]:bg-accent',
        'focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[#141416]',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
        isSm ? 'h-4 w-4' : 'h-[18px] w-[18px]',
        className,
      )}
    >
      <BaseCheckbox.Indicator className="flex items-center justify-center">
        {indeterminate ? (
          <Minus className={isSm ? 'h-3 w-3' : 'h-3.5 w-3.5'} strokeWidth={3} />
        ) : (
          <Check className={isSm ? 'h-3 w-3' : 'h-3.5 w-3.5'} strokeWidth={3} />
        )}
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
