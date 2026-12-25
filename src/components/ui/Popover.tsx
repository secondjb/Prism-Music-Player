import type { ReactElement, ReactNode } from 'react';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { cn } from '../../utils/cn';

export const Popover = BasePopover.Root;

export interface PopoverTriggerProps {
  className?: string;
  render?: ReactElement;
  children?: ReactNode;
}

export function PopoverTrigger({
  className,
  render,
  children,
}: PopoverTriggerProps) {
  return (
    <BasePopover.Trigger className={className} render={render}>
      {children}
    </BasePopover.Trigger>
  );
}

export interface PopoverContentProps {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}

export function PopoverContent({
  side = 'bottom',
  align = 'center',
  sideOffset = 6,
  className,
  children,
}: PopoverContentProps) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={8}
        className="z-[85]"
      >
        <BasePopover.Popup
          className={cn(
            'rounded-[14px] border border-accent/25 bg-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_8%,#141416)]',
            'p-3 text-zinc-200 shadow-[0_12px_36px_-4px_rgba(0,0,0,0.75)] backdrop-blur-2xl outline-none',
            className,
          )}
        >
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}
