import type { ReactElement, ReactNode, RefObject } from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { cn } from '../../utils/cn';

const MENU_PAPER_CLASS =
  'min-w-[160px] bg-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_8%,#141416)] border border-accent/25 rounded-[14px] backdrop-blur-2xl shadow-[0_12px_36px_-4px_rgba(0,0,0,0.75)] text-zinc-200 p-1 outline-none';

const MENU_ITEM_CLASS =
  'flex cursor-pointer select-none items-center text-xs rounded-lg px-2.5 py-1.5 my-0.5 gap-2.5 outline-none transition-colors hover:bg-accent/22 hover:text-white data-[highlighted]:bg-accent/22 data-[highlighted]:text-white data-[disabled]:pointer-events-none data-[disabled]:opacity-40';

export const DropdownMenu = BaseMenu.Root;

export interface DropdownMenuTriggerProps {
  className?: string;
  render?: ReactElement;
  children?: ReactNode;
}

export function DropdownMenuTrigger({
  className,
  render,
  children,
}: DropdownMenuTriggerProps) {
  return (
    <BaseMenu.Trigger className={className} render={render}>
      {children}
    </BaseMenu.Trigger>
  );
}

export interface DropdownMenuContentProps {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}

export function DropdownMenuContent({
  side = 'bottom',
  align = 'start',
  sideOffset = 6,
  className,
  children,
}: DropdownMenuContentProps) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={8}
        className="z-[90]"
      >
        <BaseMenu.Popup className={cn(MENU_PAPER_CLASS, className)}>
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export interface DropdownMenuItemProps {
  onClick?: () => void;
  disabled?: boolean;
  closeOnClick?: boolean;
  className?: string;
  children: ReactNode;
}

export function DropdownMenuItem({
  onClick,
  disabled,
  closeOnClick,
  className,
  children,
}: DropdownMenuItemProps) {
  return (
    <BaseMenu.Item
      disabled={disabled}
      closeOnClick={closeOnClick}
      onClick={onClick}
      className={cn(MENU_ITEM_CLASS, className)}
    >
      {children}
    </BaseMenu.Item>
  );
}

export function DropdownMenuSeparator({ className }: { className?: string }) {
  return (
    <BaseMenu.Separator
      className={cn('my-1 h-px bg-white/10', className)}
    />
  );
}

export interface ContextPointMenuProps {
  open: boolean;
  anchorPosition: { top: number; left: number } | null;
  onClose: () => void;
  returnFocusTo?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

export function ContextPointMenu({
  open,
  anchorPosition,
  onClose,
  returnFocusTo,
  className,
  children,
}: ContextPointMenuProps) {
  const virtualAnchor = anchorPosition
    ? {
        getBoundingClientRect: () =>
          DOMRect.fromRect({
            x: anchorPosition.left,
            y: anchorPosition.top,
            width: 0,
            height: 0,
          }),
      }
    : undefined;

  return (
    <BaseMenu.Root
      open={open && anchorPosition !== null}
      modal={true}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <BaseMenu.Portal>
        <BaseMenu.Positioner
          anchor={virtualAnchor}
          side="bottom"
          align="start"
          collisionPadding={8}
          className="z-[95]"
        >
          <BaseMenu.Popup
            finalFocus={returnFocusTo ?? false}
            className={cn(MENU_PAPER_CLASS, className)}
          >
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}
