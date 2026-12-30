import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface TooltipState {
  text: string;
  anchorCenterX: number;
  left: number;
  top: number;
  placement: 'top' | 'bottom';
  measured: boolean;
}

const HOVER_DELAY_MS = 260;
const EDGE_MARGIN_PX = 12;
const OFFSET_PX = 8;

export const GlobalTooltipHost: React.FC = () => {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const timerRef = useRef<number | null>(null);
  const activeTargetRef = useRef<Element | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const hideTooltip = () => {
      clearTimer();
      activeTargetRef.current = null;
      setTooltip(null);
    };

    const SVG_TITLE_TAGS = new Set([
      'rect',
      'path',
      'circle',
      'ellipse',
      'polygon',
      'polyline',
      'line',
      'text',
      'g',
      'svg',
    ]);

    const promoteSvgTitle = (start: Element | null) => {
      let node: Element | null = start;
      while (node && node !== document.body) {
        if (SVG_TITLE_TAGS.has(node.tagName.toLowerCase())) {
          const titleEl = node.querySelector(':scope > title');
          if (titleEl) {
            const text = (titleEl.textContent || '').trim();
            titleEl.remove();
            if (text && !node.getAttribute('data-prism-tooltip')) {
              node.setAttribute('data-prism-tooltip', text);
            }
          }
        }
        node = node.parentElement;
      }
    };

    const handleMouseOver = (e: MouseEvent) => {
      const rawTarget = e.target as Element | null;
      promoteSvgTitle(rawTarget);

      const target = rawTarget?.closest?.(
        '[title], [data-prism-tooltip]'
      );

      if (!target) {
        hideTooltip();
        return;
      }

      const rawTitle = target.getAttribute('title');
      if (rawTitle !== null) {
        const trimmed = rawTitle.trim();
        target.removeAttribute('title');
        if (trimmed) {
          target.setAttribute('data-prism-tooltip', trimmed);
        } else {
          target.removeAttribute('data-prism-tooltip');
          hideTooltip();
          return;
        }
      }

      const text = target.getAttribute('data-prism-tooltip')?.trim();
      if (!text) {
        hideTooltip();
        return;
      }

      if (activeTargetRef.current === target) {
        return;
      }

      clearTimer();
      activeTargetRef.current = target;

      timerRef.current = window.setTimeout(() => {
        if (!target.isConnected) {
          hideTooltip();
          return;
        }
        const rect = target.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          hideTooltip();
          return;
        }

        const placement: 'top' | 'bottom' = rect.top < 44 ? 'bottom' : 'top';
        const anchorCenterX = rect.left + rect.width / 2;
        const estimatedWidth = Math.min(280, Math.max(60, text.length * 6.5 + 20));
        const left = Math.max(
          EDGE_MARGIN_PX,
          Math.min(anchorCenterX - estimatedWidth / 2, window.innerWidth - estimatedWidth - EDGE_MARGIN_PX)
        );
        const top =
          placement === 'bottom'
            ? rect.bottom + OFFSET_PX
            : rect.top - OFFSET_PX;

        setTooltip({ text, anchorCenterX, left, top, placement, measured: false });
      }, HOVER_DELAY_MS);
    };

    const handleMouseOut = (e: MouseEvent) => {
      const currentTarget = activeTargetRef.current;
      if (!currentTarget) return;
      const related = e.relatedTarget as Node | null;
      if (related && currentTarget.contains(related)) return;
      hideTooltip();
    };

    document.addEventListener('mouseover', handleMouseOver, true);
    document.addEventListener('mouseout', handleMouseOut, true);
    document.addEventListener('pointerdown', hideTooltip, true);
    document.addEventListener('scroll', hideTooltip, true);
    document.addEventListener('keydown', hideTooltip, true);

    return () => {
      clearTimer();
      document.removeEventListener('mouseover', handleMouseOver, true);
      document.removeEventListener('mouseout', handleMouseOut, true);
      document.removeEventListener('pointerdown', hideTooltip, true);
      document.removeEventListener('scroll', hideTooltip, true);
      document.removeEventListener('keydown', hideTooltip, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tooltip || !tooltipRef.current) return;
    const tooltipWidth = tooltipRef.current.getBoundingClientRect().width;
    const clampedLeft = Math.max(
      EDGE_MARGIN_PX,
      Math.min(
        tooltip.anchorCenterX - tooltipWidth / 2,
        window.innerWidth - tooltipWidth - EDGE_MARGIN_PX
      )
    );
    if (!tooltip.measured || Math.abs(clampedLeft - tooltip.left) > 0.5) {
      setTooltip((prev) => (prev ? { ...prev, left: clampedLeft, measured: true } : prev));
    }
  }, [tooltip]);

  if (typeof document === 'undefined' || !tooltip) {
    return null;
  }

  return createPortal(
    <div
      ref={tooltipRef}
      role="tooltip"
      style={{
        left: tooltip.left,
        top: tooltip.top,
        transform: tooltip.placement === 'top' ? 'translateY(-100%)' : 'none',
        visibility: tooltip.measured ? 'visible' : 'hidden',
      }}
      className={`fixed z-[9999] pointer-events-none select-none max-w-[280px] break-words rounded-lg border border-white/[0.1] bg-[#121218]/92 backdrop-blur-xl px-2.5 py-1 text-[11px] font-medium tracking-[0.01em] text-zinc-100 shadow-[0_8px_28px_rgba(0,0,0,0.55)] ${
        tooltip.text.length <= 36 ? 'whitespace-nowrap' : 'text-center'
      }`}
    >
      {tooltip.text}
    </div>,
    document.body
  );
};
