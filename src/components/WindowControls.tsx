import React, { useEffect, useState } from 'react';
import { Minus, Square, Copy, X } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Tooltip } from './ui';

const isTauri = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export const WindowControls: React.FC = () => {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;

    let unlisten: (() => void) | undefined;
    let mounted = true;
    const appWindow = getCurrentWindow();

    const syncMaximized = async () => {
      try {
        const maximized = await appWindow.isMaximized();
        if (mounted) setIsMaximized(maximized);
      } catch {
        // Ignore in non-Tauri or unsupported environments
      }
    };

    syncMaximized();

    appWindow
      .onResized(() => {
        syncMaximized();
      })
      .then((fn) => {
        if (mounted) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});

    return () => {
      mounted = false;
      if (unlisten) unlisten();
    };
  }, []);

  const handleMinimize = () => {
    if (!isTauri()) return;
    getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = () => {
    if (!isTauri()) return;
    getCurrentWindow().toggleMaximize().catch(() => {});
  };

  const handleClose = () => {
    if (!isTauri()) return;
    getCurrentWindow().close().catch(() => {});
  };

  return (
    <div className="flex items-center gap-0.5 shrink-0">
      <Tooltip title="Minimize" side="bottom">
        <button
          type="button"
          onClick={handleMinimize}
          aria-label="Minimize window"
          className="w-[34px] h-[28px] rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-default"
        >
          <Minus size={13} strokeWidth={2} />
        </button>
      </Tooltip>

      <Tooltip title={isMaximized ? 'Restore' : 'Maximize'} side="bottom">
        <button
          type="button"
          onClick={handleToggleMaximize}
          aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
          className="w-[34px] h-[28px] rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-default"
        >
          {isMaximized ? (
            <Copy size={11} strokeWidth={2} className="rotate-90" />
          ) : (
            <Square size={11} strokeWidth={2} />
          )}
        </button>
      </Tooltip>

      <Tooltip title="Close" side="bottom">
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close window"
          className="w-[34px] h-[28px] rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-red-500/85 transition-colors cursor-default"
        >
          <X size={13} strokeWidth={2} />
        </button>
      </Tooltip>
    </div>
  );
};
