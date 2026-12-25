import type { ReactElement, ReactNode } from 'react';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';

export interface TooltipProviderProps {
  delay?: number;
  children: ReactNode;
}

export function TooltipProvider({ delay = 300, children }: TooltipProviderProps) {
  return <BaseTooltip.Provider delay={delay}>{children}</BaseTooltip.Provider>;
}

export interface TooltipProps {
  title: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  delay?: number;
  children: ReactElement;
}

export function Tooltip({
  title,
  side = 'top',
  delay,
  children,
}: TooltipProps) {
  if (!title) {
    return children;
  }

  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger delay={delay} render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6} className="z-[110]">
          <BaseTooltip.Popup className="rounded-lg border border-white/12 bg-[#18181b] px-2 py-1 text-[11px] font-medium text-white shadow-[0_8px_24px_rgba(0,0,0,0.6)]">
            {title}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
