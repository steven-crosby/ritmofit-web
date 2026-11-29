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

// Chromium caches a rejected import() promise by module URL. Each retry therefore
// needs its own URL rather than calling loadSongRowPreview again. Static specifiers
// also let Vite include every retry chunk in the production build.
const songRowPreviewLoaders: readonly SongRowPreviewLoader[] = [
  loadSongRowPreview,
  () =>
    import('./SongRowPreview.js?retry=1').then((m) => ({ default: m.SongRowPreview })),
  () =>
    import('./SongRowPreview.js?retry=2').then((m) => ({ default: m.SongRowPreview })),
];

const wait = (ms: number) => new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms));

/**
 * Preload the row player, using a fresh module URL after each failed import.
 * A new call gets a new retry budget, which lets leaving and re-entering Songs
 * recover after an earlier preload exhausted all of its attempts.
 */
export async function preloadSongRowPreview(
  loaders: readonly SongRowPreviewLoader[] = songRowPreviewLoaders,
  retryMs = SONG_ROW_PRELOAD_RETRY_MS,
): Promise<SongRowPreviewModule> {
  let lastError: unknown;
  for (const [index, loader] of loaders.slice(0, SONG_ROW_PRELOAD_TRIES).entries()) {
    if (index > 0) await wait(retryMs);
    try {
      return await loader();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
