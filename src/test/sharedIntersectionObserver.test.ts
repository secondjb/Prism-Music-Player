import { describe, it, expect, vi, beforeEach } from 'vitest';
import { observeVisibility, _resetSharedObserverForTests } from '../utils/sharedIntersectionObserver';

describe('sharedIntersectionObserver', () => {
  let instances: Array<{
    observe: ReturnType<typeof vi.fn>;
    unobserve: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    callback: IntersectionObserverCallback;
  }> = [];

  beforeEach(() => {
    instances = [];
    _resetSharedObserverForTests();
    vi.stubGlobal(
      'IntersectionObserver',
      class MockIntersectionObserver {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
        callback: IntersectionObserverCallback;
        constructor(cb: IntersectionObserverCallback) {
          this.callback = cb;
          instances.push(this);
        }
      }
    );
  });

  it('reuses a single IntersectionObserver instance across multiple elements and unobserves after intersection', () => {
    const el1 = { id: 'el1' } as unknown as Element;
    const el2 = { id: 'el2' } as unknown as Element;
    const cb1 = vi.fn();
    const cb2 = vi.fn();

    const unsub1 = observeVisibility(el1, cb1);
    const unsub2 = observeVisibility(el2, cb2);

    expect(instances.length).toBe(1);
    expect(instances[0].observe).toHaveBeenCalledTimes(2);

    instances[0].callback(
      [{ target: el1, isIntersecting: true } as IntersectionObserverEntry],
      instances[0] as unknown as IntersectionObserver
    );

    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb2).not.toHaveBeenCalled();
    expect(instances[0].unobserve).toHaveBeenCalledWith(el1);

    unsub1();
    unsub2();
    expect(instances[0].unobserve).toHaveBeenCalledWith(el2);
  });
});
