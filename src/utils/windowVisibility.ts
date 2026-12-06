import { listen } from '@tauri-apps/api/event';

let tauriMinimized = false;
let initialized = false;
const listeners = new Set<(hidden: boolean) => void>();

function notifyAll() {
  const hidden = isAppHidden();
  for (const cb of listeners) {
    cb(hidden);
  }
}

function ensureInitialized() {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  document.addEventListener('visibilitychange', notifyAll);

  if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
    listen<boolean>('window-minimized-changed', (event) => {
      const next = Boolean(event.payload);
      if (tauriMinimized !== next) {
        tauriMinimized = next;
        notifyAll();
      }
    }).catch(() => {});
  }
}

/**
 * Returns true when the main app window is either minimized (via native Tauri window state)
 * or hidden according to the WebView Page Visibility API.
 */
export function isAppHidden(): boolean {
  const docHidden = typeof document !== 'undefined' ? document.hidden : false;
  return docHidden || tauriMinimized;
}

/**
 * Subscribes to combined visibility/minimize changes. Returns an unsubscribe function.
 */
export function subscribeAppVisibility(cb: (hidden: boolean) => void): () => void {
  ensureInitialized();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
