import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

// One-shot guard so a genuine (non-stale) chunk failure can't loop the page.
const RELOAD_FLAG = 'ritmofit:chunk-reloaded';

type ReloadStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Run a dynamic-import factory, recovering from the post-deploy "stale shell"
 * crash. `registerType: 'autoUpdate'` keeps the service worker current but does
 * not reload already-open tabs, so a tab still running an older shell will
 * `import()` a chunk hash the new deploy has removed. That request 404s to the
 * SPA HTML fallback and throws `Failed to fetch dynamically imported module`.
 *
 * On the first such failure we reload once into the fresh shell the updated
 * service worker now serves, holding the <Suspense> fallback (via a
 * never-settling promise) until the navigation happens. A sessionStorage guard
 * stops a real, repeatable failure from looping — the second attempt rethrows
 * and falls through to the existing ErrorBoundary.
 *
 * `storage`/`reload` are injectable for unit tests; production uses the real
 * session storage and a full page reload.
 */
export async function loadChunkWithReload<T>(
  factory: () => Promise<T>,
  storage?: ReloadStorage,
  reload: () => void = () => window.location.reload(),
): Promise<T> {
  let mod: T;
  try {
    mod = await factory();
  } catch (err) {
    // Reload only when a persistent guard can be recorded for the next page.
    let shouldReload = false;
    try {
      const guard = storage ?? window.sessionStorage;
      if (!guard.getItem(RELOAD_FLAG)) {
        guard.setItem(RELOAD_FLAG, '1');
        shouldReload = true;
      }
    } catch {
      // Browser privacy settings can block the getter, reads or writes.
    }
    if (!shouldReload) throw err;
    reload();
    // Keep the Suspense fallback visible while the reload navigates away.
    return new Promise<T>(() => {});
  }

  try {
    (storage ?? window.sessionStorage).removeItem(RELOAD_FLAG);
  } catch {
    // Re-arming recovery is optional after a successful import.
  }
  return mod;
}

/**
 * Drop-in replacement for `React.lazy` that survives deploys: see
 * {@link loadChunkWithReload}. Same signature as `lazy`, so existing call sites
 * swap one-for-one.
 */
// Mirrors React.lazy's own signature (which is generic over `ComponentType<any>`)
// so each call site keeps its component's exact prop types through inference.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithReload<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() => loadChunkWithReload(factory));
}

/**
 * A reload-safe lazy component whose chunk can also be warmed speculatively.
 * Preloading deliberately bypasses `loadChunkWithReload`: a background failure
 * must not reload a page the viewer is still using. It is swallowed and clears
 * the cached promise, so an actual render gets a fresh attempt and the normal
 * one-shot stale-chunk recovery.
 */
// Mirrors React.lazy's component inference; see lazyWithReload above.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithReloadAndPreload<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
): { Component: LazyExoticComponent<T>; preload: () => Promise<void> } {
  let pending: Promise<{ default: T }> | null = null;
  const load = () => {
    if (!pending) {
      pending = factory().catch((error: unknown) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };

  return {
    Component: lazy(() => loadChunkWithReload(load)),
    preload: () =>
      load().then(
        () => undefined,
        () => undefined,
      ),
  };
}
