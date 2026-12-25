import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Drawer as BaseDrawer } from '@base-ui/react/drawer';
import { cn } from '../../utils/cn';

const DIALOG_MAX_WIDTH = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
} as const;

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  maxWidth?: keyof typeof DIALOG_MAX_WIDTH;
  className?: string;
  children: ReactNode;
}

export function Dialog({
  open,
  onClose,
  maxWidth = 'md',
  className,
  children,
}: DialogProps) {
  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm transition-opacity duration-150" />
        <BaseDialog.Popup
          className={cn(
            'fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2',
            'rounded-2xl border border-accent/25 bg-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_6%,#141416)]',
            'text-zinc-100 shadow-[0_24px_64px_rgba(0,0,0,0.75)] backdrop-blur-2xl outline-none',
            DIALOG_MAX_WIDTH[maxWidth],
            className,
          )}
        >
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export interface DialogSectionProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
}

export function DialogHeader({ className, ref, ...props }: DialogSectionProps) {
  return (
    <div
      ref={ref}
      className={cn(
        'flex items-center justify-between gap-3 border-b border-white/10 px-5 py-4 text-base font-semibold text-white',
        className,
      )}
      {...props}
    />
  );
}

export function DialogBody({ className, ref, ...props }: DialogSectionProps) {
  return (
    <div
      ref={ref}
      className={cn('px-5 py-4 text-sm text-zinc-200', className)}
      {...props}
    />
  );
}

export function DialogFooter({ className, ref, ...props }: DialogSectionProps) {
  return (
    <div
      ref={ref}
      className={cn(
        'flex items-center justify-end gap-2 border-t border-white/10 px-5 py-3',
        className,
      )}
      {...props}
    />
  );
}

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  side?: 'right' | 'left';
  widthClassName?: string;
  className?: string;
  children: ReactNode;
}

export function Drawer({
  open,
  onClose,
  side = 'right',
  widthClassName = 'w-[340px] max-w-[90vw]',
  className,
  children,
}: DrawerProps) {
  return (
    <BaseDrawer.Root
      open={open}
      swipeDirection={side}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <BaseDrawer.Portal>
        <BaseDrawer.Backdrop className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs transition-opacity duration-150" />
        <BaseDrawer.Viewport
          className={cn(
            'fixed inset-0 z-50 flex',
            side === 'right' ? 'justify-end' : 'justify-start',
          )}
        >
          <BaseDrawer.Popup
            className={cn(
              'h-full border-white/10 bg-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_6%,#141416)]',
              'text-zinc-100 shadow-[0_12px_48px_rgba(0,0,0,0.8)] backdrop-blur-2xl outline-none',
              side === 'right' ? 'border-l' : 'border-r',
              widthClassName,
              className,
            )}
          >
            {children}
          </BaseDrawer.Popup>
        </BaseDrawer.Viewport>
      </BaseDrawer.Portal>
    </BaseDrawer.Root>
  );
}
