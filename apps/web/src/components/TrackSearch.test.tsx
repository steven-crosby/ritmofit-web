// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import {
  providerCapabilities,
  providerValues,
  type ClassTrack,
  type GuardedImportClassTracks,
  type ImportClassTracks,
  type MusicConnectionView,
  type Provider,
  type RunPayload,
  type TrackSearchResult,
} from '@ritmofit/shared';
import {
  TrackSearch as AccountTrackSearch,
  browseAnnouncement,
  classifyLoadMoreFailure,
  startsCatalogRead,
} from './TrackSearch.js';
import * as api from '../lib/api.js';
import { reloadPlaylistImports, type ClassContents } from '../lib/playlist-imports.js';
import { labelInNameReport } from '../lib/label-in-name.js';

const NO_SONGS: ClassContents = { trackIds: new Set(), copies: { rows: [], keys: new Map() } };

/** What a Builder shows of a class holding these recordings, one placement each. */
function classWith(...keys: string[]): ClassContents {
  const rows = keys.map((key, index) => ({
    id: `placed-${index}`,
    trackId: `library-${key}`,
    planBlockId: null,
  }));
  return {
    trackIds: new Set(rows.map((row) => row.id)),
    copies: { rows, keys: new Map(rows.map((row, index) => [row.id, new Set([keys[index]!])])) },
  };
}

function TrackSearch({
  userId = 'user-a',
  classContents = NO_SONGS,
  ...props
}: Omit<Parameters<typeof AccountTrackSearch>[0], 'userId' | 'classContents'> & {
  userId?: string;
  classContents?: ClassContents;
}) {
  return <AccountTrackSearch userId={userId} classContents={classContents} {...props} />;
}

vi.mock('../lib/api.js', async (original) => {
  const actual = await original<typeof import('../lib/api.js')>();
  const listLikes = vi.fn();
  return {
    ...actual,
    addTrack: vi.fn(),
    getRunPayload: vi.fn(async () => urlMembership()),
    importClassTracks: vi.fn(),
    importPlaylist: vi.fn(),
    importTrack: vi.fn(),
    listClassTracks: vi.fn(),
    listConnections: vi.fn(),
    listLikes,
    // Likes load in pages (RF-149, RF-132's client). A test that stubs `listLikes`
    // with one array gets it as a single last page; paging tests stub
    // `listLikesPage` itself. vi.fn(impl) keeps this default across mock resets.
    listLikesPage: vi.fn(async (provider: Provider) => {
      const rows: unknown = await listLikes(provider);
      return { items: Array.isArray(rows) ? (rows as TrackSearchResult[]) : [], nextCursor: null };
    }),
    listPlaylistTracks: vi.fn(),
    listPlaylists: vi.fn(),
    searchProvider: vi.fn(),
  };
});

const QUOTA_MESSAGE = "Spotify's usage limit for Ritmo is used up. Try again later.";
const ALLOWLIST_MESSAGE =
  'Spotify has not allowlisted this account. Add it under User Management in the Spotify developer dashboard, then retry.';

/** A SoundCloud connection view; `expiresAt` decides connected vs expired. */
function soundcloudConnection(expiresAt: number | null): MusicConnectionView {
  return {
    id: 'conn-1',
    userId: 'u1',
    provider: 'soundcloud',
    providerUserId: null,
    scope: null,
    expiresAt,
    createdAt: 1,
    updatedAt: 1,
  };
}

/** A promise whose resolution we control, to model a slow in-flight request. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((r, fail) => {
    resolve = r;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function browseStatus(): HTMLElement {
  const status = document.querySelector<HTMLElement>('p.sr-only[role="status"]');
  if (!status) throw new Error('Browse status region was not rendered');
  return status;
}

const staleResult: TrackSearchResult = {
  provider: 'soundcloud',
  providerTrackId: 't1',
  providerUri: null,
  title: 'Stale Track',
  artist: 'Ghost',
  albumArtUrl: null,
  durationMs: 1000,
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  reloadPlaylistImports();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('TrackSearch stale-result guard', () => {
  it('retries a failed catalog search without changing the query', async () => {
    vi.mocked(api.searchProvider)
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce([staleResult]);

    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Couldn’t search SoundCloud right now/,
    );
    expect(screen.queryByText('Failed to fetch')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Stale Track')).toBeTruthy();
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('house');
  });

  it('shows the quota sentence instead of the generic search failure', async () => {
    vi.mocked(api.searchProvider).mockRejectedValueOnce(
      new api.ApiError(QUOTA_MESSAGE, 'PROVIDER_QUOTA_EXCEEDED', 429),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });

    expect((await screen.findByRole('alert')).textContent).toBe(QUOTA_MESSAGE);
  });

  it('offers no Try again when the catalog search hits a spent quota (RF-219)', async () => {
    vi.mocked(api.searchProvider)
      .mockRejectedValueOnce(new api.ApiError(QUOTA_MESSAGE, 'PROVIDER_QUOTA_EXCEEDED', 429))
      .mockRejectedValueOnce(new Error('Failed to fetch'));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });

    expect((await screen.findByRole('alert')).textContent).toBe(QUOTA_MESSAGE);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

    // A later search that fails another way gets Try again back.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'houses' } });
    expect(await screen.findByText(/Couldn’t search SoundCloud right now/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it.each<[string, () => Error]>([
    ['a network failure', () => new Error('Failed to fetch')],
    ['a provider timeout', () => new api.ApiError('Timed out.', 'PROVIDER_TIMEOUT', 504)],
    ['a provider 5xx', () => new api.ApiError('Bad gateway.', 'PROVIDER_ERROR', 502)],
    ['a server error', () => new api.ApiError('Server error.', 'INTERNAL', 500)],
    [
      'a network failure as the client throws it',
      () => new api.ApiError(api.NETWORK_ERROR_MESSAGE, 'NETWORK_ERROR', 0),
    ],
  ])(
    'keeps Try again on the catalog search for %s (RF-219)',
    async (_label: string, makeError: () => Error) => {
      vi.mocked(api.searchProvider)
        .mockRejectedValueOnce(makeError())
        .mockResolvedValueOnce([staleResult]);
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });

      expect((await screen.findByRole('alert')).textContent).toBe(
        'Couldn’t search SoundCloud right now. Try again.',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Stale Track')).toBeTruthy();
    },
  );

  it('does not let a search cleared mid-flight flash stale results under a new query', async () => {
    const first = deferred<TrackSearchResult[]>();
    const second = deferred<TrackSearchResult[]>(); // intentionally never resolves
    let calls = 0;
    vi.mocked(api.searchProvider).mockImplementation(() => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    });

    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    const input = screen.getByRole('searchbox');

    // 1) Search "house" and wait for the debounced request to fire.
    fireEvent.change(input, { target: { value: 'house' } });
    await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(1));

    // 2) Clear the field, then let the original request resolve late. The cleared
    //    request's generation must be invalidated so it can't store its results.
    fireEvent.change(input, { target: { value: '' } });
    await act(async () => {
      first.resolve([staleResult]);
      await first.promise;
    });

    // 3) Start a new (pending) search. If the stale request had repopulated
    //    results, they would now flash under the new query before it resolves.
    fireEvent.change(input, { target: { value: 'techno' } });
    await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));

    expect(screen.queryByText('Stale Track')).toBeNull();
    // "Searching…" now appears twice — the visible label and the sr-only live
    // region — so assert on presence rather than a single unique node.
    expect(screen.getAllByText(/searching/i).length).toBeGreaterThan(0);
  });
});

describe('TrackSearch browse announcement (aria-live)', () => {
  const houseResults: TrackSearchResult[] = [
    {
      provider: 'soundcloud',
      providerTrackId: 'h1',
      providerUri: null,
      title: 'House One',
      artist: 'DJ A',
      albumArtUrl: null,
      durationMs: 200000,
    },
    {
      provider: 'soundcloud',
      providerTrackId: 'h2',
      providerUri: null,
      title: 'House Two',
      artist: 'DJ B',
      albumArtUrl: null,
      durationMs: 210000,
    },
  ];

  it('announces the settled result count in the live region', async () => {
    vi.mocked(api.searchProvider).mockResolvedValue(houseResults);
    render(<TrackSearch classId="c1" onAdded={() => {}} />);

    // The dedicated browse live region stays separate from connection status.
    expect(browseStatus().textContent).toBe('');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });

    // During the debounced fetch the region announces the in-flight state…
    await waitFor(() => expect(browseStatus().textContent).toMatch(/searching/i));
    // …and once it settles, the *count* — the information a sighted user reads
    // from the list but AT otherwise never hears.
    await waitFor(() =>
      expect(browseStatus().textContent).toBe('2 results for "house" on SoundCloud.'),
    );
  });

  it('announces a settled empty result set, not a premature "No results"', async () => {
    vi.mocked(api.searchProvider).mockResolvedValue([]);
    render(<TrackSearch classId="c1" onAdded={() => {}} />);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });

    // Mid-fetch it must NOT read "No results" — that keys on a settled empty array.
    await waitFor(() => expect(browseStatus().textContent).toMatch(/searching/i));
    await waitFor(() =>
      expect(browseStatus().textContent).toBe('No results for "zzz" on SoundCloud.'),
    );
  });
});

describe('browseAnnouncement (unit)', () => {
  const base = {
    mode: 'search' as const,
    providerName: 'Spotify',
    query: '',
    searching: false,
    results: null,
    loadingSavedPlaylists: false,
    savedPlaylists: null,
    selectedPlaylist: null,
  };
  const oneResult: TrackSearchResult[] = [
    {
      provider: 'spotify',
      providerTrackId: 'x',
      providerUri: null,
      title: 'T',
      artist: 'A',
      albumArtUrl: null,
      durationMs: 1000,
    },
  ];

  it('stays silent while idle or mid-fetch with no settled results', () => {
    expect(browseAnnouncement(base)).toBe('');
    // results === null while searching → "Searching…", never "No results".
    expect(browseAnnouncement({ ...base, query: 'x', searching: true })).toBe('Searching Spotify…');
  });

  it('distinguishes a settled empty array from a pending null', () => {
    expect(browseAnnouncement({ ...base, query: 'x', results: [] })).toBe(
      'No results for "x" on Spotify.',
    );
    expect(browseAnnouncement({ ...base, query: 'x', results: null })).toBe('');
  });

  it('singularizes the result count', () => {
    expect(browseAnnouncement({ ...base, query: 'x', results: oneResult })).toBe(
      '1 result for "x" on Spotify.',
    );
  });

  it('reads a likes count as partial while more pages remain (RF-242)', () => {
    const likes = { ...base, mode: 'likes' as const };
    expect(browseAnnouncement({ ...likes, results: oneResult, likesHasMore: true })).toBe(
      '1 liked track loaded so far from Spotify. More remain.',
    );
    expect(browseAnnouncement({ ...likes, results: [], likesHasMore: true })).toBe(
      'No liked tracks loaded so far from Spotify. More remain.',
    );
    // The last page's count is the whole library.
    expect(browseAnnouncement({ ...likes, results: oneResult, likesHasMore: false })).toBe(
      '1 liked track on Spotify.',
    );
    expect(browseAnnouncement({ ...likes, results: [], likesHasMore: false })).toBe(
      'No liked tracks on Spotify.',
    );
    // The first page in flight still reads as loading.
    expect(browseAnnouncement({ ...likes, searching: true, likesHasMore: true })).toBe(
      'Loading your Spotify likes…',
    );
  });
});

describe('classifyLoadMoreFailure (RF-242)', () => {
  it.each([
    [new api.ApiError('Reconnect your Spotify account.', 'REAUTH_REQUIRED', 409), 'reauth'],
    [new api.ApiError('', 'REAUTH_REQUIRED', 409), 'reauth'],
    [new api.ApiError('Connect your Spotify account first.', 'NOT_CONNECTED', 409), 'reauth'],
    [new Error('Reconnect your SoundCloud account.'), 'reauth'],
    [new api.ApiError('Invalid likes cursor.', 'VALIDATION_ERROR', 422), 'cursor'],
    [new api.ApiError('SoundCloud is unavailable.', 'PROVIDER_ERROR', 502), 'generic'],
    [new api.ApiError(QUOTA_MESSAGE, 'PROVIDER_QUOTA_EXCEEDED', 429), 'quota'],
    [new api.ApiError(QUOTA_MESSAGE, undefined, 429), 'generic'],
    [new Error('Network down'), 'generic'],
    ['not an error', 'generic'],
  ] as const)('classifies %s as %s', (error: unknown, kind: string) => {
    expect(classifyLoadMoreFailure(error)).toBe(kind);
  });
});

describe('TrackSearch destination', () => {
  it('names the block and hides playlist import when dest is a plan block', () => {
    render(
      <TrackSearch
        classId="c1"
        planBlockId="00000000-0000-4000-8000-0000000000b1"
        destinationLabel="Block 3 · Seated climb"
        onAdded={() => {}}
      />,
    );
    expect(screen.getByLabelText('Track destination').textContent).toMatch(
      /Block 3 · Seated climb/,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    expect(screen.queryByRole('button', { name: 'Import Playlist URL' })).toBeNull();
    expect(screen.getByLabelText('Track destination').textContent).toMatch(
      /Block 3 · Seated climb/,
    );
    expect(screen.getByLabelText('Track destination').textContent).not.toMatch(/Current class/);
  });

  it('keeps Import Playlist URL when dest is the class', () => {
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    expect(screen.getByLabelText('Track destination').textContent).toMatch(/Current class/);
  });
});

describe('TrackSearch playlist-import provider gating', () => {
  const PROVIDER_LABELS: Record<Provider, string> = {
    soundcloud: 'SoundCloud',
    spotify: 'Spotify',
    apple_music: 'Apple Music',
  };

  it('shows "Import Playlist URL" exactly for providers whose capability flag is on', () => {
    // Derived from the shared matrix, not a hardcoded provider list: the UI must
    // track `playlistImport` so a capability change lights up (or hides) the
    // control with zero web edits.
    render(<TrackSearch classId="c1" onAdded={() => {}} />);

    for (const provider of providerValues) {
      fireEvent.click(screen.getByRole('button', { name: PROVIDER_LABELS[provider] }));
      const importButton = screen.queryByRole('button', { name: 'Import Playlist URL' });
      if (providerCapabilities[provider].playlistImport) {
        expect(importButton, `${provider} should offer playlist import`).toBeTruthy();
      } else {
        expect(importButton, `${provider} should not offer playlist import`).toBeNull();
      }
    }
  });

  it('falls back to search when leaving playlist mode for a provider that cannot import', async () => {
    // Every real provider imports today, so stub the matrix (restored below) to
    // keep this defensive fallback covered: never present an import form that
    // always fails.
    const original = providerCapabilities.soundcloud.playlistImport;
    providerCapabilities.soundcloud.playlistImport = false;
    try {
      render(<TrackSearch classId="c1" onAdded={() => {}} />);

      // Enter playlist mode under Spotify.
      fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
      fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
      expect(screen.getByLabelText('Playlist URL')).toBeTruthy();

      // Switching to the import-incapable provider must drop back to search.
      fireEvent.click(screen.getByRole('button', { name: 'SoundCloud' }));
      await waitFor(() => expect(screen.queryByLabelText('Playlist URL')).toBeNull());
      expect(screen.getByRole('searchbox')).toBeTruthy();
    } finally {
      providerCapabilities.soundcloud.playlistImport = original;
    }
  });
});

const PLAYLIST_TRACKS: TrackSearchResult[] = [
  {
    provider: 'spotify',
    providerTrackId: 'track-1',
    providerUri: null,
    title: 'Song One',
    artist: 'Artist One',
    albumArtUrl: null,
    durationMs: 120000,
  },
  {
    provider: 'spotify',
    providerTrackId: 'track-2',
    providerUri: null,
    title: 'Song Two',
    artist: 'Artist Two',
    albumArtUrl: null,
    durationMs: 180000,
  },
];

const IMPORTED_TRACK = {
  id: 't-id',
  title: '',
  artist: '',
  albumArtUrl: null,
  durationMs: null,
  displayBpm: null,
  isrc: null,
  ownerUserId: 'me',
  createdAt: 1,
  updatedAt: 1,
};

const ADDED_CLASS_TRACK = {
  id: 'ct-id',
  planBlockId: null,
  clipStartMs: 0,
  clipEndMs: null,
  beatAnchorMs: 0,
  displayRpm: null,
  holdCount: null,
  classId: 'c1',
  trackId: 't-id',
  position: 0,
  intensity: 'mod' as const,
  displayBpmOverride: null,
  durationMsOverride: null,
  startOffsetMs: 0,
  notes: null,
  createdAt: 1,
  updatedAt: 1,
};

describe('TrackSearch saved-playlists drill-in', () => {
  beforeEach(() => {
    let committed: Awaited<ReturnType<typeof api.listClassTracks>> = [];
    vi.mocked(api.listClassTracks).mockImplementation(async () => committed);
    vi.mocked(api.importClassTracks).mockImplementation(
      async (_classId: string, body: Parameters<typeof api.importClassTracks>[1]) => {
        for (const placement of body.placements)
          if (!committed.some((r) => r.id === placement.id))
            committed.push({
              ...ADDED_CLASS_TRACK,
              ...placement,
              planBlockId: body.planBlockId ?? null,
              clipStartMs: 0,
              clipEndMs: null,
              beatAnchorMs: 0,
              displayRpm: null,
              holdCount: null,
            });
        committed = body.orderedIds.map((id, position) => ({
          ...committed.find((r) => r.id === id)!,
          position,
        }));
        return committed;
      },
    );
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-1',
        providerUri: 'https://open.spotify.com/playlist/abc123',
        name: 'Warmup Ride',
        ownerName: 'Coach',
        trackCount: 2,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(PLAYLIST_TRACKS);
  });

  async function openPlaylistDrillIn() {
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
    expect(await screen.findByText('Warmup Ride')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect((await screen.findAllByText('Song One')).length).toBeGreaterThan(0);
  }

  it('opens a saved playlist and loads its track preview list', async () => {
    await openPlaylistDrillIn();
    expect(api.listPlaylistTracks).toHaveBeenCalledWith('spotify', 'pl-1');
  });

  it('attributes the saved playlist to its provider', async () => {
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));

    expect(
      (await screen.findByRole('link', { name: 'Open Warmup Ride on Spotify' })).getAttribute(
        'href',
      ),
    ).toBe('https://open.spotify.com/playlist/abc123');
  });

  it('shows "Import all N" button once tracks are loaded', async () => {
    await openPlaylistDrillIn();
    expect(
      screen.getByRole('button', { name: /Import all 2 tracks from Warmup Ride/i }),
    ).toBeTruthy();
  });

  it('opens the picker for a short saved playlist only when a song is already in class', async () => {
    render(
      <TrackSearch classId="c1" onAdded={() => {}} classContents={classWith('spotify:track-1')} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
    expect(await screen.findByText('Warmup Ride')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect((await screen.findAllByText('Song One')).length).toBeGreaterThan(0);
    expect(api.importClassTracks).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Choose songs from Warmup Ride' }));
    const dialog = await screen.findByRole('dialog', { name: 'Choose songs' });
    expect(api.importClassTracks).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('Already in class');
    const boxes = dialog.querySelectorAll('input[type="checkbox"]');
    expect((boxes[0] as HTMLInputElement).checked).toBe(false);
    expect((boxes[1] as HTMLInputElement).checked).toBe(true);
  });

  it('locks individual adds while a bulk import is pending', async () => {
    const pendingImport = deferred<Awaited<ReturnType<typeof api.importTrack>>>();
    vi.mocked(api.importTrack).mockImplementation(() => pendingImport.promise);
    vi.mocked(api.addTrack).mockResolvedValue(ADDED_CLASS_TRACK);
    await openPlaylistDrillIn();

    fireEvent.click(screen.getByRole('button', { name: /Import all 2 tracks from Warmup Ride/i }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalledTimes(2));

    const individualAdd = screen.getByRole('button', {
      name: 'Add Song One by Artist One',
    }) as HTMLButtonElement;
    expect(individualAdd.disabled).toBe(true);
    expect(screen.queryByText(/couldn’t be added/)).toBeNull();
    expect(screen.queryByText(/Added all/)).toBeNull();
    fireEvent.click(individualAdd);
    expect(api.importTrack).toHaveBeenCalledTimes(2);

    await act(async () => {
      pendingImport.resolve(IMPORTED_TRACK);
      await pendingImport.promise;
    });
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
  });

  it('locks bulk import while an individual add is pending', async () => {
    const pendingImport = deferred<Awaited<ReturnType<typeof api.importTrack>>>();
    vi.mocked(api.importTrack).mockImplementation(() => pendingImport.promise);
    vi.mocked(api.addTrack).mockResolvedValue(ADDED_CLASS_TRACK);
    await openPlaylistDrillIn();

    fireEvent.click(screen.getByRole('button', { name: 'Add Song One by Artist One' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalledTimes(1));

    const importAll = screen.getByRole('button', {
      name: /Import all 2 tracks from Warmup Ride/i,
    }) as HTMLButtonElement;
    expect(importAll.disabled).toBe(true);
    fireEvent.click(importAll);
    expect(api.importTrack).toHaveBeenCalledTimes(1);

    await act(async () => {
      pendingImport.resolve(IMPORTED_TRACK);
      await pendingImport.promise;
    });
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
  });

  it('import-all commits every source occurrence in one ordered operation and calls onAdded', async () => {
    const onAdded = vi.fn();
    render(<TrackSearch classId="c1" onAdded={onAdded} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
    expect(await screen.findByText('Warmup Ride')).toBeTruthy();
    vi.mocked(api.importTrack).mockResolvedValue({
      id: 't-id',
      title: '',
      artist: '',
      albumArtUrl: null,
      durationMs: null,
      displayBpm: null,
      ownerId: 'me',
      createdAt: 1,
      updatedAt: 1,
    });
    vi.mocked(api.addTrack).mockResolvedValue({
      id: 'ct-id',
      classId: 'c1',
      trackId: 't-id',
      position: 0,
      intensity: 'mod',
      displayBpmOverride: null,
      durationMsOverride: null,
      startOffsetMs: 0,
      notes: null,
      createdAt: 1,
      updatedAt: 1,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect((await screen.findAllByText('Song One')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /Import all 2 tracks from Warmup Ride/i }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalledTimes(2));
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Added all 2 tracks.')).toBeTruthy();
    for (const title of ['Song One', 'Song Two'])
      expect(screen.getByRole('button', { name: `${title} — In class` })).toBeTruthy();
    // A second copy stays possible, but only through the picker.
    expect(screen.getByRole('button', { name: 'Choose songs from Warmup Ride' }).textContent).toBe(
      'Choose songs',
    );
  });

  it('reports a partial import and retries only the remaining track', async () => {
    const onAdded = vi.fn();
    vi.mocked(api.importTrack).mockImplementation(
      async (_provider: Provider, providerTrackId: string) => {
        if (providerTrackId === 'track-2') throw new Error('provider import failed');
        return {
          id: `imported-${providerTrackId}`,
          title: '',
          artist: '',
          albumArtUrl: null,
          durationMs: null,
          displayBpm: null,
          ownerId: 'me',
          createdAt: 1,
          updatedAt: 1,
        };
      },
    );
    vi.mocked(api.addTrack).mockResolvedValue({
      id: 'ct-id',
      classId: 'c1',
      trackId: 't-id',
      position: 0,
      intensity: 'mod',
      displayBpmOverride: null,
      durationMsOverride: null,
      startOffsetMs: 0,
      notes: null,
      createdAt: 1,
      updatedAt: 1,
    });

    render(<TrackSearch classId="c1" onAdded={onAdded} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
    expect(await screen.findByText('Warmup Ride')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect((await screen.findAllByText('Song One')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /Import all 2 tracks from Warmup Ride/i }));

    const partial = await screen.findByRole('region', {
      name: 'Unfinished import from Warmup Ride',
    });
    expect(within(partial).getByRole('status').textContent).toBe(
      '1 song from Warmup Ride wasn’t added.',
    );
    expect(within(partial).getByRole('alert').textContent).toBe('provider import failed');
    expect(within(partial).getByText('Song Two · Artist Two')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Song One — In class' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Song Two by Artist Two' })).toBeTruthy();
    expect(onAdded).toHaveBeenCalledTimes(1);

    // The retry must spend work only on the failed row, not re-add Song One.
    vi.mocked(api.importTrack).mockResolvedValue({
      id: 'imported-track-2',
      title: '',
      artist: '',
      albumArtUrl: null,
      durationMs: null,
      displayBpm: null,
      ownerId: 'me',
      createdAt: 1,
      updatedAt: 1,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry 1 song from Warmup Ride' }));

    expect(await screen.findByRole('button', { name: 'Song Two — In class' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: /Unfinished import/ })).toBeNull();
    expect(api.importTrack).toHaveBeenCalledTimes(3);
    expect(api.importTrack).toHaveBeenLastCalledWith('spotify', 'track-2');
    expect(onAdded).toHaveBeenCalledTimes(2);
    // The tapped Retry is gone, so focus stays in the picker.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Choose songs'));
  });

  it('describes an ambiguous commit as unconfirmed and replays it without importing again', async () => {
    vi.mocked(api.importTrack).mockResolvedValue(IMPORTED_TRACK);
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(new TypeError('response lost'));
    await openPlaylistDrillIn();
    fireEvent.click(screen.getByRole('button', { name: /Import all 2 tracks/ }));
    await screen.findByText('We couldn’t confirm whether 2 songs from Warmup Ride were added.');
    const original = structuredClone(vi.mocked(api.importClassTracks).mock.calls[0]![1]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry 2 songs from Warmup Ride' }));
    await screen.findByRole('button', { name: 'Song Two — In class' });
    expect(api.importTrack).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.importClassTracks).mock.calls[1]![1]).toEqual(original);
  });

  it('renders repeated playlist songs as independently added occurrences', async () => {
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([
      PLAYLIST_TRACKS[0]!,
      PLAYLIST_TRACKS[1]!,
      PLAYLIST_TRACKS[0]!,
    ]);
    vi.mocked(api.importTrack).mockResolvedValue(IMPORTED_TRACK);
    vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => ({
      ...IMPORTED_TRACK,
      id: `lib-${id}`,
    }));
    vi.mocked(api.getRunPayload).mockImplementation(async () => {
      const placed = await api.listClassTracks('c1');
      return {
        tracks: placed.map((row: ClassTrack) => ({
          classTrackId: row.id,
          track: { id: row.trackId },
          providerRefs: [
            { provider: 'spotify', providerTrackId: row.trackId.slice('lib-'.length) },
          ],
        })),
      } as unknown as RunPayload;
    });
    await openPlaylistDrillIn();
    const adds = screen.getAllByRole('button', { name: 'Add Song One by Artist One' });
    expect(adds.length).toBe(2);
    fireEvent.click(adds[0]!);
    await screen.findByRole('button', { name: 'Song One — In class' });
    // One copy in the class accounts for one of the two rows.
    fireEvent.click(screen.getByRole('button', { name: 'Add Song One by Artist One' }));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Song One — In class' })).toHaveLength(2),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add Song Two by Artist Two' }));
    await screen.findByRole('button', { name: 'Song Two — In class' });
    const placements = vi
      .mocked(api.importClassTracks)
      .mock.calls.flatMap((call: Parameters<typeof api.importClassTracks>) => call[1].placements);
    expect(new Set(placements.map((p: { id: string }) => p.id)).size).toBe(3);
    expect(placements.length).toBe(3);
  });

  it('navigating back clears the drill-in track list', async () => {
    await openPlaylistDrillIn();
    fireEvent.click(screen.getByRole('button', { name: 'Back to playlists' }));
    await waitFor(() => expect(screen.queryByText('Song One')).toBeNull());
    expect(screen.getByText('Warmup Ride')).toBeTruthy();
  });

  async function openFirstPlaylist() {
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
    expect(await screen.findByText('Warmup Ride')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  }

  it('surfaces a 403 forbidden drill-in as calm guidance, not a retryable error', async () => {
    // Backend PROVIDER_FORBIDDEN message (see user-playlists.ts) — an expected
    // limitation: reconnecting/retrying can't grant access to someone else's playlist.
    vi.mocked(api.listPlaylistTracks).mockRejectedValue(
      new Error('Spotify only lets Ritmo read playlists you own or collaborate on.'),
    );
    await openFirstPlaylist();

    expect(
      await screen.findByText(/only lets Ritmo read playlists you own or collaborate on/i),
    ).toBeTruthy();
    // Paste-a-link reads with the same user token, so it is not offered as a way around this.
    expect(screen.queryByText(/add it under Import Playlist URL/i)).toBeNull();
    // No retry, since a retry would just repeat the 403.
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    // Still announced (kept as role="alert").
    expect(screen.getByRole('alert').textContent).toMatch(/own or collaborate on/i);
  });

  it('surfaces a spent Spotify quota on drill-in as one sentence with no retry', async () => {
    vi.mocked(api.listPlaylistTracks).mockRejectedValue(
      new api.ApiError(QUOTA_MESSAGE, 'PROVIDER_QUOTA_EXCEEDED', 429),
    );
    await openFirstPlaylist();

    expect((await screen.findByRole('alert')).textContent).toContain(QUOTA_MESSAGE);
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });

  it.each<[string, number, string]>([
    ['PROVIDER_QUOTA_EXCEEDED', 429, QUOTA_MESSAGE],
    ['PROVIDER_FORBIDDEN', 403, 'Spotify denied access to these playlists.'],
  ])(
    'shows %s as caution on the playlist index',
    async (code: string, status: number, message: string) => {
      vi.mocked(api.listPlaylists).mockRejectedValueOnce(new api.ApiError(message, code, status));
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
      fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));

      const alert = await screen.findByRole('alert');
      expect(within(alert).getByText(message)).toBeTruthy();
      expect(alert.className).toContain('text-state-caution');
      expect(screen.queryByText(/Couldn’t load your Spotify playlists/)).toBeNull();
      expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    },
  );

  it.each([
    new api.ApiError('Connect your Spotify account first.', 'NOT_CONNECTED', 409),
    new Error('Connect your Spotify account first.'),
  ])('does not describe a missing playlist connection as expired', async (failure: Error) => {
    vi.mocked(api.listPlaylists).mockRejectedValueOnce(failure);
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(failure.message)).toBeTruthy();
    expect(within(alert).queryByText('Session expired')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('shows the allowlist sentence on the playlist index and keeps Try again (RF-74)', async () => {
    vi.mocked(api.listPlaylists).mockRejectedValueOnce(
      new api.ApiError(ALLOWLIST_MESSAGE, 'SPOTIFY_DEVELOPMENT_MODE', 403),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));

    expect((await screen.findByRole('alert')).textContent).toContain(ALLOWLIST_MESSAGE);
    // The sentence says to retry once the account is allowlisted, so retry stays.
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
  });

  it('keeps Try again on a generic playlist-index failure and re-fetches (RF-74)', async () => {
    vi.mocked(api.listPlaylists).mockRejectedValueOnce(
      new api.ApiError('Request failed (502)', 'PROVIDER_UNAVAILABLE', 502),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));

    expect(await screen.findByText(/Couldn’t load your Spotify playlists/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(api.listPlaylists).toHaveBeenCalledTimes(2));
  });

  it('surfaces a generic drill-in failure as a retryable error and re-fetches on retry', async () => {
    // First open fails (503 PROVIDER_UNAVAILABLE); retry falls back to the base
    // resolved mock (PLAYLIST_TRACKS) from beforeEach.
    vi.mocked(api.listPlaylistTracks).mockRejectedValueOnce(
      new Error('Spotify is not configured.'),
    );
    await openFirstPlaylist();

    expect(await screen.findByText('Spotify is not configured.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));

    expect((await screen.findAllByText('Song One')).length).toBeGreaterThan(0);
    expect(api.listPlaylistTracks).toHaveBeenCalledTimes(2);
  });

  it('reads a truly empty opened playlist distinctly from a failed load', async () => {
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([]);
    await openFirstPlaylist();

    // Appears twice — the visible label and the sr-only live region that mirrors it.
    expect((await screen.findAllByText('This playlist has no tracks.')).length).toBeGreaterThan(0);
    // Empty is a calm success state, not an error — nothing is announced as an alert.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('distinguishes a failed playlist-index load from an empty library, with a retry', async () => {
    // First index load rejects; the retry falls back to the base resolved mock.
    vi.mocked(api.listPlaylists).mockRejectedValueOnce(new Error('boom'));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));

    expect(await screen.findByText(/load your Spotify playlists/i)).toBeTruthy();
    // A failed load must NOT masquerade as an empty library.
    expect(screen.queryByText(/No saved playlists found/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Warmup Ride')).toBeTruthy();
  });

  it.each([
    ['an empty Error', new Error('')],
    ['a non-Error', { reason: 'down' }],
  ] as const)(
    'shows the generic drill-in alert and Try again for %s',
    async (_label: string, thrown: Error | { reason: string }) => {
      vi.mocked(api.listPlaylistTracks).mockRejectedValue(thrown);
      await openFirstPlaylist();

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/Something went wrong/);
      expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
      expect(screen.queryByText(/This playlist has no tracks/)).toBeNull();
      expect(screen.queryByText(/Loading tracks from/)).toBeNull();
    },
  );

  it('shows a sentence when an ordered import returns an empty error', async () => {
    vi.mocked(api.importTrack).mockResolvedValue(IMPORTED_TRACK);
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(new Error(''));
    await openPlaylistDrillIn();
    fireEvent.click(screen.getByRole('button', { name: /Import all 2 tracks from Warmup Ride/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Something went wrong/);
  });

  it('clears the alert when an ordered import returns null', async () => {
    vi.mocked(api.importTrack).mockResolvedValue(IMPORTED_TRACK);
    await openPlaylistDrillIn();
    fireEvent.click(screen.getByRole('button', { name: /Import all 2 tracks from Warmup Ride/i }));

    expect(await screen.findByText('Added all 2 tracks.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Something went wrong.')).toBeNull();
  });
});

describe('TrackSearch result artwork', () => {
  it('lazy-loads and async-decodes non-critical album thumbnails', async () => {
    const result: TrackSearchResult = {
      provider: 'soundcloud',
      providerTrackId: 't2',
      providerUri: 'https://soundcloud.com/painter/art-track',
      title: 'Art Track',
      artist: 'Painter',
      albumArtUrl: 'https://art.example/cover.jpg',
      durationMs: 1000,
    };
    vi.mocked(api.searchProvider).mockResolvedValue([result]);

    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });

    const img = (await screen.findByRole('presentation')) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(result.albumArtUrl);
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('decoding')).toBe('async');
    expect(
      screen.getByRole('link', { name: 'Open Art Track on SoundCloud' }).getAttribute('href'),
    ).toBe(result.providerUri);
  });
});

describe('TrackSearch provider readiness', () => {
  it('uses the centralized caution mark and recovery action for an expired session', async () => {
    const onOpenConnections = vi.fn();
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(1)]); // expired (1970)
    render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={onOpenConnections} />);
    // Default provider is SoundCloud → expired, before any search is attempted.
    expect(await screen.findByText('Session expired')).toBeTruthy();
    expect(document.querySelector('[data-connection-state="expired"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Manage connections for SoundCloud' }));
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
  });

  it('confirms a connected provider', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(null)]); // no expiry
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(await screen.findByText(/SoundCloud library is available/i)).toBeTruthy();
  });

  it('shows catalog-only truth when the account is absent', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([]);
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    expect(await screen.findByText('Catalog only')).toBeTruthy();
    expect(await screen.findByText(/catalog search works without an account/i)).toBeTruthy();
  });

  it('refreshes connection truth after the centralized dialog changes it', async () => {
    vi.mocked(api.listConnections)
      .mockResolvedValueOnce([soundcloudConnection(1)])
      .mockResolvedValueOnce([soundcloudConnection(null)]);
    const { rerender } = render(
      <TrackSearch
        classId="c1"
        connectionRevision={0}
        onAdded={() => {}}
        onOpenConnections={() => {}}
      />,
    );
    expect(await screen.findByText('Session expired')).toBeTruthy();

    rerender(
      <TrackSearch
        classId="c1"
        connectionRevision={1}
        onAdded={() => {}}
        onOpenConnections={() => {}}
      />,
    );
    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(api.listConnections).toHaveBeenCalledTimes(2);
  });
});

describe('TrackSearch SoundCloud library expiry', () => {
  it('surfaces an expired likes fetch as caution with a real reconnect path', async () => {
    const onOpenConnections = vi.fn();
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(null)]);
    vi.mocked(api.listLikes).mockRejectedValue(new Error('Reconnect your SoundCloud account.'));

    render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={onOpenConnections} />);
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Session expired/i);
    expect(alert.textContent).toMatch(/Reconnect your SoundCloud account/i);
    expect(alert.className).toContain('text-state-caution');
    // The alert carries its own action (RF-249) besides the provider row's.
    fireEvent.click(
      within(alert).getByRole('button', { name: 'Manage connections (session expired)' }),
    );
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
  });

  it('surfaces an expired saved-playlist fetch as caution instead of a broken panel', async () => {
    const onOpenConnections = vi.fn();
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(null)]);
    vi.mocked(api.listPlaylists).mockRejectedValue(new Error('Reconnect your SoundCloud account.'));

    render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={onOpenConnections} />);
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Session expired/i);
    expect(alert.className).toContain('text-state-caution');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Manage connections for SoundCloud' }));
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
  });

  it('keeps catalog search working when SoundCloud library authorization is expired', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(1)]);
    vi.mocked(api.searchProvider).mockResolvedValue([staleResult]);
    render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={() => {}} />);
    await screen.findByText('Session expired');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });

    expect(await screen.findByText('Stale Track')).toBeTruthy();
    expect(api.searchProvider).toHaveBeenCalledWith('soundcloud', 'house');
    expect(api.listLikes).not.toHaveBeenCalled();
  });
});

describe('TrackSearch plan-block assignment', () => {
  it('assigns a chosen song to the targeted plan block', async () => {
    const result: TrackSearchResult = {
      provider: 'soundcloud',
      providerTrackId: 'tr-1',
      providerUri: null,
      title: 'Climb',
      artist: 'Artist',
      albumArtUrl: null,
      durationMs: 180000,
    };
    vi.mocked(api.searchProvider).mockResolvedValue([result]);
    vi.mocked(api.importTrack).mockResolvedValue({ id: 'track-1' } as Awaited<
      ReturnType<typeof api.importTrack>
    >);
    vi.mocked(api.addTrack).mockResolvedValue(ADDED_CLASS_TRACK);

    render(
      <TrackSearch
        classId="c1"
        planBlockId="00000000-0000-4000-8000-0000000000b1"
        destinationLabel="Block 3 · Seated climb"
        onAdded={() => {}}
      />,
    );
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'climb' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Add Climb by Artist' }));

    await waitFor(() =>
      expect(api.addTrack).toHaveBeenCalledWith('c1', {
        trackId: 'track-1',
        intensity: 'mod',
        planBlockId: '00000000-0000-4000-8000-0000000000b1',
      }),
    );
    expect(await screen.findByRole('button', { name: 'Climb — Added' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Climb — Added' }).textContent).toMatch(/Added/);
    expect(screen.queryByRole('button', { name: /In Block/ })).toBeNull();
  });
});

describe('TrackSearch submitted operation ownership', () => {
  const firstUrl = 'https://music.apple.com/us/playlist/first/pl.first';
  const nextUrl = 'https://music.apple.com/us/playlist/next/pl.next';
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider).mockResolvedValue([staleResult]);
    vi.mocked(api.listLikes).mockResolvedValue([staleResult]);
    vi.mocked(api.importTrack).mockResolvedValue(IMPORTED_TRACK);
    vi.mocked(api.addTrack).mockResolvedValue(ADDED_CLASS_TRACK);
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.importClassTracks).mockResolvedValue([ADDED_CLASS_TRACK]);
  });
  function urlInput() {
    fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    const input = screen.getByRole('textbox', { name: 'Playlist URL' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: firstUrl } });
    return input;
  }
  async function startSong() {
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ghost' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Add Stale Track by Ghost' }));
  }
  it.each(['replacement', 'edit-away-and-back', 'unchanged'] as const)(
    'clears only an unedited submitted URL draft: %s',
    async (change: string) => {
      const write = deferred<Awaited<ReturnType<typeof api.importPlaylist>>>();
      vi.mocked(api.importPlaylist).mockReturnValue(write.promise);
      const onAdded = vi.fn();
      render(<TrackSearch classId="c1" onAdded={onAdded} />);
      const input = urlInput();
      fireEvent.click(screen.getByRole('button', { name: 'Import' }));
      expect(input.disabled).toBe(false);
      if (change !== 'unchanged') fireEvent.change(input, { target: { value: nextUrl } });
      if (change === 'edit-away-and-back') fireEvent.change(input, { target: { value: firstUrl } });
      input.focus();
      await act(async () => {
        write.resolve({
          occurrences: [
            {
              index: 0,
              title: 'First',
              artist: 'QA',
              durationMs: 180000,
              provider: 'apple_music',
              providerTrackId: 'pl-song',
            },
          ],
        });
        await write.promise;
      });
      await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
      expect(input.value).toBe(
        change === 'replacement' ? nextUrl : change === 'unchanged' ? '' : firstUrl,
      );
      expect(document.activeElement).toBe(input);
      expect(api.importPlaylist).toHaveBeenCalledWith('c1', firstUrl);
      expect(api.importClassTracks).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ songBlocks: true }),
        'guarded',
      );
    },
  );
  it('retains the replacement URL and exposes a current-context failure', async () => {
    const write = deferred<Awaited<ReturnType<typeof api.importPlaylist>>>();
    vi.mocked(api.importPlaylist).mockReturnValue(write.promise);
    render(<TrackSearch classId="c1" onAdded={vi.fn()} />);
    const input = urlInput();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    fireEvent.change(input, { target: { value: nextUrl } });
    await act(async () => {
      write.reject(new Error('Import failed'));
      await write.promise.catch(() => {});
    });
    expect(input.value).toBe(nextUrl);
    expect(screen.getByRole('alert').textContent).toBe('Import failed');
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
  it.each(['provider', 'mode', 'destination', 'unmount'] as const)(
    'ignores a URL import completion after leaving its %s context',
    async (change: string) => {
      const write = deferred<Awaited<ReturnType<typeof api.importPlaylist>>>();
      vi.mocked(api.importPlaylist).mockReturnValue(write.promise);
      const onAdded = vi.fn();
      const view = render(<TrackSearch classId="c1" onAdded={onAdded} />);
      const input = urlInput();
      fireEvent.click(screen.getByRole('button', { name: 'Import' }));
      fireEvent.change(input, { target: { value: nextUrl } });
      if (change === 'provider') {
        fireEvent.click(screen.getByRole('button', { name: 'SoundCloud' }));
        fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
      } else if (change === 'mode') {
        fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      } else if (change === 'destination') {
        view.rerender(<TrackSearch classId="c2" onAdded={onAdded} />);
        view.rerender(<TrackSearch classId="c1" onAdded={onAdded} />);
      } else view.unmount();
      if (change === 'provider' || change === 'mode')
        fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
      await act(async () => {
        write.resolve({
          occurrences: [
            {
              index: 0,
              title: 'First',
              artist: 'QA',
              durationMs: 180000,
              provider: 'apple_music',
              providerTrackId: 'pl-song',
            },
          ],
        });
        await write.promise;
      });
      expect(onAdded).not.toHaveBeenCalled();
      expect(api.importPlaylist).toHaveBeenCalledWith('c1', firstUrl);
      if (change !== 'unmount') {
        expect(
          (screen.getByRole('textbox', { name: 'Playlist URL' }) as HTMLInputElement).value,
        ).toBe(nextUrl);
        expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(
          false,
        );
      }
    },
  );
  it.each(['provider', 'mode', 'destination', 'unmount'] as const)(
    'finishes the submitted song write without a stale callback after a %s change',
    async (change: string) => {
      const write = deferred<Awaited<ReturnType<typeof api.importTrack>>>();
      vi.mocked(api.importTrack).mockReturnValue(write.promise);
      const onAdded = vi.fn();
      const view = render(<TrackSearch classId="c1" planBlockId="b1" onAdded={onAdded} />);
      await startSong();
      if (change === 'provider')
        fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
      else if (change === 'mode') fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      else if (change === 'destination')
        view.rerender(<TrackSearch classId="c2" planBlockId="b2" onAdded={onAdded} />);
      else view.unmount();
      await act(async () => {
        write.resolve(IMPORTED_TRACK);
        await write.promise;
      });
      await waitFor(() =>
        expect(api.addTrack).toHaveBeenCalledWith('c1', {
          trackId: IMPORTED_TRACK.id,
          intensity: 'mod',
          planBlockId: 'b1',
        }),
      );
      expect(onAdded).not.toHaveBeenCalled();
      if (change !== 'unmount') expect(screen.queryByText(/added this session/)).toBeNull();
    },
  );
  it.each(['song', 'URL'] as const)(
    'hides stale %s failures in a different mode',
    async (kind: string) => {
      const song = deferred<Awaited<ReturnType<typeof api.importTrack>>>();
      const list = deferred<Awaited<ReturnType<typeof api.importPlaylist>>>();
      vi.mocked(api.importTrack).mockReturnValue(song.promise);
      vi.mocked(api.importPlaylist).mockReturnValue(list.promise);
      const onAdded = vi.fn();
      render(<TrackSearch classId="c1" onAdded={onAdded} />);
      if (kind === 'song') {
        await startSong();
        fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      } else {
        urlInput();
        fireEvent.click(screen.getByRole('button', { name: 'Import' }));
        fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      }
      const write = kind === 'song' ? song : list;
      await act(async () => {
        write.reject(new Error('Old operation failed'));
        await write.promise.catch(() => {});
      });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(onAdded).not.toHaveBeenCalled();
    },
  );
  it('keeps different song adds concurrent and rejects a repeat click on a pending song', async () => {
    const secondSong = { ...staleResult, providerTrackId: 't2', title: 'Another Track' };
    vi.mocked(api.searchProvider).mockResolvedValue([staleResult, secondSong]);
    const first = deferred<Awaited<ReturnType<typeof api.addTrack>>>();
    const second = deferred<Awaited<ReturnType<typeof api.addTrack>>>();
    vi.mocked(api.addTrack).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onAdded = vi.fn();
    render(<TrackSearch classId="c1" onAdded={onAdded} />);
    await startSong();
    await waitFor(() => expect(api.addTrack).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Add Another Track by Ghost' }));
    await waitFor(() => expect(api.addTrack).toHaveBeenCalledTimes(2));
    // The shared list displays one busy row; a repeat on the other pending row
    // must still be ignored without stopping the distinct song's write.
    fireEvent.click(screen.getByRole('button', { name: 'Add Stale Track by Ghost' }));
    expect(api.importTrack).toHaveBeenCalledTimes(2);
    await act(async () => {
      first.resolve(ADDED_CLASS_TRACK);
      await first.promise;
    });
    expect(
      (screen.getByRole('button', { name: 'Add Another Track by Ghost' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await act(async () => {
      second.resolve({ ...ADDED_CLASS_TRACK, id: 'ct-2' });
      await second.promise;
    });
    expect(await screen.findByRole('button', { name: 'Another Track — Added' })).toBeTruthy();
    expect(onAdded).toHaveBeenCalledTimes(2);
  });
  it('does not submit the same pending song again after a browse-context round trip', async () => {
    const write = deferred<Awaited<ReturnType<typeof api.addTrack>>>();
    vi.mocked(api.addTrack).mockReturnValue(write.promise);
    const onAdded = vi.fn();
    render(<TrackSearch classId="c1" onAdded={onAdded} />);
    await startSong();
    await waitFor(() => expect(api.addTrack).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    await screen.findByText('Stale Track');
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Stale Track by Ghost' }));
    expect(api.importTrack).toHaveBeenCalledTimes(1);
    await act(async () => {
      write.resolve(ADDED_CLASS_TRACK);
      await write.promise;
    });
    expect(onAdded).not.toHaveBeenCalled();
  });
  it('does not let an older song completion unlock a newer add of the same candidate', async () => {
    const first = deferred<Awaited<ReturnType<typeof api.addTrack>>>();
    const second = deferred<Awaited<ReturnType<typeof api.addTrack>>>();
    vi.mocked(api.addTrack).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onAdded = vi.fn();
    const view = render(<TrackSearch classId="c1" onAdded={onAdded} />);
    await startSong();
    await waitFor(() => expect(api.addTrack).toHaveBeenCalledTimes(1));
    view.rerender(<TrackSearch classId="c2" onAdded={onAdded} />);
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Stale Track by Ghost' }));
    await waitFor(() => expect(api.addTrack).toHaveBeenCalledTimes(2));
    await act(async () => {
      first.resolve(ADDED_CLASS_TRACK);
      await first.promise;
    });
    expect(
      (screen.getByRole('button', { name: 'Add Stale Track by Ghost' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(onAdded).not.toHaveBeenCalled();
    await act(async () => {
      second.resolve(ADDED_CLASS_TRACK);
      await second.promise;
    });
    expect(await screen.findByRole('button', { name: 'Stale Track — Added' })).toBeTruthy();
    expect(onAdded).toHaveBeenCalledTimes(1);
  });
});

const BLANK_FALLBACK = 'Something went wrong.';

function emptyReauthError(): api.ApiError {
  return new api.ApiError('', 'REAUTH_REQUIRED', 409);
}

function expectSessionExpiredWithSentence(alert: HTMLElement) {
  expect(within(alert).getByText('Session expired')).toBeTruthy();
  expect(within(alert).getByText(BLANK_FALLBACK)).toBeTruthy();
}

describe('TrackSearch blank Add-music failures', () => {
  beforeEach(() => {
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(null)]);
  });

  it('shows a sentence beside Session expired when likes reauth has an empty message', async () => {
    vi.mocked(api.listLikes).mockRejectedValue(emptyReauthError());
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));

    const alert = await screen.findByRole('alert');
    expectSessionExpiredWithSentence(alert);
    expect(alert.textContent).not.toMatch(/Couldn’t load your SoundCloud likes/);
    expect(screen.queryByText(/Loading your SoundCloud likes/)).toBeNull();
  });

  it('shows a sentence beside Session expired when the playlist index reauth message is empty', async () => {
    vi.mocked(api.listPlaylists).mockRejectedValue(emptyReauthError());
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));

    const alert = await screen.findByRole('alert');
    expectSessionExpiredWithSentence(alert);
    expect(screen.queryByText(/Loading your SoundCloud playlists/)).toBeNull();
    expect(alert.textContent).not.toMatch(/Couldn’t load your SoundCloud playlists/);
  });

  it.each([
    ['search', 'Couldn’t search SoundCloud right now. Try again.'],
    ['likes', 'Couldn’t load your SoundCloud likes.'],
    ['playlists', 'Couldn’t load your SoundCloud playlists.'],
  ] as const)(
    'keeps the canned %s sentence for a non-empty provider failure',
    async (surface: 'search' | 'likes' | 'playlists', sentence: string) => {
      if (surface === 'search') {
        vi.mocked(api.searchProvider).mockRejectedValue(new Error('provider down'));
        render(<TrackSearch classId="c1" onAdded={() => {}} />);
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });
      } else if (surface === 'likes') {
        vi.mocked(api.listLikes).mockRejectedValue(new Error('provider down'));
        render(<TrackSearch classId="c1" onAdded={() => {}} />);
        fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      } else {
        vi.mocked(api.listPlaylists).mockRejectedValue(new Error('provider down'));
        render(<TrackSearch classId="c1" onAdded={() => {}} />);
        fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
      }

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(sentence);
      expect(screen.queryByText('provider down')).toBeNull();
      expect(alert.textContent).not.toMatch(/Session expired/);
    },
  );

  it.each(['likes', 'playlists'] as const)(
    'keeps the canned %s sentence for a plain empty Error',
    async (surface: 'likes' | 'playlists') => {
      const sentence =
        surface === 'likes'
          ? 'Couldn’t load your SoundCloud likes.'
          : 'Couldn’t load your SoundCloud playlists.';
      if (surface === 'likes') {
        vi.mocked(api.listLikes).mockRejectedValue(new Error(''));
        render(<TrackSearch classId="c1" onAdded={() => {}} />);
        fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      } else {
        vi.mocked(api.listPlaylists).mockRejectedValue(new Error(''));
        render(<TrackSearch classId="c1" onAdded={() => {}} />);
        fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
      }

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(sentence);
      expect(screen.queryByText('Session expired')).toBeNull();
    },
  );

  it.each([new Error(''), { reason: 'down' }] as const)(
    'shows a sentence when adding a track throws %s',
    async (thrown: Error | { reason: string }) => {
      vi.mocked(api.searchProvider).mockResolvedValue([staleResult]);
      vi.mocked(api.importTrack).mockRejectedValue(thrown);
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ghost' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Add Stale Track by Ghost' }));

      expect((await screen.findByRole('alert')).textContent).toBe(BLANK_FALLBACK);
    },
  );

  it('keeps a provider sentence when adding a track fails', async () => {
    vi.mocked(api.searchProvider).mockResolvedValue([staleResult]);
    vi.mocked(api.importTrack).mockRejectedValue(new Error('Track is unavailable on SoundCloud.'));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ghost' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Add Stale Track by Ghost' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Track is unavailable on SoundCloud.',
    );
  });

  it.each([new Error(''), { reason: 'down' }] as const)(
    'shows a sentence when playlist URL import throws %s',
    async (thrown: Error | { reason: string }) => {
      vi.mocked(api.importPlaylist).mockRejectedValue(thrown);
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
      fireEvent.change(screen.getByLabelText('Playlist URL'), {
        target: { value: 'https://soundcloud.com/sets/demo' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Import' }));

      expect((await screen.findByRole('alert')).textContent).toBe(BLANK_FALLBACK);
    },
  );

  it('keeps a provider sentence when playlist URL import fails', async () => {
    vi.mocked(api.importPlaylist).mockRejectedValue(new Error('Playlist is private.'));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    fireEvent.change(screen.getByLabelText('Playlist URL'), {
      target: { value: 'https://soundcloud.com/sets/demo' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Playlist is private.');
  });
});

// A run entry identifies both its library recording and the placement on this class.
function urlMembership(
  ...providerTrackIds: string[]
): Awaited<ReturnType<typeof api.getRunPayload>> {
  return {
    tracks: providerTrackIds.map((providerTrackId) => ({
      classTrackId: providerTrackId,
      track: { id: providerTrackId },
      providerRefs: [{ provider: 'apple_music', providerTrackId }],
    })),
  } as Awaited<ReturnType<typeof api.getRunPayload>>;
}

describe('TrackSearch playlist song picker', () => {
  const url = 'https://music.apple.com/us/playlist/demo/pl.demo';
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.importTrack).mockResolvedValue(IMPORTED_TRACK);
    vi.mocked(api.importClassTracks).mockResolvedValue([ADDED_CLASS_TRACK]);
  });

  function preview(count: number) {
    return {
      occurrences: Array.from({ length: count }, (_, index) => ({
        index,
        title: `Song ${index + 1}`,
        artist: 'QA',
        durationMs: 180_000,
        provider: 'apple_music' as const,
        providerTrackId: `p-${index}`,
      })),
    };
  }

  function pasteUrl() {
    fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    fireEvent.change(screen.getByLabelText('Playlist URL'), { target: { value: url } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  }

  it('commits a 10-song preview with songBlocks and no picker', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(10));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    expect(api.importPlaylist).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
    expect(vi.mocked(api.importClassTracks).mock.calls[0]![1].songBlocks).toBe(true);
    expect(vi.mocked(api.importClassTracks).mock.calls[0]![1].placements).toHaveLength(10);
  });

  it('opens the picker with the first 15 songs checked and commits that subset', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(16));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    const dialog = await screen.findByRole('dialog', { name: 'Choose songs' });
    expect(api.importClassTracks).not.toHaveBeenCalled();
    const boxes = dialog.querySelectorAll('input[type="checkbox"]');
    expect(
      Array.from(boxes)
        .slice(0, 15)
        .every((box) => (box as HTMLInputElement).checked),
    ).toBe(true);
    expect((boxes[15] as HTMLInputElement).checked).toBe(false);
    const confirm = screen.getByRole('button', { name: 'Import 15 songs' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.importClassTracks).mock.calls[0]![1].placements).toHaveLength(15);
    expect(vi.mocked(api.importClassTracks).mock.calls[0]![1].songBlocks).toBe(true);
  });

  it('replays the selected subset after reopening the URL picker', async () => {
    const onAdded = vi.fn();
    const onPlaylistImportRefresh = vi.fn();
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(16));
    vi.mocked(api.importClassTracks).mockRejectedValueOnce(
      new api.ApiError('Connection interrupted.', 'NETWORK_ERROR', 0),
    );
    const view = render(
      <TrackSearch
        classId="c1"
        onAdded={onAdded}
        onPlaylistImportRefresh={onPlaylistImportRefresh}
      />,
    );
    pasteUrl();
    const dialog = await screen.findByRole('dialog', { name: 'Choose songs' });
    fireEvent.click(within(dialog).getAllByRole('checkbox')[0]!);
    fireEvent.click(within(dialog).getAllByRole('checkbox')[15]!);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import 15 songs' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Connection interrupted.');

    expect(onPlaylistImportRefresh).toHaveBeenCalledOnce();
    expect(onAdded).not.toHaveBeenCalled();

    view.unmount();
    render(<TrackSearch classId="c1" onAdded={onAdded} />);
    pasteUrl();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    const [first, retry] = vi.mocked(api.importClassTracks).mock.calls;
    expect(retry?.[1]).toEqual(first?.[1]);
    expect(api.importPlaylist).toHaveBeenCalledTimes(1);
    expect(api.importTrack).toHaveBeenCalledTimes(15);
    expect(api.importTrack).not.toHaveBeenCalledWith('apple_music', 'p-0', 'user-a');
    expect(api.importTrack).toHaveBeenCalledWith('apple_music', 'p-15', 'user-a');
  });

  it('keeps a shared-class URL attempt and its pending receipt scoped to the original account', async () => {
    const late = deferred<Awaited<ReturnType<typeof api.importClassTracks>>>();
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(1));
    vi.mocked(api.importTrack)
      .mockResolvedValueOnce({ ...IMPORTED_TRACK, id: 'owner-track' })
      .mockResolvedValueOnce({ ...IMPORTED_TRACK, id: 'editor-track' });
    vi.mocked(api.importClassTracks).mockReturnValueOnce(late.promise);
    const owner = render(<TrackSearch userId="owner" classId="c1" onAdded={vi.fn()} />);
    pasteUrl();
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    const original = vi.mocked(api.importClassTracks).mock.calls[0]![1];
    expect(original.placements[0]?.trackId).toBe('owner-track');
    owner.unmount();

    const editorAdded = vi.fn();
    const editor = render(<TrackSearch userId="editor" classId="c1" onAdded={editorAdded} />);
    pasteUrl();
    await waitFor(() => expect(editorAdded).toHaveBeenCalledOnce());
    const editorWrite = vi.mocked(api.importClassTracks).mock.calls[1]![1];
    expect(editorWrite.placements[0]?.trackId).toBe('editor-track');
    expect(editorWrite.operationId).not.toBe(original.operationId);
    expect(sessionStorage.getItem(`ritmo-url-import:owner:c1:${url}`)).toContain(
      original.operationId,
    );
    expect(sessionStorage.getItem(`ritmo-url-import:editor:c1:${url}`)).toBeNull();
    editor.unmount();

    late.reject(new Error('Connection interrupted.'));
    const ownerAdded = vi.fn();
    render(<TrackSearch userId="owner" classId="c1" onAdded={ownerAdded} />);
    pasteUrl();
    await waitFor(() => expect(ownerAdded).toHaveBeenCalledOnce());
    expect(vi.mocked(api.importClassTracks).mock.calls[2]).toEqual(['c1', original, 'guarded']);
    expect(api.importTrack).toHaveBeenCalledTimes(2);
  });

  it.each(['lost', 'confirmed'])(
    'waits for an in-flight URL commit across mounts when the response is %s',
    async (response: 'lost' | 'confirmed') => {
      const late = deferred<Awaited<ReturnType<typeof api.importClassTracks>>>();
      const receiptKey = `ritmo-url-import:user-a:c1:${url}`;
      const onAdded = vi.fn();
      vi.mocked(api.importPlaylist).mockResolvedValue(preview(1));
      vi.mocked(api.importClassTracks).mockReturnValueOnce(late.promise);
      const first = render(<TrackSearch classId="c1" onAdded={onAdded} />);
      pasteUrl();
      await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
      const original = vi.mocked(api.importClassTracks).mock.calls[0]![1];
      const receipt = sessionStorage.getItem(receiptKey);
      expect(receipt).toContain(original.operationId);

      first.unmount();
      render(<TrackSearch classId="c1" onAdded={onAdded} />);
      pasteUrl();
      await act(async () => {});
      expect(api.importClassTracks).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(receiptKey)).toBe(receipt);

      vi.mocked(api.getRunPayload).mockResolvedValue(urlMembership('p-0'));
      if (response === 'lost') late.reject(new Error('Connection interrupted.'));
      else late.resolve([ADDED_CLASS_TRACK]);
      await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
      if (response === 'lost') {
        expect(api.importClassTracks).toHaveBeenCalledTimes(2);
        expect(vi.mocked(api.importClassTracks).mock.calls[1]?.[1]).toEqual(original);
        expect(sessionStorage.getItem(receiptKey)).toBeNull();
      } else {
        expect(api.importClassTracks).toHaveBeenCalledTimes(1);
        expect(sessionStorage.getItem(receiptKey)).toContain('"completed":true');
      }
      expect(api.importPlaylist).toHaveBeenCalledTimes(1);

      // A deliberate import after completion gets a new receipt and occurrence.
      pasteUrl();
      const picker = await screen.findByRole('dialog', { name: 'Choose songs' });
      const repeat = within(picker).getByRole<HTMLInputElement>('checkbox');
      expect(repeat.checked).toBe(false);
      expect(api.importClassTracks).toHaveBeenCalledTimes(response === 'lost' ? 2 : 1);
      fireEvent.click(repeat);
      fireEvent.click(within(picker).getByRole('button', { name: 'Import 1 song' }));
      await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(2));
      const fresh = vi.mocked(api.importClassTracks).mock.lastCall![1];
      expect(fresh.operationId).not.toBe(original.operationId);
      expect(fresh.placements[0]?.id).not.toBe(original.placements[0]?.id);
      expect(api.importPlaylist).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['reopen', 'submit'])(
    'requires explicit selection when %s happens after a dismissed URL import succeeds',
    async (afterSettlement: 'reopen' | 'submit') => {
      const late = deferred<Awaited<ReturnType<typeof api.importClassTracks>>>();
      const onAdded = vi.fn();
      vi.mocked(api.importPlaylist).mockResolvedValue(preview(1));
      vi.mocked(api.importClassTracks).mockReturnValueOnce(late.promise);
      const first = render(<TrackSearch classId="c1" onAdded={onAdded} />);
      pasteUrl();
      await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
      const original: ImportClassTracks = vi.mocked(api.importClassTracks).mock.lastCall![1];
      const committed = original.placements.map((placement) => ({
        ...ADDED_CLASS_TRACK,
        ...placement,
      }));
      first.unmount();

      const reopen = () => render(<TrackSearch classId="c1" onAdded={onAdded} />);
      if (afterSettlement === 'submit') reopen();
      await act(async () => {
        vi.mocked(api.listClassTracks).mockResolvedValue(committed);
        const payload = urlMembership('p-0');
        payload.tracks[0]!.classTrackId = committed[0]!.id;
        vi.mocked(api.getRunPayload).mockResolvedValue(payload);
        late.resolve(committed);
      });
      expect(onAdded).not.toHaveBeenCalled();
      if (afterSettlement === 'reopen') reopen();

      // The parent still has empty membership. A submission must pause before any write.
      pasteUrl();
      const picker = await screen.findByRole('dialog', { name: 'Choose songs' });
      const repeat = within(picker).getByRole<HTMLInputElement>('checkbox');
      expect(repeat.checked).toBe(false);
      expect(api.importClassTracks).toHaveBeenCalledTimes(1);
      expect(api.importTrack).toHaveBeenCalledTimes(1);

      fireEvent.click(repeat);
      fireEvent.click(within(picker).getByRole('button', { name: 'Import 1 song' }));
      await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
      expect(api.importClassTracks).toHaveBeenCalledTimes(2);
      const fresh = vi.mocked(api.importClassTracks).mock.lastCall![1];
      expect(fresh.operationId).not.toBe(original.operationId);
      expect(fresh.placements[0]?.id).not.toBe(original.placements[0]?.id);
      expect(fresh.orderedIds).toEqual([original.placements[0]?.id, fresh.placements[0]?.id]);
    },
  );

  it.each([
    ['12345', 'soundcloud:tracks:12345'],
    ['soundcloud:tracks:12345', '12345'],
  ])(
    'offers selection before importing a SoundCloud alias %s of stored %s',
    async (incoming: string, stored: string) => {
      const occurrence = { ...preview(1).occurrences[0]!, provider: 'soundcloud' as const };
      vi.mocked(api.importPlaylist).mockResolvedValue({
        occurrences: [{ ...occurrence, providerTrackId: incoming }],
      });
      const membership = urlMembership(stored);
      membership.tracks[0]!.providerRefs[0]!.provider = 'soundcloud';
      vi.mocked(api.getRunPayload).mockResolvedValue(membership);

      render(<TrackSearch classId="c1" onAdded={vi.fn()} />);
      pasteUrl();
      const picker = await screen.findByRole('dialog', { name: 'Choose songs' });
      const match = within(picker).getByRole<HTMLInputElement>('checkbox', {
        name: /already in class/,
      });
      expect(match.checked).toBe(false);
      expect(api.importTrack).not.toHaveBeenCalled();
      expect(api.importClassTracks).not.toHaveBeenCalled();
    },
  );

  it.each([
    'during resolution',
    'during the guarded write',
    'as a SoundCloud alias during resolution',
    'as a SoundCloud alias during the guarded write',
  ])('asks before duplicating a placement another editor adds %s', async (timing: string) => {
    const soundCloudAlias = timing.includes('SoundCloud alias');
    const duringWrite = timing.includes('guarded write');
    const occurrence = preview(1).occurrences[0]!;
    vi.mocked(api.importPlaylist).mockResolvedValue({
      occurrences: [
        soundCloudAlias
          ? { ...occurrence, provider: 'soundcloud', providerTrackId: 'soundcloud:tracks:12345' }
          : occurrence,
      ],
    });
    const external = {
      ...ADDED_CLASS_TRACK,
      id: 'external-placement',
      trackId: 'other-library-id',
    };
    const after = urlMembership(soundCloudAlias ? '12345' : 'p-0');
    if (soundCloudAlias) after.tracks[0]!.providerRefs[0]!.provider = 'soundcloud';
    after.tracks[0]!.classTrackId = external.id;
    after.tracks[0]!.track.id = external.trackId;
    function addElsewhere() {
      vi.mocked(api.listClassTracks).mockResolvedValue([external]);
      vi.mocked(api.getRunPayload).mockResolvedValue(after);
    }
    if (!duringWrite)
      vi.mocked(api.importTrack).mockImplementationOnce(async () => {
        addElsewhere();
        return IMPORTED_TRACK;
      });
    else
      vi.mocked(api.importClassTracks).mockImplementationOnce(
        async (_id: string, body: GuardedImportClassTracks) => {
          expect(body.expectedTracks).toEqual([]);
          expect(body.placements[0]?.duplicateGuard).toMatchObject({
            provider: soundCloudAlias ? 'soundcloud' : 'apple_music',
            providerTrackId: soundCloudAlias ? 'soundcloud:tracks:12345' : 'p-0',
          });
          expect(body.placements[0]?.duplicateGuard?.allowedPlacementIds).not.toContain(
            external.id,
          );
          addElsewhere();
          throw new api.ApiError('Class changed', 'CONFLICT', 409);
        },
      );
    render(<TrackSearch classId="c1" onAdded={vi.fn()} />);
    pasteUrl();
    const picker = await screen.findByRole('dialog', { name: 'Choose songs' });
    const duplicate = within(picker).getByRole<HTMLInputElement>('checkbox', {
      name: /already in class/,
    });
    expect(duplicate.checked).toBe(false);
    expect(api.importClassTracks).toHaveBeenCalledTimes(duringWrite ? 1 : 0);
    fireEvent.click(duplicate);
    fireEvent.click(within(picker).getByRole('button', { name: 'Import 1 song' }));
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('Playlist URL').value).toBe(''),
    );
    const committed = vi.mocked(api.importClassTracks).mock.lastCall![1];
    expect(committed.orderedIds[0]).toBe(external.id);
    expect(committed.placements[0]).toMatchObject({
      duplicateGuard: { allowedPlacementIds: expect.arrayContaining([external.id]) },
    });
  });

  it('reviews only the unresolved song when someone placed it during a partial retry', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(2));
    vi.mocked(api.importTrack)
      .mockResolvedValueOnce({ ...IMPORTED_TRACK, id: 'a' })
      .mockRejectedValueOnce(new api.ApiError('Wait', 'RATE_LIMITED', 429))
      .mockResolvedValue({ ...IMPORTED_TRACK, id: 'b' });
    render(<TrackSearch classId="c1" onAdded={vi.fn()} />);
    pasteUrl();
    await screen.findByText(/Couldn’t import 1 of 2/);
    const [first] = vi.mocked(api.importClassTracks).mock.lastCall![1].placements;
    vi.mocked(api.listClassTracks).mockResolvedValue([
      { ...ADDED_CLASS_TRACK, ...first! },
      { ...ADDED_CLASS_TRACK, id: 'manual-b', trackId: 'b' },
    ]);
    const payload = urlMembership('p-0', 'p-1');
    payload.tracks[0]!.classTrackId = first!.id;
    payload.tracks[1]!.classTrackId = 'manual-b';
    vi.mocked(api.getRunPayload).mockResolvedValue(payload);
    fireEvent.click(screen.getByRole('button', { name: /^Import$/ }));
    const picker = await screen.findByRole('dialog', { name: 'Choose songs' });
    expect(within(picker).getAllByRole('checkbox')).toHaveLength(1);
    expect(
      within(picker).getByRole<HTMLInputElement>('checkbox', { name: /Song 2, already in class/ })
        .checked,
    ).toBe(false);
    expect(api.importPlaylist).toHaveBeenCalledTimes(1);
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
  });

  it('requires explicit selection immediately after an acknowledged same-URL import', async () => {
    const onAdded = vi.fn();
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(1));
    render(<TrackSearch classId="c1" onAdded={onAdded} />);
    pasteUrl();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    vi.mocked(api.getRunPayload).mockResolvedValue(urlMembership('p-0'));

    // Parent class data is still empty, and the acknowledged receipt has been cleared.
    pasteUrl();
    const picker = await screen.findByRole('dialog', { name: 'Choose songs' });
    expect(within(picker).getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
  });

  it('uses current membership after successive dismissed writes and an intentional deletion', async () => {
    const onAdded = vi.fn();
    let rows: Awaited<ReturnType<typeof api.listClassTracks>> = [];
    vi.mocked(api.listClassTracks).mockImplementation(async () => rows);
    vi.mocked(api.getRunPayload).mockImplementation(async () =>
      urlMembership(...rows.map((row) => row.trackId)),
    );
    vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => ({
      ...IMPORTED_TRACK,
      id,
    }));
    vi.mocked(api.importPlaylist).mockResolvedValueOnce(preview(1)).mockResolvedValue(preview(2));

    const open = (classContents?: ClassContents) =>
      render(<TrackSearch classId="c1" onAdded={onAdded} classContents={classContents} />);
    async function finishWhileDismissed(
      view: ReturnType<typeof open>,
      commitCount: number,
      submit: () => void,
    ) {
      const late = deferred<Awaited<ReturnType<typeof api.importClassTracks>>>();
      vi.mocked(api.importClassTracks).mockReturnValueOnce(late.promise);
      submit();
      await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(commitCount));
      view.unmount();
      const commit: ImportClassTracks = vi.mocked(api.importClassTracks).mock.lastCall![1];
      await act(async () => {
        rows = [
          ...rows,
          ...commit.placements.map((placement) => ({
            ...ADDED_CLASS_TRACK,
            ...placement,
            position: rows.length,
          })),
        ];
        late.resolve(rows);
      });
    }

    const first = open();
    await finishWhileDismissed(first, 1, pasteUrl);

    const second = open();
    pasteUrl();
    const secondPicker = await screen.findByRole('dialog', { name: 'Choose songs' });
    expect(
      within(secondPicker)
        .getAllByRole<HTMLInputElement>('checkbox')
        .map((box) => box.checked),
    ).toEqual([false, true]);
    await finishWhileDismissed(second, 2, () => {
      fireEvent.click(within(secondPicker).getByRole('button', { name: 'Import 1 song' }));
    });

    const third = open();
    pasteUrl();
    const thirdPicker = await screen.findByRole('dialog', { name: 'Choose songs' });
    expect(
      within(thirdPicker)
        .getAllByRole<HTMLInputElement>('checkbox')
        .map((box) => box.checked),
    ).toEqual([false, false]);
    third.unmount();

    // Delete the latest placement while retaining the older one. The Builder
    // and the dismissed receipt both still claim the deleted song is present.
    rows = rows.filter((row) => row.trackId !== 'p-1');
    open(classWith('apple_music:p-0', 'apple_music:p-1'));
    pasteUrl();
    const afterDelete = await screen.findByRole('dialog', { name: 'Choose songs' });
    expect(
      within(afterDelete).getByRole<HTMLInputElement>('checkbox', {
        name: '1. Song 1, already in class',
      }).checked,
    ).toBe(false);
    expect(
      within(afterDelete).getByRole<HTMLInputElement>('checkbox', { name: '2. Song 2' }).checked,
    ).toBe(true);
    expect(onAdded).not.toHaveBeenCalled();
    expect(api.importClassTracks).toHaveBeenCalledTimes(2);
  });

  it('allows a retry without writing if current membership cannot be loaded', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(1));
    vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error('Class unavailable.'));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    expect((await screen.findByRole('alert')).textContent).toBe('Class unavailable.');
    expect(api.importTrack).not.toHaveBeenCalled();
    expect(api.importClassTracks).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLInputElement>('Playlist URL').value).toBe(url);
    fireEvent.click(screen.getByRole('button', { name: /^Import$/ }));
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
  });

  it('ignores a membership read that settles after a class switch', async () => {
    const membership = deferred<Awaited<ReturnType<typeof api.getRunPayload>>>();
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(1));
    vi.mocked(api.getRunPayload).mockReturnValueOnce(membership.promise);
    const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    await waitFor(() => expect(api.getRunPayload).toHaveBeenCalledWith('c1'));
    view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
    await act(async () => membership.resolve(urlMembership()));
    expect(api.importClassTracks).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();

    pasteUrl();
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.importClassTracks).mock.lastCall?.[0]).toBe('c2');
  });

  it('shows a partial 429 and retries only the unresolved URL occurrence', async () => {
    const onAdded = vi.fn();
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(2));
    vi.mocked(api.importTrack)
      .mockResolvedValueOnce(IMPORTED_TRACK)
      .mockRejectedValueOnce(new api.ApiError('Too many requests.', 'RATE_LIMITED', 429));
    render(<TrackSearch classId="c1" onAdded={onAdded} />);
    pasteUrl();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Couldn’t import 1 of 2 songs. Too many requests.',
    );
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    const committed = vi.mocked(api.importClassTracks).mock.lastCall![1].placements[0]!;
    vi.mocked(api.listClassTracks).mockResolvedValue([{ ...ADDED_CLASS_TRACK, ...committed }]);

    fireEvent.click(screen.getByRole('button', { name: /^Import$/ }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.importPlaylist).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(api.importTrack).mock.calls.map(([, id]: Parameters<typeof api.importTrack>) => id),
    ).toEqual(['p-0', 'p-1', 'p-1']);
    expect(api.importClassTracks).toHaveBeenCalledTimes(2);
    const retry = vi.mocked(api.importClassTracks).mock.lastCall![1];
    expect(retry.placements).toHaveLength(1);
    expect(retry.orderedIds).toEqual([committed.id, retry.placements[0]?.id]);
  });

  it('lets an instructor exclude a permanent 404 after confirming the pending write', async () => {
    const firstPreview = preview(2);
    vi.mocked(api.importPlaylist)
      .mockResolvedValueOnce(firstPreview)
      .mockResolvedValueOnce(preview(3));
    vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
      if (id === 'p-1') throw new api.ApiError('No such track at the provider.', 'NOT_FOUND', 404);
      return { ...IMPORTED_TRACK, id };
    });
    let rows: Awaited<ReturnType<typeof api.listClassTracks>> = [];
    vi.mocked(api.listClassTracks).mockImplementation(async () => rows);
    vi.mocked(api.getRunPayload).mockImplementation(async () =>
      urlMembership(...rows.map((row) => row.trackId)),
    );
    vi.mocked(api.importClassTracks)
      .mockImplementationOnce(async (_class: string, body: ImportClassTracks) => {
        rows = body.placements.map((placement) => ({ ...ADDED_CLASS_TRACK, ...placement }));
        throw new Error('Connection interrupted.');
      })
      .mockImplementation(async (_class: string, body: ImportClassTracks) => {
        for (const placement of body.placements) {
          if (!rows.some((row) => row.id === placement.id))
            rows = [...rows, { ...ADDED_CLASS_TRACK, ...placement, position: rows.length }];
        }
        return rows;
      });
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    expect((await screen.findByRole('alert')).textContent).toBe('Connection interrupted.');
    expect(screen.queryByRole('button', { name: 'Preview playlist again' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Import$/ }));
    const review = await screen.findByRole('button', { name: 'Preview playlist again' });
    expect(screen.getByRole('alert').textContent).toContain('No such track at the provider.');
    const [first, replay] = vi.mocked(api.importClassTracks).mock.calls;
    expect(replay?.[1]).toEqual(first?.[1]);
    expect(api.importPlaylist).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(api.importTrack).mock.calls.map(([, id]: Parameters<typeof api.importTrack>) => id),
    ).toEqual(['p-0', 'p-1', 'p-1']);

    fireEvent.click(review);
    const picker = await screen.findByRole('dialog', { name: 'Choose songs' });
    const boxes = within(picker).getAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map((box) => box.checked)).toEqual([false, true, true]);
    fireEvent.click(boxes[1]!);
    fireEvent.click(within(picker).getByRole('button', { name: 'Import 1 song' }));
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('Playlist URL').value).toBe(''),
    );
    expect(rows.map((row) => row.trackId)).toEqual(['p-0', 'p-2']);
    expect(api.importTrack).toHaveBeenLastCalledWith('apple_music', 'p-2', 'user-a');
  });

  it('opens 100 plain rows in under 2 seconds and does not commit until confirm', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(100));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    const started = performance.now();
    pasteUrl();
    const boxes = await screen.findAllByRole('checkbox');
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(boxes).toHaveLength(100);
    expect(api.importPlaylist).toHaveBeenCalledTimes(1);
    expect(api.importClassTracks).not.toHaveBeenCalled();
  });

  it('shows the over-100 limit and does not open the picker', async () => {
    vi.mocked(api.importPlaylist).mockRejectedValue(
      new api.ApiError('Playlist has 140 songs. The limit is 100.', 'VALIDATION_ERROR', 422),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    expect((await screen.findByRole('alert')).textContent).toContain('140');
    expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
    expect(api.importClassTracks).not.toHaveBeenCalled();
  });

  it('shows connect copy and Manage connections when Spotify is not linked', async () => {
    const onOpenConnections = vi.fn();
    vi.mocked(api.importPlaylist).mockRejectedValue(
      new api.ApiError('Connect Spotify to import this playlist.', 'NOT_CONNECTED', 409),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={onOpenConnections} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    fireEvent.change(screen.getByLabelText('Playlist URL'), {
      target: { value: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Connect Spotify to import this playlist.');
    const recovery = within(alert).getByRole('button', {
      name: 'Manage connections for playlist import',
    });
    expect(recovery.textContent).toBe('Manage connections');
    fireEvent.click(recovery);
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
  });

  it('shows reconnect copy when Spotify rejects the user token', async () => {
    const onOpenConnections = vi.fn();
    vi.mocked(api.importPlaylist).mockRejectedValue(
      new api.ApiError('Reconnect Spotify to import this playlist.', 'REAUTH_REQUIRED', 409),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={onOpenConnections} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    fireEvent.change(screen.getByLabelText('Playlist URL'), {
      target: { value: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Reconnect Spotify to import this playlist.');
    expect(alert.className).toContain('text-state-caution');
    const recovery = within(alert).getByRole('button', {
      name: 'Manage connections for playlist import',
    });
    expect(recovery.textContent).toBe('Manage connections');
    fireEvent.click(recovery);
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
  });

  it('rejects a malformed Spotify playlist id before the request', async () => {
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    fireEvent.change(screen.getByLabelText('Playlist URL'), {
      target: { value: 'https://open.spotify.com/playlist/invalid000000000000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Unsupported playlist URL. Paste a public Spotify, SoundCloud, or Apple Music playlist link.',
    );
    expect(api.importPlaylist).not.toHaveBeenCalled();
    expect(screen.queryByText('A music provider is temporarily unavailable.')).toBeNull();
  });

  it('shows the ownership sentence when Spotify forbids a well-shaped playlist', async () => {
    vi.mocked(api.importPlaylist).mockRejectedValue(
      new api.ApiError(
        'Spotify only lets Ritmo read playlists you own or collaborate on.',
        'PROVIDER_FORBIDDEN',
        403,
      ),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    fireEvent.change(screen.getByLabelText('Playlist URL'), {
      target: { value: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Spotify only lets Ritmo read playlists you own or collaborate on.',
    );
    expect(api.importPlaylist).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('A music provider is temporarily unavailable.')).toBeNull();
  });

  it('keeps a provider outage sentence for a well-shaped Spotify playlist', async () => {
    vi.mocked(api.importPlaylist).mockRejectedValue(
      new api.ApiError('A music provider is temporarily unavailable.', 'PROVIDER_UNAVAILABLE', 502),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    fireEvent.change(screen.getByLabelText('Playlist URL'), {
      target: { value: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'A music provider is temporarily unavailable.',
    );
    expect(api.importPlaylist).toHaveBeenCalledTimes(1);
  });

  it('shows the try-again message on PROVIDER_TIMEOUT and keeps the URL', async () => {
    vi.mocked(api.importPlaylist).mockRejectedValue(
      new api.ApiError('upstream', 'PROVIDER_TIMEOUT', 504),
    );
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The playlist took too long to load. Try again.',
    );
    expect((screen.getByLabelText('Playlist URL') as HTMLInputElement).value).toBe(url);
    expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
    expect(api.importClassTracks).not.toHaveBeenCalled();
  });

  it('writes nothing when the picker is cancelled', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(16));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    await screen.findByRole('dialog', { name: 'Choose songs' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
    expect(api.importClassTracks).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Playlist URL') as HTMLInputElement).value).toBe(url);
  });

  it('hides paste-a-link when the destination is a plan block', () => {
    render(<TrackSearch classId="c1" planBlockId="block-1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
    expect(screen.queryByRole('button', { name: 'Import Playlist URL' })).toBeNull();
  });

  it('opens paste-a-link without a SoundCloud-only placeholder and follows the pasted link', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(2));
    render(
      <TrackSearch classId="c1" onAdded={() => {}} requestedMode="playlist" requestedModeKey={1} />,
    );
    const input = screen.getByLabelText('Playlist URL') as HTMLInputElement;
    expect(input.placeholder).toBe('Paste a Spotify, Apple Music, or SoundCloud playlist link');
    expect(screen.getByRole('button', { name: 'SoundCloud', pressed: true })).toBeTruthy();

    fireEvent.change(input, { target: { value: 'not a url' } });
    expect(screen.getByRole('button', { name: 'SoundCloud', pressed: true })).toBeTruthy();

    const spotify = 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M';
    fireEvent.change(input, { target: { value: spotify } });
    expect(screen.getByRole('button', { name: 'Spotify', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(api.importPlaylist).toHaveBeenCalledWith('c1', spotify));
  });

  it('offers paste on the class picker when tracks already exist', () => {
    vi.mocked(api.listClassTracks).mockResolvedValue([
      { ...ADDED_CLASS_TRACK, id: 'existing-placement', position: 0, updatedAt: 4 },
    ]);
    render(
      <TrackSearch classId="c1" onAdded={() => {}} requestedMode="playlist" requestedModeKey={1} />,
    );
    expect(screen.getByRole('button', { name: 'Import Playlist URL', pressed: true })).toBeTruthy();
    expect(screen.getByLabelText('Playlist URL')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
  });

  it('keeps paste off the block picker when tracks already exist', () => {
    vi.mocked(api.listClassTracks).mockResolvedValue([
      { ...ADDED_CLASS_TRACK, id: 'existing-placement', position: 0, updatedAt: 4 },
    ]);
    render(
      <TrackSearch
        classId="c1"
        planBlockId="block-1"
        onAdded={() => {}}
        requestedMode="playlist"
        requestedModeKey={1}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Import Playlist URL' })).toBeNull();
    expect(screen.queryByLabelText('Playlist URL')).toBeNull();
    expect(screen.getByRole('button', { name: 'Search', pressed: true })).toBeTruthy();
  });

  it('imports a short playlist directly when none of its songs are already in class', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(8));
    render(
      <TrackSearch
        classId="c1"
        onAdded={() => {}}
        classContents={classWith('apple_music:someone-else')}
      />,
    );
    pasteUrl();
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Choose songs' })).toBeNull();
    expect(vi.mocked(api.importClassTracks).mock.calls[0]![1].placements).toHaveLength(8);
  });

  it('opens the picker for a short playlist only when a song is already in class', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(8));
    vi.mocked(api.getRunPayload).mockResolvedValue(urlMembership('p-0'));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    const dialog = await screen.findByRole('dialog', { name: 'Choose songs' });
    expect(api.importClassTracks).not.toHaveBeenCalled();
    expect(api.listClassTracks).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('Already in class');
    const boxes = dialog.querySelectorAll('input[type="checkbox"]');
    expect((boxes[0] as HTMLInputElement).checked).toBe(false);
    expect(
      Array.from(boxes)
        .slice(1)
        .every((box) => (box as HTMLInputElement).checked),
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Import 7 songs' }));
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    const body = vi.mocked(api.importClassTracks).mock.calls[0]![1];
    expect(body.songBlocks).toBe(true);
    expect(body.placements).toHaveLength(7);
  });

  it('keeps the 15 cap when a long playlist includes songs already in class', async () => {
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(16));
    vi.mocked(api.getRunPayload).mockResolvedValue(urlMembership('p-0'));
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    const dialog = await screen.findByRole('dialog', { name: 'Choose songs' });
    const boxes = dialog.querySelectorAll('input[type="checkbox"]');
    expect(boxes).toHaveLength(16);
    expect((boxes[0] as HTMLInputElement).checked).toBe(false);
    expect(
      Array.from(boxes)
        .slice(1)
        .every((box) => (box as HTMLInputElement).checked),
    ).toBe(true);
    fireEvent.click(boxes[0]!);
    expect(screen.getByRole('alert').textContent).toBe('Choose at most 15 songs.');
    expect((boxes[0] as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Import 15 songs' })).toBeTruthy();
  });

  it('appends song blocks after existing placements and leaves their labels alone', async () => {
    vi.mocked(api.listClassTracks).mockResolvedValue([
      { ...ADDED_CLASS_TRACK, id: 'existing-placement', position: 0, updatedAt: 4 },
    ]);
    vi.mocked(api.importPlaylist).mockResolvedValue(preview(2));
    vi.mocked(api.importTrack).mockImplementation(
      async (_provider: Provider, providerTrackId: string) => ({
        ...IMPORTED_TRACK,
        id: `lib-${providerTrackId}`,
        title: `Library ${providerTrackId}`,
      }),
    );
    const updateBlock = vi.spyOn(api, 'updateClassPlanBlock');
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    pasteUrl();
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    const body = vi.mocked(api.importClassTracks).mock.calls[0]![1];
    expect(body.songBlocks).toBe(true);
    expect(body.planBlockId).toBeUndefined();
    expect(body.orderedIds[0]).toBe('existing-placement');
    expect(body.orderedIds).toHaveLength(3);
    expect(body.placements.map((placement: { id: string }) => placement.id)).not.toContain(
      'existing-placement',
    );
    expect(updateBlock).not.toHaveBeenCalled();
    updateBlock.mockRestore();
  });
});

describe('TrackSearch Spotify paste session snapshot', () => {
  const spotifyUrl = 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M';

  function spotifyConnection(expiresAt: number): MusicConnectionView {
    return {
      id: 'conn-spotify',
      userId: 'u1',
      provider: 'spotify',
      providerUserId: null,
      scope: 'user-library-read playlist-read-private streaming',
      expiresAt,
      createdAt: 1,
      updatedAt: 1,
    };
  }

  function spotifyPreview() {
    return {
      occurrences: [
        {
          index: 0,
          title: 'Warmup',
          artist: 'QA',
          durationMs: 180_000,
          provider: 'spotify' as const,
          providerTrackId: 'sp-1',
        },
      ],
    };
  }

  beforeEach(() => {
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.importTrack).mockResolvedValue(IMPORTED_TRACK);
    vi.mocked(api.importClassTracks).mockResolvedValue([ADDED_CLASS_TRACK]);
  });

  async function openSpotifyPaste() {
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    // A passed access-token expiry is not a lost grant: the server refreshes (RF-216).
    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(screen.queryByText('Session expired')).toBeNull();
  }

  function submitSpotifyUrl() {
    fireEvent.change(screen.getByLabelText('Playlist URL'), { target: { value: spotifyUrl } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  }

  it('rereads connections after a working Spotify paste import', async () => {
    vi.mocked(api.listConnections)
      .mockResolvedValueOnce([spotifyConnection(1)])
      .mockResolvedValue([spotifyConnection(Date.now() + 3_600_000)]);
    vi.mocked(api.importPlaylist).mockResolvedValue(spotifyPreview());

    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    await openSpotifyPaste();
    submitSpotifyUrl();

    await waitFor(() => expect(api.importPlaylist).toHaveBeenCalledWith('c1', spotifyUrl));
    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(screen.queryByText('Session expired')).toBeNull();
    expect(screen.getByText(/Spotify library is available/i)).toBeTruthy();
    expect(api.listConnections).toHaveBeenCalledTimes(2);
  });

  it('shows the reconnect message and does not reread when the Spotify paste import is refused', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection(1)]);
    vi.mocked(api.importPlaylist).mockRejectedValue(
      new api.ApiError('Reconnect Spotify to import this playlist.', 'REAUTH_REQUIRED', 409),
    );

    render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={() => {}} />);
    await openSpotifyPaste();
    submitSpotifyUrl();

    expect(await screen.findByText('Reconnect Spotify to import this playlist.')).toBeTruthy();
    expect(api.listConnections).toHaveBeenCalledTimes(1);
  });

  it('does not reread connections after an Apple Music paste', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.importPlaylist).mockResolvedValue({
      occurrences: [
        {
          index: 0,
          title: 'Song 1',
          artist: 'QA',
          durationMs: 180_000,
          provider: 'apple_music',
          providerTrackId: 'am-1',
        },
      ],
    });

    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
    fireEvent.change(screen.getByLabelText('Playlist URL'), {
      target: { value: 'https://music.apple.com/us/playlist/demo/pl.demo' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    expect(api.listConnections).toHaveBeenCalledTimes(1);
  });
});

describe('TrackSearch likes paging (RF-149)', () => {
  const liked = (provider: Provider, id: string, title: string): TrackSearchResult => ({
    provider,
    providerTrackId: id,
    providerUri: null,
    title,
    artist: 'Liked Artist',
    albumArtUrl: null,
    durationMs: 180000,
  });
  const addButton = (title: string) => `Add ${title} by Liked Artist`;

  beforeEach(() => {
    vi.mocked(api.listConnections).mockResolvedValue([]);
  });

  it.each([
    ['apple_music', 'Apple Music'],
    ['soundcloud', 'SoundCloud'],
  ] as const)(
    'loads %s liked songs past the first 200 with Load more',
    async (provider: Provider, label: string) => {
      const firstPage = Array.from({ length: 200 }, (_, i) =>
        liked(provider, `first-${i + 1}`, `First ${i + 1}`),
      );
      // The second page overlaps the first by one song, which is not shown twice.
      const secondPage = [
        liked(provider, 'first-200', 'First 200'),
        liked(provider, 'second-1', 'Second 1'),
        liked(provider, 'second-2', 'Second 2'),
      ];
      vi.mocked(api.listLikesPage)
        .mockResolvedValueOnce({ items: firstPage, nextCursor: 'cursor-2' })
        .mockResolvedValueOnce({ items: secondPage, nextCursor: null });
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: label }));
      fireEvent.click(screen.getByRole('button', { name: 'My likes' }));

      await screen.findByRole('button', { name: addButton('First 200') });
      expect(api.listLikesPage).toHaveBeenCalledWith(provider);
      expect(screen.queryByRole('button', { name: addButton('Second 1') })).toBeNull();
      // More pages remain, so 200 is what has loaded, not the whole library (RF-242).
      expect(browseStatus().textContent).toBe(
        `200 liked tracks loaded so far from ${label}. More remain.`,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
      await screen.findByRole('button', { name: addButton('Second 1') });
      expect(api.listLikesPage).toHaveBeenLastCalledWith(provider, { cursor: 'cursor-2' });
      expect(screen.getByRole('button', { name: addButton('Second 2') })).toBeTruthy();
      expect(screen.getAllByRole('button', { name: addButton('First 200') })).toHaveLength(1);
      expect(screen.getByRole('button', { name: addButton('First 1') })).toBeTruthy();
      expect(browseStatus().textContent).toBe(`202 liked tracks on ${label}.`);
      // The last page has no cursor, so there is nothing more to load.
      expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
      expect(api.listLikesPage).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps the loaded likes when Load more fails, and retries the same page', async () => {
    vi.mocked(api.listLikesPage)
      .mockResolvedValueOnce({ items: [liked('soundcloud', 'a', 'Kept')], nextCursor: 'cursor-2' })
      .mockRejectedValueOnce(new Error('SoundCloud is temporarily unavailable.'))
      .mockResolvedValueOnce({ items: [liked('soundcloud', 'b', 'Later')], nextCursor: null });
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'SoundCloud' }));
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    await screen.findByRole('button', { name: addButton('Kept') });

    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
    const alert = await screen.findByText(
      'Couldn’t load more songs: SoundCloud is temporarily unavailable.',
    );
    expect(alert.getAttribute('role')).toBe('alert');
    expect(screen.getByRole('button', { name: addButton('Kept') })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
    await screen.findByRole('button', { name: addButton('Later') });
    expect(vi.mocked(api.listLikesPage).mock.calls.slice(1)).toEqual([
      ['soundcloud', { cursor: 'cursor-2' }],
      ['soundcloud', { cursor: 'cursor-2' }],
    ]);
    expect(screen.queryByText(/Couldn’t load more songs/)).toBeNull();
    expect(screen.getByRole('button', { name: addButton('Kept') })).toBeTruthy();
  });

  it('drops a Load more page that lands after the provider changes', async () => {
    const late = deferred<api.LikesPage>();
    vi.mocked(api.listLikesPage)
      .mockResolvedValueOnce({
        items: [liked('soundcloud', 'a', 'SoundCloud Like')],
        nextCursor: 'cursor-2',
      })
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({
        items: [liked('apple_music', 'x', 'Apple Like')],
        nextCursor: null,
      });
    render(<TrackSearch classId="c1" onAdded={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'SoundCloud' }));
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    await screen.findByRole('button', { name: addButton('SoundCloud Like') });
    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));

    fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
    await screen.findByRole('button', { name: addButton('Apple Like') });
    await act(async () => {
      late.resolve({
        items: [liked('soundcloud', 'b', 'Late SoundCloud')],
        nextCursor: 'cursor-3',
      });
      await late.promise;
    });
    expect(screen.queryByRole('button', { name: addButton('Late SoundCloud') })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Loading more songs…' })).toBeNull();
  });
});

describe('TrackSearch Load more follow-ups (RF-242)', () => {
  const liked = (id: string, title: string): TrackSearchResult => ({
    provider: 'soundcloud',
    providerTrackId: id,
    providerUri: null,
    title,
    artist: 'Liked Artist',
    albumArtUrl: null,
    durationMs: 180000,
  });
  const addButton = (title: string) => `Add ${title} by Liked Artist`;
  const reauthError = () =>
    new api.ApiError('Reconnect your SoundCloud account.', 'REAUTH_REQUIRED', 409);
  const rejectedCursorError = () =>
    new api.ApiError('Invalid likes cursor.', 'VALIDATION_ERROR', 422);

  beforeEach(() => {
    // SoundCloud is connected, so only a failed read can show it as expired.
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(null)]);
  });

  /** SoundCloud's My likes with a first page that has `nextCursor`. */
  async function openLikes(
    first: api.LikesPage,
    props: Partial<Parameters<typeof TrackSearch>[0]> = {},
  ) {
    vi.mocked(api.listLikesPage).mockResolvedValueOnce(first);
    const view = render(<TrackSearch classId="c1" onAdded={() => {}} {...props} />);
    await screen.findByText('SoundCloud library is available.');
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    await waitFor(() => expect(api.listLikesPage).toHaveBeenCalledWith('soundcloud'));
    return view;
  }

  it('offers Load more under an empty first page that has a next cursor', async () => {
    await openLikes({ items: [], nextCursor: 'cursor-2' });

    const more = await screen.findByRole('button', { name: 'Load more songs' });
    // The empty page is not the whole library, on screen or to a screen reader.
    expect(screen.getByText('No liked tracks loaded so far from SoundCloud.')).toBeTruthy();
    expect(screen.queryByText('No liked tracks on SoundCloud.')).toBeNull();
    expect(browseStatus().textContent).toBe(
      'No liked tracks loaded so far from SoundCloud. More remain.',
    );

    vi.mocked(api.listLikesPage).mockResolvedValueOnce({
      items: [liked('b', 'Second Page')],
      nextCursor: null,
    });
    fireEvent.click(more);
    await screen.findByRole('button', { name: addButton('Second Page') });
    expect(api.listLikesPage).toHaveBeenLastCalledWith('soundcloud', { cursor: 'cursor-2' });
    expect(browseStatus().textContent).toBe('1 liked track on SoundCloud.');
    expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
  });

  it('still says there are no likes when the empty first page is the last', async () => {
    await openLikes({ items: [], nextCursor: null });

    await waitFor(() => expect(browseStatus().textContent).toBe('No liked tracks on SoundCloud.'));
    // The visible line says the same as the screen-reader status.
    expect(screen.getAllByText('No liked tracks on SoundCloud.')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
  });

  it("shows the provider's Reconnect when Load more needs reauthorization", async () => {
    const onOpenConnections = vi.fn();
    const view = await openLikes(
      { items: [liked('a', 'Kept')], nextCursor: 'cursor-2' },
      { onOpenConnections },
    );
    vi.mocked(api.listLikesPage).mockRejectedValueOnce(reauthError());
    fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Session expired/);
    expect(alert.textContent).toMatch(/Reconnect your SoundCloud account\./);
    expect(alert.className).toContain('text-state-caution');
    expect(screen.queryByText(/Couldn’t load more songs/)).toBeNull();
    // The provider itself now reads as expired, with the way to reconnect.
    expect(screen.getByText(/Reconnect SoundCloud to browse your library/)).toBeTruthy();
    // RF-249: the failure's own footer carries the action, as well as the provider row.
    fireEvent.click(
      within(alert).getByRole('button', { name: 'Manage connections (session expired)' }),
    );
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button', { name: /Manage connections/ })).toHaveLength(2);
    expect(
      screen.getByRole('button', { name: 'Manage connections (session expired)' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Manage connections for SoundCloud' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Manage connections' })).toBeNull();
    // The same page would fail again until the account is reconnected.
    expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
    expect(screen.getByRole('button', { name: addButton('Kept') })).toBeTruthy();

    // Reconnected in place: the list continues from the page it stopped at.
    vi.mocked(api.listLikesPage).mockResolvedValueOnce({
      items: [liked('b', 'After Reconnect')],
      nextCursor: null,
    });
    view.rerender(
      <TrackSearch
        classId="c1"
        onAdded={() => {}}
        onOpenConnections={onOpenConnections}
        connectionRevision={1}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));
    await screen.findByRole('button', { name: addButton('After Reconnect') });
    expect(vi.mocked(api.listLikesPage).mock.calls.slice(1)).toEqual([
      ['soundcloud', { cursor: 'cursor-2' }],
      ['soundcloud', { cursor: 'cursor-2' }],
    ]);
    expect(screen.queryByText(/Session expired/)).toBeNull();
  });

  it('ignores a first-page expiry from before the connection refresh', async () => {
    const old = deferred<api.LikesPage>();
    const current = deferred<api.LikesPage>();
    vi.mocked(api.listLikesPage)
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);
    const props = { classId: 'c1', onAdded: () => {}, onOpenConnections: vi.fn() };
    const view = render(<TrackSearch {...props} />);
    await screen.findByText('SoundCloud library is available.');
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    expect(api.listLikesPage).toHaveBeenCalledExactlyOnceWith('soundcloud');

    const refreshed = deferred<MusicConnectionView[]>();
    vi.mocked(api.listConnections).mockReturnValueOnce(refreshed.promise);
    view.rerender(<TrackSearch {...props} connectionRevision={1} />);
    await act(async () => refreshed.resolve([soundcloudConnection(Date.now() + 60_000)]));
    expect(api.listConnections).toHaveBeenCalledTimes(2);

    await act(async () => old.reject(reauthError()));
    expect(screen.queryAllByText(/Session expired|Reconnect SoundCloud/)).toHaveLength(0);
    expect(browseStatus().textContent).toBe('Loading your SoundCloud likes…');
    expect(api.listLikesPage).toHaveBeenCalledTimes(2);

    await act(async () =>
      current.resolve({ items: [liked('a', 'Current Like')], nextCursor: 'current-2' }),
    );
    expect(screen.getByRole('button', { name: addButton('Current Like') })).toBeTruthy();
    vi.mocked(api.listLikesPage).mockResolvedValueOnce({ items: [], nextCursor: null });
    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
    expect(api.listLikesPage).toHaveBeenLastCalledWith('soundcloud', { cursor: 'current-2' });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Loading more/ })).toBeNull());
  });

  it('ignores a pending Load more expiry after refresh while a newer retry is busy', async () => {
    const old = deferred<api.LikesPage>();
    const current = deferred<api.LikesPage>();
    const kept = liked('a', 'Kept Like');
    const props = { classId: 'c1', onAdded: () => {}, onOpenConnections: vi.fn() };
    const view = await openLikes({ items: [kept], nextCursor: 'cursor-2' }, props);
    vi.mocked(api.listLikesPage)
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));
    expect(api.listLikesPage).toHaveBeenLastCalledWith('soundcloud', { cursor: 'cursor-2' });

    const refreshed = deferred<MusicConnectionView[]>();
    vi.mocked(api.listConnections).mockReturnValueOnce(refreshed.promise);
    view.rerender(<TrackSearch {...props} connectionRevision={1} />);
    await act(async () => refreshed.resolve([soundcloudConnection(Date.now() + 60_000)]));
    expect(api.listConnections).toHaveBeenCalledTimes(2);

    // Exercise the old rejection on the baseline even if it still blocks the retry.
    const retry = screen.queryByRole('button', { name: 'Load more songs' });
    if (retry) fireEvent.click(retry);
    await act(async () => old.reject(reauthError()));
    expect(screen.queryAllByText(/Session expired|Reconnect SoundCloud/)).toHaveLength(0);
    expect(screen.getByRole('button', { name: addButton('Kept Like') })).toBeTruthy();
    const busy = screen.getByRole<HTMLButtonElement>('button', { name: 'Loading more songs…' });
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(vi.mocked(api.listLikesPage).mock.calls.slice(1)).toEqual([
      ['soundcloud', { cursor: 'cursor-2' }],
      ['soundcloud', { cursor: 'cursor-2' }],
    ]);

    await act(async () =>
      current.resolve({ items: [kept, liked('b', 'Current Second')], nextCursor: 'cursor-3' }),
    );
    expect(screen.getAllByRole('button', { name: addButton('Kept Like') })).toHaveLength(1);
    expect(screen.getByRole('button', { name: addButton('Current Second') })).toBeTruthy();
    vi.mocked(api.listLikesPage).mockResolvedValueOnce({ items: [], nextCursor: null });
    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
    expect(api.listLikesPage).toHaveBeenLastCalledWith('soundcloud', { cursor: 'cursor-3' });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Loading more/ })).toBeNull());
  });

  it('starts the list again when the API rejects the cursor, instead of retrying it', async () => {
    await openLikes({ items: [liked('a', 'Old First')], nextCursor: 'cursor-2' });
    vi.mocked(api.listLikesPage).mockRejectedValueOnce(rejectedCursorError());
    fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Couldn’t load more songs from here. Start the list again to keep going.',
    );
    // Load more would resend the cursor the API just rejected.
    expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
    expect(screen.queryByText(/Session expired/)).toBeNull();

    vi.mocked(api.listLikesPage).mockResolvedValueOnce({
      items: [liked('n', 'New First')],
      nextCursor: 'fresh-2',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    await screen.findByRole('button', { name: addButton('New First') });
    expect(screen.queryByRole('button', { name: addButton('Old First') })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(vi.mocked(api.listLikesPage).mock.calls).toEqual([
      ['soundcloud'],
      ['soundcloud', { cursor: 'cursor-2' }],
      ['soundcloud'],
    ]);

    // The restarted list pages on with its own cursor.
    vi.mocked(api.listLikesPage).mockResolvedValueOnce({
      items: [liked('m', 'New Second')],
      nextCursor: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
    await screen.findByRole('button', { name: addButton('New Second') });
    expect(api.listLikesPage).toHaveBeenLastCalledWith('soundcloud', { cursor: 'fresh-2' });
  });

  it('drops a Load more page that lands after a mode switch', async () => {
    await openLikes({ items: [liked('a', 'First Like')], nextCursor: 'cursor-2' });
    const late = deferred<api.LikesPage>();
    vi.mocked(api.listLikesPage).mockReturnValueOnce(late.promise);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));
    await screen.findByRole('button', { name: 'Loading more songs…' });

    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    vi.mocked(api.listLikesPage).mockResolvedValueOnce({
      items: [liked('r', 'Reloaded Like')],
      nextCursor: 'fresh-2',
    });
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    await screen.findByRole('button', { name: addButton('Reloaded Like') });

    await act(async () => {
      late.resolve({ items: [liked('late', 'Late Like')], nextCursor: 'late-3' });
      await late.promise;
    });
    expect(screen.queryByRole('button', { name: addButton('Late Like') })).toBeNull();
    // The new list's own Load more is idle and continues from its own cursor.
    vi.mocked(api.listLikesPage).mockResolvedValueOnce({
      items: [liked('s', 'Reloaded Second')],
      nextCursor: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
    await screen.findByRole('button', { name: addButton('Reloaded Second') });
    expect(api.listLikesPage).toHaveBeenLastCalledWith('soundcloud', { cursor: 'fresh-2' });
    expect(screen.queryByRole('button', { name: addButton('Late Like') })).toBeNull();
  });

  it('drops a Load more page that lands after a class switch', async () => {
    const view = await openLikes({ items: [liked('a', 'First Like')], nextCursor: 'cursor-2' });
    const late = deferred<api.LikesPage>();
    vi.mocked(api.listLikesPage).mockReturnValueOnce(late.promise);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));
    await screen.findByRole('button', { name: 'Loading more songs…' });

    view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: addButton('First Like') })).toBeNull(),
    );
    await act(async () => {
      late.resolve({ items: [liked('late', 'Late Like')], nextCursor: 'late-3' });
      await late.promise;
    });
    expect(screen.queryByRole('button', { name: addButton('Late Like') })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Loading more songs…' })).toBeNull();
  });

  it.each([
    ['a mode switch', 'mode'],
    ['a class switch', 'class'],
  ] as const)(
    'ignores a Load more reauth failure that lands after %s',
    async (_label: string, change: 'mode' | 'class') => {
      const view = await openLikes({ items: [liked('a', 'First Like')], nextCursor: 'cursor-2' });
      const late = deferred<api.LikesPage>();
      vi.mocked(api.listLikesPage).mockReturnValueOnce(late.promise);
      fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));
      await screen.findByRole('button', { name: 'Loading more songs…' });

      if (change === 'mode') fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      else view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
      await act(async () => {
        late.reject(reauthError());
        await late.promise.catch(() => {});
      });
      expect(screen.queryByText(/Session expired/)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('SoundCloud library is available.')).toBeTruthy();
    },
  );
});

describe('TrackSearch late My likes page after Saved playlists opens (RF-241)', () => {
  const lateLike: TrackSearchResult = {
    provider: 'spotify',
    providerTrackId: 'late-like',
    providerUri: null,
    title: 'Late Like',
    artist: 'Liked Artist',
    albumArtUrl: null,
    durationMs: 180000,
  };
  const warmupRide = {
    provider: 'spotify' as const,
    playlistId: 'pl-1',
    providerUri: 'https://open.spotify.com/playlist/abc123',
    name: 'Warmup Ride',
    ownerName: 'Coach',
    trackCount: 2,
    coverImageUrl: null,
  };

  beforeEach(() => {
    vi.mocked(api.listConnections).mockResolvedValue([]);
  });

  /** My likes starts a first page that is still loading when Saved playlists opens. */
  function leaveSlowLikesForSavedPlaylists() {
    const late = deferred<api.LikesPage>();
    vi.mocked(api.listLikesPage).mockReturnValueOnce(late.promise);
    render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    expect(api.listLikesPage).toHaveBeenCalledWith('spotify');
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
    return async () => {
      await act(async () => {
        late.resolve({ items: [lateLike], nextCursor: 'cursor-2' });
        await late.promise;
      });
    };
  }

  it("keeps an open playlist's songs when the likes page lands", async () => {
    vi.mocked(api.listPlaylists).mockResolvedValue([warmupRide]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(PLAYLIST_TRACKS);
    const landLikes = leaveSlowLikesForSavedPlaylists();
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await screen.findByRole('button', { name: 'Import all 2 tracks from Warmup Ride' });

    await landLikes();
    expect(screen.queryByText('Late Like')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Import all 2 tracks from Warmup Ride' }),
    ).toBeTruthy();
    expect(screen.getAllByText('Song One').length).toBeGreaterThan(0);
    expect(browseStatus().textContent).toBe('2 tracks in this playlist.');
  });

  it('keeps an opened playlist loading until its own songs arrive', async () => {
    const tracks = deferred<TrackSearchResult[]>();
    vi.mocked(api.listPlaylists).mockResolvedValue([warmupRide]);
    vi.mocked(api.listPlaylistTracks).mockReturnValueOnce(tracks.promise);
    const landLikes = leaveSlowLikesForSavedPlaylists();
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(screen.getAllByText('Loading tracks from Warmup Ride…').length).toBeGreaterThan(0);

    await landLikes();
    expect(screen.queryByText('Late Like')).toBeNull();
    expect(screen.getAllByText('Loading tracks from Warmup Ride…').length).toBeGreaterThan(0);

    await act(async () => {
      tracks.resolve(PLAYLIST_TRACKS);
      await tracks.promise;
    });
    expect((await screen.findAllByText('Song One')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Late Like')).toBeNull();
  });

  it('keeps the Saved playlists reconnect when the likes page lands', async () => {
    vi.mocked(api.listPlaylists).mockRejectedValue(new Error('Reconnect your Spotify account.'));
    const landLikes = leaveSlowLikesForSavedPlaylists();
    expect((await screen.findByRole('alert')).textContent).toMatch(/Session expired/i);

    await landLikes();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/Session expired/i);
    expect(alert.textContent).toMatch(/Reconnect your Spotify account/i);
    expect(screen.getByRole('button', { name: 'Manage connections for Spotify' })).toBeTruthy();
    expect(screen.queryByText('Loading your Spotify playlists…')).toBeNull();
    expect(screen.queryByText('Late Like')).toBeNull();
  });
});

describe('TrackSearch RF-249 slice', () => {
  const liked = (id: string, title: string): TrackSearchResult => ({
    provider: 'soundcloud',
    providerTrackId: id,
    providerUri: null,
    title,
    artist: 'Liked Artist',
    albumArtUrl: null,
    durationMs: 180000,
  });
  const addButton = (title: string) => `Add ${title} by Liked Artist`;
  const reauthError = () =>
    new api.ApiError('Reconnect your SoundCloud account.', 'REAUTH_REQUIRED', 409);
  const rejectedCursorError = () =>
    new api.ApiError('Invalid likes cursor.', 'VALIDATION_ERROR', 422);
  const quotaError = () => new api.ApiError(QUOTA_MESSAGE, 'PROVIDER_QUOTA_EXCEEDED', 429);

  beforeEach(() => {
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(null)]);
  });

  async function openLikes(
    first: api.LikesPage,
    props: Partial<Parameters<typeof TrackSearch>[0]> = {},
  ) {
    vi.mocked(api.listLikesPage).mockResolvedValueOnce(first);
    const view = render(<TrackSearch classId="c1" onAdded={() => {}} {...props} />);
    await screen.findByText('SoundCloud library is available.');
    fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
    await waitFor(() => expect(api.listLikesPage).toHaveBeenCalledWith('soundcloud'));
    return view;
  }

  /** Focus Load more as a keyboard user would, then press it. */
  async function pressLoadMore() {
    const more = await screen.findByRole('button', { name: 'Load more songs' });
    more.focus();
    expect(document.activeElement).toBe(more);
    fireEvent.click(more);
  }

  describe('line 15: the allowlist sentence and quota by code in search', () => {
    it('shows the API allowlist sentence in search and keeps Try again', async () => {
      vi.mocked(api.searchProvider)
        .mockRejectedValueOnce(new api.ApiError(ALLOWLIST_MESSAGE, 'SPOTIFY_DEVELOPMENT_MODE', 403))
        .mockResolvedValueOnce([staleResult]);
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });

      const alert = await screen.findByRole('alert');
      // Not the generic "Couldn’t search Spotify right now", and not the quota look.
      expect(alert.textContent).toBe(ALLOWLIST_MESSAGE);
      expect(alert.className).toContain('text-state-danger');
      // The sentence says to retry once the account is added, so Try again stays.
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));
      expect(await screen.findByText('Stale Track')).toBeTruthy();
    });

    it('treats a quota failure as spent by its code, whatever the sentence says', async () => {
      vi.mocked(api.searchProvider)
        .mockRejectedValueOnce(
          new api.ApiError('Spotify wants you to wait.', 'PROVIDER_QUOTA_EXCEEDED', 429),
        )
        .mockRejectedValueOnce(new api.ApiError(QUOTA_MESSAGE, 'PROVIDER_ERROR', 502));
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
      const search = screen.getByRole('searchbox');
      fireEvent.change(search, { target: { value: 'house' } });

      const spent = await screen.findByRole('alert');
      expect(spent.textContent).toBe('Spotify wants you to wait.');
      expect(spent.className).toContain('text-state-caution');
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

      // The same words under another code are not a spent quota: generic sentence, Try again.
      fireEvent.change(search, { target: { value: 'house2' } });
      await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toBe(
          'Couldn’t search Spotify right now. Try again.',
        ),
      );
      expect(screen.getByRole('alert').className).toContain('text-state-danger');
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });
  });

  describe('line 21: a spent quota stops Load more, and the footer has an action', () => {
    it('stops offering Load more after a 429 and says to wait', async () => {
      await openLikes({ items: [liked('a', 'Kept')], nextCursor: 'cursor-2' });
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(quotaError());
      await pressLoadMore();

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(QUOTA_MESSAGE);
      expect(alert.className).toContain('text-state-caution');
      // Load more would repeat the 429; nothing in the footer offers a retry.
      expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
      expect(screen.queryByText(/Couldn’t load more songs/)).toBeNull();
      expect(screen.getByRole('button', { name: addButton('Kept') })).toBeTruthy();
      expect(api.listLikesPage).toHaveBeenCalledTimes(2);

      // Opening My likes again reads page one afresh and offers Load more again.
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      vi.mocked(api.listLikesPage).mockResolvedValueOnce({
        items: [liked('n', 'Fresh')],
        nextCursor: 'fresh-2',
      });
      fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      await screen.findByRole('button', { name: addButton('Fresh') });
      expect(screen.getByRole('button', { name: 'Load more songs' })).toBeTruthy();
      expect(screen.queryByText(QUOTA_MESSAGE)).toBeNull();
    });

    it('puts Manage connections in the Session expired footer after a failed Load more', async () => {
      const onOpenConnections = vi.fn();
      await openLikes(
        { items: [liked('a', 'Kept')], nextCursor: 'cursor-2' },
        { onOpenConnections },
      );
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(reauthError());
      fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/Session expired/);
      fireEvent.click(
        within(alert).getByRole('button', { name: 'Manage connections (session expired)' }),
      );
      expect(onOpenConnections).toHaveBeenCalledTimes(1);
    });

    it('puts Manage connections in the Session expired alert when the first likes page fails', async () => {
      const onOpenConnections = vi.fn();
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(reauthError());
      render(<TrackSearch classId="c1" onAdded={() => {}} onOpenConnections={onOpenConnections} />);
      await screen.findByText('SoundCloud library is available.');
      fireEvent.click(screen.getByRole('button', { name: 'My likes' }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/Session expired/);
      fireEvent.click(
        within(alert).getByRole('button', { name: 'Manage connections (session expired)' }),
      );
      expect(onOpenConnections).toHaveBeenCalledTimes(1);
    });

    it('returns focus to My likes when Load more expires and the shell provides no action', async () => {
      await openLikes({ items: [liked('a', 'Kept')], nextCursor: 'cursor-2' });
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(reauthError());
      await pressLoadMore();

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/Session expired/);
      expect(screen.queryByRole('button', { name: /Manage connections/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'My likes' }));
    });
  });

  describe('line 33: the two Manage connections buttons have distinct names', () => {
    it('gives the Session expired footer and the provider row different names', async () => {
      const onOpenConnections = vi.fn();
      await openLikes(
        { items: [liked('a', 'Kept')], nextCursor: 'cursor-2' },
        { onOpenConnections },
      );
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(reauthError());
      fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/Session expired/);
      const footer = within(alert).getByRole('button', {
        name: 'Manage connections (session expired)',
      });
      const row = screen.getByRole('button', { name: 'Manage connections for SoundCloud' });
      expect(footer).not.toBe(row);
      expect(screen.getAllByRole('button', { name: /Manage connections/ })).toHaveLength(2);
      // The bare name would match both on main.
      expect(screen.queryByRole('button', { name: 'Manage connections' })).toBeNull();
      // Only the accessible names differ: both still read "Manage connections" (RF-281).
      expect(footer.textContent?.trim()).toBe('Manage connections');
      expect(row.textContent?.trim()).toBe('Manage connections');
      // Each contextual name keeps its visible text, as Dashboard and ClassesHome check.
      for (const button of [footer, row]) {
        const report = labelInNameReport(button.parentElement as ParentNode);
        expect(report.compared).toBeGreaterThan(0);
        expect(report.mismatches).toEqual([]);
      }
    });
  });

  // RF-281: the line 35 proof had sat under line 19's block.
  describe('line 35: quota-footer focus never lands on a container that wraps the alert', () => {
    it('does not move focus onto a container that wraps the quota alert', async () => {
      await openLikes({ items: [liked('a', 'Kept')], nextCursor: 'cursor-2' });
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(quotaError());
      await pressLoadMore();

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(QUOTA_MESSAGE);
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'My likes' })),
      );
      expect(alert.parentElement?.getAttribute('tabindex')).toBeNull();
      expect(document.activeElement?.contains(alert)).toBe(false);
    });
  });

  describe('line 19: focus when Load more disappears', () => {
    it('moves focus to Manage connections when the account turns out to be expired', async () => {
      await openLikes(
        { items: [liked('a', 'Kept')], nextCursor: 'cursor-2' },
        { onOpenConnections: () => {} },
      );
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(reauthError());
      await pressLoadMore();

      const alert = await screen.findByRole('alert');
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(alert).getByRole('button', { name: 'Manage connections (session expired)' }),
        ),
      );
    });

    it('moves focus to Start again when the API rejects the cursor', async () => {
      await openLikes({ items: [liked('a', 'Old First')], nextCursor: 'cursor-2' });
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(rejectedCursorError());
      await pressLoadMore();

      const again = await screen.findByRole('button', { name: 'Start again' });
      await waitFor(() => expect(document.activeElement).toBe(again));
    });

    it('moves focus to My likes when Start again removes the list', async () => {
      await openLikes({ items: [liked('a', 'Old First')], nextCursor: 'cursor-2' });
      vi.mocked(api.listLikesPage).mockRejectedValueOnce(rejectedCursorError());
      await pressLoadMore();
      const again = await screen.findByRole('button', { name: 'Start again' });
      again.focus();

      vi.mocked(api.listLikesPage).mockResolvedValueOnce({
        items: [liked('n', 'New First')],
        nextCursor: 'fresh-2',
      });
      fireEvent.click(again);
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'My likes' }));
      await screen.findByRole('button', { name: addButton('New First') });
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'My likes' }));
    });

    it('moves focus to My likes when the last page removes Load more', async () => {
      await openLikes({ items: [liked('a', 'Kept')], nextCursor: 'cursor-2' });
      vi.mocked(api.listLikesPage).mockResolvedValueOnce({
        items: [liked('b', 'Last')],
        nextCursor: null,
      });
      await pressLoadMore();

      await screen.findByRole('button', { name: addButton('Last') });
      expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'My likes' })),
      );
    });

    it('keeps focus on Load more when it stays and when focus was not on it', async () => {
      await openLikes({ items: [liked('a', 'Kept')], nextCursor: 'cursor-2' });
      vi.mocked(api.listLikesPage)
        .mockResolvedValueOnce({ items: [liked('b', 'Second')], nextCursor: 'cursor-3' })
        .mockResolvedValueOnce({ items: [liked('c', 'Third')], nextCursor: 'cursor-4' });
      await pressLoadMore();
      await screen.findByRole('button', { name: addButton('Second') });
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole('button', { name: 'Load more songs' }),
        ),
      );

      // A tap that never focused the button (a touch tap in Safari) takes no focus.
      (document.activeElement as HTMLElement).blur();
      fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
      await screen.findByRole('button', { name: addButton('Third') });
      expect(document.activeElement).toBe(document.body);
    });
  });

  describe('line 22: a plan-block or class change while My likes is open', () => {
    it.each<[string, { planBlockId?: string; classId?: string }]>([
      ['plan block', { planBlockId: '00000000-0000-4000-8000-0000000000b1' }],
      ['class', { classId: 'c2' }],
    ])(
      'reads the first likes page again after a %s change',
      async (_label: string, change: { planBlockId?: string; classId?: string }) => {
        const view = await openLikes({ items: [liked('a', 'Before')], nextCursor: 'cursor-2' });
        await screen.findByRole('button', { name: addButton('Before') });

        vi.mocked(api.listLikesPage).mockResolvedValueOnce({
          items: [liked('n', 'After')],
          nextCursor: null,
        });
        view.rerender(<TrackSearch classId="c1" onAdded={() => {}} {...change} />);

        // Without the refetch the rows were cleared and nothing replaced them.
        await screen.findByRole('button', { name: addButton('After') });
        expect(screen.queryByRole('button', { name: addButton('Before') })).toBeNull();
        expect(vi.mocked(api.listLikesPage).mock.calls).toEqual([['soundcloud'], ['soundcloud']]);
        expect(browseStatus().textContent).toBe('1 liked track on SoundCloud.');
      },
    );

    it('searches again after a plan-block change with the query typed', async () => {
      vi.mocked(api.searchProvider)
        .mockResolvedValueOnce([staleResult])
        .mockResolvedValueOnce([{ ...staleResult, providerTrackId: 't2', title: 'Fresh Track' }]);
      const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });
      expect(await screen.findByText('Stale Track')).toBeTruthy();

      view.rerender(
        <TrackSearch
          classId="c1"
          planBlockId="00000000-0000-4000-8000-0000000000b1"
          onAdded={() => {}}
        />,
      );
      expect(await screen.findByText('Fresh Track')).toBeTruthy();
      expect(api.searchProvider).toHaveBeenCalledTimes(2);
    });
  });
});

describe('TrackSearch RF-249 races and focus (lines 37, 39, 40, 44)', () => {
  const liked = (id: string, title: string): TrackSearchResult => ({
    provider: 'soundcloud',
    providerTrackId: id,
    providerUri: null,
    title,
    artist: 'Liked Artist',
    albumArtUrl: null,
    durationMs: 180000,
  });

  beforeEach(() => {
    vi.mocked(api.listConnections).mockResolvedValue([soundcloudConnection(null)]);
  });

  describe('line 44: the paste-a-link tab starts no read, so nothing is left searching', () => {
    it.each<[Parameters<typeof startsCatalogRead>[0], boolean, boolean]>([
      ['search', true, true],
      ['search', false, true],
      ['likes', true, true],
      ['likes', false, false],
      ['saved_playlists', true, false],
      ['playlist', true, false],
      ['playlist', false, false],
    ])(
      'startsCatalogRead(%s, canUseLikes %s) is %s',
      (mode: Parameters<typeof startsCatalogRead>[0], canUseLikes: boolean, expected: boolean) => {
        expect(startsCatalogRead(mode, canUseLikes)).toBe(expected);
      },
    );

    it('fires no request on the paste-a-link tab through a class change', async () => {
      const view = render(
        <TrackSearch
          classId="c1"
          onAdded={() => {}}
          requestedMode="playlist"
          requestedModeKey={1}
        />,
      );
      await screen.findByLabelText('Playlist URL');
      view.rerender(
        <TrackSearch
          classId="c2"
          onAdded={() => {}}
          requestedMode="playlist"
          requestedModeKey={1}
        />,
      );
      await screen.findByLabelText('Playlist URL');
      expect(api.searchProvider).not.toHaveBeenCalled();
      expect(api.listLikesPage).not.toHaveBeenCalled();
      expect(browseStatus().textContent).toBe('');
    });

    // The results region carries aria-busy while a catalog read is in flight, so it is the one
    // place a flag left set with no request behind it shows (RF-249 line 44). Neither the paste-a-link
    // tab's copy nor browseAnnouncement renders `searching`, so nothing else would.
    const busyRegions = (container: HTMLElement) =>
      container.querySelectorAll('[aria-busy="true"]').length;

    it('marks the results region busy while a search or a likes read is in flight, and not after', async () => {
      const slowSearch = deferred<TrackSearchResult[]>();
      vi.mocked(api.searchProvider).mockReturnValueOnce(slowSearch.promise);
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      const results = screen.getByRole('region', { name: 'Track results' });
      expect(results.getAttribute('aria-busy')).toBe('false');
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });
      await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(1));
      expect(results.getAttribute('aria-busy')).toBe('true');
      await act(async () => {
        slowSearch.resolve([staleResult]);
        await slowSearch.promise;
      });
      await within(results).findByText('Stale Track');
      expect(results.getAttribute('aria-busy')).toBe('false');

      const slowLikes = deferred<api.LikesPage>();
      vi.mocked(api.listLikesPage).mockReturnValueOnce(slowLikes.promise);
      await screen.findByText('SoundCloud library is available.');
      fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      await waitFor(() => expect(api.listLikesPage).toHaveBeenCalledTimes(1));
      expect(results.getAttribute('aria-busy')).toBe('true');
      await act(async () => {
        slowLikes.resolve({ items: [liked('a', 'First')], nextCursor: null });
        await slowLikes.promise;
      });
      await within(results).findByRole('button', { name: 'Add First by Liked Artist' });
      expect(results.getAttribute('aria-busy')).toBe('false');
    });

    it('is never busy when the paste-a-link tab is requested', async () => {
      const view = render(
        <TrackSearch
          classId="c1"
          onAdded={() => {}}
          requestedMode="playlist"
          requestedModeKey={1}
        />,
      );
      await screen.findByLabelText('Playlist URL');
      expect(busyRegions(view.container)).toBe(0);
    });

    it('is never busy when the paste-a-link tab is opened over a typed search', async () => {
      vi.mocked(api.searchProvider).mockResolvedValueOnce([staleResult]);
      const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });
      await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(1));
      await screen.findByText('Stale Track');
      fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
      await screen.findByLabelText('Playlist URL');
      expect(busyRegions(view.container)).toBe(0);
    });

    it('is never busy on the paste-a-link tab after a class change', async () => {
      const view = render(
        <TrackSearch
          classId="c1"
          onAdded={() => {}}
          requestedMode="playlist"
          requestedModeKey={1}
        />,
      );
      await screen.findByLabelText('Playlist URL');
      view.rerender(
        <TrackSearch
          classId="c2"
          onAdded={() => {}}
          requestedMode="playlist"
          requestedModeKey={1}
        />,
      );
      await screen.findByLabelText('Playlist URL');
      expect(busyRegions(view.container)).toBe(0);
    });

    it('opens My likes cleanly from the paste-a-link tab after a class change', async () => {
      const view = render(
        <TrackSearch
          classId="c1"
          onAdded={() => {}}
          requestedMode="playlist"
          requestedModeKey={1}
        />,
      );
      await screen.findByLabelText('Playlist URL');
      view.rerender(
        <TrackSearch
          classId="c2"
          onAdded={() => {}}
          requestedMode="playlist"
          requestedModeKey={1}
        />,
      );
      vi.mocked(api.listLikesPage).mockResolvedValueOnce({
        items: [liked('a', 'First')],
        nextCursor: null,
      });
      await screen.findByText('SoundCloud library is available.');
      fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      await screen.findByRole('button', { name: 'Add First by Liked Artist' });
      expect(browseStatus().textContent).toBe('1 liked track on SoundCloud.');
    });

    it('drops a search that was in flight when the paste-a-link tab opened', async () => {
      const slow = deferred<TrackSearchResult[]>();
      vi.mocked(api.searchProvider).mockReturnValueOnce(slow.promise);
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });
      await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole('button', { name: 'Import Playlist URL' }));
      await screen.findByLabelText('Playlist URL');
      await act(async () => {
        slow.resolve([staleResult]);
        await slow.promise;
      });
      expect(screen.queryByText('Stale Track')).toBeNull();
      // Back on Search the same query reads again and the late page never shows first.
      vi.mocked(api.searchProvider).mockResolvedValueOnce([
        { ...staleResult, providerTrackId: 't2', title: 'Fresh Track' },
      ]);
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      expect(await screen.findByText('Fresh Track')).toBeTruthy();
      expect(screen.queryByText('Stale Track')).toBeNull();
    });
  });

  describe('line 39: a first page still in flight cannot land after a class change', () => {
    it('drops a late search page and shows the new class its own read', async () => {
      const slow = deferred<TrackSearchResult[]>();
      vi.mocked(api.searchProvider)
        .mockReturnValueOnce(slow.promise)
        .mockResolvedValueOnce([{ ...staleResult, providerTrackId: 't2', title: 'Fresh Track' }]);
      const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });
      await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(1));

      view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
      await act(async () => {
        slow.resolve([staleResult]);
        await slow.promise;
      });
      expect(screen.queryByText('Stale Track')).toBeNull();
      expect(await screen.findByText('Fresh Track')).toBeTruthy();
      expect(screen.queryByText('Stale Track')).toBeNull();
    });

    it('drops a late first likes page after a class change', async () => {
      const slow = deferred<api.LikesPage>();
      vi.mocked(api.listLikesPage)
        .mockReturnValueOnce(slow.promise)
        .mockResolvedValueOnce({
          items: [liked('n', 'After')],
          nextCursor: null,
        });
      const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
      await screen.findByText('SoundCloud library is available.');
      fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      await waitFor(() => expect(api.listLikesPage).toHaveBeenCalledTimes(1));

      view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
      await act(async () => {
        slow.resolve({ items: [liked('b', 'Before')], nextCursor: 'cursor-2' });
        await slow.promise;
      });
      expect(screen.queryByRole('button', { name: 'Add Before by Liked Artist' })).toBeNull();
      await screen.findByRole('button', { name: 'Add After by Liked Artist' });
      expect(screen.queryByRole('button', { name: 'Add Before by Liked Artist' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
    });
  });

  describe('line 37: a search failure code travels with its own error', () => {
    const quota = () => new api.ApiError(QUOTA_MESSAGE, 'PROVIDER_QUOTA_EXCEEDED', 429);

    it('ends the spent-quota state when the class changes and the search succeeds', async () => {
      vi.mocked(api.searchProvider)
        .mockRejectedValueOnce(quota())
        .mockResolvedValueOnce([staleResult]);
      const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });
      const spent = await screen.findByRole('alert');
      expect(spent.className).toContain('text-state-caution');
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

      view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
      expect(await screen.findByText('Stale Track')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows a generic failure after a spent quota as a retryable danger alert', async () => {
      vi.mocked(api.searchProvider)
        .mockRejectedValueOnce(quota())
        .mockRejectedValueOnce(new Error('Failed to fetch'));
      const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: 'Spotify' }));
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'house' } });
      await waitFor(() =>
        expect(screen.getByRole('alert').className).toContain('text-state-caution'),
      );

      view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
      await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toBe(
          'Couldn’t search Spotify right now. Try again.',
        ),
      );
      expect(screen.getByRole('alert').className).toContain('text-state-danger');
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });
  });

  describe('line 40: focus lost to the root element is lost focus too', () => {
    afterEach(() => {
      // Remove the instance override so document.activeElement reads normally again.
      delete (document as unknown as { activeElement?: unknown }).activeElement;
    });

    it('moves focus to My likes when focus fell to documentElement after the last page', async () => {
      vi.mocked(api.listLikesPage).mockResolvedValueOnce({
        items: [liked('a', 'Kept')],
        nextCursor: 'cursor-2',
      });
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      await screen.findByText('SoundCloud library is available.');
      fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      const more = await screen.findByRole('button', { name: 'Load more songs' });
      more.focus();
      expect(document.activeElement).toBe(more);

      const lastPage = deferred<api.LikesPage>();
      vi.mocked(api.listLikesPage).mockReturnValueOnce(lastPage.promise);
      const toggle = screen.getByRole('button', { name: 'My likes' });
      const focus = vi.spyOn(toggle, 'focus');
      fireEvent.click(more);
      // The tap began on the footer. Now the page settles with the root as the focus owner,
      // as a browser can report once the focused control is removed.
      Object.defineProperty(document, 'activeElement', {
        configurable: true,
        get: () => document.documentElement,
      });
      await act(async () => {
        lastPage.resolve({ items: [liked('b', 'Last')], nextCursor: null });
        await lastPage.promise;
      });
      await screen.findByRole('button', { name: 'Add Last by Liked Artist' });
      await waitFor(() => expect(focus).toHaveBeenCalled());
    });

    it('leaves focus alone when it sits on a real control', async () => {
      vi.mocked(api.listLikesPage).mockResolvedValueOnce({
        items: [liked('a', 'Kept')],
        nextCursor: 'cursor-2',
      });
      render(<TrackSearch classId="c1" onAdded={() => {}} />);
      await screen.findByText('SoundCloud library is available.');
      fireEvent.click(screen.getByRole('button', { name: 'My likes' }));
      const more = await screen.findByRole('button', { name: 'Load more songs' });
      more.focus();

      const lastPage = deferred<api.LikesPage>();
      vi.mocked(api.listLikesPage).mockReturnValueOnce(lastPage.promise);
      const toggle = screen.getByRole('button', { name: 'My likes' });
      const focus = vi.spyOn(toggle, 'focus');
      fireEvent.click(more);
      const elsewhere = screen.getByRole('button', { name: 'Search' });
      elsewhere.focus();
      await act(async () => {
        lastPage.resolve({ items: [liked('b', 'Last')], nextCursor: null });
        await lastPage.promise;
      });
      await screen.findByRole('button', { name: 'Add Last by Liked Artist' });
      expect(document.activeElement).toBe(elsewhere);
      expect(focus).not.toHaveBeenCalled();
    });
  });
});
