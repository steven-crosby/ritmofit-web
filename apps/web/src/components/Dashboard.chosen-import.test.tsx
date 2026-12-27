// @vitest-environment jsdom
/**
 * RF-326: an import of chosen songs and the class's own Saved playlists agree. Choosing some
 * of a playlist never reads as "the playlist changed", never hides the other songs, and a
 * retry or a confirmation places no song twice. In that class the bulk button of Saved
 * playlists only opens the picker. A small in-memory Worker holds the rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ClassListItem, MusicConnectionView, TrackSearchResult } from '@ritmofit/shared';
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

type ImportBody = Parameters<typeof api.importClassTracks>[1];

const CLASS = '00000000-0000-4000-8000-000000000326';
const CHANGED = /This playlist changed after the import started/;

const cls: ClassListItem = {
  id: CLASS,
  ownerUserId: 'me',
  title: 'Ride',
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
  tags: [],
  accessLevel: 'owner',
  trackCount: 0,
  totalDurationMs: 0,
  albumArtUrls: [],
};

const spotify: MusicConnectionView = {
  id: 'conn-spotify',
  userId: 'me',
  provider: 'spotify',
  providerUserId: 'u',
  scope: 'user-library-read streaming',
  expiresAt: null,
  createdAt: 1,
  updatedAt: 1,
};

const songs = (count: number): TrackSearchResult[] =>
  Array.from({ length: count }, (_, index) => ({
    provider: 'spotify',
    providerTrackId: `s${index + 1}`,
    providerUri: null,
    title: `Song ${index + 1}`,
    artist: 'Fixture',
    durationMs: 180_000,
    albumArtUrl: null,
  }));

/** What the Worker holds: the playlist, the class rows and the receipts it has answered. */
let playlist: TrackSearchResult[];
let created: boolean;
let rows: { id: string; trackId: string; block: number | null }[];
/** What the class payload read does: answer, fail, never answer, or answer with no songs. */
let payload: 'ready' | 'missing' | 'slow' | 'stale';
let receipts: Set<string>;
/** Songs whose import fails, and whether the next saved write loses its response. */
let failing: Set<string>;
let loseResponse: boolean;

const saved = () => rows.map((row) => row.trackId);
/**
 * The order the real Worker saves (apps/api/src/lib/ordered-class-import.ts). Song blocks are
 * appended whatever `orderedIds` says; other songs follow it, but after every song in a block.
 */
function place(body: ImportBody) {
  const known = new Set(rows.map((row) => row.id));
  const added = body.placements.filter(({ id }: { id: string }) => !known.has(id));
  if (body.songBlocks) {
    const last = Math.max(-1, ...rows.map((row) => row.block ?? -1));
    rows = [
      ...rows,
      ...added.map((row: { id: string; trackId: string }, index: number) => ({
        ...row,
        block: last + 1 + index,
      })),
    ];
    return;
  }
  const all = new Map(
    [
      ...rows,
      ...added.map((row: { id: string; trackId: string }) => ({ ...row, block: null })),
    ].map((row) => [row.id, row]),
  );
  const rank = (row: { block: number | null }) => row.block ?? Number.MAX_SAFE_INTEGER;
  rows = body.orderedIds.map((id: string) => all.get(id)!).sort((a, b) => rank(a) - rank(b));
}
/** Drag the last song to the front; its block moves with it, as the reorder route does. */
function rearrange() {
  rows = [rows.at(-1)!, ...rows.slice(0, -1)].map((row, block) => ({ ...row, block }));
}
const listed = () =>
  rows.map((row, position) => ({ ...row, classId: CLASS, position, updatedAt: 1 })) as never;

beforeEach(() => {
  created = false;
  rows = [];
  payload = 'ready';
  receipts = new Set();
  failing = new Set();
  loseResponse = false;
  window.sessionStorage.clear();
  vi.mocked(api.listClasses).mockImplementation(async () => ({
    items: created ? [cls] : [],
    nextCursor: null,
  }));
  vi.mocked(api.createClass).mockImplementation(async () => {
    created = true;
    return cls as never;
  });
  vi.mocked(api.getClass).mockResolvedValue(cls as never);
  vi.mocked(api.markClassOpened).mockResolvedValue({ lastOpenedAt: null } as never);
  vi.mocked(api.listConnections).mockResolvedValue([spotify]);
  vi.mocked(api.listClassPlanBlocks).mockResolvedValue([]);
  vi.mocked(api.listMoves).mockResolvedValue([]);
  vi.mocked(api.listUserMoves).mockResolvedValue([]);
  vi.mocked(api.listPlaylists).mockImplementation(async () => [
    {
      provider: 'spotify',
      playlistId: 'ride',
      providerUri: null,
      name: 'Ride',
      ownerName: 'Fixture',
      trackCount: playlist.length,
      coverImageUrl: null,
    },
  ]);
  vi.mocked(api.listPlaylistTracks).mockImplementation(async () => playlist);
  vi.mocked(api.importTrack).mockImplementation(async (_provider: string, id: string) => {
    if (failing.has(id)) throw new Error('Song is unavailable.');
    return { id, durationMs: 180_000 } as never;
  });
  vi.mocked(api.listClassTracks).mockImplementation(async () => listed());
  vi.mocked(api.importClassTracks).mockImplementation(async (_id: string, body: ImportBody) => {
    if (!receipts.has(body.operationId)) {
      receipts.add(body.operationId);
      place(body);
    }
    if (loseResponse) {
      loseResponse = false;
      throw new TypeError('response lost');
    }
    return listed();
  });
  vi.mocked(api.getRunPayload).mockImplementation(async () => {
    if (payload === 'missing') throw new Error('no payload');
    if (payload === 'slow') await new Promise(() => {});
    const shown = payload === 'stale' ? [] : rows;
    return {
      schemaVersion: 1,
      class: {
        id: CLASS,
        title: 'Ride',
        template: 'cycle',
        targetDurationMs: null,
        timelineMode: 'sequential',
        totalDurationMs: shown.length * 180_000,
      },
      tracks: shown.map((row, position) => ({
        classTrackId: row.id,
        position,
        displayBpm: null,
        displayRpm: null,
        holdCount: null,
        intensity: 'mod',
        startOffsetMs: position * 180_000,
        clipStartMs: 0,
        beatAnchorMs: 0,
        notes: null,
        track: {
          id: row.trackId,
          title: `Song ${row.trackId.slice(1)}`,
          artist: 'Fixture',
          durationMs: 180_000,
          baseDurationMs: 180_000,
          albumArtUrl: null,
        },
        providerRefs: [{ provider: 'spotify', providerTrackId: row.trackId, providerUri: null }],
        cues: [],
        moves: [],
      })),
      sections: [],
    } as never;
  });
});

afterEach(async () => {
  cleanup();
  await settleAppRouteForTests();
  vi.resetAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

/** Start a class from these positions of a playlist this long, or from all of it. */
async function createFrom(length: number, positions?: number[]) {
  playlist = songs(length);
  await submit(positions);
  await screen.findByRole('region', { name: 'Class builder' });
}

async function submit(positions?: number[]) {
  const { length } = playlist;
  render(<Dashboard userId="me" userName="Tester" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Open Ride,/ }));
  const start = await screen.findByRole<HTMLButtonElement>('button', {
    name: 'Start class from Ride',
  });
  await waitFor(() => expect(start.disabled).toBe(false));
  if (positions) {
    fireEvent.click(length > 15 ? start : screen.getByRole('button', { name: /^Choose songs/ }));
    const boxes = within(screen.getByRole('dialog', { name: 'Choose songs' })).getAllByRole(
      'checkbox',
    ) as HTMLInputElement[];
    for (const box of boxes) if (box.checked) fireEvent.click(box);
    for (const position of positions) fireEvent.click(boxes[position - 1]!);
    fireEvent.click(screen.getByRole('button', { name: /^Create class from/ }));
  } else fireEvent.click(start);
}

/** A new tab session's page load: only sessionStorage and the address survive. */
async function reload() {
  cleanup();
  await settleAppRouteForTests();
  window.history.replaceState(null, '', `/classes/${CLASS}`);
  render(<Dashboard userId="me" userName="Tester" />);
  await screen.findByRole('region', { name: 'Class builder' });
}

async function openSavedPlaylists() {
  fireEvent.click(await screen.findByRole('button', { name: 'Add a playlist' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Spotify' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Saved playlists' }));
}

const songList = () => screen.findByRole('list', { name: 'Songs' });
/** Open the playlist in the class. Every song must be listed, under no false claim. */
async function openRideInClass() {
  fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await waitFor(() => expect(screen.queryByText(/^Loading tracks from/)).toBeNull());
  expect(screen.queryByText(CHANGED)).toBeNull();
  expect(within(await songList()).getAllByRole('listitem')).toHaveLength(playlist.length);
}
const addButton = (position: number) =>
  screen.findByRole<HTMLButtonElement>('button', { name: `Add Song ${position} by Fixture` });
const isAdded = (position: number) =>
  screen.findByRole('button', { name: `Song ${position} — Added` });
const retryFailed = () => screen.getByRole('button', { name: 'Retry 1 failed' });
async function backAndReopen() {
  fireEvent.click(screen.getByRole('button', { name: 'Back to playlists' }));
  await openRideInClass();
}

const bulk = (label: string) => screen.queryByRole('button', { name: `${label} from Ride` });
const isChanged = () => screen.queryByText(CHANGED) != null;
const noOrderWarning = () => expect(screen.queryByText(/Your class order changed/)).toBeNull();
const lastSong = () => `s${playlist.length}`;
const chooseSongs = () => screen.queryByRole('dialog', { name: 'Choose songs' });
/** Let every write that a tap could have started reach the mocked API. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
const writes = () =>
  vi.mocked(api.importTrack).mock.calls.length + vi.mocked(api.importClassTracks).mock.calls.length;
/** The primary button beside the playlist name, whatever it says. */
const bulkButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: / from Ride( added)?$/ });
const outcome = () => screen.queryByText(/^Added (all )?\d+/)?.textContent ?? null;
const FAILED_ONE = 'Added 0 of 1 track. 1 couldn’t be added. Choose songs to try again.';

/** The core rule: one tap writes nothing, ticks nothing and only opens the picker. */
async function openChooser() {
  const button = bulkButton();
  const before = writes();
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await settle();
  expect(writes()).toBe(before);
  const chooser = within(chooseSongs()!);
  expect(chooser.queryAllByRole('checkbox', { checked: true })).toEqual([]);
  expect(button.textContent).toBe('Choose songs');
  expect(button.getAttribute('aria-label')).toBe('Choose songs from Ride');
  return chooser;
}
type Chooser = Awaited<ReturnType<typeof openChooser>>;
const offered = (chooser: Chooser) =>
  chooser.getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'));
async function importTicked(chooser: Chooser, ...positions: number[]) {
  for (const position of positions)
    fireEvent.click(chooser.getByRole('checkbox', { name: new RegExp(`^${position}\\. `) }));
  fireEvent.click(chooser.getByRole('button', { name: /^Import \d+ songs?$/ }));
  await settle();
}
const pick = async (...positions: number[]) => importTicked(await openChooser(), ...positions);

const DETAILS = ['ready', 'missing', 'slow', 'stale'] as const;
type Details = (typeof DETAILS)[number];
/** Add the fifth song by its row, so the class reads its details again and gets this answer. */
async function rereadDetails(state: Details) {
  const reads = vi.mocked(api.getRunPayload).mock.calls.length;
  payload = state;
  fireEvent.click(await addButton(5));
  await isAdded(5);
  await waitFor(() =>
    expect(vi.mocked(api.getRunPayload).mock.calls.length).toBeGreaterThan(reads),
  );
  await settle();
}
/** Add a song through Search, the other way into the same class. */
async function addFromSearch(position: number) {
  const song = playlist[position - 1]!;
  vi.mocked(api.searchProvider).mockResolvedValue([song]);
  vi.mocked(api.addTrack).mockImplementation(async (_id: string, body: { trackId: string }) => {
    rows = [...rows, { id: 'from-search', trackId: body.trackId, block: null }];
    return { id: 'from-search' } as never;
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Add a playlist' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Spotify' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Search' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: song.title } });
  fireEvent.click(await addButton(position));
  await isAdded(position);
  await settle();
}

describe.each([5, 17])('RF-326 a partly failed choice from %i songs', (length: number) => {
  it('lists every song in Saved playlists and adds only the one asked for', async () => {
    failing.add('s4');
    await createFrom(length, [2, 4]);
    expect(
      screen.getByText('1 of 2 tracks imported into Ride. 1 still needs attention.'),
    ).toBeTruthy();
    await openSavedPlaylists();
    await openRideInClass();
    await isAdded(2);
    for (const position of [1, 3, 4, 5]) expect((await addButton(position)).disabled).toBe(false);
    fireEvent.click(await addButton(length));
    await isAdded(length);
    expect(saved()).toEqual(['s2', lastSong()]);
    expect(vi.mocked(api.importTrack).mock.calls.map((call: unknown[]) => call[1])).toEqual([
      's2',
      's4',
      lastSong(),
    ]);
  });

  it('retries the failed song once, after the songs already in blocks', async () => {
    failing.add('s2');
    await createFrom(length, [1, 2, 4]);
    expect(saved()).toEqual(['s1', 's4']);
    failing.clear();
    fireEvent.click(retryFailed());
    await screen.findByText('All 3 tracks imported into Ride.');
    expect(saved()).toEqual(['s1', 's4', 's2']);
    // The Worker's own order must not read as a rearranged class.
    await openSavedPlaylists();
    await openRideInClass();
    noOrderWarning();
    fireEvent.click(await addButton(3));
    await isAdded(3);
    expect(saved()).toEqual(['s1', 's4', 's2', 's3']);
  });

  it.each(DETAILS)(
    'never retries in one tap, and adds only the song ticked, with class details %s',
    async (state: Details) => {
      failing.add('s4');
      await createFrom(length, [2, 4]);
      failing.clear();
      await openSavedPlaylists();
      await openRideInClass();
      await rereadDetails(state);
      const chooser = await openChooser();
      expect(offered(chooser).slice(0, 3)).toEqual(['1. Song 1', '3. Song 3', '4. Song 4']);
      expect(saved()).toEqual(['s2', 's5']);
      await importTicked(chooser, 4);
      await isAdded(4);
      expect(saved()).toEqual(['s2', 's5', 's4']);
      expect(outcome()).toBe('Added all 1 track.');
      // The songs never chosen are still missing, and still only offered.
      await openChooser();
    },
  );

  it.each(DETAILS)(
    'adds no second copy of a failed choice since added from Search, with class details %s',
    async (state: Details) => {
      failing.add('s4');
      await createFrom(length, [2, 4]);
      failing.clear();
      payload = state;
      await addFromSearch(4);
      fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
      await openRideInClass();
      const chooser = await openChooser();
      expect(saved()).toEqual(['s2', 's4']);
      expect(offered(chooser)).toContain(
        state === 'ready' ? '4. Song 4, already in class' : '4. Song 4',
      );
      await importTicked(chooser, 3);
      expect(saved()).toEqual(['s2', 's4', 's3']);
    },
  );

  it.each(DETAILS)(
    'offers a removed song without adding it back, with class details %s',
    async (state: Details) => {
      await createFrom(length, [2, 3, 4]);
      rows = rows.filter((row) => row.trackId !== 's2');
      await openSavedPlaylists();
      await openRideInClass();
      await rereadDetails(state);
      expect(
        screen.getByText(
          'Some previously added songs were removed from this class. Use Add to add them again.',
        ),
      ).toBeTruthy();
      const chooser = await openChooser();
      // While the reread is still out, the class shows the details it had before the removal.
      expect(offered(chooser)[1]).toBe(
        state === 'slow' ? '2. Song 2, already in class' : '2. Song 2',
      );
      await importTicked(chooser, 1);
      expect(saved()).toEqual(['s3', 's4', 's5', 's1']);
      fireEvent.click(await addButton(2));
      await isAdded(2);
      expect([...saved()].sort()).toEqual(['s1', 's2', 's3', 's4', 's5']);
    },
  );

  it('never leaves a success line up after a later pick or row Add fails', async () => {
    failing.add('s4');
    await createFrom(length, [2, 4]);
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    expect(outcome()).toBeNull();
    await pick(4);
    expect(outcome()).toBe('Added all 1 track.');
    failing.add('s5');
    await pick(5);
    expect(outcome()).toBe(FAILED_ONE);
    fireEvent.click(await addButton(1));
    await isAdded(1);
    expect(outcome()).toBe('Added all 1 track.');
    fireEvent.click(await addButton(5));
    await settle();
    expect(outcome()).toBe(FAILED_ONE);
    await pick(3, 5);
    expect(outcome()).toBe('Added 1 of 2 tracks. 1 couldn’t be added. Choose songs to try again.');
    expect(saved()).toHaveLength(4);
    // Leaving the playlist ends the report.
    await backAndReopen();
    expect(outcome()).toBeNull();
  });

  it('confirms a pick whose response was lost, and reports no outcome for it', async () => {
    await createFrom(length, [2, 3]);
    await openSavedPlaylists();
    await openRideInClass();
    loseResponse = true;
    await pick(4);
    expect(outcome()).toBeNull();
    expect(screen.queryByRole('button', { name: / from Ride( added)?$/ })).toBeNull();
    const original = structuredClone(vi.mocked(api.importClassTracks).mock.lastCall![1]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm previous import' }));
    await isAdded(4);
    expect(vi.mocked(api.importClassTracks).mock.lastCall![1]).toEqual(original);
    expect(saved()).toEqual(['s2', 's3', 's4']);
    expect(outcome()).toBeNull();
    await openChooser();
  });

  it('places the song once when Saved playlists added it before the retry', async () => {
    failing.add('s4');
    await createFrom(length, [2, 4]);
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(await addButton(4));
    await isAdded(4);
    fireEvent.click(retryFailed());
    await screen.findByText('All 2 tracks imported into Ride.');
    expect(saved()).toEqual(['s2', 's4']);
  });

  it('still retries from the import message after another song was added', async () => {
    failing.add('s2');
    await createFrom(length, [1, 2, 4]);
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(await addButton(3));
    await isAdded(3);
    fireEvent.click(retryFailed());
    await screen.findByText('All 3 tracks imported into Ride.');
    expect(saved()).toEqual(['s1', 's4', 's3', 's2']);
  });

  it('adds at the end of a rearranged class, from the message and from Saved playlists', async () => {
    failing.add('s4');
    await createFrom(length, [1, 2, 4]);
    failing.clear();
    rearrange();
    await openSavedPlaylists();
    await openRideInClass();
    noOrderWarning();
    fireEvent.click(await addButton(5));
    await isAdded(5);
    expect(saved()).toEqual(['s2', 's1', 's5']);
    rearrange();
    fireEvent.click(retryFailed());
    await screen.findByText('All 3 tracks imported into Ride.');
    expect(saved()).toEqual(['s5', 's2', 's1', 's4']);
  });

  it('sends an added song at its playlist position when the class follows the import', async () => {
    failing.add('s2');
    await createFrom(length, [1, 2, 4]);
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(await addButton(5));
    await isAdded(5);
    fireEvent.click(await addButton(2));
    await isAdded(2);
    const body: ImportBody = vi.mocked(api.importClassTracks).mock.lastCall![1];
    const byId = new Map(rows.map((row) => [row.id, row.trackId]));
    expect(body.orderedIds.map((id: string) => byId.get(id))).toEqual(['s1', 's2', 's4', 's5']);
    // The Worker keeps songs in blocks first, then honours that order.
    expect(saved()).toEqual(['s1', 's4', 's2', 's5']);
  });

  it('follows a playlist that really changed once the choice has settled', async () => {
    failing.add('s4');
    await createFrom(length, [2, 4]);
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(await addButton(4));
    await isAdded(4);
    playlist = songs(length + 1).slice(1);
    await backAndReopen();
    await isAdded(2);
    await isAdded(4);
    expect((await addButton(length + 1)).disabled).toBe(false);
    await openChooser();
  });

  it('follows a playlist that changed before the choice settled, without holding it', async () => {
    failing.add('s4');
    await createFrom(length, [2, 4]);
    failing.clear();
    playlist = songs(length + 1).slice(1);
    await openSavedPlaylists();
    await openRideInClass();
    await isAdded(2);
    expect((await addButton(length + 1)).disabled).toBe(false);
    await openChooser();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(retryFailed());
    await screen.findByText('All 2 tracks imported into Ride.');
    expect(saved()).toEqual(['s2', 's4']);
    // Both songs are recognised as placed, whichever list saved them.
    await backAndReopen();
    await isAdded(2);
    await isAdded(4);
  });

  it('retries from the message a song that left the playlist', async () => {
    failing.add('s1');
    await createFrom(length, [1, 2]);
    failing.clear();
    playlist = songs(length).slice(1);
    await openSavedPlaylists();
    await openRideInClass();
    await openChooser();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(retryFailed());
    await screen.findByText('All 2 tracks imported into Ride.');
    expect(saved()).toEqual(['s2', 's1']);
    fireEvent.click(await addButton(3));
    await isAdded(3);
    expect([...saved()].sort()).toEqual(['s1', 's2', 's3']);
  });

  it.each(['ready', 'missing', 'stale'] as const)(
    'adds nothing after a reload mid-import until a song is ticked, with class details %s',
    async (state: Details) => {
      playlist = songs(length);
      vi.mocked(api.importTrack).mockImplementationOnce(() => new Promise<never>(() => {}));
      await submit([2, 4]);
      await waitFor(() => expect(api.importTrack).toHaveBeenCalledTimes(2));
      payload = state;
      await reload();
      await openSavedPlaylists();
      await openRideInClass();
      const chooser = await openChooser();
      expect(saved()).toEqual([]);
      expect(offered(chooser)).toHaveLength(length);
      await importTicked(chooser, 2, 4);
      expect(saved()).toEqual(['s2', 's4']);
      expect(outcome()).toBe('Added all 2 tracks.');
    },
  );
});

/** Open the unconfirmed import row and confirm it. The bulk action must wait for that. */
async function confirmInClass() {
  await openSavedPlaylists();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review unconfirmed import from Ride' }),
  );
  const confirm = await screen.findByRole('button', { name: 'Confirm previous import' });
  expect(screen.queryByRole('button', { name: /from Ride$/ })).toBeNull();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Confirm previous import' })).toBeNull(),
  );
}

describe.each([5, 17])('RF-326 a choice from %i songs left unconfirmed', (length: number) => {
  it.each([
    ['every song available', 'ready', []],
    ['one song unavailable', 'ready', ['s4']],
    ['one song unavailable and no payload', 'missing', ['s4']],
    ['one song unavailable and a stale payload', 'stale', ['s4']],
  ] as const)(
    'confirms the exact request after a reload, with %s',
    async (_name: string, state: 'ready' | 'missing' | 'stale', unavailable: readonly string[]) => {
      failing = new Set(unavailable);
      loseResponse = true;
      payload = state;
      await createFrom(length, [2, 3, 4]);
      const original = structuredClone(vi.mocked(api.importClassTracks).mock.calls[0]![1]);
      const placed = saved();
      await reload();
      await confirmInClass();
      expect(vi.mocked(api.importClassTracks).mock.calls[1]![1]).toEqual(original);
      expect(saved()).toEqual(placed);

      failing.clear();
      rearrange();
      const order = saved();
      await backAndReopen();
      noOrderWarning();
      if (unavailable.length) {
        await pick(4);
        await isAdded(4);
        order.push('s4');
      }
      expect(saved()).toEqual(order);
      await openChooser();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(await addButton(5));
      await isAdded(5);
      expect(saved()).toEqual([...order, 's5']);
    },
  );

  it.each([true, false])(
    'confirms after a reload with the request in flight (it arrived: %s)',
    async (arrived: boolean) => {
      playlist = songs(length);
      vi.mocked(api.importClassTracks).mockImplementationOnce(
        async (_id: string, body: ImportBody) => {
          if (arrived) {
            receipts.add(body.operationId);
            place(body);
          }
          return new Promise<never>(() => {});
        },
      );
      await submit([2, 4]);
      await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
      await reload();
      await confirmInClass();
      expect(saved()).toEqual(['s2', 's4']);
      await backAndReopen();
      await openChooser();
    },
  );

  it('can be confirmed from the import message', async () => {
    loseResponse = true;
    await createFrom(length, [2, 4]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm previous import' }));
    await screen.findByText('All 2 tracks imported into Ride.');
    expect(saved()).toEqual(['s2', 's4']);
    await openSavedPlaylists();
    await openRideInClass();
    await isAdded(2);
  });
});

describe('RF-326 choosing more songs after the choice arrived', () => {
  it.each(['ready', 'missing'] as const)(
    'adds only the songs ticked in the picker with the payload %s',
    async (state: 'ready' | 'missing') => {
      payload = state;
      await createFrom(5, [2, 4]);
      await openSavedPlaylists();
      await openRideInClass();
      const chooser = await openChooser();
      // Songs already placed are not offered, and the rest keep their playlist position.
      expect(offered(chooser)).toEqual(['1. Song 1', '3. Song 3', '5. Song 5']);
      await importTicked(chooser, 3);
      await isAdded(3);
      expect(saved()).toEqual(['s2', 's4', 's3']);
      for (const position of [1, 5]) {
        fireEvent.click(await addButton(position));
        await isAdded(position);
      }
      expect(screen.getByText('All 5 added')).toBeTruthy();
      expect(bulkButton().disabled).toBe(true);
    },
  );

  it('leaves a chosen song out once the instructor removed it from the class', async () => {
    failing.add('s4');
    await createFrom(5, [2, 3, 4]);
    failing.clear();
    rows = rows.filter((row) => row.trackId !== 's2');
    await openSavedPlaylists();
    await openRideInClass();
    await pick(4);
    await isAdded(4);
    expect(saved()).toEqual(['s3', 's4']);
    fireEvent.click(await addButton(2));
    await isAdded(2);
    expect(saved()).toEqual(['s3', 's4', 's2']);
  });

  it('tells two copies of one recording apart', async () => {
    playlist = songs(5);
    playlist[2] = { ...playlist[0]! };
    failing.add('s2');
    await submit([2, 3]);
    await screen.findByRole('region', { name: 'Class builder' });
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    // Only the third row, the chosen copy, is added.
    const items = within(await songList()).getAllByRole('listitem');
    expect(within(items[0]!).getByRole('button', { name: /^Add Song 1/ })).toBeTruthy();
    expect(within(items[2]!).getByRole('button', { name: 'Song 1 — Added' })).toBeTruthy();
    const chooser = await openChooser();
    expect(offered(chooser)).toEqual([
      '1. Song 1, already in class',
      '2. Song 2',
      '4. Song 4',
      '5. Song 5',
    ]);
    await importTicked(chooser, 2);
    await isAdded(2);
    expect(saved()).toEqual(['s1', 's2']);
    fireEvent.click(await addButton(1));
    await waitFor(() => expect(saved()).toEqual(['s1', 's2', 's1']));
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
  });
});

it('RF-326 offers the whole playlist in a new tab, which holds no choice, as main does', async () => {
  await createFrom(5, [2, 4]);
  window.sessionStorage.clear();
  await reload();
  await openSavedPlaylists();
  await openRideInClass();
  const before = writes();
  fireEvent.click(bulk('Import all 5 tracks')!);
  const boxes = within(chooseSongs()!).getAllByRole<HTMLInputElement>('checkbox');
  // Songs already in the class are marked and left unticked; the rest start ticked.
  expect(boxes.map((box) => box.checked)).toEqual([true, false, true, false, true]);
  expect(boxes[1]!.getAttribute('aria-label')).toBe('2. Song 2, already in class');
  expect(writes()).toBe(before);
});

it('RF-326 adds one copy when the playlist drops the copy that was not chosen', async () => {
  playlist = songs(5);
  playlist[2] = { ...playlist[0]! };
  failing.add('s1');
  await submit([2, 3]);
  await screen.findByRole('region', { name: 'Class builder' });
  failing.clear();
  playlist = playlist.slice(1);
  await openSavedPlaylists();
  await openRideInClass();
  fireEvent.click(await addButton(1));
  await isAdded(1);
  fireEvent.click(retryFailed());
  await screen.findByText('All 2 tracks imported into Ride.');
  expect(saved()).toEqual(['s2', 's1']);
});

// These run unchanged against origin/main's components too.
describe('imports without a choice behave as on main', () => {
  it('says so when a playlist really changed after a whole import partly failed', async () => {
    failing.add('s2');
    await createFrom(3);
    playlist = songs(4);
    await openSavedPlaylists();
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText(CHANGED)).toBeTruthy();
  });

  it('retries a whole import from Saved playlists under the same song ids', async () => {
    failing.add('s2');
    await createFrom(3);
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(await addButton(2));
    await isAdded(2);
    fireEvent.click(retryFailed());
    await screen.findByText('All 3 tracks imported into Ride.');
    expect(saved()).toEqual(['s1', 's3', 's2']);
  });

  it('retries a whole import in one tap without the payload', async () => {
    failing.add('s2');
    payload = 'missing';
    await createFrom(3);
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(bulk('Retry 1 remaining track')!);
    await screen.findByText('All 3 added');
    expect(saved()).toEqual(['s1', 's3', 's2']);
  });

  it('asks before retrying a whole import into a rearranged class', async () => {
    failing.add('s3');
    await createFrom(3);
    failing.clear();
    rearrange();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(await screen.findByRole('button', { name: 'Add remaining songs at end' }));
    await isAdded(3);
    expect(saved()).toEqual(['s2', 's1', 's3']);
  });

  it('confirms a whole import after a reload', async () => {
    loseResponse = true;
    await createFrom(3);
    await reload();
    await openSavedPlaylists();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review unconfirmed import from Ride' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm previous import' }));
    await screen.findByText('All 3 added');
    expect(saved()).toEqual(['s1', 's2', 's3']);
  });

  it('imports a whole playlist into an existing class, then a picked part of a long one', async () => {
    created = true;
    playlist = songs(5);
    await reload();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(bulk('Import all 5 tracks')!);
    await screen.findByText('All 5 added');
    expect(saved()).toEqual(['s1', 's2', 's3', 's4', 's5']);

    rows = [];
    window.sessionStorage.clear();
    playlist = songs(17);
    await reload();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(bulk('Import all 17 tracks')!);
    const dialog = within(screen.getByRole('dialog', { name: 'Choose songs' }));
    expect(dialog.getAllByRole('checkbox', { checked: true })).toHaveLength(15);
    fireEvent.click(dialog.getByRole('button', { name: 'Import 15 songs' }));
    await isAdded(15);
    expect(bulk('Retry 2 remaining tracks')).toBeTruthy();
  });

  it('reads a partly failed choice stored by main as it does today', async () => {
    created = true;
    playlist = songs(17);
    rows = [{ id: 'placed', trackId: 's2', block: 0 }];
    const entry = (id: string, position: number, added: boolean) => ({
      id,
      candidate: playlist[position - 1]!,
      added,
    });
    window.sessionStorage.setItem(
      `ritmo-import:${CLASS}:class:spotify:ride`,
      JSON.stringify({
        entries: [entry('placed', 2, true), entry('missing', 4, false)],
        started: true,
      }),
    );
    await reload();
    await openSavedPlaylists();
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await waitFor(() => expect(isChanged()).toBe(true));
    expect(bulk('Retry 1 remaining track')).toBeTruthy();
  });
});
