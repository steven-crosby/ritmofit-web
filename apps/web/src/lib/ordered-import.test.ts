// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClassTrack, ImportClassTracks, Provider, TrackSearchResult } from '@ritmofit/shared';
import {
  createOrderedImport,
  pendingOrderedImports,
  preserveImportArrangement,
  reconcileOrderedImport,
  runOrderedImport,
} from './ordered-import.js';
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

describe('ordered import orchestration', () => {
  it('waits for out-of-order resolutions and retains repeated occurrences', async () => {
    const slow = deferred<Awaited<ReturnType<typeof api.importTrack>>>();
    vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) =>
      id === 'A'
        ? slow.promise
        : ({ id: 'library-B' } as Awaited<ReturnType<typeof api.importTrack>>),
    );
    const session = createOrderedImport([candidate('A'), candidate('B'), candidate('A')]);
    const pending = runOrderedImport('class', session);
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
    const importing = runOrderedImport('class', session);
    for (const batch of [titles.slice(0, 4), titles.slice(4, 8), titles.slice(8)]) {
      await vi.waitFor(() =>
        expect(api.importTrack).toHaveBeenCalledWith('apple_music', batch[batch.length - 1]),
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

  it('recovers the middle failure in place and spends provider work only on it', async () => {
    vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
      if (id === 'B') throw new Error('provider');
      return { id: `library-${id}` } as Awaited<ReturnType<typeof api.importTrack>>;
    });
    const session = createOrderedImport([candidate('A'), candidate('B'), candidate('C')]);
    await runOrderedImport('class', session);
    expect(rows.map((r) => r.trackId)).toEqual(['library-A', 'library-C']);
    vi.mocked(api.importTrack).mockResolvedValue({ id: 'library-B' } as Awaited<
      ReturnType<typeof api.importTrack>
    >);
    await runOrderedImport('class', session);
    expect(rows.map((r) => r.trackId)).toEqual(['library-A', 'library-B', 'library-C']);
    expect(api.importTrack).toHaveBeenCalledTimes(4);
    expect(api.importClassTracks).toHaveBeenCalledTimes(2);
  });
  it('does not submit a placement after the importing account changes during provider resolution', async () => {
    const track = deferred<Awaited<ReturnType<typeof api.importTrack>>>();
    vi.mocked(api.importTrack).mockReturnValueOnce(track.promise);
    const session = createOrderedImport([candidate('A')]);
    let accountIsCurrent = true;
    const attempt = runOrderedImport('class', session, undefined, null, {
      source: 'url',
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
        await runOrderedImport('class', session, undefined, null, {
          source: 'url',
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
    const result = await runOrderedImport('class', session, undefined, null, {
      source: 'url',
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
      const result = await runOrderedImport('class', session, undefined, null, {
        source: 'url',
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
        await runOrderedImport('class', session, undefined, null, {
          source: 'url',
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
    const session = createOrderedImport([candidate('A'), candidate('B')], 'reload-test');
    expect((await runOrderedImport('class', session)).error).toBe('response lost');
    const exact = structuredClone(session.pending!);
    const resumed = createOrderedImport([candidate('A'), candidate('B')], 'reload-test');
    vi.mocked(api.importClassTracks).mockImplementationOnce(
      async (_id: string, body: ImportClassTracks) => {
        expect(body).toEqual(exact);
        return receipt!;
      },
    );
    expect((await runOrderedImport('class', resumed)).error).toBeNull();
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
    const result = await runOrderedImport('class', session, undefined, null, {
      source: 'url',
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
    const options = { source: 'url', expectedUserId: 'user-a' } as const;
    vi.mocked(api.importClassTracks)
      .mockRejectedValueOnce(new api.ApiError('response lost', 'NETWORK_ERROR', 0))
      .mockRejectedValueOnce(new TypeError('response body terminated'));
    await runOrderedImport('class', createOrderedImport(candidates, key), undefined, null, options);
    const restored = createOrderedImport(candidates, key);
    const result = await runOrderedImport('class', restored, undefined, null, {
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
    const result = await runOrderedImport('class', session, undefined, null, {
      source: 'url',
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
      const options = { source: 'url', expectedUserId: 'user-a' } as const;
      vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
        if (id === 'A') throw new api.ApiError('Wait', 'RATE_LIMITED', 429);
        return { id: 'library-B' } as Awaited<ReturnType<typeof api.importTrack>>;
      });
      vi.mocked(api.importClassTracks).mockRejectedValueOnce(
        new api.ApiError('response lost', 'NETWORK_ERROR', 0),
      );
      const original = createOrderedImport(candidates, storageKey);
      expect((await runOrderedImport('class', original, undefined, null, options)).error).toBe(
        'response lost',
      );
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
      const restored = createOrderedImport(candidates, storageKey);
      const result = await runOrderedImport('class', restored, undefined, null, options);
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
    const options = { source: 'url', expectedUserId: 'user-a' } as const;
    const session = createOrderedImport([candidate('A')]);
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(
      new api.ApiError('Sign in to the account that started this import.', 'FORBIDDEN', 403),
    );
    expect((await runOrderedImport('class', session, undefined, null, options)).error).toMatch(
      /account that started/,
    );
    expect(session.pending).toMatchObject({ expectedUserId: 'user-a' });
    expect(session.pendingEndpoint).toBe('guarded');
    const first = vi.mocked(api.importClassTracks).mock.calls[0];

    expect((await runOrderedImport('class', session, undefined, null, options)).error).toBeNull();
    expect(vi.mocked(api.importClassTracks).mock.calls[1]).toEqual(first);
    expect(api.importTrack).toHaveBeenCalledWith('apple_music', 'A', 'user-a');
    expect(api.importTrack).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 404])(
    'preserves an ambiguous URL receipt when replay is denied with %i before lookup',
    async (status: number) => {
      const storageKey = 'ritmo-url-import:user-a:class:playlist';
      const options = { source: 'url', expectedUserId: 'user-a' } as const;
      const original = createOrderedImport([candidate('A')], storageKey);
      const server = vi.mocked(api.importClassTracks).getMockImplementation()!;
      let receipt: ClassTrack[];
      vi.mocked(api.importClassTracks)
        .mockImplementationOnce(async (id: string, request: ImportClassTracks) => {
          receipt = await server(id, request);
          throw new api.ApiError('response lost', 'NETWORK_ERROR', 0);
        })
        .mockRejectedValueOnce(new api.ApiError('access denied', 'DENIED', status))
        .mockImplementationOnce(async () => receipt);

      expect((await runOrderedImport('class', original, undefined, null, options)).error).toBe(
        'response lost',
      );
      const exact = structuredClone(original.pending!);
      const denied = createOrderedImport([candidate('A')], storageKey);
      expect((await runOrderedImport('class', denied, undefined, null, options)).error).toBe(
        'access denied',
      );
      expect(denied.pending).toEqual(exact);
      expect(denied.pendingEndpoint).toBe('guarded');
      expect(rows).toHaveLength(1);

      rows = []; // Another session intentionally deletes the placement before reauthentication.
      const resumed = createOrderedImport([candidate('A')], storageKey);
      expect((await runOrderedImport('class', resumed, undefined, null, options)).error).toBeNull();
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
    await runOrderedImport('class', session);
    const first = vi.mocked(api.importClassTracks).mock.calls[0][1];
    expect(session.pending).toBeUndefined();
    await runOrderedImport('class', session);
    const second = vi.mocked(api.importClassTracks).mock.calls[1][1];
    expect(second.operationId).not.toBe(first.operationId);
    expect(second.placements).toEqual(first.placements);
    expect(api.importTrack).toHaveBeenCalledTimes(1);
  });
  it('adds individual playlist rows in source order even when selected in reverse', async () => {
    const session = createOrderedImport([candidate('A'), candidate('B')]);
    await runOrderedImport('class', session, new Set([session.entries[1]!.id]));
    await runOrderedImport('class', session, new Set([session.entries[0]!.id]));
    expect(rows.map((r) => r.trackId)).toEqual(['library-A', 'library-B']);
  });
  it('does not undo an instructor reorder on retry', async () => {
    const session = createOrderedImport([candidate('A'), candidate('B'), candidate('C')]);
    await runOrderedImport(
      'class',
      session,
      new Set([session.entries[0]!.id, session.entries[2]!.id]),
    );
    rows = rows.reverse().map((r, position) => ({ ...r, position }));
    const outcome = await runOrderedImport('class', session);
    expect(outcome.error).toMatch(/moved or removed/);
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    expect(rows.map((r) => r.trackId)).toEqual(['library-C', 'library-A']);
  });
  it('retains the original source snapshot if the playlist changes during an unresolved commit', async () => {
    const server = vi.mocked(api.importClassTracks).getMockImplementation()!;
    vi.mocked(api.importClassTracks).mockImplementationOnce(
      async (id: string, body: ImportClassTracks) => {
        await server(id, body);
        throw new TypeError('lost');
      },
    );
    const session = createOrderedImport([candidate('A'), candidate('B')], 'changed-playlist');
    await runOrderedImport('class', session);
    const original = session.pending!;
    const restored = createOrderedImport(
      [candidate('B'), candidate('A'), candidate('C')],
      'changed-playlist',
    );
    expect(restored.sourceChanged).toBe(true);
    expect(restored.entries.map((e) => e.candidate.title)).toEqual(['A', 'B']);
    expect(restored.pending).toEqual(original);
    vi.mocked(api.importClassTracks).mockResolvedValueOnce(rows);
    expect((await runOrderedImport('class', restored)).error).toBeNull();
    expect(api.importTrack).toHaveBeenCalledTimes(2);
    expect(rows.map((r) => r.trackId)).toEqual(['library-A', 'library-B']);
  });
});

describe('ordered import recovery', () => {
  const prefix = 'ritmo-import:class-1:class:apple_music:';

  function storedSession(key: string, pending: boolean) {
    const session = createOrderedImport([candidate('A')], key);
    if (pending) {
      session.pending = {
        operationId: crypto.randomUUID(),
        expectedTracks: [],
        placements: [{ id: session.entries[0]!.id, trackId: crypto.randomUUID() }],
        orderedIds: [session.entries[0]!.id],
      };
    }
    sessionStorage.setItem(key, JSON.stringify(session));
    return session;
  }

  it('lists pending imports only when the storage key starts with the prefix', () => {
    storedSession(`${prefix}playlist-a`, true);
    storedSession(`${prefix}finished`, false);
    storedSession('ritmo-import:class-2:class:apple_music:playlist-a', true);
    storedSession('ritmo-import:class-10:class:apple_music:playlist-a', true);
    storedSession('ritmo-import:class-1:block-9:apple_music:playlist-a', true);
    storedSession('ritmo-import:class-1:class:spotify:playlist-a', true);
    storedSession(`not-${prefix}playlist-a`, true);
    sessionStorage.setItem(`${prefix}broken`, '{');
    sessionStorage.setItem(`${prefix}invalid`, JSON.stringify({ entries: [{ id: 'x' }] }));

    const pending = pendingOrderedImports(prefix);

    expect(pending.map((session) => session.storageKey)).toEqual([`${prefix}playlist-a`]);
    expect(pending[0]?.pending?.placements).toHaveLength(1);
    expect(pendingOrderedImports('ritmo-import:class-1:')).toHaveLength(3);
  });

  it('returns nothing when session storage cannot be read', () => {
    storedSession(`${prefix}playlist-a`, true);
    // Node 25 exposes sessionStorage by default, and Node 22+ does with
    // --experimental-webstorage. Vitest does not replace that native object
    // (sessionStorage is not a global it copies over), but it does replace
    // Storage with jsdom's constructor. A spy on Storage.prototype.length
    // therefore misses the object this helper reads, and the native length
    // getter is non-configurable so it cannot be replaced in place.
    vi.stubGlobal('sessionStorage', {
      get length() {
        throw new Error('storage disabled');
      },
    });
    try {
      expect(pendingOrderedImports(prefix)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps an uncertain server failure replayable without arrangement recovery', async () => {
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(
      new api.ApiError('unavailable', 'UPSTREAM', 503),
    );
    const session = createOrderedImport([candidate('A')], 'uncertain-commit');
    const outcome = await runOrderedImport('class', session);

    expect(outcome.error).toBe('unavailable');
    expect(session.needsRecovery).not.toBe(true);
    expect(session.pending?.placements).toHaveLength(1);
    expect(JSON.parse(sessionStorage.getItem('uncertain-commit')!).pending).toEqual(
      session.pending,
    );
  });

  it('confirms a saved commit without resolving songs that were not in that commit', async () => {
    const session = createOrderedImport([candidate('A'), candidate('B')], 'confirm-only');
    session.pending = {
      operationId: crypto.randomUUID(),
      expectedTracks: [],
      placements: [{ id: session.entries[0]!.id, trackId: 'library-A' }],
      orderedIds: [session.entries[0]!.id],
    };

    const outcome = await runOrderedImport('class', session, undefined, undefined, {
      confirmOnly: true,
    });

    expect(outcome.error).toBeNull();
    expect(api.importTrack).not.toHaveBeenCalled();
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    expect(session.pending).toBeUndefined();
    expect(session.entries.map((entry) => entry.added)).toEqual([true, false]);
    expect(rows.map((row) => row.trackId)).toEqual(['library-A']);
  });

  it('appends remaining songs after the instructor keeps a changed arrangement', async () => {
    const session = createOrderedImport(
      [candidate('A'), candidate('B'), candidate('C')],
      'recover-order',
    );
    await runOrderedImport(
      'class',
      session,
      new Set([session.entries[0]!.id, session.entries[2]!.id]),
    );
    rows = rows.reverse().map((row, position) => ({ ...row, position }));

    const blocked = await runOrderedImport('class', session);
    expect(blocked.error).toMatch(/moved or removed/);
    expect(session.needsRecovery).toBe(true);
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    expect(rows.map((row) => row.trackId)).toEqual(['library-C', 'library-A']);

    preserveImportArrangement(session);
    const reloaded = createOrderedImport(
      [candidate('A'), candidate('B'), candidate('C')],
      'recover-order',
    );
    expect(reloaded.keepCurrentOrder).toBe(true);
    expect(reloaded.needsRecovery).toBe(false);

    const recovered = await runOrderedImport('class', reloaded);
    expect(recovered.error).toBeNull();
    expect(reloaded.needsRecovery).toBe(false);
    expect(rows.map((row) => row.trackId)).toEqual(['library-C', 'library-A', 'library-B']);
  });

  it('marks a song the class no longer contains without asking to rebuild a matching order', async () => {
    const session = createOrderedImport([candidate('A'), candidate('B')], 'removed-song');
    await runOrderedImport('class', session);
    rows = rows.filter((row) => row.trackId !== 'library-B');

    await reconcileOrderedImport('class', session);

    expect(
      session.entries.map((entry) => [entry.candidate.title, entry.added, entry.removed]),
    ).toEqual([
      ['A', true, false],
      ['B', false, true],
    ]);
    expect(session.needsRecovery).toBe(false);
  });

  it('asks for end-append recovery when an unfinished import is split by another song', async () => {
    const session = createOrderedImport(
      [candidate('A'), candidate('B'), candidate('C')],
      'split-block',
    );
    await runOrderedImport(
      'class',
      session,
      new Set([session.entries[0]!.id, session.entries[2]!.id]),
    );
    rows = [
      rows[0]!,
      { id: 'other', trackId: 'library-X', position: 1, updatedAt: 1 } as ClassTrack,
      { ...rows[1]!, position: 2 },
    ];

    await reconcileOrderedImport('class', session);

    expect(session.needsRecovery).toBe(true);
    expect(session.entries.map((entry) => entry.added)).toEqual([true, false, true]);
    expect(JSON.parse(sessionStorage.getItem('split-block')!).needsRecovery).toBe(true);
  });

  it('sends one songBlocks commit and omits planBlockId', async () => {
    const session = createOrderedImport([candidate('A'), candidate('B')], 'song-blocks');
    await runOrderedImport('class', session, undefined, 'block-1', { songBlocks: true });
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    const body = vi.mocked(api.importClassTracks).mock.calls[0]![1];
    expect(body.songBlocks).toBe(true);
    expect(body.planBlockId).toBeUndefined();
    expect(body.placements).toHaveLength(2);
  });
});

describe('saved playlist song-block recovery', () => {
  const options = { source: 'saved' as const, songBlocks: true };
  it('retries the exact repeated occurrence after total failure and reload', async () => {
    const source = [candidate('A'), candidate('A'), candidate('B')];
    const session = createOrderedImport(source, 'picks');
    const id = session.entries[1]!.id;
    vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('offline'));
    await runOrderedImport('class', session, new Set([id]), null, options);
    expect(api.importClassTracks).not.toHaveBeenCalled();
    const restored = createOrderedImport(source, 'picks');
    await runOrderedImport('class', restored);
    expect(vi.mocked(api.importClassTracks).mock.calls[0]![1]).toMatchObject({
      songBlocks: true,
      placements: [{ id }],
    });
    expect(rows.map((r) => r.id)).toEqual([id]);
  });
  it('confirms only the identical uncertain receipt, then skips a deliberate removal on retry', async () => {
    const source = ['A', 'B', 'C'].map(candidate);
    const session = createOrderedImport(source, 'uncertain-picks');
    const [a, b] = session.entries;
    vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(api.importClassTracks).mockImplementationOnce(
      async (_classId: string, body: ImportClassTracks) => {
        rows = [{ ...body.placements[0]!, position: 0, updatedAt: 1 } as ClassTrack];
        throw new TypeError('lost response');
      },
    );
    await runOrderedImport('class', session, new Set([a!.id, b!.id]), null, options);
    const original = structuredClone(session.pending);
    expect(original?.placements.map((p) => p.id)).toEqual([b!.id]);
    const restored = createOrderedImport(source, 'uncertain-picks');
    await runOrderedImport('class', restored);
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    await runOrderedImport('class', restored, undefined, null, { ...options, confirmOnly: true });
    expect(vi.mocked(api.importClassTracks).mock.calls[1]![1]).toEqual(original);
    rows = [];
    await runOrderedImport('class', restored);
    expect(rows.map((r) => r.id)).toEqual([a!.id]);
    expect(vi.mocked(api.importClassTracks).mock.calls[2]![1].songBlocks).toBe(true);
  });
  it('requires review when another placement of the failed song appears', async () => {
    const session = createOrderedImport([candidate('A'), candidate('B')]);
    vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('offline'));
    await runOrderedImport('class', session, undefined, null, options);
    rows.push({ id: 'another', trackId: 'library-A', position: 1, updatedAt: 1 } as ClassTrack);
    vi.mocked(api.getRunPayload).mockResolvedValue({
      tracks: [
        {
          classTrackId: 'another',
          track: { id: 'library-A' },
          providerRefs: [{ provider: 'apple_music', providerTrackId: 'A' }],
        },
      ],
    } as Awaited<ReturnType<typeof api.getRunPayload>>);
    expect((await runOrderedImport('class', session)).error).toMatch(/Review/);
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
  });
  it('refuses oversized or unknown picks before resolving anything', async () => {
    const session = createOrderedImport(Array.from({ length: 16 }, (_, i) => candidate(String(i))));
    for (const ids of [new Set(session.entries.map((e) => e.id)), new Set(['unknown'])]) {
      expect((await runOrderedImport('class', session, ids, null, options)).error).toMatch(
        /Review/,
      );
    }
    expect(api.importTrack).not.toHaveBeenCalled();
    expect(api.importClassTracks).not.toHaveBeenCalled();
  });
});

it('enforces the remaining cap in the importer after review is required', async () => {
  const source = Array.from({ length: 18 }, (_, i) => candidate(String(i)));
  const session = createOrderedImport(source, 'cap');
  const options = { source: 'saved', songBlocks: true } as const;
  vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('offline'));
  await runOrderedImport(
    'class',
    session,
    new Set(session.entries.slice(0, 15).map((e) => e.id)),
    null,
    options,
  );
  expect(rows).toHaveLength(14);
  rows.push({ id: 'external', trackId: 'library-0', position: 14, updatedAt: 1 } as ClassTrack);
  vi.mocked(api.getRunPayload).mockResolvedValue({
    tracks: [
      {
        classTrackId: 'external',
        track: { id: 'library-0' },
        providerRefs: [{ provider: 'apple_music', providerTrackId: '0' }],
      },
    ],
  } as Awaited<ReturnType<typeof api.getRunPayload>>);
  expect((await runOrderedImport('class', session)).error).toMatch(/Review/);
  const restored = createOrderedImport(source, 'cap');
  const more = new Set(restored.entries.slice(15, 17).map((e) => e.id));
  expect((await runOrderedImport('class', restored, more, null, options)).error).toMatch(/Review/);
  expect(api.importClassTracks).toHaveBeenCalledTimes(1);
});

it('keeps occupied slots when a placed recording is reassigned and requires one review', async () => {
  const session = createOrderedImport(Array.from({ length: 16 }, (_, i) => candidate(String(i))));
  const options = { source: 'saved', songBlocks: true } as const;
  const first = session.entries[0]!;
  vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('offline'));
  await runOrderedImport(
    'class',
    session,
    new Set(session.entries.slice(0, 15).map((e) => e.id)),
    null,
    options,
  );
  rows[0]!.trackId = 'replacement';
  expect((await runOrderedImport('class', session)).error).toMatch(/Review/);
  expect(
    (
      await runOrderedImport(
        'class',
        session,
        new Set([first.id, session.entries[15]!.id]),
        null,
        options,
      )
    ).error,
  ).toMatch(/Review/);
  expect(api.importClassTracks).toHaveBeenCalledTimes(1);
  expect(
    (await runOrderedImport('class', session, new Set([first.id]), null, options)).error,
  ).toBeNull();
  expect(rows).toHaveLength(15);
  expect(rows[0]!.trackId).toBe('replacement');
});
