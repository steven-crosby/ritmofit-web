/**
 * The Music › Songs row player chunk (RF-172). Dashboard preloads it with the Songs
 * view and renders the loaded component, so a ▶ tap plays inside the tap; its lazy
 * player covers only a tap before the chunk lands. Its own module so a test can hold
 * back one load without holding back the other (RF-199).
 */
export const loadSongRowPreview = () =>
  import('./SongRowPreview.js').then((m) => ({ default: m.SongRowPreview }));

/** A failed preload is tried again after this wait, up to `SONG_ROW_PRELOAD_TRIES` in all. */
export const SONG_ROW_PRELOAD_RETRY_MS = 2000;
export const SONG_ROW_PRELOAD_TRIES = 3;

type SongRowPreviewModule = Awaited<ReturnType<typeof loadSongRowPreview>>;
type SongRowPreviewLoader = () => Promise<SongRowPreviewModule>;

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timeout = globalThis.setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }
    function cancel() {
      globalThis.clearTimeout(timeout);
      done();
    }
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
  });

/**
 * Preload the row player with a bounded budget. A new call gets a new budget;
 * aborting a visit prevents its delayed attempts from running after navigation.
 *
 * Vite emits one chunk URL for this module even when source imports have query
 * suffixes, and Chromium caches a failed module fetch by that emitted URL. Thus
 * retries cover transient failures only when Chromium did not cache the failure.
 * A tap still goes through lazyWithReload, whose guarded reload is the recovery
 * path for a cached rejected URL; background preload must never reload the page.
 */
export async function preloadSongRowPreview(
  signal?: AbortSignal,
  loaders: readonly SongRowPreviewLoader[] = Array.from(
    { length: SONG_ROW_PRELOAD_TRIES },
    () => loadSongRowPreview,
  ),
  retryMs = SONG_ROW_PRELOAD_RETRY_MS,
): Promise<SongRowPreviewModule> {
  let lastError: unknown;
  for (const [index, loader] of loaders.slice(0, SONG_ROW_PRELOAD_TRIES).entries()) {
    if (index > 0) await wait(retryMs, signal);
    if (signal?.aborted) throw lastError;
    try {
      return await loader();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
