// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClassTrack, ImportClassTracks, Provider, TrackSearchResult } from '@ritmofit/shared';
import { createOrderedImport, restoreOrderedImport, runOrderedImport } from './ordered-import.js';
import * as api from './api.js';
vi.mock('./api.js', async (original) => ({
  ...(await original<typeof import('./api.js')>()),
  getRunPayload: vi.fn(),
  importTrack: vi.fn(),
  importClassTracks: vi.fn(),
  listClassTracks: vi.fn(),
}));
const candidate = (title: string): TrackSearchResult => ({
  provider: 'apple_music',
  providerTrackId: title,
  providerUri: null,
  title,
  artist: 'QA',
  albumArtUrl: null,
  durationMs: 60000,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
let rows: ClassTrack[];
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  rows = [];
  vi.mocked(api.listClassTracks).mockImplementation(async () => [...rows]);
  vi.mocked(api.importTrack).mockImplementation(
    async (_provider: Provider, id: string) =>
      ({ id: `library-${id}` }) as Awaited<ReturnType<typeof api.importTrack>>,
  );
  vi.mocked(api.importClassTracks).mockImplementation(
    async (_classId: string, body: ImportClassTracks) => {
      for (const p of body.placements)
        if (!rows.some((r) => r.id === p.id))
          rows.push({ ...p, position: 0, updatedAt: 1 } as ClassTrack);
      rows = body.orderedIds.map((id, position) => ({
        ...rows.find((r) => r.id === id)!,
        position,
      }));
      return rows;
    },
  );
});

const OPTIONS = { expectedUserId: 'user-a' };

/** The import saved under this key, or a new one that saves itself there. */
const savedImport = (candidates: TrackSearchResult[], storageKey: string) =>
  restoreOrderedImport(storageKey) ?? { ...createOrderedImport(candidates), storageKey };

describe('ordered import orchestration', () => {
  it('waits for out-of-order resolutions and retains repeated occurrences', async () => {
    const slow = deferred<Awaited<ReturnType<typeof api.importTrack>>>();
    vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) =>
      id === 'A'
        ? slow.promise
        : ({ id: 'library-B' } as Awaited<ReturnType<typeof api.importTrack>>),
    );
    const session = createOrderedImport([candidate('A'), candidate('B'), candidate('A')]);
    const pending = runOrderedImport('class', session, OPTIONS);
    await vi.waitFor(() => expect(api.importTrack).toHaveBeenCalledTimes(2));
    expect(api.importClassTracks).not.toHaveBeenCalled();
    slow.resolve({ id: 'library-A' } as Awaited<ReturnType<typeof api.importTrack>>);
    expect((await pending).error).toBeNull();
    expect(rows.map((r) => r.trackId)).toEqual(['library-A', 'library-B', 'library-A']);
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
  });
  it('preserves a ten-song playlist across all resolver batches', async () => {
    const titles = Array.from({ length: 10 }, (_value, i) => `Song ${i + 1}`);
    const requests = new Map(
      titles.map((title) => [title, deferred<Awaited<ReturnType<typeof api.importTrack>>>()]),
    );
    vi.mocked(api.importTrack).mockImplementation(
      async (_provider: Provider, id: string) => requests.get(id)!.promise,
    );
    const session = createOrderedImport(titles.map(candidate));
    const importing = runOrderedImport('class', session, OPTIONS);
    for (const batch of [titles.slice(0, 4), titles.slice(4, 8), titles.slice(8)]) {
      await vi.waitFor(() =>
        expect(api.importTrack).toHaveBeenCalledWith(
          'apple_music',
          batch[batch.length - 1],
          'user-a',
        ),
      );
      expect(api.importClassTracks).not.toHaveBeenCalled();
      for (const title of [...batch].reverse())
        requests
          .get(title)!
          .resolve({ id: `library-${title}` } as Awaited<ReturnType<typeof api.importTrack>>);
    }
    expect((await importing).error).toBeNull();
    expect(rows.map((r) => r.trackId)).toEqual(titles.map((title) => `library-${title}`));
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
  });

  it('does not submit a placement after the importing account changes during provider resolution', async () => {
    const track = deferred<Awaited<ReturnType<typeof api.importTrack>>>();
    vi.mocked(api.importTrack).mockReturnValueOnce(track.promise);
    const session = createOrderedImport([candidate('A')]);
    let accountIsCurrent = true;
    const attempt = runOrderedImport('class', session, {
      expectedUserId: 'user-a',
      isAccountCurrent: () => accountIsCurrent,
    });
    await vi.waitFor(() => expect(api.importTrack).toHaveBeenCalledOnce());
    accountIsCurrent = false;
    track.resolve({ id: 'library-A' } as Awaited<ReturnType<typeof api.importTrack>>);
    expect((await attempt).error).toMatch(/active account changed/);
    expect(api.importClassTracks).not.toHaveBeenCalled();

    accountIsCurrent = true;
    expect(
      (
        await runOrderedImport('class', session, {
          expectedUserId: 'user-a',
          isAccountCurrent: () => accountIsCurrent,
        })
      ).error,
    ).toBeNull();
    expect(api.importTrack).toHaveBeenCalledOnce();
    expect(api.importClassTracks).toHaveBeenCalledOnce();
  });

  it('reports a 429 and commits the resolved song when the unresolved song is placed elsewhere', async () => {
    vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
      if (id === 'B') {
        rows = [{ id: 'editor-placement', trackId: 'editor-track', position: 0 } as ClassTrack];
        throw new api.ApiError('Wait', 'RATE_LIMITED', 429);
      }
      return { id: 'library-C' } as Awaited<ReturnType<typeof api.importTrack>>;
    });
    vi.mocked(api.getRunPayload).mockResolvedValue({
      tracks: [
        {
          classTrackId: 'editor-placement',
          track: { id: 'editor-track' },
          providerRefs: [{ provider: 'apple_music', providerTrackId: 'B' }],
        },
      ],
    } as Awaited<ReturnType<typeof api.getRunPayload>>);
    const session = createOrderedImport([candidate('B'), candidate('C')]);
    const result = await runOrderedImport('class', session, {
      expectedUserId: 'user-a',
    });
    expect(result.error).toBe('Couldn’t import 1 of 2 songs. Wait');
    expect(rows.map((row) => row.trackId)).toEqual(['editor-track', 'library-C']);
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
  });

  it.each(['failed song', 'resolved song'])(
    'rechecks a partial write after the %s is placed between snapshot and commit',
    async (placed: string) => {
      const editorSong = placed === 'failed song' ? 'A' : 'B';
      vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
        if (id === 'A') throw new api.ApiError('Wait', 'RATE_LIMITED', 429);
        return { id: 'library-B' } as Awaited<ReturnType<typeof api.importTrack>>;
      });
      vi.mocked(api.importClassTracks).mockImplementationOnce(async () => {
        rows = [
          {
            id: 'editor-placement',
            trackId: 'editor-track',
            position: 0,
            updatedAt: 1,
          } as ClassTrack,
        ];
        vi.mocked(api.getRunPayload).mockResolvedValue({
          tracks: [
            {
              classTrackId: 'editor-placement',
              track: { id: 'editor-track' },
              providerRefs: [{ provider: 'apple_music', providerTrackId: editorSong }],
            },
          ],
        } as Awaited<ReturnType<typeof api.getRunPayload>>);
        throw new api.ApiError(
          'The class changed during import. Retry to use its current order.',
          'CONFLICT',
          409,
        );
      });
      const session = createOrderedImport([candidate('A'), candidate('B')]);
      const result = await runOrderedImport('class', session, {
        expectedUserId: 'user-a',
      });
      if (placed === 'failed song') {
        expect(result.error).toBe('Couldn’t import 1 of 2 songs. Wait');
        expect(rows.map((row) => row.trackId)).toEqual(['editor-track', 'library-B']);
        const [first, retry] = vi.mocked(api.importClassTracks).mock.calls;
        expect(retry?.[1].operationId).not.toBe(first?.[1].operationId);
        expect(retry?.[1].placements).toEqual(first?.[1].placements);
      } else {
        expect(result.membershipChanged).toBe(true);
        expect(rows.map((row) => row.trackId)).toEqual(['editor-track']);
        expect(api.importClassTracks).toHaveBeenCalledOnce();
      }
    },
  );

  it('reports when every requested occurrence fails to resolve', async () => {
    vi.mocked(api.importTrack).mockRejectedValue(new Error('Provider unavailable.'));
    const session = createOrderedImport([candidate('A')]);

    expect(
      (
        await runOrderedImport('class', session, {
          expectedUserId: 'user-a',
        })
      ).error,
    ).toBe('Couldn’t import 1 song. Provider unavailable.');
    expect(api.importClassTracks).not.toHaveBeenCalled();
    expect(session.entries[0]?.added).toBe(false);
  });
  it('replays the exact uncertain commit after reload, without resolving or appending again', async () => {
    const server = vi.mocked(api.importClassTracks).getMockImplementation()!;
    let receipt: ClassTrack[] | undefined;
    vi.mocked(api.importClassTracks).mockImplementationOnce(
      async (id: string, body: ImportClassTracks) => {
        receipt = await server(id, body);
        throw new api.ApiError('response lost', 'NETWORK_ERROR', 0);
      },
    );
    const session = savedImport([candidate('A'), candidate('B')], 'reload-test');
    expect((await runOrderedImport('class', session, OPTIONS)).error).toBe('response lost');
    const exact = structuredClone(session.pending!);
    const resumed = savedImport([candidate('A'), candidate('B')], 'reload-test');
    vi.mocked(api.importClassTracks).mockImplementationOnce(
      async (_id: string, body: ImportClassTracks) => {
        expect(body).toEqual(exact);
        return receipt!;
      },
    );
    expect((await runOrderedImport('class', resumed, OPTIONS)).error).toBeNull();
    expect(rows.length).toBe(2);
    expect(api.importTrack).toHaveBeenCalledTimes(2);
    expect(api.importClassTracks).toHaveBeenCalledTimes(2);
    expect(resumed.entries.every((e) => e.added)).toBe(true);
  });
  it('replays the exact guarded write after a dismissed picker loses the response', async () => {
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(
      new api.ApiError('response lost', 'NETWORK_ERROR', 0),
    );
    const session = createOrderedImport([candidate('A')]);
    const result = await runOrderedImport('class', session, {
      expectedUserId: 'user-a',
      recoverTransport: () => true,
    });
    expect(result.error).toBeNull();
    expect(api.importClassTracks).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.importClassTracks).mock.calls[0]).toEqual(
      vi.mocked(api.importClassTracks).mock.calls[1],
    );
    expect(rows).toHaveLength(1);
  });

  it('settles a restored guarded receipt after dismissal and a response-body disconnect', async () => {
    const key = 'ritmo-url-import:detached-replay';
    const candidates = [candidate('A')];
    const options = { expectedUserId: 'user-a' } as const;
    vi.mocked(api.importClassTracks)
      .mockRejectedValueOnce(new api.ApiError('response lost', 'NETWORK_ERROR', 0))
      .mockRejectedValueOnce(new TypeError('response body terminated'));
    await runOrderedImport('class', savedImport(candidates, key), options);
    const restored = savedImport(candidates, key);
    const result = await runOrderedImport('class', restored, {
      ...options,
      recoverTransport: () => true,
    });
    expect(result.error).toBeNull();
    const writes = vi.mocked(api.importClassTracks).mock.calls;
    expect(writes).toEqual([writes[0], writes[0], writes[0]]);
    expect(rows).toHaveLength(1);
  });

  it('settles a guarded gateway timeout after the old Dashboard retires', async () => {
    let active = true;
    vi.mocked(api.importClassTracks).mockImplementationOnce(async () => {
      active = false;
      throw new api.ApiError('Gateway timeout', undefined, 504);
    });
    const session = createOrderedImport([candidate('A')]);
    const result = await runOrderedImport('class', session, {
      expectedUserId: 'user-a',
      isAccountCurrent: () => active,
      recoverTransport: () => !active,
    });
    expect(result.error).toBeNull();
    const writes = vi.mocked(api.importClassTracks).mock.calls;
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[1]?.[1]).toMatchObject({ expectedUserId: 'user-a' });
    expect(writes[1]?.[2]).toBe('guarded');
    expect(rows).toHaveLength(1);
  });

  it.each(['unrelated', 'resolved duplicate', 'operation collision'])(
    'recovers a stale partial replay only when the concurrent change is safe: %s',
    async (change: string) => {
      const storageKey = 'ritmo-url-import:partial-replay';
      const candidates = [candidate('A'), candidate('B')];
      const options = { expectedUserId: 'user-a' } as const;
      vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
        if (id === 'A') throw new api.ApiError('Wait', 'RATE_LIMITED', 429);
        return { id: 'library-B' } as Awaited<ReturnType<typeof api.importTrack>>;
      });
      vi.mocked(api.importClassTracks).mockRejectedValueOnce(
        new api.ApiError('response lost', 'NETWORK_ERROR', 0),
      );
      const original = savedImport(candidates, storageKey);
      expect((await runOrderedImport('class', original, options)).error).toBe('response lost');
      const exact = structuredClone(original.pending);
      rows = [{ id: 'editor', trackId: 'editor-track', position: 0, updatedAt: 1 } as ClassTrack];
      vi.mocked(api.getRunPayload).mockResolvedValue({
        tracks: [
          {
            classTrackId: 'editor',
            track: { id: 'editor-track' },
            providerRefs: [
              {
                provider: 'apple_music',
                providerTrackId: change === 'resolved duplicate' ? 'B' : 'C',
              },
            ],
          },
        ],
      } as Awaited<ReturnType<typeof api.getRunPayload>>);
      vi.mocked(api.importClassTracks).mockRejectedValueOnce(
        new api.ApiError(
          change === 'operation collision'
            ? 'This import operation was already used for a different request.'
            : 'The class changed during import. Retry to use its current order.',
          'CONFLICT',
          409,
        ),
      );
      const restored = savedImport(candidates, storageKey);
      const result = await runOrderedImport('class', restored, options);
      expect(vi.mocked(api.importClassTracks).mock.calls[1]?.[1]).toEqual(exact);
      expect(api.importTrack).toHaveBeenCalledTimes(2);
      if (change === 'unrelated') {
        expect(result).toEqual({ error: 'Couldn’t import 1 of 2 songs. Wait', reviewable: true });
        expect(api.importClassTracks).toHaveBeenCalledTimes(3);
        expect(vi.mocked(api.importClassTracks).mock.calls[2]?.[1].placements).toEqual(
          exact?.placements,
        );
        expect(rows.map(({ trackId }) => trackId)).toEqual(['editor-track', 'library-B']);
      } else {
        expect(result.membershipChanged).toBe(true);
        expect(api.importClassTracks).toHaveBeenCalledTimes(2);
        expect(rows).toHaveLength(1);
      }
    },
  );

  it('keeps the original URL placement request when the initiating account has changed', async () => {
    const options = { expectedUserId: 'user-a' } as const;
    const session = createOrderedImport([candidate('A')]);
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(
      new api.ApiError('Sign in to the account that started this import.', 'FORBIDDEN', 403),
    );
    expect((await runOrderedImport('class', session, options)).error).toMatch(
      /account that started/,
    );
    expect(session.pending).toMatchObject({ expectedUserId: 'user-a' });
    const first = vi.mocked(api.importClassTracks).mock.calls[0];

    expect((await runOrderedImport('class', session, options)).error).toBeNull();
    expect(vi.mocked(api.importClassTracks).mock.calls[1]).toEqual(first);
    expect(api.importTrack).toHaveBeenCalledWith('apple_music', 'A', 'user-a');
    expect(api.importTrack).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 404])(
    'preserves an ambiguous URL receipt when replay is denied with %i before lookup',
    async (status: number) => {
      const storageKey = 'ritmo-url-import:user-a:class:playlist';
      const options = { expectedUserId: 'user-a' } as const;
      const original = savedImport([candidate('A')], storageKey);
      const server = vi.mocked(api.importClassTracks).getMockImplementation()!;
      let receipt: ClassTrack[];
      vi.mocked(api.importClassTracks)
        .mockImplementationOnce(async (id: string, request: ImportClassTracks) => {
          receipt = await server(id, request);
          throw new api.ApiError('response lost', 'NETWORK_ERROR', 0);
        })
        .mockRejectedValueOnce(new api.ApiError('access denied', 'DENIED', status))
        .mockImplementationOnce(async () => receipt);

      expect((await runOrderedImport('class', original, options)).error).toBe('response lost');
      const exact = structuredClone(original.pending!);
      const denied = savedImport([candidate('A')], storageKey);
      expect((await runOrderedImport('class', denied, options)).error).toBe('access denied');
      expect(denied.pending).toEqual(exact);
      expect(rows).toHaveLength(1);

      rows = []; // Another session intentionally deletes the placement before reauthentication.
      const resumed = savedImport([candidate('A')], storageKey);
      expect((await runOrderedImport('class', resumed, options)).error).toBeNull();
      expect(rows).toEqual([]);
      expect(
        vi
          .mocked(api.importClassTracks)
          .mock.calls.map(([, request]: Parameters<typeof api.importClassTracks>) => request),
      ).toEqual([exact, exact, exact]);
      expect(
        vi
          .mocked(api.importClassTracks)
          .mock.calls.map(([, , endpoint]: Parameters<typeof api.importClassTracks>) => endpoint),
      ).toEqual(['guarded', 'guarded', 'guarded']);
      expect(api.importTrack).toHaveBeenCalledTimes(1);
    },
  );

  it('refreshes the snapshot after a definitive conflict while retaining occurrence IDs', async () => {
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(
      new api.ApiError('changed', 'CONFLICT', 409),
    );
    const session = createOrderedImport([candidate('A')]);
    await runOrderedImport('class', session, OPTIONS);
    const first = vi.mocked(api.importClassTracks).mock.calls[0][1];
    expect(session.pending).toBeUndefined();
    await runOrderedImport('class', session, OPTIONS);
    const second = vi.mocked(api.importClassTracks).mock.calls[1][1];
    expect(second.operationId).not.toBe(first.operationId);
    expect(second.placements).toEqual(first.placements);
    expect(api.importTrack).toHaveBeenCalledTimes(1);
  });
});
