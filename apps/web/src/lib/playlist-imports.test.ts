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
  isUnfinished,
  loadDifferentSongs,
  openSongs,
  placementsByRecording,
  playlistRepeats,
  reloadPlaylistImports,
  replacePlaylistImport,
  runPlaylistImport,
  settleImports,
  unfinishedImports,
  type PlaylistImport,
} from './playlist-imports.js';

vi.mock('./api.js', async (original) => ({
  ...(await original<typeof import('./api.js')>()),
  getRunPayload: vi.fn(),
  importTrack: vi.fn(),
  importClassTracks: vi.fn(),
  listClassTracks: vi.fn(),
  listPlaylistTracks: vi.fn(),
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
/** What the provider's playlist holds now. */
let playlist: string[] = [];
const started: string[] = [];
/** Imports as they last were, because a page reload forgets the finished ones. */
const remembered = new Map<string, PlaylistImport>();
const remember = () => {
  for (const id of started) {
    const record = getPlaylistImport(id);
    if (record) remembered.set(id, record);
  }
};
const allImports = () => started.flatMap((id) => getPlaylistImport(id) ?? remembered.get(id) ?? []);
const reload = () => {
  remember();
  reloadPlaylistImports();
  return unfinishedImports(USER, CLASS);
};
const inClass = () => worker.rows.map((row) => worker.recording(row));
const start = (
  ids: string[],
  options: { songBlocks?: boolean; planBlockId?: string; repeats?: (number | undefined)[] } = {},
) => {
  const copies = placementsByRecording(worker.copies(), options.planBlockId ?? null);
  const { id } = createPlaylistImport({
    userId: USER,
    classId: CLASS,
    ...options,
    sourcePlaylist: {
      provider: 'spotify',
      playlistId: 'ride',
      providerUri: null,
      name: 'Ride',
      ownerName: null,
      trackCount: ids.length,
      coverImageUrl: null,
    },
    songs: ids.map((id, index) => ({
      candidate: song(id),
      repeat: (options.repeats ?? playlistRepeats(ids.map(song)))[index],
      confirmedPlacementIds: copies.get(`spotify:${id}`),
    })),
  });
  started.push(id);
  return id;
};
/** Open the list, check the named rows and nothing else, and run the import it starts. */
const chooseInstead = async (id: string, rows: number[]) => {
  const { songs } = await loadDifferentSongs(id);
  const replaced = await replacePlaylistImport(
    id,
    songs!.filter((entry) => entry.position != null && rows.includes(entry.position)),
  );
  started.push(replaced.id!);
  await runPlaylistImport(replaced.id!);
  return replaced.id!;
};
const states = (id: string) => getPlaylistImport(id)!.songs.map((entry) => entry.state);

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  reloadPlaylistImports();
  worker = new FakeWorker();
  playlist = [];
  started.length = 0;
  remembered.clear();
  vi.mocked(api.listPlaylistTracks).mockImplementation(async () => playlist.map(song));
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

  describe('Retry (RF-308)', () => {
    const eighteen = Array.from({ length: 18 }, (_, i) => `S${i}`);

    it('sends nothing for two of 18 that were placed, then reordered, after a reload', async () => {
      const id = start(['S4', 'S9'], { songBlocks: true });
      await runPlaylistImport(id);
      worker.reorder([...worker.rows].reverse());
      expect(reload()).toEqual([]);
      settleImports(USER, CLASS, worker.copies());
      expect(worker.writes).toHaveLength(1);
      expect(inClass()).toEqual(['S9', 'S4']);
    });

    it.each([5, 18])(
      'sends only the unresolved one of %i, as a song block, after a reload',
      async (count: number) => {
        const ids = eighteen.slice(0, count).slice(0, 15);
        worker.failing.add('S3');
        const id = start(ids, { songBlocks: true });
        await runPlaylistImport(id);
        const failed = getPlaylistImport(id)!.songs[3]!.id;
        worker.failing.clear();
        expect(reload()).toHaveLength(1);
        await Promise.all([runPlaylistImport(id), runPlaylistImport(id)]);
        expect(worker.writes).toHaveLength(2);
        expect(worker.writes[1]).toMatchObject({ songBlocks: true, placements: [{ id: failed }] });
        expect(worker.writes[1]!.placements).toHaveLength(1);
        expect(inClass()).toEqual([...ids.filter((song) => song !== 'S3'), 'S3']);
      },
    );

    it('tells two copies of one recording apart', async () => {
      const id = start(['A', 'B', 'A'], { songBlocks: true });
      // Search adds one A while the import runs, so that copy settles one occurrence.
      vi.mocked(api.importClassTracks).mockImplementationOnce(async () => {
        worker.place('A');
        throw new api.ApiError('Slow down.', 'RATE_LIMITED', 429);
      });
      await runPlaylistImport(id);
      await runPlaylistImport(id, { confirmOnly: true });
      expect(states(id)).toEqual(['covered', 'open', 'open']);
      await runPlaylistImport(id);
      expect(worker.writes.at(-1)!.placements.map((placement) => placement.id)).toEqual(
        getPlaylistImport(id)!
          .songs.slice(1)
          .map((entry) => entry.id),
      );
      expect(inClass()).toEqual(['A', 'B', 'A']);
    });

    it('adds nothing for a song added from Search and then deleted, once the class showed it', async () => {
      worker.failing.add('B');
      const id = start(['A', 'B']);
      await runPlaylistImport(id);
      worker.failing.clear();
      const added = worker.place('B');
      settleImports(USER, CLASS, worker.copies());
      worker.remove(added);
      await runPlaylistImport(id);
      expect(inClass()).toEqual(['A']);
    });

    it('keeps a reorder made while it runs', async () => {
      worker.failing.add('C');
      const id = start(['A', 'B', 'C'], { songBlocks: true });
      await runPlaylistImport(id);
      worker.failing.clear();
      vi.mocked(api.importTrack).mockImplementationOnce(async (_provider: Provider, id: string) => {
        worker.reorder([...worker.rows].reverse());
        return { id: `library-${id}` } as Awaited<ReturnType<typeof api.importTrack>>;
      });
      await runPlaylistImport(id);
      expect(inClass()).toEqual(['B', 'A', 'C']);
    });

    it('never adds the song twice from a duplicated tab', async () => {
      worker.failing.add('B');
      const id = start(['A', 'B'], { songBlocks: true });
      await runPlaylistImport(id);
      worker.failing.clear();
      const otherTab = Object.entries({ ...sessionStorage });
      const openOtherTab = () => {
        remember();
        sessionStorage.clear();
        for (const [key, value] of otherTab) sessionStorage.setItem(key, value as string);
        expect(reload()).toHaveLength(1);
      };
      await runPlaylistImport(id);
      openOtherTab();
      await runPlaylistImport(id);
      expect(inClass()).toEqual(['A', 'B']);
      // The other tab can also choose again, from a list made before this tab's Retry.
      openOtherTab();
      playlist = ['A', 'B'];
      const { songs } = await loadDifferentSongs(id);
      expect(songs).toBeNull();
      expect(worker.writes).toHaveLength(2);
    });
  });

  describe('Choose different songs (RF-308)', () => {
    const list = async (id: string) => {
      const { songs, message } = await loadDifferentSongs(id);
      expect(message).toBeNull();
      return songs!.map(
        (entry) =>
          `${entry.position ?? 'left'} ${entry.candidate.title}${entry.unfinished ? ' ✓' : ''}${
            entry.alreadyInClass ? ' in class' : ''
          }`,
      );
    };

    it('checks the unfinished songs and lists the ones that left the playlist first', async () => {
      worker.failing = new Set(['B', 'D']);
      const id = start(['A', 'B', 'C', 'D'], { songBlocks: true });
      await runPlaylistImport(id);
      playlist = ['E', 'D', 'C', 'A'];
      expect(await list(id)).toEqual(['left B ✓', '0 E', '1 D ✓', '2 C in class', '3 A in class']);
    });

    it('closes the unfinished songs and starts a new import in playlist order', async () => {
      worker.failing = new Set(['B', 'D']);
      playlist = ['A', 'B', 'C', 'D', 'E'];
      const id = start(playlist.slice(0, 4), { songBlocks: true });
      await runPlaylistImport(id);
      worker.failing.clear();
      const next = await chooseInstead(id, [4, 1]);
      expect(states(id)).toEqual(['placed', 'dropped', 'placed', 'dropped']);
      expect(states(next)).toEqual(['placed', 'placed']);
      expect(inClass()).toEqual(['A', 'C', 'B', 'E']);
      expect(unfinishedImports(USER, CLASS)).toEqual([]);
      await runPlaylistImport(id);
      expect(inClass()).toEqual(['A', 'C', 'B', 'E']);
    });

    it('allows 15 more, whatever the first import placed', async () => {
      playlist = Array.from({ length: 18 }, (_, i) => `S${i}`);
      worker.failing.add('S0');
      const id = start(playlist.slice(0, 3), { songBlocks: true });
      await runPlaylistImport(id);
      worker.failing.clear();
      await chooseInstead(
        id,
        Array.from({ length: 15 }, (_, i) => i + 3),
      );
      expect(inClass()).toEqual(playlist.slice(1));
    });

    it('checks the exact repeat that was chosen', async () => {
      playlist = ['A', 'B', 'A'];
      worker.failing.add('A');
      const id = start(['A'], { repeats: [2] });
      await runPlaylistImport(id);
      expect(await list(id)).toEqual(['0 A', '1 B', '2 A ✓']);
      // A copy from Search settles it. Had it been a repeat, only one would be settled.
      const both = start(['A', 'A']);
      await runPlaylistImport(both);
      worker.place('A');
      expect(await list(both)).toEqual(['0 A in class', '1 B', '2 A ✓']);
      worker.failing.clear();
      await chooseInstead(both, [2]);
      expect(inClass()).toEqual(['A', 'A']);
    });

    it('checks the unplaced repeat after other songs joined the playlist', async () => {
      playlist = ['A', 'A'];
      worker.place('A');
      worker.failing.add('A');
      const second = start(['A'], { repeats: [2] });
      await runPlaylistImport(second);
      playlist = ['N', 'A', 'A'];
      expect(await list(second)).toEqual(['0 N', '1 A in class', '2 A ✓']);
    });

    it('finds the songs of a record that doesn’t say which repeat each one was', async () => {
      playlist = ['A', 'B', 'A'];
      worker.failing.add('A');
      const id = start(['A', 'B', 'A'], { repeats: [] });
      await runPlaylistImport(id);
      const [record] = reload();
      expect(record!.songs.every((entry) => !('repeat' in entry))).toBe(true);
      expect(await list(id)).toEqual(['0 A ✓', '1 B in class', '2 A ✓']);
      // With one copy in the class already, the repeat it doesn't account for is checked.
      worker.place('C');
      playlist = ['C', 'C'];
      worker.failing = new Set(['C']);
      const one = start(['C'], { repeats: [] });
      await runPlaylistImport(one);
      reload();
      expect(await list(one)).toEqual(['0 C in class', '1 C ✓']);
    });

    it.each([
      ['several songs', [0, 1], true],
      ['one song', [1], undefined],
    ] as const)(
      'in place of a single Add, %s for the class: song blocks %s',
      async (_what: string, chosen: readonly number[], blocks: boolean | undefined) => {
        playlist = ['A', 'B'];
        worker.failing.add('A');
        const id = start(['A'], { songBlocks: false });
        await runPlaylistImport(id);
        worker.failing.clear();
        await chooseInstead(id, [...chosen]);
        expect(worker.writes.at(-1)!.songBlocks).toBe(blocks);
      },
    );

    it('adds several songs to one plan block without song blocks', async () => {
      playlist = ['A', 'B'];
      worker.failing.add('A');
      const id = start(['A'], { planBlockId: 'block-1' });
      await runPlaylistImport(id);
      worker.failing.clear();
      await chooseInstead(id, [0, 1]);
      expect(worker.writes.at(-1)!.songBlocks).toBeUndefined();
      expect(worker.rows.map((row) => row.planBlockId)).toEqual(['block-1', 'block-1']);
    });

    it('retries a single Add without song blocks', async () => {
      worker.failing.add('A');
      const id = start(['A'], { songBlocks: false });
      await runPlaylistImport(id);
      worker.failing.clear();
      await runPlaylistImport(id);
      expect(worker.writes.at(-1)!.songBlocks).toBeUndefined();
      expect(inClass()).toEqual(['A']);
    });

    /** Hold the next call to this function until `release`. */
    const gate = () => {
      let release!: () => void;
      const opened = new Promise<void>((resolve) => (release = resolve));
      return { opened, release };
    };

    it('never adds an unchecked song from a Retry that is still looking it up', async () => {
      playlist = ['A', 'B', 'C'];
      worker.failing.add('B');
      const id = start(['A', 'B'], { songBlocks: true });
      await runPlaylistImport(id);
      const { songs } = await loadDifferentSongs(id);
      const { opened, release } = gate();
      vi.mocked(api.importTrack).mockImplementationOnce(async () => {
        await opened;
        return { id: 'library-B' } as Awaited<ReturnType<typeof api.importTrack>>;
      });
      const retrying = runPlaylistImport(id);
      await vi.waitFor(() => expect(api.importTrack).toHaveBeenCalledTimes(3));
      const replacing = replacePlaylistImport(id, songs!.slice(2));
      release();
      const { id: next } = await replacing;
      expect(await retrying).toMatchObject({ error: null });
      started.push(next!);
      await runPlaylistImport(next!);
      expect(states(id)).toEqual(['placed', 'dropped']);
      expect(getPlaylistImport(id)!.error).toBeNull();
      expect(inClass()).toEqual(['A', 'C']);
    });

    it.each(['the class', 'the song'])(
      'reports no failure for a replaced import whose Retry can’t read %s',
      async (what: string) => {
        playlist = ['A', 'B', 'C'];
        worker.failing.add('B');
        const id = start(['A', 'B'], { songBlocks: true });
        await runPlaylistImport(id);
        const { songs } = await loadDifferentSongs(id);
        const { opened, release } = gate();
        const fail = async () => {
          await opened;
          throw new Error('Too late.');
        };
        const held =
          what === 'the class' ? vi.mocked(api.listClassTracks) : vi.mocked(api.importTrack);
        const calls = held.mock.calls.length;
        held.mockImplementationOnce(fail);
        const retrying = runPlaylistImport(id);
        await vi.waitFor(() => expect(held.mock.calls.length).toBe(calls + 1));
        const { id: next } = await replacePlaylistImport(id, songs!.slice(2));
        started.push(next!);
        release();
        expect(await retrying).toMatchObject({ error: null });
        expect(getPlaylistImport(id)).toMatchObject({ error: null, replacedBy: next });
        await runPlaylistImport(next!);
        expect(inClass()).toEqual(['A', 'C']);
      },
    );

    it('never sends an unchecked song again once a Retry’s write was turned down', async () => {
      playlist = ['A', 'B', 'C'];
      worker.failing.add('B');
      const id = start(['A', 'B'], { songBlocks: true });
      await runPlaylistImport(id);
      const { songs } = await loadDifferentSongs(id);
      worker.failing.clear();
      const { opened, release } = gate();
      vi.mocked(api.importClassTracks).mockImplementationOnce(async () => {
        await opened;
        throw new api.ApiError(
          'The class changed during import. Retry to use its current order.',
          'CONFLICT',
          409,
        );
      });
      const retrying = runPlaylistImport(id);
      await vi.waitFor(() => expect(getPlaylistImport(id)!.pending).toBeTruthy());
      const replacing = replacePlaylistImport(id, songs!.slice(2));
      release();
      const { id: next } = await replacing;
      await retrying;
      started.push(next!);
      await runPlaylistImport(next!);
      expect(states(id)).toEqual(['placed', 'dropped']);
      expect(inClass()).toEqual(['A', 'C']);
    });

    it('marks a deliberate second copy as in the class, and adds it', async () => {
      worker.place('A');
      playlist = ['A'];
      worker.failing.add('A');
      const id = start(['A']);
      await runPlaylistImport(id);
      expect(await list(id)).toEqual(['0 A ✓ in class']);
      worker.failing.clear();
      await chooseInstead(id, [0]);
      expect(inClass()).toEqual(['A', 'A']);
    });

    it('adds no second copy of a song that arrived while the list was open', async () => {
      playlist = ['A', 'B'];
      worker.failing.add('B');
      const id = start(playlist);
      await runPlaylistImport(id);
      const { songs } = await loadDifferentSongs(id);
      worker.failing.clear();
      worker.place('B');
      settleImports(USER, CLASS, worker.copies());
      const { id: next } = await replacePlaylistImport(id, songs!.slice(1));
      started.push(next!);
      await runPlaylistImport(next!);
      expect(states(next!)).toEqual(['covered']);
      expect(inClass()).toEqual(['A', 'B']);
    });

    it('adds no second copy when a Retry finishes while the list is open', async () => {
      playlist = ['A', 'B'];
      worker.failing.add('B');
      const id = start(playlist);
      await runPlaylistImport(id);
      const { songs } = await loadDifferentSongs(id);
      worker.failing.clear();
      const retrying = runPlaylistImport(id);
      const { id: next } = await replacePlaylistImport(id, songs!.slice(1));
      await retrying;
      started.push(next!);
      await runPlaylistImport(next!);
      expect(inClass()).toEqual(['A', 'B']);
    });

    it('starts one import when it is confirmed twice', async () => {
      playlist = ['A', 'B'];
      worker.failing.add('B');
      const id = start(playlist);
      await runPlaylistImport(id);
      const { songs } = await loadDifferentSongs(id);
      worker.failing.clear();
      const [first, second] = await Promise.all([
        replacePlaylistImport(id, songs!.slice(1)),
        replacePlaylistImport(id, songs!.slice(1)),
      ]);
      expect(second).toEqual(first);
      started.push(first.id!);
      await Promise.all([runPlaylistImport(first.id!), runPlaylistImport(second.id!)]);
      expect(inClass()).toEqual(['A', 'B']);
    });

    it.each(['lost-response', 'lost-request'] as const)(
      'confirms a %s first, and has nothing left to replace once it landed',
      async (fault: 'lost-response' | 'lost-request') => {
        playlist = ['A', 'B'];
        const id = start(playlist, { songBlocks: true });
        worker.fault = fault;
        await runPlaylistImport(id);
        expect(await loadDifferentSongs(id)).toMatchObject({ songs: null, message: null });
        expect(worker.writes[1]).toEqual(worker.writes[0]);
        worker.deliverLate();
        expect(states(id)).toEqual(['placed', 'placed']);
        expect(inClass()).toEqual(['A', 'B']);
        expect(api.listPlaylistTracks).not.toHaveBeenCalled();
      },
    );

    it.each([401, 403, 404, 429, 500])(
      'stops and keeps an uncertain write that a %i leaves unconfirmed',
      async (status: number) => {
        playlist = ['A', 'B'];
        const id = start(playlist);
        worker.fault = 'lost-response';
        await runPlaylistImport(id);
        vi.mocked(api.importClassTracks).mockRejectedValueOnce(
          new api.ApiError('No.', 'NO', status),
        );
        expect(await loadDifferentSongs(id)).toMatchObject({ songs: null, message: 'No.' });
        expect(getPlaylistImport(id)).toMatchObject({ error: 'No.' });
        expect(getPlaylistImport(id)!.pending).toBeTruthy();
      },
    );

    it('confirms a write that became uncertain while the list was open', async () => {
      playlist = ['A', 'B', 'C'];
      worker.failing.add('B');
      const id = start(['A', 'B']);
      await runPlaylistImport(id);
      const { songs } = await loadDifferentSongs(id);
      worker.failing.clear();
      worker.fault = 'lost-response';
      await runPlaylistImport(id);
      vi.mocked(api.importClassTracks).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      expect(await replacePlaylistImport(id, songs!.slice(1))).toMatchObject({ id: null });
      expect(openSongs(getPlaylistImport(id)!)).toHaveLength(1);
      const { id: next } = await replacePlaylistImport(id, songs!.slice(1));
      started.push(next!);
      await runPlaylistImport(next!);
      expect(inClass()).toEqual(['A', 'B', 'C']);
    });

    it('changes nothing when the class or the playlist can’t be read', async () => {
      playlist = ['A', 'B'];
      worker.failing.add('B');
      const id = start(playlist);
      await runPlaylistImport(id);
      vi.mocked(api.getRunPayload).mockRejectedValueOnce(new api.ApiError('Refused.', 'ERR', 503));
      expect(await loadDifferentSongs(id)).toMatchObject({ songs: null, message: 'Refused.' });
      vi.mocked(api.listPlaylistTracks).mockRejectedValueOnce(new Error('Provider down.'));
      expect(await loadDifferentSongs(id)).toMatchObject({
        songs: null,
        message: 'Couldn’t load Ride. Provider down.',
      });
      expect(states(id)).toEqual(['placed', 'open']);
      expect((await loadDifferentSongs(id)).songs).toHaveLength(2);
    });

    it('starts nothing for another account', async () => {
      playlist = ['A'];
      worker.failing.add('A');
      const id = start(playlist);
      await runPlaylistImport(id);
      const { songs } = await loadDifferentSongs(id);
      const result = await replacePlaylistImport(id, songs!, () => false);
      expect(result).toMatchObject({ id: null, message: expect.stringMatching(/account changed/) });
      expect(states(id)).toEqual(['open']);
    });

    it('keeps the new import through a reload, and never the old one', async () => {
      playlist = ['A', 'B', 'C'];
      worker.failing = new Set(['B', 'C']);
      const id = start(['A', 'B'], { songBlocks: true });
      await runPlaylistImport(id);
      const next = await chooseInstead(id, [2]);
      expect(reload().map((record) => record.id)).toEqual([next]);
      worker.failing.clear();
      await runPlaylistImport(next);
      expect(inClass()).toEqual(['A', 'C']);
      expect(worker.writes.at(-1)).toMatchObject({ songBlocks: true });
    });

    it('stays in the plan block the first import was for', async () => {
      worker.place('A', 'block-1');
      playlist = ['A', 'B'];
      worker.failing.add('B');
      const id = start(['B'], { planBlockId: 'block-2' });
      await runPlaylistImport(id);
      worker.failing.clear();
      expect(await list(id)).toEqual(['0 A', '1 B ✓']);
      await chooseInstead(id, [0]);
      expect(worker.rows.map((row) => row.planBlockId)).toEqual(['block-1', 'block-2']);
    });
  });

  // PLAYLIST_IMPORT_ROUNDS=10000 runs more sequences, and PLAYLIST_IMPORT_SEED other ones.
  const rounds = Number(import.meta.env.PLAYLIST_IMPORT_ROUNDS) || 500;
  it(
    'holds its rules through random sequences',
    async () => {
      // A small seeded generator keeps a failure repeatable.
      let seed = Number(import.meta.env.PLAYLIST_IMPORT_SEED) || 330;
      const random = (n: number) => {
        seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
        return (seed >>> 8) % n;
      };
      for (let round = 0; round < rounds; round++) {
        // Let a long run report progress, or vitest gives up on this worker.
        if (round % 200 === 0) await new Promise((resolve) => setTimeout(resolve));
        reloadPlaylistImports();
        sessionStorage.clear();
        worker = new FakeWorker();
        started.length = 0;
        remembered.clear();
        const log: string[] = [];
        const imports: string[] = [];
        /** Imports the instructor dismissed or replaced. No other import may drop a song. */
        const closed = new Set<string>();
        const seenPlaced = new Set<string>();
        const removed = new Set<string>();
        const songs = ['A', 'B', 'C', 'D'];
        for (let step = 0; step < 14; step++) {
          const before = worker.rows.map((row) => row.id);
          const action = random(12);
          let moved = false;
          worker.failing = new Set(songs.filter(() => random(4) === 0));
          worker.fault = ([null, null, null, 'lost-response', 'lost-request'] as Fault[])[
            random(5)
          ]!;
          log.push(`${action}:${worker.fault ?? ''}:${[...worker.failing].join('')}`);
          if (action <= 1) {
            // The playlist changes every time, and only its unplaced songs offer Add.
            const known = placementsByRecording(worker.copies());
            const list = Array.from({ length: 1 + random(4) }, () => songs[random(4)]!);
            playlist = list;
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
            const id = imports[random(imports.length)]!;
            if ((await dismissPlaylistImport(id)).dismissed) closed.add(id);
          } else if (action === 5 && worker.rows.length > 0) {
            const gone = worker.rows[random(worker.rows.length)]!.id;
            worker.remove(gone);
            removed.add(gone);
          } else if (action === 6) {
            worker.place(songs[random(4)]!);
          } else if (action === 7) {
            worker.reorder([...worker.rows].reverse());
            moved = true;
          } else if (action === 8) {
            worker.deliverLate();
            settleImports(USER, CLASS, worker.copies());
          } else if (action === 9) {
            // A reload keeps the unfinished imports and forgets the rest.
            const kept = new Set(reload().map((record) => record.id));
            for (const id of imports) expect(kept.has(id)).toBe(isUnfinished(remembered.get(id)!));
            imports.splice(0, imports.length, ...imports.filter((id) => kept.has(id)));
          } else if (imports.length > 0) {
            // Choose different songs, from a playlist that may have changed.
            const id = imports[random(imports.length)]!;
            if (random(2) === 0)
              playlist = Array.from({ length: 1 + random(5) }, () => songs[random(4)]!);
            const { songs: offered } = await loadDifferentSongs(id);
            if (offered) {
              expect(
                offered
                  .filter((entry) => entry.unfinished)
                  .map((e) => e.candidate.title)
                  .sort(),
              )
                // prettier-ignore
                .toEqual(
                  openSongs(getPlaylistImport(id)!)
                    .map((e) => e.candidate.title)
                    .sort(),
                );
              // Each row knows every copy in the class, so a checked one is always a new copy.
              for (const entry of offered)
                expect(entry.confirmedPlacementIds).toEqual(
                  worker.rows
                    .filter((row) => worker.recording(row) === entry.candidate.title)
                    .map((row) => row.id),
                );
              // The class and the import can change while the list is open.
              const during = random(6);
              log.push(`during ${during}`);
              let retrying: Promise<unknown> = Promise.resolve();
              if (during === 0) worker.place(songs[random(4)]!);
              if (during === 1 && worker.rows.length > 0) {
                const gone = worker.rows[random(worker.rows.length)]!.id;
                worker.remove(gone);
                removed.add(gone);
              }
              if (during === 2) {
                worker.reorder([...worker.rows].reverse());
                moved = true;
              }
              if (during === 3) retrying = runPlaylistImport(id);
              if (random(2) === 0) settleImports(USER, CLASS, worker.copies());
              worker.fault = ([null, null, 'lost-response', 'lost-request'] as Fault[])[random(4)]!;
              const chosen = offered.filter((entry) =>
                random(3) === 0 ? !entry.unfinished : entry.unfinished,
              );
              if (chosen.length > 0) {
                const [replaced, again] = await Promise.all([
                  replacePlaylistImport(id, chosen),
                  replacePlaylistImport(id, chosen),
                ]);
                if (replaced.id) {
                  expect(again.id).toBe(replaced.id);
                  closed.add(id);
                  started.push(replaced.id);
                  imports.push(replaced.id);
                  expect(openSongs(getPlaylistImport(id)!)).toEqual([]);
                  expect(getPlaylistImport(replaced.id)!.songs.map((e) => e.candidate)).toEqual(
                    chosen.map((entry) => entry.candidate),
                  );
                  await runPlaylistImport(replaced.id);
                } else expect(replaced.message).toBeTruthy();
              }
              await retrying;
            }
          }
          remember();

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
              if (entry.state === 'covered' || entry.state === 'dropped')
                expect(ids, context).not.toContain(entry.id);
            }
            // One copy settles one song.
            const covers = record.songs.flatMap((entry) => entry.coveredBy ?? []);
            expect(new Set(covers).size, context).toBe(covers.length);
            if (!closed.has(id))
              expect(
                record.songs.some((entry) => entry.state === 'dropped'),
                context,
              ).toBe(false);
          }
        }
        // With everything working again, one Retry finishes each import and loses nothing.
        worker.fault = null;
        worker.failing.clear();
        for (const id of imports) {
          await runPlaylistImport(id);
          const record = getPlaylistImport(id)!;
          const context = `round ${round}, finishing: ${log.join(' ')}`;
          expect(isUnfinished(record), context).toBe(false);
          expect(worker.unasked, context).toEqual([]);
          for (const entry of record.songs)
            if (entry.state === 'placed' && !removed.has(entry.id))
              expect(
                worker.rows.some((row) => row.id === entry.id),
                context,
              ).toBe(true);
        }
      }
    },
    Math.max(60_000, rounds * 60),
  );
});
