// @vitest-environment jsdom
/**
 * RF-326: Music playlist detail offers "Choose songs" for a playlist of 2 to 15 songs, and
 * states the 15-song limit. Driven through the mounted Dashboard with a mocked API.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MusicConnectionView, TrackSearchResult } from '@ritmofit/shared';
import { Dashboard } from './Dashboard.js';
import * as api from '../lib/api.js';
import { settleAppRouteForTests } from '../lib/app-route.js';

vi.mock('../lib/api.js');
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, vi.fn()],
    offlineReady: [false, vi.fn()],
    updateServiceWorker: vi.fn(),
  }),
}));
vi.mock('../lib/auth-client.js', () => ({ authClient: { signOut: vi.fn() } }));

type Created = Awaited<ReturnType<typeof api.createClass>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

/** Songs 1 and 2 are the same recording, so only their position tells them apart. */
const songs = (count: number, prefix = 'Song'): TrackSearchResult[] =>
  Array.from({ length: count }, (_, index) => {
    const n = index === 1 ? 1 : index + 1;
    return {
      provider: 'spotify' as const,
      providerTrackId: `${prefix}-${n}`,
      providerUri: null,
      title: `${prefix} ${n}`,
      artist: 'Fixture',
      durationMs: 180_000,
      albumArtUrl: null,
    };
  });

const newClass = (title: string) =>
  ({
    id: '00000000-0000-4000-8000-000000000326',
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
    tags: [],
    coverImageUrl: null,
  }) as unknown as Created;

beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (k: string) => values.get(k) ?? null,
      key: (i: number) => Array.from(values.keys())[i] ?? null,
      removeItem: (k: string) => values.delete(k),
      setItem: (k: string, v: string) => values.set(k, String(v)),
    },
  });
  vi.mocked(api.listClasses).mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(api.listConnections).mockResolvedValue([spotify]);
  vi.mocked(api.listLikesPage).mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(api.createClass).mockImplementation(async (body: { title: string }) =>
    newClass(body.title),
  );
  vi.mocked(api.importTrack).mockImplementation(
    async (_p: string, id: string) => ({ id, durationMs: 180_000 }) as never,
  );
  vi.mocked(api.importClassTracks).mockResolvedValue([]);
  vi.mocked(api.listClassTracks).mockResolvedValue([]);
  vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
  vi.mocked(api.listClassPlanBlocks).mockResolvedValue([]);
  vi.mocked(api.getClassShelfPayload).mockRejectedValue(new Error('n/a'));
  vi.mocked(api.getMe).mockResolvedValue({
    id: 'me',
    email: 't@example.com',
    displayName: 'Tester',
    imageUrl: null,
  } as never);
});

afterEach(async () => {
  cleanup();
  await settleAppRouteForTests();
  vi.clearAllMocks();
  window.sessionStorage?.clear();
  window.history.replaceState(null, '', '/');
});

const browser = () => within(screen.getByRole('dialog', { name: 'Browse Spotify playlists' }));
const picker = () => within(screen.getByRole('dialog', { name: 'Choose songs' }));
const start = (name = 'Ride') =>
  browser().getByRole('button', { name: `Start class from ${name}` }) as HTMLButtonElement;
const choose = (name = 'Ride') =>
  browser().queryByRole('button', { name: `Choose songs from ${name}` }) as HTMLButtonElement;
const checked = () =>
  picker()
    .queryAllByRole('checkbox', { checked: true })
    .map((box) => box.getAttribute('aria-label'));

type Reply = () => Promise<TrackSearchResult[]>;

/** Open Music, then "Ride" from its library row. "Other" is a second saved playlist. */
async function openRide(ride: Reply, { count = 0, other }: { count?: number; other?: Reply } = {}) {
  vi.mocked(api.listPlaylists).mockResolvedValue(
    [
      { playlistId: 'ride', name: 'Ride', trackCount: count },
      { playlistId: 'other', name: 'Other', trackCount: 3 },
    ].map((row) => ({
      ...row,
      provider: 'spotify' as const,
      ownerName: 'Fixture',
      coverImageUrl: null,
    })) as never,
  );
  vi.mocked(api.listPlaylistTracks).mockImplementation((_p: string, id: string) =>
    id === 'ride' ? ride() : (other ?? (async () => songs(3, 'Other')))(),
  );
  render(<Dashboard userId="me" userName="Tester" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
  const row = await screen.findByRole('button', { name: /^Open Ride,/ });
  row.focus();
  fireEvent.click(row);
  await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
}

async function openRideOf(count: number) {
  await openRide(async () => songs(count), { count });
  await waitFor(() => expect(start().disabled).toBe(false));
}

/** Provider ids of the songs sent to the class, in the order the class will hold them. */
function sentSongs(call = 0) {
  const [, body] = vi.mocked(api.importClassTracks).mock.calls[call]!;
  expect(new Set(body.orderedIds).size).toBe(body.orderedIds.length);
  expect(body.placements).toHaveLength(body.orderedIds.length);
  return body.orderedIds.map(
    (id: string) => body.placements.find((row: { id: string }) => row.id === id)?.trackId,
  );
}

describe('RF-326 which playlists offer Choose songs', () => {
  it.each([2, 15])(
    'offers it for %i songs and opens with every song selected',
    async (count: number) => {
      await openRideOf(count);
      expect(choose().disabled).toBe(false);
      expect(choose().textContent).toBe('Choose songs');
      fireEvent.click(choose());
      expect(picker().getAllByRole('checkbox')).toHaveLength(count);
      expect(checked()).toHaveLength(count);
      expect(
        picker().getByRole('button', { name: `Create class from ${count} songs` }),
      ).toBeTruthy();
      expect(api.createClass).not.toHaveBeenCalled();
    },
  );

  it.each([1, 2, 15])('Start class imports the whole playlist of %i', async (count: number) => {
    await openRideOf(count);
    if (count === 1) expect(choose()).toBeNull();
    fireEvent.click(start());
    expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
    await screen.findByRole('region', { name: 'Class builder' });
    expect(sentSongs()).toEqual(songs(count).map((song) => song.providerTrackId));
  });

  it('gives 16 songs no second button: Start class opens the picker with the first 15', async () => {
    await openRideOf(16);
    expect(choose()).toBeNull();
    fireEvent.click(start());
    expect(picker().getAllByRole('checkbox')).toHaveLength(16);
    expect(checked()).toHaveLength(15);
    expect(api.createClass).not.toHaveBeenCalled();
  });

  it.each([1, 2, 16])(
    'states the limit before Start class and keeps "%i tracks"',
    async (count: number) => {
      await openRideOf(count);
      const limit = browser().getByText(/up to 15 songs/);
      expect(
        limit.compareDocumentPosition(start()) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        browser().getByText(`Fixture · ${count} ${count === 1 ? 'track' : 'tracks'}`),
      ).toBeTruthy();
    },
  );
});

describe('RF-326 creating from chosen songs', () => {
  it('sends only the chosen songs in playlist order, telling duplicates apart by position', async () => {
    await openRideOf(5);
    fireEvent.click(choose());
    // Clear everything, then choose song 4 before the second copy of song 1.
    for (const box of picker().getAllByRole('checkbox')) fireEvent.click(box);
    expect(
      (picker().getByRole('button', { name: 'Create class from 0 songs' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(picker().getByRole('checkbox', { name: '4. Song 4' }));
    fireEvent.click(picker().getByRole('checkbox', { name: '2. Song 1' }));
    expect(checked()).toEqual(['2. Song 1', '4. Song 4']);
    fireEvent.click(picker().getByRole('button', { name: 'Create class from 2 songs' }));

    await screen.findByRole('region', { name: 'Class builder' });
    expect(sentSongs()).toEqual(['Song-1', 'Song-4']);
    expect(vi.mocked(api.importTrack).mock.calls.map((call: unknown[]) => call[1])).toEqual([
      'Song-1',
      'Song-4',
    ]);
    expect(api.createClass).toHaveBeenCalledTimes(1);
    expect(api.listPlaylistTracks).toHaveBeenCalledTimes(1);
  });

  it('sends both copies of a recording as two songs', async () => {
    await openRideOf(3);
    fireEvent.click(choose());
    fireEvent.click(picker().getByRole('checkbox', { name: '3. Song 3' }));
    fireEvent.click(picker().getByRole('button', { name: 'Create class from 2 songs' }));
    await screen.findByRole('region', { name: 'Class builder' });
    expect(sentSongs()).toEqual(['Song-1', 'Song-1']);
  });

  it('restores the choice after a rejected create, by position', async () => {
    vi.mocked(api.createClass).mockRejectedValueOnce(new Error('Rejected create'));
    await openRideOf(4);
    fireEvent.click(choose());
    fireEvent.click(picker().getByRole('checkbox', { name: '1. Song 1' }));
    fireEvent.click(picker().getByRole('checkbox', { name: '3. Song 3' }));
    fireEvent.click(picker().getByRole('button', { name: 'Create class from 2 songs' }));
    expect((await browser().findByRole('alert')).textContent).toBe('Rejected create');
    expect(api.importClassTracks).not.toHaveBeenCalled();
    expect(start().disabled).toBe(false);

    fireEvent.click(choose());
    expect(checked()).toEqual(['2. Song 1', '4. Song 4']);
    fireEvent.click(picker().getByRole('button', { name: 'Create class from 2 songs' }));
    await screen.findByRole('region', { name: 'Class builder' });
    expect(sentSongs()).toEqual(['Song-1', 'Song-4']);
  });

  it('Start class still sends the whole playlist after a rejected choice', async () => {
    vi.mocked(api.createClass).mockRejectedValueOnce(new Error('Rejected create'));
    await openRideOf(3);
    fireEvent.click(choose());
    fireEvent.click(picker().getByRole('checkbox', { name: '3. Song 3' }));
    fireEvent.click(picker().getByRole('button', { name: 'Create class from 2 songs' }));
    await browser().findByRole('alert');
    fireEvent.click(start());
    await screen.findByRole('region', { name: 'Class builder' });
    expect(sentSongs()).toEqual(['Song-1', 'Song-1', 'Song-3']);
  });

  it('does not carry a rejected choice into another playlist', async () => {
    vi.mocked(api.createClass).mockRejectedValueOnce(new Error('Rejected create'));
    await openRideOf(3);
    fireEvent.click(choose());
    fireEvent.click(picker().getByRole('checkbox', { name: '1. Song 1' }));
    fireEvent.click(picker().getByRole('button', { name: 'Create class from 2 songs' }));
    await browser().findByRole('alert');
    fireEvent.click(browser().getByRole('button', { name: 'Back to playlists' }));
    fireEvent.click(browser().getByRole('button', { name: 'Open Other' }));
    await waitFor(() => expect(choose('Other')).toBeTruthy());
    fireEvent.click(choose('Other'));
    expect(checked()).toEqual(['1. Other 1', '2. Other 1', '3. Other 3']);
  });
});

describe('RF-326 focus', () => {
  it.each(['Cancel', 'Escape'])(
    '%s returns to the playlist with focus on Choose songs, then Close returns to its row',
    async (how: string) => {
      await openRideOf(3);
      choose().focus();
      fireEvent.click(choose());
      if (how === 'Cancel') fireEvent.click(picker().getByRole('button', { name: 'Cancel' }));
      else fireEvent.keyDown(picker().getAllByRole('checkbox')[0]!, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
      expect(browser().getByRole('heading', { name: 'Ride' })).toBeTruthy();
      expect(document.activeElement).toBe(choose());
      expect(api.createClass).not.toHaveBeenCalled();

      fireEvent.click(browser().getByRole('button', { name: 'Close playlist browser' }));
      expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Open Ride,/ }));
    },
  );

  it('returns focus to Start class when that opened the picker', async () => {
    await openRideOf(16);
    fireEvent.click(start());
    fireEvent.click(picker().getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(start());
  });

  it('puts Choose songs between Back to playlists and Start class', async () => {
    await openRideOf(3);
    const names = browser()
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(names.slice(-3)).toEqual(['Back to playlists', 'Choose songs', 'Start class']);
  });
});

describe('RF-326 states that cannot start a class', () => {
  it('offers no choice while loading or after a failed load, then offers it on Try again', async () => {
    const first = deferred<TrackSearchResult[]>();
    const ride = vi.fn<Reply>().mockReturnValueOnce(first.promise).mockResolvedValue(songs(3));
    await openRide(ride, { count: 3 });
    expect(browser().getByText('Loading playlist tracks...')).toBeTruthy();
    expect(choose()).toBeNull();
    expect(start().disabled).toBe(true);

    await act(async () => first.reject(new Error('provider unavailable')));
    expect(browser().getByRole('alert').textContent).toBe('provider unavailable');
    expect(choose()).toBeNull();
    expect(start().disabled).toBe(true);

    fireEvent.click(browser().getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(choose()).toBeTruthy());
  });

  it('offers no choice for an empty playlist', async () => {
    await openRide(async () => [], { count: 3 });
    await browser().findByText('No tracks found in this playlist.');
    expect(choose()).toBeNull();
    expect(start().disabled).toBe(true);
  });

  it('never offers a slow playlist’s songs under the next playlist', async () => {
    const ride = deferred<TrackSearchResult[]>();
    const other = deferred<TrackSearchResult[]>();
    await openRide(() => ride.promise, { count: 3, other: () => other.promise });
    fireEvent.click(browser().getByRole('button', { name: 'Back to playlists' }));
    fireEvent.click(browser().getByRole('button', { name: 'Open Other' }));
    await act(async () => ride.resolve(songs(3)));
    expect(choose('Other')).toBeNull();
    await act(async () => other.resolve(songs(2, 'Other')));
    fireEvent.click(choose('Other'));
    expect(checked()).toEqual(['1. Other 1', '2. Other 1']);
  });

  it.each(['Start class', 'Choose songs'])(
    'disables both buttons while %s is creating, in this and the next playlist',
    async (from: string) => {
      const pending = deferred<Created>();
      vi.mocked(api.createClass).mockReturnValue(pending.promise);
      await openRideOf(3);
      if (from === 'Start class') fireEvent.click(start());
      else {
        fireEvent.click(choose());
        const confirm = picker().getByRole('button', { name: 'Create class from 3 songs' });
        act(() => {
          confirm.click();
          confirm.click();
        });
      }
      expect(start().textContent).toBe('Creating...');
      expect(start().disabled).toBe(true);
      expect(choose().disabled).toBe(true);

      fireEvent.click(browser().getByRole('button', { name: 'Back to playlists' }));
      fireEvent.click(browser().getByRole('button', { name: 'Open Other' }));
      await waitFor(() => expect(choose('Other')).toBeTruthy());
      expect(choose('Other').disabled).toBe(true);
      expect(start('Other').disabled).toBe(true);
      expect(api.createClass).toHaveBeenCalledTimes(1);
      await act(async () => pending.reject(new Error('Rejected create')));
      expect(choose('Other').disabled).toBe(false);
    },
  );

  it.each([
    ['Start class then Choose songs', [start, choose]],
    ['Choose songs then Start class', [choose, start]],
  ] as const)(
    '%s in one tick starts one class and opens no picker',
    async (_name: string, order: readonly (() => HTMLButtonElement)[]) => {
      const pending = deferred<Created>();
      vi.mocked(api.createClass).mockReturnValue(pending.promise);
      await openRideOf(3);
      const buttons = order.map((find) => find());
      act(() => {
        for (const button of buttons) button.click();
      });
      expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
      expect(start().textContent).toBe('Creating...');
      expect(api.createClass).toHaveBeenCalledTimes(1);
      await act(async () => pending.reject(new Error('Rejected create')));
    },
  );

  it.each(['the list', 'the next playlist', 'a next playlist that failed to load'])(
    'names the playlist when its create fails under %s',
    async (where: string) => {
      const pending = deferred<Created>();
      vi.mocked(api.createClass).mockReturnValueOnce(pending.promise);
      const other = deferred<TrackSearchResult[]>();
      await openRide(async () => songs(3), { count: 3, other: () => other.promise });
      await waitFor(() => expect(start().disabled).toBe(false));
      fireEvent.click(start());
      fireEvent.click(browser().getByRole('button', { name: 'Back to playlists' }));
      if (where !== 'the list')
        fireEvent.click(browser().getByRole('button', { name: 'Open Other' }));
      // The failure lands first, so a load that settles later must not hide or replace it.
      await act(async () => pending.reject(new Error('Rejected create')));
      if (where === 'the next playlist') await act(async () => other.resolve(songs(3, 'Other')));
      if (where === 'a next playlist that failed to load')
        await act(async () => other.reject(new Error('provider unavailable')));
      const alerts = browser()
        .getAllByRole('alert')
        .map((alert) => alert.textContent);
      expect(alerts).toEqual([
        'Couldn’t start a class from Ride. Rejected create',
        ...(where === 'a next playlist that failed to load' ? ['provider unavailable'] : []),
      ]);
    },
  );

  it('finishes quietly when the dialog closes while chosen songs are creating', async () => {
    const pending = deferred<Created>();
    vi.mocked(api.createClass).mockReturnValueOnce(pending.promise);
    await openRideOf(3);
    fireEvent.click(choose());
    fireEvent.click(picker().getByRole('checkbox', { name: '1. Song 1' }));
    fireEvent.click(picker().getByRole('button', { name: 'Create class from 2 songs' }));
    fireEvent.click(browser().getByRole('button', { name: 'Close playlist browser' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Open Ride,/ }));
    await act(async () => pending.resolve(newClass('Ride')));

    expect(await screen.findByText('Class created: Ride')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
    expect(sentSongs()).toEqual(['Song-1', 'Song-3']);
  });
});
