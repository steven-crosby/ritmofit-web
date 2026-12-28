// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ClassTrack,
  GuardedImportClassTracks,
  ImportClassTracks,
  Provider,
  RunPayload,
  TrackSearchResult,
} from '@ritmofit/shared';
import * as api from './api.js';
import {
  DISMISS_UNCONFIRMED,
  classCopies,
  createPlaylistImport,
  dismissPlaylistImport,
  getPlaylistImport,
  openSongs,
  placementsByRecording,
  reloadPlaylistImports,
  runPlaylistImport,
  settleImports,
  unfinishedImports,
} from './playlist-imports.js';

vi.mock('./api.js', async (original) => ({
  ...(await original<typeof import('./api.js')>()),
  getRunPayload: vi.fn(),
  importTrack: vi.fn(),
  importClassTracks: vi.fn(),
  listClassTracks: vi.fn(),
}));

type Body = ImportClassTracks | GuardedImportClassTracks;
type Fault = 'lost-response' | 'lost-request' | null;

const USER = 'user-1';
const CLASS = 'class-1';
const song = (id: string): TrackSearchResult => ({
  provider: 'spotify',
  providerTrackId: id,
  providerUri: null,
  title: id,
  artist: 'QA',
  albumArtUrl: null,
  durationMs: 60_000,
});

/** The Worker's import rules: receipts, the exact snapshot, and the duplicate guard. */
class FakeWorker {
  rows: ClassTrack[] = [];
  receipts = new Map<string, string>();
  late: Body[] = [];
  failing = new Set<string>();
  fault: Fault = null;
  writes: Body[] = [];
  /** Songs saved after a Dismiss, or beside a copy their import never accounted for. */
  unasked: string[] = [];
  clock = 1;

  recording(row: ClassTrack) {
    return row.trackId.slice('library-'.length);
  }
  place(recording: string, planBlockId: string | null = null) {
    const id = crypto.randomUUID();
    this.rows.push({
      id,
      trackId: `library-${recording}`,
      planBlockId,
      position: this.rows.length,
      updatedAt: this.clock++,
    } as ClassTrack);
    return id;
  }
  remove(id: string) {
    this.rows = this.rows
      .filter((row) => row.id !== id)
      .map((row, position) =>
        row.position === position ? row : { ...row, position, updatedAt: this.clock++ },
      );
  }
  reorder(order: ClassTrack[]) {
    this.rows = order.map((row, position) => ({ ...row, position, updatedAt: this.clock++ }));
  }
  commit(body: Body) {
    // Once a repeat is answered, the first request counts as delivered. If it could still
    // arrive after the class returned to its exact old snapshot, the Worker would accept it,
    // and no client can prevent that.
    this.late = this.late.filter((sent) => sent.operationId !== body.operationId);
    const receipt = this.receipts.get(body.operationId);
    if (receipt) {
      expect(receipt).toBe(JSON.stringify(body));
      return;
    }
    const stale = new api.ApiError(
      'The class changed during import. Retry to use its current order.',
      'CONFLICT',
      409,
    );
    const snapshot = this.rows.map(({ id, position, updatedAt }) => ({ id, position, updatedAt }));
    if (JSON.stringify(snapshot) !== JSON.stringify(body.expectedTracks)) throw stale;
    for (const placement of body.placements) {
      if (!('duplicateGuard' in placement)) continue;
      const guard = placement.duplicateGuard;
      if (
        this.rows.some(
          (row) =>
            this.recording(row) === guard.providerTrackId &&
            !guard.allowedPlacementIds.includes(row.id),
        )
      )
        throw stale;
    }
    for (const { id } of body.placements) {
      const record = allImports().find((entry) => entry.songs.some((own) => own.id === id))!;
      const asked = record.songs.find((entry) => entry.id === id)!;
      const accounted = new Set([
        ...record.songs.flatMap((entry) => [entry.id, entry.coveredBy]),
        ...asked.confirmedPlacementIds,
      ]);
      const recording = asked.candidate.providerTrackId;
      if (
        asked.state === 'dropped' ||
        this.rows.some((row) => this.recording(row) === recording && !accounted.has(row.id))
      )
        this.unasked.push(recording);
    }
    const byId = new Map(this.rows.map((row) => [row.id, row]));
    for (const { id, trackId } of body.placements)
      byId.set(id, {
        id,
        trackId,
        planBlockId: body.planBlockId ?? null,
        position: -1,
        updatedAt: this.clock++,
      } as ClassTrack);
    expect([...body.orderedIds].sort()).toEqual([...byId.keys()].sort());
    this.rows = body.orderedIds.map((id, position) => ({ ...byId.get(id)!, position }));
    this.receipts.set(body.operationId, JSON.stringify(body));
  }
  /** Requests whose client gave up can still arrive. */
  deliverLate() {
    for (const body of this.late.splice(0)) {
      try {
        this.commit(body);
      } catch {
        /* The Worker refused it. */
      }
    }
  }
  copies() {
    return classCopies(this.rows, this.payload().tracks);
  }
  payload() {
    return {
      tracks: this.rows.map((row) => ({
        classTrackId: row.id,
        track: { id: row.trackId },
        providerRefs: [{ provider: 'spotify', providerTrackId: this.recording(row) }],
      })),
    } as unknown as RunPayload;
  }
}

let worker: FakeWorker;
const started: string[] = [];
const allImports = () => started.flatMap((id) => getPlaylistImport(id) ?? []);
const inClass = () => worker.rows.map((row) => worker.recording(row));
const start = (ids: string[], options: { songBlocks?: boolean; planBlockId?: string } = {}) => {
  const copies = placementsByRecording(worker.copies(), options.planBlockId ?? null);
  const { id } = createPlaylistImport({
    userId: USER,
    classId: CLASS,
    ...options,
    songs: ids.map((id) => ({
      candidate: song(id),
      confirmedPlacementIds: copies.get(`spotify:${id}`),
    })),
  });
  started.push(id);
  return id;
};
const states = (id: string) => getPlaylistImport(id)!.songs.map((entry) => entry.state);

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  reloadPlaylistImports();
  worker = new FakeWorker();
  vi.mocked(api.listClassTracks).mockImplementation(async () => [...worker.rows]);
  vi.mocked(api.getRunPayload).mockImplementation(async () => worker.payload());
  vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
    if (worker.failing.has(id)) throw new api.ApiError('Provider down.', 'PROVIDER_ERROR', 502);
    return { id: `library-${id}` } as Awaited<ReturnType<typeof api.importTrack>>;
  });
  vi.mocked(api.importClassTracks).mockImplementation(async (_classId: string, body: Body) => {
    const sent = structuredClone(body) as Body;
    worker.writes.push(sent);
    const fault = worker.fault;
    worker.fault = null;
    if (fault === 'lost-request') {
      worker.late.push(sent);
      throw new TypeError('Failed to fetch');
    }
    worker.commit(sent);
    if (fault === 'lost-response') throw new TypeError('Failed to fetch');
    return [];
  });
});

describe('playlist import records', () => {
  it.each([true, false])(
    'imports in playlist order, repeats included (blocks: %s)',
    async (b: boolean) => {
      worker.place('Z');
      const id = start(['A', 'B', 'A'], { songBlocks: b });
      expect(await runPlaylistImport(id)).toMatchObject({ error: null });
      expect(inClass()).toEqual(['Z', 'A', 'B', 'A']);
      expect(unfinishedImports(USER, CLASS)).toEqual([]);
    },
  );

  it.each([true, false])(
    'path 1: Retry adds nothing once Search added the song (blocks: %s)',
    async (b: boolean) => {
      worker.failing.add('B');
      const id = start(['A', 'B'], { songBlocks: b });
      await runPlaylistImport(id);
      expect(states(id)).toEqual(['placed', 'open']);
      worker.failing.clear();
      worker.place('B');
      await runPlaylistImport(id);
      expect(inClass()).toEqual(['A', 'B']);
      expect(states(id)).toEqual(['placed', 'covered']);
    },
  );

  it('settles a song added elsewhere as soon as the Builder loads it', async () => {
    worker.failing.add('B');
    const id = start(['A', 'B']);
    await runPlaylistImport(id);
    worker.place('B');
    settleImports(USER, CLASS, worker.copies());
    expect(openSongs(getPlaylistImport(id)!)).toEqual([]);
    expect(unfinishedImports(USER, CLASS)).toEqual([]);
  });

  it.each([true, false])(
    'adds a deliberate second copy, also on Retry (blocks: %s)',
    async (b: boolean) => {
      worker.place('A');
      worker.failing.add('A');
      const id = start(['A'], { songBlocks: b });
      await runPlaylistImport(id);
      expect(inClass()).toEqual(['A']);
      worker.failing.clear();
      await runPlaylistImport(id);
      expect(inClass()).toEqual(['A', 'A']);
    },
  );

  it.each([true, false])(
    'one unseen copy accounts for one of two repeats (blocks: %s)',
    async (b: boolean) => {
      const id = start(['A', 'A'], { songBlocks: b });
      worker.place('A');
      await runPlaylistImport(id);
      expect(inClass()).toEqual(['A', 'A']);
      expect(states(id).sort()).toEqual(['covered', 'placed']);
    },
  );

  it('puts a retried song at the end and never moves the others', async () => {
    worker.failing.add('A');
    const id = start(['A', 'B', 'C']);
    await runPlaylistImport(id);
    worker.reorder([...worker.rows].reverse());
    worker.failing.clear();
    await runPlaylistImport(id);
    expect(inClass()).toEqual(['C', 'B', 'A']);
  });

  it('never restores a song it saw placed and then deleted', async () => {
    worker.failing.add('B');
    const id = start(['A', 'B']);
    await runPlaylistImport(id);
    worker.remove(worker.rows[0]!.id);
    worker.failing.clear();
    await runPlaylistImport(id);
    expect(inClass()).toEqual(['B']);
    expect(getPlaylistImport(id)!.songs[0]).toMatchObject({ state: 'placed', deleted: true });
  });

  it('counts only the block’s own songs when adding to one block', async () => {
    worker.place('A', 'block-1');
    const id = start(['A'], { planBlockId: 'block-2' });
    await runPlaylistImport(id);
    expect(worker.rows.map((row) => row.planBlockId)).toEqual(['block-1', 'block-2']);
  });

  it.each(['lost-response', 'lost-request'] as const)(
    'confirms a %s after a reload',
    async (fault: 'lost-response' | 'lost-request') => {
      const id = start(['A', 'B'], { songBlocks: true });
      worker.fault = fault;
      expect((await runPlaylistImport(id)).error).not.toBeNull();
      reloadPlaylistImports();
      const [saved] = unfinishedImports(USER, CLASS);
      expect(saved).toMatchObject({ id });
      await runPlaylistImport(id, { confirmOnly: true });
      worker.deliverLate();
      expect(inClass()).toEqual(['A', 'B']);
      expect(worker.writes[1]).toEqual(worker.writes[0]);
      expect(api.importTrack).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps an uncertain write when a repeat is rate limited or signed out', async () => {
    const id = start(['A']);
    worker.fault = 'lost-response';
    await runPlaylistImport(id);
    for (const status of [429, 401]) {
      vi.mocked(api.importClassTracks).mockRejectedValueOnce(new api.ApiError('No.', 'NO', status));
      await runPlaylistImport(id);
      expect(getPlaylistImport(id)!.pending).toBeDefined();
    }
  });

  it('rebuilds once when the class changes during the write', async () => {
    const id = start(['A', 'B'], { songBlocks: true });
    vi.mocked(api.importClassTracks).mockImplementationOnce(
      async (_classId: string, body: Body) => {
        worker.place('B');
        worker.commit(body);
        return [];
      },
    );
    expect(await runPlaylistImport(id)).toMatchObject({ error: null });
    expect(inClass()).toEqual(['B', 'A']);
  });

  it('shows a refusal the class can’t take and offers no Retry for it', async () => {
    const id = start(['A']);
    const full = new api.ApiError('There is no room for this song.', 'CONFLICT', 409);
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(full);
    expect((await runPlaylistImport(id)).error).toBe('There is no room for this song.');
    expect(unfinishedImports(USER, CLASS)).toEqual([]);
  });

  it('adds nothing when the class can’t be read', async () => {
    worker.place('Z');
    vi.mocked(api.getRunPayload).mockRejectedValue(new api.ApiError('Broken.', 'ERR', 500));
    const id = start(['A']);
    expect(await runPlaylistImport(id)).toMatchObject({ placementIds: null });
    expect(getPlaylistImport(id)).toMatchObject({ classUnread: true });
    expect(worker.writes).toEqual([]);
  });

  it('never shows or finishes an import for another account', async () => {
    worker.failing.add('A');
    const id = start(['A']);
    await runPlaylistImport(id);
    reloadPlaylistImports();
    expect(unfinishedImports('user-2', CLASS)).toEqual([]);
    expect(unfinishedImports(USER, CLASS)).toHaveLength(1);
    worker.failing.clear();
    const outcome = await runPlaylistImport(id, { isAccountCurrent: () => false });
    expect(outcome.error).toMatch(/active account changed/);
    expect(worker.writes).toEqual([]);
  });

  it('finishes an uncertain write once the Builder shows all of its songs', async () => {
    const id = start(['A', 'B']);
    worker.fault = 'lost-response';
    await runPlaylistImport(id);
    expect(getPlaylistImport(id)!.pending).toBeTruthy();
    settleImports(USER, CLASS, worker.copies());
    expect(states(id)).toEqual(['placed', 'placed']);
    expect(getPlaylistImport(id)).toMatchObject({ pending: undefined, error: null });
    expect(unfinishedImports(USER, CLASS)).toEqual([]);
  });

  it('keeps an uncertain write while one of its songs is not showing', async () => {
    const id = start(['A', 'B']);
    worker.fault = 'lost-response';
    await runPlaylistImport(id);
    worker.remove(worker.rows[1]!.id);
    settleImports(USER, CLASS, worker.copies());
    expect(states(id)).toEqual(['placed', 'open']);
    expect(getPlaylistImport(id)!.pending).toBeTruthy();
    await runPlaylistImport(id);
    // It was placed and then deleted, so Retry doesn't bring it back.
    expect(inClass()).toEqual(['A']);
    expect(unfinishedImports(USER, CLASS)).toEqual([]);
  });

  it('is not an error when the Builder shows the songs before a lost answer', async () => {
    const id = start(['A']);
    vi.mocked(api.importClassTracks).mockImplementationOnce(async (_class: string, body: Body) => {
      worker.commit(structuredClone(body) as Body);
      settleImports(USER, CLASS, worker.copies());
      throw new TypeError('Failed to fetch');
    });
    expect((await runPlaylistImport(id)).error).toBeNull();
    expect(states(id)).toEqual(['placed']);
  });

  it('adds the songs when Retry follows a run that only confirms', async () => {
    const id = start(['A']);
    await Promise.all([runPlaylistImport(id, { confirmOnly: true }), runPlaylistImport(id)]);
    expect(inClass()).toEqual(['A']);
  });

  it('joins a second run of the same import', async () => {
    const id = start(['A']);
    await Promise.all([runPlaylistImport(id), runPlaylistImport(id)]);
    expect(inClass()).toEqual(['A']);
    expect(worker.writes).toHaveLength(1);
  });

  describe('Dismiss', () => {
    it('drops open songs for good', async () => {
      worker.failing.add('A');
      const id = start(['A']);
      await runPlaylistImport(id);
      expect(await dismissPlaylistImport(id)).toEqual({ dismissed: true, message: null });
      worker.failing.clear();
      await runPlaylistImport(id);
      expect(inClass()).toEqual([]);
    });

    it('holds off a Retry until it has finished', async () => {
      const id = start(['A', 'B']);
      worker.fault = 'lost-request';
      await runPlaylistImport(id);
      worker.place('Z');
      const dismissing = dismissPlaylistImport(id);
      const retrying = runPlaylistImport(id);
      expect(await dismissing).toEqual({ dismissed: true, message: null });
      expect((await retrying).error).toBeNull();
      expect(inClass()).toEqual(['Z']);
      expect(states(id)).toEqual(['dropped', 'dropped']);
    });

    it('confirms an uncertain write first, and stays when it can’t', async () => {
      const id = start(['A']);
      worker.fault = 'lost-response';
      await runPlaylistImport(id);
      worker.fault = 'lost-response';
      expect(await dismissPlaylistImport(id)).toMatchObject({ dismissed: false });
      expect(unfinishedImports(USER, CLASS)).toHaveLength(1);
      expect(await dismissPlaylistImport(id)).toEqual({ dismissed: true, message: null });
      expect(states(id)).toEqual(['placed']);
    });

    it.each([403, 404])(
      'works with a warning when a %s blocks confirmation',
      async (status: number) => {
        const id = start(['A']);
        worker.fault = 'lost-response';
        await runPlaylistImport(id);
        vi.mocked(api.importClassTracks).mockRejectedValueOnce(
          new api.ApiError('No.', 'NO', status),
        );
        expect(await dismissPlaylistImport(id)).toEqual({
          dismissed: true,
          message: DISMISS_UNCONFIRMED,
        });
        expect(unfinishedImports(USER, CLASS)).toEqual([]);
      },
    );
  });

  it('holds its rules through random sequences', async () => {
    // A small seeded generator keeps a failure repeatable.
    let seed = 330;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >>> 8) % n;
    };
    for (let round = 0; round < 500; round++) {
      reloadPlaylistImports();
      sessionStorage.clear();
      worker = new FakeWorker();
      started.length = 0;
      const log: string[] = [];
      const imports: string[] = [];
      const seenPlaced = new Set<string>();
      const removed = new Set<string>();
      const songs = ['A', 'B', 'C', 'D'];
      for (let step = 0; step < 14; step++) {
        const before = worker.rows.map((row) => row.id);
        const action = random(9);
        let moved = false;
        worker.failing = new Set(songs.filter(() => random(4) === 0));
        worker.fault = ([null, null, null, 'lost-response', 'lost-request'] as Fault[])[random(5)]!;
        log.push(`${action}:${worker.fault ?? ''}:${[...worker.failing].join('')}`);
        if (action <= 1) {
          // The playlist changes every time, and only its unplaced songs offer Add.
          const known = placementsByRecording(worker.copies());
          const list = Array.from({ length: 1 + random(4) }, () => songs[random(4)]!);
          const offered = action === 0 ? list : list.filter((id) => !known.has(`spotify:${id}`));
          if (offered.length > 0) {
            const id = start(offered, { songBlocks: random(2) === 0 });
            imports.push(id);
            await runPlaylistImport(id);
          }
        } else if (action <= 3 && imports.length > 0) {
          await runPlaylistImport(imports[random(imports.length)]!, {
            confirmOnly: random(4) === 0,
          });
        } else if (action === 4 && imports.length > 0) {
          await dismissPlaylistImport(imports[random(imports.length)]!);
        } else if (action === 5 && worker.rows.length > 0) {
          const gone = worker.rows[random(worker.rows.length)]!.id;
          worker.remove(gone);
          removed.add(gone);
        } else if (action === 6) {
          worker.place(songs[random(4)]!);
        } else if (action === 7) {
          worker.reorder([...worker.rows].reverse());
          moved = true;
        } else {
          worker.deliverLate();
          settleImports(USER, CLASS, worker.copies());
        }

        const context = `round ${round}: ${log.join(' ')}`;
        expect(worker.unasked, context).toEqual([]);
        const ids = worker.rows.map((row) => row.id);
        // Nothing the instructor arranged moves, so new songs only ever follow it.
        if (!moved)
          expect(ids.slice(0, before.filter((id) => ids.includes(id)).length), context).toEqual(
            before.filter((id) => ids.includes(id)),
          );
        for (const id of removed) if (seenPlaced.has(id)) expect(ids, context).not.toContain(id);
        for (const id of imports) {
          const record = getPlaylistImport(id)!;
          for (const entry of record.songs) {
            if (entry.state === 'placed') seenPlaced.add(entry.id);
            // A covered or dropped song never has a copy of its own.
            if (entry.state === 'covered') expect(ids, context).not.toContain(entry.id);
          }
          // One copy settles one song.
          const covers = record.songs.flatMap((entry) => entry.coveredBy ?? []);
          expect(new Set(covers).size, context).toBe(covers.length);
        }
      }
    }
  }, 60_000);
});
