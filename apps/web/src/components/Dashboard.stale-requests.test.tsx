// @vitest-environment jsdom
/**
 * RF-111: opening, closing and duplicating in Music and Classes never acts on a
 * stale or hidden request. The playlist and Duplicate cases are the lane-B
 * repros from the 2026-10-28 audit (docs/audits/claude-code-audit-2026-10-28-4c344e2/repro/).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ClassListItem, MusicConnectionView, TrackSearchResult } from '@ritmofit/shared';
import { Dashboard } from './Dashboard.js';
import { Dialog } from './Dialog.js';
import * as api from '../lib/api.js';
import { rememberConnectionReturn } from '../lib/connection-return.js';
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
// Live Mode itself is not under test here, only what Dashboard keeps on screen around it.
vi.mock('./LiveMode.js', () => ({
  LiveMode: ({ onExit }: { onExit: () => void }) => (
    <div data-testid="live-mode-stub">
      <button type="button" onClick={onExit}>
        Exit Live
      </button>
    </div>
  ),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const song = (id: string, title: string): TrackSearchResult => ({
  provider: 'spotify',
  providerTrackId: id,
  providerUri: `spotify:track:${id}`,
  title,
  artist: 'DJ Test',
  durationMs: 180000,
  albumArtUrl: null,
});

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

function listItem(id: string, title: string): ClassListItem {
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
    tags: [],
    accessLevel: 'owner',
    trackCount: 0,
    totalDurationMs: 0,
    albumArtUrls: [],
  };
}

const created = (id: string, title: string) =>
  ({ ...listItem(id, title), accessLevel: undefined }) as unknown as Awaited<
    ReturnType<typeof api.createClass>
  >;

/** Node's process (vitest runs on Node; the web tsconfig does not type it). */
const nodeProcess = (
  globalThis as unknown as {
    process: {
      on(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
      off(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
    };
  }
).process;

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
  unhandled.length = 0;
  nodeProcess.on('unhandledRejection', onUnhandled);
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
  vi.mocked(api.listLikes).mockResolvedValue([]);
  vi.mocked(api.listLikesPage).mockImplementation(async () => ({
    items: await api.listLikes('spotify'),
    nextCursor: null,
  }));
  vi.mocked(api.importTrack).mockImplementation(
    async (_p: string, id: string) => ({ id: `t-${id}`, durationMs: 180000 }) as never,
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
  nodeProcess.off('unhandledRejection', onUnhandled);
  cleanup();
  await settleAppRouteForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
  window.sessionStorage?.clear();
  window.history.replaceState(null, '', '/');
});

const renderDashboard = () => render(<Dashboard userId="me" userName="Tester" />);
const navButton = (name: string) => screen.getByRole('button', { name });

describe('RF-111 saved-playlist dialog ignores a stale playlist reply', () => {
  function twoPlaylists() {
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-a',
        name: 'Warmup Ride',
        ownerName: 'S',
        trackCount: 1,
        coverImageUrl: null,
      },
      {
        provider: 'spotify',
        playlistId: 'pl-b',
        name: 'Cooldown Flow',
        ownerName: 'S',
        trackCount: 1,
        coverImageUrl: null,
      },
    ] as never);
    const a = deferred<TrackSearchResult[]>();
    const b = deferred<TrackSearchResult[]>();
    vi.mocked(api.listPlaylistTracks).mockImplementation((_p: string, id: string) =>
      id === 'pl-a' ? a.promise : b.promise,
    );
    vi.mocked(api.createClass).mockImplementation(async (body: { title: string }) =>
      created('00000000-0000-4000-8000-0000000000c1', body.title),
    );
    return { a, b };
  }

  /** Open A, change your mind while it loads, open B. */
  async function openAThenB() {
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Open Warmup Ride,/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back to playlists' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open Cooldown Flow' }));
    return dialog;
  }

  it('keeps B’s songs when A answers after B, so Start class imports B (lane-B repro)', async () => {
    const { a, b } = twoPlaylists();
    const dialog = await openAThenB();

    await act(async () => b.resolve([song('cool-1', 'Cool Song')]));
    await act(async () => a.resolve([song('warm-1', 'Warm Song')]));

    expect(within(dialog).getByRole('heading', { name: 'Cooldown Flow' })).toBeTruthy();
    expect(within(dialog).queryByText('Warm Song')).toBeNull();
    expect(within(dialog).getByText('Cool Song')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Start class from Cooldown Flow' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalled());
    expect(vi.mocked(api.createClass).mock.calls[0]![0].title).toBe('Cooldown Flow');
    expect(vi.mocked(api.importTrack).mock.calls.map((c: unknown[]) => c[1])).toEqual(['cool-1']);
  });

  it('never enables Start on A’s songs under B’s heading when A answers first', async () => {
    const { a, b } = twoPlaylists();
    const dialog = await openAThenB();

    await act(async () => a.resolve([song('warm-1', 'Warm Song')]));

    expect(within(dialog).queryByText('Warm Song')).toBeNull();
    expect(within(dialog).getByText('Loading playlist tracks...')).toBeTruthy();
    const start = within(dialog).getByRole('button', { name: 'Start class from Cooldown Flow' });
    expect((start as HTMLButtonElement).disabled).toBe(true);

    await act(async () => b.resolve([song('cool-1', 'Cool Song')]));
    expect(within(dialog).getByText('Cool Song')).toBeTruthy();
  });

  it('clears the songs on Back, and a late reply does not bring them back', async () => {
    const { a } = twoPlaylists();
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Open Warmup Ride,/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back to playlists' }));

    await act(async () => a.resolve([song('warm-1', 'Warm Song')]));

    expect(within(dialog).getByRole('heading', { name: 'Spotify playlists' })).toBeTruthy();
    expect(within(dialog).queryByText('Warm Song')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Open Warmup Ride' })).toBeTruthy();
  });
});

describe('RF-111 closing a create dialog during Creating', () => {
  it('playlist: does not navigate into the new class later, and says the class was created', async () => {
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-a',
        name: 'Warmup Ride',
        ownerName: 'S',
        trackCount: 1,
        coverImageUrl: null,
      },
    ] as never);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([song('warm-1', 'Warm Song')]);
    vi.mocked(api.createClass).mockImplementation(async (body: { title: string }) =>
      created('00000000-0000-4000-8000-0000000000c2', body.title),
    );
    const imported = deferred<unknown>();
    vi.mocked(api.importTrack).mockReturnValue(imported.promise as never);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Open Warmup Ride,/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
    await within(dialog).findByText('Warm Song');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start class from Warmup Ride' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalled());
    expect(within(dialog).getByText('Creating...')).toBeTruthy();

    // The instructor closes the dialog while it creates, then moves on to Account.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close playlist browser' }));
    fireEvent.click(navButton('Account'));
    expect(navButton('Account').getAttribute('aria-current')).toBe('page');

    await act(async () => imported.resolve({ id: 't-warm-1', durationMs: 180000 }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(navButton('Account').getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
    expect(screen.getByText('Class created: Warmup Ride').closest('[role="status"]')).toBeTruthy();
  });

  it('likes: Cancel during Creating keeps the instructor on Music, and the toast leaves on its own', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.listLikes).mockResolvedValue([song('like-1', 'Liked One')]);
    vi.mocked(api.createClass).mockImplementation(async (body: { title: string }) =>
      created('00000000-0000-4000-8000-0000000000c3', body.title),
    );
    const imported = deferred<unknown>();
    vi.mocked(api.importTrack).mockReturnValue(imported.promise as never);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    const list = await screen.findByRole('list', { name: 'Liked songs' });
    for (const box of within(list).getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Create a class' }));
    const sheet = await screen.findByRole('dialog', { name: 'Create a class' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create class' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalled());
    expect(within(sheet).getByText('Creating…')).toBeTruthy();

    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Create a class' })).toBeNull();

    await act(async () => imported.resolve({ id: 't-like-1', durationMs: 180000 }));
    const toast = await screen.findByText('Class created: Spotify likes');
    expect(navButton('Music').getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
    expect(toast.closest('[role="status"]')).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(6_000);
    });
    expect(screen.queryByText('Class created: Spotify likes')).toBeNull();
  });

  /**
   * The list holds the new class from its creation, with the 0 tracks and 0:00 the
   * server reports before the import; its run payload reports one 3:00 song after.
   */
  function libraryLearnsOfCreatedClass(id: string) {
    const items: ClassListItem[] = [];
    vi.mocked(api.listClasses).mockImplementation(async () => ({
      items: [...items],
      nextCursor: null,
    }));
    vi.mocked(api.createClass).mockImplementation(async (body: { title: string }) => {
      items.push(listItem(id, body.title));
      return created(id, body.title);
    });
    vi.mocked(api.getRunPayload).mockImplementation(async (classId: string) => {
      if (classId !== id) throw new Error('no payload');
      return {
        class: { ...listItem(id, 'n/a'), totalDurationMs: 180000 },
        tracks: [{ track: { albumArtUrl: null } }],
      } as never;
    });
  }

  it('playlist: after a walk-away, the new class card shows its songs and length', async () => {
    libraryLearnsOfCreatedClass('00000000-0000-4000-8000-0000000000c5');
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-a',
        name: 'Warmup Ride',
        ownerName: 'S',
        trackCount: 1,
        coverImageUrl: null,
      },
    ] as never);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([song('warm-1', 'Warm Song')]);
    const imported = deferred<unknown>();
    vi.mocked(api.importTrack).mockReturnValue(imported.promise as never);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Open Warmup Ride,/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
    await within(dialog).findByText('Warm Song');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start class from Warmup Ride' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close playlist browser' }));

    await act(async () => imported.resolve({ id: 't-warm-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    fireEvent.click(navButton('Classes'));

    expect((await screen.findAllByText('Cycle · 1 track · 3:00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Cycle · 0 tracks · 0:00')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
  });

  it('likes: after a walk-away, the new class card shows its songs and length', async () => {
    libraryLearnsOfCreatedClass('00000000-0000-4000-8000-0000000000c6');
    vi.mocked(api.listLikes).mockResolvedValue([song('like-1', 'Liked One')]);
    const imported = deferred<unknown>();
    vi.mocked(api.importTrack).mockReturnValue(imported.promise as never);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    const list = await screen.findByRole('list', { name: 'Liked songs' });
    for (const box of within(list).getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Create a class' }));
    const sheet = await screen.findByRole('dialog', { name: 'Create a class' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create class' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalled());
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));

    await act(async () => imported.resolve({ id: 't-like-1', durationMs: 180000 }));
    await screen.findByText('Class created: Spotify likes');
    fireEvent.click(navButton('Classes'));

    expect((await screen.findAllByText('Cycle · 1 track · 3:00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Cycle · 0 tracks · 0:00')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
  });

  /**
   * The server holds the new class with no songs until the import commits them;
   * its tracks and run payload then list one 3:00 song, `songTitle`.
   */
  function classFillsWhenImportCommits(id: string, songTitle: string) {
    libraryLearnsOfCreatedClass(id);
    let committed = false;
    vi.mocked(api.importClassTracks).mockImplementation(async () => {
      committed = true;
      return [];
    });
    vi.mocked(api.listClassTracks).mockImplementation(async () =>
      committed ? ([{ id: 'ct-1', classId: id, trackId: 't-1', position: 0 }] as never) : [],
    );
    vi.mocked(api.getRunPayload).mockImplementation(
      async () =>
        ({
          schemaVersion: 1,
          class: { id, title: 'n/a', template: 'cycle', totalDurationMs: committed ? 180000 : 0 },
          tracks: committed
            ? [
                {
                  classTrackId: 'ct-1',
                  position: 0,
                  startOffsetMs: 0,
                  displayBpm: 128,
                  intensity: 'mod',
                  clipStartMs: 0,
                  beatAnchorMs: 0,
                  providerRefs: [],
                  track: {
                    id: 't-1',
                    title: songTitle,
                    artist: 'DJ Test',
                    durationMs: 180000,
                    baseDurationMs: 180000,
                    albumArtUrl: null,
                    displayBpm: null,
                  },
                  cues: [],
                  moves: [],
                },
              ]
            : [],
        }) as never,
    );
  }

  /** Walked away during Creating, the instructor opens the new class from Recents. */
  async function openFromRecentsMidImport(title: string) {
    fireEvent.click(navButton('Classes'));
    // A Recents row is named by its title, then its meta (RF-259).
    const rows = await screen.findAllByRole('button', { name: new RegExp(`^${title} `) });
    fireEvent.click(rows[0]!);
    const builder = await screen.findByRole('region', { name: 'Class builder' });
    expect(within(builder).getByRole('heading', { name: title })).toBeTruthy();
    // Let the builder's own read of the still-empty class settle first.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    return builder;
  }

  it('playlist: a class opened from Recents before its import ends shows the imported songs', async () => {
    classFillsWhenImportCommits('00000000-0000-4000-8000-0000000000c7', 'Warm Song');
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-a',
        name: 'Warmup Ride',
        ownerName: 'S',
        trackCount: 1,
        coverImageUrl: null,
      },
    ] as never);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([song('warm-1', 'Warm Song')]);
    const imported = deferred<unknown>();
    vi.mocked(api.importTrack).mockReturnValue(imported.promise as never);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Open Warmup Ride,/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
    await within(dialog).findByText('Warm Song');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start class from Warmup Ride' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close playlist browser' }));

    const builder = await openFromRecentsMidImport('Warmup Ride');
    expect(within(builder).queryByText('Warm Song')).toBeNull();

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    expect((await within(builder).findAllByText('Warm Song')).length).toBeGreaterThan(0);
    expect(navButton('Classes').getAttribute('aria-current')).toBe('page');
  });

  it('likes: a class opened from Recents before its import ends shows the imported songs', async () => {
    classFillsWhenImportCommits('00000000-0000-4000-8000-0000000000c8', 'Liked One');
    vi.mocked(api.listLikes).mockResolvedValue([song('like-1', 'Liked One')]);
    const imported = deferred<unknown>();
    vi.mocked(api.importTrack).mockReturnValue(imported.promise as never);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    const list = await screen.findByRole('list', { name: 'Liked songs' });
    for (const box of within(list).getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Create a class' }));
    const sheet = await screen.findByRole('dialog', { name: 'Create a class' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create class' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalled());
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));

    const builder = await openFromRecentsMidImport('Spotify likes');
    expect(within(builder).queryByText('Liked One')).toBeNull();

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Spotify likes');
    expect((await within(builder).findAllByText('Liked One')).length).toBeGreaterThan(0);
    expect(navButton('Classes').getAttribute('aria-current')).toBe('page');
  });

  /** Start a class from a playlist, then close the dialog during Creating. */
  async function walkAwayFromPlaylistCreate() {
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-a',
        name: 'Warmup Ride',
        ownerName: 'S',
        trackCount: 1,
        coverImageUrl: null,
      },
    ] as never);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([song('warm-1', 'Warm Song')]);
    const imported = deferred<unknown>();
    vi.mocked(api.importTrack).mockReturnValue(imported.promise as never);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Open Warmup Ride,/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
    await within(dialog).findByText('Warm Song');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start class from Warmup Ride' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close playlist browser' }));
    return imported;
  }

  it('playlist: Back to a class left by the nav before its import ended shows the imported songs', async () => {
    const id = '00000000-0000-4000-8000-0000000000c9';
    classFillsWhenImportCommits(id, 'Warm Song');
    vi.mocked(api.getClass).mockResolvedValue(listItem(id, 'Warmup Ride'));
    const imported = await walkAwayFromPlaylistCreate();
    await openFromRecentsMidImport('Warmup Ride');
    fireEvent.click(navButton('Music'));

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    // The browser's Back (or an edge swipe): the path changes, then popstate.
    act(() => {
      window.history.replaceState(null, '', `/classes/${id}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    // The restore remounts the builder, so query it afresh until the read lands.
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: 'Class builder' })).getAllByText('Warm Song')
          .length,
      ).toBeGreaterThan(0),
    );
    expect(navButton('Classes').getAttribute('aria-current')).toBe('page');
  });

  it('playlist: a builder closed during its walk-away reload still leaves the card in sync', async () => {
    classFillsWhenImportCommits('00000000-0000-4000-8000-0000000000ca', 'Warm Song');
    // Hold the builder's reload once the import has committed the song.
    const filled = vi.mocked(api.listClassTracks).getMockImplementation()!;
    const held = deferred<void>();
    vi.mocked(api.listClassTracks).mockImplementation(async (classId: string) => {
      const rows = await filled(classId);
      if (rows.length > 0) await held.promise;
      return rows;
    });
    const imported = await walkAwayFromPlaylistCreate();
    const builder = await openFromRecentsMidImport('Warmup Ride');

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    fireEvent.click(within(builder).getByRole('button', { name: 'Back to Classes' }));
    await act(async () => held.resolve());

    expect((await screen.findAllByText('Cycle · 1 track · 3:00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Cycle · 0 tracks · 0:00')).toBeNull();
  });

  it('playlist: a Recents row open during a walk-away import drops its stale "No tracks" label', async () => {
    const id = '00000000-0000-4000-8000-0000000000d2';
    classFillsWhenImportCommits(id, 'Warm Song');
    // The row's details come from the same payload the builder reads.
    vi.mocked(api.getClassShelfPayload).mockImplementation((classId: string) =>
      api.getRunPayload(classId),
    );
    const imported = await walkAwayFromPlaylistCreate();
    fireEvent.click(navButton('Classes'));
    const rowText = async () =>
      (await screen.findAllByRole('button', { name: /^Warmup Ride / }))[0]!.closest('li')
        ?.textContent ?? '';
    await waitFor(async () => expect(await rowText()).toContain('No tracks'));
    expect(await rowText()).toContain('Cycle · 0 tracks · 0:00');

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');

    await waitFor(async () => {
      const text = await rowText();
      expect(text).toContain('Cycle · 1 track · 3:00');
      expect(text).not.toContain('No tracks');
    });
  });

  /**
   * The server's class list reports the imported song once the import commits, as
   * the real list does, so a card refreshed from the library can show it.
   */
  function libraryReportsCommit(id: string) {
    let committed = false;
    const commit = vi.mocked(api.importClassTracks).getMockImplementation()!;
    vi.mocked(api.importClassTracks).mockImplementation(
      async (...args: Parameters<typeof api.importClassTracks>) => {
        committed = true;
        return commit(...args);
      },
    );
    const list = vi.mocked(api.listClasses).getMockImplementation()!;
    vi.mocked(api.listClasses).mockImplementation(
      async (...args: Parameters<typeof api.listClasses>) => {
        const page = await list(...args);
        return {
          ...page,
          items: page.items.map((item: ClassListItem) =>
            item.id === id && committed
              ? { ...item, trackCount: 1, totalDurationMs: 180000 }
              : item,
          ),
        };
      },
    );
  }

  /**
   * Reads of the class's tracks made after `armed`, other than the import's own,
   * answer by their order: held until released, failed once, or served.
   */
  function scriptedReads(script: (n: number) => 'hold' | 'fail' | 'ok') {
    const served = vi.mocked(api.listClassTracks).getMockImplementation()!;
    const held = deferred<void>();
    const state = { armed: false, calls: 0 };
    vi.mocked(api.listClassTracks).mockImplementation(async (classId: string) => {
      if (!state.armed || (new Error().stack ?? '').includes('playlist-imports')) {
        return served(classId);
      }
      const what = script(++state.calls);
      if (what === 'hold') {
        await held.promise;
        return [] as never;
      }
      if (what === 'fail') throw new Error('reload failed');
      return served(classId);
    });
    return { state, held };
  }

  it('playlist: a walk-away reload that fails while the class opens says so, and Retry shows the songs', async () => {
    const id = '00000000-0000-4000-8000-0000000000d3';
    classFillsWhenImportCommits(id, 'Warm Song');
    libraryReportsCommit(id);
    // The opening read is held; the reload after the import then fails once.
    const reads = scriptedReads((n) => (n === 1 ? 'hold' : n === 2 ? 'fail' : 'ok'));
    const imported = await walkAwayFromPlaylistCreate();
    fireEvent.click(navButton('Classes'));
    const rows = await screen.findAllByRole('button', { name: /^Warmup Ride / });
    reads.state.armed = true;
    fireEvent.click(rows[0]!);
    await waitFor(() => expect(reads.state.calls).toBe(1));
    expect(screen.getByText('Loading class')).toBeTruthy();

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    // The earlier, pre-import read returns last. It must not put an empty class on screen.
    await act(async () => reads.held.resolve());
    expect(await screen.findByText(/This class didn.t load/)).toBeTruthy();
    expect(screen.queryByText(/0 tracks/)).toBeNull();
    expect(screen.queryByText('Add a track to run this class.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const builder = await screen.findByRole('region', { name: 'Class builder' });
    expect((await within(builder).findAllByText('Warm Song')).length).toBeGreaterThan(0);
  });

  it('playlist: a walk-away reload that fails while the class opens leaves no empty card on Classes', async () => {
    const id = '00000000-0000-4000-8000-0000000000d4';
    classFillsWhenImportCommits(id, 'Warm Song');
    libraryReportsCommit(id);
    const reads = scriptedReads((n) => (n === 1 ? 'hold' : n === 2 ? 'fail' : 'ok'));
    const imported = await walkAwayFromPlaylistCreate();
    fireEvent.click(navButton('Classes'));
    const rows = await screen.findAllByRole('button', { name: /^Warmup Ride / });
    reads.state.armed = true;
    fireEvent.click(rows[0]!);
    await waitFor(() => expect(reads.state.calls).toBe(1));
    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    await act(async () => reads.held.resolve());
    await screen.findByText(/This class didn.t load/);

    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    expect((await screen.findAllByText('Cycle · 1 track · 3:00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Cycle · 0 tracks · 0:00')).toBeNull();
  });

  it('playlist: a walk-away reload that fails while no class is open leaves no empty card', async () => {
    const id = '00000000-0000-4000-8000-0000000000d5';
    classFillsWhenImportCommits(id, 'Warm Song');
    libraryReportsCommit(id);
    const reads = scriptedReads((n) => (n === 1 ? 'fail' : 'ok'));
    const imported = await walkAwayFromPlaylistCreate();
    reads.state.armed = true;
    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    await waitFor(() => expect(reads.state.calls).toBe(1));

    fireEvent.click(navButton('Classes'));
    expect((await screen.findAllByText('Cycle · 1 track · 3:00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Cycle · 0 tracks · 0:00')).toBeNull();
  });

  it('playlist: a walk-away reload whose track read and library lookup both fail retries the lookup (RF-249 line 75)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const id = '00000000-0000-4000-8000-0000000000d7';
    classFillsWhenImportCommits(id, 'Warm Song');
    libraryReportsCommit(id);
    const reads = scriptedReads((n) => (n === 1 ? 'fail' : 'ok'));
    const imported = await walkAwayFromPlaylistCreate();
    // The library answers normally except for the first lookup after the import.
    const lookup = vi.mocked(api.listClasses).getMockImplementation()!;
    let lookups = 0;
    vi.mocked(api.listClasses).mockImplementation(
      async (...args: Parameters<typeof api.listClasses>) => {
        lookups += 1;
        if (lookups === 1) throw new Error('library offline');
        return lookup(...args);
      },
    );
    reads.state.armed = true;
    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    await waitFor(() => expect(lookups).toBe(1));

    fireEvent.click(navButton('Classes'));
    expect((await screen.findAllByText('Cycle · 0 tracks · 0:00')).length).toBeGreaterThan(0);

    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    await waitFor(() => expect(lookups).toBe(2));
    expect((await screen.findAllByText('Cycle · 1 track · 3:00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Cycle · 0 tracks · 0:00')).toBeNull();
  });

  /**
   * RF-297 (RF-249 lines 96 and 97): the walk-away import's track read fails and the
   * library lookup for the card fails `failures` times, so the card waits on the
   * 1 s retry. The library also holds a tagged seed class, so Classes has a tag chip.
   */
  async function walkAwayWithFailingLookups(id: string, failures: number) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    classFillsWhenImportCommits(id, 'Warm Song');
    libraryReportsCommit(id);
    const list = vi.mocked(api.listClasses).getMockImplementation()!;
    const state = { armed: false, lookups: 0 };
    vi.mocked(api.listClasses).mockImplementation(
      async (...args: Parameters<typeof api.listClasses>) => {
        const page = await list(...args);
        const seed = { ...listItem('seed-class', 'Seed ride'), tags: ['cardio'] };
        const items = [seed, ...page.items];
        // Only a lookup for the card (no tag filter) counts and can fail.
        if (!state.armed || args[2] !== undefined) return { ...page, items };
        state.lookups += 1;
        if (state.lookups <= failures) throw new Error('library offline');
        return { ...page, items };
      },
    );
    const reads = scriptedReads((n) => (n === 1 ? 'fail' : 'ok'));
    const imported = await walkAwayFromPlaylistCreate();
    reads.state.armed = true;
    state.armed = true;
    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    await waitFor(() => expect(state.lookups).toBe(1));
    return state;
  }

  it('playlist: unmounting the Dashboard clears the card lookup retry, which then never runs (RF-249 lines 96 and 97)', async () => {
    const id = '00000000-0000-4000-8000-0000000000d8';
    const state = await walkAwayWithFailingLookups(id, 1);
    const pending = vi.getTimerCount();

    cleanup();
    // The retry's timer left with the Dashboard instead of waiting out its second.
    expect(vi.getTimerCount()).toBeLessThan(pending);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(state.lookups).toBe(1);
    expect(unhandled).toEqual([]);
  });

  it('playlist: a newer list load after the failed card lookup skips its retry (RF-249 line 97)', async () => {
    const id = '00000000-0000-4000-8000-0000000000d9';
    const state = await walkAwayWithFailingLookups(id, 1);

    fireEvent.click(navButton('Classes'));
    expect((await screen.findAllByText('Cycle · 0 tracks · 0:00')).length).toBeGreaterThan(0);
    // A tag filter loads the list again, and the answer settles the card.
    fireEvent.click(await screen.findByRole('button', { name: '#cardio' }));
    expect((await screen.findAllByText('Cycle · 1 track · 3:00')).length).toBeGreaterThan(0);
    const listCalls = vi.mocked(api.listClasses).mock.calls.length;

    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    // The retry timer fired, saw the newer read and made no second lookup.
    expect(state.lookups).toBe(1);
    expect(vi.mocked(api.listClasses).mock.calls.length).toBe(listCalls);
    expect(unhandled).toEqual([]);
  });

  it('playlist: a retried card lookup that fails again is not tried a third time (RF-249 line 97)', async () => {
    const id = '00000000-0000-4000-8000-0000000000da';
    const state = await walkAwayWithFailingLookups(id, 2);

    fireEvent.click(navButton('Classes'));
    expect((await screen.findAllByText('Cycle · 0 tracks · 0:00')).length).toBeGreaterThan(0);

    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    await waitFor(() => expect(state.lookups).toBe(2));
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    // Two lookups in all, no timer left, and the card keeps what it had.
    expect(state.lookups).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
    expect((await screen.findAllByText('Cycle · 0 tracks · 0:00')).length).toBeGreaterThan(0);
    expect(unhandled).toEqual([]);
  });

  it('playlist: a walk-away reload that fails in an open builder replaces the stale workbench with Retry (RF-249 line 78)', async () => {
    const id = '00000000-0000-4000-8000-0000000000d6';
    classFillsWhenImportCommits(id, 'Warm Song');
    libraryReportsCommit(id);
    const reads = scriptedReads((n) => (n === 1 ? 'fail' : 'ok'));
    const imported = await walkAwayFromPlaylistCreate();
    await openFromRecentsMidImport('Warmup Ride');
    reads.state.armed = true;

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    // No empty pre-import workbench stays under a Refresh warning: the class says it
    // did not load, and Retry reads it again.
    expect(await screen.findByText(/This class didn.t load/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Class detail refresh' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh class details' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const builder = await screen.findByRole('region', { name: 'Class builder' });
    expect((await within(builder).findAllByText('Warm Song')).length).toBeGreaterThan(0);
  });

  it('playlist: a walked-away reload that fails in an open builder also clears an earlier Refresh warning (RF-249 line 78)', async () => {
    const id = '00000000-0000-4000-8000-0000000000d7';
    classFillsWhenImportCommits(id, 'Warm Song');
    libraryReportsCommit(id);
    // The manual track's refresh fails, then the walked-away reload fails once.
    const reads = scriptedReads((n) => (n <= 2 ? 'fail' : 'ok'));
    const imported = await walkAwayFromPlaylistCreate();
    await openFromRecentsMidImport('Warmup Ride');
    reads.state.armed = true;

    // A save in the open Builder whose refresh fails leaves a Refresh warning.
    fireEvent.click(screen.getByRole('button', { name: 'Manual track' }));
    fireEvent.change(await screen.findByLabelText('Track title'), {
      target: { value: 'Hand song' },
    });
    fireEvent.change(screen.getByLabelText('Track artist'), { target: { value: 'Instructor' } });
    vi.mocked(api.addTrack).mockResolvedValue({ id: 't-hand' } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Add track' }));
    await screen.findByText(/Saved, but.*could not be refreshed/);
    expect(screen.getByText(/Your current workbench remains open/)).toBeTruthy();

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));
    await screen.findByText('Class created: Warmup Ride');
    expect(await screen.findByText(/This class didn.t load/)).toBeTruthy();
    // The workbench is gone, so the warning that says it remains open goes too.
    expect(screen.queryByText(/Your current workbench remains open/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh class details' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const builder = await screen.findByRole('region', { name: 'Class builder' });
    expect((await within(builder).findAllByText('Warm Song')).length).toBeGreaterThan(0);
  });

  it('playlist: the Class created toast shows over Live when the import ends while Live is open (RF-249 line 73)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const id = '00000000-0000-4000-8000-0000000000d7';
    libraryLearnsOfCreatedClass(id);
    vi.mocked(api.getClass).mockResolvedValue(listItem(id, 'Warmup Ride'));
    vi.mocked(api.getRunPayload).mockResolvedValue({
      schemaVersion: 1,
      class: { ...listItem(id, 'Warmup Ride'), totalDurationMs: 180000 },
      tracks: [
        {
          classTrackId: 'ct-1',
          position: 0,
          providerRefs: [],
          track: { id: 't-1', title: 'Warm Song', artist: 'DJ Test', durationMs: 180000 },
        },
      ],
    } as never);
    const imported = await walkAwayFromPlaylistCreate();
    act(() => {
      window.history.replaceState(null, '', '/classes/' + id + '/live');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByTestId('live-mode-stub');

    await act(async () => imported.resolve({ id: 't-1', durationMs: 180000 }));

    const toast = await screen.findByText('Class created: Warmup Ride');
    expect(toast.closest('[role="status"]')).toBeTruthy();
    expect(screen.getByTestId('live-mode-stub')).toBeTruthy();
    // It sits over Live's own full-screen layer (z-50) by coming later in the tree, and
    // leaves on its own. It must not outrank a dialog opened inside Live (RF-298,
    // RF-249 line 100).
    const region = toast.closest('[role="status"]') as HTMLElement;
    expect(region.className).toContain('z-50');
    expect(region.className).not.toContain('z-[60]');
    expect(
      screen.getByTestId('live-mode-stub').compareDocumentPosition(region) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // A dialog opened inside Live portals to the end of body at z-50 too, so it paints
    // over the toast: the same z-index, and later in the tree.
    const dialogView = render(
      <Dialog label="Live dialog" onClose={() => {}} panelClassName="rounded-card bg-bg-raised p-4">
        <p>Inside Live</p>
      </Dialog>,
    );
    const overlay = screen.getByRole('dialog', { name: 'Live dialog' });
    expect(overlay.className).toContain('z-50');
    expect(region.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    dialogView.unmount();
    await act(async () => {
      vi.advanceTimersByTime(6_000);
    });
    expect(screen.queryByText('Class created: Warmup Ride')).toBeNull();
    expect(screen.getByTestId('live-mode-stub')).toBeTruthy();
  });

  it('likes: with the dialog left open, Create class still opens the new class and shows no toast', async () => {
    vi.mocked(api.listLikes).mockResolvedValue([song('like-1', 'Liked One')]);
    vi.mocked(api.createClass).mockImplementation(async (body: { title: string }) =>
      created('00000000-0000-4000-8000-0000000000c4', body.title),
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Spotify,/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    const list = await screen.findByRole('list', { name: 'Liked songs' });
    for (const box of within(list).getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Create a class' }));
    const sheet = await screen.findByRole('dialog', { name: 'Create a class' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create class' }));

    expect(await screen.findByRole('region', { name: 'Class builder' })).toBeTruthy();
    expect(navButton('Classes').getAttribute('aria-current')).toBe('page');
    expect(screen.queryByText(/^Class created:/)).toBeNull();
  });
});

describe('RF-111 Duplicate from the Recents row menu', () => {
  const ride = listItem('00000000-0000-4000-8000-0000000000a1', 'Morning ride');

  async function duplicateFromMenu() {
    fireEvent.click(await screen.findByRole('button', { name: 'More actions — Morning ride' }));
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate — Morning ride' }));
  }

  it('shows the error when the copy fails, with no unhandled rejection (lane-B repro)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue({ items: [ride], nextCursor: null });
    vi.mocked(api.copyClass).mockRejectedValue(new Error('Ritmo could not copy this class.'));
    renderDashboard();

    await duplicateFromMenu();
    // Main shows a failed copy on its row (RF-259).
    expect(
      await screen.findByText('Could not duplicate Morning ride. Ritmo could not copy this class.'),
    ).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(api.copyClass).toHaveBeenCalledTimes(1);
    expect(unhandled).toHaveLength(0);
  });

  it('keeps Duplicate disabled and makes one copy when it is chosen again in flight (lane-B repro)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue({ items: [ride], nextCursor: null });
    const copy = deferred<Awaited<ReturnType<typeof api.copyClass>>>();
    vi.mocked(api.copyClass).mockReturnValue(copy.promise);
    renderDashboard();

    await duplicateFromMenu();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions — Morning ride' }));
    // Main's list-wide copy guard (RF-259) keeps the item's name and disables it.
    const again = screen.getByRole('button', { name: 'Duplicate — Morning ride' });
    expect(again.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(again);
    expect(api.copyClass).toHaveBeenCalledTimes(1);

    await act(async () =>
      copy.resolve(created('00000000-0000-4000-8000-0000000000a2', 'Morning ride (copy)')),
    );
    expect(await screen.findByRole('region', { name: 'Class builder' })).toBeTruthy();
    expect(api.copyClass).toHaveBeenCalledTimes(1);
  });
});

describe('RF-111 provider return to the builder', () => {
  it('reopens the class a destination:builder record names', async () => {
    const ride = listItem('00000000-0000-4000-8000-0000000000b1', 'Preview ride');
    vi.mocked(api.listClasses).mockResolvedValue({ items: [ride], nextCursor: null });
    vi.mocked(api.getClass).mockResolvedValue(ride);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    rememberConnectionReturn({
      userId: 'me',
      destination: 'builder',
      classId: ride.id,
      provider: 'spotify',
    });
    window.history.replaceState(null, '', '/?connected=spotify');
    renderDashboard();

    const builder = await screen.findByRole('region', { name: 'Class builder' });
    expect(within(builder).getByRole('heading', { name: 'Preview ride' })).toBeTruthy();
    expect(api.getClass).toHaveBeenCalledWith(ride.id);
    expect(navButton('Classes').getAttribute('aria-current')).toBe('page');
  });
});
