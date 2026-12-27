// @vitest-environment jsdom
/**
 * RF-325: starting a class from Songs by Move creates one class per placement, keeps it
 * when the copy fails, and never pulls the instructor away after the dialog closes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ClassListItem, RunPayload, SongByMove } from '@ritmofit/shared';
import { Dashboard } from './Dashboard.js';
import * as api from '../lib/api.js';
import { settleAppRouteForTests } from '../lib/app-route.js';

vi.mock('../lib/api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof api>();
  return { ...vi.mockObject(actual), ApiError: actual.ApiError };
});
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, vi.fn()],
    offlineReady: [false, vi.fn()],
    updateServiceWorker: vi.fn(),
  }),
}));
vi.mock('../lib/auth-client.js', () => ({ authClient: { signOut: vi.fn() } }));

const uuid = (tail: string) => `00000000-0000-4000-8000-${tail.padStart(12, '0')}`;
const MOVE = uuid('e1');
const HOME = uuid('a1'); // the class whose Builder opened the dialog
const MONDAY = uuid('d1'); // "Anthem" placed in Monday Power
const FRIDAY = uuid('d2'); // "Anthem" placed in Friday Burn
const OTHER = uuid('d3'); // "Second Song" placed in Monday Power
const BORROWED = uuid('d4'); // someone else's "Borrowed" placed in Monday Power
const SOURCE = uuid('b1'); // Monday Power, which holds every source placement here

function listItem(id: string, title: string, tags: string[] = []): ClassListItem {
  return {
    id,
    ownerUserId: 'me',
    title,
    description: null,
    template: 'cycle',
    status: 'draft',
    visibility: 'private',
    timelineMode: 'sequential',
    targetDurationMs: null,
    scaffoldRecipeId: null,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: null,
    featuredCategory: null,
    coverImageUrl: null,
    tags,
    accessLevel: 'owner',
    trackCount: 0,
    totalDurationMs: 0,
    albumArtUrls: [],
  };
}

function song(trackId: string, title: string, placements: [string, string][]): SongByMove {
  return {
    track: {
      id: trackId,
      ownerUserId: 'me',
      title,
      artist: 'DJ Test',
      albumArtUrl: null,
      durationMs: 180000,
      displayBpm: 128,
      isrc: null,
      createdAt: 1,
      updatedAt: 1,
    },
    placements: placements.map(([classTrackId, classTitle]) => ({
      classId: SOURCE,
      classTitle,
      classTrackId,
      anchorMs: 60000,
      intensity: 'hard',
    })),
  };
}

const songs = [
  song(uuid('f1'), 'Anthem', [
    [MONDAY, 'Monday Power'],
    [FRIDAY, 'Friday Burn'],
  ]),
  song(uuid('f2'), 'Second Song', [[OTHER, 'Monday Power']]),
  song(uuid('f9'), 'Borrowed', [[BORROWED, 'Monday Power']]),
];
songs[2]!.track.ownerUserId = 'someone-else';

type Entry = RunPayload['tracks'][number];
let nextRow = 0;

/** One placement as the run payload reports it, with its own cue and moves. */
function entry(sourceId: string, over: Partial<Entry> = {}): Entry {
  const { track } = songs.find((s) => s.placements.some((p) => p.classTrackId === sourceId))!;
  const row = () => uuid(`9${(nextRow++).toString(16).padStart(4, '0')}`);
  const at = { beat: null, bar: null };
  return {
    classTrackId: sourceId,
    position: 0,
    displayBpm: 128,
    displayRpm: null,
    holdCount: null,
    intensity: 'hard',
    startOffsetMs: 0,
    clipStartMs: 0,
    beatAnchorMs: 0,
    notes: null,
    track: {
      id: track.id,
      title: track.title,
      artist: track.artist!,
      durationMs: 180000,
      baseDurationMs: 180000,
      albumArtUrl: null,
    },
    providerRefs: [],
    cues: [
      {
        ...at,
        id: row(),
        anchorMs: 30000,
        text: `Cue of ${sourceId}`,
        color: null,
        durationMs: null,
        bpm: null,
        intensity: null,
        position: 0,
      },
    ],
    moves: [{ ...at, id: row(), anchorMs: 60000, name: 'Climb', intensity: 'hard' }],
    ...over,
  };
}

/** The saved rows: what the server holds, whatever the client was told. */
let library: ClassListItem[];
let saved: Map<string, { sourceId: string | null; entry: Entry }[]>;

/** What POST /class-tracks/:id/copy saves: new row IDs, and a new track ID for a foreign song. */
function save(sourceId: string, classId: string) {
  const copy = entry(sourceId, { classTrackId: uuid(`8${nextRow++}`) });
  if (sourceId === BORROWED) copy.track.id = uuid('fa');
  add(classId, copy, sourceId);
}

/** A song added by hand from another tab: no cues and no moves. */
const addByHand = (classId: string, likeId: string) =>
  add(classId, entry(likeId, { classTrackId: uuid(`7${nextRow++}`), cues: [], moves: [] }));

function add(classId: string, row: Entry, sourceId: string | null = null) {
  saved.get(classId)!.push({ sourceId, entry: row });
  library = library.map((c) => (c.id === classId ? { ...c, trackCount: c.trackCount + 1 } : c));
}

const startedClasses = () => library.filter((c) => c.id !== HOME);
const copiesIn = (classId: string) => saved.get(classId)!.map((row) => row.sourceId);

function gate() {
  let open!: () => void;
  let fail!: (reason: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}

/** Hold the next copy until the test lets it through or fails it. */
function holdNextCopy() {
  const held = gate();
  vi.mocked(api.copyClassTrack).mockImplementationOnce(
    async (sourceId: string, classId: string) => {
      await held.promise;
      save(sourceId, classId);
      return {} as never;
    },
  );
  return held;
}

beforeEach(() => {
  library = [listItem(HOME, 'Home Class', ['Climb'])];
  saved = new Map([[HOME, []]]);
  vi.mocked(api.listClasses).mockImplementation(
    async (_limit?: number, _cursor?: string, tag?: string) => ({
      items: library.filter((c) => !tag || c.tags.includes(tag)),
      nextCursor: null,
    }),
  );
  vi.mocked(api.createClass).mockImplementation(async (body: { title: string }) => {
    const cls = listItem(uuid(`c${library.length}`), body.title);
    library = [...library, cls];
    saved.set(cls.id, []);
    return cls as never;
  });
  vi.mocked(api.copyClassTrack).mockImplementation(async (sourceId: string, classId: string) => {
    save(sourceId, classId);
    return {} as never;
  });
  vi.mocked(api.listClassTracks).mockImplementation(
    async (classId: string) =>
      (saved.get(classId) ?? []).map((row) => ({
        id: row.entry.classTrackId,
        trackId: row.entry.track.id,
      })) as never,
  );
  vi.mocked(api.getRunPayload).mockImplementation(async (classId: string) => {
    const tracks =
      classId === SOURCE
        ? [MONDAY, FRIDAY, OTHER, BORROWED].map((id) => entry(id))
        : (saved.get(classId) ?? []).map((row) => row.entry);
    return {
      schemaVersion: 1,
      class: {
        id: classId,
        title: library.find((c) => c.id === classId)?.title ?? 'Monday Power',
        template: 'cycle',
        targetDurationMs: null,
        timelineMode: 'sequential',
        totalDurationMs: tracks.length * 180000,
      },
      tracks,
      sections: [],
    };
  });
  vi.mocked(api.getClass).mockImplementation(
    async (classId: string) =>
      (library.find((c) => c.id === classId) ?? listItem(classId, 'Monday Power')) as never,
  );
  vi.mocked(api.markClassOpened).mockResolvedValue({ lastOpenedAt: null } as never);
  vi.mocked(api.listMoves).mockResolvedValue([
    { id: MOVE, name: 'Climb', description: null, template: null, createdAt: 1, updatedAt: 1 },
  ]);
  vi.mocked(api.listUserMoves).mockResolvedValue([]);
  vi.mocked(api.songsByMove).mockResolvedValue(songs);
  vi.mocked(api.listConnections).mockResolvedValue([]);
  vi.mocked(api.listClassPlanBlocks).mockResolvedValue([]);
});

afterEach(async () => {
  cleanup();
  await settleAppRouteForTests();
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/');
});

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
const dialog = () => screen.findByRole('dialog', { name: 'Songs by move' });
const dialogGone = () =>
  waitFor(() => expect(screen.queryByRole('dialog', { name: 'Songs by move' })).toBeNull());
const startButton = (title: string, from = 'Monday Power') =>
  screen.findByRole<HTMLButtonElement>('button', {
    name: `Start a new class from ${title} in ${from}`,
  });
const card = (title: string) => screen.queryByRole('button', { name: new RegExp(`^${title}`) });
const path = () => window.location.pathname;

async function openSongsByMove() {
  fireEvent.click(await screen.findByRole('button', { name: 'Movement pairing' }));
  const picker = within(await dialog()).getByRole('combobox');
  await screen.findByRole('option', { name: 'Climb' });
  fireEvent.change(picker, { target: { value: `m:${MOVE}` } });
  await startButton('Anthem');
}

/** Open Home Class in Builder, optionally through the Climb tag filter, then the dialog. */
async function openFromBuilder({ tag = false } = {}) {
  const view = render(<Dashboard userId="me" userName="Tester" />);
  if (tag) {
    fireEvent.click(await screen.findByRole('button', { name: '#Climb' }));
    await waitFor(() => expect(vi.mocked(api.listClasses).mock.calls.at(-1)?.[2]).toBe('Climb'));
  }
  await waitFor(() => expect(card('Home Class')).toBeTruthy());
  fireEvent.click(card('Home Class')!);
  await openSongsByMove();
  expect(path()).toBe(`/classes/${HOME}`);
  return view;
}

const closeDialog = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Close songs by move dialog' }));

describe('RF-325 a failed copy keeps one class', () => {
  it('fills the same class on retry, and leaves one class after two failed copies', async () => {
    vi.mocked(api.copyClassTrack)
      .mockRejectedValueOnce(new Error('Copy failed'))
      .mockRejectedValueOnce(new Error('Copy failed again'));
    await openFromBuilder();

    fireEvent.click(await startButton('Anthem'));
    expect((await screen.findByRole('alert')).textContent).toBe('Copy failed');
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Copy failed again');
    expect(startedClasses()).toHaveLength(1);
    expect(path()).toBe(`/classes/${HOME}`);

    fireEvent.click(await startButton('Anthem'));
    await dialogGone();
    const [only, ...rest] = startedClasses();
    expect(rest).toEqual([]);
    expect(copiesIn(only!.id)).toEqual([MONDAY]);
    expect(api.createClass).toHaveBeenCalledTimes(1);
    expect(api.deleteClass).not.toHaveBeenCalled();
    await waitFor(() => expect(path()).toBe(`/classes/${only!.id}`));
  });

  it('gives another placement of the same song, and another song, their own classes', async () => {
    vi.mocked(api.copyClassTrack)
      .mockRejectedValueOnce(new Error('First failed'))
      .mockRejectedValueOnce(new Error('Second failed'))
      .mockRejectedValueOnce(new Error('Third failed'));
    await openFromBuilder();

    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('First failed');
    fireEvent.click(await startButton('Anthem', 'Friday Burn'));
    await screen.findByText('Second failed');
    fireEvent.click(await startButton('Second Song'));
    await screen.findByText('Third failed');
    expect(startedClasses().map((c) => c.title)).toEqual(['Anthem', 'Anthem', 'Second Song']);

    // Each retry still finds its own class.
    fireEvent.click(await startButton('Anthem', 'Friday Burn'));
    await dialogGone();
    expect(startedClasses().map((c) => copiesIn(c.id))).toEqual([[], [FRIDAY], []]);
  });

  it('shows the kept class in Classes without a reload', async () => {
    vi.mocked(api.copyClassTrack).mockRejectedValueOnce(new Error('Copy failed'));
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Copy failed');
    closeDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    await waitFor(() => expect(card('Anthem')).toBeTruthy());
  });
});

describe('RF-325 a retry reads the kept class first', () => {
  it('opens the class without a second copy when only the response was lost', async () => {
    vi.mocked(api.copyClassTrack).mockImplementationOnce(
      async (sourceId: string, classId: string) => {
        save(sourceId, classId);
        throw new Error('Response lost');
      },
    );
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Response lost');

    fireEvent.click(await startButton('Anthem'));
    await dialogGone();
    const [only] = startedClasses();
    expect(startedClasses()).toHaveLength(1);
    expect(copiesIn(only!.id)).toEqual([MONDAY]);
    expect(api.copyClassTrack).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(path()).toBe(`/classes/${only!.id}`));
  });

  it('recognizes a lost copy of a song from someone else’s library', async () => {
    vi.mocked(api.copyClassTrack).mockImplementationOnce(
      async (sourceId: string, classId: string) => {
        save(sourceId, classId);
        throw new Error('Response lost');
      },
    );
    await openFromBuilder();
    fireEvent.click(await startButton('Borrowed'));
    await screen.findByText('Response lost');
    fireEvent.click(await startButton('Borrowed'));
    await dialogGone();
    expect(api.copyClassTrack).toHaveBeenCalledTimes(1);
    expect(startedClasses().map((c) => copiesIn(c.id))).toEqual([[BORROWED]]);
  });

  it.each([
    ['a foreign song, when the class holds an unrelated song', 'Borrowed', BORROWED, OTHER],
    ['a foreign song, when it was added by hand', 'Borrowed', BORROWED, BORROWED],
    ['an own song, when the class holds an unrelated song', 'Anthem', MONDAY, OTHER],
    ['an own song, when it was added by hand', 'Anthem', MONDAY, MONDAY],
  ])(
    'still copies %s',
    async (_case: string, title: string, sourceId: string, handAdded: string) => {
      vi.mocked(api.copyClassTrack).mockRejectedValueOnce(new Error('Copy failed'));
      await openFromBuilder();
      fireEvent.click(await startButton(title));
      await screen.findByText('Copy failed');
      const [only] = startedClasses();
      addByHand(only!.id, handAdded);

      fireEvent.click(await startButton(title));
      await dialogGone();
      expect(startedClasses()).toHaveLength(1);
      expect(copiesIn(only!.id)).toEqual([null, sourceId]);
    },
  );

  it('copies nothing when the source cannot be read, and remembers the class', async () => {
    vi.mocked(api.copyClassTrack).mockRejectedValueOnce(new Error('Copy failed'));
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Copy failed');
    const read = vi.mocked(api.getRunPayload).getMockImplementation()!;
    vi.mocked(api.getRunPayload).mockImplementation(async (classId: string) => {
      if (classId === SOURCE) throw new api.ApiError('Source gone.', 'NOT_FOUND', 404);
      return read(classId);
    });
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Source gone.');
    expect(api.copyClassTrack).toHaveBeenCalledTimes(1);

    vi.mocked(api.getRunPayload).mockImplementation(read);
    fireEvent.click(await startButton('Anthem'));
    await dialogGone();
    expect(startedClasses().map((c) => copiesIn(c.id))).toEqual([[MONDAY]]);
  });

  it('copies nothing and shows the error when that read fails', async () => {
    vi.mocked(api.copyClassTrack).mockRejectedValueOnce(new Error('Copy failed'));
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Copy failed');

    vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error('Read failed'));
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Read failed');
    expect(api.copyClassTrack).toHaveBeenCalledTimes(1);
    expect(startedClasses()).toHaveLength(1);
    expect(path()).toBe(`/classes/${HOME}`);

    // The class is still remembered.
    fireEvent.click(await startButton('Anthem'));
    await dialogGone();
    expect(startedClasses().map((c) => copiesIn(c.id))).toEqual([[MONDAY]]);
  });
});

describe('RF-325 the kept class changes elsewhere', () => {
  it('starts afresh on the try after a read says the kept class was deleted', async () => {
    vi.mocked(api.copyClassTrack).mockRejectedValueOnce(new Error('Copy failed'));
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Copy failed');

    library = library.filter((c) => c.id === HOME); // deleted from another tab
    vi.mocked(api.getRunPayload).mockRejectedValueOnce(
      new api.ApiError('Not found.', 'NOT_FOUND', 404),
    );
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Not found.');
    expect(startedClasses()).toHaveLength(0);
    expect(api.copyClassTrack).toHaveBeenCalledTimes(1);

    fireEvent.click(await startButton('Anthem'));
    await dialogGone();
    expect(startedClasses().map((c) => copiesIn(c.id))).toEqual([[MONDAY]]);
  });
});

describe('RF-325 a start that ends after closing', () => {
  /** Fail once, retry with the copy held, close, and open the kept class in Builder. */
  async function openKeptClassDuringRetry() {
    vi.mocked(api.copyClassTrack).mockRejectedValueOnce(new Error('Copy failed'));
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await screen.findByText('Copy failed');
    const reply = gate();
    vi.mocked(api.copyClassTrack).mockImplementationOnce(
      async (sourceId: string, classId: string) => {
        await reply.promise.finally(() => save(sourceId, classId));
        return {} as never;
      },
    );
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalledTimes(2));
    closeDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    await waitFor(() => expect(card('Anthem')).toBeTruthy());
    fireEvent.click(card('Anthem')!);
    await screen.findByRole('button', { name: 'Movement pairing' }); // still empty
    return reply;
  }
  const builderHasSong = () =>
    waitFor(() => expect(screen.queryByRole('button', { name: 'Movement pairing' })).toBeNull());

  it('refreshes the kept class open in Builder when the copy lands', async () => {
    const reply = await openKeptClassDuringRetry();
    await act(async () => reply.open());
    await builderHasSong();
  });

  it('refreshes the kept class open in Builder when the copy lands but its response is lost', async () => {
    const reply = await openKeptClassDuringRetry();
    await act(async () => reply.fail(new Error('Response lost')));
    await screen.findByText('Couldn’t copy the song into “Anthem”. Response lost');
    await builderHasSong();
  });

  it('clears its own page error when a new start begins', async () => {
    const first = holdNextCopy();
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalled());
    closeDialog();
    await act(async () => first.fail(new Error('Copy failed')));
    await screen.findByText(/^Couldn’t copy the song/);

    const second = holdNextCopy();
    await openSongsByMove();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(screen.queryByText(/^Couldn’t copy the song/)).toBeNull());
    await act(async () => second.open());
    await dialogGone();
  });

  it('leaves a page error from something else alone', async () => {
    await openFromBuilder();
    vi.mocked(api.getClass).mockRejectedValueOnce(new Error('Class did not open'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Monday Power' })[0]!);
    await dialogGone();
    await screen.findByText('Class did not open');
    const held = holdNextCopy();
    await openSongsByMove();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalled());
    expect(screen.getByText('Class did not open')).toBeTruthy();
    await act(async () => held.open());
  });

  it('stays put when the dialog closes during the create request', async () => {
    const held = gate();
    const create = vi.mocked(api.createClass).getMockImplementation()!;
    vi.mocked(api.createClass).mockImplementationOnce(async (body: { title: string }) => {
      await held.promise;
      return create(body);
    });
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.createClass).toHaveBeenCalled());
    closeDialog();
    await act(async () => held.open());
    await screen.findByText('Class created: Anthem');
    expect(startedClasses().map((c) => copiesIn(c.id))).toEqual([[MONDAY]]);
    expect(path()).toBe(`/classes/${HOME}`);
  });

  it('shows the page error when the create request fails after closing', async () => {
    const held = gate();
    vi.mocked(api.createClass).mockImplementationOnce(async () => {
      await held.promise;
      return undefined as never;
    });
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.createClass).toHaveBeenCalled());
    closeDialog();
    await act(async () => held.fail(new Error('Create failed')));
    await screen.findByText('Create failed');
    expect(api.copyClassTrack).not.toHaveBeenCalled();
    expect(path()).toBe(`/classes/${HOME}`);
  });

  it.each([true, false])(
    'stays put when the dialog closes during the pre-copy read (read succeeds: %s)',
    async (succeeds: boolean) => {
      vi.mocked(api.copyClassTrack).mockRejectedValueOnce(new Error('Copy failed'));
      await openFromBuilder();
      fireEvent.click(await startButton('Anthem'));
      await screen.findByText('Copy failed');
      const [only] = startedClasses();
      const held = gate();
      const read = vi.mocked(api.getRunPayload).getMockImplementation()!;
      vi.mocked(api.getRunPayload).mockClear();
      vi.mocked(api.getRunPayload).mockImplementationOnce(async (classId: string) => {
        await held.promise;
        return read(classId);
      });
      fireEvent.click(await startButton('Anthem'));
      await waitFor(() => expect(api.getRunPayload).toHaveBeenCalledWith(only!.id));
      closeDialog();
      await act(async () => (succeeds ? held.open() : held.fail(new Error('Read failed'))));
      await screen.findByText(
        succeeds ? 'Class created: Anthem' : 'Couldn’t copy the song into “Anthem”. Read failed',
      );
      expect(copiesIn(only!.id)).toEqual(succeeds ? [MONDAY] : []);
      expect(startedClasses()).toHaveLength(1);
      expect(path()).toBe(`/classes/${HOME}`);
    },
  );
});

describe('RF-325 the account ends mid-start', () => {
  it.each(['lands', 'fails'])(
    'says nothing to the next account when the copy %s',
    async (end: string) => {
      const held = holdNextCopy();
      const view = await openFromBuilder();
      fireEvent.click(await startButton('Anthem'));
      await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalled());
      view.rerender(<Dashboard userId="another" userName="Other" />);
      await dialogGone();
      const before = path();
      await act(async () => (end === 'lands' ? held.open() : held.fail(new Error('Copy failed'))));
      await settle();
      expect(screen.queryByText(/Class created|Couldn’t copy|Copy failed/)).toBeNull();
      expect(path()).toBe(before);
    },
  );

  it('sends no copy after signing out during the create request', async () => {
    const held = gate();
    const create = vi.mocked(api.createClass).getMockImplementation()!;
    vi.mocked(api.createClass).mockImplementationOnce(async (body: { title: string }) => {
      await held.promise;
      return create(body);
    });
    const view = await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.createClass).toHaveBeenCalled());
    view.unmount();
    await act(async () => held.open());
    await settle();
    expect(api.copyClassTrack).not.toHaveBeenCalled();
  });
});

describe('RF-325 one start at a time', () => {
  it('ignores a same-render double click and every other song until the first ends', async () => {
    const held = holdNextCopy();
    await openFromBuilder();
    const anthem = await startButton('Anthem');
    const friday = await startButton('Anthem', 'Friday Burn');
    const second = await startButton('Second Song');
    // One act, so React has not re-rendered (or disabled anything) between the clicks.
    act(() => {
      anthem.click();
      anthem.click();
      friday.click();
      second.click();
    });
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalledTimes(1));
    expect(anthem.textContent).toBe('Starting…');
    expect([friday.textContent, second.textContent]).toEqual(['Start a class', 'Start a class']);
    expect([anthem, friday, second].map((b) => b.disabled)).toEqual([true, true, true]);

    // A new search does not reset the guard.
    fireEvent.change(within(await dialog()).getByRole('combobox'), { target: { value: '' } });
    fireEvent.change(within(await dialog()).getByRole('combobox'), {
      target: { value: `m:${MOVE}` },
    });
    expect((await startButton('Second Song')).disabled).toBe(true);

    await act(async () => held.open());
    await dialogGone();
    expect(startedClasses().map((c) => c.title)).toEqual(['Anthem']);
    expect(copiesIn(startedClasses()[0]!.id)).toEqual([MONDAY]);
  });
});

describe('RF-325 closing the dialog mid-start', () => {
  it('finishes quietly, says Class created and leaves the tag filter alone', async () => {
    const held = holdNextCopy();
    await openFromBuilder({ tag: true });
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalled());
    closeDialog();
    await act(async () => held.open());

    await screen.findByText('Class created: Anthem');
    await settle();
    expect(path()).toBe(`/classes/${HOME}`);
    expect(copiesIn(startedClasses()[0]!.id)).toEqual([MONDAY]);

    // The new class is untagged, so it shows once the instructor clears the filter.
    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    const tag = await screen.findByRole('button', { name: '#Climb' });
    expect(tag.getAttribute('aria-pressed')).toBe('true');
    expect(card('Anthem')).toBeNull();
    expect(card('Home Class')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(card('Anthem')).toBeTruthy());
  });

  it('adds the finished class to Classes without a reload', async () => {
    const held = holdNextCopy();
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalled());
    closeDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    expect(card('Anthem')).toBeNull();
    await act(async () => held.open());
    await waitFor(() => expect(card('Anthem')).toBeTruthy());
    expect(path()).toBe('/');
  });

  it('shows the page error and keeps the class when the copy fails', async () => {
    const held = holdNextCopy();
    await openFromBuilder({ tag: true });
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalled());
    closeDialog();
    await act(async () => held.fail(new Error('Copy failed')));

    await screen.findByText('Couldn’t copy the song into “Anthem”. Copy failed');
    await settle();
    expect(screen.queryByText('Class created: Anthem')).toBeNull();
    expect(path()).toBe(`/classes/${HOME}`);
    expect(startedClasses()).toHaveLength(1);
    expect(api.deleteClass).not.toHaveBeenCalled();
    expect(vi.mocked(api.listClasses).mock.calls.at(-1)?.[2]).toBe('Climb');
  });

  it('does not close a dialog opened after the first one', async () => {
    const held = holdNextCopy();
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalled());
    closeDialog();
    await openSongsByMove();
    await act(async () => held.open());
    await screen.findByText('Class created: Anthem');
    await settle();
    expect(screen.queryByRole('dialog', { name: 'Songs by move' })).toBeTruthy();
    expect(path()).toBe(`/classes/${HOME}`);
  });

  it('stays with an existing class chosen while a start runs', async () => {
    const held = holdNextCopy();
    await openFromBuilder();
    fireEvent.click(await startButton('Anthem'));
    await waitFor(() => expect(api.copyClassTrack).toHaveBeenCalled());

    // Its detail is still loading, so the dialog is still up when the start ends.
    const detail = gate();
    vi.mocked(api.listClassTracks).mockImplementationOnce(async () => {
      await detail.promise;
      return [];
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Monday Power' })[0]!);
    await waitFor(() => expect(path()).toBe(`/classes/${SOURCE}`));
    await act(async () => held.open());
    await screen.findByText('Class created: Anthem');
    await act(async () => detail.open());
    await dialogGone();
    expect(path()).toBe(`/classes/${SOURCE}`);
  });
});

describe('RF-325 today’s behavior', () => {
  it('a successful start clears the tag filter, opens the new class and shows no notice', async () => {
    await openFromBuilder({ tag: true });
    fireEvent.click(await startButton('Anthem'));
    await dialogGone();
    const [only] = startedClasses();
    await waitFor(() => expect(path()).toBe(`/classes/${only!.id}`));
    expect(copiesIn(only!.id)).toEqual([MONDAY]);
    expect(screen.queryByText('Class created: Anthem')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    await waitFor(() => expect(card('Anthem')).toBeTruthy());
    expect(
      (await screen.findByRole('button', { name: '#Climb' })).getAttribute('aria-pressed'),
    ).toBe('false');
  });

  it('opening an existing class creates and copies nothing', async () => {
    await openFromBuilder();
    fireEvent.click(screen.getAllByRole('button', { name: 'Monday Power' })[0]!);
    await dialogGone();
    expect(path()).toBe(`/classes/${SOURCE}`);
    expect(api.createClass).not.toHaveBeenCalled();
    expect(api.copyClassTrack).not.toHaveBeenCalled();
  });
});
