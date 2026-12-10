import { afterEach, describe, expect, it, vi } from 'vitest';
import { lazyWithReloadAndPreload, loadChunkWithReload } from './lazyWithReload.js';

/** Minimal in-memory stand-in for the sessionStorage methods we use. */
function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    has: (k: string) => map.has(k),
  };
}

/** Let queued microtasks (the async body up to the catch) run. */
const flush = () => Promise.resolve().then(() => Promise.resolve());

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('loadChunkWithReload', () => {
  it('returns the module and clears the guard on success', async () => {
    const storage = fakeStorage({ 'ritmofit:chunk-reloaded': '1' });
    const reload = vi.fn();
    const mod = { default: 'component' };

    const result = await loadChunkWithReload(() => Promise.resolve(mod), storage, reload);

    expect(result).toBe(mod);
    expect(reload).not.toHaveBeenCalled();
    expect(storage.has('ritmofit:chunk-reloaded')).toBe(false);
  });

  it('loads with an inaccessible storage getter and preserves a failed import error', async () => {
    vi.stubGlobal('window', {
      get sessionStorage() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
    const reload = vi.fn();
    const err = new Error('chunk failed');
    await expect(loadChunkWithReload(async () => 'component', undefined, reload)).resolves.toBe(
      'component',
    );
    await expect(loadChunkWithReload(() => Promise.reject(err), undefined, reload)).rejects.toBe(
      err,
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('returns a successful module when guard removal fails', async () => {
    const storage = fakeStorage();
    vi.spyOn(storage, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const reload = vi.fn();
    await expect(loadChunkWithReload(async () => 'component', storage, reload)).resolves.toBe(
      'component',
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it.each(['getItem', 'setItem'] as const)(
    'preserves the import error when %s fails',
    async (method: 'getItem' | 'setItem') => {
      const storage = fakeStorage();
      vi.spyOn(storage, method).mockImplementation(() => {
        throw new Error('blocked');
      });
      const reload = vi.fn();
      const err = new Error('chunk failed');
      await expect(loadChunkWithReload(() => Promise.reject(err), storage, reload)).rejects.toBe(
        err,
      );
      expect(reload).not.toHaveBeenCalled();
    },
  );

  it('reloads once and sets the guard on a stale-chunk failure', async () => {
    const storage = fakeStorage();
    const reload = vi.fn();

    // Hangs (never settles) so Suspense keeps its fallback through the reload.
    let settled = false;
    void loadChunkWithReload(
      () => Promise.reject(new Error('Failed to fetch dynamically imported module')),
      storage,
      reload,
    ).then(() => {
      settled = true;
    });
    await flush();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.has('ritmofit:chunk-reloaded')).toBe(true);
    expect(settled).toBe(false);
  });

  it('rethrows instead of looping when the guard is already set', async () => {
    const storage = fakeStorage({ 'ritmofit:chunk-reloaded': '1' });
    const reload = vi.fn();
    const err = new Error('still failing');

    await expect(loadChunkWithReload(() => Promise.reject(err), storage, reload)).rejects.toBe(err);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('lazyWithReloadAndPreload', () => {
  it('warms a chunk once without re-running a successful factory', async () => {
    const factory = vi.fn(async () => ({ default: () => null }));
    const chunk = lazyWithReloadAndPreload(factory);

    await chunk.preload();
    await chunk.preload();

    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('swallows a failed background preload and leaves a fresh attempt available', async () => {
    const factory = vi
      .fn<() => Promise<{ default: () => null }>>()
      .mockRejectedValueOnce(new Error('stale background chunk'))
      .mockResolvedValueOnce({ default: () => null });
    const chunk = lazyWithReloadAndPreload(factory);

    await expect(chunk.preload()).resolves.toBeUndefined();
    await expect(chunk.preload()).resolves.toBeUndefined();

    expect(factory).toHaveBeenCalledTimes(2);
  });
});
