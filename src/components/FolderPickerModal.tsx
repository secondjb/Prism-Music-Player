import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, FolderPlus, FolderMinus, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, IconButton, Input } from './ui';

export interface FolderPickerModalProps {
  open: boolean;
  mode: 'include' | 'exclude';
  onClose: () => void;
  onSelectPath: (path: string) => Promise<void> | void;
}

export const FolderPickerModal: React.FC<FolderPickerModalProps> = ({
  open,
  mode,
  onClose,
  onSelectPath,
}) => {
  const [pathInput, setPathInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setPathInput('');
      setError(null);
      setIsBusy(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const isExclude = mode === 'exclude';
  const title = isExclude ? 'Exclude Folder' : 'Add Music Folder';
  const actionLabel = isExclude ? 'Exclude Folder' : 'Add Folder';

  const handleBrowseSystem = async () => {
    setError(null);
    try {
      const cleaned = pathInput.trim().replace(/^["']|["']$/g, '');
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title,
        defaultPath: cleaned || undefined,
      });
      if (!selected) return;
      const chosen = typeof selected === 'string' ? selected : selected[0];
      if (!chosen) return;

      setIsBusy(true);
      await onSelectPath(chosen);
      onClose();
    } catch (e: any) {
      console.warn('System folder picker error:', e);
      setError(typeof e === 'string' ? e : e?.message || 'Could not open Windows folder picker.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSubmitPath = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = pathInput.trim().replace(/^["']|["']$/g, '').trim();
    if (!cleaned) {
      setError('Enter a folder path or browse with Windows Explorer.');
      return;
    }

    setError(null);
    setIsBusy(true);
    try {
      let validatedPath = cleaned;
      if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
        validatedPath = await invoke<string>('validate_directory_path', { path: cleaned });
      }
      await onSelectPath(validatedPath);
      onClose();
    } catch (err: any) {
      setError(typeof err === 'string' ? err : err?.message || 'Folder could not be opened.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md">
      <DialogHeader>
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 18%, transparent)',
              borderColor: 'color-mix(in srgb, var(--color-stop-1, #6366f1) 35%, transparent)',
              color: 'var(--color-stop-1, #6366f1)',
            }}
          >
            {isExclude ? <FolderMinus className="w-4 h-4" /> : <FolderPlus className="w-4 h-4" />}
          </div>
          <span className="truncate font-display">{title}</span>
        </div>
        <IconButton size="sm" variant="ghost" onClick={onClose} aria-label="Close">
          <X className="w-4 h-4" />
        </IconButton>
      </DialogHeader>

      <form onSubmit={handleSubmitPath}>
        <DialogBody className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="prism-folder-path-input" className="text-xs font-medium text-zinc-300">
              Folder path
            </label>
            <div className="flex items-center gap-2">
              <Input
                ref={inputRef}
                id="prism-folder-path-input"
                type="text"
                fullWidth
                error={Boolean(error)}
                disabled={isBusy}
                placeholder="Paste or type a path (e.g. D:\Music)"
                value={pathInput}
                onChange={(e) => {
                  setPathInput(e.target.value);
                  if (error) setError(null);
                }}
                inputClassName="font-mono text-xs"
              />
              <Button
                type="button"
                variant="secondary"
                disabled={isBusy}
                onClick={handleBrowseSystem}
                className="shrink-0 gap-1.5 whitespace-nowrap"
                title="Open the Windows system folder picker"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>Browse...</span>
              </Button>
            </div>
            {error ? (
              <p className="text-xs text-rose-400">{error}</p>
            ) : (
              <p className="text-[11px] text-zinc-400">
                Paste a path directly (quotes from &ldquo;Copy as path&rdquo; are trimmed automatically) or click Browse to use the Windows folder picker.
              </p>
            )}
          </div>
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={isBusy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={isBusy || !pathInput.trim()}>
            {isBusy ? 'Adding...' : actionLabel}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
};
