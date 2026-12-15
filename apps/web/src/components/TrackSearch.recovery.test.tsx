// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import type {
  ClassTrack,
  TrackSearchResult,
  ProviderPlaylistSummary,
  Provider,
  ImportClassTracks,
} from '@ritmofit/shared';
import { TrackSearch as AccountTrackSearch } from './TrackSearch.js';
import * as api from '../lib/api.js';
function TrackSearch({
  userId = 'user-a',
  ...props
}: Omit<Parameters<typeof AccountTrackSearch>[0], 'userId'> & { userId?: string }) {
  return <AccountTrackSearch userId={userId} {...props} />;
}

vi.mock('../lib/api.js');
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
  rows = [];
  vi.mocked(api.listConnections).mockResolvedValue([]);
  vi.mocked(api.listPlaylists).mockResolvedValue(playlists);
  vi.mocked(api.listPlaylistTracks).mockResolvedValue(songs);
  vi.mocked(api.getRunPayload).mockImplementation(
    async () =>
      ({
        tracks: rows.map((r) => ({
          classTrackId: r.id,
          track: { id: r.trackId },
          providerRefs: [
            {
              provider: 'apple_music',
              providerTrackId: r.trackId === 'other-library' ? 'Two' : r.trackId.slice(4),
            },
          ],
        })),
      }) as Awaited<ReturnType<typeof api.getRunPayload>>,
  );
  vi.mocked(api.listClassTracks).mockImplementation(async () => [...rows]);
  vi.mocked(api.importTrack).mockImplementation(
    async (_provider: Provider, id: string) =>
      ({ id: `lib-${id}` }) as Awaited<ReturnType<typeof api.importTrack>>,
  );
  vi.mocked(api.importClassTracks).mockImplementation(
    async (_classId: string, body: ImportClassTracks) => {
      for (const placement of body.placements)
        if (!rows.some((r) => r.id === placement.id))
          rows.push({ ...placement, position: 0, updatedAt: 1 } as ClassTrack);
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
  vi.restoreAllMocks();
});
async function index(planBlockId: string | null = null) {
  render(<TrackSearch classId="c1" planBlockId={planBlockId} onAdded={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
  fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
  await screen.findByText('Alpha');
}
async function openAlpha(planBlockId: string | null = null) {
  await index(planBlockId);
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await screen.findAllByText('One');
}
async function reopenAlpha() {
  fireEvent.click(screen.getByRole('button', { name: 'Back to playlists' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  await screen.findAllByText('One');
}

it('reconciles deleted placements and permits an explicit re-add', async () => {
  await openAlpha();
  fireEvent.click(screen.getByRole('button', { name: /Import all 3 tracks/ }));
  await screen.findByText('Added all 3 tracks.');
  rows = [];
  await reopenAlpha();
  expect(rows).toHaveLength(0);
  await screen.findByText(/previously added songs were removed/);
  expect(screen.queryByRole('button', { name: /Retry .* remaining/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
  await screen.findByRole('dialog', { name: 'Choose songs' });
  const boxes = screen.getAllByRole<HTMLInputElement>('checkbox');
  expect(boxes.every((box) => !box.checked)).toBe(true);
  for (const box of boxes) fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: 'Import 3 songs' }));
  await screen.findByText('Added all 3 tracks.');
  expect(rows).toHaveLength(3);
  expect(new Set(rows.map((row) => row.id)).size).toBe(3);
});

it('recovers a reordered partial import without moving or duplicating authored songs', async () => {
  vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
    if (id === 'Two') throw new Error('provider failed');
    return { id: `lib-${id}` } as Awaited<ReturnType<typeof api.importTrack>>;
  });
  await openAlpha();
  fireEvent.click(screen.getByRole('button', { name: /Import all 3 tracks/ }));
  await screen.findByText(/Added 2 of 3 tracks/);
  rows = [...rows].reverse().map((row, position) => ({ ...row, position, notes: 'Keep coaching' }));
  const authoredIds = rows.map((row) => row.id);
  vi.mocked(api.importTrack).mockResolvedValue({ id: 'lib-Two' } as Awaited<
    ReturnType<typeof api.importTrack>
  >);
  fireEvent.click(screen.getByRole('button', { name: /Retry 1 remaining track/ }));
  expect(screen.queryByRole('button', { name: 'Add remaining songs at end' })).toBeNull();
  await screen.findByText('Added all 3 tracks.');
  expect(rows.slice(0, 2).map((row) => row.id)).toEqual(authoredIds);
  expect(rows.slice(0, 2).map((row) => row.notes)).toEqual(['Keep coaching', 'Keep coaching']);
  expect(rows[2]?.trackId).toBe('lib-Two');
  expect(new Set(rows.map((row) => row.id)).size).toBe(3);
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

it('confirms a saved operation after reload without fetching an unavailable provider playlist', async () => {
  vi.mocked(api.importClassTracks).mockRejectedValueOnce(new TypeError('response lost'));
  await openAlpha();
  fireEvent.click(screen.getByRole('button', { name: /Import all 3 tracks/ }));
  await screen.findByText(/We couldn’t confirm/);
  const original = structuredClone(vi.mocked(api.importClassTracks).mock.calls[0]![1]);
  cleanup();
  vi.mocked(api.listPlaylistTracks).mockRejectedValue(new Error('playlist unavailable'));
  await index();
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm previous import' }));
  await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.importClassTracks).mock.calls[1]![1]).toEqual(original);
  expect(api.listPlaylistTracks).toHaveBeenCalledTimes(1);
  expect(api.importTrack).toHaveBeenCalledTimes(3);
  expect(rows).toHaveLength(3);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Confirm previous import' })).toBeNull(),
  );
});

it('exposes pending confirmation when the provider playlist index is unavailable', async () => {
  vi.mocked(api.importClassTracks).mockRejectedValueOnce(new TypeError('response lost'));
  await openAlpha();
  fireEvent.click(screen.getByRole('button', { name: /Import all 3 tracks/ }));
  await screen.findByText(/We couldn’t confirm/);
  const original = structuredClone(vi.mocked(api.importClassTracks).mock.calls[0]![1]);
  cleanup();
  vi.mocked(api.listPlaylists).mockRejectedValue(new Error('provider unavailable'));
  vi.mocked(api.listPlaylistTracks).mockRejectedValue(new Error('playlist deleted'));
  render(<TrackSearch classId="c1" onAdded={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Apple Music' }));
  fireEvent.click(screen.getByRole('button', { name: 'Saved playlists' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review unconfirmed import from Alpha' }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm previous import' }));
  await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.importClassTracks).mock.calls[1]![1]).toEqual(original);
  expect(api.listPlaylistTracks).toHaveBeenCalledTimes(1);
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
  expect(screen.queryByText('Alpha response failed')).toBeNull();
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

it('edits only unresolved picks, reserves successful slots and imports replacements in source order', async () => {
  const playlist = Array.from({ length: 18 }, (_, i) => ({
    ...songs[0]!,
    providerTrackId: String(i),
  }));
  vi.mocked(api.listPlaylistTracks).mockResolvedValue(playlist);
  vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
    if (id === '1' || id === '8') throw new Error('unavailable');
    return { id: 'lib-' + id } as Awaited<ReturnType<typeof api.importTrack>>;
  });
  await openAlpha();
  fireEvent.click(screen.getByRole('button', { name: /Import all 18/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Import 15 songs' }));
  await screen.findByText(/Added 13 of 15 tracks/);
  const original = rows.map((r) => r.id);
  fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
  await screen.findByRole('dialog', { name: 'Choose songs' });
  const boxes = screen.getAllByRole<HTMLInputElement>('checkbox');
  expect(boxes.filter((box) => box.checked)).toEqual([boxes[1], boxes[8]]);
  expect(boxes.filter((box) => box.disabled)).toHaveLength(13);
  fireEvent.click(boxes[15]!);
  expect(boxes[15]!.checked).toBe(false);
  expect(screen.getByRole('alert').textContent).toMatch(/at most 2 songs/);
  for (const i of [1, 8, 17, 15]) fireEvent.click(boxes[i]!);
  fireEvent.click(screen.getByRole('button', { name: 'Import 2 songs' }));
  await screen.findByText('Added all 15 tracks.');
  expect(rows.slice(0, 13).map((r) => r.id)).toEqual(original);
  expect(rows.slice(13).map((r) => r.trackId)).toEqual(['lib-15', 'lib-17']);
  expect(vi.mocked(api.importClassTracks).mock.calls[1]![1].songBlocks).toBe(true);
  await reopenAlpha();
  expect(screen.queryByRole('button', { name: /Retry .* remaining/ })).toBeNull();
  expect(api.importClassTracks).toHaveBeenCalledTimes(2);
});

it('requires a fresh review for a legacy partial session with no saved selection', async () => {
  const entries = songs.map((candidate, id) => ({ candidate, id: String(id), added: false }));
  sessionStorage.setItem(
    'ritmo-import:c1:class:apple_music:Alpha',
    JSON.stringify({ entries, started: true }),
  );
  await openAlpha();
  expect(
    screen.queryByRole('button', { name: /Import all|Retry .* remaining|Add remaining songs/ }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
  await screen.findByRole('dialog', { name: 'Choose songs' });
  expect(screen.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(api.importTrack).not.toHaveBeenCalled();
  expect(api.importClassTracks).not.toHaveBeenCalled();
});

it('keeps fourteen successful slots after a duplicate conflict and reload', async () => {
  const playlist = Array.from({ length: 18 }, (_, i) => ({
    ...songs[0]!,
    providerTrackId: String(i),
  }));
  vi.mocked(api.listPlaylistTracks).mockResolvedValue(playlist);
  vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('unavailable'));
  await openAlpha();
  fireEvent.click(screen.getByRole('button', { name: /Import all 18/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Import 15 songs' }));
  await screen.findByText(/Added 14 of 15 tracks/);
  rows.push({ id: 'external', trackId: 'lib-0', position: 14, updatedAt: 1 } as ClassTrack);
  fireEvent.click(screen.getByRole('button', { name: /Retry 1 remaining/ }));
  await screen.findByText(/Review your selection before adding more songs\./, { selector: 'p' });
  expect(api.importClassTracks).toHaveBeenCalledTimes(1);
  cleanup();
  await openAlpha();
  expect(screen.queryByRole('button', { name: /Retry .* remaining/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
  const boxes = await screen.findAllByRole<HTMLInputElement>('checkbox');
  expect(boxes.filter((b) => b.disabled)).toHaveLength(14);
  fireEvent.click(boxes[15]!);
  fireEvent.click(boxes[16]!);
  expect(boxes[16]!.checked).toBe(false);
  expect(screen.getByRole('alert').textContent).toMatch(/at most 1 song/);
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 songs' }));
  await screen.findByText('Added all 15 tracks.');
  expect(rows.slice(-2).map((r) => r.trackId)).toEqual(['lib-0', 'lib-15']);
});

it.each(['lib-Two', 'other-library'])(
  'blocks a new matching placement during Edit (%s) until explicitly reviewed',
  async (trackId: string) => {
    vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('unavailable'));
    await openAlpha();
    fireEvent.click(screen.getByRole('button', { name: /Import all 3/ }));
    await screen.findByText(/Added 2 of 3 tracks/);
    rows = rows.filter((r) => r.trackId !== 'lib-Two');
    await reopenAlpha();
    fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
    const boxes = await screen.findAllByRole<HTMLInputElement>('checkbox');
    fireEvent.click(boxes[0]!);
    fireEvent.click(boxes[1]!);
    rows.push({ id: 'external', trackId, position: 1, updatedAt: 1 } as ClassTrack);
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 songs' }));
    await screen.findByText('Review your selection before adding more songs.', { selector: 'p' });
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
    const duplicate = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: /2. Two, already in class/,
    });
    expect(duplicate.checked).toBe(false);
    fireEvent.click(duplicate);
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 songs' }));
    await screen.findByText('Added all 2 tracks.');
    expect(rows.map((r) => r.trackId)).toEqual(['lib-Three', trackId, 'lib-Two']);
  },
);

it.each(['unselected', 'removed', 'plan block'])(
  'appends only the explicit %s row after a reorder',
  async (scenario: string) => {
    const planBlockId = scenario === 'plan block' ? 'block-1' : null;
    const playlist = [...songs, { ...songs[0]!, title: 'Four', providerTrackId: 'Four' }];
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(playlist);
    const entries = playlist.map((candidate, index) => ({
      id: 'row-' + index,
      candidate,
      added: index < 2 || (index === 2 && scenario === 'removed'),
      trackId:
        index < 2 || (index === 2 && scenario === 'removed')
          ? 'lib-' + candidate.providerTrackId
          : undefined,
    }));
    const key = 'ritmo-import:c1:' + (planBlockId ?? 'class') + ':apple_music:Alpha';
    sessionStorage.setItem(
      key,
      JSON.stringify({
        entries,
        started: true,
        songBlockIds: planBlockId ? undefined : entries.filter((e) => e.added).map((e) => e.id),
      }),
    );
    rows = entries
      .slice(0, 2)
      .reverse()
      .map(
        ({ id, trackId }, position) =>
          ({ id, trackId, planBlockId, position, updatedAt: 1 }) as ClassTrack,
      );
    await openAlpha(planBlockId);
    const add = await screen.findByRole('button', { name: 'Add Three by QA' });
    if (scenario === 'removed')
      expect(screen.getByText(/previously added songs were removed/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(add);
    });
    expect(screen.queryByText(/Add remaining songs at end/)).toBeNull();
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    const body = vi.mocked(api.importClassTracks).mock.calls[0]![1];
    expect(body.placements).toEqual([{ id: 'row-2', trackId: 'lib-Three' }]);
    expect(body.planBlockId).toBe(planBlockId ?? undefined);
    expect(body.songBlocks).toBeUndefined();
    expect(rows.map((r) => r.id)).toEqual(['row-1', 'row-0', 'row-2']);
  },
);

it('leaves a newly placed duplicate unchecked when editing directly, preserving earlier opt-ins', async () => {
  vi.mocked(api.importTrack)
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('offline'));
  await openAlpha();
  fireEvent.click(screen.getByRole('button', { name: /Import all 3/ }));
  await screen.findByText(/Added 1 of 3 tracks/);
  rows.push({ id: 'new-one', trackId: 'lib-One', position: 1, updatedAt: 1 } as ClassTrack);
  const edit = () => fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
  edit();
  const boxes = await screen.findAllByRole<HTMLInputElement>('checkbox');
  expect(boxes[0]!.checked).toBe(false);
  expect(boxes[1]!.checked).toBe(true);
  fireEvent.click(boxes[0]!);
  vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('still offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Import 2 songs' }));
  await screen.findByText(/Added 2 of 3 tracks/);
  expect(rows.map((r) => r.trackId)).toEqual(['lib-Three', 'lib-One', 'lib-Two']);
  edit();
  expect((await screen.findAllByRole<HTMLInputElement>('checkbox'))[0]!.checked).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  rows.push({ id: 'another-one', trackId: 'lib-One', position: 3, updatedAt: 1 } as ClassTrack);
  edit();
  expect((await screen.findAllByRole<HTMLInputElement>('checkbox'))[0]!.checked).toBe(false);
  expect(api.importClassTracks).toHaveBeenCalledTimes(2);
});

it.each(['success', 'lost receipt'])(
  'reopens the same playlist during resolution without losing the %s',
  async (result: string) => {
    const playlist = Array.from({ length: 18 }, (_, i) => ({
      ...songs[0]!,
      providerTrackId: String(i),
    }));
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(playlist);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(api.importTrack).mockImplementationOnce(async () => {
      await hold;
      return { id: 'lib-0' } as Awaited<ReturnType<typeof api.importTrack>>;
    });
    if (result === 'lost receipt') {
      const commit = vi.mocked(api.importClassTracks).getMockImplementation()!;
      vi.mocked(api.importClassTracks).mockImplementationOnce(
        async (id: string, body: ImportClassTracks) => {
          await commit(id, body);
          throw new TypeError('lost receipt');
        },
      );
    }
    await openAlpha();
    fireEvent.click(screen.getByRole('button', { name: /Import all 18/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import 15 songs' }));
    await waitFor(() => expect(api.importTrack).toHaveBeenCalledTimes(4));
    await reopenAlpha();
    await act(async () => {
      release();
      await hold;
    });
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    if (result === 'lost receipt') {
      const confirm = await screen.findByRole('button', { name: 'Confirm previous import' });
      expect(
        screen.queryByRole('button', { name: /Retry .* remaining|Edit selection/ }),
      ).toBeNull();
      fireEvent.click(confirm);
      await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(2));
      const calls = vi.mocked(api.importClassTracks).mock.calls;
      expect(calls[1]![1]).toEqual(calls[0]![1]);
    }
    await screen.findByRole('button', { name: 'All 15 tracks from Alpha added' });
    expect(screen.queryByRole('button', { name: 'Edit selection' })).toBeNull();
    expect(rows).toHaveLength(15);
    expect(api.importTrack).toHaveBeenCalledTimes(15);
  },
);

it('reserves known placements but guesses no unresolved picks for a legacy import', async () => {
  const playlist = Array.from({ length: 18 }, (_, i) => ({
    ...songs[0]!,
    providerTrackId: String(i),
  }));
  vi.mocked(api.listPlaylistTracks).mockResolvedValue(playlist);
  const entries = playlist.map((candidate, i) => ({
    id: String(i),
    candidate,
    trackId: 'lib-' + i,
    added: i < 14,
  }));
  rows = entries
    .slice(0, 14)
    .map(({ id, trackId }, position) => ({ id, trackId, position, updatedAt: 1 }) as ClassTrack);
  sessionStorage.setItem(
    'ritmo-import:c1:class:apple_music:Alpha',
    JSON.stringify({ started: true, entries }),
  );
  await openAlpha();
  expect(screen.queryByRole('button', { name: /Retry .* remaining|Import all/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit selection' }));
  const boxes = await screen.findAllByRole<HTMLInputElement>('checkbox');
  expect(boxes.every((box) => !box.checked)).toBe(true);
  fireEvent.click(boxes[17]!);
  fireEvent.click(boxes[15]!);
  expect(boxes[15]!.checked).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 songs' }));
  await screen.findByText('Added all 15 tracks.');
  expect(rows.map((row) => row.id)).toEqual([...entries.slice(0, 14).map((e) => e.id), '17']);
});
