// @vitest-environment jsdom
import { useState } from 'react';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import type {
  ClassTrack,
  TrackSearchResult,
  ProviderPlaylistSummary,
  Provider,
  ImportClassTracks,
  RunPayload,
} from '@ritmofit/shared';
import { TrackSearch as AccountTrackSearch } from './TrackSearch.js';
import * as api from '../lib/api.js';
import {
  DISMISS_UNCONFIRMED,
  classCopies,
  loadDifferentSongs,
  reloadPlaylistImports,
  replacePlaylistImport,
  runPlaylistImport,
  unfinishedImports,
} from '../lib/playlist-imports.js';

/** The class as the Builder last loaded it. */
const contents = () => ({
  trackIds: new Set(rows.map((row) => row.id)),
  copies: classCopies(rows, payload().tracks),
});
const payload = () =>
  ({
    tracks: rows.map((row) => ({
      classTrackId: row.id,
      track: { id: row.trackId },
      providerRefs: [
        { provider: 'apple_music', providerTrackId: row.trackId.slice('lib-'.length) },
      ],
    })),
  }) as unknown as RunPayload;

/** A Builder that reads its class again whenever the picker says it changed. */
function TrackSearch({
  onAdded,
  known = true,
  ...props
}: Omit<Parameters<typeof AccountTrackSearch>[0], 'userId' | 'classContents'> & {
  known?: boolean;
}) {
  const [shown, setShown] = useState(contents);
  const refresh = () => setShown(contents());
  return (
    <AccountTrackSearch
      userId="user-a"
      onPlaylistImportRefresh={refresh}
      {...props}
      classContents={known ? shown : { ...shown, copies: null }}
      onAdded={(id) => {
        refresh();
        onAdded(id);
      }}
    />
  );
}

vi.mock('../lib/api.js', async (original) => {
  const actual = await original<typeof import('../lib/api.js')>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, value]) => [
      name,
      typeof value === 'function' && name !== 'ApiError' ? vi.fn() : value,
    ]),
  );
});
const songs: TrackSearchResult[] = ['One', 'Two', 'Three'].map((title) => ({
  provider: 'apple_music',
  providerTrackId: title,
  providerUri: null,
  title,
  artist: 'QA',
  albumArtUrl: null,
  durationMs: 60000,
}));
const playlists: ProviderPlaylistSummary[] = ['Alpha', 'Beta'].map((name) => ({
  provider: 'apple_music',
  playlistId: name,
  providerUri: null,
  name,
  ownerName: 'QA',
  trackCount: 3,
  coverImageUrl: null,
}));
let rows: ClassTrack[];
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  reloadPlaylistImports();
  rows = [];
  vi.mocked(api.listConnections).mockResolvedValue([]);
  vi.mocked(api.listPlaylists).mockResolvedValue(playlists);
  vi.mocked(api.listPlaylistTracks).mockResolvedValue(songs);
  vi.mocked(api.listClassTracks).mockImplementation(async () => [...rows]);
  vi.mocked(api.getRunPayload).mockImplementation(async () => payload());
  vi.mocked(api.importTrack).mockImplementation(
    async (_provider: Provider, id: string) =>
      ({ id: `lib-${id}` }) as Awaited<ReturnType<typeof api.importTrack>>,
  );
  vi.mocked(api.importClassTracks).mockImplementation(
    async (_classId: string, body: ImportClassTracks) => {
      for (const placement of body.placements)
        if (!rows.some((r) => r.id === placement.id))
          rows.push({
            ...placement,
            planBlockId: body.planBlockId ?? null,
            position: 0,
            updatedAt: 1,
          } as ClassTrack);
      rows = body.orderedIds.map((id, position) => ({
        ...rows.find((r) => r.id === id)!,
        position,
      }));
      return rows;
    },
  );
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  reloadPlaylistImports();
  vi.restoreAllMocks();
});
async function index() {
  render(<TrackSearch classId="c1" onAdded={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
  fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
  await screen.findByText('Alpha');
}
async function openAlpha() {
  await index();
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await screen.findAllByText('One');
}
async function reopenAlpha() {
  fireEvent.click(screen.getByRole('button', { name: 'Back to playlists' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await screen.findAllByText('One');
}

const inClass = (title: string) => screen.findByRole('button', { name: `${title} — In class` });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const region = () => screen.queryByRole('region', { name: /Unfinished import/ });
const placedTitles = () => rows.map((row) => row.trackId.slice('lib-'.length));
const failing = new Set<string>();
const failFor = (...titles: string[]) => {
  failing.clear();
  titles.forEach((title) => failing.add(title));
  vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
    if (failing.has(id)) throw new Error('provider failed');
    return { id: `lib-${id}` } as Awaited<ReturnType<typeof api.importTrack>>;
  });
};
const place = (title: string) =>
  rows.push({
    id: `elsewhere-${rows.length}`,
    trackId: `lib-${title}`,
    planBlockId: null,
    position: rows.length,
    updatedAt: 1,
  } as ClassTrack);

it('offers songs again after they were deleted from the class, and adds none by itself', async () => {
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await inClass('Three');
  rows = [];
  cleanup();
  await openAlpha();
  expect(rows).toHaveLength(0);
  expect(region()).toBeNull();
  fireEvent.click(button(/Import all 3 tracks from Alpha/));
  await inClass('Three');
  expect(rows).toHaveLength(3);
});

it('retries at the end after a reorder, without moving or duplicating authored songs', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  rows = [...rows].reverse().map((row, position) => ({ ...row, position, notes: 'Keep coaching' }));
  const authoredIds = rows.map((row) => row.id);
  failFor();
  fireEvent.click(button('Retry 1 song from Alpha'));
  await inClass('Two');
  expect(rows.slice(0, 2).map((row) => row.id)).toEqual(authoredIds);
  expect(rows.slice(0, 2).map((row) => row.notes)).toEqual(['Keep coaching', 'Keep coaching']);
  expect(rows[2]?.trackId).toBe('lib-Two');
  expect(rows).toHaveLength(3);
});

it('adds single songs at the end in the order tapped', async () => {
  await openAlpha();
  fireEvent.click(button('Add Three by QA'));
  await inClass('Three');
  fireEvent.click(button('Add One by QA'));
  await inClass('One');
  expect(placedTitles()).toEqual(['Three', 'One']);
});

it('path 1: Retry adds no second copy of a song added from Search', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  failFor();
  place('Two');
  fireEvent.click(button('Retry 1 song from Alpha'));
  // The read found a song the Builder wasn't showing, so the Builder refreshes too.
  await inClass('Two');
  expect(region()).toBeNull();
  expect(placedTitles()).toEqual(['One', 'Three', 'Two']);
});

for (const count of [5, 17]) {
  const long = Array.from({ length: count }, (_, i) => ({
    ...songs[0]!,
    providerTrackId: `S${i}`,
    title: `S${i}`,
  }));

  it(`path 2: a ${count}-song playlist adds nothing while the class can’t be checked`, async () => {
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(long);
    long.slice(0, 5).forEach((track) => place(track.title));
    const check = vi.fn(async () => {});
    const view = render(
      <TrackSearch classId="c1" known={false} onCheckClass={check} onAdded={() => {}} />,
    );
    fireEvent.click(button('Apple Music'));
    fireEvent.click(button('Saved playlists'));
    await screen.findByText('Alpha');
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findAllByText('S0');
    expect(screen.getByText(/Couldn’t check what’s in this class/)).toBeTruthy();
    expect(button(/Import all/).disabled).toBe(true);
    expect(button('Add S0 by QA').disabled).toBe(true);
    fireEvent.click(button(/Import all/));
    expect(api.importTrack).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button('Try again'));
    expect(check).toHaveBeenCalledTimes(1);
    view.rerender(<TrackSearch classId="c1" onCheckClass={check} onAdded={() => {}} />);
    await inClass('S0');
    expect(button('Choose songs from Alpha').disabled).toBe(false);
    expect(rows).toHaveLength(5);
  });

  it(`path 3: chosen songs of a ${count}-song playlist say In class after reopening`, async () => {
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(long);
    await index();
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findAllByText('S0');
    fireEvent.click(button(/Import all/));
    if (count > 15) {
      const picker = within(await screen.findByRole('dialog', { name: 'Choose songs' }));
      picker
        .getAllByRole('checkbox')
        .slice(2, 15)
        .forEach((box) => fireEvent.click(box));
      fireEvent.click(picker.getByRole('button', { name: 'Import 2 songs' }));
    }
    await inClass('S1');
    const placed = count > 15 ? 2 : 5;
    expect(rows).toHaveLength(placed);
    // The playlist changes, and the record of the finished import is gone.
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([...long].reverse().slice(1));
    reloadPlaylistImports();
    fireEvent.click(button('Back to playlists'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await inClass('S0');
    expect(screen.queryByRole('button', { name: 'Add S0 by QA' })).toBeNull();
    fireEvent.click(button('Choose songs from Alpha'));
    expect(await screen.findByRole('dialog', { name: 'Choose songs' })).toBeTruthy();
    expect(rows).toHaveLength(placed);
  });
}

it('adds no second copy of a song that reaches the class while the picker is open', async () => {
  vi.mocked(api.listPlaylistTracks).mockResolvedValue(
    Array.from({ length: 17 }, (_, i) => ({
      ...songs[0]!,
      providerTrackId: `S${i}`,
      title: `S${i}`,
    })),
  );
  const Picker = () => (
    <AccountTrackSearch
      userId="user-a"
      classId="c1"
      classContents={contents()}
      onAdded={() => {}}
    />
  );
  const view = render(<Picker />);
  fireEvent.click(button('Apple Music'));
  fireEvent.click(button('Saved playlists'));
  await screen.findByText('Alpha');
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await screen.findAllByText('S0');
  fireEvent.click(button(/Import all 17/));
  const picker = within(await screen.findByRole('dialog', { name: 'Choose songs' }));
  // Search added it earlier, and the Builder's slow read only lands now.
  place('S0');
  view.rerender(<Picker />);
  fireEvent.click(picker.getByRole('button', { name: 'Import 15 songs' }));
  await waitFor(() => expect(rows).toHaveLength(15));
  expect(placedTitles().filter((title) => title === 'S0')).toHaveLength(1);
  expect(await screen.findByText(/1 was already in this class/)).toBeTruthy();
});

it('adds a deliberate second copy, and Retry still finishes it', async () => {
  place('One');
  await openAlpha();
  await inClass('One');
  failFor('One');
  fireEvent.click(button('Choose songs from Alpha'));
  const picker = within(await screen.findByRole('dialog', { name: 'Choose songs' }));
  fireEvent.click(picker.getByRole('checkbox', { name: '1. One, already in class' }));
  fireEvent.click(picker.getByRole('button', { name: 'Import 3 songs' }));
  await screen.findByText('1 song from Alpha wasn’t added.');
  failFor();
  fireEvent.click(button('Retry 1 song from Alpha'));
  await waitFor(() => expect(region()).toBeNull());
  expect(placedTitles()).toEqual(['One', 'Two', 'Three', 'One']);
});

it('case A: a new song added while one is unfinished is never saved twice', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  vi.mocked(api.listPlaylistTracks).mockResolvedValue([
    ...songs,
    { ...songs[0]!, providerTrackId: 'Four', title: 'Four' },
  ]);
  await reopenAlpha();
  expect(region()).toBeTruthy();
  fireEvent.click(button('Add Four by QA'));
  await inClass('Four');
  failFor();
  // The import message retries the same record.
  await act(async () => {
    await runPlaylistImport(unfinishedImports('user-a', 'c1')[0]!.id);
  });
  expect(region()).toBeNull();
  cleanup();
  await openAlpha();
  for (const title of ['One', 'Two', 'Three', 'Four']) await inClass(title);
  expect(placedTitles()).toEqual(['One', 'Three', 'Four', 'Two']);
});

it.each([true, false])(
  'case B: a placed song that left the playlist and returned says In class (finished: %s)',
  async (finished: boolean) => {
    failFor(...(finished ? [] : ['Two']));
    await openAlpha();
    fireEvent.click(button(/Import all 3 tracks/));
    await inClass('One');
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(songs.slice(1));
    fireEvent.click(button('Back to playlists'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await inClass('Three');
    expect(screen.queryByRole('button', { name: /^One/ })).toBeNull();
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(songs);
    await reopenAlpha();
    await inClass('One');
    expect(region() !== null).toBe(!finished);
    expect(rows).toHaveLength(finished ? 3 : 2);
  },
);

it('Dismiss drops the unfinished songs, and warns when it can’t confirm a write', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  fireEvent.click(button('Dismiss 1 song from Alpha'));
  await waitFor(() => expect(region()).toBeNull());
  expect(placedTitles()).toEqual(['One', 'Three']);

  failFor();
  vi.mocked(api.importClassTracks)
    .mockRejectedValueOnce(new TypeError('response lost'))
    .mockRejectedValueOnce(new api.ApiError('Class not found.', 'NOT_FOUND', 404));
  fireEvent.click(button('Add Two by QA'));
  fireEvent.click(await screen.findByRole('button', { name: 'Dismiss 1 song from Alpha' }));
  await screen.findByText(DISMISS_UNCONFIRMED);
  expect(region()).toBeNull();
});

it('shows a refused write once, without an endless Retry', async () => {
  vi.mocked(api.importClassTracks).mockRejectedValueOnce(
    new api.ApiError('There is no room for this song.', 'CONFLICT', 409),
  );
  await openAlpha();
  fireEvent.click(button('Add Two by QA'));
  expect((await screen.findByRole('alert')).textContent).toBe('There is no room for this song.');
  expect(region()).toBeNull();
  expect(button('Add Two by QA').disabled).toBe(false);
});

it('never shows another account’s unfinished songs', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  cleanup();
  render(
    <AccountTrackSearch
      userId="user-b"
      classId="c1"
      classContents={contents()}
      onAdded={() => {}}
    />,
  );
  fireEvent.click(button('Apple Music'));
  fireEvent.click(button('Saved playlists'));
  await screen.findByText('Alpha');
  expect(region()).toBeNull();
});

it('ignores an earlier playlist response after the instructor opens another playlist', async () => {
  let resolveAlpha!: (value: TrackSearchResult[]) => void;
  const alpha = new Promise<TrackSearchResult[]>((resolve) => {
    resolveAlpha = resolve;
  });
  vi.mocked(api.listPlaylistTracks).mockImplementation(async (_provider: Provider, id: string) =>
    id === 'Alpha' ? alpha : [{ ...songs[0]!, providerTrackId: 'Beta Song', title: 'Beta Song' }],
  );
  await index();
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  fireEvent.click(screen.getByRole('button', { name: 'Back to playlists' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[1]!);
  await screen.findAllByText('Beta Song');
  await act(async () => {
    resolveAlpha(songs);
    await alpha;
  });
  expect(screen.queryByText('One')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Import all 1 tracks from Beta/ }));
  await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
  expect(rows.map((r) => r.trackId)).toEqual(['lib-Beta Song']);
});

it('confirms a saved write after a reload when the provider is unavailable', async () => {
  vi.mocked(api.importClassTracks).mockRejectedValueOnce(new TypeError('response lost'));
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText(/We couldn’t confirm whether 3 songs from Alpha/);
  const original = structuredClone(vi.mocked(api.importClassTracks).mock.calls[0]![1]);
  cleanup();
  reloadPlaylistImports();
  vi.mocked(api.listPlaylists).mockRejectedValue(new Error('provider unavailable'));
  render(<TrackSearch classId="c1" onAdded={() => {}} />);
  fireEvent.click(button('Apple Music'));
  fireEvent.click(button('Saved playlists'));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry 3 songs from Alpha' }));
  await waitFor(() => expect(region()).toBeNull());
  expect(vi.mocked(api.importClassTracks).mock.calls[1]![1]).toEqual(original);
  expect(api.listPlaylistTracks).toHaveBeenCalledTimes(1);
  expect(api.importTrack).toHaveBeenCalledTimes(3);
  expect(rows).toHaveLength(3);
});

it('does not show a previous playlist import error under a newer playlist', async () => {
  let rejectCommit!: (error: Error) => void;
  const pending = new Promise<Awaited<ReturnType<typeof api.importClassTracks>>>(
    (_resolve, reject) => {
      rejectCommit = reject;
    },
  );
  vi.mocked(api.importClassTracks).mockImplementationOnce(() => pending);
  await openAlpha();
  fireEvent.click(screen.getByRole('button', { name: /Import all 3 tracks/ }));
  await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: 'Back to playlists' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[1]!);
  await screen.findAllByText('One');
  await act(async () => {
    rejectCommit(new Error('Alpha response failed'));
    await pending.catch(() => {});
  });
  // It belongs to Alpha's import, which says so, and not to the playlist now open.
  expect(region()?.textContent).toContain('Alpha response failed');
  expect(
    (screen.getByRole('button', { name: /Import all 3 tracks from Beta/ }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  expect(screen.queryByText(/Added all/)).toBeNull();
});

it('discards a playlist response after the destination class changes', async () => {
  let resolveSongs!: (value: TrackSearchResult[]) => void;
  const pending = new Promise<TrackSearchResult[]>((resolve) => {
    resolveSongs = resolve;
  });
  vi.mocked(api.listPlaylistTracks).mockReturnValue(pending);
  const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
  fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
  await screen.findByText('Alpha');
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
  await act(async () => {
    resolveSongs(songs);
    await pending;
  });
  expect(screen.queryByText('One')).toBeNull();
  expect(screen.queryByRole('button', { name: /Import all/ })).toBeNull();
  expect(api.importClassTracks).not.toHaveBeenCalled();
});

it.each(['unmount', 'class change'])(
  'does not notify the old destination after %s',
  async (change: string) => {
    let finish!: (value: ClassTrack[]) => void;
    const pending = new Promise<ClassTrack[]>((resolve) => {
      finish = resolve;
    });
    vi.mocked(api.importClassTracks).mockImplementationOnce(
      async (_classId: string, body: ImportClassTracks) => {
        rows = body.placements.map(
          (p, position) => ({ ...p, position, updatedAt: 1 }) as ClassTrack,
        );
        return pending;
      },
    );
    const oldAdded = vi.fn();
    const newAdded = vi.fn();
    const view = render(<TrackSearch classId="c1" onAdded={oldAdded} />);
    fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
    await screen.findByText('Alpha');
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findAllByText('One');
    fireEvent.click(screen.getByRole('button', { name: /Import all 3 tracks/ }));
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    if (change === 'unmount') view.unmount();
    else view.rerender(<TrackSearch classId="c2" onAdded={newAdded} />);
    await act(async () => {
      finish(rows);
      await pending;
    });
    expect(rows).toHaveLength(3);
    expect(oldAdded).not.toHaveBeenCalled();
    expect(newAdded).not.toHaveBeenCalled();
  },
);

/** Lists of 5 and 18 songs, named S0, S1 and so on. */
const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    ...songs[0]!,
    providerTrackId: `S${i}`,
    title: `S${i}`,
  }));
const picker = async () => within(await screen.findByRole('dialog', { name: 'Choose songs' }));
const checkedIn = (dialog: Awaited<ReturnType<typeof picker>>) =>
  dialog
    .getAllByRole<HTMLInputElement>('checkbox')
    .filter((box) => box.checked)
    .map((box) => box.getAttribute('aria-label'));
const writes = () =>
  vi
    .mocked(api.importClassTracks)
    .mock.calls.map((call: unknown[]) => call[1] as ImportClassTracks);

it('RF-308: two of 18 placed, reordered and reopened send nothing more', async () => {
  vi.mocked(api.listPlaylistTracks).mockResolvedValue(numbered(18));
  await index();
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await screen.findAllByText('S0');
  fireEvent.click(button(/Import all 18/));
  const dialog = await picker();
  dialog
    .getAllByRole('checkbox')
    .slice(2, 15)
    .forEach((box) => fireEvent.click(box));
  fireEvent.click(dialog.getByRole('button', { name: 'Import 2 songs' }));
  await inClass('S1');
  rows = [...rows].reverse().map((row, position) => ({ ...row, position }));
  cleanup();
  reloadPlaylistImports();
  await index();
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await inClass('S0');
  await inClass('S1');
  expect(region()).toBeNull();
  expect(screen.queryByRole('button', { name: /Retry|Choose different/ })).toBeNull();
  expect(writes()).toHaveLength(1);
  expect(placedTitles()).toEqual(['S1', 'S0']);
});

it.each([5, 18])(
  'RF-308: a double-tapped Retry sends only the failed song of %i, after a reload mid-retry',
  async (count: number) => {
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(numbered(count));
    failFor('S2');
    await index();
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findAllByText('S0');
    fireEvent.click(button(/Import all/));
    if (count > 15)
      fireEvent.click((await picker()).getByRole('button', { name: 'Import 15 songs' }));
    await screen.findByText('1 song from Alpha wasn’t added.');
    failFor();
    const placed = placedTitles();
    // The page goes away while the song is being saved, and the Worker still saves it.
    const save = vi.mocked(api.importClassTracks).getMockImplementation()!;
    vi.mocked(api.importClassTracks).mockImplementationOnce(
      async (classId: string, body: ImportClassTracks) => {
        await save(classId, body);
        return new Promise(() => {});
      },
    );
    const retry = button('Retry 1 song from Alpha');
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(writes()).toHaveLength(2));
    cleanup();
    reloadPlaylistImports();
    await index();
    fireEvent.click(button('Retry 1 song from Alpha'));
    await waitFor(() => expect(region()).toBeNull());
    expect(placedTitles()).toEqual([...placed, 'S2']);
    expect(writes()[1]).toMatchObject({ songBlocks: true });
    expect(writes()[1]!.placements).toHaveLength(1);
    expect(writes()[2]).toEqual(writes()[1]);
  },
);

it('RF-308: Retry still adds a failed song that left the playlist', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  failFor();
  vi.mocked(api.listPlaylistTracks).mockResolvedValue([songs[0]!, songs[2]!]);
  await reopenAlpha();
  fireEvent.click(button('Retry 1 song from Alpha'));
  await waitFor(() => expect(region()).toBeNull());
  expect(placedTitles()).toEqual(['One', 'Three', 'Two']);
});

it.each([5, 18])(
  'RF-308: chooses different songs from a playlist of %i with the unfinished ones checked',
  async (count: number) => {
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(numbered(count));
    failFor('S1', 'S3');
    await index();
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findAllByText('S0');
    fireEvent.click(button(/Import all/));
    if (count > 15)
      fireEvent.click((await picker()).getByRole('button', { name: 'Import 15 songs' }));
    await screen.findByText('2 songs from Alpha weren’t added.');
    const placed = placedTitles();
    // S1 leaves the playlist, and the class is reordered.
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([
      { ...songs[0]!, providerTrackId: 'New', title: 'New' },
      ...numbered(count).filter((track) => track.title !== 'S1'),
    ]);
    rows = [...rows].reverse().map((row, position) => ({ ...row, position }));
    failFor();
    const choose = button('Choose different songs from Alpha');
    choose.focus();
    fireEvent.click(choose);
    fireEvent.click(choose);
    const dialog = await picker();
    expect(checkedIn(dialog)).toEqual(['S1, no longer in this playlist', '4. S3']);
    expect(dialog.getByRole('checkbox', { name: '2. S0, already in class' })).toBeTruthy();
    expect(dialog.getByText('No longer in this playlist')).toBeTruthy();
    fireEvent.click(dialog.getByRole('checkbox', { name: '4. S3' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: '1. New' }));
    const confirm = dialog.getByRole('button', { name: 'Import 2 songs' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText('Added all 2 tracks.');
    expect(region()).toBeNull();
    expect(placedTitles()).toEqual([...placed.reverse(), 'S1', 'New']);
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toMatchObject({ songBlocks: true });
  },
);

it('RF-308: canceling keeps the unfinished songs and returns focus', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  const choose = button('Choose different songs from Alpha');
  choose.focus();
  fireEvent.click(choose);
  fireEvent.click((await picker()).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(choose);
  expect(screen.getByText('1 song from Alpha wasn’t added.')).toBeTruthy();
  expect(button('Retry 1 song from Alpha').disabled).toBe(false);
  expect(writes()).toHaveLength(1);
});

it('RF-308: confirms an uncertain write before offering different songs', async () => {
  const save = vi.mocked(api.importClassTracks).getMockImplementation()!;
  vi.mocked(api.importClassTracks)
    .mockImplementationOnce(async (classId: string, body: ImportClassTracks) => {
      await save(classId, body);
      throw new TypeError('response lost');
    })
    .mockRejectedValueOnce(new TypeError('still offline'));
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText(/We couldn’t confirm whether 3 songs/);
  fireEvent.click(button('Choose different songs from Alpha'));
  await screen.findByText('still offline');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(button('Choose different songs from Alpha'));
  const dialog = await picker();
  expect(checkedIn(dialog)).toEqual(['2. Two']);
  expect(writes()[2]).toEqual(writes()[0]);
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  await inClass('One');
  expect(placedTitles()).toEqual(['One', 'Three']);
});

it('RF-308: says so when confirming leaves nothing to choose', async () => {
  vi.mocked(api.importClassTracks).mockRejectedValueOnce(new TypeError('request lost'));
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText(/We couldn’t confirm whether 3 songs/);
  fireEvent.click(button('Choose different songs from Alpha'));
  await screen.findByText('Added all 3 tracks.');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(region()).toBeNull();
  expect(rows).toHaveLength(3);
});

it('RF-308: slow, then refused class details leave every control usable', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  let refuse!: (error: Error) => void;
  vi.mocked(api.getRunPayload).mockImplementationOnce(
    () => new Promise((_resolve, reject) => (refuse = reject)),
  );
  fireEvent.click(button('Choose different songs from Alpha'));
  await waitFor(() => expect(refuse).toBeTruthy());
  expect(button('Retry 1 song from Alpha').disabled).toBe(true);
  await act(async () => refuse(new api.ApiError('Class details refused.', 'ERR', 503)));
  await screen.findByText('Class details refused.');
  expect(screen.queryByRole('dialog')).toBeNull();
  failFor();
  fireEvent.click(button('Retry 1 song from Alpha'));
  await waitFor(() => expect(region()).toBeNull());
  expect(placedTitles()).toEqual(['One', 'Three', 'Two']);
});

it('RF-308: never opens the list over another class', async () => {
  failFor('Two');
  const view = render(<TrackSearch classId="c1" onAdded={() => {}} />);
  fireEvent.click(button('Apple Music'));
  fireEvent.click(button('Saved playlists'));
  await screen.findByText('Alpha');
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await screen.findAllByText('One');
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  let finish!: (value: TrackSearchResult[]) => void;
  vi.mocked(api.listPlaylistTracks).mockImplementationOnce(
    () => new Promise((resolve) => (finish = resolve)),
  );
  fireEvent.click(button('Choose different songs from Alpha'));
  await waitFor(() => expect(finish).toBeTruthy());
  view.rerender(<TrackSearch classId="c2" onAdded={() => {}} />);
  await act(async () => finish(songs));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(region()).toBeNull();
  expect(writes()).toHaveLength(1);
});

/** A plan block's picker that moves to the next empty block whenever it hears `onAdded`. */
async function openBlock(added: () => void) {
  const Plan = () => {
    const [block, setBlock] = useState(1);
    return (
      <>
        <h2>Block {block}</h2>
        <TrackSearch
          classId="c1"
          planBlockId={`block-${block}`}
          onAdded={() => {
            added();
            setBlock((current) => current + 1);
          }}
        />
      </>
    );
  };
  render(<Plan />);
  fireEvent.click(button('Apple Music'));
  fireEvent.click(button('Saved playlists'));
  await screen.findByText('Alpha');
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await screen.findAllByText('One');
}

it('RF-308: a partly failed replacement stays in its plan block until it is finished', async () => {
  const added = vi.fn();
  failFor('One', 'Two');
  await openBlock(added);
  fireEvent.click(button('Add One by QA'));
  await screen.findByText('1 song from Alpha wasn’t added.');
  fireEvent.click(button('Choose different songs from Alpha'));
  const dialog = await picker();
  fireEvent.click(dialog.getByRole('checkbox', { name: '1. One' }));
  fireEvent.click(dialog.getByRole('checkbox', { name: '2. Two' }));
  fireEvent.click(dialog.getByRole('checkbox', { name: '3. Three' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Import 2 songs' }));
  await inClass('Three');
  expect(screen.getByText('1 song from Alpha wasn’t added.')).toBeTruthy();
  expect(screen.getByText('provider failed')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Block 1' })).toBeTruthy();
  expect(added).not.toHaveBeenCalled();

  failFor();
  fireEvent.click(button('Retry 1 song from Alpha'));
  await screen.findByRole('heading', { name: 'Block 2' });
  expect(added).toHaveBeenCalledTimes(1);
  expect(rows.map((row) => row.trackId)).toEqual(['lib-Three', 'lib-Two']);
  expect(writes().map((body: ImportClassTracks) => body.planBlockId)).toEqual([
    'block-1',
    'block-1',
  ]);
});

it('RF-308: confirming one song of a plan block keeps the list it opened', async () => {
  const added = vi.fn();
  failFor('One');
  await openBlock(added);
  fireEvent.click(button('Add One by QA'));
  await screen.findByText('1 song from Alpha wasn’t added.');
  fireEvent.click(button('Choose different songs from Alpha'));
  const first = await picker();
  fireEvent.click(first.getByRole('checkbox', { name: '2. Two' }));
  const save = vi.mocked(api.importClassTracks).getMockImplementation()!;
  vi.mocked(api.importClassTracks).mockImplementationOnce(
    async (classId: string, body: ImportClassTracks) => {
      await save(classId, body);
      throw new TypeError('response lost');
    },
  );
  fireEvent.click(first.getByRole('button', { name: 'Import 2 songs' }));
  await screen.findByText('response lost');
  fireEvent.click(button('Choose different songs from Alpha'));
  const second = await picker();
  await inClass('Two');
  expect(checkedIn(second)).toEqual(['1. One']);
  expect(screen.getByRole('dialog', { name: 'Choose songs' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Block 1' })).toBeTruthy();
  expect(added).not.toHaveBeenCalled();
});

it('RF-308: the list closes when the import message replaces the same import', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  const [record] = unfinishedImports('user-a', 'c1');
  fireEvent.click(button('Choose different songs from Alpha'));
  await picker();
  // The message has its own list and its own busy state.
  const { songs: offered } = await loadDifferentSongs(record!.id);
  await act(async () => {
    const { id } = await replacePlaylistImport(record!.id, [offered![1]!]);
    await runPlaylistImport(id!);
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  // What is left belongs to the new import.
  expect(unfinishedImports('user-a', 'c1').map(({ id }) => id)).not.toContain(record!.id);
  failFor();
  fireEvent.click(button('Retry 1 song from Alpha'));
  await waitFor(() => expect(region()).toBeNull());
  expect(placedTitles()).toEqual(['One', 'Three', 'Two']);
});

it('RF-308: a Retry from the import message adds no song unchecked in the list', async () => {
  failFor('Two');
  await openAlpha();
  fireEvent.click(button(/Import all 3 tracks/));
  await screen.findByText('1 song from Alpha wasn’t added.');
  const [record] = unfinishedImports('user-a', 'c1');
  fireEvent.click(button('Choose different songs from Alpha'));
  const dialog = await picker();
  let found!: () => void;
  vi.mocked(api.importTrack).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        found = () => resolve({ id: 'lib-Two' } as Awaited<ReturnType<typeof api.importTrack>>);
      }),
  );
  let retrying!: Promise<unknown>;
  act(() => void (retrying = runPlaylistImport(record!.id)));
  await waitFor(() => expect(found).toBeTruthy());
  fireEvent.click(dialog.getByRole('checkbox', { name: '2. Two' }));
  fireEvent.click(dialog.getByRole('checkbox', { name: '3. Three, already in class' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Import 1 song' }));
  await act(async () => {
    found();
    await retrying;
  });
  await waitFor(() => expect(placedTitles()).toEqual(['One', 'Three', 'Three']));
  expect(region()).toBeNull();
});
