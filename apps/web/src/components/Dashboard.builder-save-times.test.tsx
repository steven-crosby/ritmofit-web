// @vitest-environment jsdom
/**
 * RF-90 regression tests, ported from the Codex audit repro
 * `b-builder-lost-update.repro.test.tsx` (4e0b150).
 *
 * B-1: in free placement, a timeline drag of a track's start must survive a
 *      later inspector Save of an unrelated field (notes).
 * B-2: a timeline marker drag of a cue must survive a later text-only edit of
 *      that cue in the inspector.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  ClassListItem,
  ClassTrack,
  Cue,
  RunPayload,
  UpdateClassTrack,
  UpdateCue,
} from '@ritmofit/shared';
import { Dashboard } from './Dashboard.js';
import * as api from '../lib/api.js';
import { settleAppRouteForTests } from '../lib/app-route.js';

vi.mock('../lib/api.js');
vi.mock('../lib/auth-client.js', () => ({ authClient: { signOut: vi.fn() } }));
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, vi.fn()],
    offlineReady: [false, vi.fn()],
    updateServiceWorker: vi.fn(),
  }),
}));

const CLASS_ID = '00000000-0000-4000-8000-000000000001';
const CT = '00000000-0000-4000-8000-0000000000c1';
const CUE_ID = '00000000-0000-4000-8000-0000000000e1';

type State = {
  startOffsetMs: number;
  clipStartMs: number;
  clipEndMs: number | null;
  beatAnchorMs: number;
  notes: string | null;
  cueAnchorMs: number;
  cueText: string;
  /** When set, the fake server clamps a written start to this ceiling. */
  maxStartMs?: number;
};
let state: State;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function cls(): ClassListItem {
  return {
    id: CLASS_ID,
    ownerUserId: 'me',
    title: 'Free ride',
    description: null,
    template: 'cycle',
    status: 'draft',
    visibility: 'private',
    timelineMode: 'free',
    targetDurationMs: null,
    scaffoldRecipeId: null,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: null,
    featuredCategory: null,
    coverImageUrl: null,
    tags: [],
    accessLevel: 'owner',
    trackCount: 1,
    totalDurationMs: 600000,
    albumArtUrls: [],
  } as unknown as ClassListItem;
}

function classTrack(): ClassTrack {
  return {
    id: CT,
    classId: CLASS_ID,
    trackId: 'track-0',
    position: 0,
    intensity: 'mod',
    displayBpmOverride: null,
    displayRpm: null,
    holdCount: null,
    durationMsOverride: null,
    clipStartMs: state.clipStartMs,
    clipEndMs: state.clipEndMs,
    beatAnchorMs: state.beatAnchorMs,
    startOffsetMs: state.startOffsetMs,
    notes: state.notes,
    createdAt: 0,
    updatedAt: 0,
  } as unknown as ClassTrack;
}

function cue(): Cue {
  return {
    id: CUE_ID,
    classTrackId: CT,
    position: 0,
    anchorMs: state.cueAnchorMs,
    beat: null,
    bar: null,
    text: state.cueText,
    durationMs: null,
    bpm: null,
    intensity: null,
    note: null,
    color: null,
    createdAt: 0,
    updatedAt: 0,
  } as unknown as Cue;
}

function payload(): RunPayload {
  return {
    schemaVersion: 1,
    class: {
      id: CLASS_ID,
      title: 'Free ride',
      template: 'cycle',
      targetDurationMs: null,
      totalDurationMs: 600000,
      timelineMode: 'free',
    },
    sections: [],
    tracks: [
      {
        classTrackId: CT,
        position: 0,
        startOffsetMs: state.startOffsetMs,
        // No tempo, so keyboard steps are a plain 1s (5s with Shift) and no snapping.
        displayBpm: null,
        displayRpm: null,
        holdCount: null,
        intensity: 'mod',
        notes: state.notes,
        clipStartMs: state.clipStartMs,
        beatAnchorMs: state.beatAnchorMs,
        providerRefs: [],
        track: {
          id: 'track-0',
          title: 'Anchor Song',
          artist: 'Artist',
          durationMs: 240000,
          baseDurationMs: 240000,
          albumArtUrl: null,
          displayBpm: null,
        },
        cues: [
          {
            id: CUE_ID,
            anchorMs: state.cueAnchorMs,
            beat: null,
            bar: null,
            text: state.cueText,
            color: null,
            durationMs: null,
            bpm: null,
            intensity: null,
            note: null,
          },
        ],
        moves: [],
      },
    ],
  } as unknown as RunPayload;
}

beforeEach(() => {
  state = {
    startOffsetMs: 60000,
    clipStartMs: 0,
    clipEndMs: null,
    beatAnchorMs: 0,
    notes: null,
    cueAnchorMs: 10000,
    cueText: 'Climb',
  };
  vi.mocked(api.listClasses).mockResolvedValue({ items: [cls()], nextCursor: null });
  vi.mocked(api.listClassTracks).mockImplementation(async () => [classTrack()]);
  vi.mocked(api.getRunPayload).mockImplementation(async () => payload());
  vi.mocked(api.listClassPlanBlocks).mockResolvedValue([]);
  vi.mocked(api.listConnections).mockResolvedValue([]);
  vi.mocked(api.listCues).mockImplementation(async () => [cue()]);
  vi.mocked(api.listPlacedMoves).mockResolvedValue([]);
  vi.mocked(api.listMoves).mockResolvedValue([]);
  vi.mocked(api.listUserMoves).mockResolvedValue([]);
  vi.mocked(api.listSections).mockResolvedValue([]);
  vi.mocked(api.markClassOpened).mockResolvedValue(undefined as never);
  // The fake server applies every PATCH it receives, like the real one.
  vi.mocked(api.updateClassTrack).mockImplementation(
    async (_id: string, body: UpdateClassTrack) => {
      if (body.startOffsetMs != null) {
        state.startOffsetMs = Math.min(body.startOffsetMs, state.maxStartMs ?? Infinity);
      }
      if (body.clipStartMs !== undefined) state.clipStartMs = body.clipStartMs ?? 0;
      if (body.clipEndMs !== undefined) state.clipEndMs = body.clipEndMs;
      if (body.beatAnchorMs !== undefined) state.beatAnchorMs = body.beatAnchorMs ?? 0;
      if (body.notes !== undefined) state.notes = body.notes;
      return classTrack();
    },
  );
  vi.mocked(api.updateCue).mockImplementation(async (_id: string, body: UpdateCue) => {
    if (body.anchorMs !== undefined) state.cueAnchorMs = body.anchorMs;
    if (body.text !== undefined) state.cueText = body.text;
    return cue();
  });
});

afterEach(async () => {
  cleanup();
  // A Back that Dashboard queued (RF-129 `stepTo`) lands first, then start at the Classes home.
  await settleAppRouteForTests();
  window.history.replaceState(null, '', '/');
  vi.clearAllMocks();
  window.sessionStorage?.clear();
});

async function openInspectorWithTimeline() {
  render(<Dashboard userId="me" userName="Tester" />);
  fireEvent.click(await screen.findByRole('button', { name: /^Free ride/ }));
  await screen.findByRole('heading', { name: 'Free ride' });
  fireEvent.click(document.querySelector<HTMLElement>(`[data-track-select-id="${CT}"]`)!);
  const inspector = within(
    await screen.findByRole('region', { name: 'Track inspector for Anchor Song' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show timeline' }));
  return inspector;
}

describe('Builder saves keep timeline edits (RF-90)', () => {
  it('RF-119: an intensity refresh re-seeds untouched anchors and notes omit them', async () => {
    state.clipStartMs = 15000;
    state.beatAnchorMs = 3000;
    state.cueAnchorMs = 30000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const clipStart = () => inspector.getByLabelText(/^Clip start/) as HTMLInputElement;
    const downbeat = () => inspector.getByLabelText(/^Downbeat/) as HTMLInputElement;
    expect(clipStart().value).toBe('0:15');
    expect(downbeat().value).toBe('0:03');

    // Tab B has changed the persisted anchors. Tab A's intensity PATCH contains
    // only intensity, then its normal onSaved flow reloads the still-mounted inspector.
    state.clipStartMs = 25000;
    state.beatAnchorMs = 7000;
    fireEvent.click(inspector.getByRole('button', { name: 'Attack' }));
    await waitFor(() =>
      expect(api.updateClassTrack).toHaveBeenCalledWith(CT, { intensity: 'hard' }),
    );
    await waitFor(() => expect(clipStart().value).toBe('0:25'));
    expect(downbeat().value).toBe('0:07');

    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    const saved = await saveInspector(inspector);
    expect(saved).not.toHaveProperty('clipStartMs');
    expect(saved).not.toHaveProperty('beatAnchorMs');
  });

  it('RF-119: refresh preserves edits, including zero resets, and sends them', async () => {
    state.clipStartMs = 15000;
    state.beatAnchorMs = 3000;
    state.cueAnchorMs = 30000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const clipStart = inspector.getByLabelText(/^Clip start/) as HTMLInputElement;
    const downbeat = inspector.getByLabelText(/^Downbeat/) as HTMLInputElement;
    fireEvent.change(clipStart, { target: { value: '' } });
    fireEvent.change(downbeat, { target: { value: '0:09' } });

    state.clipStartMs = 25000;
    state.beatAnchorMs = 7000;
    fireEvent.click(inspector.getByRole('button', { name: 'Attack' }));
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    expect(clipStart.value).toBe('');
    expect(downbeat.value).toBe('0:09');

    expect(await saveInspector(inspector)).toEqual(
      expect.objectContaining({ clipStartMs: 0, beatAnchorMs: 9000 }),
    );
  });

  it('RF-119: a delayed acknowledgement preserves a newer edit with the submitted text', async () => {
    state.clipStartMs = 15000;
    state.cueAnchorMs = 30000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const clipStart = inspector.getByLabelText(/^Clip start/) as HTMLInputElement;
    const pending = deferred<ClassTrack>();
    vi.mocked(api.updateClassTrack).mockImplementationOnce(
      async (_id: string, body: UpdateClassTrack) => {
        if (body.clipStartMs !== undefined) state.clipStartMs = body.clipStartMs ?? 0;
        return pending.promise;
      },
    );

    fireEvent.change(clipStart, { target: { value: '0:20' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));
    fireEvent.change(clipStart, { target: { value: '0:22' } });
    fireEvent.change(clipStart, { target: { value: '0:20' } });
    await act(async () => pending.resolve(classTrack()));

    state.clipStartMs = 25000;
    await act(async () => fireEvent.click(inspector.getByRole('button', { name: 'Attack' })));
    await waitFor(() =>
      expect(api.updateClassTrack).toHaveBeenCalledWith(CT, { intensity: 'hard' }),
    );
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect((inspector.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );

    expect(clipStart.value).toBe('0:20');
    expect(inspector.getByText(/unsaved typing/i)).toBeTruthy();
    expect((await saveInspector(inspector)).clipStartMs).toBe(20000);
  });

  it.each([
    { label: /^Clip start/, key: 'clipStartMs' as const },
    { label: /^Downbeat/, key: 'beatAnchorMs' as const },
  ])(
    'RF-119: a stale save acknowledgement cannot hide a newer refreshed $key',
    async ({ label, key }: { label: RegExp; key: 'clipStartMs' | 'beatAnchorMs' }) => {
      state[key] = 15000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      fireEvent.click(inspector.getByText('Advanced timing and placement'));
      const anchor = () => inspector.getByLabelText(label) as HTMLInputElement;
      const startAt = () => inspector.getByLabelText(/^Start at/) as HTMLInputElement;
      const pending = deferred<ClassTrack>();
      let savedResponse!: ClassTrack;
      vi.mocked(api.updateClassTrack).mockImplementationOnce(
        async (_id: string, body: UpdateClassTrack) => {
          state[key] = body[key] ?? 0;
          savedResponse = classTrack();
          return pending.promise;
        },
      );

      fireEvent.change(anchor(), { target: { value: '0:20' } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(api.updateClassTrack).toHaveBeenNthCalledWith(
          1,
          CT,
          expect.objectContaining({ [key]: 20000 }),
        ),
      );

      // A normal timeline commit refreshes the inspector with the already-applied 0:20
      // while that save's response is still pending.
      const handle = screen.getByRole('slider', { name: /^Track 1 start at/ });
      fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
      await act(async () => fireEvent.keyDown(handle, { key: 'Enter' }));
      await waitFor(() => expect(startAt().value).toBe('1:05'));
      expect(anchor().value).toBe('0:20');

      const readsBeforeAcknowledgement = vi.mocked(api.listClassTracks).mock.calls.length;
      await act(async () => pending.resolve(savedResponse));
      await waitFor(() =>
        expect(vi.mocked(api.listClassTracks).mock.calls.length).toBeGreaterThan(
          readsBeforeAcknowledgement,
        ),
      );

      // A later, independent PATCH publishes a genuinely newer remote value. The
      // one-shot deferred mock must not capture this request.
      state[key] = 25000;
      fireEvent.click(inspector.getByRole('button', { name: 'Attack' }));
      await waitFor(() =>
        expect(api.updateClassTrack).toHaveBeenCalledWith(CT, { intensity: 'hard' }),
      );
      await waitFor(() => expect(anchor().value).toBe('0:25'));

      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      expect(await saveInspector(inspector)).not.toHaveProperty(key);
    },
  );

  it('RF-119: a saved anchor baseline survives a failed refresh until a fresh row republishes the original number', async () => {
    state.clipStartMs = 15000;
    state.cueAnchorMs = 30000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const clipStart = inspector.getByLabelText(/^Clip start/) as HTMLInputElement;

    fireEvent.change(clipStart, { target: { value: '0:20' } });
    vi.mocked(api.listClassTracks).mockRejectedValueOnce(new Error('refresh failed'));
    expect((await saveInspector(inspector)).clipStartMs).toBe(20000);
    expect(clipStart.value).toBe('0:20');

    state.clipStartMs = 15000;
    fireEvent.click(inspector.getByRole('button', { name: 'Attack' }));
    await waitFor(() => expect(clipStart.value).toBe('0:15'));
    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    expect(await saveInspector(inspector)).not.toHaveProperty('clipStartMs');
  });

  it('RF-119: explicit rounded intent survives a more precise remote anchor', async () => {
    state.clipStartMs = 1000;
    state.beatAnchorMs = 2000;
    state.cueAnchorMs = 10000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const downbeat = inspector.getByLabelText(/^Downbeat/) as HTMLInputElement;
    fireEvent.change(downbeat, { target: { value: '0:03' } });
    fireEvent.change(downbeat, { target: { value: '0:02' } });

    state.beatAnchorMs = 2500;
    fireEvent.click(inspector.getByRole('button', { name: 'Attack' }));
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    expect(downbeat.value).toBe('0:02');
    expect((await saveInspector(inspector)).beatAnchorMs).toBe(2000);
  });

  it('RF-119: untouched precision refresh is displayed but omitted', async () => {
    state.beatAnchorMs = 1000;
    state.cueAnchorMs = 30000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    state.beatAnchorMs = 2500;
    fireEvent.click(inspector.getByRole('button', { name: 'Attack' }));
    await waitFor(() =>
      expect((inspector.getByLabelText(/^Downbeat/) as HTMLInputElement).value).toBe('0:02'),
    );
    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    expect(await saveInspector(inspector)).not.toHaveProperty('beatAnchorMs');
  });

  it('RF-119: a refresh during a notes save retains every omitted timing baseline', async () => {
    state.cueAnchorMs = 30000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const pending = deferred<ClassTrack>();
    vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));

    state.clipStartMs = 20000;
    state.beatAnchorMs = 7000;
    const handle = screen.getByRole('slider', { name: /^Track 1 start at/ });
    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    await act(async () => fireEvent.keyDown(handle, { key: 'Enter' }));
    await waitFor(() =>
      expect((inspector.getByLabelText(/^Start at/) as HTMLInputElement).value).toBe('1:05'),
    );
    expect((inspector.getByLabelText(/^Clip start/) as HTMLInputElement).value).toBe('0:20');
    expect((inspector.getByLabelText(/^Downbeat/) as HTMLInputElement).value).toBe('0:07');
    await act(async () => pending.resolve(classTrack()));
    await waitFor(() =>
      expect((inspector.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
        true,
      ),
    );

    fireEvent.change(inspector.getByLabelText('Creator notes'), {
      target: { value: 'Push harder' },
    });
    const saved = await saveInspector(inspector);
    expect(saved).not.toHaveProperty('startOffsetMs');
    expect(saved).not.toHaveProperty('clipStartMs');
    expect(saved).not.toHaveProperty('beatAnchorMs');
  });

  it('RF-119: a fresh untouched clip end validates a notes save against a fresh start', async () => {
    state.clipStartMs = 5000;
    state.clipEndMs = 20000;
    state.cueAnchorMs = 10000;
    const inspector = await openInspectorWithTimeline();
    state.clipStartMs = 25000;
    state.clipEndMs = 40000;
    state.cueAnchorMs = 30000;
    fireEvent.click(inspector.getByRole('button', { name: 'Attack' }));
    await waitFor(() =>
      expect((inspector.getByLabelText(/^Clip start/) as HTMLInputElement).value).toBe('0:25'),
    );
    expect((inspector.getByLabelText(/^Clip end/) as HTMLInputElement).value).toBe('0:40');
    const clipStart = inspector.getByLabelText(/^Clip start/);
    const calls = vi.mocked(api.updateClassTrack).mock.calls.length;
    fireEvent.change(clipStart, { target: { value: '0:45' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    expect(inspector.getByText('Clip end must be after clip start.')).toBeTruthy();
    expect(api.updateClassTrack).toHaveBeenCalledTimes(calls);

    fireEvent.change(clipStart, { target: { value: '0:25' } });
    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    const saved = await saveInspector(inspector);
    // An untouched end is sent as the fresh published value, never the old one.
    expect(saved.clipEndMs).toBe(40000);
    expect(saved).not.toHaveProperty('clipStartMs');
  });

  describe('RF-119 recovery findings (Dec 10)', () => {
    // Each call is a real intensity change: its PATCH carries only intensity, then the
    // inspector reloads, like another tab's write showing up.
    let refreshes = 0;
    const refresh = (inspector: ReturnType<typeof within>) =>
      fireEvent.click(
        inspector.getByRole('button', { name: refreshes++ % 2 === 0 ? 'Attack' : 'Build' }),
      );
    const field = (inspector: ReturnType<typeof within>, label: RegExp) =>
      inspector.getByLabelText(label) as HTMLInputElement;

    it('finding 1: an acknowledged Clip end survives a failed track-list reload', async () => {
      state.clipEndMs = 60000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      expect(field(inspector, /^Clip end/).value).toBe('1:00');
      fireEvent.change(field(inspector, /^Clip end/), { target: { value: '0:45' } });

      // The PATCH succeeds; the follow-up reload of the track list fails (503).
      vi.mocked(api.listClassTracks).mockRejectedValue(new Error('503'));
      expect((await saveInspector(inspector)).clipEndMs).toBe(45000);
      expect(state.clipEndMs).toBe(45000);
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));

      // The field and the validation both use the acknowledged 0:45, not the old 1:00.
      expect(field(inspector, /^Clip end/).value).toBe('0:45');
      fireEvent.change(field(inspector, /^Clip start/), { target: { value: '0:50' } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      expect(inspector.getByText('Clip end must be after clip start.')).toBeTruthy();
      fireEvent.change(field(inspector, /^Clip start/), { target: { value: '0:10' } });
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      expect((await saveInspector(inspector)).clipEndMs).toBe(45000);
    });

    it('finding 2: Clip end typed away and back during a save does not write over a later refresh', async () => {
      state.clipEndMs = 60000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      const clipEnd = () => field(inspector, /^Clip end/);

      // Tab B moves the end to 0:50; an intensity PATCH in tab A reloads it.
      state.clipEndMs = 50000;
      refresh(inspector);
      await waitFor(() => expect(clipEnd().value).toBe('0:50'));

      // A notes save is pending. Meanwhile the instructor types 0:55, then back to 0:50.
      const pending = deferred<ClassTrack>();
      vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(2));
      fireEvent.change(clipEnd(), { target: { value: '0:55' } });
      fireEvent.change(clipEnd(), { target: { value: '0:50' } });
      await act(async () => pending.resolve(classTrack()));
      await waitFor(() => expect(inspector.queryByText('Saved.')).toBeTruthy());

      // Tab B moves the end back to 1:00. The field follows it, and so does the next save.
      state.clipEndMs = 60000;
      refresh(inspector);
      await waitFor(() => expect(clipEnd().value).toBe('1:00'));
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Again' } });
      expect((await saveInspector(inspector)).clipEndMs).toBe(60000);
      expect(state.clipEndMs).toBe(60000);
    });

    it('finding 3: a successful Clip start save shows its value when a refresh republished the old one first', async () => {
      state.clipStartMs = 15000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      const clipStart = () => field(inspector, /^Clip start/);
      fireEvent.change(clipStart(), { target: { value: '0:20' } });

      const pending = deferred<ClassTrack>();
      vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));

      // A refresh republishes 0:15 before the write commits.
      refresh(inspector);
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
      expect(clipStart().value).toBe('0:20');

      // The write commits and succeeds; its own follow-up reload fails.
      state.clipStartMs = 20000;
      vi.mocked(api.listClassTracks).mockRejectedValue(new Error('503'));
      await act(async () => pending.resolve(classTrack()));
      await waitFor(() => expect(inspector.queryByText('Saved.')).toBeTruthy());
      expect(clipStart().value).toBe('0:20');
    });

    it('review A P2: a newer Clip end from another tab survives an older acknowledgement and a failed reload', async () => {
      state.clipEndMs = 60000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      const clipEnd = () => field(inspector, /^Clip end/);
      expect(clipEnd().value).toBe('1:00');

      // A notes save is in flight; it sends the stored end (1:00) and its response, the row
      // as the server re-read it after our write, still says 1:00.
      const pending = deferred<ClassTrack>();
      vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));
      expect(vi.mocked(api.updateClassTrack).mock.calls[0]![1].clipEndMs).toBe(60000);
      const acknowledged = classTrack();

      // Meanwhile tab B moves the end to 0:50 and a refresh publishes it.
      state.clipEndMs = 50000;
      refresh(inspector);
      await waitFor(() => expect(clipEnd().value).toBe('0:50'));

      // The older acknowledgement arrives and the save's own reload fails.
      vi.mocked(api.listClassTracks).mockRejectedValue(new Error('503'));
      await act(async () => pending.resolve(acknowledged));
      await waitFor(() => expect(inspector.queryByText('Saved.')).toBeTruthy());
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(3));
      expect(clipEnd().value).toBe('0:50');

      // The next unrelated save sends tab B's end, not the old one.
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Again' } });
      expect((await saveInspector(inspector)).clipEndMs).toBe(50000);
      expect(state.clipEndMs).toBe(50000);
    });

    it('review A P2: a newer Clip start from another tab shows after an older acknowledgement and a failed reload', async () => {
      state.clipStartMs = 15000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      const clipStart = () => field(inspector, /^Clip start/);
      fireEvent.change(clipStart(), { target: { value: '0:20' } });

      const pending = deferred<ClassTrack>();
      vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));
      // Our write commits as 0:20; tab B then writes 0:25 and a refresh publishes it.
      const acknowledged = { ...classTrack(), clipStartMs: 20000 };
      state.clipStartMs = 25000;
      refresh(inspector);
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));

      vi.mocked(api.listClassTracks).mockRejectedValue(new Error('503'));
      await act(async () => pending.resolve(acknowledged));
      await waitFor(() => expect(inspector.queryByText('Saved.')).toBeTruthy());
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(3));
      expect(clipStart().value).toBe('0:25');
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      expect(await saveInspector(inspector)).not.toHaveProperty('clipStartMs');
      expect(state.clipStartMs).toBe(25000);
    });

    it('review A P2: a Clip end republished before the write commits still shows the acknowledged end', async () => {
      state.clipEndMs = 60000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      const clipEnd = () => field(inspector, /^Clip end/);
      fireEvent.change(clipEnd(), { target: { value: '0:45' } });

      const pending = deferred<ClassTrack>();
      vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));

      // A refresh reads 1:00 before the write commits, then the write commits 0:45
      // and its own reload fails: the republished old value must not win.
      refresh(inspector);
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
      state.clipEndMs = 45000;
      vi.mocked(api.listClassTracks).mockRejectedValue(new Error('503'));
      await act(async () => pending.resolve(classTrack()));
      await waitFor(() => expect(inspector.queryByText('Saved.')).toBeTruthy());
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(3));
      expect(clipEnd().value).toBe('0:45');
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      expect((await saveInspector(inspector)).clipEndMs).toBe(45000);
    });

    it('RF-249 line 83: another tab writing the old row value back after a failed reload is not a stale republish', async () => {
      state.clipEndMs = 60000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      const clipEnd = () => field(inspector, /^Clip end/);
      expect(clipEnd().value).toBe('1:00');

      // The first save writes 0:45 and its reload fails: the receipt (0:45) now differs
      // from the row the inspector still holds (1:00).
      fireEvent.change(clipEnd(), { target: { value: '0:45' } });
      vi.mocked(api.listClassTracks).mockRejectedValue(new Error('503'));
      expect((await saveInspector(inspector)).clipEndMs).toBe(45000);
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
      expect(clipEnd().value).toBe('0:45');
      vi.mocked(api.listClassTracks).mockImplementation(async () => [classTrack()]);

      // A notes save sends the receipt's 0:45; the server commits it, so its response says 0:45.
      const pending = deferred<ClassTrack>();
      vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(2));
      expect(vi.mocked(api.updateClassTrack).mock.calls[1]![1].clipEndMs).toBe(45000);
      const acknowledged = classTrack();

      // Tab B then writes 1:00, exactly the row's old value, and a refresh publishes it.
      state.clipEndMs = 60000;
      refresh(inspector);
      await waitFor(() => expect(clipEnd().value).toBe('1:00'));

      // The older acknowledgement arrives and the save's own reload fails.
      vi.mocked(api.listClassTracks).mockRejectedValue(new Error('503'));
      await act(async () => pending.resolve(acknowledged));
      await waitFor(() => expect(inspector.queryByText('Saved.')).toBeTruthy());
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(4));
      expect(clipEnd().value).toBe('1:00');

      // The next unrelated save sends tab B's end, not the older acknowledgement.
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Again' } });
      expect((await saveInspector(inspector)).clipEndMs).toBe(60000);
      expect(state.clipEndMs).toBe(60000);
    });

    it('RF-249 line 85: a cleared Clip end in the response is kept, not replaced by the end that was sent', async () => {
      state.clipEndMs = 60000;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      const clipEnd = () => field(inspector, /^Clip end/);
      fireEvent.change(clipEnd(), { target: { value: '0:45' } });

      const pending = deferred<ClassTrack>();
      vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));
      expect(vi.mocked(api.updateClassTrack).mock.calls[0]![1].clipEndMs).toBe(45000);

      // Our write commits 0:45, then tab B clears the end before the server re-reads the row
      // for the response; the save's own reload then fails.
      state.clipEndMs = null;
      vi.mocked(api.listClassTracks).mockRejectedValue(new Error('503'));
      await act(async () => pending.resolve(classTrack()));
      await waitFor(() => expect(inspector.queryByText('Saved.')).toBeTruthy());
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));

      // The field shows the cleared end, and the next unrelated save leaves it cleared.
      expect(clipEnd().value).toBe('');
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      expect((await saveInspector(inspector)).clipEndMs).toBeNull();
      expect(state.clipEndMs).toBeNull();
    });

    it('finding 4: a notes acknowledgement keeps a typed Downbeat that a refresh made a pending change', async () => {
      state.beatAnchorMs = 0;
      state.cueAnchorMs = 30000;
      const inspector = await openInspectorWithTimeline();
      fireEvent.click(inspector.getByText('Advanced timing and placement'));
      const downbeat = () => field(inspector, /^Downbeat/);
      fireEvent.change(downbeat(), { target: { value: '0:02' } });

      // Tab B writes 0:02 as well; a refresh publishes it, so the typed value matches.
      state.beatAnchorMs = 2000;
      refresh(inspector);
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));

      // A notes save omits the matching Downbeat and is still pending when tab B
      // writes 0:03: the typed 0:02 is now a real change.
      const pending = deferred<ClassTrack>();
      vi.mocked(api.updateClassTrack).mockImplementationOnce(() => pending.promise);
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(2));
      expect(vi.mocked(api.updateClassTrack).mock.calls[1]![1]).not.toHaveProperty('beatAnchorMs');
      state.beatAnchorMs = 3000;
      refresh(inspector);
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(3));
      await act(async () => pending.resolve(classTrack()));
      // The save's own reload follows; the typed Downbeat is not saved, so it stays.
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(4));

      expect(downbeat().value).toBe('0:02');
      fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Again' } });
      expect((await saveInspector(inspector)).beatAnchorMs).toBe(2000);
    });
  });

  it('B-1: saving inspector notes keeps a start the timeline just moved', async () => {
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    expect((inspector.getByLabelText(/^Start at/) as HTMLInputElement).value).toBe('1:00');

    // Move track 1 from 1:00 to 1:05 on the timeline (Shift+→ = 5s), then commit.
    const handle = screen.getByRole('slider', { name: /^Track 1 start at/ });
    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    await act(async () => {
      fireEvent.keyDown(handle, { key: 'Enter' });
    });
    await waitFor(() =>
      expect(api.updateClassTrack).toHaveBeenCalledWith(CT, { startOffsetMs: 65000 }),
    );
    await waitFor(() => expect(api.getRunPayload).toHaveBeenCalledTimes(2));
    expect(state.startOffsetMs).toBe(65000);

    // The inspector re-seeds the untouched field from the moved start.
    await waitFor(() =>
      expect((inspector.getByLabelText(/^Start at/) as HTMLInputElement).value).toBe('1:05'),
    );

    // Now an unrelated edit: notes, then Save.
    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await inspector.findByText('Saved.');

    expect(vi.mocked(api.updateClassTrack).mock.calls.at(-1)![1].notes).toBe('Push');
    expect(state.startOffsetMs).toBe(65000);
  });

  it('B-2: editing a cue text keeps an anchor the timeline marker just moved', async () => {
    const inspector = await openInspectorWithTimeline();
    await inspector.findByRole('button', { name: 'Edit cue Climb' });

    // Re-time the cue marker from 0:10 to 0:11 (no tempo → 1s step), commit.
    const marker = screen.getByRole('slider', { name: /^cue at .*Climb/ });
    fireEvent.keyDown(marker, { key: 'ArrowRight' });
    await act(async () => {
      fireEvent.keyDown(marker, { key: 'Enter' });
    });
    await waitFor(() => expect(api.updateCue).toHaveBeenCalledWith(CUE_ID, { anchorMs: 11000 }));
    await waitFor(() => expect(api.getRunPayload).toHaveBeenCalledTimes(2));
    expect(state.cueAnchorMs).toBe(11000);

    // Edit only the cue text in the inspector and save.
    fireEvent.click(inspector.getByRole('button', { name: 'Edit cue Climb' }));
    // The inline edit row is the first list item holding a Save button.
    const row = within(
      inspector
        .getAllByRole('listitem')
        .find((li) => within(li).queryByRole('button', { name: 'Save' }))!,
    );
    fireEvent.change(row.getByLabelText('Move name'), { target: { value: 'Climb hard' } });
    await act(async () => {
      fireEvent.click(row.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(api.updateCue).toHaveBeenCalledTimes(2));

    expect(vi.mocked(api.updateCue).mock.calls.at(-1)![1].text).toBe('Climb hard');
    expect(state.cueAnchorMs).toBe(11000);
  });

  async function dragStartRight(steps: number) {
    const handle = screen.getByRole('slider', { name: /^Track 1 start at/ });
    for (let i = 0; i < steps; i += 1) {
      fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    }
    await act(async () => {
      fireEvent.keyDown(handle, { key: 'Enter' });
    });
  }

  async function saveInspector(inspector: ReturnType<typeof within>) {
    const calls = vi.mocked(api.updateClassTrack).mock.calls.length;
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(calls + 1));
    await inspector.findByText('Saved.');
    return vi.mocked(api.updateClassTrack).mock.calls.at(-1)![1];
  }

  it('B-1: a non-canonical typed start (01:05) does not revert a later drag', async () => {
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const startAt = () => inspector.getByLabelText(/^Start at/) as HTMLInputElement;

    fireEvent.change(startAt(), { target: { value: '01:05' } });
    expect((await saveInspector(inspector)).startOffsetMs).toBe(65000);
    await waitFor(() => expect(startAt().value).toBe('1:05'));

    // Timeline drag 1:05 → 1:20 (three Shift+→ steps of 5 s).
    await dragStartRight(3);
    await waitFor(() =>
      expect(api.updateClassTrack).toHaveBeenLastCalledWith(CT, { startOffsetMs: 80000 }),
    );
    await waitFor(() => expect(startAt().value).toBe('1:20'));

    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    expect(await saveInspector(inspector)).not.toHaveProperty('startOffsetMs');
    expect(state.startOffsetMs).toBe(80000);
  });

  it('B-1: a start the server clamps re-seeds the field and is not re-sent', async () => {
    state.maxStartMs = 70000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const startAt = () => inspector.getByLabelText(/^Start at/) as HTMLInputElement;

    fireEvent.change(startAt(), { target: { value: '1:30' } });
    expect((await saveInspector(inspector)).startOffsetMs).toBe(90000);
    expect(state.startOffsetMs).toBe(70000);
    await waitFor(() => expect(startAt().value).toBe('1:10'));

    // A later drag back to 1:05, then a notes-only save, keeps the drag.
    state.maxStartMs = undefined;
    const handle = screen.getByRole('slider', { name: /^Track 1 start at/ });
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    await act(async () => {
      fireEvent.keyDown(handle, { key: 'Enter' });
    });
    await waitFor(() => expect(state.startOffsetMs).toBe(65000));
    await waitFor(() => expect(startAt().value).toBe('1:05'));

    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    expect(await saveInspector(inspector)).not.toHaveProperty('startOffsetMs');
    expect(state.startOffsetMs).toBe(65000);
  });

  it('B-1: a start typed away and back to the stored value is untouched for a later drag', async () => {
    state.startOffsetMs = 200000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const startAt = () => inspector.getByLabelText(/^Start at/) as HTMLInputElement;
    expect(startAt().value).toBe('3:20');

    fireEvent.change(startAt(), { target: { value: '3:2' } });
    fireEvent.change(startAt(), { target: { value: '3:20' } });

    // Timeline drag 3:20 → 4:10 (ten Shift+→ steps of 5 s).
    await dragStartRight(10);
    await waitFor(() =>
      expect(api.updateClassTrack).toHaveBeenLastCalledWith(CT, { startOffsetMs: 250000 }),
    );
    await waitFor(() => expect(startAt().value).toBe('4:10'));

    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    expect(await saveInspector(inspector)).not.toHaveProperty('startOffsetMs');
    expect(state.startOffsetMs).toBe(250000);
  });

  it('B-1: a save the server clamps to the unchanged start shows the stored text', async () => {
    state.maxStartMs = 60000;
    const inspector = await openInspectorWithTimeline();
    fireEvent.click(inspector.getByText('Advanced timing and placement'));
    const startAt = () => inspector.getByLabelText(/^Start at/) as HTMLInputElement;

    fireEvent.change(startAt(), { target: { value: '1:30' } });
    expect((await saveInspector(inspector)).startOffsetMs).toBe(90000);
    expect(state.startOffsetMs).toBe(60000);
    await waitFor(() => expect(startAt().value).toBe('1:00'));

    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    expect(await saveInspector(inspector)).not.toHaveProperty('startOffsetMs');
  });
});
