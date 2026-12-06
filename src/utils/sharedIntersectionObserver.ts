const callbacks = new WeakMap<Element, () => void>();
let sharedObserver: IntersectionObserver | null = null;

function getSharedObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cb = callbacks.get(entry.target);
          if (cb) {
            callbacks.delete(entry.target);
            sharedObserver?.unobserve(entry.target);
            cb();
          }
        }
      },
      { rootMargin: '250px' }
    );
  }
  return sharedObserver;
}

/**
 * Observes `el` with a shared IntersectionObserver and invokes `onVisible` once
 * when it enters the viewport (with 250px preload margin).
 */
export function observeVisibility(el: Element, onVisible: () => void): () => void {
  const observer = getSharedObserver();
  if (!observer) {
    onVisible();
    return () => {};
  }

  callbacks.set(el, onVisible);
  observer.observe(el);

  return () => {
    callbacks.delete(el);
    observer.unobserve(el);
  };
}

export function _resetSharedObserverForTests(): void {
  sharedObserver?.disconnect();
  sharedObserver = null;
}
