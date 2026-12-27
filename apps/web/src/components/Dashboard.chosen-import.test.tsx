// @vitest-environment jsdom
/**
 * RF-326: an import of chosen songs and the class's own Saved playlists agree. Choosing some
 * of a playlist never reads as "the playlist changed", never hides the other songs, and a
 * retry or a confirmation places no song twice. A small in-memory Worker holds the rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
let rows: { id: string; trackId: string }[];
let receipts: Set<string>;
/** Songs whose import fails, and whether the next saved write loses its response. */
let failing: Set<string>;
let loseResponse: boolean;

const saved = () => rows.map((row) => row.trackId);
const listed = () =>
  rows.map((row, position) => ({ ...row, classId: CLASS, position, updatedAt: 1 })) as never;

beforeEach(() => {
  created = false;
  rows = [];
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
      const known = new Map([...rows, ...body.placements].map((row) => [row.id, row.trackId]));
      rows = body.orderedIds.map((id: string) => ({ id, trackId: known.get(id)! }));
    }
    if (loseResponse) {
      loseResponse = false;
      throw new TypeError('response lost');
    }
    return listed();
  });
  vi.mocked(api.getRunPayload).mockImplementation(
    async () =>
      ({
        schemaVersion: 1,
        class: {
          id: CLASS,
          title: 'Ride',
          template: 'cycle',
          targetDurationMs: null,
          timelineMode: 'sequential',
          totalDurationMs: rows.length * 180_000,
        },
        tracks: rows.map((row, position) => ({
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
      }) as never,
  );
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
  await screen.findByRole('region', { name: 'Class builder' });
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

describe('RF-326 a partly failed import of chosen songs', () => {
  it.each([5, 17])(
    'lists all %i songs in Saved playlists and can add the rest',
    async (length: number) => {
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
      expect(saved()).toEqual(['s2', `s${length}`]);
      // Songs that were never chosen are not imported along the way.
      expect(vi.mocked(api.importTrack).mock.calls.map((call: unknown[]) => call[1])).toEqual([
        's2',
        's4',
        `s${length}`,
      ]);
    },
  );

  it.each([5, 17])(
    'retries the failed song of %i once, in playlist order',
    async (length: number) => {
      failing.add('s2');
      await createFrom(length, [1, 2, 4]);
      expect(saved()).toEqual(['s1', 's4']);
      failing.clear();
      fireEvent.click(retryFailed());
      await screen.findByText('All 3 tracks imported into Ride.');
      expect(saved()).toEqual(['s1', 's2', 's4']);
      await openSavedPlaylists();
      await openRideInClass();
    },
  );

  it('places the song once when it was added from Saved playlists before the retry', async () => {
    failing.add('s4');
    await createFrom(5, [2, 4]);
    failing.clear();
    await openSavedPlaylists();
    await openRideInClass();
    fireEvent.click(await addButton(4));
    await isAdded(4);
    fireEvent.click(retryFailed());
    await screen.findByText('All 2 tracks imported into Ride.');
    expect(saved()).toEqual(['s2', 's4']);
  });

  it('adds one song to a rearranged class without offering every song left', async () => {
    failing.add('s4');
    await createFrom(5, [1, 2, 4]);
    rows.reverse();
    await openSavedPlaylists();
    await openRideInClass();
    expect(screen.queryByRole('button', { name: 'Add remaining songs at end' })).toBeNull();
    fireEvent.click(await addButton(5));
    await isAdded(5);
    expect(saved()).toEqual(['s2', 's1', 's5']);
  });

  it('lists every song after a reload', async () => {
    failing.add('s4');
    await createFrom(5, [2, 4]);
    await reload();
    await openSavedPlaylists();
    await openRideInClass();
    await isAdded(2);
  });
});

describe('RF-326 chosen songs whose import response was lost', () => {
  it.each([
    ['5 songs', 5, []],
    ['17 songs', 17, []],
    ['5 songs, one of them unavailable', 5, ['s4']],
  ] as const)(
    'can be confirmed after a reload, from %s',
    async (_name: string, length: number, unavailable: readonly string[]) => {
      failing = new Set(unavailable);
      loseResponse = true;
      await createFrom(length, [2, 3, 4]);
      const original = structuredClone(vi.mocked(api.importClassTracks).mock.calls[0]![1]);
      const placed = saved();
      await reload();
      await openSavedPlaylists();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Review unconfirmed import from Ride' }),
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm previous import' }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Confirm previous import' })).toBeNull(),
      );
      expect(api.importClassTracks).toHaveBeenCalledTimes(2);
      expect(vi.mocked(api.importClassTracks).mock.calls[1]![1]).toEqual(original);
      expect(saved()).toEqual(placed);

      await backAndReopen();
      fireEvent.click(await addButton(5));
      await isAdded(5);
      expect(saved()).toEqual([...placed, 's5']);
    },
  );

  it('can be confirmed from the import message', async () => {
    loseResponse = true;
    await createFrom(5, [2, 4]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm previous import' }));
    await screen.findByText('All 2 tracks imported into Ride.');
    expect(saved()).toEqual(['s2', 's4']);
    await openSavedPlaylists();
    await openRideInClass();
  });
});

describe('RF-326 imports that must not change', () => {
  it('offers the whole playlist again after every chosen song arrived', async () => {
    await createFrom(5, [2, 4]);
    await openSavedPlaylists();
    await openRideInClass();
    expect(screen.getByRole('button', { name: 'Import all 5 tracks from Ride' })).toBeTruthy();
  });

  it('still says so when a playlist really changed after a whole import partly failed', async () => {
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
    expect(saved()).toEqual(['s1', 's2', 's3']);
  });
});
