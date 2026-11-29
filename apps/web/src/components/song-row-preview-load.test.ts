import { describe, expect, it, vi } from 'vitest';
import { preloadSongRowPreview, SONG_ROW_PRELOAD_TRIES } from './song-row-preview-load.js';

const moduleResult = { default: (() => null) as never };

describe('preloadSongRowPreview', () => {
  it('uses the next loader after a failed dynamic import', async () => {
    const cachedFailure = new Error('Failed to fetch dynamically imported module');
    const loaders = [
      vi.fn().mockRejectedValue(cachedFailure),
      vi.fn().mockResolvedValue(moduleResult),
      vi.fn(),
    ];

    await expect(preloadSongRowPreview(undefined, loaders, 0)).resolves.toBe(moduleResult);
    expect(loaders.map((loader) => loader.mock.calls.length)).toEqual([1, 1, 0]);
  });

  it('gives every new preload call a full retry budget', async () => {
    const loaders = Array.from({ length: SONG_ROW_PRELOAD_TRIES }, () =>
      vi.fn().mockRejectedValue(new Error('cached failure')),
    );

    await expect(preloadSongRowPreview(undefined, loaders, 0)).rejects.toThrow('cached failure');
    await expect(preloadSongRowPreview(undefined, loaders, 0)).rejects.toThrow('cached failure');
    expect(loaders.map((loader) => loader.mock.calls.length)).toEqual([2, 2, 2]);
  });

  it('does not retry after the visit is cancelled before the deadline', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const loaders = [
      vi.fn().mockRejectedValue(new Error('transient failure')),
      vi.fn().mockResolvedValue(moduleResult),
    ];

    const preload = preloadSongRowPreview(controller.signal, loaders, 2_000);
    await vi.waitFor(() => expect(loaders[0]).toHaveBeenCalledOnce());
    controller.abort();
    await expect(preload).rejects.toThrow('transient failure');
    await vi.runAllTimersAsync();
    expect(loaders[1]).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
