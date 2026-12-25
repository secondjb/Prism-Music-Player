import { useEffect, useRef, type ReactNode } from 'react';
import { Toast as BaseToast } from '@base-ui/react/toast';
import { cn } from '../../utils/cn';

interface PrismToastData {
  action?: ReactNode;
  className?: string;
}

function ToastList() {
  const { toasts } = BaseToast.useToastManager<PrismToastData>();

  return (
    <>
      {toasts.map((toast) => (
        <BaseToast.Root
          key={toast.id}
          toast={toast}
          className={cn(
            'pointer-events-auto flex items-center gap-3 rounded-xl border border-accent/25',
            'bg-[color-mix(in_srgb,var(--color-stop-1,#6366f1)_8%,#141416)] px-4 py-2.5',
            'text-xs font-medium text-zinc-100 shadow-[0_12px_36px_-4px_rgba(0,0,0,0.75)] backdrop-blur-2xl',
            toast.data?.className,
          )}
        >
          <BaseToast.Description className="flex-1">
            {toast.description}
          </BaseToast.Description>
          {toast.data?.action ? (
            <div className="shrink-0">{toast.data.action}</div>
          ) : null}
        </BaseToast.Root>
      ))}
    </>
  );
}

export interface ToastProviderProps {
  children: ReactNode;
}

export function ToastProvider({ children }: ToastProviderProps) {
  return (
    <BaseToast.Provider>
      {children}
      <BaseToast.Portal>
        <BaseToast.Viewport className="pointer-events-none fixed bottom-20 left-1/2 z-[100] flex -translate-x-1/2 flex-col items-center gap-2 outline-none">
          <ToastList />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}

export interface ToastProps {
  open: boolean;
  message: ReactNode;
  autoHideDuration?: number;
  action?: ReactNode;
  onClose: () => void;
  className?: string;
}

export function Toast({
  open,
  message,
  autoHideDuration = 4000,
  action,
  onClose,
  className,
}: ToastProps) {
  const toastManager = BaseToast.useToastManager<PrismToastData>();
  const toastManagerRef = useRef(toastManager);
  toastManagerRef.current = toastManager;
  const toastIdRef = useRef<string | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const manager = toastManagerRef.current;
    if (open) {
      if (!toastIdRef.current) {
        toastIdRef.current = manager.add({
          description: message,
          timeout: autoHideDuration,
          data: { action, className },
          onClose: () => {
            toastIdRef.current = null;
            onCloseRef.current();
          },
        });
      }
    } else if (toastIdRef.current) {
      const id = toastIdRef.current;
      toastIdRef.current = null;
      manager.close(id);
    }
  }, [open, message, autoHideDuration, action, className]);

  useEffect(() => {
    return () => {
      if (toastIdRef.current) {
        toastManagerRef.current.close(toastIdRef.current);
        toastIdRef.current = null;
      }
    };
  }, []);

  return null;
}
