// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  Class,
  ClassPlanBlock,
  ClassTrack,
  ClassWithAccess,
  ClassListItem,
  Provider,
  RunPayload,
} from '@ritmofit/shared';
import { Dashboard } from './Dashboard.js';
import { LiveWorkspace } from './LiveWorkspace.js';
import { UpdatePrompt } from './UpdatePrompt.js';
import * as api from '../lib/api.js';
import * as asyncAction from '../lib/use-async-action.js';
import { rememberConnectionReturn } from '../lib/connection-return.js';
import { isLiveActive } from '../lib/session-guard.js';
import { settleAppRouteForTests } from '../lib/app-route.js';
import { labelInNameMismatches, labelInNameReport } from '../lib/label-in-name.js';
import type { ClassListPage } from '../lib/api.js';
import { DEFAULT_SCAFFOLD_DURATION, scaffoldRecipeId } from '../lib/class-scaffold.js';
import {
  hasDismissedOnboardingVideo,
  markOnboardingVideoPending,
} from '../lib/onboarding-video.js';

vi.mock('../lib/api.js', async (original) => {
  const actual = await original<typeof import('../lib/api.js')>();
  return { ...vi.mockObject(actual), ApiError: actual.ApiError };
});
const onboardingChunk = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  requested: undefined as (() => void) | undefined,
  loaded: undefined as (() => void) | undefined,
}));
vi.mock('./OnboardingVideoDialog.js', async (original) => {
  onboardingChunk.requested?.();
  await onboardingChunk.gate;
  const module = await original();
  onboardingChunk.loaded?.();
  return module;
});
// RF-172: the Songs inline player, replaced so tests can count its mounts (each
// mount is one play() in the real component).
const songRowPreview = vi.hoisted(() => ({ mounts: [] as string[] }));
vi.mock('./SongRowPreview.js', () => ({
  SongRowPreview: ({ track }: { track: { title: string } }) => {
    songRowPreview.mounts.push(track.title);
    return <p>player for {track.title}</p>;
  },
}));

// Lets one test crash the builder below Dashboard's destination boundary.
const crash = vi.hoisted(() => ({ planBlocks: false }));
vi.mock('./ClassPlanBlocks.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ClassPlanBlocks.js')>();
  return {
    ...actual,
    ClassPlanBlocks: (props: Parameters<typeof actual.ClassPlanBlocks>[0]) => {
      if (crash.planBlocks) throw new Error('builder render crash');
      return <actual.ClassPlanBlocks {...props} />;
    },
  };
});

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [true, vi.fn()],
    offlineReady: [false, vi.fn()],
    updateServiceWorker: vi.fn(),
  }),
}));
// Dashboard imports the auth client for "Sign out"; stub it so the module's
// real network/session setup never runs under the test.
vi.mock('../lib/auth-client.js', () => ({
  authClient: { signOut: vi.fn() },
}));

/** A promise whose resolution we control, to model a slow in-flight request. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let classSeq = 0;
function makeClass(
  title: string,
  accessLevel: ClassWithAccess['accessLevel'] = 'owner',
  ownerUserId = 'me',
) {
  classSeq += 1;
  const id = `00000000-0000-4000-8000-${String(classSeq).padStart(12, '0')}`;
  return {
    id,
    ownerUserId,
    title,
    description: null,
    template: 'cycle',
    status: 'draft',
    visibility: 'private',
    timelineMode: 'sequential',
    targetDurationMs: null,
    scaffoldRecipeId: null,
    createdAt: classSeq,
    updatedAt: classSeq,
    lastOpenedAt: null,
    featuredCategory: null,
    coverImageUrl: null,
    tags: [],
    accessLevel,
    trackCount: 0,
    totalDurationMs: 0,
    albumArtUrls: [],
  } satisfies ClassListItem;
}

function page(items: ClassListItem[]): ClassListPage {
  return { items, nextCursor: null };
}

function classRowName(title: string) {
  return (name: string) =>
    name.startsWith(`${title} `) &&
    /^(Cycle|Pilates|HIIT|Class) · \d+ tracks? · [\d:]+$/.test(name.slice(title.length + 1));
}

/** Leave the full-focus builder when it is open, then open a class from Classes. */
async function openClassFromClasses(title: string) {
  const back = screen.queryByRole('button', { name: 'Back to Classes' });
  if (back) fireEvent.click(back);
  fireEvent.click(await screen.findByRole('button', { name: classRowName(title) }));
}

/**
 * Build a run-payload for the Live queue's per-class readiness fetch. Override
 * `durationMs` (null = missing → blocks Live) and `providerRefs` per track to drive
 * the four readiness dimensions.
 */
function liveRunPayload(
  tracks: Array<{
    classTrackId: string;
    durationMs: number | null;
    baseDurationMs?: number | null;
    title?: string;
    providerRefs?: unknown[];
    displayBpm?: number | null;
  }>,
): RunPayload {
  return {
    schemaVersion: 1,
    class: {
      id: '00000000-0000-4000-8000-000000000101',
      title: 'Class',
      template: 'cycle',
      targetDurationMs: null,
      totalDurationMs: 1800000,
      timelineMode: 'sequential',
    },
    tracks: tracks.map((t, index) => ({
      classTrackId: t.classTrackId,
      position: index,
      startOffsetMs: 0,
      displayBpm: t.displayBpm ?? 128,
      displayRpm: null,
      holdCount: null,
      intensity: 'mod',
      notes: null,
      clipStartMs: 0,
      beatAnchorMs: 0,
      providerRefs: t.providerRefs ?? [],
      track: {
        id: `track-${index}`,
        title: t.title ?? `Track ${index}`,
        artist: 'Artist',
        durationMs: t.durationMs,
        baseDurationMs: t.baseDurationMs === undefined ? t.durationMs : t.baseDurationMs,
        albumArtUrl: null,
        displayBpm: null,
      },
      cues: [],
      moves: [],
    })),
  } as unknown as RunPayload;
}

/** A persisted class-track whose id matches the run-payload `classTrackId`, so the
 *  inspector's selection/removal resolves against it. Only the fields the inspector
 *  reads need to be real; the rest are cast through `unknown`. */
function makeClassTrack(
  id: string,
  position: number,
  over: Partial<
    Pick<
      ClassTrack,
      'clipStartMs' | 'clipEndMs' | 'durationMsOverride' | 'beatAnchorMs' | 'startOffsetMs'
    >
  > = {},
): ClassTrack {
  return {
    id,
    classId: 'class-1',
    trackId: `track-${position}`,
    position,
    intensity: 'mod',
    displayBpmOverride: null,
    displayRpm: null,
    holdCount: null,
    durationMsOverride: over.durationMsOverride ?? null,
    clipStartMs: over.clipStartMs ?? 0,
    clipEndMs: over.clipEndMs ?? null,
    beatAnchorMs: over.beatAnchorMs ?? null,
    startOffsetMs: over.startOffsetMs ?? null,
    notes: null,
    createdAt: position,
    updatedAt: position,
  } as unknown as ClassTrack;
}

function spotifyConnection(scope = 'user-library-read streaming') {
  return {
    id: 'conn-spotify',
    userId: 'me',
    provider: 'spotify',
    providerUserId: 'spotify-user',
    scope,
    expiresAt: null,
    createdAt: 1,
    updatedAt: 1,
  } as const;
}

function renderDashboard() {
  return render(<Dashboard userId="me" userName="Tester" />);
}

function manageMusicConnections() {
  fireEvent.click(screen.getByRole('button', { name: 'Manage connections' }));
}

async function selectMusicService(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name},`) }));
}

async function openSavedPlaylist(service: string, playlistName: string) {
  await selectMusicService(service);
  // The row's name is "Open <name>, <owner · count>" (RF-270); fixture names have no regex characters.
  fireEvent.click(
    await screen.findByRole('button', { name: new RegExp(`^Open ${playlistName},`) }),
  );
}

/** Tick every liked song on Music › Songs, then open the Create a class sheet (RF-151). */
async function pickLikedSongs(service = 'Spotify') {
  await selectMusicService(service);
  fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
  const list = await screen.findByRole('list', { name: 'Liked songs' });
  for (const box of within(list).getAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: 'Create a class' }));
  return screen.findByRole('dialog', { name: 'Create a class' });
}

function installLocalStorage() {
  const values = new Map<string, string>();
  const localStorage = {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    removeItem: (key: string) => values.delete(key),
    setItem: (key: string, value: string) => values.set(key, String(value)),
  } satisfies Storage;

  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: localStorage,
  });
}

beforeEach(() => {
  installLocalStorage();
  const committed = new Map<string, ClassTrack[]>();
  vi.mocked(api.importClassTracks).mockImplementation(
    async (classId: string, body: Parameters<typeof api.importClassTracks>[1]) => {
      const rows = committed.get(classId) ?? [];
      for (const placement of body.placements)
        if (!rows.some((r) => r.id === placement.id))
          rows.push({
            ...makeClassTrack(placement.id, rows.length),
            classId,
            trackId: placement.trackId,
          });
      const ordered = body.orderedIds.map((id, position) => ({
        ...rows.find((r) => r.id === id)!,
        position,
      }));
      committed.set(classId, ordered);
      vi.mocked(api.listClassTracks).mockImplementation(
        async (id: string) => committed.get(id) ?? [],
      );
      return ordered;
    },
  );
  vi.mocked(api.listClassPlanBlocks).mockResolvedValue([]);
  // Liked songs load in pages (RF-132). Tests that stub `listLikes` with one array
  // get it as a single last page; paging tests stub `listLikesPage` directly.
  vi.mocked(api.listLikesPage).mockImplementation(async (provider: Provider) => {
    const rows = await api.listLikes(provider);
    return { items: Array.isArray(rows) ? rows : [], nextCursor: null };
  });
});

afterEach(async () => {
  cleanup();
  // A Back that Dashboard queued (RF-129 `stepTo`) lands before the next test.
  await settleAppRouteForTests();
  crash.planBlocks = false;
  vi.clearAllMocks();
  // clearAllMocks keeps implementations and once-queued values, so a test that leaves an
  // unused mockResolvedValueOnce on createClass or searchProvider would hand it to a later
  // test. Reset both for every test, not only the one RF-249 line 51 named (line 68).
  vi.mocked(api.createClass).mockReset();
  vi.mocked(api.searchProvider).mockReset();
  window.localStorage?.clear();
  // The class ordering is session state shared by Classes and Live, so it really
  // does survive a re-render — clear it or one test's switch is the next one's
  // default.
  window.sessionStorage?.clear();
  // Dashboard writes the URL (RF-129); start every test at the Classes home.
  window.history.replaceState(null, '', '/');
});

describe('Dashboard class library states', () => {
  it('shows the loading state, then the class list once it resolves', async () => {
    const classes = deferred<ClassListPage>();
    vi.mocked(api.listClasses).mockReturnValue(classes.promise);

    renderDashboard();
    // The resting home is in its loading state until the first request resolves —
    // it must not flash the empty-library start first.
    expect(screen.getByRole('status', { name: 'Loading your classes' })).toBeTruthy();
    expect(screen.queryByText(/Ritmo is checking classes/)).toBeNull();

    await act(async () => {
      classes.resolve(page([makeClass('Morning ride')]));
      await classes.promise;
    });

    expect((await screen.findAllByText('Morning ride')).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('status', { name: 'Loading your classes' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Your Classes' })).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: 'Pick up where the energy left off.' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ready to teach' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Needs work' })).toBeNull();
  });

  it('puts templates before the class list and keeps Create on the first screen', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([makeClass('Morning ride')]));
    renderDashboard();

    const templates = (
      await screen.findByRole('heading', { name: 'Start from a template' })
    ).closest('section');
    const recents = screen.getByRole('heading', { name: 'Recents' }).closest('section');
    const create = screen.getByRole('button', { name: 'Create' });
    const toolbar = create.closest('header');
    expect(toolbar?.nextElementSibling).toBe(templates?.parentElement);
    expect(templates?.parentElement?.nextElementSibling).toBe(recents);
    expect(toolbar?.className).toContain('sticky');
    const jump = screen.getByRole('region', { name: 'Jump back in' });
    expect(within(jump).getByRole('button', { name: classRowName('Morning ride') })).toBeTruthy();
  });

  it('opens the create dialog from the empty Classes home', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'From a template' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Class title')));
    expect(screen.getByRole('dialog', { name: 'Create a class' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '45 min' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('starts the HIIT scaffold from the HIIT template card', async () => {
    const created = makeClass('Tabata Tuesday');
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.createClass).mockResolvedValue(
      created as Awaited<ReturnType<typeof api.createClass>>,
    );
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'HIIT Blocks for intervals.' }));
    const title = await screen.findByLabelText('Class title');
    const dialog = screen.getByRole('dialog', { name: 'Create a class' });
    const disciplines = within(dialog).getByRole('group', { name: 'Class discipline' });
    expect(
      within(disciplines).getByRole('button', { name: 'HIIT' }).getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.change(title, { target: { value: 'Tabata Tuesday' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create class' }));

    await waitFor(() =>
      expect(api.createClass).toHaveBeenCalledWith({
        mode: 'scaffold',
        title: 'Tabata Tuesday',
        recipeId: scaffoldRecipeId('hiit', DEFAULT_SCAFFOLD_DURATION),
      }),
    );
  });

  it('creates a scaffold class from the isolated dialog', async () => {
    const created = makeClass('Saturday ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.createClass).mockResolvedValue(
      created as Awaited<ReturnType<typeof api.createClass>>,
    );
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'From a template' }));
    fireEvent.change(await screen.findByLabelText('Class title'), {
      target: { value: 'Saturday ride' },
    });
    const dialog = screen.getByRole('dialog', { name: 'Create a class' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cycle' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create class' }));

    await waitFor(() =>
      expect(api.createClass).toHaveBeenCalledWith({
        mode: 'scaffold',
        title: 'Saturday ride',
        recipeId: 'cycle_45_v2',
      }),
    );
  });

  it('focuses Add a playlist after creating an empty class', async () => {
    const created = makeClass('Blank ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.createClass).mockResolvedValue(
      created as Awaited<ReturnType<typeof api.createClass>>,
    );
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'New class' }));
    fireEvent.change(await screen.findByLabelText('Class title'), {
      target: { value: 'Blank ride' },
    });
    const dialog = screen.getByRole('dialog', { name: 'Create a class' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cycle' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create empty class' }));

    const addPlaylist = await screen.findByRole('button', { name: 'Add a playlist' });
    await waitFor(() => expect(document.activeElement).toBe(addPlaylist));
    expect(addPlaylist.className).toContain('rf-btn-primary');
  });

  it('opens a class in full focus without the class list', async () => {
    const ride = makeClass('Morning ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: classRowName('Morning ride') }));
    const header = await screen.findByRole('region', { name: 'Class builder' });
    expect(within(header).getByRole('heading', { name: 'Morning ride' })).toBeTruthy();
    expect(within(header).getByText('Cycle')).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Back to Classes' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Class chooser' })).toBeNull();
    expect(screen.queryByText('Your classes')).toBeNull();
    expect(screen.queryByText('New class, filters, and search')).toBeNull();
    expect(screen.queryByText('Open')).toBeNull();
  });

  it('titles the Classes tab itself, and an open class by its own name (RF-142)', async () => {
    const ride = makeClass('Morning ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    renderDashboard();

    await screen.findByRole('heading', { name: 'Your Classes' });
    expect(document.title).toBe('Classes - Ritmo Studio');

    fireEvent.click(await screen.findByRole('button', { name: classRowName('Morning ride') }));
    const header = await screen.findByRole('region', { name: 'Class builder' });
    expect(document.title).toBe('Morning ride - Ritmo Studio');

    fireEvent.click(within(header).getByRole('button', { name: 'Back to Classes' }));
    await screen.findByRole('heading', { name: 'Your Classes' });
    expect(document.title).toBe('Classes - Ritmo Studio');

    fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    expect(document.title).toBe('Music - Ritmo Studio');
  });

  it('marks the signed-in name in the top nav as an identity, not a tab (RF-142)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(null as never);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    renderDashboard();

    const nav = (await screen.findByRole('button', { name: 'Classes' })).closest('nav')!;
    const identity = within(nav).getByText('Tester', { exact: true }).closest('p')!;
    // Spoken as an identity; the visible initial is hidden from the name.
    expect(identity.textContent).toBe('Signed in as TTester');
    const chip = identity.querySelector('[data-testid="nav-identity-chip"]');
    expect(chip?.textContent).toBe('T');
    expect(chip?.getAttribute('aria-hidden')).toBe('true');
    expect(within(identity).getByText('Signed in as', { exact: false }).className).toContain(
      'sr-only',
    );
    // Not a tab: nothing focusable inside it, and the destinations stay the only buttons.
    expect(identity.querySelector('button, a, input, [tabindex]')).toBeNull();
    expect(
      within(nav)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Classes', 'Music', 'Live', 'Account']);

    // Account names the person in its own header, so the nav marker steps aside.
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(within(nav).queryByText('Tester', { exact: true })).toBeNull();
  });

  it('takes the nav chip initial as a whole character, not half an emoji (RF-249 line 80)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(null as never);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    render(<Dashboard userId="me" userName="😀 Tester" />);

    const chip = await screen.findByTestId('nav-identity-chip');
    expect(chip.textContent).toBe('😀');
  });

  it('takes the Account avatar initial as a whole character too (RF-249 line 80)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(null as never);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    render(<Dashboard userId="me" userName="🎸 Rider" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    const name = await screen.findByRole('heading', { name: '🎸 Rider' });
    const avatar = name.closest('div')!.previousElementSibling as HTMLElement;
    expect(avatar.textContent).toBe('🎸');
  });

  it.each([
    { kind: 'a ZWJ sequence', name: '👩‍💻 Coder', expected: '👩‍💻' },
    { kind: 'a flag', name: '🇺🇸 Rider', expected: '🇺🇸' },
    { kind: 'a skin-tone emoji', name: '👍🏽 Fan', expected: '👍🏽' },
    { kind: 'a keycap', name: '1️⃣ First', expected: '1️⃣' },
    {
      kind: 'a base letter with a combining mark, upper-cased',
      name: 'e\u0301lan',
      expected: 'E\u0301',
    },
  ])(
    'takes the nav chip initial as a whole grapheme cluster: $kind (RF-249 line 99)',
    async ({ name, expected }: { name: string; expected: string }) => {
      vi.mocked(api.listClasses).mockResolvedValue(page([]));
      vi.mocked(api.getMe).mockResolvedValue(null as never);
      vi.mocked(api.listConnections).mockResolvedValue([]);
      render(<Dashboard userId="me" userName={name} />);

      const chip = await screen.findByTestId('nav-identity-chip');
      expect(chip.textContent).toBe(expected);
    },
  );

  it('takes the Account avatar initial as a whole grapheme cluster too (RF-249 line 99)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(null as never);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    render(<Dashboard userId="me" userName="👩‍💻 Coder" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    const name = await screen.findByRole('heading', { name: '👩‍💻 Coder' });
    const avatar = name.closest('div')!.previousElementSibling as HTMLElement;
    expect(avatar.textContent).toBe('👩‍💻');
  });

  it('shows a distinct error state when the class list fails to load, and retries', async () => {
    vi.mocked(api.listClasses).mockRejectedValueOnce(new Error('network down'));

    renderDashboard();

    expect(await screen.findByText('Class library unavailable')).toBeTruthy();
    // The upstream message never reaches the instructor — a stable reference code
    // does, so the owner can still correlate it with logs (P1-05).
    expect(screen.queryByText(/network down/)).toBeNull();
    expect(screen.getByText(/Reference CLS-[0-9A-Z]+\./)).toBeTruthy();
    expect(screen.getByText('Reading the list leaves saved classes unchanged.')).toBeTruthy();

    // Retry actually re-fetches and recovers — not just dead-end "try again" copy.
    vi.mocked(api.listClasses).mockResolvedValueOnce(page([makeClass('Recovered ride')]));
    fireEvent.click(screen.getByRole('button', { name: 'Try the library again' }));
    expect((await screen.findAllByText('Recovered ride')).length).toBeGreaterThanOrEqual(1);
  });

  it('shows the empty state when the library is genuinely empty', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));

    renderDashboard();

    expect(await screen.findByText('There are no classes yet.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Start from a template' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Jump back in' })).toBeNull();
  });

  it('guides a brand-new instructor with templates when the library is empty', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));

    renderDashboard();

    expect(await screen.findByText('There are no classes yet.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Start from a template' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cycle Blocks for a ride.' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pilates Blocks for the mat.' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'HIIT Blocks for intervals.' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Jump back in' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Find a track or source/ })).toBeNull();
    expect(screen.queryByText('Select a class to keep building.')).toBeNull();
  });

  it('opens connections from Music', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    manageMusicConnections();

    expect(await screen.findByRole('dialog', { name: 'Music connections' })).toBeTruthy();
  });

  it('retries a Music catalog outage without changing the query', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider)
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce([]);
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const search = screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' });
    fireEvent.change(search, { target: { value: 'climb' } });

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Couldn’t search SoundCloud right now/,
    );
    expect(screen.queryByText('Failed to fetch')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('No matches yet.')).toBeTruthy();
    expect((search as HTMLInputElement).value).toBe('climb');
  });

  it('shows the quota sentence with no Try again in Music catalog search (RF-219)', async () => {
    const sentence = "Spotify's usage limit for Ritmo is used up. Try again later.";
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider)
      .mockRejectedValueOnce(
        Object.assign(new Error(sentence), { code: 'PROVIDER_QUOTA_EXCEEDED', status: 429 }),
      )
      .mockRejectedValueOnce(new Error('Failed to fetch'));
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const search = screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' });
    fireEvent.change(search, { target: { value: 'climb' } });

    expect((await screen.findByRole('alert')).textContent).toBe(sentence);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

    // A later search that fails another way gets Try again back.
    fireEvent.change(search, { target: { value: 'climbs' } });
    expect(await screen.findByText(/Couldn’t search SoundCloud right now/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('shows the Spotify allowlist sentence and keeps Try again in Music catalog search (RF-219)', async () => {
    const sentence =
      'Spotify has not allowlisted this account. Add it under User Management in the Spotify developer dashboard, then retry.';
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider)
      .mockRejectedValueOnce(
        Object.assign(new Error(sentence), { code: 'SPOTIFY_DEVELOPMENT_MODE', status: 403 }),
      )
      .mockResolvedValueOnce([]);
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' }), {
      target: { value: 'climb' },
    });

    expect((await screen.findByRole('alert')).textContent).toBe(sentence);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('No matches yet.')).toBeTruthy();
  });

  it.each<[string, string, number]>([
    ['a provider timeout', 'PROVIDER_TIMEOUT', 504],
    ['a provider 5xx', 'PROVIDER_ERROR', 502],
    ['a server error', 'INTERNAL', 500],
    ['a network failure', 'NETWORK_ERROR', 0],
  ])(
    'keeps the generic sentence and Try again in Music catalog search for %s (RF-219)',
    async (_label: string, code: string, status: number) => {
      vi.mocked(api.listClasses).mockResolvedValue(page([]));
      vi.mocked(api.listConnections).mockResolvedValue([]);
      vi.mocked(api.searchProvider).mockRejectedValueOnce(
        Object.assign(new Error('Upstream detail.'), { code, status }),
      );
      renderDashboard();

      fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' }), {
        target: { value: 'climb' },
      });

      expect((await screen.findByRole('alert')).textContent).toBe(
        'Couldn’t search SoundCloud right now. Try again.',
      );
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    },
  );

  it('shows a failed start-class without the quota treatment after a quota search error (RF-219)', async () => {
    const quota = "Spotify's usage limit for Ritmo is used up. Try again later.";
    const startFailure = 'Could not create the class.';
    let failCreate: (error: Error) => void = () => {};
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider)
      .mockResolvedValueOnce([
        {
          provider: 'soundcloud' as const,
          providerTrackId: 'tr-1',
          providerUri: 'https://soundcloud.com/ritmo/first',
          title: 'First result',
          artist: 'Artist',
          albumArtUrl: null,
          durationMs: 180000,
        },
      ])
      .mockRejectedValueOnce(
        Object.assign(new Error(quota), { code: 'PROVIDER_QUOTA_EXCEEDED', status: 429 }),
      );
    vi.mocked(api.createClass).mockReturnValue(
      new Promise((_resolve, reject) => {
        failCreate = reject;
      }),
    );
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const search = screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' });
    fireEvent.change(search, { target: { value: 'climb' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Select First result by Artist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(1));

    // While the class is being created, the next search hits the spent quota:
    // caution colour, no Try again.
    fireEvent.change(search, { target: { value: 'climbs' } });
    const quotaAlert = await screen.findByRole('alert');
    expect(quotaAlert.textContent).toBe(quota);
    expect(quotaAlert.className).toContain('text-state-caution');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

    // The create then fails: its own line, in the danger colour. It never touches the
    // search error (RF-249), so the quota sentence stays caution with no Try again, and
    // nothing offers to repeat a search for a failed start.
    await act(async () => {
      failCreate(new Error(startFailure));
    });
    const startAlert = await screen.findByText(startFailure);
    expect(startAlert.getAttribute('role')).toBe('alert');
    expect(startAlert.className).toContain('text-state-danger');
    expect(startAlert.className).not.toContain('text-state-caution');
    const stillQuota = screen.getByText(quota);
    expect(stillQuota.className).toContain('text-state-caution');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('keeps the results tray and offers no search Try again after a failed Start class (RF-249)', async () => {
    const results = ['tr-1', 'tr-2'].map((id, index) => ({
      provider: 'soundcloud' as const,
      providerTrackId: id,
      providerUri: `https://soundcloud.com/ritmo/${id}`,
      title: `Result ${index + 1}`,
      artist: 'Artist',
      albumArtUrl: null,
      durationMs: 180000,
    }));
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider).mockResolvedValue(results);
    // The first start fails at once; the retry stays pending, so the page can be read while
    // it runs, and then fails again (RF-249 line 38).
    const retryStart = deferred<Awaited<ReturnType<typeof api.createClass>>>();
    vi.mocked(api.createClass)
      .mockRejectedValueOnce(new Error('Could not create the class.'))
      .mockImplementationOnce(() => retryStart.promise);
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' }), {
      target: { value: 'climb' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Select Result 1 by Artist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));

    const failure = await screen.findByText('Could not create the class.');
    expect(failure.getAttribute('role')).toBe('alert');
    // The failure is not a search failure: no Try again, so nothing repeats the search or
    // clears the results the failed start came from.
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByText('Result 2')).toBeTruthy();
    expect(screen.getByText(/1 selected/)).toBeTruthy();
    expect(api.searchProvider).toHaveBeenCalledTimes(1);

    // The tray's Start class is the retry, and starting it clears the old failure.
    const retry = screen.getByRole('button', { name: 'Start class' }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(2));
    // While the retry runs, the old failure is gone, and the results stay.
    expect(screen.queryByText('Could not create the class.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Result 2')).toBeTruthy();
    await act(async () => {
      retryStart.reject(new Error('Could not create the class.'));
    });
    expect(await screen.findByText('Could not create the class.')).toBeTruthy();
    expect(api.searchProvider).toHaveBeenCalledTimes(1);

    // A new query is a new search: the old start failure goes.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' }), {
      target: { value: 'climbs' },
    });
    await waitFor(() => expect(screen.queryByText('Could not create the class.')).toBeNull());
  });

  it('shows a failed Start class inside the selection tray, above the retry (RF-249 line 34)', async () => {
    const results = ['tr-1', 'tr-2'].map((id, index) => ({
      provider: 'soundcloud' as const,
      providerTrackId: id,
      providerUri: `https://soundcloud.com/ritmo/${id}`,
      title: `Result ${index + 1}`,
      artist: 'Artist',
      albumArtUrl: null,
      durationMs: 180000,
    }));
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider).mockResolvedValue(results);
    vi.mocked(api.createClass).mockRejectedValueOnce(new Error('Could not create the class.'));
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' }), {
      target: { value: 'climb' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Select Result 1 by Artist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));

    // The failure sits in the sticky tray with Start class, not above the list where a
    // long result list can push it off-screen. It is the only alert on the page.
    const tray = await screen.findByRole('complementary', { name: 'Music selection' });
    const failure = await within(tray).findByRole('alert');
    expect(failure.textContent).toBe('Could not create the class.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    // Start class is the retry while the tray is up, so there is no second button for it.
    expect(within(tray).getByRole('button', { name: 'Start class' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start class again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('keeps a retry for a failed Start class once the tray is gone (RF-249 line 34)', async () => {
    const results = [
      {
        provider: 'soundcloud' as const,
        providerTrackId: 'tr-1',
        providerUri: 'https://soundcloud.com/ritmo/tr-1',
        title: 'Result 1',
        artist: 'Artist',
        albumArtUrl: null,
        durationMs: 180000,
      },
    ];
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    // The second search stays pending, so the results and the tray are gone while the
    // first start is still running.
    const nextSearch = deferred<Awaited<ReturnType<typeof api.searchProvider>>>();
    vi.mocked(api.searchProvider)
      .mockResolvedValueOnce(results)
      .mockImplementationOnce(() => nextSearch.promise);
    const firstStart = deferred<Awaited<ReturnType<typeof api.createClass>>>();
    const retryStart = deferred<Awaited<ReturnType<typeof api.createClass>>>();
    vi.mocked(api.createClass)
      .mockImplementationOnce(() => firstStart.promise)
      .mockImplementationOnce(() => retryStart.promise);
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const search = screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' });
    fireEvent.change(search, { target: { value: 'climb' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Select Result 1 by Artist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(1));
    fireEvent.change(search, { target: { value: 'climbs' } });
    await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('complementary', { name: 'Music selection' })).toBeNull();

    await act(async () => {
      firstStart.reject(new Error('Could not create the class.'));
    });
    // No tray to retry from, so the failure line carries its own retry.
    const failure = await screen.findByRole('alert');
    expect(failure.textContent).toBe('Could not create the class.');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    const again = screen.getByRole('button', { name: 'Start class again' }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);

    // Both clicks run before React commits the retry's busy state.
    act(() => {
      fireEvent.click(again);
      fireEvent.click(again);
    });
    // The retry starts once from the same selection and clears the old failure.
    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.createClass).mock.calls[1]?.[0]).toEqual(
      vi.mocked(api.createClass).mock.calls[0]?.[0],
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start class again' })).toBeNull();
    // A second failure shows the same line and the same retry.
    await act(async () => {
      retryStart.reject(new Error('Could not create the class.'));
    });
    expect((await screen.findByRole('alert')).textContent).toBe('Could not create the class.');
    expect(screen.getByRole('button', { name: 'Start class again' })).toBeTruthy();
  });

  /**
   * Music with one result selected and the first Start class failed after the results left,
   * so the tray is gone and the failure line carries its own Start class again button.
   */
  async function failMusicStartWithNoTray() {
    const results = [
      {
        provider: 'soundcloud' as const,
        providerTrackId: 'tr-1',
        providerUri: 'https://soundcloud.com/ritmo/tr-1',
        title: 'Result 1',
        artist: 'Artist',
        albumArtUrl: null,
        durationMs: 180000,
      },
    ];
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    const nextSearch = deferred<Awaited<ReturnType<typeof api.searchProvider>>>();
    vi.mocked(api.searchProvider)
      .mockResolvedValueOnce(results)
      .mockImplementationOnce(() => nextSearch.promise);
    const firstStart = deferred<Awaited<ReturnType<typeof api.createClass>>>();
    const retryStart = deferred<Awaited<ReturnType<typeof api.createClass>>>();
    vi.mocked(api.createClass)
      .mockImplementationOnce(() => firstStart.promise)
      .mockImplementationOnce(() => retryStart.promise);
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const search = screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' });
    fireEvent.change(search, { target: { value: 'climb' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Select Result 1 by Artist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(1));
    fireEvent.change(search, { target: { value: 'climbs' } });
    await waitFor(() => expect(api.searchProvider).toHaveBeenCalledTimes(2));
    await act(async () => {
      firstStart.reject(new Error('Could not create the class.'));
    });
    return { search, retryStart };
  }

  it('moves keyboard focus to the searchbox when Start class again is pressed, and keeps it there after a second failure (RF-249 lines 72, 82)', async () => {
    const { search, retryStart } = await failMusicStartWithNoTray();

    // A keyboard user is on the retry when they press it.
    const again = await screen.findByRole('button', { name: 'Start class again' });
    again.focus();
    expect(document.activeElement).toBe(again);
    act(() => {
      fireEvent.click(again);
    });
    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(2));
    // The button is gone while the retry runs; focus is on the searchbox, not the page.
    expect(screen.queryByRole('button', { name: 'Start class again' })).toBeNull();
    expect(document.activeElement).toBe(search);
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => {
      retryStart.reject(new Error('Could not create the class.'));
    });
    // The button comes back after the second failure; focus stays on the searchbox.
    expect(await screen.findByRole('button', { name: 'Start class again' })).toBeTruthy();
    expect(document.activeElement).toBe(search);
  });

  it('leaves focus alone when Start class again is tapped without ever focusing it (RF-249 line 81)', async () => {
    const { search, retryStart } = await failMusicStartWithNoTray();

    // A touch tap does not focus the button, so focus is on the page, not on the retry.
    const again = await screen.findByRole('button', { name: 'Start class again' });
    expect(document.activeElement).not.toBe(again);
    expect(document.activeElement).toBe(document.body);
    act(() => {
      fireEvent.click(again);
    });
    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(2));
    // The retry started, and focus did not jump to the searchbox.
    expect(screen.queryByRole('button', { name: 'Start class again' })).toBeNull();
    expect(document.activeElement).not.toBe(search);
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      retryStart.reject(new Error('Could not create the class.'));
    });
    expect(await screen.findByRole('button', { name: 'Start class again' })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it('starts one class from Music after two same-turn clicks and imports in instructor order (RF-273)', async () => {
    const results = [
      {
        provider: 'soundcloud' as const,
        providerTrackId: 'tr-1',
        providerUri: 'https://soundcloud.com/ritmo/first',
        title: 'First result',
        artist: 'Artist',
        albumArtUrl: null,
        durationMs: 180000,
      },
      {
        provider: 'soundcloud' as const,
        providerTrackId: 'tr-2',
        providerUri: 'https://soundcloud.com/ritmo/second',
        title: 'Second result',
        artist: 'Artist',
        albumArtUrl: null,
        durationMs: 210000,
      },
    ];
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider).mockResolvedValue(results);
    vi.mocked(api.createClass).mockResolvedValue(
      makeClass('New music class') as Awaited<ReturnType<typeof api.createClass>>,
    );
    vi.mocked(api.importTrack).mockImplementation(
      async (_provider: Provider, providerTrackId: string) => {
        return { id: `imported-${providerTrackId}` } as Awaited<ReturnType<typeof api.importTrack>>;
      },
    );
    vi.mocked(api.addTrack).mockResolvedValue({} as ClassTrack);
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' }), {
      target: { value: 'climb' },
    });

    expect(await screen.findByText('First result')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Select Second result by Artist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select First result by Artist' }));
    expect(screen.getByText(/2 selected/).textContent).toContain('2 selected');
    const start = screen.getByRole('button', { name: 'Start class' });
    await act(async () => {
      fireEvent.click(start);
      fireEvent.click(start);
    });

    expect(api.createClass).toHaveBeenCalledTimes(1);
    expect(api.importClassTracks).toHaveBeenCalledTimes(1);
    expect(api.createClass).toHaveBeenCalledWith({
      title: 'New music class',
      template: 'cycle',
    });
    expect(
      vi.mocked(api.importTrack).mock.calls.map((call: [Provider, string]) => call[1]),
    ).toEqual(['tr-2', 'tr-1']);
    expect(screen.getByRole('button', { name: 'Classes' }).getAttribute('aria-current')).toBe(
      'page',
    );
  });

  it('shows connected Spotify saved playlists in Music and opens the browser dialog', async () => {
    const playlist = {
      provider: 'spotify' as const,
      playlistId: 'pl-1',
      name: 'Warmup Ride',
      ownerName: 'Steven',
      trackCount: 24,
      coverImageUrl: 'https://i.scdn.co/image/pl-1.jpg',
    };
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      playlist,
      {
        provider: 'spotify',
        playlistId: 'pl-2',
        name: 'Cooldown Flow',
        ownerName: 'Steven',
        trackCount: 18,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'track-1',
        title: 'Climb Track',
        artist: 'DJ Test',
        durationMs: 180000,
        albumArtUrl: null,
        providerUri: 'spotify:track:track-1',
      },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await openSavedPlaylist('Spotify', 'Warmup Ride');
    const playlistDialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
    expect(within(playlistDialog).getByRole('heading', { name: 'Warmup Ride' })).toBeTruthy();
    expect(screen.getByText('Climb Track')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start class from Warmup Ride' })).toBeTruthy();
  });

  // Apple Music's library-playlist attributes carry no count, so trackCount arrives
  // null. Reporting that as "0 tracks" told instructors a populated playlist was
  // empty (F-05). The count is omitted instead — never asserted as zero.
  it('omits the playlist track count when the provider does not report one', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-unknown',
        name: 'Count Unknown',
        ownerName: 'Steven',
        trackCount: null,
        coverImageUrl: null,
      },
      {
        provider: 'spotify',
        playlistId: 'pl-known',
        name: 'Count Known',
        ownerName: 'Steven',
        trackCount: 1,
        coverImageUrl: null,
      },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');

    // No count claimed for the unknown one, and nothing anywhere reads "0 tracks".
    expect(await screen.findByText('Steven')).toBeTruthy();
    expect(screen.queryByText(/0 tracks/)).toBeNull();
    // A known count still renders, and singular stays singular.
    expect(screen.getByText('Steven · 1 track')).toBeTruthy();
    // The row type is not repeated on every row (RF-142).
    expect(screen.queryByText(/^Playlist ·/)).toBeNull();
  });

  it('shows connected Spotify liked tracks in Music and opens the likes browser', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikes).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'tr-1',
        providerUri: 'spotify:track:tr-1',
        title: 'Levels',
        artist: 'Avicii',
        albumArtUrl: 'https://i.scdn.co/image/tr-1.jpg',
        durationMs: 200000,
      },
      {
        provider: 'spotify',
        providerTrackId: 'tr-2',
        providerUri: null,
        title: 'Wake Me Up',
        artist: 'Avicii',
        albumArtUrl: null,
        durationMs: 240000,
      },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    expect(await screen.findByText('Levels')).toBeTruthy();
    expect(screen.getByText('Avicii · 3:20')).toBeTruthy();
    expect(screen.queryByText(/^Song ·/)).toBeNull();

    // Pick mode (RF-151): every row is a checkbox, and the old button is gone.
    expect(screen.queryByRole('button', { name: 'Create class from liked songs' })).toBeNull();
    const list = screen.getByRole('list', { name: 'Liked songs' });
    expect(within(list).getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.getByText('Tick up to 15 songs to create a class.')).toBeTruthy();
  });

  it('previews a liked song inside the tap, and a song hidden by search does not restart (RF-172)', async () => {
    songRowPreview.mounts.length = 0;
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikes).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'tr-1',
        providerUri: null,
        title: 'Levels',
        artist: 'Avicii',
        albumArtUrl: null,
        durationMs: 200000,
      },
      {
        provider: 'spotify',
        providerTrackId: 'tr-2',
        providerUri: null,
        title: 'Wake Me Up',
        artist: 'Avicii',
        albumArtUrl: null,
        durationMs: 240000,
      },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    const preview = await screen.findByRole('button', { name: 'Preview Levels' });
    // Let the Songs view finish loading the player chunk, then tap: the player
    // mounts in the same commit as the tap, with no "Starting preview…" step.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(preview);
    expect(screen.getByText('player for Levels')).toBeTruthy();
    expect(screen.queryByText('Starting preview…')).toBeNull();
    expect(songRowPreview.mounts).toEqual(['Levels']);
    expect(screen.getByRole('checkbox', { name: /Levels/ })).toHaveProperty('checked', false);

    // A search that hides the row closes its preview; clearing it does not replay.
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    fireEvent.change(search, { target: { value: 'Wake' } });
    await waitFor(() => expect(screen.queryByText('Levels')).toBeNull());
    expect(screen.queryByText('player for Levels')).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    expect(await screen.findByRole('button', { name: 'Preview Levels' })).toBeTruthy();
    expect(screen.queryByText('player for Levels')).toBeNull();
    expect(songRowPreview.mounts).toEqual(['Levels']);
  });

  describe('playlist dialog recovery (RF-74)', () => {
    it.each<[string, string, string, number]>([
      [
        'a playlist the account cannot read',
        'Spotify only lets Ritmo read playlists you own or collaborate on.',
        'PROVIDER_FORBIDDEN',
        403,
      ],
      [
        'a spent provider quota',
        "Spotify's usage limit for Ritmo is used up. Try again later.",
        'PROVIDER_QUOTA_EXCEEDED',
        429,
      ],
    ])(
      'offers no Try again for %s in the playlist dialog (RF-74)',
      async (_label: string, message: string, code: string, status: number) => {
        const playlist = {
          provider: 'spotify' as const,
          playlistId: 'pl-no-retry',
          name: 'No Retry',
          ownerName: 'Someone',
          trackCount: 3,
          coverImageUrl: null,
        };
        vi.mocked(api.listClasses).mockResolvedValue(page([]));
        vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
        vi.mocked(api.listPlaylists).mockResolvedValue([playlist]);
        vi.mocked(api.listPlaylistTracks).mockRejectedValue(
          new api.ApiError(message, code, status),
        );

        renderDashboard();
        fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
        await openSavedPlaylist('Spotify', 'No Retry');

        const dialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
        expect(await within(dialog).findByText(message)).toBeTruthy();
        expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Manage connections' })).toBeNull();
        expect(within(dialog).getByRole('button', { name: 'Back to playlists' })).toBeTruthy();
        expect(api.listPlaylistTracks).toHaveBeenCalledTimes(1);
      },
    );

    it.each<[string, string]>([
      ['REAUTH_REQUIRED', 'Reconnect your Spotify account.'],
      ['NOT_CONNECTED', 'Connect your Spotify account first.'],
    ])(
      'offers Manage connections for %s in the playlist dialog (RF-74)',
      async (code: string, message: string) => {
        const playlist = {
          provider: 'spotify' as const,
          playlistId: 'pl-reauth',
          name: 'Needs Reconnect',
          ownerName: 'Steven',
          trackCount: 3,
          coverImageUrl: null,
        };
        vi.mocked(api.listClasses).mockResolvedValue(page([]));
        vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
        vi.mocked(api.listPlaylists).mockResolvedValue([playlist]);
        vi.mocked(api.listPlaylistTracks).mockRejectedValue(new api.ApiError(message, code, 409));

        renderDashboard();
        fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
        await openSavedPlaylist('Spotify', 'Needs Reconnect');

        const dialog = await screen.findByRole('dialog', { name: 'Browse Spotify playlists' });
        const alert = await within(dialog).findByRole('alert');
        expect(within(alert).getByText(message)).toBeTruthy();
        expect(within(alert).queryByText('Session expired')).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Manage connections' }));
        expect(await screen.findByRole('dialog', { name: 'Music connections' })).toBeTruthy();
        expect(screen.queryByRole('dialog', { name: 'Browse Spotify playlists' })).toBeNull();
      },
    );
  });

  it('does not create a class when the provider collection fetch fails', async () => {
    const playlist = {
      provider: 'spotify' as const,
      playlistId: 'pl-fetch-fail',
      name: 'Fetch First',
      ownerName: 'Steven',
      trackCount: 1,
      coverImageUrl: null,
    };
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([playlist]);
    vi.mocked(api.listPlaylistTracks)
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce([
        {
          provider: 'spotify',
          providerTrackId: 'track-1',
          providerUri: null,
          title: 'Recovered Track',
          artist: 'DJ Test',
          durationMs: 180000,
          albumArtUrl: null,
        },
      ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await openSavedPlaylist('Spotify', 'Fetch First');

    expect(await screen.findByText('provider unavailable')).toBeTruthy();
    const start = screen.getByRole('button', {
      name: 'Start class from Fetch First',
    }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(api.createClass).not.toHaveBeenCalled();
    expect(api.listPlaylistTracks).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('No tracks found in this playlist.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Recovered Track')).toBeTruthy();
    expect(api.createClass).not.toHaveBeenCalled();
    expect(api.listPlaylistTracks).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Music' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
  });

  it('disables class creation when a saved playlist contains no tracks', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-empty',
        name: 'Empty Ride',
        ownerName: 'Steven',
        trackCount: 0,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await openSavedPlaylist('Spotify', 'Empty Ride');

    expect(await screen.findByText('No tracks found in this playlist.')).toBeTruthy();
    const createButton = screen.getByRole('button', {
      name: 'Start class from Empty Ride',
    }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(true);
    expect(api.createClass).not.toHaveBeenCalled();
  });

  it('imports the playlist tracks already on screen without refetching', async () => {
    const playlist = {
      provider: 'spotify' as const,
      playlistId: 'pl-emptied',
      name: 'Emptied Ride',
      ownerName: 'Steven',
      trackCount: 1,
      coverImageUrl: null,
    };
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([playlist]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValueOnce([
      {
        provider: 'spotify',
        providerTrackId: 'track-1',
        providerUri: null,
        title: 'Track One',
        artist: 'Artist',
        durationMs: 180000,
        albumArtUrl: null,
      },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await openSavedPlaylist('Spotify', 'Emptied Ride');
    await screen.findByText('Track One');
    fireEvent.click(screen.getByRole('button', { name: 'Start class from Emptied Ride' }));

    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(1));
    expect(api.listPlaylistTracks).toHaveBeenCalledTimes(1);
  });

  it('navigates to the class builder after creating a class from a saved playlist', async () => {
    const playlist = {
      provider: 'spotify' as const,
      playlistId: 'pl-warmup',
      name: 'Warmup Ride',
      ownerName: 'Steven',
      trackCount: 1,
      coverImageUrl: null,
    };
    const created = makeClass('Warmup Ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([playlist]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'track-1',
        providerUri: 'spotify:track:track-1',
        title: 'Climb Track',
        artist: 'DJ Test',
        durationMs: 180000,
        albumArtUrl: null,
      },
    ]);
    vi.mocked(api.createClass).mockResolvedValue(
      created as Awaited<ReturnType<typeof api.createClass>>,
    );
    vi.mocked(api.importTrack).mockResolvedValue({ id: 'imported-track' } as Awaited<
      ReturnType<typeof api.importTrack>
    >);
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    expect(screen.getByRole('button', { name: 'Music' }).getAttribute('aria-current')).toBe('page');
    await openSavedPlaylist('Spotify', 'Warmup Ride');
    fireEvent.click(await screen.findByRole('button', { name: 'Start class from Warmup Ride' }));

    const header = await screen.findByRole('region', { name: 'Class builder' });
    expect(within(header).getByRole('heading', { name: 'Warmup Ride' })).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Back to Classes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Classes' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(screen.getByRole('button', { name: 'Music' }).getAttribute('aria-current')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Browse Spotify playlists' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Your library' })).toBeNull();
    expect(document.title).toBe('Warmup Ride - Ritmo Studio');
    expect(api.createClass).toHaveBeenCalledTimes(1);
    expect(api.createClass).toHaveBeenCalledWith({ title: 'Warmup Ride', template: 'cycle' });
  });

  describe('playlist class creation (RF-304)', () => {
    const tracks = Array.from({ length: 17 }, (_, index) => ({
      provider: 'spotify' as const,
      providerTrackId: index === 16 ? 'track-0' : `track-${index}`,
      providerUri: null,
      title: index === 0 || index === 16 ? 'Repeat' : `Song ${index + 1}`,
      artist: 'Fixture',
      durationMs: 180_000,
      albumArtUrl: null,
    }));

    async function openPlaylist(name = 'Long ride') {
      vi.mocked(api.listClasses).mockResolvedValue(page([]));
      vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
      vi.mocked(api.listPlaylists).mockResolvedValue(
        [
          { playlistId: 'long', name: 'Long ride', trackCount: 17 },
          { playlistId: 'other', name: 'Other ride', trackCount: 17 },
          { playlistId: 'short', name: 'Short ride', trackCount: 1 },
        ].map((row) => ({
          ...row,
          provider: 'spotify',
          ownerName: 'Fixture',
          coverImageUrl: null,
        })),
      );
      vi.mocked(api.listPlaylistTracks).mockImplementation(
        async (_provider: Provider, id: string) => (id === 'short' ? tracks.slice(0, 1) : tracks),
      );
      vi.mocked(api.importTrack).mockImplementation(
        async (_provider: Provider, id: string) =>
          ({ id }) as Awaited<ReturnType<typeof api.importTrack>>,
      );
      vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
      renderDashboard();
      fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
      await openSavedPlaylist('Spotify', name);
    }

    function openPicker(name = 'Long ride') {
      fireEvent.click(screen.getByRole('button', { name: `Start class from ${name}` }));
      return within(screen.getByRole('dialog', { name: 'Choose songs' }));
    }

    function rapidClick(button: HTMLElement) {
      act(() => {
        button.click();
        button.click();
      });
    }

    it('restores repeated occurrences and imports the exact ordered selection after rejection', async () => {
      const pending = deferred<Awaited<ReturnType<typeof api.createClass>>>();
      const created = makeClass('Long ride');
      vi.mocked(api.createClass).mockReturnValueOnce(pending.promise).mockResolvedValue(created);
      await openPlaylist();

      const picker = openPicker();
      const boxes = picker.getAllByRole('checkbox');
      for (const box of boxes.slice(1, 15)) fireEvent.click(box);
      fireEvent.click(boxes[16]!);
      fireEvent.click(boxes[15]!);
      const confirm = picker.getByRole('button', { name: 'Create class from 3 songs' });
      rapidClick(confirm);
      expect(api.createClass).toHaveBeenCalledTimes(1);
      await act(async () => pending.reject(new Error('Rejected create')));
      expect(screen.getByRole('alert').textContent).toContain('Rejected create');
      expect(api.importClassTracks).not.toHaveBeenCalled();

      const restored = openPicker();
      expect(
        restored
          .getAllByRole('checkbox', { checked: true })
          .map((box) => box.getAttribute('aria-label')),
      ).toEqual(['1. Repeat', '16. Song 16', '17. Repeat']);
      fireEvent.click(restored.getByRole('button', { name: 'Create class from 3 songs' }));

      const builder = await screen.findByRole('region', { name: 'Class builder' });
      expect(within(builder).getByRole('heading', { name: 'Long ride' })).toBeTruthy();
      expect(api.createClass).toHaveBeenCalledTimes(2);
      expect(api.listPlaylistTracks).toHaveBeenCalledTimes(1);
      expect(api.importClassTracks).toHaveBeenCalledTimes(1);
      const [classId, body]: Parameters<typeof api.importClassTracks> = vi.mocked(
        api.importClassTracks,
      ).mock.calls[0]!;
      expect(classId).toBe(created.id);
      expect(
        body.orderedIds.map(
          (id) => body.placements.find((placement) => placement.id === id)?.trackId,
        ),
      ).toEqual(['track-0', 'track-15', 'track-0']);
      expect(new Set(body.orderedIds).size).toBe(3);
    });

    it.each(['cancel', 'switch playlists'] as const)(
      'clears a rejected selection when you %s',
      async (action: 'cancel' | 'switch playlists') => {
        vi.mocked(api.createClass).mockRejectedValueOnce(new Error('Rejected create'));
        await openPlaylist();
        const picker = openPicker();
        fireEvent.click(picker.getByRole('checkbox', { name: '1. Repeat' }));
        fireEvent.click(picker.getByRole('checkbox', { name: '17. Repeat' }));
        fireEvent.click(picker.getByRole('button', { name: 'Create class from 15 songs' }));
        await screen.findByText('Rejected create');

        if (action === 'cancel') {
          fireEvent.click(openPicker().getByRole('button', { name: 'Cancel' }));
        } else {
          fireEvent.click(screen.getByRole('button', { name: 'Back to playlists' }));
          const browser = () =>
            within(screen.getByRole('dialog', { name: 'Browse Spotify playlists' }));
          fireEvent.click(browser().getByRole('button', { name: 'Open Other ride' }));
          await browser().findByText('Song 2');
          const other = openPicker('Other ride');
          expect(other.queryByRole('checkbox', { name: '17. Repeat', checked: true })).toBeNull();
          fireEvent.click(other.getByRole('button', { name: 'Cancel' }));
          fireEvent.click(browser().getByRole('button', { name: 'Back to playlists' }));
          fireEvent.click(browser().getByRole('button', { name: 'Open Long ride' }));
          await browser().findByText('Song 2');
        }

        const fresh = openPicker();
        expect(fresh.getByRole('checkbox', { name: '1. Repeat', checked: true })).toBeTruthy();
        expect(fresh.getByRole('checkbox', { name: '17. Repeat', checked: false })).toBeTruthy();
        expect(fresh.getAllByRole('checkbox', { checked: true })).toHaveLength(15);
        expect(api.createClass).toHaveBeenCalledTimes(1);
      },
    );

    it('submits direct Start once and leaves Music open if the instructor closes the browser', async () => {
      const pending = deferred<Awaited<ReturnType<typeof api.createClass>>>();
      vi.mocked(api.createClass).mockReturnValueOnce(pending.promise);
      await openPlaylist('Short ride');

      rapidClick(screen.getByRole('button', { name: 'Start class from Short ride' }));
      expect(api.createClass).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Close playlist browser' }));
      await act(async () => pending.resolve(makeClass('Short ride')));

      expect(await screen.findByText('Class created: Short ride')).toBeTruthy();
      expect(api.importClassTracks).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Music' }).getAttribute('aria-current')).toBe(
        'page',
      );
      expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
    });
  });

  describe('RF-316 Music import counts', () => {
    async function createFromLikes(total: number, failures: number) {
      const tracks = Array.from({ length: total }, (_, index) => ({
        provider: 'spotify' as const,
        providerTrackId: `tr-${index}`,
        providerUri: null,
        title: `Song ${index}`,
        artist: 'Artist',
        albumArtUrl: null,
        durationMs: 180000,
      }));
      const created = makeClass('Spotify likes') as Awaited<ReturnType<typeof api.createClass>>;
      vi.mocked(api.listClasses).mockResolvedValue(page([]));
      vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
      vi.mocked(api.listLikes).mockResolvedValue(tracks);
      vi.mocked(api.createClass).mockResolvedValue(created);
      vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
        if (failures > 0) {
          failures--;
          throw new Error('temporary failure');
        }
        return { id: `imported-${id}` } as Awaited<ReturnType<typeof api.importTrack>>;
      });
      vi.mocked(api.listClassTracks).mockResolvedValue([]);
      vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

      renderDashboard();
      fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
      const sheet = await pickLikedSongs();
      fireEvent.click(within(sheet).getByRole('button', { name: 'Create class' }));
    }

    for (const [total, failures, message] of [
      [1, 0, '1 track imported into Spotify likes.'],
      [1, 1, '0 of 1 track imported into Spotify likes. 1 still needs attention.'],
      [3, 2, '1 of 3 tracks imported into Spotify likes. 2 still need attention.'],
    ] as const) {
      it(`reports ${message}`, async () => {
        await createFromLikes(total, failures);
        expect(await screen.findByText(message)).toBeTruthy();
        if (failures)
          expect(screen.getByRole('button', { name: `Retry ${failures} failed` })).toBeTruthy();
      });
    }

    it('reports partial imports and retries failures against the same class', async () => {
      await createFromLikes(2, 1);
      const retry = await screen.findByRole('button', { name: 'Retry 1 failed' });
      expect(
        screen.getByText('1 of 2 tracks imported into Spotify likes. 1 still needs attention.'),
      ).toBeTruthy();
      expect(api.createClass).toHaveBeenCalledTimes(1);
      fireEvent.click(retry);
      expect(await screen.findByText('All 2 tracks imported into Spotify likes.')).toBeTruthy();
      expect(api.createClass).toHaveBeenCalledTimes(1);
      expect(api.importClassTracks).toHaveBeenCalledTimes(2);
    });

    it('counts removed Music placements separately through repeated partial failure', async () => {
      await createFromLikes(3, 2);
      const retry = await screen.findByRole('button', { name: 'Retry 2 failed' });
      const removed = vi.mocked(api.importClassTracks).mock.calls[0]![1].placements[0]!.id;
      vi.mocked(api.listClassTracks).mockResolvedValue([]);
      vi.mocked(api.importTrack).mockRejectedValueOnce(new Error('still offline'));
      fireEvent.click(retry);
      await screen.findByText(
        '1 of 3 tracks in Spotify likes. 1 removed. 1 still needs attention.',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Retry 1 failed' }));
      await screen.findByText('2 of 3 tracks in Spotify likes. 1 removed.');
      expect(screen.queryByRole('button', { name: /Retry .* failed/ })).toBeNull();
      expect(api.createClass).toHaveBeenCalledTimes(1);
      const writes: Parameters<typeof api.importClassTracks>[] = vi
        .mocked(api.importClassTracks)
        .mock.calls.slice(1);
      expect(writes.map(([, body]) => body.placements.length)).toEqual([1, 1]);
      expect(writes.flatMap(([, body]) => body.placements.map((p) => p.id))).not.toContain(removed);
    });

    it('rechecks membership after a lost receipt and failed read without rewriting deleted songs', async () => {
      const server = vi.mocked(api.importClassTracks).getMockImplementation()!;
      let receipt: ClassTrack[] = [];
      vi.mocked(api.importClassTracks)
        .mockImplementationOnce(
          async (id: string, body: Parameters<typeof api.importClassTracks>[1]) => {
            receipt = await server(id, body);
            throw new TypeError('response lost');
          },
        )
        .mockImplementationOnce(async () => {
          vi.mocked(api.listClassTracks)
            .mockResolvedValue([])
            .mockRejectedValueOnce(new Error('offline'));
          return receipt;
        });
      await createFromLikes(2, 1);
      const confirm = await screen.findByRole('button', { name: 'Confirm previous import' });
      fireEvent.click(confirm);
      await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(2));
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm previous import' }));
      await screen.findByText(
        '0 of 2 tracks in Spotify likes. 1 removed. 1 still needs attention.',
      );
      expect(api.importClassTracks).toHaveBeenCalledTimes(2);
      expect(vi.mocked(api.importClassTracks).mock.calls[1]).toEqual(
        vi.mocked(api.importClassTracks).mock.calls[0],
      );
      fireEvent.click(screen.getByRole('button', { name: 'Retry 1 failed' }));
      await screen.findByText('1 of 2 tracks in Spotify likes. 1 removed.');
      const placements = vi.mocked(api.importClassTracks).mock.calls[2]![1].placements;
      expect(placements).toHaveLength(1);
      expect(placements[0]!.id).not.toBe(receipt[0]!.id);
    });

    it('hides stale counts when an ordinary Music retry cannot read the class', async () => {
      await createFromLikes(2, 1);
      const retry = await screen.findByRole('button', { name: 'Retry 1 failed' });
      vi.mocked(api.listClassTracks)
        .mockResolvedValue([])
        .mockRejectedValueOnce(new Error('offline'));
      fireEvent.click(retry);
      const confirm = await screen.findByRole('button', { name: 'Confirm previous import' });
      expect(screen.queryByText(/1 of 2 tracks imported/)).toBeNull();
      expect(screen.getByText(/The import into Spotify likes is unconfirmed/)).toBeTruthy();
      fireEvent.click(confirm);
      await screen.findByText(
        '0 of 2 tracks in Spotify likes. 1 removed. 1 still needs attention.',
      );
      expect(api.importClassTracks).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Retry 1 failed' }));
      await screen.findByText('1 of 2 tracks in Spotify likes. 1 removed.');
    });

    it('adds the remaining song at the end after a reorder, without asking', async () => {
      await createFromLikes(5, 1);
      const retry = await screen.findByRole('button', { name: 'Retry 1 failed' });
      const [classId] = vi.mocked(api.importClassTracks).mock.calls[0]!;
      const reordered = (await api.listClassTracks(classId))
        .slice(1)
        .reverse()
        .map((row, position) => ({ ...row, position }));
      vi.mocked(api.listClassTracks).mockResolvedValue(reordered);
      fireEvent.click(retry);
      await screen.findByText('4 of 5 tracks in Spotify likes. 1 removed.');
      expect(screen.queryByText(/order changed/)).toBeNull();
      const body = vi.mocked(api.importClassTracks).mock.calls[1]![1];
      expect(body.placements).toHaveLength(1);
      expect(body.orderedIds).toEqual([...reordered.map((row) => row.id), body.placements[0]!.id]);
    });

    const staleSnapshot = () =>
      new api.ApiError(
        'The class changed during import. Retry to use its current order.',
        'CONFLICT',
        409,
      );

    it('reads again and retries once when the class changed after its last read', async () => {
      await createFromLikes(2, 1);
      const retry = await screen.findByRole('button', { name: 'Retry 1 failed' });
      vi.mocked(api.importClassTracks).mockImplementationOnce(async () => {
        vi.mocked(api.listClassTracks).mockResolvedValue([]);
        throw staleSnapshot();
      });
      fireEvent.click(retry);
      await screen.findByText('1 of 2 tracks in Spotify likes. 1 removed.');
      expect(api.importClassTracks).toHaveBeenCalledTimes(3);
      expect(
        vi
          .mocked(api.importClassTracks)
          .mock.calls[2]![1].placements.map((p: { id: string }) => p.id),
      ).toEqual(
        vi
          .mocked(api.importClassTracks)
          .mock.calls[1]![1].placements.map((p: { id: string }) => p.id),
      );
    });

    it('stops with true counts and a Retry when the class keeps changing', async () => {
      await createFromLikes(2, 1);
      const retry = await screen.findByRole('button', { name: 'Retry 1 failed' });
      vi.mocked(api.importClassTracks)
        .mockImplementationOnce(async () => {
          throw staleSnapshot();
        })
        .mockImplementationOnce(async () => {
          vi.mocked(api.listClassTracks).mockResolvedValue([]);
          throw staleSnapshot();
        });
      fireEvent.click(retry);
      await screen.findByText(
        '0 of 2 tracks in Spotify likes. 1 removed. 1 still needs attention.',
      );
      expect(api.importClassTracks).toHaveBeenCalledTimes(3);
      expect(screen.getByRole('button', { name: 'Retry 1 failed' })).toBeTruthy();
    });
  });

  it('ignores a previous account’s delayed class creation from a Music playlist', async () => {
    const current = makeClass('Current ride', 'owner', 'another');
    const creation = deferred<Awaited<ReturnType<typeof api.createClass>>>();
    const loading = deferred<ClassListPage>();
    vi.mocked(api.listClasses)
      .mockResolvedValueOnce(page([]))
      .mockReturnValueOnce(loading.promise)
      .mockResolvedValue(page([current]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'late',
        providerUri: null,
        name: 'Late playlist',
        ownerName: null,
        trackCount: 1,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'song',
        providerUri: null,
        title: 'Track',
        artist: 'Instructor',
        durationMs: 180_000,
        albumArtUrl: null,
      },
    ]);
    vi.mocked(api.createClass).mockReturnValueOnce(creation.promise);
    vi.mocked(api.importTrack).mockResolvedValue({ id: 'imported' } as Awaited<
      ReturnType<typeof api.importTrack>
    >);
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

    const view = renderDashboard();
    fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    await openSavedPlaylist('Spotify', 'Late playlist');
    fireEvent.click(await screen.findByRole('button', { name: 'Start class from Late playlist' }));
    await waitFor(() => expect(api.createClass).toHaveBeenCalledTimes(1));
    view.rerender(<Dashboard userId="another" userName="Other" />);
    await waitFor(() => expect(api.listClasses).toHaveBeenCalledTimes(2));

    await act(async () => creation.resolve(makeClass('Late playlist')));
    await act(async () => loading.resolve(page([current])));

    expect(api.listClasses).toHaveBeenCalledTimes(2);
    expect(api.importTrack).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    expect(screen.getByRole('button', { name: classRowName('Current ride') })).toBeTruthy();
  });

  it('describes a response-lost Music playlist import as unconfirmed and confirms its exact operation', async () => {
    const tracks = ['One', 'Two'].map((title) => ({
      provider: 'apple_music' as const,
      providerTrackId: title,
      providerUri: null,
      title,
      artist: 'QA',
      albumArtUrl: null,
      durationMs: 180000,
    }));
    const created = makeClass('Unconfirmed draft') as Awaited<ReturnType<typeof api.createClass>>;
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'apple_music',
        playlistId: 'local-retry',
        providerUri: null,
        name: 'Unconfirmed draft',
        ownerName: 'QA',
        trackCount: 2,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue(tracks);
    vi.mocked(api.createClass).mockResolvedValue(created);
    vi.mocked(api.importTrack).mockImplementation(
      async (_provider: Provider, id: string) =>
        ({ id: `imported-${id}` }) as Awaited<ReturnType<typeof api.importTrack>>,
    );
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    const server = vi.mocked(api.importClassTracks).getMockImplementation()!;
    let receipt: ClassTrack[] = [];
    vi.mocked(api.importClassTracks)
      .mockImplementationOnce(
        async (classId: string, body: Parameters<typeof api.importClassTracks>[1]) => {
          receipt = await server(classId, body);
          throw new TypeError('response lost');
        },
      )
      .mockImplementationOnce(async () => receipt);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await openSavedPlaylist('Apple Music', 'Unconfirmed draft');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Start class from Unconfirmed draft' }),
    );
    const confirmation = await screen.findByRole('button', { name: 'Confirm previous import' });
    // The message confirms first, and offers different songs only after that (RF-308).
    expect(screen.queryByRole('button', { name: 'Choose different songs' })).toBeNull();
    expect(screen.getByText(/The import into Unconfirmed draft is unconfirmed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry.*failed/ })).toBeNull();
    const original = structuredClone(vi.mocked(api.importClassTracks).mock.calls[0]![1]);
    fireEvent.click(confirmation);
    await screen.findByText('All 2 tracks imported into Unconfirmed draft.');
    expect(vi.mocked(api.importClassTracks).mock.calls[1]![1]).toEqual(original);
    expect(api.importTrack).toHaveBeenCalledTimes(2);
    expect(api.createClass).toHaveBeenCalledTimes(1);
  });

  describe('choosing different songs from the import message (RF-308)', () => {
    const tracks = ['One', 'Two', 'Three'].map((title) => ({
      provider: 'apple_music' as const,
      providerTrackId: title,
      providerUri: null,
      title,
      artist: 'QA',
      albumArtUrl: null,
      durationMs: 180000,
    }));
    const failing = new Set<string>();
    const saved = async () =>
      (await api.listClassTracks(vi.mocked(api.importClassTracks).mock.calls[0]![0])).map((row) =>
        row.trackId.slice('imported-'.length),
      );

    async function startWithOneFailed() {
      const created = makeClass('Ride') as Awaited<ReturnType<typeof api.createClass>>;
      vi.mocked(api.listClasses).mockResolvedValue(page([]));
      vi.mocked(api.listConnections).mockResolvedValue([
        { ...spotifyConnection(), provider: 'apple_music' },
      ]);
      vi.mocked(api.listPlaylists).mockResolvedValue([
        {
          provider: 'apple_music',
          playlistId: 'ride',
          providerUri: null,
          name: 'Ride',
          ownerName: 'QA',
          trackCount: 3,
          coverImageUrl: null,
        },
      ]);
      vi.mocked(api.listPlaylistTracks).mockResolvedValue(tracks);
      vi.mocked(api.createClass).mockResolvedValue(created);
      failing.clear();
      failing.add('Two');
      vi.mocked(api.importTrack).mockImplementation(async (_provider: Provider, id: string) => {
        if (failing.has(id)) throw new Error('temporary failure');
        return { id: `imported-${id}` } as Awaited<ReturnType<typeof api.importTrack>>;
      });
      vi.mocked(api.listClassTracks).mockResolvedValue([]);
      vi.mocked(api.getRunPayload).mockImplementation(async (id: string) => {
        const rows = await api.listClassTracks(id);
        return {
          class: created,
          tracks: rows.map((row) => ({
            classTrackId: row.id,
            track: { id: row.trackId },
            providerRefs: [
              { provider: 'apple_music', providerTrackId: row.trackId.slice('imported-'.length) },
            ],
          })),
        } as unknown as Awaited<ReturnType<typeof api.getRunPayload>>;
      });
      renderDashboard();
      fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
      await openSavedPlaylist('Apple Music', 'Ride');
      fireEvent.click(await screen.findByRole('button', { name: 'Start class from Ride' }));
      await screen.findByText('2 of 3 tracks imported into Ride. 1 still needs attention.');
      // Stay out of the Builder, whose own controls these tests don't need.
      fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    }
    const chooseSongs = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Choose different songs' }));
      return within(await screen.findByRole('dialog', { name: 'Choose songs' }));
    };

    it('replaces the failed song, and the message follows the new import', async () => {
      await startWithOneFailed();
      const dialog = await chooseSongs();
      expect(dialog.getByRole<HTMLInputElement>('checkbox', { name: '2. Two' }).checked).toBe(true);
      fireEvent.click(dialog.getByRole('checkbox', { name: '2. Two' }));
      fireEvent.click(dialog.getByRole('checkbox', { name: '3. Three, already in class' }));
      const confirm = dialog.getByRole('button', { name: 'Import 1 song' });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      await screen.findByText('1 track imported into Ride.');
      expect(await saved()).toEqual(['One', 'Three', 'Three']);
      expect(screen.queryByRole('button', { name: /Retry|Choose different/ })).toBeNull();
      expect(api.createClass).toHaveBeenCalledTimes(1);
    });

    it('offers Retry for a new choice that fails, and finishes only that', async () => {
      await startWithOneFailed();
      const dialog = await chooseSongs();
      fireEvent.click(dialog.getByRole('button', { name: 'Import 1 song' }));
      await screen.findByText('0 of 1 track imported into Ride. 1 still needs attention.');
      failing.clear();
      fireEvent.click(await screen.findByRole('button', { name: 'Retry 1 failed' }));
      await screen.findByText('1 track imported into Ride.');
      expect(await saved()).toEqual(['One', 'Three', 'Two']);
    });

    it('keeps focus in the message when its button goes away', async () => {
      await startWithOneFailed();
      const open = screen.getByRole('button', { name: 'Choose different songs' });
      open.focus();
      const dialog = await chooseSongs();
      fireEvent.click(dialog.getByRole('button', { name: 'Import 1 song' }));
      const failed = await screen.findByText(/^0 of 1 track imported into Ride/);
      await waitFor(() => expect(document.activeElement).toBe(failed));
      failing.clear();
      const again = await chooseSongs();
      fireEvent.click(again.getByRole('button', { name: 'Import 1 song' }));
      const done = await screen.findByText('1 track imported into Ride.');
      await waitFor(() => expect(document.activeElement).toBe(done));
    });

    it('moves focus to the message once its Retry finishes', async () => {
      await startWithOneFailed();
      failing.clear();
      const retry = screen.getByRole('button', { name: 'Retry 1 failed' });
      retry.focus();
      fireEvent.click(retry);
      const done = await screen.findByText('All 3 tracks imported into Ride.');
      await waitFor(() => expect(document.activeElement).toBe(done));
    });

    it('checks the repeat that was chosen in a long playlist, not its twin', async () => {
      await startWithOneFailed();
      // Sixteen songs, with Two first and last. Only the last one is chosen.
      const repeated = Array.from({ length: 16 }, (_, index) =>
        index === 0 || index === 15
          ? tracks[1]!
          : { ...tracks[0]!, providerTrackId: `S${index}`, title: `S${index}` },
      );
      vi.mocked(api.listPlaylistTracks).mockResolvedValue(repeated);
      await openSavedPlaylist('Apple Music', 'Ride');
      fireEvent.click(await screen.findByRole('button', { name: 'Start class from Ride' }));
      const create = within(await screen.findByRole('dialog', { name: 'Choose songs' }));
      for (const box of create.getAllByRole('checkbox').slice(0, 14)) fireEvent.click(box);
      fireEvent.click(create.getByRole('checkbox', { name: '16. Two' }));
      fireEvent.click(create.getByRole('button', { name: 'Create class from 2 songs' }));
      await screen.findByText('1 of 2 tracks imported into Ride. 1 still needs attention.');
      const dialog = await chooseSongs();
      const checked = dialog
        .getAllByRole<HTMLInputElement>('checkbox')
        .filter((box) => box.checked)
        .map((box) => box.getAttribute('aria-label'));
      expect(checked).toEqual(['16. Two']);
    });

    it('says why the playlist can’t be listed, and stays usable', async () => {
      await startWithOneFailed();
      vi.mocked(api.listPlaylistTracks).mockRejectedValueOnce(new Error('Provider down.'));
      fireEvent.click(screen.getByRole('button', { name: 'Choose different songs' }));
      await screen.findByText('Couldn’t load Ride. Provider down.');
      expect(screen.queryByRole('dialog')).toBeNull();
      const dialog = await chooseSongs();
      expect(screen.queryByText('Couldn’t load Ride. Provider down.')).toBeNull();
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Retry 1 failed' }).disabled,
      ).toBe(false);
      expect(await saved()).toEqual(['One', 'Three']);
    });
  });

  it('keeps the reason on screen when the class refuses an import (RF-330)', async () => {
    const created = makeClass('Refused draft') as Awaited<ReturnType<typeof api.createClass>>;
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikes).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'one',
        providerUri: null,
        title: 'One',
        artist: 'QA',
        albumArtUrl: null,
        durationMs: 180000,
      },
    ]);
    vi.mocked(api.createClass).mockResolvedValue(created);
    vi.mocked(api.importTrack).mockResolvedValue({ id: 'imported-one' } as Awaited<
      ReturnType<typeof api.importTrack>
    >);
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.importClassTracks).mockRejectedValue(
      new api.ApiError('The timeline has no room for this song.', 'CONFLICT', 409),
    );
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const sheet = await pickLikedSongs();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create class' }));
    await screen.findByRole('heading', { name: 'Refused draft' });
    expect(await screen.findByText('The timeline has no room for this song.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
  });

  it('removes stale Music browse controls after a provider disconnects', async () => {
    let connected = true;
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockImplementation(async () =>
      connected ? [spotifyConnection()] : [],
    );
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-1',
        name: 'Warmup Ride',
        ownerName: 'Steven',
        trackCount: 24,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listLikes).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'tr-1',
        providerUri: 'spotify:track:tr-1',
        title: 'Levels',
        artist: 'Avicii',
        albumArtUrl: null,
        durationMs: 200000,
      },
    ]);
    vi.mocked(api.disconnectProvider).mockImplementation(async () => {
      connected = false;
    });

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    expect(await screen.findByRole('button', { name: /^Open Warmup Ride,/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    expect(await screen.findByText('Levels')).toBeTruthy();
    manageMusicConnections();
    expect(
      within(await screen.findByRole('dialog', { name: 'Music connections' })).getByText(
        'Connected',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect Spotify' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^Open Warmup Ride,/ })).toBeNull();
      expect(screen.queryByText('Levels')).toBeNull();
    });
    expect(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Connect Spotify' }),
    ).toBeTruthy();
  });

  it('keeps last-known shelves when a connection refresh fails without authoritative truth', async () => {
    let disconnectStarted = false;
    let callsAfterDisconnect = 0;
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockImplementation(async () => {
      if (!disconnectStarted) return [spotifyConnection()];
      callsAfterDisconnect += 1;
      // The dialog confirms its own disconnect first. The dashboard's separate
      // revision refresh then fails, which is not authoritative shelf truth.
      if (callsAfterDisconnect === 1) return [];
      throw new Error('network down');
    });
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-1',
        name: 'Last Known Ride',
        ownerName: 'Steven',
        trackCount: 12,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listLikes).mockResolvedValue([]);
    vi.mocked(api.disconnectProvider).mockImplementation(async () => {
      disconnectStarted = true;
    });

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    expect(await screen.findByRole('button', { name: /^Open Last Known Ride,/ })).toBeTruthy();
    manageMusicConnections();
    expect(
      within(await screen.findByRole('dialog', { name: 'Music connections' })).getByText(
        'Connected',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect Spotify' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Music connections didn't load.");
    expect(alert.textContent).toContain('Showing your last known sources.');
    expect(screen.getByRole('button', { name: /^Open Last Known Ride,/ })).toBeTruthy();
  });

  it('ignores late shelf responses after authoritative disconnect truth arrives', async () => {
    let connected = true;
    const playlists = deferred<Awaited<ReturnType<typeof api.listPlaylists>>>();
    const likes = deferred<Awaited<ReturnType<typeof api.listLikes>>>();
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockImplementation(async () =>
      connected ? [spotifyConnection()] : [],
    );
    vi.mocked(api.listPlaylists).mockReturnValue(playlists.promise);
    vi.mocked(api.listLikes).mockReturnValue(likes.promise);
    vi.mocked(api.disconnectProvider).mockImplementation(async () => {
      connected = false;
    });

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await waitFor(() => expect(api.listPlaylists).toHaveBeenCalledWith('spotify'));
    manageMusicConnections();
    expect(
      within(await screen.findByRole('dialog', { name: 'Music connections' })).getByText(
        'Connected',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect Spotify' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Connect Spotify' })).toBeTruthy(),
    );
    await act(async () => {
      playlists.resolve([
        {
          provider: 'spotify',
          playlistId: 'late-playlist',
          name: 'Late Playlist',
          ownerName: 'Steven',
          trackCount: 5,
          coverImageUrl: null,
        },
      ]);
      likes.resolve([
        {
          provider: 'spotify',
          providerTrackId: 'late-track',
          providerUri: null,
          title: 'Late Track',
          artist: 'Artist',
          albumArtUrl: null,
          durationMs: 180000,
        },
      ]);
      await Promise.all([playlists.promise, likes.promise]);
    });

    await selectMusicService('Spotify');
    fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    expect(screen.queryByText(/Late Playlist/)).toBeNull();
    expect(screen.queryByText(/Late Track/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Late Playlist/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Open Late Playlist/ })).toBeNull();
  });

  it('creates a class from liked tracks (imports each, opens the builder)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikes).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'tr-1',
        providerUri: null,
        title: 'Levels',
        artist: 'Avicii',
        albumArtUrl: null,
        durationMs: 200000,
      },
      {
        provider: 'spotify',
        providerTrackId: 'tr-2',
        providerUri: null,
        title: 'Wake Me Up',
        artist: 'Avicii',
        albumArtUrl: null,
        durationMs: 240000,
      },
    ]);
    vi.mocked(api.createClass).mockResolvedValue(
      makeClass('Spotify likes') as Awaited<ReturnType<typeof api.createClass>>,
    );
    vi.mocked(api.importTrack).mockResolvedValue({ id: 'imported' } as Awaited<
      ReturnType<typeof api.importTrack>
    >);
    vi.mocked(api.addTrack).mockResolvedValue({} as ClassTrack);
    vi.mocked(api.listClassTracks).mockResolvedValue([] as ClassTrack[]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const sheet = await pickLikedSongs();
    const createBtn = within(sheet).getByRole('button', { name: 'Create class' });

    await act(async () => {
      fireEvent.click(createBtn);
    });

    // Creates the class with the sheet's title + default template, then imports
    // every picked song before opening the builder.
    await waitFor(() => {
      expect(vi.mocked(api.createClass)).toHaveBeenCalledWith({
        title: 'Spotify likes',
        template: 'cycle',
      });
    });
    expect(vi.mocked(api.importTrack)).toHaveBeenCalledWith('spotify', 'tr-1');
    expect(vi.mocked(api.importTrack)).toHaveBeenCalledWith('spotify', 'tr-2');
    expect(vi.mocked(api.importClassTracks)).toHaveBeenCalledTimes(1);
  });

  it('omits the redundant ownership chip on library cards (solo-first library is owner-only)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([makeClass('My ride')]));

    renderDashboard();

    expect((await screen.findAllByText('My ride')).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('owner')).toBeNull();
  });

  it('keeps the top bar solo-first and hides classes owned by other users', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(
      page([
        makeClass('My Monday class'),
        makeClass('Shared studio class', 'view', 'someone-else'),
      ]),
    );

    renderDashboard();

    expect((await screen.findAllByText('My Monday class')).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Shared studio class')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Explore' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Teams' })).toBeNull();
  });

  it('uses Classes, Music, Live, and Account as the primary destinations', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.getMe).mockResolvedValue({
      id: 'me',
      email: 'tester@example.com',
      displayName: 'Tester',
      imageUrl: null,
      createdAt: 1,
      updatedAt: 1,
    });

    renderDashboard();

    expect(
      (await screen.findByRole('button', { name: 'Classes' })).getAttribute('aria-current'),
    ).toBe('page');
    expect(screen.getByRole('button', { name: 'Music' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Live' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Account' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Songs by move' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connections' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    expect(await screen.findByRole('heading', { name: 'Your library' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Music' }).getAttribute('aria-current')).toBe('page');
    const soundcloud = screen.getByRole('button', { name: 'SoundCloud, Catalog only' });
    // The visible text keeps the service and its state two words, so the name contains
    // it (RF-200, Label in Name): it fails if they ever run together.
    expect(soundcloud.textContent).toMatch(/^SoundCloud\s+Catalog only$/);
    expect(soundcloud.getAttribute('aria-pressed')).toBe('true');
    expect(soundcloud.className).toContain('border-border-strong');
    expect(soundcloud.className).toContain('bg-bg-overlay');
    expect(soundcloud.className).not.toContain('bg-interactive');
    expect(soundcloud.className).not.toContain('border-interactive');

    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    expect(await screen.findByRole('heading', { name: 'Teach a class' })).toBeTruthy();
    expect(
      screen.getByText(/every track has a length\. Press Preflight on the one you want\./),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(await screen.findByText('Your account')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Provider accounts' })).toBeTruthy();
    expect(screen.queryByText('Workspace defaults')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Preferences' })).toBeNull();
    expect(document.getElementById('account-preferences')).toBeNull();
    expect(document.getElementById('account-music-connections')?.className).toContain(
      'rf-anchor-offset',
    );
    expect(document.getElementById('account-profile')?.className).toContain('rf-anchor-offset');
    expect(document.getElementById('account-security')?.className).toContain('rf-anchor-offset');
  });

  it('returns from a selected class to the run-of-show shelf through Classes', async () => {
    const selectedClass = makeClass('Return path ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([selectedClass]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Return path ride/ }));
    expect(await screen.findByRole('heading', { name: 'Return path ride' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    expect(await screen.findByRole('heading', { name: 'Your Classes' })).toBeTruthy();
  });

  it('puts an opened class ahead of one that was only edited', async () => {
    const edited = { ...makeClass('Edited ride'), updatedAt: 9_000, lastOpenedAt: null };
    const quiet = { ...makeClass('Quiet ride'), updatedAt: 1, lastOpenedAt: null };
    vi.mocked(api.listClasses).mockResolvedValue(page([edited, quiet]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    vi.mocked(api.markClassOpened).mockResolvedValue({ ...quiet, lastOpenedAt: 50_000 });
    renderDashboard();

    const jump = within(await screen.findByRole('region', { name: 'Jump back in' }));
    const editedRow = jump.getByRole('button', { name: classRowName('Edited ride') });
    const quietRow = jump.getByRole('button', { name: classRowName('Quiet ride') });
    expect(jump.getAllByRole('listitem')).toEqual([
      editedRow.closest('li'),
      quietRow.closest('li'),
    ]);
    fireEvent.click(quietRow);
    expect(await screen.findByRole('heading', { name: 'Quiet ride' })).toBeTruthy();
    expect(api.markClassOpened).toHaveBeenCalledWith(quiet.id);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    expect(await screen.findByRole('heading', { name: 'Your Classes' })).toBeTruthy();
    const jumpAfter = within(screen.getByRole('region', { name: 'Jump back in' }));
    expect(jumpAfter.getAllByRole('listitem')).toEqual([
      jumpAfter.getByRole('button', { name: classRowName('Quiet ride') }).closest('li'),
      jumpAfter.getByRole('button', { name: classRowName('Edited ride') }).closest('li'),
    ]);
  });

  it('ignores a previous account’s delayed opened timestamp', async () => {
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    const previous = makeClass('Old class');
    const reused = { ...makeClass('Other account', 'owner', 'another'), id: previous.id };
    const recent = { ...makeClass('Most recent', 'owner', 'another'), lastOpenedAt: 100 };
    const write = deferred<Awaited<ReturnType<typeof api.markClassOpened>>>();
    vi.mocked(api.markClassOpened).mockReturnValueOnce(write.promise);
    vi.mocked(api.listClasses)
      .mockResolvedValueOnce(page([previous]))
      .mockResolvedValue(page([reused, recent]));
    const view = renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Old class') }));
    await screen.findByRole('heading', { name: 'Old class' });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Classes' }));
    await screen.findByRole('heading', { name: 'Your Classes' });
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    view.rerender(<Dashboard userId="another" userName="Other" />);
    await screen.findByRole('button', { name: classRowName('Other account') });
    await act(async () => write.resolve({ ...previous, lastOpenedAt: 200 }));
    const jump = within(screen.getByRole('region', { name: 'Jump back in' }));
    expect(jump.getAllByRole('listitem')[0]).toBe(
      jump.getByRole('button', { name: classRowName('Most recent') }).closest('li'),
    );
  });

  it('keeps the current account’s list request after a previous account deletes', async () => {
    const previous = makeClass('Previous ride');
    const current = makeClass('Current ride', 'owner', 'another');
    const deletion = deferred<void>();
    const loading = deferred<ClassListPage>();
    vi.mocked(api.deleteClass).mockReturnValueOnce(deletion.promise);
    vi.mocked(api.listClasses)
      .mockResolvedValueOnce(page([previous]))
      .mockReturnValueOnce(loading.promise)
      .mockResolvedValue(page([current]));

    const view = renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions — Previous ride' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete — Previous ride' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete class' }));
    await waitFor(() => expect(api.deleteClass).toHaveBeenCalledWith(previous.id));
    view.rerender(<Dashboard userId="another" userName="Other" />);
    await waitFor(() => expect(api.listClasses).toHaveBeenCalledTimes(2));

    await act(async () => deletion.resolve());
    await act(async () => loading.resolve(page([current])));

    expect(screen.getByRole('button', { name: classRowName('Current ride') })).toBeTruthy();
    expect(api.listClasses).toHaveBeenCalledTimes(2);
  });

  it('gives copper to one Live queue card only, the one leading the queue (RF-135)', async () => {
    const make = (title: string) => ({
      ...makeClass(title, 'owner', 'me'),
      trackCount: 1,
      totalDurationMs: 60_000,
    });
    vi.mocked(api.listClasses).mockResolvedValue(
      page([make('Alpha ride'), make('Beta ride'), make('Gamma ride')]),
    );
    const payload = liveRunPayload([{ classTrackId: 'ct-1', durationMs: 60_000 }]);
    payload.sections = [];
    vi.mocked(api.getRunPayload).mockResolvedValue(payload);
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    await screen.findByRole('button', { name: 'Preflight Gamma ride' });
    await waitFor(() => {
      const preflights = screen.getAllByRole('button', { name: /^Preflight / });
      expect(preflights).toHaveLength(3);
      expect(preflights.filter((b) => b.className.includes('rf-btn-primary'))).toHaveLength(1);
    });
    const [leading, ...rest] = screen
      .getAllByRole('article')
      .map((card) => within(card).getByRole('button', { name: /^Preflight / }));
    expect(leading!.className).toContain('rf-btn-primary');
    for (const button of rest) {
      expect(button.className).not.toContain('rf-btn-primary');
      expect(button.className).toContain('text-interactive');
    }
  });

  it('keeps the Live queue order and its one copper action while a card retries (RF-163)', async () => {
    const make = (title: string) => ({
      ...makeClass(title, 'owner', 'me'),
      trackCount: 1,
      totalDurationMs: 60_000,
    });
    const alpha = make('Alpha ride');
    const beta = make('Beta ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([alpha, beta]));
    const payload = liveRunPayload([{ classTrackId: 'ct-1', durationMs: 60_000 }]);
    payload.sections = [];
    const retry = deferred<RunPayload>();
    let betaCalls = 0;
    vi.mocked(api.getRunPayload).mockImplementation(async (id: string) => {
      if (id !== beta.id) return payload;
      betaCalls += 1;
      if (betaCalls === 1) throw new Error('readiness check failed');
      return retry.promise;
    });
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    const retryButton = await screen.findByRole('button', { name: 'Retry readiness — Beta ride' });
    const order = () =>
      screen
        .getAllByRole('article')
        .map((card) => ['Alpha ride', 'Beta ride'].find((t) => card.textContent?.includes(t)));
    const copper = () =>
      screen
        .getAllByRole('button')
        .filter((b) => b.className.includes('rf-btn-primary'))
        .map((b) => b.getAttribute('aria-label'));
    const before = order();
    expect(copper()).toEqual(['Preflight Alpha ride']);

    fireEvent.click(retryButton);
    const checkingButton = () =>
      screen.getByRole('button', { name: 'Checking readiness — Beta ride' });
    // While Beta refetches: only its card shows the check; the order and copper hold.
    const betaCard = screen
      .getAllByRole('article')
      .find((card) => card.textContent?.includes('Beta ride'))!;
    await waitFor(() => expect(betaCard.getAttribute('aria-busy')).toBe('true'));
    expect(order()).toEqual(before);
    expect(copper()).toEqual(['Preflight Alpha ride']);
    // The queue does not go back to checking every class; the retry is announced (RF-201).
    expect(screen.queryByText(/Checking readiness for \d+ class/)).toBeNull();
    expect(screen.getByText('Checking readiness for Beta ride…')).toBeTruthy();
    expect(checkingButton().className).toContain('opacity-60');

    await act(async () => {
      retry.resolve(payload);
      await retry.promise;
    });
    await screen.findByRole('button', { name: 'Preflight Beta ride' });
    expect(screen.getByText('Beta ride can run live.')).toBeTruthy();
    // The queue holds its order until the instructor acts: Beta keeps its place, and the
    // copper stays on Alpha (RF-201, owner default 2026-11-06).
    expect(order()).toEqual(before);
    expect(copper()).toEqual(['Preflight Alpha ride']);
  });

  it('keeps the copper on a leading card while its Retry refetches (RF-163)', async () => {
    const only = {
      ...makeClass('Solo ride', 'owner', 'me'),
      trackCount: 1,
      totalDurationMs: 60_000,
    };
    vi.mocked(api.listClasses).mockResolvedValue(page([only]));
    const payload = liveRunPayload([{ classTrackId: 'ct-1', durationMs: 60_000 }]);
    payload.sections = [];
    const retry = deferred<RunPayload>();
    vi.mocked(api.getRunPayload)
      .mockRejectedValueOnce(new Error('readiness check failed'))
      .mockImplementationOnce(() => retry.promise);
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    const button = await screen.findByRole('button', { name: 'Retry readiness — Solo ride' });
    expect(button.className).toContain('rf-btn-primary');
    button.focus();
    fireEvent.click(button);

    // The same button stays, busy and copper, and keeps focus.
    const checking = await screen.findByRole('button', { name: 'Checking readiness — Solo ride' });
    expect(checking).toBe(button);
    expect(checking.getAttribute('aria-disabled')).toBe('true');
    expect(checking.className).toContain('rf-btn-primary');
    expect(document.activeElement).toBe(checking);
    fireEvent.click(checking);
    expect(api.getRunPayload).toHaveBeenCalledTimes(2);

    await act(async () => {
      retry.resolve(payload);
      await retry.promise;
    });
    expect(await screen.findByRole('button', { name: 'Preflight Solo ride' })).toBeTruthy();
  });

  it('shows one copper action when the class library fails to load (RF-163)', async () => {
    vi.mocked(api.listClasses).mockRejectedValue(new Error('library down'));
    renderDashboard();

    const retry = await screen.findByRole('button', { name: 'Try the library again' });
    const copper = screen
      .getAllByRole('button')
      .filter((b) => b.className.includes('rf-btn-primary'));
    expect(copper).toEqual([retry]);
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull();
  });

  it('stamps last opened when Live starts, not when the queue is only listed', async () => {
    const alpha = {
      ...makeClass('Alpha ride', 'owner', 'me'),
      trackCount: 1,
      totalDurationMs: 60_000,
      lastOpenedAt: 10,
    };
    const beta = {
      ...makeClass('Beta ride', 'owner', 'me'),
      trackCount: 1,
      totalDurationMs: 60_000,
      lastOpenedAt: 20,
    };
    const payload = liveRunPayload([{ classTrackId: 'ct-1', durationMs: 60_000 }]);
    payload.class.id = alpha.id;
    payload.sections = [];
    vi.mocked(api.listClasses).mockResolvedValue(page([alpha, beta]));
    vi.mocked(api.getRunPayload).mockResolvedValue(payload);
    vi.mocked(api.markClassOpened).mockResolvedValue({ ...alpha, lastOpenedAt: 80_000 });
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    const run = await screen.findByRole('button', { name: 'Preflight Alpha ride' });
    await waitFor(() => expect(run).toHaveProperty('disabled', false));
    expect(api.markClassOpened).not.toHaveBeenCalled();
    fireEvent.click(run);
    await waitFor(() => expect(api.markClassOpened).toHaveBeenCalledWith(alpha.id));
    fireEvent.click(await screen.findByRole('button', { name: 'Exit' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Classes' }));
    const jump = within(await screen.findByRole('region', { name: 'Jump back in' }));
    expect(jump.getAllByRole('listitem')).toEqual([
      jump.getByRole('button', { name: classRowName('Alpha ride') }).closest('li'),
      jump.getByRole('button', { name: classRowName('Beta ride') }).closest('li'),
    ]);
  });

  it('surfaces classes with tracks from the Live destination and runs a ready one', async () => {
    const ready = {
      ...makeClass('Ready ride', 'owner', 'me'),
      trackCount: 3,
      totalDurationMs: 1800000,
    };
    vi.mocked(api.listClasses).mockResolvedValue(
      page([
        ready,
        { ...makeClass('Draft shell', 'owner', 'me'), trackCount: 0, totalDurationMs: 0 },
      ]),
    );
    // Every track has a length → the class is genuinely runnable.
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 1800000 }]),
    );

    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    expect(await screen.findByText('Ready ride')).toBeTruthy();
    // Empty classes have nothing to preflight and never enter the queue.
    expect(screen.queryByText('Draft shell')).toBeNull();

    const runBtn = (await screen.findByRole('button', {
      name: 'Preflight Ready ride',
    })) as HTMLButtonElement;
    await waitFor(() => expect(runBtn.disabled).toBe(false));
    const card = screen.getByRole('heading', { name: 'Ready ride' }).closest('article')!;
    // The queue keeps the shape as a sparkline. The repeated "Class Pulse" label,
    // derivation sentence, and Runnable badge are not on the row.
    expect(within(card).getByRole('img', { name: /Class Pulse/ })).toBeTruthy();
    expect(within(card).queryByRole('region', { name: 'Class Pulse' })).toBeNull();
    expect(within(card).queryByText('from track efforts')).toBeNull();
    expect(within(card).queryByText('Runnable')).toBeNull();
    expect(screen.queryByText('Queue readiness')).toBeNull();
    // The mount already fetched the payload for readiness; isolate the run request.
    vi.mocked(api.getRunPayload).mockClear();
    fireEvent.click(runBtn);
    await waitFor(() => expect(api.getRunPayload).toHaveBeenCalledWith(ready.id));
  });

  it('removes a deleted class from Jump back in and the Live list', async () => {
    const morning = {
      ...makeClass('Morning Climb', 'owner', 'me'),
      trackCount: 2,
      totalDurationMs: 120_000,
    };
    const evening = {
      ...makeClass('Evening Ride', 'owner', 'me'),
      trackCount: 1,
      totalDurationMs: 60_000,
    };
    vi.mocked(api.listClasses).mockResolvedValue(page([morning, evening]));
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 60_000 }]),
    );
    vi.mocked(api.deleteClass).mockResolvedValue(undefined);

    renderDashboard();

    const jump = await screen.findByRole('region', { name: 'Jump back in' });
    expect(within(jump).getByRole('button', { name: classRowName('Morning Climb') })).toBeTruthy();
    expect(within(jump).getByRole('button', { name: classRowName('Evening Ride') })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    expect(await screen.findByRole('heading', { name: 'Morning Climb' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Evening Ride' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'More actions — Morning Climb' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete — Morning Climb' }));
    expect(
      screen.getByRole('dialog', { name: "Delete 'Morning Climb'? This can't be undone." }),
    ).toBeTruthy();
    expect(api.deleteClass).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.deleteClass).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'More actions — Morning Climb' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete — Morning Climb' }));
    vi.mocked(api.listClasses).mockResolvedValue(page([evening]));
    fireEvent.click(screen.getByRole('button', { name: 'Delete class' }));
    await waitFor(() => expect(api.deleteClass).toHaveBeenCalledWith(morning.id));

    const jumpAfter = await screen.findByRole('region', { name: 'Jump back in' });
    await waitFor(() =>
      expect(
        within(jumpAfter).queryByRole('button', { name: classRowName('Morning Climb') }),
      ).toBeNull(),
    );
    expect(
      within(jumpAfter).getByRole('button', { name: classRowName('Evening Ride') }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Morning Climb' })).toBeNull(),
    );
    expect(await screen.findByRole('heading', { name: 'Evening Ride' })).toBeTruthy();
  });

  it('keeps the queue card compact by default and full readiness one disclosure away', async () => {
    const ready = { ...makeClass('Ready ride', 'owner', 'me'), trackCount: 1 };
    vi.mocked(api.listClasses).mockResolvedValue(page([ready]));
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 1800000 }]),
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    expect(await screen.findByText('Ready ride')).toBeTruthy();

    // Name, sparkline, and the action are on the row; the four-dimension
    // readiness readout is collapsed until asked for.
    const card = (await screen.findByText('Ready ride')).closest('article') as HTMLElement;
    const disclosure = card.querySelector('details') as HTMLDetailsElement;
    expect(disclosure).toBeTruthy();
    expect(disclosure.open).toBe(false);
    expect(within(card).getByRole('img', { name: /Class Pulse/ })).toBeTruthy();
    expect(within(card).queryByText(/to finish/)).toBeNull();
    expect(within(card).getByText('2 things left')).toBeTruthy();

    fireEvent.click(disclosure.querySelector('summary')!);
    await waitFor(() => expect(disclosure.open).toBe(true));
    expect(within(disclosure).getByText(/Durations set|Duration/)).toBeTruthy();
  });

  it('names a guessed class shape without repeating the auto-shaped sentence', async () => {
    const shaped = {
      ...makeClass('Guessed ride', 'owner', 'me'),
      trackCount: 2,
      totalDurationMs: 120000,
    };
    vi.mocked(api.listClasses).mockResolvedValue(page([shaped]));
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([
        { classTrackId: 'ct-1', durationMs: 60000 },
        { classTrackId: 'ct-2', durationMs: 60000 },
      ]),
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    const card = (await screen.findByText('Guessed ride')).closest('article') as HTMLElement;
    expect(await within(card).findByText('◇ auto')).toBeTruthy();
    expect(within(card).queryByText(/Auto-shaped from track order/)).toBeNull();
    expect(within(card).queryByText('Class Pulse')).toBeNull();
    expect(screen.queryByText('Queue readiness')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'What are you teaching next?' })).toBeNull();
  });

  it('ranks the Live queue with the ordering chosen on Classes', async () => {
    const finished = { ...makeClass('Finished ride', 'owner', 'me'), trackCount: 1, updatedAt: 1 };
    const blocked = { ...makeClass('Blocked ride', 'owner', 'me'), trackCount: 1, updatedAt: 9 };
    vi.mocked(api.listClasses).mockResolvedValue(page([finished, blocked]));
    vi.mocked(api.getRunPayload).mockImplementation(async (id: string) =>
      id === finished.id
        ? liveRunPayload([{ classTrackId: 'ct-1', durationMs: 1800000 }])
        : liveRunPayload([{ classTrackId: 'ct-2', durationMs: null, title: 'Untimed' }]),
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    await screen.findByText('Finished ride');

    const titles = () =>
      screen
        .getAllByRole('heading', { level: 3 })
        .map((node) => node.textContent)
        .filter((t) => t?.endsWith('ride'));
    // Default is ready-to-teach, so the runnable class leads even though the
    // blocked one was updated more recently.
    await waitFor(() => expect(titles()).toEqual(['Finished ride', 'Blocked ride']));

    fireEvent.click(screen.getByRole('button', { name: 'Needs work' }));
    await waitFor(() => expect(titles()).toEqual(['Blocked ride', 'Finished ride']));
  });

  it('names the Live queue order switch with visible text (RF-142)', async () => {
    const ride = { ...makeClass('Only ride', 'owner', 'me'), trackCount: 1 };
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 1800000 }]),
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    await screen.findByText('Only ride');

    const order = screen.getByRole('group', { name: 'Order by' });
    expect(within(order).getByText('Order by').className).not.toContain('sr-only');
    expect(
      within(order)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Ready to teach', 'Needs work']);
  });

  it('blocks a class that looks runnable by aggregate but has a track missing its duration', async () => {
    // Naive heuristic (trackCount > 0 && totalDurationMs > 0) would call this
    // runnable — one track carries a length. The real run-payload shows a second
    // track with no length, which is exactly what Live Mode blocks on.
    const falseRunnable = {
      ...makeClass('Half-timed ride', 'owner', 'me'),
      trackCount: 2,
      totalDurationMs: 1800000,
    };
    vi.mocked(api.listClasses).mockResolvedValue(page([falseRunnable]));
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([
        { classTrackId: 'ct-1', durationMs: 1800000, title: 'Timed Track' },
        { classTrackId: 'ct-2', durationMs: null, title: 'Untimed Track' },
      ]),
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));

    // The card appears with the real block message and no Preflight control at all
    // — a blocked class offers the verb that fixes it, not a button it can never
    // satisfy. No false "runnable" that dies on click.
    expect(await screen.findByText('Half-timed ride')).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByText('Set a duration for Untimed Track before starting Live mode.'),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole('button', { name: /^Preflight/ })).toBeNull();
    const fixBtn = screen.getByRole('button', {
      name: 'Set track durations — Half-timed ride',
    });
    // The primary points assistive tech at the reason it exists.
    expect(fixBtn.getAttribute('aria-describedby')).toBe(`live-blocked-${falseRunnable.id}`);
    // The rollup card is gone. The class itself carries the block, and the
    // page announces the count without a second "Runnable / Needs a duration" panel.
    expect(screen.queryByText('Queue readiness')).toBeNull();
    expect(screen.queryByText('Needs a duration')).toBeNull();
    expect(screen.queryByText('All linked')).toBeNull();
    expect(screen.getByText('0 of 1 class can run live.')).toBeTruthy();
  });

  it('surfaces a retry when a class run-payload fails to load, and keeps Run live disabled', async () => {
    const cls = {
      ...makeClass('Flaky ride', 'owner', 'me'),
      trackCount: 2,
      totalDurationMs: 1800000,
    };
    vi.mocked(api.listClasses).mockResolvedValue(page([cls]));
    vi.mocked(api.getRunPayload)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue(liveRunPayload([{ classTrackId: 'ct-1', durationMs: 1800000 }]));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));

    // The failed readiness check must never masquerade as runnable: no Preflight
    // control is offered at all until readiness is actually known.
    const retry = await screen.findByRole('button', { name: 'Retry readiness — Flaky ride' });
    expect(retry).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Preflight/ })).toBeNull();

    // Retrying re-fetches just this class; the second attempt succeeds and unblocks it.
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Preflight Flaky ride' })).toHaveProperty(
      'disabled',
      false,
    );
    expect(screen.queryByRole('button', { name: /^Retry readiness/ })).toBeNull();
  });

  it('says class details did not load, never blaming track lengths, after a failed payload read', async () => {
    const cls = { ...makeClass('Offline ride', 'owner', 'me'), trackCount: 2 };
    vi.mocked(api.listClasses).mockResolvedValue(page([cls]));
    vi.mocked(api.listClassTracks).mockResolvedValue([
      makeClassTrack('ct-1', 0),
      makeClassTrack('ct-2', 1),
    ]);
    vi.mocked(api.getRunPayload).mockRejectedValue(
      new api.ApiError(
        "Can't reach Ritmo. Check your connection, then try again.",
        'NETWORK_ERROR',
        0,
      ),
    );

    renderDashboard();
    await openClassFromClasses('Offline ride');

    expect(await screen.findByText("Class details didn't load.")).toBeTruthy();
    expect(screen.queryByText('Give every track a length to run.')).toBeNull();
    expect(screen.getByRole('button', { name: /Run live/ })).toHaveProperty('disabled', true);

    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([
        { classTrackId: 'ct-1', durationMs: 180000 },
        { classTrackId: 'ct-2', durationMs: 180000 },
      ]),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Run live/ })).toHaveProperty('disabled', false),
    );
    expect(screen.queryByText("Class details didn't load.")).toBeNull();
  });

  it('still runs a class whose teaching plan failed to load (RF-133)', async () => {
    const cls = { ...makeClass('Plan offline', 'owner', 'me'), trackCount: 1 };
    vi.mocked(api.listClasses).mockResolvedValue(page([cls]));
    vi.mocked(api.listClassTracks).mockResolvedValue([makeClassTrack('ct-1', 0)]);
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 180000 }]),
    );
    vi.mocked(api.listClassPlanBlocks).mockRejectedValue(new Error('offline'));

    renderDashboard();
    await openClassFromClasses('Plan offline');

    // The plan failure is reported by the plan itself; it never blocks Run live,
    // because plan gaps are not a run gate and the timeline loaded fine.
    expect((await screen.findAllByText('Couldn’t load the teaching plan')).length).toBeGreaterThan(
      0,
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /run live/i })).toHaveProperty('disabled', false),
    );
    expect(screen.queryByText("Class details didn't load.")).toBeNull();
    expect(screen.queryByText('Give every track a length to run.')).toBeNull();
  });

  it('shows an Offline mark in the app header while the browser is offline', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      renderDashboard();
      const header = (await screen.findByRole('heading', { name: 'Ritmo Studio' })).closest(
        'header',
      )!;
      expect(within(header).getByText('Offline').getAttribute('role')).toBe('status');

      onLine.mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      expect(within(header).queryByText('Offline')).toBeNull();
    } finally {
      onLine.mockRestore();
    }
  });

  function readyRidePayload(): RunPayload {
    return {
      schemaVersion: 1,
      class: {
        id: '00000000-0000-4000-8000-000000000101',
        title: 'Ready ride',
        template: 'cycle',
        targetDurationMs: null,
        totalDurationMs: 1800000,
        timelineMode: 'sequential',
      },
      tracks: [
        {
          classTrackId: 'ct-1',
          position: 0,
          startOffsetMs: 0,
          displayBpm: 128,
          displayRpm: null,
          holdCount: null,
          intensity: 'mod',
          notes: null,
          clipStartMs: 0,
          beatAnchorMs: 0,
          providerRefs: [],
          track: {
            id: 'track-1',
            title: 'Ready Track',
            artist: 'Artist',
            durationMs: 1800000,
            baseDurationMs: 1800000,
            albumArtUrl: null,
          },
          cues: [],
          moves: [],
        },
      ],
      sections: [],
    };
  }

  function mockReadyRide() {
    vi.mocked(api.listClasses).mockResolvedValue(
      page([
        {
          ...makeClass('Ready ride', 'owner', 'me'),
          trackCount: 3,
          totalDurationMs: 1800000,
        },
      ]),
    );
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockResolvedValue(readyRidePayload());
  }

  it('keeps the nav and the update toast when the builder crashes, and recovers to Classes', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cls = { ...makeClass('Crashing ride', 'owner', 'me'), trackCount: 1 };
    vi.mocked(api.listClasses).mockResolvedValue(page([cls]));
    vi.mocked(api.listClassTracks).mockResolvedValue([makeClassTrack('ct-1', 0)]);
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 180000 }]),
    );
    crash.planBlocks = true;

    render(
      <>
        <Dashboard userId="me" userName="Tester" />
        <UpdatePrompt />
      </>,
    );
    await openClassFromClasses('Crashing ride');

    expect(
      await screen.findByRole('heading', { level: 2, name: 'This page lost the beat.' }),
    ).toBeTruthy();
    const back = screen.getByRole('button', { name: 'Back to Classes' });
    expect(document.activeElement).toBe(back);
    for (const name of ['Classes', 'Music', 'Live', 'Account'])
      expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(screen.getByTestId('update-prompt')).toBeTruthy();

    crash.planBlocks = false;
    fireEvent.click(back);
    expect(await screen.findByRole('button', { name: classRowName('Crashing ride') })).toBeTruthy();
    expect(screen.queryByText('This page lost the beat.')).toBeNull();
    consoleError.mockRestore();
  });

  it('restores focus to the dashboard heading when Live Mode is exited', async () => {
    mockReadyRide();
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Preflight / }));
    fireEvent.click(await screen.findByRole('button', { name: 'Exit' }));

    const heading = await screen.findByRole('heading', { name: 'Ritmo Studio' });
    expect(document.activeElement).toBe(heading);
  });

  it('flags Live for the session guard and keeps Live mounted when the session is lost', async () => {
    mockReadyRide();
    const view = renderDashboard();
    expect(isLiveActive()).toBe(false);

    fireEvent.click(await screen.findByRole('button', { name: 'Live' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Preflight / }));
    const exit = await screen.findByRole('button', { name: 'Exit' });
    expect(isLiveActive()).toBe(true);
    expect(screen.queryByText('Signed out. Finish the class, then sign in.')).toBeNull();

    view.rerender(<Dashboard userId="me" userName="Tester" sessionLost />);
    expect(
      screen.getByText('Signed out. Finish the class, then sign in.').getAttribute('role'),
    ).toBe('status');
    expect(screen.getByRole('button', { name: 'Exit' })).toBe(exit);

    fireEvent.click(exit);
    await screen.findByRole('heading', { name: 'Ritmo Studio' });
    expect(isLiveActive()).toBe(false);
  });

  it('browses a connected source from the Music workspace sidebar', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-1',
        name: 'Warmup Ride',
        ownerName: 'Steven',
        trackCount: 24,
        coverImageUrl: null,
      },
    ]);

    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await openSavedPlaylist('Spotify', 'Warmup Ride');
    expect(await screen.findByRole('dialog', { name: 'Browse Spotify playlists' })).toBeTruthy();
  });

  it('turns stale Music workspace browse paths into connection management after disconnect', async () => {
    let connected = true;
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockImplementation(async () =>
      connected ? [spotifyConnection()] : [],
    );
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-1',
        name: 'Recovery Ride',
        ownerName: 'Steven',
        trackCount: 12,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listLikes).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'tr-1',
        providerUri: null,
        title: 'Levels',
        artist: 'Avicii',
        albumArtUrl: null,
        durationMs: 200000,
      },
    ]);
    vi.mocked(api.disconnectProvider).mockImplementation(async () => {
      connected = false;
    });

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    expect(await screen.findByRole('button', { name: /^Open Recovery Ride,/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    expect(await screen.findByText('Levels')).toBeTruthy();

    manageMusicConnections();
    expect(
      within(await screen.findByRole('dialog', { name: 'Music connections' })).getByText(
        'Connected',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect Spotify' }));

    expect(await screen.findByRole('button', { name: 'Spotify, Catalog only' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Search music' }));
    expect(screen.getByRole('searchbox', { name: 'Search Spotify catalog' })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Open Recovery Ride,/ })).toBeNull(),
    );
    expect(
      screen.queryByRole('button', { name: 'Connect this provider to browse liked tracks.' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Connect this provider to browse saved playlists.' }),
    ).toBeNull();
  });

  it('refreshes Account Music connections after Manage disconnect without leaving Account', async () => {
    let connected = true;
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockImplementation(async () =>
      connected ? [spotifyConnection()] : [],
    );
    vi.mocked(api.getMe).mockResolvedValue({
      id: 'me',
      email: 'tester@example.com',
      displayName: 'Tester',
      imageUrl: null,
      createdAt: 1,
      updatedAt: 1,
    });
    vi.mocked(api.disconnectProvider).mockImplementation(async () => {
      connected = false;
    });

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    expect(await screen.findByRole('heading', { name: 'Provider accounts' })).toBeTruthy();
    const musicSection = document.getElementById('account-music-connections');
    expect(musicSection).toBeTruthy();
    expect(await within(musicSection!).findByText('Connected')).toBeTruthy();
    expect(within(musicSection!).getByText('Linked · Live checks this browser')).toBeTruthy();

    // Account stays mounted while Manage dialog runs; connectionRevision must
    // re-fetch listConnections so the Spotify row flips without a nav away/back.
    fireEvent.click(screen.getByRole('button', { name: 'Manage connections' }));
    const connectionsDialog = await screen.findByRole('dialog', { name: 'Music connections' });
    expect((await within(connectionsDialog).findAllByText('Connected')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Spotify' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect Spotify' }));

    await waitFor(() => {
      expect(within(musicSection!).queryByText('Connected')).toBeNull();
    });
    expect(screen.getByRole('heading', { name: 'Provider accounts' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Account' }).getAttribute('aria-current')).toBe(
      'page',
    );
    // Account keeps a visible, capability-specific state after the dialog refresh.
    expect(within(musicSection!).queryByText('Checking status')).toBeNull();
    expect(within(musicSection!).getByText('Spotify')).toBeTruthy();
    expect(within(musicSection!).getAllByText('Not connected').length).toBeGreaterThan(0);
  });

  it('shows an honest retryable state when music connections fail to load', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-1',
        name: 'Recovery Ride',
        ownerName: 'Steven',
        trackCount: 12,
        coverImageUrl: null,
      },
    ]);
    vi.mocked(api.listLikes).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Music connections didn't load.");
    expect(alert.textContent).toContain('Source status is unavailable');
    expect(screen.queryByText('Connect this provider to browse liked tracks.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Spotify, Unavailable' })).toBeTruthy();

    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));

    await selectMusicService('Spotify');
    expect(await screen.findByRole('button', { name: /^Open Recovery Ride,/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Music tab library', () => {
  it('puts library tabs under compact service chips with one Manage connections', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await screen.findByRole('button', { name: 'SoundCloud, Catalog only' });

    const layout = document.querySelector('[data-music-layout="stack"]');
    expect(layout?.className).toContain('flex-col');
    expect(layout?.className).not.toContain('grid-cols');
    const services = screen.getByRole('group', { name: 'Music services' });
    expect(services.className).toContain('flex-col');
    expect(services.className).toContain('sm:flex-row');
    expect(services.className).not.toContain('grid-cols');
    const chips = within(services).getAllByRole('button');
    expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual([
      'SoundCloud, Catalog only',
      'Spotify, Catalog only',
      'Apple Music, Catalog only',
    ]);
    for (const chip of chips) {
      expect(chip.className).toContain('min-h-11');
      expect(chip.className).toContain('w-full');
      expect(chip.className).toContain('sm:flex-1');
    }
    expect(screen.queryByText('Browse catalog')).toBeNull();
    expect(document.querySelector('[aria-label="SoundCloud capabilities"]')).toBeNull();
    expect(screen.queryByRole('button', { name: /connection$/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Manage .*connection/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Connect SoundCloud' })).toBeNull();
    expect(services.nextElementSibling).toBe(screen.getByRole('group', { name: 'Library' }));
    expect(screen.getByRole('group', { name: 'Library' }).nextElementSibling).toBe(
      screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' }).closest('section'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
    expect(screen.getByText(/Connect SoundCloud to see your playlists/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect SoundCloud' })).toBeTruthy();
  });

  it('keeps each service chip wide enough for its name and sets its status at 11px or more (RF-142)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await screen.findByRole('button', { name: 'SoundCloud, Catalog only' });

    const chips = within(screen.getByRole('group', { name: 'Music services' })).getAllByRole(
      'button',
    );
    for (const chip of chips) {
      // Room for "Apple Music" beside "Catalog only" on one row, so no name ends in "…".
      expect(chip.className).toContain('sm:min-w-[15rem]');
      const status = within(chip).getByText('Catalog only').closest('.font-data')!;
      expect(status.className).toContain('text-caption');
      expect(status.className).not.toContain('text-[10px]');
    }
  });

  it('shows no connection panel or duplicate Connected for a healthy service', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read playlist-read-private streaming'),
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    vi.mocked(api.listLikes).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    expect(await screen.findByRole('button', { name: 'Spotify, Connected' })).toBeTruthy();
    expect(await screen.findByText('No saved playlists')).toBeTruthy();
    expect(screen.getAllByText('Connected')).toHaveLength(1);
    expect(document.querySelector('[data-music-connection-notice]')).toBeNull();
    expect(screen.queryByText('Authorized')).toBeNull();
  });

  it('names a missing playlist scope on a linked Spotify account', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    vi.mocked(api.listLikes).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    expect(await screen.findByText('Reconnect Spotify to load your playlists.')).toBeTruthy();
    expect(screen.getByText('Reconnect needed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect Spotify' })).toBeTruthy();
  });

  it('shows library rows and opens playlist tracks without Build a class', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-1',
        name: 'Warmup Ride',
        ownerName: 'Steven',
        trackCount: 24,
        coverImageUrl: 'https://i.scdn.co/image/pl-1.jpg',
      },
    ]);
    vi.mocked(api.listLikes).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'tr-1',
        providerUri: 'spotify:track:tr-1',
        title: 'Levels',
        artist: 'Avicii',
        albumArtUrl: 'https://i.scdn.co/image/tr-1.jpg',
        durationMs: 200000,
      },
    ]);
    vi.mocked(api.listPlaylistTracks).mockResolvedValue([
      {
        provider: 'spotify',
        providerTrackId: 'track-1',
        title: 'Climb Track',
        artist: 'DJ Test',
        durationMs: 180000,
        albumArtUrl: null,
        providerUri: 'spotify:track:track-1',
      },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');

    // RF-270: the name holds the whole visible text, title then owner and count.
    const row = await screen.findByRole('button', { name: 'Open Warmup Ride, Steven · 24 tracks' });
    expect(row.hasAttribute('aria-describedby')).toBe(false);
    expect(screen.getByText('Steven · 24 tracks')).toBeTruthy();
    const cover = row.querySelector('img');
    expect(cover?.getAttribute('src')).toBe('https://i.scdn.co/image/pl-1.jpg');
    expect(cover?.className).toContain('max-h-11');
    expect(cover?.className).toContain('max-w-11');
    expect(row.closest('[data-build-class-slot="playlist"]')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Build a class/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    expect(await screen.findByText('Avicii · 3:20')).toBeTruthy();
    const songArt = document.querySelector('[data-build-class-slot="song"] img');
    expect(songArt?.className).toContain('max-h-11');
    expect(songArt?.className).toContain('max-w-11');
    expect(screen.queryByRole('button', { name: /Build a class/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
    fireEvent.click(screen.getByRole('button', { name: /^Open Warmup Ride,/ }));
    expect(await screen.findByRole('heading', { name: 'Warmup Ride' })).toBeTruthy();
    expect(screen.getByText('Climb Track')).toBeTruthy();
  });

  it('keeps each Music playlist row name containing its visible title, owner and count (RF-249)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockResolvedValue([
      {
        provider: 'spotify',
        playlistId: 'pl-1',
        name: 'Warmup Ride',
        ownerName: 'Steven',
        trackCount: 24,
        coverImageUrl: null,
      },
      {
        provider: 'spotify',
        playlistId: 'pl-2',
        name: 'Hill Repeats',
        ownerName: null,
        trackCount: null,
        coverImageUrl: null,
      },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    const list = await screen.findByRole('list', { name: 'Spotify playlists' });
    expect(within(list).getAllByRole('button')).toHaveLength(2);
    expect(within(list).getByRole('button', { name: 'Open Hill Repeats, Spotify' })).toBeTruthy();

    // Both rows are named by aria-label, so both are compared: none may leave out the line
    // under the title (the old name was only "Open <title>").
    const report = labelInNameReport(list);
    expect(report.compared).toBe(2);
    expect(report.mismatches).toEqual([]);
  });

  it('searches a catalog when no account is connected', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider).mockResolvedValue([
      {
        provider: 'soundcloud',
        providerTrackId: 'tr-1',
        providerUri: 'https://soundcloud.com/ritmo/climb',
        title: 'Climb',
        artist: 'Artist',
        albumArtUrl: null,
        durationMs: 180000,
      },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const search = screen.getByRole('searchbox', { name: 'Search SoundCloud catalog' });
    fireEvent.change(search, { target: { value: 'climb' } });

    expect(await screen.findByText('Climb')).toBeTruthy();
    expect(api.searchProvider).toHaveBeenCalledWith('soundcloud', 'climb');
    expect(api.listLikes).not.toHaveBeenCalled();
    expect(api.listPlaylists).not.toHaveBeenCalled();
  });

  it('keeps a failed Spotify library unavailable instead of showing rows', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockRejectedValue(new Error('Library unavailable'));
    vi.mocked(api.listLikes).mockRejectedValue(new Error('Library unavailable'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const spotify = await screen.findByRole('button', { name: 'Spotify, Unavailable' });
    // The chip never offers Reconnect for a library failure (the open Spotify panel may,
    // for its missing playlist scope).
    expect(
      within(screen.getByRole('group', { name: 'Music services' })).queryByRole('button', {
        name: 'Reconnect Spotify',
      }),
    ).toBeNull();
    fireEvent.click(spotify);
    expect(api.connectProvider).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Open / })).toBeNull();
    expect(await screen.findByText('Playlists unavailable')).toBeTruthy();
    expect(screen.queryByText('Likes & playlists ready')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry Spotify library' }));
    await waitFor(() => expect(api.listConnections).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: 'Search music' }));
    expect(screen.getByRole('searchbox', { name: 'Search Spotify catalog' })).toBeTruthy();
  });

  it('says the Spotify account is not allowlisted instead of Unavailable', async () => {
    const allowlist = Object.assign(
      new Error(
        'Spotify has not allowlisted this account. Add it under User Management in the Spotify developer dashboard, then retry.',
      ),
      { code: 'SPOTIFY_DEVELOPMENT_MODE' },
    );
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockRejectedValue(allowlist);
    vi.mocked(api.listLikes).mockRejectedValue(allowlist);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const spotify = await screen.findByRole('button', { name: 'Spotify, Not allowlisted' });
    expect(screen.queryByRole('button', { name: 'Spotify, Unavailable' })).toBeNull();
    // The chip never offers Reconnect for a library failure (the open Spotify panel may,
    // for its missing playlist scope).
    expect(
      within(screen.getByRole('group', { name: 'Music services' })).queryByRole('button', {
        name: 'Reconnect Spotify',
      }),
    ).toBeNull();
    fireEvent.click(spotify);
    expect(api.connectProvider).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/User Management in the Spotify developer dashboard/),
    ).toBeTruthy();
    expect(screen.queryByText('Playlists unavailable')).toBeNull();
    expect(screen.queryByText('Connected')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry Spotify library' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Manage connections' })).toBeTruthy();
  });

  it('says the Spotify limit is used up instead of Unavailable', async () => {
    const quota = Object.assign(
      new Error("Spotify's usage limit for Ritmo is used up. Try again later."),
      { code: 'PROVIDER_QUOTA_EXCEEDED' },
    );
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockRejectedValue(quota);
    vi.mocked(api.listLikes).mockRejectedValue(quota);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Spotify, Limit reached' }));
    expect(api.connectProvider).not.toHaveBeenCalled();
    expect(await screen.findByText(/usage limit for Ritmo is used up/)).toBeTruthy();
    expect(screen.queryByText('Playlists unavailable')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Spotify, Unavailable' })).toBeNull();
  });

  it('starts SoundCloud OAuth from the Reconnect control', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      {
        id: 'conn-sc',
        userId: 'me',
        provider: 'soundcloud',
        providerUserId: 'sc-user',
        scope: null,
        expiresAt: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    vi.mocked(api.connectProvider).mockImplementationOnce(() => new Promise(() => {}));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /^SoundCloud$/ }));
    expect(api.connectProvider).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect SoundCloud' }));
    await waitFor(() =>
      expect(api.connectProvider).toHaveBeenCalledWith('soundcloud', expect.any(AbortSignal)),
    );
    // While busy, the name still starts with the visible text (RF-200, Label in Name).
    const busy = screen.getByRole('button', { name: 'Reconnecting… SoundCloud' });
    expect(busy.hasAttribute('disabled')).toBe(true);
    expect(busy.textContent).toContain('Reconnecting…');
  });

  it('shows a SoundCloud reconnect failure next to the button', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      {
        id: 'conn-sc',
        userId: 'me',
        provider: 'soundcloud',
        providerUserId: 'sc-user',
        scope: null,
        expiresAt: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    vi.mocked(api.connectProvider).mockRejectedValue(new Error('SoundCloud sign-in did not open.'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect SoundCloud' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('SoundCloud sign-in did not open.');
    expect(screen.getAllByText('SoundCloud sign-in did not open.')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Reconnect SoundCloud' })).toHaveLength(1);
  });

  it('shows a SoundCloud reconnect timeout next to the button', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      {
        id: 'conn-sc',
        userId: 'me',
        provider: 'soundcloud',
        providerUserId: 'sc-user',
        scope: null,
        expiresAt: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    ]);
    vi.mocked(api.connectProvider).mockImplementation(() => new Promise(() => {}));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const reconnect = await screen.findByRole('button', { name: 'Reconnect SoundCloud' });
    vi.useFakeTimers();
    try {
      fireEvent.click(reconnect);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(screen.getByRole('alert').textContent).toContain(
        'SoundCloud did not finish connecting.',
      );
      expect(screen.getAllByRole('button', { name: 'Reconnect SoundCloud' })).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Music remembers the last service and view (RF-137)', () => {
  const apple = () => ({ ...spotifyConnection(), id: 'conn-apple', provider: 'apple_music' });
  const pressed = (name: string | RegExp) =>
    screen.getByRole('button', { name }).getAttribute('aria-pressed');

  beforeEach(() => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    vi.mocked(api.listLikes).mockResolvedValue([]);
  });

  it('reopens on Apple Music Songs after leaving Music', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection(), apple()]);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Apple Music');
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));

    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    await waitFor(() => expect(pressed(/^Apple Music,/)).toBe('true'));
    expect(pressed('Songs')).toBe('true');
  });

  it('opens a first visit on a connected service, not the first in order', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([apple()]);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await waitFor(() => expect(pressed(/^Apple Music,/)).toBe('true'));
    expect(pressed(/^SoundCloud,/)).toBe('false');
    expect(pressed('Playlists')).toBe('true');
  });

  it('opens the returned Music service once, even when a different service was remembered', async () => {
    window.localStorage.setItem(
      'ritmofit:music-view:v1',
      JSON.stringify({ userId: 'me', provider: 'apple_music', kind: 'songs' }),
    );
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection(), apple()]);
    rememberConnectionReturn({ userId: 'me', destination: 'music', provider: 'spotify' });
    window.history.replaceState(null, '', '/?connected=spotify');
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Close connections dialog' }));
    await waitFor(() => expect(pressed(/^Spotify,/)).toBe('true'));
    expect(pressed('Playlists')).toBe('true');

    await selectMusicService('Apple Music');
    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    await waitFor(() => expect(pressed(/^Apple Music,/)).toBe('true'));
  });

  it.each([{ expiresAt: 1 }, { reauthRequired: true }])(
    'keeps a remembered service with a reconnectable account (%j)',
    async (state: { expiresAt?: number; reauthRequired?: boolean }) => {
      window.localStorage.setItem(
        'ritmofit:music-view:v1',
        JSON.stringify({ userId: 'me', provider: 'soundcloud', kind: 'songs' }),
      );
      vi.mocked(api.listConnections).mockResolvedValue([
        spotifyConnection(),
        { ...spotifyConnection(), id: 'conn-sc', provider: 'soundcloud', ...state },
      ]);
      renderDashboard();
      fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
      await screen.findByRole('button', { name: 'Reconnect SoundCloud' });
      await waitFor(() => expect(pressed('SoundCloud')).toBe('true'));
    },
  );

  it('falls back to a connected service when the remembered one is disconnected', async () => {
    window.localStorage.setItem(
      'ritmofit:music-view:v1',
      JSON.stringify({ userId: 'me', provider: 'apple_music', kind: 'songs' }),
    );
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await waitFor(() => expect(pressed(/^Spotify,/)).toBe('true'));
    expect(pressed(/^Apple Music,/)).toBe('false');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('picks a connected service after a failed first load is retried', async () => {
    vi.mocked(api.listConnections)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([apple()]);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(pressed(/^Apple Music,/)).toBe('true'));
  });

  it('still remembers within the session when storage throws', async () => {
    const throwing = () => {
      throw new Error('blocked');
    };
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: { getItem: throwing, setItem: throwing, removeItem: throwing, clear: () => {} },
    });
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection(), apple()]);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Apple Music');

    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    await waitFor(() => expect(pressed(/^Apple Music,/)).toBe('true'));
  });
});

describe('Dashboard connection-state headers', () => {
  const profile = {
    id: 'me',
    email: 'tester@example.com',
    displayName: 'Tester',
    imageUrl: null,
    createdAt: 1,
    updatedAt: 1,
  } as const;

  it('uses the caution tone for Session expired on Music and Account headers', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    // SoundCloud's expiry still reads as expired; Spotify's does not (RF-216).
    vi.mocked(api.listConnections).mockResolvedValue([
      {
        ...spotifyConnection(),
        id: 'conn-soundcloud',
        provider: 'soundcloud',
        scope: null,
        expiresAt: 1,
      },
    ]);
    vi.mocked(api.getMe).mockResolvedValue(profile);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));

    const soundcloud = await screen.findByRole('button', { name: 'Reconnect SoundCloud' });
    const chipMark = soundcloud.querySelector('[data-connection-state="expired"]');
    expect(chipMark?.className).toContain('text-state-caution');
    expect(chipMark?.className).not.toContain('text-text-tertiary');
    expect(chipMark?.querySelector('svg[aria-hidden]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^SoundCloud$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
    expect(screen.getByText(/Reconnect SoundCloud to see your library/)).toBeTruthy();
    const musicExpired = await screen.findAllByText('Session expired');
    expect(musicExpired.length).toBeGreaterThan(0);
    expect(musicExpired.some((node) => node.closest('[data-connection-state="expired"]'))).toBe(
      true,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    const accountSection = document.getElementById('account-music-connections');
    expect(accountSection).toBeTruthy();
    const accountExpired = await within(accountSection!).findByText('Session expired');
    const accountMark = accountExpired.closest('[data-connection-state="expired"]');
    expect(accountMark?.className).toContain('text-state-caution');
    expect(accountMark?.className).not.toContain('text-text-tertiary');
    expect(accountMark?.querySelector('svg[aria-hidden]')).toBeTruthy();
  });

  it('keeps Spotify Connected on Music after its access-token expiry passes (RF-216)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      {
        ...spotifyConnection(
          'user-library-read streaming playlist-read-private playlist-read-collaborative',
        ),
        expiresAt: 1,
      },
    ]);
    vi.mocked(api.getMe).mockResolvedValue(profile);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));

    expect((await screen.findAllByRole('button', { name: /Spotify/ })).length).toBeGreaterThan(0);
    await waitFor(() => expect(api.listConnections).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Reconnect Spotify' })).toBeNull();
    expect(document.querySelector('[data-connection-state="expired"]')).toBeNull();
  });
});

describe('Dashboard Account status ledger', () => {
  const profile = {
    id: 'me',
    email: 'tester@example.com',
    displayName: 'Tester',
    imageUrl: null,
    createdAt: 1,
    updatedAt: 1,
  } as const;

  it('keeps verified profile editing available when provider status fails', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockRejectedValue(new Error('provider status offline'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    expect(await screen.findByText('Some account status is unavailable')).toBeTruthy();
    expect(screen.getByText(/No profile or provider setting changed/)).toBeTruthy();
    expect(screen.getByLabelText('Display name')).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveProperty('disabled', false);
    const musicSection = document.getElementById('account-music-connections');
    expect(musicSection).toBeTruthy();
    expect(within(musicSection!).queryByText('Not connected')).toBeNull();
    expect(within(musicSection!).getAllByText('Status unavailable').length).toBeGreaterThan(0);
  });

  it('shows no status mark for a loaded profile and never claims it was verified', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    // Nothing here checks an email or an identity, so nothing may say "verified"
    // (P1-05). A loaded profile is the normal state and needs no chip.
    expect((await screen.findAllByText('tester@example.com')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Profile loaded')).toBeNull();
    expect(screen.queryByText('Profile verified')).toBeNull();
  });

  it('shows one account identity and places Sign out in the named Security section', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    expect(await screen.findByText(profile.email)).toBeTruthy();
    expect(screen.getAllByText(profile.displayName, { exact: true })).toEqual([
      screen.getByRole('heading', { name: profile.displayName, level: 2 }),
    ]);
    const identity = screen.getByRole('region', { name: 'Identity' });
    const providers = screen.getByRole('region', { name: 'Provider accounts' });
    expect(
      within(providers).getByRole('heading', { name: 'Provider accounts', level: 3 }),
    ).toBeTruthy();
    const security = screen.getByRole('region', { name: 'Security' });
    expect(within(security).getByRole('heading', { name: 'Security', level: 3 })).toBeTruthy();
    expect(within(identity).getByRole('button', { name: 'Save profile' })).toHaveProperty(
      'form',
      identity.querySelector('form'),
    );
    expect(within(security).getByRole('button', { name: 'Sign out' })).toHaveProperty('form', null);
  });

  it('says only "Loading profile…" while the profile loads', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    const panel = (await screen.findByRole('status', { name: 'Loading profile' })).closest(
      'section',
    )!;
    expect(within(panel).queryByText(/unavailable/i)).toBeNull();
    expect(within(panel).queryByText(/Edits paused/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveProperty('disabled', true);
  });

  it('says the provider sentence once and keeps the Account sub-nav on one scrolling row', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    const musicSection = await waitFor(() => document.getElementById('account-music-connections')!);
    expect(within(musicSection).getAllByText(/See which services you can search/)).toHaveLength(1);
    const subNav = screen.getByRole('link', { name: 'Profile' }).closest('nav')!;
    // jsdom cannot measure layout: assert one flex row that scrolls, not a wrapping grid.
    expect(subNav.className).toContain('flex');
    expect(subNav.className).toContain('overflow-x-auto');
    expect(subNav.className).not.toContain('grid-cols-2');
  });

  it('reports a failed profile read without leaking the upstream message', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockRejectedValue(new Error('ECONNREFUSED 10.0.0.4'));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    expect(await screen.findByText('Profile unavailable')).toBeTruthy();
    expect(screen.queryByText(/ECONNREFUSED/)).toBeNull();
    expect(screen.getByText(/Reference ACC-[0-9A-Z]+\./)).toBeTruthy();
    // The RecoveryState grammar is unchanged — only the interpolated value moved.
    expect(screen.getByText(/No profile or provider setting changed/)).toBeTruthy();
  });

  it('preserves session identity and disables only profile edits when the profile fails', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockRejectedValue(new Error('profile offline'));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    expect(await screen.findByText('Some account status is unavailable')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Tester' })).toBeTruthy();
    expect(screen.getAllByText('Profile details unavailable').length).toBeGreaterThan(0);
    expect(screen.getByText('Edits paused until the profile loads')).toBeTruthy();
    expect(screen.getByLabelText('Display name')).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Manage connections' })).toHaveProperty(
      'disabled',
      false,
    );
    const musicSection = document.getElementById('account-music-connections');
    expect(musicSection).toBeTruthy();
    expect(within(musicSection!).getByText('Connected')).toBeTruthy();
    expect(within(musicSection!).getByText('Linked · Live checks this browser')).toBeTruthy();
  });

  it('preserves typed profile values and focuses a failed mutation', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateMe).mockRejectedValue(new Error('save offline'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    const name = await screen.findByLabelText('Display name');
    fireEvent.change(name, { target: { value: 'A very long instructor display name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Profile was not changed');
    expect(alert.textContent).toContain('save offline');
    expect(document.activeElement).toBe(alert);
    expect(name).toHaveProperty('value', 'A very long instructor display name');
  });

  // Ported from the deleted AccountDialog suite: AccountWorkspace superseded that
  // component, but its save success path and blank-field normalization were only
  // covered there.
  it('saves edited profile fields and propagates the new name to the shell', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateMe).mockResolvedValue({
      ...profile,
      displayName: 'Coach Two',
      imageUrl: 'https://example.com/me.jpg',
      updatedAt: 2,
    });

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    const name = await screen.findByLabelText('Display name');
    fireEvent.change(name, { target: { value: 'Coach Two' } });
    fireEvent.change(screen.getByLabelText('Profile image URL'), {
      target: { value: 'https://example.com/me.jpg' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() =>
      expect(api.updateMe).toHaveBeenCalledWith({
        displayName: 'Coach Two',
        imageUrl: 'https://example.com/me.jpg',
      }),
    );
    expect(await screen.findByText('Profile updated.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Coach Two', level: 2 })).toBeTruthy();
    expect(screen.queryByText('Tester')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    expect(screen.getByText('Coach Two')).toBeTruthy();
  });

  it('normalizes blank optional profile fields to null', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateMe).mockResolvedValue({ ...profile, displayName: null, imageUrl: null });

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    fireEvent.change(await screen.findByLabelText('Display name'), { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText('Profile image URL'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() =>
      expect(api.updateMe).toHaveBeenCalledWith({ displayName: null, imageUrl: null }),
    );
    expect(await screen.findByRole('heading', { name: profile.email, level: 2 })).toBeTruthy();
    expect(screen.getAllByText(profile.email, { exact: true })).toHaveLength(1);
  });

  it('recovers provider status without reloading or changing the profile', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections)
      .mockRejectedValueOnce(new Error('provider status offline'))
      .mockResolvedValueOnce([spotifyConnection()]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Check status again' }));

    const musicSection = document.getElementById('account-music-connections');
    expect(musicSection).toBeTruthy();
    expect(await within(musicSection!).findByText('Connected')).toBeTruthy();
    expect(screen.getByLabelText('Display name')).toHaveProperty('value', 'Tester');
    expect(screen.queryByText('Some account status is unavailable')).toBeNull();
  });
});

describe('Dashboard onboarding video', () => {
  it('lets the Create dialog release focus before showing a delayed signup tutorial', async () => {
    const chunk = deferred<void>();
    const requested = deferred<void>();
    const loaded = deferred<void>();
    onboardingChunk.gate = chunk.promise;
    onboardingChunk.requested = () => requested.resolve();
    onboardingChunk.loaded = () => loaded.resolve();
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    markOnboardingVideoPending();
    renderDashboard();
    await requested.promise;
    fireEvent.click(await screen.findByRole('button', { name: 'Cycle Blocks for a ride.' }));
    const title = await screen.findByRole('textbox', { name: 'Class title' });
    const creator = screen.getByRole('dialog', { name: 'Create a class' });
    expect(document.activeElement).toBe(title);
    await act(async () => {
      chunk.resolve();
      await loaded.promise;
    });
    onboardingChunk.gate = undefined;
    onboardingChunk.requested = undefined;
    onboardingChunk.loaded = undefined;
    expect(screen.getAllByRole('dialog')).toEqual([creator]);
    expect(document.activeElement).toBe(title);

    fireEvent.click(within(creator).getByRole('button', { name: 'Close create class dialog' }));
    const tutorial = await screen.findByRole('dialog', {
      name: 'New instructor four-count tutorial',
    });
    const skip = within(tutorial).getByRole('button', { name: 'Skip tutorial' });
    expect(document.activeElement).toBe(skip);
    fireEvent.click(skip);
    await waitFor(() => expect(tutorial.isConnected).toBe(false));
  });

  it('opens and focuses the signup tutorial through early navigation and dismisses it once', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    markOnboardingVideoPending();

    renderDashboard();
    fireEvent.click(screen.getByRole('button', { name: 'Music' }));

    const dialog = await screen.findByRole('dialog', {
      name: 'New instructor four-count tutorial',
    });
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Skip tutorial' }),
    );
    expect(within(dialog).getByText('Build your first class in four counts')).toBeTruthy();
    expect(within(dialog).getByText('3 · Score')).toBeTruthy();
    expect(within(dialog).queryByText(/Teams/i)).toBeNull();
    expect(within(dialog).queryByText(/Explore/i)).toBeNull();
    expect(
      within(dialog).getByRole('button', { name: 'Pause tutorial video' }).className,
    ).toContain('min-h-11');
    expect(
      within(dialog).getByRole('button', { name: 'Replay tutorial video' }).className,
    ).toContain('min-h-11');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Start building' }));

    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(await screen.findByRole('heading', { name: 'Your library' })).toBeTruthy();
    expect(hasDismissedOnboardingVideo()).toBe(true);
  });

  it('does not show the tutorial without a pending signup marker', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));

    renderDashboard();

    await screen.findByRole('heading', { name: 'Start from a template' });
    expect(screen.queryByRole('dialog', { name: 'New instructor tutorial video' })).toBeNull();
  });
});

describe('Dashboard class detail', () => {
  it('opens a selected class into its workspace', async () => {
    const ride = makeClass('Sunset climb');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([] as ClassTrack[]);
    // No run payload is fine — the workspace renders from the persisted tracks.
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Sunset climb/ }));

    expect(await screen.findByRole('heading', { name: 'Sunset climb' })).toBeTruthy();
    expect(screen.getByText('Empty run of show')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Music search' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Playlist or source' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Movement pairing' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Manual track' })).toBeTruthy();
  });

  it('uses Add a playlist as the empty-music call to action', async () => {
    const ride = makeClass('Sunset climb');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([] as ClassTrack[]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Sunset climb') }));

    const header = await screen.findByRole('region', { name: 'Class builder' });
    expect(within(header).getByRole('heading', { name: 'Sunset climb' })).toBeTruthy();
    expect(within(header).getByText('Cycle')).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Back to Classes' })).toBeTruthy();
    expect(within(header).queryByRole('button', { name: 'Add a playlist' })).toBeNull();
    expect(screen.queryByText(/Adds after your current/)).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Class chooser' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Build a class' })).toBeNull();

    const empty = screen.getByText('Empty run of show').closest('div');
    if (!empty) throw new Error('Expected the empty run of show.');
    const [callToAction] = within(empty).getAllByRole('button');
    expect(callToAction?.textContent).toBe('Add a playlist');
    expect(callToAction?.className).toContain('rf-btn-primary');
    fireEvent.click(callToAction!);

    const region = await screen.findByRole('region', { name: /Add music to Sunset climb/ });
    expect(
      await within(region).findByRole('button', { name: 'Import Playlist URL', pressed: true }),
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add a playlist' })).toHaveLength(1);
  });

  it.each(['me', 'other-editor'])(
    'reconciles a previously submitted URL write only for its originating account (%s remount)',
    async (reopenedUserId: string) => {
      const ride = makeClass('Reopened playlist Builder');
      const track = makeClassTrack('playlist-placement', 0);
      let stored: ClassTrack[] = [];
      const commit = deferred<ClassTrack[]>();
      vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
      vi.mocked(api.getClass).mockResolvedValue(ride);
      vi.mocked(api.listConnections).mockResolvedValue([]);
      vi.mocked(api.listClassTracks).mockImplementation(async () => stored);
      vi.mocked(api.getRunPayload).mockImplementation(async () =>
        liveRunPayload(
          stored.length ? [{ classTrackId: track.id, durationMs: 120000, title: 'Late song' }] : [],
        ),
      );
      vi.mocked(api.importPlaylist).mockResolvedValue({
        occurrences: [
          {
            index: 0,
            provider: 'apple_music',
            providerTrackId: 'late-song',
            title: 'Late song',
            artist: 'Artist',
            durationMs: 120000,
          },
        ],
      });
      vi.mocked(api.importTrack).mockResolvedValue({ id: track.trackId } as Awaited<
        ReturnType<typeof api.importTrack>
      >);
      vi.mocked(api.importClassTracks).mockReturnValueOnce(commit.promise);

      const oldDashboard = renderDashboard();
      await openClassFromClasses(ride.title);
      fireEvent.click(await screen.findByRole('button', { name: /^Add a playlist$/ }));
      const input = await screen.findByLabelText('Playlist URL');
      fireEvent.change(input, {
        target: { value: 'https://music.apple.com/us/playlist/fixture/pl.late' },
      });
      fireEvent.click(screen.getByRole('button', { name: /^Import$/ }));
      await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledOnce());
      oldDashboard.unmount();

      window.history.replaceState({}, '', `/classes/${ride.id}`);
      render(<Dashboard userId={reopenedUserId} userName="Reopened editor" />);
      await screen.findByRole('button', { name: 'Music search' });
      const readsBeforeCommit = vi.mocked(api.listClassTracks).mock.calls.length;
      stored = [track];
      await act(async () => {
        commit.resolve(stored);
        await commit.promise;
      });
      if (reopenedUserId === 'me') {
        await screen.findByRole('button', { name: /Reorder Late song/ });
        expect(api.listClassTracks).toHaveBeenCalledTimes(readsBeforeCommit + 1);
      } else {
        expect(screen.queryByRole('button', { name: /Reorder Late song/ })).toBeNull();
        expect(api.listClassTracks).toHaveBeenCalledTimes(readsBeforeCommit);
      }
    },
  );

  it('keeps the newly selected class when a slower prior load resolves late', async () => {
    const first = makeClass('First ride');
    const second = makeClass('Second ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([first, second]));
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

    const firstTracks = deferred<ClassTrack[]>();
    vi.mocked(api.listClassTracks).mockImplementation((classId: string) =>
      classId === first.id ? firstTracks.promise : Promise.resolve([] as ClassTrack[]),
    );

    renderDashboard();
    // Select the slow class, then immediately switch to the fast one.
    fireEvent.click(await screen.findByRole('button', { name: classRowName('First ride') }));
    await openClassFromClasses('Second ride');

    expect(await screen.findByRole('heading', { name: 'Second ride' })).toBeTruthy();

    // The earlier request now resolves out of order; its stale response must not
    // overwrite the detail under the currently selected class header.
    await act(async () => {
      firstTracks.resolve([]);
      await firstTracks.promise;
    });

    expect(screen.getByRole('heading', { name: 'Second ride' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'First ride' })).toBeNull();
  });

  it('renders a retry affordance when a class detail fails, and reloads on retry', async () => {
    const ride = makeClass('Broken ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    vi.mocked(api.listClassTracks)
      .mockRejectedValueOnce(new Error('detail boom'))
      .mockResolvedValue([] as ClassTrack[]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Broken ride/ }));

    expect(await screen.findByText('detail boom')).toBeTruthy();
    expect(screen.getByRole('heading', { name: "This class didn't load." })).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry' });

    fireEvent.click(retry);

    // The second load succeeds, so the workspace replaces the error panel.
    expect(await screen.findByRole('heading', { name: 'Broken ride' })).toBeTruthy();
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
  });

  it('updates the Library card aggregates in place once a class detail loads', async () => {
    // The list returns the class with stale (zero) aggregates; opening it loads a
    // run-payload with two tracks, and the rail card must reflect that immediately.
    const ride = makeClass('Stale card');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([
      makeClassTrack('ct-1', 0),
      makeClassTrack('ct-2', 1),
    ]);
    const payload = liveRunPayload([
      { classTrackId: 'ct-1', durationMs: 210_000 },
      { classTrackId: 'ct-2', durationMs: 210_000 },
    ]);
    payload.class.totalDurationMs = 420_000;
    payload.tracks[0]!.track.albumArtUrl = 'https://art/x.jpg';
    vi.mocked(api.getRunPayload).mockResolvedValue(payload);

    renderDashboard();
    // Initially the home row shows 0 tracks (the list response's aggregate).
    const row = await screen.findByRole('button', { name: 'Stale card Cycle · 0 tracks · 0:00' });
    fireEvent.click(row);

    // The builder header shows the loaded shape. Back on Classes, the row keeps
    // those aggregates without a builder class list.
    await screen.findByRole('heading', { name: 'Stale card' });
    expect(screen.getByText('2 tracks')).toBeTruthy();
    expect(screen.getByText('7:00 total')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    expect(
      await screen.findByRole('button', { name: 'Stale card Cycle · 2 tracks · 7:00' }),
    ).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Class chooser' })).toBeNull();
  });

  const pendingCardCases = [
    'page before save',
    'page after save',
    'save after exit',
    'reopen and exit',
    'active partial reopen',
    'active partial reopen after deletion',
    'newer accepted page',
    'failed run payload',
  ] as const;
  it.each(pendingCardCases)(
    'keeps a saved track when Builder closes with %s',
    async (sequence: (typeof pendingCardCases)[number]) => {
      const source = makeClass('Original ride');
      const copy = { ...makeClass('Copy of Original ride'), lastOpenedAt: 5_000, tags: ['warmup'] };
      const fresh = { ...copy, trackCount: 1, totalDurationMs: 180_000 };
      const first = deferred<ClassListPage>();
      const stale = deferred<ClassListPage>();
      const detail = deferred<ClassTrack[]>();
      const track = { ...makeClassTrack('added-track', 0), classId: copy.id };
      const save = deferred<ClassTrack>();
      const run = deferred<RunPayload>();
      const payload = liveRunPayload([{ classTrackId: track.id, durationMs: 180_000 }]);
      payload.class.totalDurationMs = 180_000;
      vi.mocked(api.copyClass).mockResolvedValue(copy);
      vi.mocked(api.markClassOpened).mockResolvedValue(copy);
      vi.mocked(api.addTrack).mockReturnValueOnce(save.promise);
      vi.mocked(api.listClassTracks).mockResolvedValueOnce([]).mockReturnValueOnce(detail.promise);
      vi.mocked(api.getRunPayload)
        .mockRejectedValueOnce(new Error('no payload'))
        .mockReturnValueOnce(run.promise);
      vi.mocked(api.listClasses)
        .mockResolvedValueOnce(page([source]))
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(stale.promise)
        .mockResolvedValue(page([source, fresh]));
      renderDashboard();

      fireEvent.click(await screen.findByRole('button', { name: 'More actions — Original ride' }));
      fireEvent.click(screen.getByRole('button', { name: 'Duplicate — Original ride' }));
      await screen.findByRole('heading', { name: copy.title });
      await act(async () => first.resolve(page([source, copy])));
      await waitFor(() => expect(api.listClasses).toHaveBeenCalledTimes(3));

      fireEvent.click(screen.getByRole('button', { name: 'Manual track' }));
      fireEvent.change(await screen.findByLabelText('Track title'), {
        target: { value: 'New song' },
      });
      fireEvent.change(screen.getByLabelText('Track artist'), { target: { value: 'Instructor' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add track' }));
      await waitFor(() => expect(api.addTrack).toHaveBeenCalledTimes(1));
      if (sequence !== 'page after save')
        await act(async () => stale.resolve(page([source, copy])));
      const back = screen.getByRole('button', { name: 'Back to Classes' });
      if (sequence === 'save after exit') fireEvent.click(back);
      await act(async () => save.resolve(track));
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
      if (sequence !== 'save after exit') fireEvent.click(back);
      if (sequence === 'page after save')
        await act(async () => stale.resolve(page([source, copy])));
      if (sequence === 'reopen and exit') {
        const reopened = deferred<ClassTrack[]>();
        vi.mocked(api.listClassTracks).mockReturnValueOnce(reopened.promise);
        vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error('no payload'));
        await openClassFromClasses(copy.title);
        await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(3));
        fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
        await act(async () => reopened.resolve([]));
      }
      if (
        sequence === 'active partial reopen' ||
        sequence === 'active partial reopen after deletion'
      ) {
        const deleted = sequence === 'active partial reopen after deletion';
        if (deleted) vi.mocked(api.listClasses).mockResolvedValueOnce(page([source, copy]));
        vi.mocked(api.listClassTracks).mockResolvedValueOnce(deleted ? [] : [track]);
        vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error('Run payload unavailable'));
        await openClassFromClasses(copy.title);
        await screen.findByRole('heading', { name: copy.title });
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
        await screen.findByRole('button', {
          name: copy.title + (deleted ? ' Cycle · 0 tracks · 0:00' : ' Cycle · 1 track · 3:00'),
        });
      }
      if (sequence === 'newer accepted page') {
        vi.mocked(api.listClasses).mockResolvedValueOnce(
          page([{ ...fresh, trackCount: 2, totalDurationMs: 360_000 }]),
        );
        fireEvent.click(screen.getByRole('button', { name: '#warmup' }));
        await screen.findByRole('button', { name: copy.title + ' Cycle · 2 tracks · 6:00' });
      }

      const name =
        copy.title +
        (sequence === 'newer accepted page'
          ? ' Cycle · 2 tracks · 6:00'
          : sequence === 'active partial reopen after deletion'
            ? ' Cycle · 0 tracks · 0:00'
            : ' Cycle · 1 track · 3:00');
      if (sequence === 'page after save')
        expect(await screen.findByRole('button', { name })).toBeTruthy();
      await act(async () => {
        detail.resolve(sequence === 'active partial reopen after deletion' ? [] : [track]);
        if (sequence === 'failed run payload') run.reject(new Error('Run payload unavailable'));
        else run.resolve(payload);
      });
      expect(await screen.findByRole('button', { name })).toBeTruthy();
      if (sequence === 'active partial reopen after deletion')
        expect(api.listClasses).toHaveBeenCalledTimes(4);
    },
  );

  it('keeps the newer Classes card after an earlier read of the same class returns', async () => {
    const ride = makeClass('Reopened ride');
    const older = deferred<ClassTrack[]>();
    const track = { ...makeClassTrack('first-song', 0), classId: ride.id };
    const payload = liveRunPayload([{ classTrackId: track.id, durationMs: 180_000 }]);
    payload.class.totalDurationMs = 180_000;
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.markClassOpened).mockResolvedValue(ride);
    vi.mocked(api.listClassTracks).mockReturnValueOnce(older.promise).mockResolvedValue([track]);
    vi.mocked(api.getRunPayload)
      .mockRejectedValueOnce(new Error('no payload'))
      .mockResolvedValue(payload);
    renderDashboard();

    await openClassFromClasses(ride.title);
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(1));
    await openClassFromClasses(ride.title);
    await screen.findByText('3:00 total');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    await act(async () => older.resolve([]));
    expect(
      screen.getByRole('button', { name: ride.title + ' Cycle · 1 track · 3:00' }),
    ).toBeTruthy();
  });

  it('repairs a complete card when a later partial reopen observes an independent deletion', async () => {
    const ride = makeClass('Ride with a deleted song');
    const track = { ...makeClassTrack('deleted-song', 0), classId: ride.id };
    const payload = liveRunPayload([{ classTrackId: track.id, durationMs: 180_000 }]);
    payload.class.totalDurationMs = 180_000;
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.markClassOpened).mockResolvedValue(ride);
    vi.mocked(api.listClassTracks).mockResolvedValueOnce([track]).mockResolvedValueOnce([]);
    vi.mocked(api.getRunPayload)
      .mockResolvedValueOnce(payload)
      .mockRejectedValueOnce(new Error('Run payload unavailable'));
    renderDashboard();

    await openClassFromClasses(ride.title);
    await screen.findByText('3:00 total');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    expect(
      await screen.findByRole('button', { name: ride.title + ' Cycle · 1 track · 3:00' }),
    ).toBeTruthy();
    await openClassFromClasses(ride.title);
    await waitFor(() => expect(api.listClasses).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    expect(
      await screen.findByRole('button', { name: ride.title + ' Cycle · 0 tracks · 0:00' }),
    ).toBeTruthy();
  });

  it('updates a seen Classes card after a pending append and Builder close', async () => {
    const copy = makeClass('Empty duplicate');
    const older = makeClass('Older ride');
    const stale = deferred<ClassListPage>();
    const save = deferred<ClassTrack>();
    const detail = deferred<ClassTrack[]>();
    const refreshed = deferred<RunPayload>();
    const track = { ...makeClassTrack('first-song', 0), classId: copy.id };
    const payload = liveRunPayload([{ classTrackId: track.id, durationMs: 180_000 }]);
    payload.class.totalDurationMs = 180_000;
    vi.mocked(api.markClassOpened).mockResolvedValue(copy);
    vi.mocked(api.addTrack).mockReturnValueOnce(save.promise);
    vi.mocked(api.listClassTracks).mockResolvedValueOnce([]).mockReturnValueOnce(detail.promise);
    vi.mocked(api.getRunPayload)
      .mockRejectedValueOnce(new Error('no payload'))
      .mockReturnValueOnce(refreshed.promise);
    vi.mocked(api.listClasses)
      .mockResolvedValueOnce({ items: [copy], nextCursor: 'older' })
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue(page([older]));
    renderDashboard();

    fireEvent.click(await screen.findByRole('button', { name: 'Load more classes' }));
    await openClassFromClasses(copy.title);
    await screen.findByRole('heading', { name: copy.title });
    fireEvent.click(screen.getByRole('button', { name: 'Manual track' }));
    fireEvent.change(await screen.findByLabelText('Track title'), {
      target: { value: 'New song' },
    });
    fireEvent.change(screen.getByLabelText('Track artist'), { target: { value: 'Instructor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add track' }));
    await waitFor(() => expect(api.addTrack).toHaveBeenCalledTimes(1));
    await act(async () => save.resolve(track));
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    await act(async () => stale.resolve(page([older])));
    await screen.findByRole('button', { name: classRowName(older.title) });
    expect(
      screen.getByRole('button', { name: copy.title + ' Cycle · 0 tracks · 0:00' }),
    ).toBeTruthy();
    await act(async () => {
      detail.resolve([track]);
      refreshed.resolve(payload);
    });
    expect(
      screen.getByRole('button', { name: copy.title + ' Cycle · 1 track · 3:00' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
  });

  const renameCases = [
    'newer server version',
    'tied server version',
    'newer rename fails',
    'newer accepted page',
    'Rehearsal opened between acknowledgments',
  ] as const;
  it.each(renameCases)(
    'orders rename acknowledgments across a reopen when %s',
    async (scenario: (typeof renameCases)[number]) => {
      const ride = { ...makeClass('Original name'), updatedAt: 1, tags: ['warmup'] };
      const first = deferred<Class>();
      const second = deferred<Class>();
      vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
      vi.mocked(api.listClassTracks).mockResolvedValue([]);
      vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
      vi.mocked(api.markClassOpened).mockResolvedValue(ride);
      vi.mocked(api.updateClass)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      renderDashboard();
      async function rename(name: string) {
        await screen.findByRole('heading', { name: ride.title });
        fireEvent.click(screen.getByText('Class details'));
        fireEvent.click(screen.getByRole('button', { name: 'Rename class' }));
        fireEvent.change(screen.getByLabelText('Class name'), { target: { value: name } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      }

      await openClassFromClasses(ride.title);
      await rename('First name');
      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      await openClassFromClasses(ride.title);
      await rename('Second name');

      const saved = { ...ride, title: 'Second name', updatedAt: 30 };
      if (scenario === 'newer accepted page') {
        fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
        vi.mocked(api.listClasses).mockResolvedValueOnce(page([saved]));
        fireEvent.click(screen.getByRole('button', { name: '#warmup' }));
        await openClassFromClasses(saved.title);
        await screen.findByRole('heading', { name: saved.title });
      } else if (scenario === 'Rehearsal opened between acknowledgments') {
        const rehearsal = liveRunPayload([]);
        rehearsal.class = { ...rehearsal.class, id: ride.id, title: ride.title };
        rehearsal.sections = [];
        vi.mocked(api.getClassShelfPayload).mockResolvedValueOnce(rehearsal);
        vi.mocked(api.getRunPayload).mockResolvedValue(rehearsal);
        fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
        fireEvent.click(screen.getByRole('button', { name: 'More actions — Original name' }));
        const preview = await screen.findByRole('button', {
          name: 'Rehearsal view — Original name',
        });
        await waitFor(() => expect(preview.getAttribute('aria-disabled')).toBe('false'));
        fireEvent.click(preview);
        await screen.findByRole('button', { name: 'Open in Builder' });
        await act(async () => second.resolve(saved));
        fireEvent.click(screen.getByRole('button', { name: 'Open in Builder' }));
        await screen.findByRole('heading', { name: saved.title });
      } else if (scenario === 'newer rename fails') {
        await act(async () => second.reject(new Error('Save rejected')));
      } else {
        await act(async () => second.resolve(saved));
        await screen.findByRole('heading', { name: 'Second name' });
      }
      await act(async () =>
        first.resolve({
          ...ride,
          title: 'First name',
          updatedAt: scenario === 'tied server version' ? 30 : 20,
        }),
      );
      const expected = scenario === 'newer rename fails' ? 'First name' : 'Second name';
      expect(screen.getByRole('heading', { name: expected })).toBeTruthy();
      if (scenario === 'newer accepted page') await act(async () => second.resolve(saved));
      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      expect(screen.getByRole('button', { name: classRowName(expected) })).toBeTruthy();
    },
  );

  it.each(['older class read', 'newer class read'])(
    'reconciles Builder and Classes when Forward gets an %s',
    async (ordering: string) => {
      const ride = { ...makeClass('Original title'), updatedAt: 1 };
      const rename = deferred<Class>();
      const historyRead = deferred<Awaited<ReturnType<typeof api.getClass>>>();
      const first = { ...ride, title: 'First saved title', updatedAt: 2 };
      const newest = { ...ride, title: 'Latest saved title', updatedAt: 3 };
      vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
      vi.mocked(api.listClassTracks).mockResolvedValue([]);
      vi.mocked(api.markClassOpened).mockResolvedValue(ride);
      vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
      vi.mocked(api.updateClass).mockReturnValueOnce(rename.promise);
      vi.mocked(api.getClass).mockReturnValueOnce(historyRead.promise);
      renderDashboard();

      await openClassFromClasses(ride.title);
      fireEvent.click(await screen.findByText('Class details'));
      fireEvent.click(screen.getByRole('button', { name: 'Rename class' }));
      fireEvent.change(screen.getByLabelText('Class name'), { target: { value: first.title } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClass).toHaveBeenCalledOnce());
      // Simulate a Builder history entry with no Classes parent. App Back
      // writes Classes synchronously, then the visitor's Forward is a popstate.
      window.history.replaceState(null, '', window.location.pathname);
      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      await waitFor(() => expect(window.location.pathname).toBe('/'));
      act(() => {
        window.history.replaceState(null, '', `/classes/${ride.id}`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await waitFor(() => expect(api.getClass).toHaveBeenCalledWith(ride.id));
      if (ordering === 'older class read') {
        await act(async () => rename.resolve(first));
        await act(async () => historyRead.resolve(ride));
      } else {
        await act(async () => historyRead.resolve(newest));
        await screen.findByRole('heading', { name: newest.title });
        await act(async () => rename.resolve(first));
      }
      const expected = ordering === 'older class read' ? first : newest;
      expect(await screen.findByRole('heading', { name: expected.title })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      expect(
        await screen.findByRole('button', { name: classRowName(expected.title) }),
      ).toBeTruthy();
      await openClassFromClasses(expected.title);
      expect(await screen.findByRole('heading', { name: expected.title })).toBeTruthy();
    },
  );

  describe('class tag drafts (RF-322)', () => {
    async function startTagWrite() {
      const ride = makeClass('Tagged ride');
      const write = deferred<Awaited<ReturnType<typeof api.addClassTag>>>();
      vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
      vi.mocked(api.listClassTracks).mockResolvedValue([]);
      vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
      vi.mocked(api.markClassOpened).mockResolvedValue(ride);
      vi.mocked(api.addClassTag).mockReturnValueOnce(write.promise);
      renderDashboard();
      await openClassFromClasses(ride.title);
      await screen.findByRole('heading', { name: ride.title });
      fireEvent.click(screen.getByText('Class details'));
      const input = screen.getByLabelText<HTMLInputElement>('Add tag');
      const type = (value: string) => fireEvent.change(input, { target: { value } });
      const submit = () => fireEvent.submit(input.closest('form')!);
      type(' Sprint ');
      submit();
      expect(api.addClassTag).toHaveBeenCalledWith(ride.id, 'sprint');
      return { ride, write, input, type, submit };
    }

    it('keeps newer input when the first save completes', async () => {
      const { write, input, type } = await startTagWrite();
      type('cl');
      type('Climb');
      await act(async () => write.resolve({ success: true, tag: 'sprint' }));
      expect(input.value).toBe('Climb');
      expect(screen.getByRole('button', { name: 'Remove tag sprint' })).toBeTruthy();
    });

    it('keeps a second submit retryable and deduplicates normalized tags', async () => {
      const { ride, write, input, type, submit } = await startTagWrite();
      submit();
      type(' Climb ');
      submit();
      submit();
      expect(api.addClassTag).toHaveBeenCalledTimes(1);
      await act(async () => write.resolve({ success: true, tag: 'sprint' }));
      expect(input.value).toBe(' Climb ');
      expect(screen.getByText(/Press Enter to save/)).toBeTruthy();
      vi.mocked(api.addClassTag).mockResolvedValueOnce({ success: true, tag: 'climb' });
      submit();
      await screen.findByRole('button', { name: 'Remove tag climb' });
      expect(api.addClassTag).toHaveBeenLastCalledWith(ride.id, 'climb');
      type(' SPRINT ');
      submit();
      expect(input.value).toBe('');
      expect(api.addClassTag).toHaveBeenCalledTimes(2);
    });

    it('offers a deliberate retry after a failed write without sending twice', async () => {
      const { write, input, submit } = await startTagWrite();
      await act(async () => write.reject(new Error('Tag unavailable.')));
      expect(screen.getByText('Tag unavailable.')).toBeTruthy();
      expect(input.value).toBe(' Sprint ');
      vi.mocked(api.addClassTag).mockResolvedValueOnce({ success: true, tag: 'sprint' });
      submit();
      submit();
      await screen.findByRole('button', { name: 'Remove tag sprint' });
      expect(input.value).toBe('');
      expect(api.addClassTag).toHaveBeenCalledTimes(2);
    });

    it('respects an intentionally cleared draft when the first write fails', async () => {
      const { write, input, type } = await startTagWrite();
      type('Climb');
      type('');
      await act(async () => write.reject(new Error('Tag unavailable.')));
      expect(input.value).toBe('');
      expect(screen.getByText(/Could not save #sprint/)).toBeTruthy();
    });

    it('keeps a newer draft when the first write fails', async () => {
      const { write, input, type, submit } = await startTagWrite();
      type('Climb');
      submit();
      await act(async () => write.reject(new Error('Tag unavailable.')));
      expect(input.value).toBe('Climb');
      expect(screen.getByText(/Could not save #sprint/)).toBeTruthy();
      expect(api.addClassTag).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps a saved rename when an earlier tag write returns after reopening', async () => {
    const ride = makeClass('Original name');
    const tagWrite = deferred<Awaited<ReturnType<typeof api.addClassTag>>>();
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    vi.mocked(api.markClassOpened).mockResolvedValue(ride);
    vi.mocked(api.addClassTag).mockReturnValueOnce(tagWrite.promise);
    vi.mocked(api.updateClass).mockResolvedValue({ ...ride, title: 'Saved name' });
    renderDashboard();

    await openClassFromClasses(ride.title);
    await screen.findByRole('heading', { name: ride.title });
    fireEvent.click(screen.getByText('Class details'));
    const input = screen.getByLabelText('Add tag');
    fireEvent.change(input, { target: { value: 'sprint' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(api.addClassTag).toHaveBeenCalledWith(ride.id, 'sprint'));

    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    await openClassFromClasses(ride.title);
    await screen.findByRole('heading', { name: ride.title });
    fireEvent.click(screen.getByText('Class details'));
    fireEvent.click(screen.getByRole('button', { name: 'Rename class' }));
    fireEvent.change(screen.getByLabelText('Class name'), { target: { value: 'Saved name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: 'Saved name' });
    await act(async () => tagWrite.resolve({ success: true, tag: 'sprint' }));

    expect(screen.getByRole('heading', { name: 'Saved name' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove tag sprint' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    expect(screen.getByRole('button', { name: classRowName('Saved name') })).toBeTruthy();
  });

  it('submits manually added track durations as parsed minutes and seconds', async () => {
    const ride = makeClass('Manual ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([] as ClassTrack[]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    vi.mocked(api.addTrack).mockResolvedValue({} as ClassTrack);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Manual ride/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Manual track' }));
    const durationInput = await screen.findByLabelText('Track duration in minutes and seconds');
    const form = durationInput.closest('form');
    if (!form) throw new Error('Expected the duration input to live inside a form.');
    const addTrackForm = within(form as HTMLFormElement);

    fireEvent.change(addTrackForm.getByLabelText('Track title'), { target: { value: 'Ride On' } });
    fireEvent.change(addTrackForm.getByLabelText('Track artist'), {
      target: { value: 'The Tempo' },
    });
    fireEvent.change(durationInput, { target: { value: '4:05' } });
    fireEvent.click(addTrackForm.getByRole('button', { name: 'Add track' }));

    await waitFor(() =>
      expect(api.addTrack).toHaveBeenCalledWith(ride.id, {
        track: {
          title: 'Ride On',
          artist: 'The Tempo',
          durationMs: 245000,
        },
        intensity: 'mod',
      }),
    );
  });
});

describe('Dashboard track focus management', () => {
  type TrackSpec = {
    classTrackId: string;
    durationMs: number;
    title: string;
    baseDurationMs?: number;
    clipStartMs?: number;
    clipEndMs?: number | null;
    durationMsOverride?: number | null;
    beatAnchorMs?: number;
    startOffsetMs?: number;
  };

  /** Wire the class-list + detail mocks around a mutable spec so a removal (which
   *  triggers a silent detail reload) resolves against the reduced track set. */
  function installClassWithTracks(
    title: string,
    initial: TrackSpec[],
    timelineMode: ClassWithAccess['timelineMode'] = 'sequential',
  ) {
    const ride: ClassListItem = makeClass(title);
    ride.timelineMode = timelineMode;
    let spec = [...initial];
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockImplementation(async () =>
      spec.map((s, i) =>
        makeClassTrack(s.classTrackId, i, {
          clipStartMs: s.clipStartMs,
          clipEndMs: s.clipEndMs,
          durationMsOverride: s.durationMsOverride,
          beatAnchorMs: s.beatAnchorMs,
          startOffsetMs: s.startOffsetMs,
        }),
      ),
    );
    vi.mocked(api.getRunPayload).mockImplementation(async () => {
      const payload = liveRunPayload(spec.map((s) => ({ ...s, displayBpm: 120 })));
      payload.class.timelineMode = timelineMode;
      return payload;
    });
    vi.mocked(api.deleteClassTrack).mockImplementation(async (trackId: string) => {
      spec = spec.filter((s) => s.classTrackId !== trackId);
    });
    vi.mocked(api.addTrack).mockImplementation(
      async (_classId: string, args: Parameters<typeof api.addTrack>[1]) => {
        const newId = 'ct-added';
        const title = 'track' in args && args.track ? args.track.title : 'Added Track';
        spec.push({ classTrackId: newId, durationMs: 180000, title });
        return makeClassTrack(newId, spec.length - 1);
      },
    );
    // The inspector lazily mounts the choreography editor, which loads cues/moves for
    // the selected track; keep those empty so the panel renders without noise.
    vi.mocked(api.listCues).mockResolvedValue([] as never);
    vi.mocked(api.listPlacedMoves).mockResolvedValue([] as never);
    vi.mocked(api.listMoves).mockResolvedValue([] as never);
    vi.mocked(api.listUserMoves).mockResolvedValue([] as never);
    return ride;
  }

  const rowSelectButton = (classTrackId: string) =>
    document.querySelector<HTMLElement>(`[data-track-select-id="${classTrackId}"]`);

  async function openAnchorInspector(
    timing: Partial<TrackSpec> = {},
    timelineMode: ClassWithAccess['timelineMode'] = 'free',
  ) {
    installClassWithTracks(
      'Anchor ride',
      [{ classTrackId: 'ct-1', durationMs: 240000, title: 'Anchor Song', ...timing }],
      timelineMode,
    );
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassTrack).mockResolvedValue(makeClassTrack('ct-1', 0));
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Anchor ride/ }));
    await screen.findByRole('heading', { name: 'Anchor ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);
    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for Anchor Song',
    });
    fireEvent.click(within(inspector).getByText('Advanced timing and placement'));
    return within(inspector);
  }

  const anchorFields = [
    { label: /^Clip start/, key: 'clipStartMs' },
    { label: /^Downbeat/, key: 'beatAnchorMs' },
    { label: /^Start at/, key: 'startOffsetMs' },
  ] as const;

  it.each(anchorFields)(
    'accepts explicit 0:00 for $key in the inspector',
    async ({ label, key }: (typeof anchorFields)[number]) => {
      const inspector = await openAnchorInspector();
      fireEvent.change(inspector.getByLabelText(label), {
        target: { value: '0:00' },
      });
      fireEvent.change(inspector.getByLabelText('Creator notes'), {
        target: { value: 'Only the notes changed.' },
      });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await inspector.findByText('Saved.');
      // Value-based dirty tracking: 0:00 over a stored zero is unchanged. A
      // zero that differs is covered by "resets edited inspector anchors".
      expect(vi.mocked(api.updateClassTrack).mock.calls[0]?.[1]).not.toHaveProperty(key);
      expect(api.updateClassTrack).toHaveBeenCalledWith(
        'ct-1',
        expect.objectContaining({ notes: 'Only the notes changed.' }),
      );
    },
  );

  it.each([499, 1250])(
    'preserves untouched %i ms inspector anchors when creator notes change',
    async (ms: number) => {
      const inspector = await openAnchorInspector({
        clipStartMs: ms,
        beatAnchorMs: ms,
        startOffsetMs: ms,
      });
      fireEvent.change(inspector.getByLabelText('Creator notes'), {
        target: { value: 'Only the notes changed.' },
      });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await inspector.findByText('Saved.');
      expect(api.updateClassTrack).toHaveBeenCalledWith(
        'ct-1',
        expect.objectContaining({ notes: 'Only the notes changed.' }),
      );
      const body = vi.mocked(api.updateClassTrack).mock.calls[0]?.[1];
      expect(body).not.toHaveProperty('clipStartMs');
      expect(body).not.toHaveProperty('beatAnchorMs');
      expect(body).not.toHaveProperty('startOffsetMs');
    },
  );

  it.each([
    { clipEndMs: 499, field: 'notes' },
    { clipEndMs: 1250, field: 'notes' },
    { clipEndMs: 499, field: 'BPM' },
    { clipEndMs: 1250, field: 'BPM' },
  ])(
    'preserves untouched $clipEndMs ms clip end when $field changes',
    async ({ clipEndMs, field }: { clipEndMs: number; field: string }) => {
      const inspector = await openAnchorInspector({ clipEndMs });
      if (field === 'notes') {
        fireEvent.change(inspector.getByLabelText('Creator notes'), {
          target: { value: 'Keep the authored trim.' },
        });
      } else {
        fireEvent.change(inspector.getAllByRole('spinbutton')[0] as HTMLElement, {
          target: { value: '128' },
        });
      }
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));
      expect(api.updateClassTrack).toHaveBeenCalledWith(
        'ct-1',
        expect.objectContaining({
          clipEndMs,
          ...(field === 'notes'
            ? { notes: 'Keep the authored trim.' }
            : { displayBpmOverride: 128 }),
        }),
      );
      await inspector.findByText('Saved.');
    },
  );

  it('preserves an untouched sub-second clip window when notes change', async () => {
    const inspector = await openAnchorInspector({ clipStartMs: 1250, clipEndMs: 1500 });
    fireEvent.change(inspector.getByLabelText('Creator notes'), {
      target: { value: 'A short authored window.' },
    });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));
    expect(api.updateClassTrack).toHaveBeenCalledWith(
      'ct-1',
      expect.objectContaining({ clipEndMs: 1500 }),
    );
    expect(vi.mocked(api.updateClassTrack).mock.calls[0]?.[1]).not.toHaveProperty('clipStartMs');
    await inspector.findByText('Saved.');
  });

  it.each([
    { value: '0:02', expected: 2000 },
    { value: '', expected: null },
    { value: '5:00', expected: 300000 },
  ])(
    'saves an intentional clip end edit of $value',
    async ({ value, expected }: { value: string; expected: number | null }) => {
      const inspector = await openAnchorInspector({ clipEndMs: 1250 });
      fireEvent.change(inspector.getByLabelText(/^Clip end/), { target: { value } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      await inspector.findByText('Saved.');
      expect(api.updateClassTrack).toHaveBeenCalledWith(
        'ct-1',
        expect.objectContaining({ clipEndMs: expected }),
      );
    },
  );

  it.each(['0:00', '0', '0:60'])(
    'rejects and focuses an invalid clip end edit of %j',
    async (value: string) => {
      const inspector = await openAnchorInspector({ clipEndMs: 1250 });
      const clipEnd = inspector.getByLabelText(/^Clip end/);
      fireEvent.change(clipEnd, { target: { value } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      expect(api.updateClassTrack).not.toHaveBeenCalled();
      expect(clipEnd.getAttribute('aria-invalid')).toBe('true');
      expect(document.activeElement).toBe(clipEnd);
      expect(inspector.getByRole('alert').textContent).toMatch(/Enter the clip end/);
    },
  );

  it.each(['0:00', ''])('resets edited inspector anchors with %j', async (value: string) => {
    const inspector = await openAnchorInspector({
      clipStartMs: 1250,
      beatAnchorMs: 1250,
      startOffsetMs: 1250,
    });
    for (const { label } of anchorFields) {
      fireEvent.change(inspector.getByLabelText(label), { target: { value } });
    }
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await inspector.findByText('Saved.');
    expect(api.updateClassTrack).toHaveBeenCalledWith(
      'ct-1',
      expect.objectContaining({ clipStartMs: 0, beatAnchorMs: 0, startOffsetMs: 0 }),
    );
  });

  it('keeps blank inspector anchors at zero and a blank clip end at null', async () => {
    const inspector = await openAnchorInspector();
    fireEvent.change(inspector.getByLabelText('Creator notes'), {
      target: { value: 'Blank defaults.' },
    });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await inspector.findByText('Saved.');
    expect(api.updateClassTrack).toHaveBeenCalledWith(
      'ct-1',
      expect.objectContaining({ clipEndMs: null }),
    );
    const body = vi.mocked(api.updateClassTrack).mock.calls[0]?.[1];
    expect(body).not.toHaveProperty('clipStartMs');
    expect(body).not.toHaveProperty('beatAnchorMs');
    expect(body).not.toHaveProperty('startOffsetMs');
  });

  it.each(['Track length', 'Clip end (minutes:seconds)'])(
    'keeps %s positive-only in the inspector',
    async (label: string) => {
      const inspector = await openAnchorInspector();
      fireEvent.change(
        inspector.getByLabelText(label === 'Track length' ? /^Track length/ : label),
        {
          target: { value: '0:00' },
        },
      );
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
      expect(api.updateClassTrack).not.toHaveBeenCalled();
      expect(inspector.getByText(/Enter (a positive duration|the clip end)/)).toBeTruthy();
    },
  );

  it.each(anchorFields)(
    'rejects malformed inspector timecodes for $key, including bare 0',
    async ({ label }: (typeof anchorFields)[number]) => {
      const inspector = await openAnchorInspector();
      for (const value of ['0', '-0:01', '0:60']) {
        fireEvent.change(inspector.getByLabelText(label), { target: { value } });
        fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
        expect(api.updateClassTrack).not.toHaveBeenCalled();
        expect(inspector.getByText(/Enter the (clip start|downbeat|start time)/)).toBeTruthy();
      }
    },
  );

  it('keeps clip end after clip start in the inspector', async () => {
    const inspector = await openAnchorInspector();
    fireEvent.change(inspector.getByLabelText(/^Clip start/), { target: { value: '0:30' } });
    fireEvent.change(inspector.getByLabelText(/^Clip end/), { target: { value: '0:30' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    expect(api.updateClassTrack).not.toHaveBeenCalled();
    expect(inspector.getByText('Clip end must be after clip start.')).toBeTruthy();
  });

  it('omits inspector startOffsetMs in sequential mode', async () => {
    const inspector = await openAnchorInspector({ startOffsetMs: 1250 }, 'sequential');
    expect(inspector.queryByLabelText(/^Start at/)).toBeNull();
    fireEvent.change(inspector.getByLabelText(/^Clip start/), { target: { value: '0:00' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await inspector.findByText('Saved.');
    expect(api.updateClassTrack).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.updateClassTrack).mock.calls[0]?.[1]).not.toHaveProperty('startOffsetMs');
  });

  it('keeps an inspector draft unsaved when the server rejects its clip window', async () => {
    const inspector = await openAnchorInspector();
    vi.mocked(api.updateClassTrack).mockRejectedValue(
      new Error('Clip end must be after the latest cue or move at 90000ms.'),
    );
    fireEvent.change(inspector.getByLabelText(/^Clip start/), { target: { value: '0:00' } });
    fireEvent.change(inspector.getByLabelText(/^Clip end/), { target: { value: '0:30' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await inspector.findByText('Clip end must be after the latest cue or move at 90000ms.');
    expect(inspector.queryByText('Saved.')).toBeNull();
    expect(inspector.getByText(/Unsaved typing/)).toBeTruthy();
    expect(inspector.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false);
    expect(inspector.getByLabelText(/^Clip end/)).toHaveProperty('value', '0:30');
  });

  const invalidFields = [
    { label: /^Track length/, value: '0:00', message: /Enter a positive duration/ },
    { label: /^Clip start/, value: '0', message: /Enter the clip start/ },
    { label: /^Clip end/, value: '0:00', message: /Enter the clip end/ },
    { label: /^Downbeat/, value: '0', message: /Enter the downbeat/ },
    { label: /^Start at/, value: '0', message: /Enter the start time/ },
  ] as const;

  it.each(invalidFields)(
    'announces an invalid inspector $label on the field itself',
    async ({ label, value, message }: (typeof invalidFields)[number]) => {
      const inspector = await openAnchorInspector();
      const advanced = inspector
        .getByText('Advanced timing and placement')
        .closest('details') as HTMLDetailsElement;
      advanced.open = false;
      const field = inspector.getByLabelText(label);
      fireEvent.change(field, { target: { value } });
      fireEvent.click(inspector.getByRole('button', { name: 'Save' }));

      const alert = inspector.getByRole('alert');
      expect(alert.textContent).toMatch(message);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(alert.id);
      expect(document.activeElement).toBe(field);
      // Downbeat and Start at are inside the collapsed group; it opens for them only.
      expect(advanced.open).toBe(advanced.contains(field));
      expect(alert.closest('section')?.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
      expect(api.updateClassTrack).not.toHaveBeenCalled();
    },
  );

  it('marks clip end when it does not follow clip start, then clears it on a good save', async () => {
    const inspector = await openAnchorInspector();
    const clipEnd = inspector.getByLabelText(/^Clip end/);
    fireEvent.change(inspector.getByLabelText(/^Clip start/), { target: { value: '0:30' } });
    fireEvent.change(clipEnd, { target: { value: '0:30' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    expect(clipEnd.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(clipEnd);

    fireEvent.change(clipEnd, { target: { value: '0:45' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    await inspector.findByText('Saved.');
    expect(inspector.queryByRole('alert')).toBeNull();
    expect(clipEnd.getAttribute('aria-invalid')).toBeNull();
    expect(clipEnd.getAttribute('aria-describedby')).toBe('clip-help-ct-1');
  });

  it('announces a server rejection without blaming an inspector field', async () => {
    const inspector = await openAnchorInspector();
    vi.mocked(api.updateClassTrack).mockRejectedValue(
      new Error('Clip end must be after the latest cue or move at 90000ms.'),
    );
    fireEvent.change(inspector.getByLabelText(/^Clip end/), { target: { value: '0:30' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    const alert = await inspector.findByRole('alert');
    expect(alert.textContent).toBe('Clip end must be after the latest cue or move at 90000ms.');
    expect(alert.closest('section')?.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
  });

  it('falls back to a readable message when an inspector save throws a non-Error', async () => {
    const inspector = await openAnchorInspector();
    vi.mocked(api.updateClassTrack).mockRejectedValue(undefined);
    fireEvent.change(inspector.getByLabelText('Creator notes'), { target: { value: 'Push' } });
    fireEvent.click(inspector.getByRole('button', { name: 'Save' }));
    const alert = await inspector.findByRole('alert');
    expect(alert.textContent).toBe('Could not save the track. Try again.');
  });

  it('preserves the selected track and unsaved scoring while workbench tasks change', async () => {
    installClassWithTracks('Context ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
      { classTrackId: 'ct-2', durationMs: 180000, title: 'Second Song' },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Context ride/ }));
    await screen.findByRole('heading', { name: 'Context ride' });

    const firstRow = rowSelectButton('ct-1');
    expect(firstRow).not.toBeNull();
    fireEvent.click(firstRow as HTMLElement);

    const notes = await screen.findByRole('textbox', { name: 'Creator notes' });
    fireEvent.change(notes, { target: { value: 'Hold this thought through every task.' } });

    const details = screen.getByText('Class details').closest('details')!;
    const firstRowBefore = rowSelectButton('ct-1');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    details.open = false;
    fireEvent(details, new Event('toggle'));
    expect(rowSelectButton('ct-1')).toBe(firstRowBefore);
    expect(screen.getByRole('heading', { name: 'Playback order' })).toBeTruthy();
    expect(screen.getByText(/Drag a grip or use its arrow keys/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show timeline' }));
    expect(screen.getByRole('region', { name: 'Timeline precision' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add music' }));
    expect(screen.getByRole('region', { name: 'Add music to Context ride' })).toBeTruthy();

    const closeMusic = screen.getByRole('button', { name: 'Close music' });
    fireEvent.click(closeMusic);
    await waitFor(() => expect(document.activeElement).toBe(closeMusic));

    expect(
      (screen.getByRole('textbox', { name: 'Creator notes' }) as HTMLTextAreaElement).value,
    ).toBe('Hold this thought through every task.');
    expect(rowSelectButton('ct-1')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows authored sections under Class Pulse while the timeline stays closed', async () => {
    installClassWithTracks('Section ride', [
      { classTrackId: 'ct-1', durationMs: 120000, title: 'First Light' },
      { classTrackId: 'ct-2', durationMs: 120000, title: 'Second Song' },
    ]);
    vi.mocked(api.getRunPayload).mockImplementation(async () => {
      const payload = liveRunPayload([
        { classTrackId: 'ct-1', durationMs: 120000, title: 'First Light' },
        { classTrackId: 'ct-2', durationMs: 120000, title: 'Second Song' },
      ]);
      payload.sections = [
        { id: '00000000-0000-4000-8000-0000000000a1', type: 'warm_up', startOffsetMs: 0 },
        { id: '00000000-0000-4000-8000-0000000000a2', type: 'sprint', startOffsetMs: 120000 },
      ];
      return payload;
    });
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Section ride/ }));

    const pulse = await screen.findByRole('region', { name: 'Class Pulse' });
    const chart = within(pulse).getByRole('img', { name: /class pulse/i });
    const track = within(pulse).getByRole('img', { name: 'Sections: Warm-up → Sprint' });
    expect(chart.querySelectorAll('rect').length).toBeGreaterThan(0);
    expect(chart.contains(track)).toBe(false);
    expect(chart.compareDocumentPosition(track) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(track.textContent).toContain('Warm-up');
    expect(track.textContent).toContain('Sprint');
    expect(
      screen.getByRole('button', { name: 'Show timeline' }).getAttribute('aria-expanded'),
    ).toBe('false');
    expect(screen.queryByRole('region', { name: 'Timeline precision' })).toBeNull();
    expect(api.listSections).not.toHaveBeenCalled();
  });

  it('keeps every Classes and class-builder control name containing its visible text (RF-142)', async () => {
    const ride = installClassWithTracks('Label ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
      { classTrackId: 'ct-2', durationMs: 200000, title: 'Second Wind' },
    ]);
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    renderDashboard();

    await screen.findAllByText('Label ride');
    expect(labelInNameMismatches(document.body)).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: /^Label ride/ }));
    await screen.findByRole('heading', { name: 'Playback order' });
    expect(labelInNameMismatches(document.body)).toEqual([]);
  });

  it('explains free timeline timing without exposing sequential reorder controls', async () => {
    const ride = installClassWithTracks('Free timeline ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    vi.mocked(api.listClasses).mockResolvedValue(page([{ ...ride, timelineMode: 'free' }]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Free timeline ride/ }));
    await screen.findByRole('heading', { name: 'Playback order' });
    expect(
      screen.getByText('Song timing is set in the timeline. Select a song to inspect it.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Reorder First Light/ })).toBeNull();
    expect(rowSelectButton('ct-1')).toBeTruthy();
  });

  it('does not advertise reorder while playback details are unavailable', async () => {
    installClassWithTracks('Unavailable details ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('Payload unavailable'));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Unavailable details ride/ }));
    await screen.findByRole('heading', { name: 'Playback order' });
    expect(screen.getByText(/Playback details are unavailable/)).toBeTruthy();
    expect(screen.queryByText(/Drag a grip or use its arrow keys/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Reorder First Light/ })).toBeNull();
    expect(screen.getByRole('button', { name: /run live/i })).toHaveProperty('disabled', true);
  });

  it('returns to the Classes library from the builder back link', async () => {
    const first = installClassWithTracks('Saturday Heat', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    first.template = 'sculpt';
    const second = makeClass('Sunrise Source');
    vi.mocked(api.listClasses).mockResolvedValue(page([first, second]));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Saturday Heat') }));

    const header = await screen.findByRole('region', { name: 'Class builder' });
    expect(within(header).getByRole('heading', { name: 'Saturday Heat' })).toBeTruthy();
    expect(within(header).getByText('Pilates')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Class chooser' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Build a class' })).toBeNull();

    fireEvent.click(within(header).getByRole('button', { name: 'Back to Classes' }));
    expect(await screen.findByRole('heading', { name: 'Your Classes' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Class builder' })).toBeNull();
    expect(screen.getByRole('button', { name: classRowName('Saturday Heat') })).toBeTruthy();
    expect(screen.getByRole('button', { name: classRowName('Sunrise Source') })).toBeTruthy();
  });

  it('keeps the selected track and draft stable through an optimistic reorder refresh', async () => {
    installClassWithTracks('Reorder ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
      { classTrackId: 'ct-2', durationMs: 180000, title: 'Second Song' },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.reorderTracks).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Reorder ride/ }));
    await screen.findByRole('heading', { name: 'Reorder ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });
    fireEvent.change(within(inspector).getByRole('textbox', { name: 'Creator notes' }), {
      target: { value: 'Draft survives reorder.' },
    });
    fireEvent.keyDown(
      screen.getByRole('button', { name: /Reorder First Light, position 1 of 2/i }),
      { key: 'ArrowDown' },
    );

    await waitFor(() => expect(api.reorderTracks).toHaveBeenCalledTimes(1));
    expect(
      (within(inspector).getByRole('textbox', { name: 'Creator notes' }) as HTMLTextAreaElement)
        .value,
    ).toBe('Draft survives reorder.');
    expect(rowSelectButton('ct-1')?.getAttribute('aria-pressed')).toBe('true');
  });

  async function openRefreshRide(strict = false, firstPageOnly = false) {
    vi.mocked(api.listClassTracks).mockReset();
    vi.mocked(api.getRunPayload).mockReset();
    vi.mocked(api.reorderTracks).mockReset();
    const ride = installClassWithTracks('Refresh ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
      { classTrackId: 'ct-2', durationMs: 180000, title: 'Second Song' },
    ]);
    const other = makeClass('Other ride');
    vi.mocked(api.listClasses).mockResolvedValue(
      firstPageOnly ? { items: [ride], nextCursor: 'older-classes' } : page([ride, other]),
    );
    const loadTracks = vi.mocked(api.listClassTracks).getMockImplementation()!;
    const loadPayload = vi.mocked(api.getRunPayload).getMockImplementation()!;
    vi.mocked(api.listClassTracks).mockImplementation((id: string) =>
      id === other.id ? Promise.resolve([makeClassTrack('ct-other', 0)]) : loadTracks(id),
    );
    vi.mocked(api.getRunPayload).mockImplementation((id: string) =>
      id === other.id
        ? Promise.resolve(
            liveRunPayload([{ classTrackId: 'ct-other', durationMs: 60000, title: 'Other song' }]),
          )
        : loadPayload(id),
    );
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.reorderTracks).mockResolvedValue([]);
    if (strict)
      render(
        <StrictMode>
          <Dashboard userId="me" userName="Tester" />
        </StrictMode>,
      );
    else renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Refresh ride/ }));
    await screen.findByRole('heading', { name: 'Refresh ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);
    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });
    const notes = within(inspector).getByRole('textbox', { name: 'Creator notes' });
    fireEvent.change(notes, { target: { value: 'Keep this unsaved draft.' } });
    const grip = screen.getByRole('button', { name: /Reorder First Light, position 1 of 2/i });
    grip.focus();
    return { ride, other, inspector, notes, grip };
  }

  function liveReturnPayload(
    ride: ClassWithAccess,
    reverse = false,
    intensity: 'mod' | 'hard' = 'mod',
  ) {
    const payload = liveRunPayload([
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
      { classTrackId: 'ct-2', durationMs: 180000, title: 'Second Song' },
    ]);
    payload.class = { ...payload.class, id: ride.id, title: ride.title, totalDurationMs: 420000 };
    payload.sections = [];
    if (reverse) payload.tracks.reverse();
    let offset = 0;
    payload.tracks.forEach((entry, position) => {
      entry.position = position;
      entry.startOffsetMs = offset;
      if (entry.classTrackId === 'ct-1') entry.intensity = intensity;
      offset += entry.track.durationMs ?? 0;
    });
    return payload;
  }

  async function enterLivePreflight() {
    fireEvent.click(screen.getByRole('button', { name: /Run live/ }));
    await screen.findByRole('button', { name: 'Exit' });
  }

  it('reconciles a saved reorder on Exit after its earlier read completes during Live', async () => {
    const { ride, grip } = await openRefreshRide();
    const freshTracks = [makeClassTrack('ct-2', 0), makeClassTrack('ct-1', 1)];
    const heldRead = deferred<ClassTrack[]>();
    vi.mocked(api.listClassTracks)
      .mockReturnValueOnce(heldRead.promise)
      .mockResolvedValue(freshTracks);
    vi.mocked(api.getRunPayload).mockResolvedValue(liveReturnPayload(ride, true));
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    await enterLivePreflight();
    await act(async () => heldRead.resolve(freshTracks));
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    await screen.findByRole('button', { name: /Reorder First Light, position 2 of 2/ });
    expect(api.listClassTracks).toHaveBeenCalledTimes(3);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Ritmo Studio' }));
  });

  it.each(['during Live', 'after Exit'])(
    'reconciles a legitimate intensity write finishing %s',
    async (completion: string) => {
      const { ride, inspector } = await openRefreshRide();
      let stored: 'mod' | 'hard' = 'mod';
      const mutation = deferred<Awaited<ReturnType<typeof api.updateClassTrack>>>();
      vi.mocked(api.updateClassTrack).mockReturnValueOnce(mutation.promise);
      vi.mocked(api.listClassTracks).mockImplementation(async () => [
        { ...makeClassTrack('ct-1', 0), intensity: stored },
        makeClassTrack('ct-2', 1),
      ]);
      vi.mocked(api.getRunPayload).mockImplementation(async () =>
        liveReturnPayload(ride, false, stored),
      );
      fireEvent.click(within(inspector).getByRole('button', { name: 'Attack' }));
      await enterLivePreflight();
      expect(api.updateClassTrack).toHaveBeenCalledWith('ct-1', { intensity: 'hard' });
      if (completion === 'after Exit') {
        fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
        await screen.findByRole('heading', { name: 'Refresh ride' });
        // Allow the automatic return read to complete before the write, if one exists.
        await act(async () => {});
      }
      stored = 'hard';
      await act(async () => mutation.resolve({ ...makeClassTrack('ct-1', 0), intensity: stored }));
      if (completion === 'during Live')
        fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
      await waitFor(() =>
        expect(within(rowSelectButton('ct-1')!).getByLabelText('Intensity Attack')).toBeTruthy(),
      );
      expect(api.updateClassTrack).toHaveBeenCalledTimes(1);
      expect(api.listClassTracks).toHaveBeenCalledTimes(completion === 'after Exit' ? 3 : 2);
    },
  );

  it.each(['success', 'failure'])(
    'ignores delayed Live-return %s after switching classes',
    async (outcome: string) => {
      const { ride } = await openRefreshRide();
      const loadPayload = vi.mocked(api.getRunPayload).getMockImplementation()!;
      vi.mocked(api.getRunPayload).mockImplementation((id: string) =>
        id === ride.id ? Promise.resolve(liveReturnPayload(ride)) : loadPayload(id),
      );
      await enterLivePreflight();
      const returning = deferred<ClassTrack[]>();
      vi.mocked(api.listClassTracks).mockReturnValueOnce(returning.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
      await openClassFromClasses('Other ride');
      await screen.findByRole('heading', { name: 'Other ride' });
      await act(async () => {
        if (outcome === 'success') returning.resolve([makeClassTrack('ct-1', 0)]);
        else returning.reject(new Error('Obsolete Live return'));
      });
      expect(screen.queryByText(/Obsolete Live return/)).toBeNull();
      expect(screen.getByRole('button', { name: /Other song.*Artist/ })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Other ride' })).toBeTruthy();
    },
  );

  it('keeps a late write authoritative when its old Live-return read resolves afterward', async () => {
    const { ride, inspector } = await openRefreshRide();
    let stored: 'mod' | 'hard' = 'mod';
    const mutation = deferred<Awaited<ReturnType<typeof api.updateClassTrack>>>();
    vi.mocked(api.updateClassTrack).mockReturnValueOnce(mutation.promise);
    vi.mocked(api.getRunPayload).mockImplementation(async () =>
      liveReturnPayload(ride, false, stored),
    );
    fireEvent.click(within(inspector).getByRole('button', { name: 'Attack' }));
    await enterLivePreflight();
    const oldReturn = deferred<ClassTrack[]>();
    vi.mocked(api.listClassTracks)
      .mockReturnValueOnce(oldReturn.promise)
      .mockImplementation(async () => [
        { ...makeClassTrack('ct-1', 0), intensity: stored },
        makeClassTrack('ct-2', 1),
      ]);
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    stored = 'hard';
    await act(async () => mutation.resolve({ ...makeClassTrack('ct-1', 0), intensity: stored }));
    await waitFor(() =>
      expect(within(rowSelectButton('ct-1')!).getByLabelText('Intensity Attack')).toBeTruthy(),
    );
    await act(async () =>
      oldReturn.resolve([makeClassTrack('ct-1', 0), makeClassTrack('ct-2', 1)]),
    );
    expect(within(rowSelectButton('ct-1')!).getByLabelText('Intensity Attack')).toBeTruthy();
    expect(api.listClassTracks).toHaveBeenCalledTimes(3);
  });

  it('does not reconcile a retained selection when Live started from its overview', async () => {
    const { ride } = await openRefreshRide();
    vi.mocked(api.getRunPayload).mockResolvedValue(liveReturnPayload(ride));
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    const preflight = await screen.findByRole('button', { name: 'Preflight Refresh ride' });
    await waitFor(() => expect((preflight as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(preflight);
    await screen.findByRole('button', { name: 'Exit' });
    const reads = vi.mocked(api.listClassTracks).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    await screen.findByRole('heading', { name: 'Teach a class' });
    expect(api.listClassTracks).toHaveBeenCalledTimes(reads);
    expect(screen.queryByRole('navigation', { name: 'Class chooser' })).toBeNull();
  });

  it('returns OAuth Live entry to its overview without treating hydrated class data as suspended Builder', async () => {
    const ride = { ...makeClass('OAuth ride'), trackCount: 2, totalDurationMs: 420000 };
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.getClass).mockResolvedValue(ride);
    vi.mocked(api.listClassTracks).mockResolvedValue([
      makeClassTrack('ct-1', 0),
      makeClassTrack('ct-2', 1),
    ]);
    vi.mocked(api.getRunPayload).mockResolvedValue(liveReturnPayload(ride));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    rememberConnectionReturn({
      userId: 'me',
      destination: 'live',
      classId: ride.id,
      provider: 'soundcloud',
    });
    window.history.replaceState(null, '', '/?connected=soundcloud');
    renderDashboard();
    await screen.findByRole('button', { name: 'Exit' });
    const reads = vi.mocked(api.listClassTracks).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    await screen.findByRole('heading', { name: 'Teach a class' });
    expect(api.listClassTracks).toHaveBeenCalledTimes(reads);
    expect(screen.queryByRole('navigation', { name: 'Class chooser' })).toBeNull();
  });

  it('reconciles the suspended Builder after two pending Run live requests complete', async () => {
    const { ride } = await openRefreshRide();
    const first = deferred<RunPayload>();
    const second = deferred<RunPayload>();
    vi.mocked(api.getRunPayload)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const run = screen.getByRole('button', { name: /Run live/ });
    fireEvent.click(run);
    fireEvent.click(run);
    await act(async () => first.resolve(liveReturnPayload(ride)));
    await act(async () => second.resolve(liveReturnPayload(ride)));
    await screen.findByRole('button', { name: 'Exit' });
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('heading', { name: 'Refresh ride' })).toBeTruthy();
  });

  it('does not let an obsolete Run live response replace a newly selected class', async () => {
    const { ride } = await openRefreshRide();
    const pending = deferred<RunPayload>();
    vi.mocked(api.getRunPayload).mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: /Run live/ }));
    await openClassFromClasses('Other ride');
    await screen.findByRole('heading', { name: 'Other ride' });
    await act(async () => pending.resolve(liveReturnPayload(ride)));
    expect(screen.queryByRole('button', { name: 'Exit' })).toBeNull();
    expect(screen.getByRole('button', { name: /Other song.*Artist/ })).toBeTruthy();
  });

  it('does not enter Live from a pending overview request after navigating to Music', async () => {
    const { ride } = await openRefreshRide();
    vi.mocked(api.getRunPayload).mockResolvedValue(liveReturnPayload(ride));
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    const run = await screen.findByRole('button', { name: 'Preflight Refresh ride' });
    await waitFor(() => expect((run as HTMLButtonElement).disabled).toBe(false));
    const pending = deferred<RunPayload>();
    vi.mocked(api.getRunPayload).mockReturnValueOnce(pending.promise);
    fireEvent.click(run);
    fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    await act(async () => pending.resolve(liveReturnPayload(ride)));
    expect(screen.queryByRole('button', { name: 'Exit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Music' }).getAttribute('aria-current')).toBe('page');
  });

  it.each(['Live return', 'A-to-B-to-A'])(
    'owns a pending collection import retry across %s',
    async (transition: string) => {
      const candidates = ['One', 'Two'].map((title, index) => ({
        provider: 'spotify' as const,
        providerTrackId: `p2-import-${index}`,
        providerUri: null,
        title,
        artist: 'Artist',
        albumArtUrl: null,
        durationMs: 180000,
      }));
      const created = makeClass('Spotify likes');
      const other = makeClass('Import other ride');
      let stored: ClassTrack[] = [];
      const commit = deferred<Awaited<ReturnType<typeof api.importClassTracks>>>();
      let nextRows: ClassTrack[] = [];
      vi.mocked(api.listClasses).mockResolvedValue(page([created, other]));
      vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
      vi.mocked(api.listLikes).mockResolvedValue(candidates);
      vi.mocked(api.createClass).mockResolvedValue(created);
      vi.mocked(api.importTrack)
        .mockReset()
        .mockResolvedValueOnce({ id: 'imported-1' } as Awaited<ReturnType<typeof api.importTrack>>)
        .mockRejectedValueOnce(new Error('Resolve one track failed'))
        .mockResolvedValueOnce({ id: 'imported-2' } as Awaited<ReturnType<typeof api.importTrack>>);
      vi.mocked(api.importClassTracks).mockImplementation(
        async (_id: string, body: Parameters<typeof api.importClassTracks>[1]) => {
          const rows = body.orderedIds.map((id, position) => makeClassTrack(id, position));
          if (stored.length) {
            nextRows = rows;
            return commit.promise;
          }
          stored = rows;
          return rows;
        },
      );
      vi.mocked(api.listClassTracks)
        .mockReset()
        .mockImplementation(async (id: string) =>
          id === other.id ? [makeClassTrack('ct-import-other', 0)] : stored,
        );
      vi.mocked(api.getRunPayload)
        .mockReset()
        .mockImplementation(async (id: string) => {
          const payload = liveRunPayload(
            id === other.id
              ? [{ classTrackId: 'ct-import-other', durationMs: 60000, title: 'Import other song' }]
              : stored.map((row, index) => ({
                  classTrackId: row.id,
                  durationMs: 180000,
                  title: candidates[index]!.title,
                })),
          );
          payload.class = {
            ...payload.class,
            id,
            title: id === other.id ? other.title : created.title,
            totalDurationMs: payload.tracks.length * 180000,
          };
          payload.sections = [];
          payload.tracks.forEach((entry, index) => {
            entry.startOffsetMs = index * 180000;
          });
          return payload;
        });
      renderDashboard();
      fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
      const sheet = await pickLikedSongs();
      fireEvent.click(within(sheet).getByRole('button', { name: 'Create class' }));
      const retry = await screen.findByRole('button', { name: 'Retry 1 failed' });
      await screen.findByRole('heading', { name: 'Spotify likes' });
      fireEvent.click(retry);
      await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(2));
      if (transition === 'Live return') {
        await enterLivePreflight();
        fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
        await screen.findByRole('heading', { name: 'Spotify likes' });
        await act(async () => {});
      } else {
        await openClassFromClasses('Import other ride');
        await screen.findByRole('heading', { name: 'Import other ride' });
        await openClassFromClasses('Spotify likes');
        await screen.findByRole('heading', { name: 'Spotify likes' });
      }
      const readsBeforeCommit = vi.mocked(api.listClassTracks).mock.calls.length;
      stored = nextRows;
      await act(async () => commit.resolve(stored));
      await screen.findByText(/All 2 tracks imported/);
      if (transition === 'Live return') {
        await screen.findByRole('button', { name: /Reorder Two, position 2 of 2/ });
        expect(api.listClassTracks).toHaveBeenCalledTimes(readsBeforeCommit + 1);
      } else {
        expect(api.listClassTracks).toHaveBeenCalledTimes(readsBeforeCommit);
        expect(screen.queryByRole('button', { name: /Reorder Two/ })).toBeNull();
      }
    },
  );

  it('retains truthful Live-return warning through failed read retry, then recovers focus', async () => {
    const { ride } = await openRefreshRide();
    vi.mocked(api.getRunPayload).mockResolvedValue(liveReturnPayload(ride));
    await enterLivePreflight();
    vi.mocked(api.listClassTracks).mockRejectedValueOnce(new Error('Return read unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    await screen.findByText(/Back in Builder, but.*Return read unavailable/);
    fireEvent.click(rowSelectButton('ct-1')!);
    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });
    const notes = within(inspector).getByRole('textbox', { name: 'Creator notes' });
    fireEvent.change(notes, { target: { value: 'Draft typed after returning.' } });
    vi.mocked(api.listClassTracks).mockRejectedValueOnce(new Error('Retry read unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh class details' }));
    await screen.findByText(/Back in Builder, but.*Retry read unavailable/);
    expect(screen.queryByText(/Saved, but/)).toBeNull();
    const retry = screen.getByRole('button', { name: 'Refresh class details' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText(/Back in Builder, but/)).toBeNull());
    expect((notes as HTMLTextAreaElement).value).toBe('Draft typed after returning.');
    expect(document.activeElement).toBe(rowSelectButton('ct-1'));
  });

  async function startDeferredClassDelete() {
    const deletion = deferred<void>();
    vi.mocked(api.deleteClass).mockReset().mockReturnValueOnce(deletion.promise);
    fireEvent.click(screen.getByText('Class details'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this class' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete class' }));
    await waitFor(() => expect(api.deleteClass).toHaveBeenCalledTimes(1));
    return deletion;
  }

  function otherLivePayload(other: ClassWithAccess) {
    const payload = liveRunPayload([
      { classTrackId: 'ct-other', durationMs: 60000, title: 'Other song' },
    ]);
    payload.class = { ...payload.class, id: other.id, title: other.title, totalDurationMs: 60000 };
    payload.sections = [];
    return payload;
  }

  it.each(['Builder', 'overview'])(
    'preserves B’s pending %s Live request when an old A delete completes',
    async (origin: string) => {
      const { other } = await openRefreshRide();
      const deletion = await startDeferredClassDelete();
      await openClassFromClasses('Other ride');
      await screen.findByRole('heading', { name: 'Other ride' });
      let run: HTMLElement;
      if (origin === 'overview') {
        fireEvent.click(screen.getByRole('button', { name: 'Live' }));
        run = await screen.findByRole('button', { name: 'Preflight Other ride' });
        await waitFor(() => expect((run as HTMLButtonElement).disabled).toBe(false));
      } else run = screen.getByRole('button', { name: /Run live/ });
      const pending = deferred<RunPayload>();
      vi.mocked(api.getRunPayload).mockReturnValueOnce(pending.promise);
      fireEvent.click(run);
      vi.mocked(api.listClasses).mockResolvedValue(page([other]));
      await act(async () => deletion.resolve());
      await act(async () => pending.resolve(otherLivePayload(other)));
      await screen.findByRole('button', { name: 'Exit' });
      expect(screen.getByRole('heading', { name: 'Other ride' })).toBeTruthy();
    },
  );

  it.each(['current Builder', 'reopened Builder', 'overview'])(
    'rejects a deleted A’s pending Live request from %s',
    async (origin: string) => {
      const { ride, other } = await openRefreshRide();
      const deletion = await startDeferredClassDelete();
      if (origin === 'reopened Builder') {
        await openClassFromClasses('Other ride');
        await screen.findByRole('heading', { name: 'Other ride' });
        await openClassFromClasses('Refresh ride');
        await screen.findByRole('heading', { name: 'Refresh ride' });
      }
      let run: HTMLElement;
      if (origin === 'overview') {
        fireEvent.click(screen.getByRole('button', { name: 'Live' }));
        run = await screen.findByRole('button', { name: 'Preflight Refresh ride' });
        await waitFor(() => expect((run as HTMLButtonElement).disabled).toBe(false));
      } else run = screen.getByRole('button', { name: /Run live/ });
      const pending = deferred<RunPayload>();
      vi.mocked(api.getRunPayload).mockReturnValueOnce(pending.promise);
      fireEvent.click(run);
      vi.mocked(api.listClasses).mockResolvedValue(page([other]));
      await act(async () => deletion.resolve());
      await act(async () => pending.resolve(liveReturnPayload(ride)));
      expect(screen.queryByRole('button', { name: 'Exit' })).toBeNull();
      expect(screen.queryByRole('navigation', { name: 'Class chooser' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Refresh ride/ })).toBeNull();
    },
  );

  it('refills the library after deleting its last loaded class when older classes remain', async () => {
    const { other } = await openRefreshRide(false, true);
    const deletion = await startDeferredClassDelete();
    vi.mocked(api.listClasses).mockResolvedValue(page([other]));
    await act(async () => deletion.resolve());
    await screen.findByRole('button', { name: /^Other ride/ });
    expect(api.listClasses).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: /^Refresh ride/ })).toBeNull();
    expect(screen.queryByText('Your first class starts here')).toBeNull();
  });

  it('preserves B’s inspector draft, focus and scoped read warning when A deletion completes', async () => {
    const { other } = await openRefreshRide();
    const deletion = await startDeferredClassDelete();
    await openClassFromClasses('Other ride');
    await screen.findByRole('heading', { name: 'Other ride' });
    fireEvent.click(rowSelectButton('ct-other')!);
    const inspector = await screen.findByRole('region', { name: 'Track inspector for Other song' });
    const notes = within(inspector).getByRole('textbox', { name: 'Creator notes' });
    fireEvent.change(notes, { target: { value: 'Keep unrelated B draft.' } });
    vi.mocked(api.updateClassTrack).mockResolvedValue({
      ...makeClassTrack('ct-other', 0),
      intensity: 'hard',
    });
    vi.mocked(api.listClassTracks).mockRejectedValueOnce(new Error('B latest read unavailable'));
    fireEvent.click(within(inspector).getByRole('button', { name: 'Attack' }));
    await screen.findByText(/Saved, but.*B latest read unavailable/);
    notes.focus();
    vi.mocked(api.listClasses).mockResolvedValue(page([other]));
    await act(async () => deletion.resolve());
    expect(screen.getByRole('region', { name: 'Track inspector for Other song' })).toBe(inspector);
    expect((notes as HTMLTextAreaElement).value).toBe('Keep unrelated B draft.');
    expect(document.activeElement).toBe(notes);
    expect(screen.getByText(/Saved, but.*B latest read unavailable/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh class details' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Refresh ride/ })).toBeNull();
  });

  it('keeps the inspector and grip through rejected reorder, then retries one mutation', async () => {
    const { inspector, notes, grip } = await openRefreshRide();
    const mutation = deferred<Awaited<ReturnType<typeof api.reorderTracks>>>();
    vi.mocked(api.reorderTracks).mockReturnValueOnce(mutation.promise);
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    expect(grip.getAttribute('aria-label')).toContain('position 2 of 2');
    await act(async () => mutation.reject(new Error('Reorder denied')));
    expect(await screen.findByText('Reorder denied')).toBeTruthy();
    expect(grip.getAttribute('aria-label')).toContain('position 1 of 2');
    expect(document.activeElement).toBe(grip);
    expect((notes as HTMLTextAreaElement).value).toBe('Keep this unsaved draft.');
    expect(rowSelectButton('ct-1')?.getAttribute('aria-pressed')).toBe('true');
    expect(api.listClassTracks).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    expect(api.reorderTracks).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Reorder denied')).toBeNull();
    expect(screen.getByRole('region', { name: 'Track inspector for First Light' })).toBe(inspector);
    expect(document.activeElement).toBe(grip);
  });

  it('shows a reorder fallback without changing the assertive sentence', async () => {
    const { grip } = await openRefreshRide();
    vi.mocked(api.reorderTracks).mockRejectedValueOnce(new Error(''));
    fireEvent.keyDown(grip, { key: 'ArrowDown' });

    expect(await screen.findByText('Something went wrong.')).toBeTruthy();
    const announcement = screen.getByText(
      'Couldn’t reorder — “First Light” moved back to position 1 of 2.',
    );
    expect(announcement.textContent).toBe(
      'Couldn’t reorder — “First Light” moved back to position 1 of 2.',
    );
    expect(announcement.textContent).not.toContain('Something went wrong.');
  });

  it('announces saved-but-refresh-failed and retries reads without losing the draft', async () => {
    const { inspector, notes, grip } = await openRefreshRide();
    vi.mocked(api.listClassTracks).mockRejectedValueOnce(new Error('Latest read unavailable'));
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    const warning = await screen.findByText(/Saved, but.*Latest read unavailable/);
    expect(warning.closest('[role="status"]')).toBeTruthy();
    expect(document.activeElement).toBe(grip);
    expect((notes as HTMLTextAreaElement).value).toBe('Keep this unsaved draft.');
    expect(screen.getByRole('region', { name: 'Track inspector for First Light' })).toBe(inspector);
    const retry = screen.getByRole('button', { name: 'Refresh class details' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText(/Saved, but/)).toBeNull());
    expect(api.listClassTracks).toHaveBeenCalledTimes(3);
    expect(api.reorderTracks).toHaveBeenCalledTimes(1);
    expect((notes as HTMLTextAreaElement).value).toBe('Keep this unsaved draft.');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('restores retry focus to a surviving row after fresh detail removes the selected track', async () => {
    await openRefreshRide();
    vi.mocked(api.listClassTracks).mockRejectedValueOnce(new Error('Read unavailable'));
    fireEvent.keyDown(
      screen.getByRole('button', { name: /Reorder First Light, position 1 of 2/i }),
      { key: 'ArrowDown' },
    );
    await screen.findByText(/Saved, but/);
    vi.mocked(api.listClassTracks).mockResolvedValueOnce([makeClassTrack('ct-2', 0)]);
    vi.mocked(api.getRunPayload).mockResolvedValueOnce(
      liveRunPayload([{ classTrackId: 'ct-2', durationMs: 180000, title: 'Second Song' }]),
    );
    const retry = screen.getByRole('button', { name: 'Refresh class details' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText(/Saved, but/)).toBeNull());
    expect(rowSelectButton('ct-1')).toBeNull();
    expect(document.activeElement).toBe(rowSelectButton('ct-2'));
  });

  it.each(['switch', 'all classes', 'music'])(
    'does not publish a late refresh rejection after %s',
    async (leave: string) => {
      const { grip } = await openRefreshRide();
      const refresh = deferred<ClassTrack[]>();
      vi.mocked(api.listClassTracks).mockReturnValueOnce(refresh.promise);
      fireEvent.keyDown(grip, { key: 'ArrowDown' });
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
      if (leave === 'switch') {
        await openClassFromClasses('Other ride');
        await screen.findByRole('heading', { name: 'Other ride' });
      } else if (leave === 'music') {
        fireEvent.click(screen.getByRole('button', { name: 'Music' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      }
      await act(async () => refresh.reject(new Error('Obsolete read')));
      expect(screen.queryByText(/Obsolete read/)).toBeNull();
      if (leave === 'switch')
        expect(screen.getByRole('button', { name: /Other song.*Artist/ })).toBeTruthy();
      // The first workspace's controls have actually been unmounted.
      expect(grip.isConnected).toBe(false);
    },
  );

  it('ignores a prior workspace mutation completing after A-to-B-to-A', async () => {
    const { ride, grip } = await openRefreshRide();
    const mutation = deferred<Awaited<ReturnType<typeof api.reorderTracks>>>();
    vi.mocked(api.reorderTracks).mockReturnValueOnce(mutation.promise);
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    await openClassFromClasses('Other ride');
    await screen.findByRole('heading', { name: 'Other ride' });
    await openClassFromClasses('Refresh ride');
    await screen.findByRole('heading', { name: 'Refresh ride' });
    const readsBeforeCompletion = vi.mocked(api.listClassTracks).mock.calls.length;
    await act(async () => mutation.resolve([]));
    expect(api.listClassTracks).toHaveBeenCalledTimes(readsBeforeCompletion);
    expect(screen.getByRole('heading', { name: ride.title })).toBeTruthy();
    expect(screen.queryByText('Loading class…')).toBeNull();
  });

  it('keeps newer failed refresh ownership when an older silent success arrives', async () => {
    const { grip } = await openRefreshRide();
    const older = deferred<ClassTrack[]>();
    const newer = deferred<ClassTrack[]>();
    vi.mocked(api.listClassTracks)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const stalePayload = liveRunPayload([
      { classTrackId: 'ct-1', durationMs: 60000, title: 'Obsolete song title' },
    ]);
    vi.mocked(api.getRunPayload).mockResolvedValueOnce(stalePayload);
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(grip, { key: 'ArrowUp' });
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(3));
    await act(async () => newer.reject(new Error('Newest read unavailable')));
    await screen.findByText(/Newest read unavailable/);
    await act(async () => older.resolve([makeClassTrack('ct-1', 0)]));
    expect(screen.queryAllByText('Obsolete song title')).toHaveLength(0);
    expect(screen.getByText('2 tracks')).toBeTruthy();
    expect(screen.getByText('30:00 total')).toBeTruthy();
    expect(screen.getByText(/Newest read unavailable/)).toBeTruthy();
  });

  it('ignores an older rejection after the newest silent read succeeds', async () => {
    const { grip } = await openRefreshRide();
    const older = deferred<ClassTrack[]>();
    const newer = deferred<ClassTrack[]>();
    vi.mocked(api.listClassTracks)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const latest = liveRunPayload([
      { classTrackId: 'ct-2', durationMs: 180000, title: 'Second Song' },
      { classTrackId: 'ct-1', durationMs: 240000, title: 'Latest First Light' },
    ]);
    latest.class.totalDurationMs = 420000;
    vi.mocked(api.getRunPayload).mockResolvedValueOnce(latest).mockResolvedValueOnce(latest);
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(grip, { key: 'ArrowUp' });
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(3));
    await act(async () => newer.resolve([makeClassTrack('ct-2', 0), makeClassTrack('ct-1', 1)]));
    await screen.findByRole('region', { name: 'Track inspector for Latest First Light' });
    await act(async () => older.reject(new Error('Older failure')));
    expect(screen.queryByText(/Older failure/)).toBeNull();
    expect(
      screen.getByRole('region', { name: 'Track inspector for Latest First Light' }),
    ).toBeTruthy();
    expect(screen.getByText('2 tracks')).toBeTruthy();
    expect(screen.getByText('7:00 total')).toBeTruthy();
  });

  it('does not change Library aggregates from a silent response after switching away', async () => {
    const { grip } = await openRefreshRide();
    const older = deferred<ClassTrack[]>();
    const stalePayload = liveRunPayload([
      { classTrackId: 'ct-1', durationMs: 60000, title: 'Obsolete song' },
    ]);
    stalePayload.class.totalDurationMs = 60000;
    vi.mocked(api.listClassTracks).mockReturnValueOnce(older.promise);
    vi.mocked(api.getRunPayload).mockResolvedValueOnce(stalePayload);
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
    await openClassFromClasses('Other ride');
    await screen.findByRole('heading', { name: 'Other ride' });
    await act(async () => older.resolve([makeClassTrack('ct-1', 0)]));
    expect(screen.getByRole('button', { name: /Other song.*Artist/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
    expect((await screen.findAllByText('Cycle · 2 tracks · 30:00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Cycle · 1 track · 1:00')).toBeNull();
  });

  it('clears only the read warning when refresh recovers after an unrelated mutation error', async () => {
    const { grip } = await openRefreshRide();
    vi.mocked(api.listClassTracks).mockRejectedValueOnce(new Error('Read unavailable'));
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    await screen.findByText(/Saved, but/);
    fireEvent.click(screen.getByRole('button', { name: 'Show timeline' }));
    vi.mocked(api.updateClass).mockRejectedValueOnce(new Error('Timeline mutation denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Switch to free placement' }));
    await screen.findByText('Timeline mutation denied');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh class details' }));
    await waitFor(() => expect(screen.queryByText(/Saved, but/)).toBeNull());
    expect(screen.getByText('Timeline mutation denied')).toBeTruthy();
    expect(api.reorderTracks).toHaveBeenCalledTimes(1);
    expect(api.updateClass).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    'refreshes pending intensity after track switching (StrictMode %s)',
    async (strict: boolean) => {
      const { inspector } = await openRefreshRide(strict);
      const mutation = deferred<Awaited<ReturnType<typeof api.updateClassTrack>>>();
      vi.mocked(api.updateClassTrack).mockReturnValueOnce(mutation.promise);
      fireEvent.click(within(inspector).getByRole('button', { name: 'Attack' }));
      fireEvent.click(rowSelectButton('ct-2') as HTMLElement);
      await screen.findByRole('region', { name: 'Track inspector for Second Song' });
      expect(api.updateClassTrack).toHaveBeenCalledWith('ct-1', { intensity: 'hard' });
      await act(async () => mutation.resolve(makeClassTrack('ct-1', 0)));
      await waitFor(() => expect(api.listClassTracks).toHaveBeenCalledTimes(2));
      expect(screen.getByRole('region', { name: 'Track inspector for Second Song' })).toBeTruthy();
    },
  );

  it('says whether the inspector matches what is stored, and gates Save on a change', async () => {
    installClassWithTracks('Draft state ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassTrack).mockResolvedValue(makeClassTrack('ct-1', 0));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Draft state ride/ }));
    await screen.findByRole('heading', { name: 'Draft state ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });
    const saveButton = within(inspector).getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement;
    // Nothing typed yet: the panel says so, and Save has nothing to commit.
    expect(within(inspector).getByText(/nothing typed to save/i)).toBeTruthy();
    expect(saveButton.disabled).toBe(true);

    fireEvent.change(within(inspector).getByRole('textbox', { name: 'Creator notes' }), {
      target: { value: 'Hold the climb.' },
    });
    expect(within(inspector).getByText(/unsaved typing/i)).toBeTruthy();
    expect(saveButton.disabled).toBe(false);

    saveButton.focus();
    fireEvent.click(saveButton);
    const savedStatus = await within(inspector).findByText('Saved.');
    expect(document.activeElement).toBe(savedStatus);
    expect(saveButton.disabled).toBe(true);
  });

  it('seeds Track length from baseDurationMs and omits durationMsOverride when untouched', async () => {
    installClassWithTracks('Clip window ride', [
      {
        classTrackId: 'ct-1',
        durationMs: 365000,
        baseDurationMs: 420000,
        title: 'Seven Minute Song',
        clipStartMs: 25000,
        clipEndMs: 390000,
      },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassTrack).mockResolvedValue(
      makeClassTrack('ct-1', 0, { clipStartMs: 25000, clipEndMs: 390000 }),
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Clip window ride/ }));
    await screen.findByRole('heading', { name: 'Clip window ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for Seven Minute Song',
    });
    const lengthField = within(inspector).getByRole('textbox', { name: /Track length/ });
    expect((lengthField as HTMLInputElement).value).toBe('7:00');
    expect(
      (within(inspector).getByLabelText('Clip start (minutes:seconds)') as HTMLInputElement).value,
    ).toBe('0:25');
    expect(
      (within(inspector).getByLabelText('Clip end (minutes:seconds)') as HTMLInputElement).value,
    ).toBe('6:30');

    fireEvent.change(within(inspector).getByRole('textbox', { name: 'Creator notes' }), {
      target: { value: 'Check the climb cue.' },
    });
    fireEvent.click(within(inspector).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.updateClassTrack).mock.calls[0]?.[1]).toEqual({
      intensity: 'mod',
      displayBpmOverride: null,
      displayRpm: null,
      holdCount: null,
      clipEndMs: 390000,
      notes: 'Check the climb cue.',
    });
    expect(vi.mocked(api.updateClassTrack).mock.calls[0]?.[1]).not.toHaveProperty(
      'durationMsOverride',
    );
  });

  it('omits durationMsOverride on an untouched save even when the source duration is not a round second', async () => {
    // Real provider durations (Spotify/Apple Music/SoundCloud) are rarely exact
    // seconds. The "Track length" field only expresses m:ss, so an untouched save
    // must compare at the same rounded granularity or it manufactures an override.
    installClassWithTracks('Odd duration ride', [
      {
        classTrackId: 'ct-1',
        durationMs: 419980,
        baseDurationMs: 419980,
        title: 'Odd Duration Song',
      },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassTrack).mockResolvedValue(makeClassTrack('ct-1', 0));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Odd duration ride/ }));
    await screen.findByRole('heading', { name: 'Odd duration ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for Odd Duration Song',
    });
    const lengthField = within(inspector).getByRole('textbox', { name: /Track length/ });
    expect((lengthField as HTMLInputElement).value).toBe('6:59');

    fireEvent.change(within(inspector).getByRole('textbox', { name: 'Creator notes' }), {
      target: { value: 'Check the climb cue.' },
    });
    fireEvent.click(within(inspector).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateClassTrack).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.updateClassTrack).mock.calls[0]?.[1]).not.toHaveProperty(
      'durationMsOverride',
    );
  });

  it('sends durationMsOverride only when Track length is intentionally changed', async () => {
    installClassWithTracks('Length edit ride', [
      {
        classTrackId: 'ct-1',
        durationMs: 365000,
        baseDurationMs: 420000,
        title: 'Seven Minute Song',
        clipStartMs: 25000,
        clipEndMs: 390000,
      },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassTrack).mockResolvedValue(
      makeClassTrack('ct-1', 0, {
        clipStartMs: 25000,
        clipEndMs: 390000,
        durationMsOverride: 360000,
      }),
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Length edit ride/ }));
    await screen.findByRole('heading', { name: 'Length edit ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for Seven Minute Song',
    });
    fireEvent.change(within(inspector).getByRole('textbox', { name: /Track length/ }), {
      target: { value: '6:00' },
    });
    fireEvent.click(within(inspector).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.updateClassTrack).toHaveBeenCalledWith(
        'ct-1',
        expect.objectContaining({ durationMsOverride: 360000 }),
      ),
    );
  });

  it('commits a zone on the click, and typed fields on Enter', async () => {
    installClassWithTracks('Scoring pass ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassTrack).mockResolvedValue(makeClassTrack('ct-1', 0));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Scoring pass ride/ }));
    await screen.findByRole('heading', { name: 'Scoring pass ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });

    // Scoring is the act this panel exists for: one click, no trip to Save.
    fireEvent.click(within(inspector).getByRole('button', { name: 'Attack' }));
    await waitFor(() =>
      expect(api.updateClassTrack).toHaveBeenCalledWith('ct-1', { intensity: 'hard' }),
    );
    expect(await within(inspector).findByText('✓ Saved')).toBeTruthy();
    // ...and it only sent the zone, so it can't commit half-typed text with it.
    expect(vi.mocked(api.updateClassTrack).mock.calls[0]?.[1]).toEqual({ intensity: 'hard' });

    // Typed fields still commit deliberately — from the keyboard, not only the button.
    vi.mocked(api.updateClassTrack).mockClear();
    // BPM is the first number field; RPM and holds live under Advanced.
    const bpm = within(inspector).getAllByRole('spinbutton')[0]!;
    fireEvent.change(bpm, { target: { value: '128' } });
    fireEvent.keyDown(bpm, { key: 'Enter' });
    await waitFor(() =>
      expect(api.updateClassTrack).toHaveBeenCalledWith(
        'ct-1',
        expect.objectContaining({ displayBpmOverride: 128 }),
      ),
    );
    expect(await within(inspector).findByText('Saved.')).toBeTruthy();
  });

  it('puts a zone back when its write fails, instead of showing a value that did not land', async () => {
    installClassWithTracks('Zone failure ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassTrack).mockRejectedValue(new Error('zone save failed'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Zone failure ride/ }));
    await screen.findByRole('heading', { name: 'Zone failure ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });
    fireEvent.click(within(inspector).getByRole('button', { name: 'Attack' }));

    expect(await within(inspector).findByText('zone save failed')).toBeTruthy();
    // Back to the stored zone (the fixture's 'mod' → Z2 Push), not the one that failed.
    await waitFor(() =>
      expect(
        within(inspector).getByRole('button', { name: 'Push' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    );
    expect(
      within(inspector).getByRole('button', { name: 'Attack' }).getAttribute('aria-pressed'),
    ).toBe('false');
  });

  it('explains the zone words and what an empty BPM box falls back to', async () => {
    installClassWithTracks('Vocabulary ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Vocabulary ride/ }));
    await screen.findByRole('heading', { name: 'Vocabulary ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });
    // Z0–Z4 are codes until the panel says what the selected one means.
    expect(within(inspector).getByText(/Selected: Z2 Push — steady working effort/)).toBeTruthy();
    // "Display BPM override" named a column; the help names the consequence of
    // leaving the box empty (the fixture track resolves to 120 BPM).
    expect(within(inspector).getByText(/Blank uses the track’s own 120 BPM/)).toBeTruthy();
  });

  it('keeps a failed scoring save local, visible, and editable', async () => {
    installClassWithTracks('Save failure ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassTrack).mockRejectedValue(new Error('save timed out'));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Save failure ride/ }));
    await screen.findByRole('heading', { name: 'Save failure ride' });
    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });
    const notes = within(inspector).getByRole('textbox', { name: 'Creator notes' });
    fireEvent.change(notes, { target: { value: 'Do not lose this draft.' } });
    fireEvent.click(within(inspector).getByRole('button', { name: 'Save' }));

    expect(await within(inspector).findByText('save timed out')).toBeTruthy();
    expect((notes as HTMLTextAreaElement).value).toBe('Do not lose this draft.');
    expect(rowSelectButton('ct-1')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('returns focus to the nearest remaining track after removing one', async () => {
    installClassWithTracks('Focus ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
      { classTrackId: 'ct-2', durationMs: 180000, title: 'Second Song' },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Focus ride/ }));
    await screen.findByRole('heading', { name: 'Focus ride' });

    // Open the inspector for the first track via its row control (the same button
    // that carries the data-track-select-id focus anchor).
    const firstRow = rowSelectButton('ct-1');
    expect(firstRow).not.toBeNull();
    fireEvent.click(firstRow as HTMLElement);

    const removeTrack = await screen.findByRole('button', { name: 'Remove track' });
    expect(removeTrack.querySelector('svg')).toBeTruthy();
    expect(removeTrack.textContent).toContain('Remove track');
    fireEvent.click(removeTrack);

    // Removing the first track lands focus on the track that slides into its slot
    // (the second), not on <body>.
    await waitFor(() => {
      expect(document.activeElement).toBe(rowSelectButton('ct-2'));
    });
    expect(document.activeElement).not.toBe(document.body);
  });

  it('returns focus to the inspector placeholder after removing the last track', async () => {
    installClassWithTracks('Solo ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'Only Song' },
    ]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Solo ride/ }));
    await screen.findByRole('heading', { name: 'Solo ride' });

    fireEvent.click(rowSelectButton('ct-1') as HTMLElement);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove track' }));

    // With no tracks left, focus moves to the (now focusable) inspector placeholder
    // rather than falling to <body>.
    const placeholderText = await screen.findByText(/Select a song in Playback order/);
    const placeholder = placeholderText.parentElement as HTMLElement;
    await waitFor(() => {
      expect(document.activeElement).toBe(placeholder);
    });
    expect(document.activeElement).not.toBe(document.body);
  });

  it('focuses the newly added track row after adding a track manually', async () => {
    installClassWithTracks('Addition ride', []);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Addition ride/ }));
    await screen.findByRole('heading', { name: 'Addition ride' });

    // Open the sourcing task and its manual-entry disclosure.
    fireEvent.click(screen.getByRole('button', { name: 'Manual track' }));

    // Fill the manual track form
    fireEvent.change(screen.getByRole('textbox', { name: 'Track title' }), {
      target: { value: 'New Banger' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Track artist' }), {
      target: { value: 'The Artist' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add track' }));

    // Wait for the new row to appear and take focus
    await waitFor(() => {
      expect(document.activeElement).toBe(rowSelectButton('ct-added'));
    });
    expect(document.activeElement).not.toBe(document.body);
  });

  it('opens the first track’s cue box from readiness Write the first cue', async () => {
    installClassWithTracks('Cue handoff ride', [
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
      { classTrackId: 'ct-2', durationMs: 180000, title: 'Second Song' },
    ]);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Cue handoff ride/ }));
    await screen.findByRole('heading', { name: 'Cue handoff ride' });

    fireEvent.click(screen.getByRole('button', { name: 'Write the first cue' }));

    const inspector = await screen.findByRole('region', {
      name: 'Track inspector for First Light',
    });
    const cueField = await within(inspector).findByRole('textbox', { name: 'Move name' });
    await waitFor(() => expect(document.activeElement).toBe(cueField));
  });
});

const planBlock = (id: string, position: number, label: string): ClassPlanBlock => ({
  id,
  classId: 'class-1',
  recipeBlockKey: `cycle_${position}`,
  position,
  segmentType: 'climb',
  label,
  targetDurationMs: 360_000,
  intensity: 'mod',
  teachingGoal: 'Goal',
  movementFocus: 'Focus',
  guidance: {
    kind: 'cycle',
    posture: 'seated',
    cadenceMinRpm: 80,
    cadenceMaxRpm: 95,
    rpeMin: 4,
    rpeMax: 6,
  },
  createdAt: 1,
  updatedAt: 1,
});

describe('Dashboard plan-first next step', () => {
  const firstBlock = planBlock('00000000-0000-4000-8000-0000000000b1', 0, 'Arrive');
  const secondBlock = planBlock('00000000-0000-4000-8000-0000000000b2', 1, 'Climb');
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

  afterEach(() => {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  });

  it('leads a 0-track scaffold with the plan, not Live chrome or stack Add music', async () => {
    const ride = { ...makeClass('Plan ride'), scaffoldRecipeId: 'cycle_45_v1' as const };
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockResolvedValue(liveRunPayload([]));
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([firstBlock, secondBlock]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.getClassShelfPayload).mockResolvedValue(liveRunPayload([]));
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Plan ride') }));
    await screen.findByRole('heading', { name: 'Plan ride' });

    const choose = await screen.findByRole('button', {
      name: 'Choose music for Block 1 · Arrive',
    });
    await waitFor(() => expect(document.activeElement).toBe(choose));
    expect(screen.getAllByText('2 blocks still need music').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('button', { name: 'Add music' })).toBeNull();
    expect(screen.queryByText(/Start this class any way you like/)).toBeNull();
    expect(screen.queryByText(/What Live needs from this class/)).toBeNull();
    expect(screen.queryByLabelText('Class Pulse')).toBeNull();
    expect(screen.getByRole('button', { name: /run live/i }).className).not.toMatch(
      /rf-btn-primary/,
    );

    fireEvent.click(choose);
    const destCard = document.getElementById(`plan-block-card-${firstBlock.id}`);
    expect(destCard).not.toBeNull();
    const picker = await within(destCard as HTMLElement).findByRole('region', {
      name: /Choose music for Block 1 · Arrive/,
    });
    expect((await within(picker).findByLabelText('Track destination')).textContent).toMatch(
      /Block 1 · Arrive/,
    );
    expect(scrollIntoView).toHaveBeenCalled();
    expect(
      within(destCard as HTMLElement).getByRole('button', { name: 'Close music' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add music' })).toBeNull();
    expect(destCard?.contains(picker)).toBe(true);
  });

  it('opens class-level playlist import from a scaffold without assigning a block', async () => {
    const ride = { ...makeClass('Plan ride'), scaffoldRecipeId: 'cycle_45_v1' as const };
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockResolvedValue(liveRunPayload([]));
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([firstBlock, secondBlock]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    HTMLElement.prototype.scrollIntoView = vi.fn();

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Plan ride') }));
    const header = await screen.findByRole('region', { name: 'Class builder' });
    const open = within(header).getByRole('button', { name: 'Add a playlist' });
    expect(screen.getAllByRole('button', { name: 'Add a playlist' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Import a playlist as song blocks' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add music' })).toBeNull();
    expect(screen.queryByText(/Adds after your current/)).toBeNull();
    fireEvent.click(open);
    const region = await screen.findByRole('region', { name: /Add music to Plan ride/ });
    expect(
      await within(region).findByRole('button', { name: 'Import Playlist URL', pressed: true }),
    ).toBeTruthy();
    expect(within(region).getByLabelText('Playlist URL')).toBeTruthy();
    expect(within(region).getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(region.closest('[id^="plan-block-card-"]')).toBeNull();
  });

  it('shows Add a playlist on a non-recipe class after the first import', async () => {
    const ride = makeClass('Imported ride');
    const song = planBlock('00000000-0000-4000-8000-0000000000c1', 0, 'Baianá');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([makeClassTrack('ct-1', 0)]);
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 180_000, title: 'Baianá' }]),
    );
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([song]);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Imported ride') }));
    await screen.findByRole('heading', { name: 'Imported ride' });
    const header = await screen.findByRole('region', { name: 'Class builder' });
    const playlist = await within(header).findByRole('button', { name: 'Add a playlist' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add music' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Import a playlist as song blocks' })).toBeNull();
    const note = within(header).getByText('Adds after your current 1 song');
    expect(playlist.parentElement).toBe(note.parentElement);
    expect(within(header).getByRole('heading', { name: 'Imported ride' })).toBeTruthy();
    expect(within(header).getByText('Cycle')).toBeTruthy();
    const playback = screen.getByRole('heading', { name: 'Playback order' });
    expect(playback.parentElement?.parentElement?.contains(playlist)).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Add a playlist' }));
    const region = await screen.findByRole('region', { name: /Add music to Imported ride/ });
    expect(within(region).getByLabelText('Playlist URL')).toBeTruthy();
    expect(within(region).getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(region.closest('[id^="plan-block-card-"]')).toBeNull();
  });

  it('shows one Add a playlist button on a recipe class that already has tracks', async () => {
    const ride = { ...makeClass('Recipe ride'), scaffoldRecipeId: 'cycle_45_v1' as const };
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([
      makeClassTrack('ct-1', 0),
      makeClassTrack('ct-2', 1),
    ]);
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([
        { classTrackId: 'ct-1', durationMs: 180_000, title: 'Baianá' },
        { classTrackId: 'ct-2', durationMs: 180_000, title: 'Night Drive' },
      ]),
    );
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([firstBlock, secondBlock]);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Recipe ride') }));
    await screen.findByRole('heading', { name: 'Recipe ride' });
    const header = await screen.findByRole('region', { name: 'Class builder' });
    const playlist = within(header).getByRole('button', { name: 'Add a playlist' });
    expect(screen.getAllByRole('button', { name: 'Add a playlist' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Import a playlist as song blocks' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add music' })).toBeNull();
    const note = within(header).getByText('Adds after your current 2 songs');
    expect(playlist.parentElement).toBe(note.parentElement);
    expect(screen.queryByRole('navigation', { name: 'Class chooser' })).toBeNull();
  });

  it('hides Add a playlist without edit access', async () => {
    const ride = makeClass('View ride', 'view', 'me');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([makeClassTrack('ct-1', 0)]);
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 180_000, title: 'Baianá' }]),
    );
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([firstBlock]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('View ride') }));
    await screen.findByRole('heading', { name: 'View ride' });
    expect(screen.queryByRole('button', { name: 'Add a playlist' })).toBeNull();
    expect(screen.queryByText(/Adds after your current/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import a playlist as song blocks' })).toBeNull();
  });

  it('updates an open music picker destination when its block is renamed', async () => {
    const ride = { ...makeClass('Plan ride'), scaffoldRecipeId: 'cycle_45_v1' as const };
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockResolvedValue(liveRunPayload([]));
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([firstBlock, secondBlock]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateClassPlanBlock).mockResolvedValue({
      ...firstBlock,
      label: 'Cadence climb',
    });
    HTMLElement.prototype.scrollIntoView = vi.fn();

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Plan ride') }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Choose music for Block 1 · Arrive' }),
    );
    expect(
      await screen.findByRole('region', { name: /Choose music for Block 1 · Arrive/ }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Block 1 · Arrive' }));
    fireEvent.change(screen.getByLabelText('Block name'), {
      target: { value: 'Cadence climb' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(api.updateClassPlanBlock).toHaveBeenCalledWith(firstBlock.id, {
      label: 'Cadence climb',
    });
    const picker = await screen.findByRole('region', {
      name: /Choose music for Block 1 · Cadence climb/,
    });
    expect((await within(picker).findByLabelText('Track destination')).textContent).toMatch(
      /Block 1 · Cadence climb/,
    );
  });

  it('gives Run live the primary action when the filled plan runs over time', async () => {
    const ride = { ...makeClass('Over-time ride'), scaffoldRecipeId: 'cycle_45_v1' as const };
    const assigned = { ...makeClassTrack('ct-1', 0), planBlockId: firstBlock.id };
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([assigned]);
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 540_000, title: 'Long climb' }]),
    );
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([firstBlock]);
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Over-time ride') }));
    await screen.findByText('Block 1 is 3:00 over');
    const run = screen.getByRole('button', { name: /run live/i });
    expect(run).toHaveProperty('disabled', false);
    expect(run.className).toContain('rf-btn-primary');
    expect(screen.getByRole('button', { name: 'Add block' }).className).not.toContain(
      'rf-btn-primary',
    );
  });

  it('stays on the next empty block after the first assign and keeps Pulse off', async () => {
    const ride = { ...makeClass('Mid-build ride'), scaffoldRecipeId: 'cycle_45_v1' as const };
    const assigned = { ...makeClassTrack('ct-1', 0), planBlockId: firstBlock.id };
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockResolvedValue([assigned]);
    vi.mocked(api.getRunPayload).mockResolvedValue(
      liveRunPayload([{ classTrackId: 'ct-1', durationMs: 180_000, title: 'Baianá' }]),
    );
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([firstBlock, secondBlock]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.searchProvider).mockResolvedValue([
      {
        provider: 'soundcloud',
        providerTrackId: 'tr-1',
        providerUri: null,
        title: 'Instinct',
        artist: 'Artist',
        albumArtUrl: null,
        durationMs: 240_000,
      },
    ]);
    vi.mocked(api.importTrack).mockResolvedValue({ id: 'track-added' } as Awaited<
      ReturnType<typeof api.importTrack>
    >);
    vi.mocked(api.addTrack).mockResolvedValue({
      ...makeClassTrack('ct-added', 1),
      planBlockId: secondBlock.id,
    });
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Mid-build ride') }));
    await screen.findByRole('heading', { name: 'Mid-build ride' });
    expect((await screen.findAllByText('Block 2 still needs music')).length).toBeGreaterThanOrEqual(
      1,
    );
    expect(screen.queryByLabelText('Class Pulse')).toBeNull();
    // One run rule (RF-133): the timeline can run, so the empty block is guidance.
    // Run live stays enabled, but the plan step keeps the one copper (RF-135).
    const run = screen.getByRole('button', { name: /run live/i });
    expect(run).toHaveProperty('disabled', false);
    expect(run.className).not.toMatch(/rf-btn-primary/);
    expect(screen.queryByRole('button', { name: 'Add music' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Choose music for Block 2 · Climb' }));
    const destCard = document.getElementById(`plan-block-card-${secondBlock.id}`);
    expect(destCard).not.toBeNull();
    const picker = await within(destCard as HTMLElement).findByRole('region', {
      name: /Choose music for Block 2 · Climb/,
    });
    const search = await within(picker).findByRole('searchbox');
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'instinct' } });
    fireEvent.click(await within(picker).findByRole('button', { name: 'Add Instinct by Artist' }));

    await waitFor(() => expect(api.addTrack).toHaveBeenCalled());
    expect(within(destCard as HTMLElement).getByLabelText('Track destination').textContent).toMatch(
      /Block 2 · Climb/,
    );
    expect(within(picker).getByRole('button', { name: 'Instinct — Added' })).toBeTruthy();
    expect(screen.queryByLabelText('Class Pulse')).toBeNull();
    expect(screen.getByText('Track inspector')).toBeTruthy();
    expect(document.getElementById(`plan-block-card-${secondBlock.id}`)?.contains(picker)).toBe(
      true,
    );
    expect(scrollIntoView).toHaveBeenCalled();
  });
});

describe('Dashboard failure copy', () => {
  const profile = {
    id: 'me',
    email: 'tester@example.com',
    displayName: 'Tester',
    imageUrl: null,
    createdAt: 1,
    updatedAt: 1,
  } as const;

  async function showLoadMoreFailure(reason: unknown, expected: string) {
    vi.mocked(api.listClasses)
      .mockResolvedValueOnce({ items: [makeClass('Morning ride')], nextCursor: 'page-2' })
      .mockRejectedValueOnce(reason);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Load more classes' }));

    expect(await screen.findByText(expected)).toBeTruthy();
    expect(screen.queryByText('Class library unavailable')).toBeNull();
    expect(screen.getAllByRole('button', { name: /Morning ride/ }).length).toBeGreaterThan(0);
  }

  it('shows the load-more fallback for a non-Error on a populated list', async () => {
    // A thrown string is kept by errMessage. A non-Error object is the blank case.
    await showLoadMoreFailure({ code: 'down' }, 'Something went wrong.');
  });

  it('shows the load-more fallback for an empty Error on a populated list', async () => {
    await showLoadMoreFailure(new Error(''), 'Something went wrong.');
  });

  it('keeps a load-more Error message on a populated list', async () => {
    await showLoadMoreFailure(new Error('page two failed'), 'page two failed');
  });

  async function failProfileSave(reason: unknown) {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.updateMe).mockRejectedValueOnce(reason);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save profile' })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    return screen.findByRole('alert');
  }

  it('shows the profile-save fallback for a non-Error', async () => {
    const alert = await failProfileSave({ code: 'down' });
    expect(alert.textContent).toContain('Profile was not changed');
    expect(alert.textContent).toContain('Something went wrong.');
    expect(alert.textContent).not.toContain('undefined');
  });

  it('shows the profile-save fallback for an empty Error', async () => {
    const alert = await failProfileSave(new Error(''));
    expect(alert.textContent).toContain('Profile was not changed');
    expect(alert.textContent).toContain('Something went wrong.');
  });

  it('keeps a profile-save Error message', async () => {
    const alert = await failProfileSave(new Error('save offline'));
    expect(alert.textContent).toContain('Profile was not changed');
    expect(alert.textContent).toContain('save offline');
    expect(alert.textContent).not.toContain('Something went wrong.');
  });

  async function openFailedDetail(reason: unknown) {
    const ride = makeClass('Broken ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    vi.mocked(api.listClassTracks).mockRejectedValueOnce(reason);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Broken ride/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent?.trim().length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    return alert;
  }

  it('shows the class-detail fallback for a non-Error', async () => {
    const alert = await openFailedDetail({ code: 'down' });
    expect(within(alert).getByText('Could not load this class.')).toBeTruthy();
  });

  it('shows the class-detail fallback for an empty Error and not a blank alert', async () => {
    const alert = await openFailedDetail(new Error(''));
    expect(within(alert).getByText('Could not load this class.')).toBeTruthy();
  });

  it('keeps a class-detail Error message', async () => {
    const alert = await openFailedDetail(new Error('detail boom'));
    expect(within(alert).getByText('detail boom')).toBeTruthy();
  });

  it('shows playlist and likes shelf labels when those loads throw a non-Error', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listPlaylists).mockRejectedValue('playlist-down');
    vi.mocked(api.listLikes).mockRejectedValue('likes-down');

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');

    expect(await screen.findByText('Playlists unavailable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    expect(await screen.findByText('Likes unavailable')).toBeTruthy();
    expect(screen.queryByText('playlist-down')).toBeNull();
    expect(screen.queryByText('likes-down')).toBeNull();
    expect(screen.queryByText('undefined')).toBeNull();
  });

  it('keeps the canned profile sentence and an ACC code for a non-Error', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockRejectedValue('profile-down');
    vi.mocked(api.listConnections).mockResolvedValue([]);

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    expect(
      await screen.findByText(/Ritmo could not read the profile\. Reference ACC-[0-9A-Z]+\./),
    ).toBeTruthy();
    expect(screen.queryByText('undefined')).toBeNull();
    expect(screen.queryByText('profile-down')).toBeNull();
  });

  it('keeps the canned connections sentence and a CONN code for a non-Error', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.getMe).mockResolvedValue(profile);
    vi.mocked(api.listConnections).mockRejectedValue('conn-down');

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));

    expect(
      await screen.findByText(
        /Ritmo could not read music connections\. Reference CONN-[0-9A-Z]+\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText('undefined')).toBeNull();
    expect(screen.queryByText('conn-down')).toBeNull();
  });
});

describe('Dashboard loading and load-error states', () => {
  it('shows a labelled skeleton, not a sentence, while the builder loads', async () => {
    const ride = makeClass('Slow ride');
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.listClassTracks).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.getRunPayload).mockReturnValue(new Promise(() => {}));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: /^Slow ride/ }));

    expect(await screen.findByRole('status', { name: 'Loading class' })).toBeTruthy();
    expect(screen.queryByText('Loading class…')).toBeNull();
  });

  it('shows a labelled skeleton while music connections load', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockReturnValue(new Promise(() => {}));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));

    expect(await screen.findByRole('status', { name: 'Checking music connections' })).toBeTruthy();
    expect(screen.queryByText('Checking music connections…')).toBeNull();
  });

  it('shows a labelled skeleton on the Live tab while classes load', async () => {
    vi.mocked(api.listClasses).mockReturnValue(new Promise(() => {}));

    renderDashboard();
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));

    expect(await screen.findByRole('status', { name: 'Loading classes' })).toBeTruthy();
    expect(screen.queryByText('Loading classes…')).toBeNull();
  });

  it('shows the recovery card with Retry when the Live tab cannot read classes', async () => {
    vi.mocked(api.listClasses)
      .mockRejectedValueOnce(new Error('list offline'))
      .mockResolvedValue(page([]));

    renderDashboard();
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: "Your classes didn't load." })).toBeTruthy();
    expect(screen.queryByText(/No classes with tracks yet/)).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect((await screen.findAllByText(/No classes with tracks yet/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.listClasses).toHaveBeenCalledTimes(2);
  });
});

type LikesQuery = { cursor?: string; q?: string };

describe('Music Songs paging and search (RF-132)', () => {
  const song = (id: string, title = `Song ${id}`, provider: Provider = 'spotify') => ({
    provider,
    providerTrackId: id,
    providerUri: null,
    title,
    artist: 'Artist',
    albumArtUrl: null,
    durationMs: 180000,
  });

  async function openSongs(service: string) {
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService(service);
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
  }

  // RF-264: the search autoload tests run its debounce and per-minute window on fake
  // timers (started after the first page loads) instead of waiting seconds for real, so
  // they are fast and cannot flake on a slow runner. Testing Library's waitFor does not
  // tick Vitest's fake clock, so these tests advance it and then read the page.
  afterEach(() => {
    vi.useRealTimers();
  });
  // Each step is its own act(), so React commits the render (and the effect that sets the
  // next timer) before the clock moves again, as it does in a browser.
  async function advance(ms: number, step = 100) {
    for (let left = ms; left > 0; left -= step) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(Math.min(step, left));
      });
    }
    if (ms <= 0) await act(async () => {});
  }
  // RF-270: tick the fake clock until what the test needs is on screen, instead of a fixed
  // wait that is either too short on a slow runner or longer than the test needs.
  async function advanceUntil(done: () => boolean, limitMs = 5_000, step = 100) {
    for (let spent = 0; !done() && spent < limitMs; spent += step) await advance(step, step);
    expect(done()).toBe(true);
  }
  const cursorRequests = () =>
    vi
      .mocked(api.listLikesPage)
      .mock.calls.filter((call: unknown[]) => (call[1] as LikesQuery | undefined)?.cursor);

  it('labels the provider-order sort "Library order", not Recents', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikes).mockResolvedValue([song('1', 'Levels')]);

    await openSongs('Spotify');
    const sort = await screen.findByRole('group', { name: 'Sort' });
    expect(within(sort).getByRole('button', { name: 'Library order' })).toBeTruthy();
    expect(within(sort).queryByRole('button', { name: 'Recents' })).toBeNull();
    expect(
      within(sort).getByRole('button', { name: 'Library order' }).getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('loads the next page with the provider cursor and appends it', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) =>
        options.cursor === 'cursor-1'
          ? { items: [song('2', 'Second Page Song')], nextCursor: null }
          : { items: [song('1', 'First Page Song')], nextCursor: 'cursor-1' },
    );

    await openSongs('Spotify');
    expect(await screen.findByText('First Page Song')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));

    expect(await screen.findByText('Second Page Song')).toBeTruthy();
    expect(screen.getByText('First Page Song')).toBeTruthy();
    expect(api.listLikesPage).toHaveBeenCalledWith('spotify', { cursor: 'cursor-1' });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull(),
    );
  });

  it('does not say there are no liked songs over Load more on an empty first page (RF-249)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) =>
        options.cursor === 'cursor-1'
          ? { items: [song('2', 'Second Page Song')], nextCursor: null }
          : { items: [], nextCursor: 'cursor-1' },
    );

    await openSongs('Spotify');
    const more = await screen.findByRole('button', { name: 'Load more songs' });
    // More songs sit behind the empty page, so the library is not known to be empty.
    const loadedYet = screen.getByText('No liked songs loaded yet');
    // RF-249 line 36: like its sibling "No liked songs", this empty-likes line has no period.
    expect(loadedYet.textContent).not.toMatch(/[.…]$/);
    expect(screen.queryByText('No liked songs')).toBeNull();

    fireEvent.click(more);
    expect(await screen.findByText('Second Page Song')).toBeTruthy();
    expect(screen.queryByText('No liked songs loaded yet')).toBeNull();
  });

  it('still says No liked songs when the empty first page is the last (RF-249)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikesPage).mockResolvedValue({ items: [], nextCursor: null });

    await openSongs('Spotify');
    const empty = await screen.findByText('No liked songs');
    expect(empty.textContent).not.toMatch(/[.…]$/);
    expect(screen.queryByRole('button', { name: 'Load more songs' })).toBeNull();
    expect(screen.queryByText('No liked songs loaded yet')).toBeNull();
  });

  // RF-249 line 32: nothing wired the first page's loading flag into the Songs note or the
  // search autoload. A query typed while the first page loads must not read as a search
  // that is running, and must send nothing until the first page brings its cursor.
  it('shows Loading songs and neither notes nor autoloads a typed search while the first page loads (RF-249)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    const firstPage = deferred<{ items: ReturnType<typeof song>[]; nextCursor: string | null }>();
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) =>
        options.cursor
          ? { items: [song('2', 'Second Song')], nextCursor: null }
          : firstPage.promise,
    );

    await openSongs('Spotify');
    expect((await screen.findByText('Loading songs…')).getAttribute('role')).toBe('status');
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    vi.useFakeTimers();
    fireEvent.change(search, { target: { value: 'song' } });
    await advance(2_000);
    expect(cursorRequests()).toHaveLength(0);
    expect(screen.queryByText(/^Searching your liked songs/)).toBeNull();
    expect(screen.queryByText(/Waiting a moment/)).toBeNull();
    expect(screen.getByText('Loading songs…')).toBeTruthy();

    // The first page arrives with a cursor: now the note speaks and autoload follows.
    await act(async () => {
      firstPage.resolve({ items: [song('1', 'First Song')], nextCursor: 'cursor-1' });
    });
    expect(screen.queryByText('Loading songs…')).toBeNull();
    expect(screen.getByText('Searching your liked songs… 1 loaded so far.')).toBeTruthy();
    await advanceUntil(() => cursorRequests().length === 1);
    expect(screen.getByText('Second Song')).toBeTruthy();
    expect(screen.queryByText(/^Searching your liked songs/)).toBeNull();
  });

  it('keeps loaded songs and offers a retry when loading more fails', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (options.cursor) throw new Error('Spotify is busy');
        return { items: [song('1', 'First Page Song')], nextCursor: 'cursor-1' };
      },
    );

    await openSongs('Spotify');
    fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));

    expect(await screen.findByText('Couldn’t load more songs: Spotify is busy')).toBeTruthy();
    expect(screen.getByText('First Page Song')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load more songs' })).toBeTruthy();
  });

  it('searches the whole Apple Music library on the server', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) =>
        options.q
          ? { items: [song('deep', 'Deep Cut Past Page One', 'apple_music')], nextCursor: null }
          : { items: [song('a', 'A.F.U.', 'apple_music')], nextCursor: 'apple-cursor' },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('A.F.U.')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'deep cut' },
    });

    expect(await screen.findByText('Deep Cut Past Page One')).toBeTruthy();
    expect(api.listLikesPage).toHaveBeenCalledWith('apple_music', { q: 'deep cut' });
    expect(screen.queryByText('A.F.U.')).toBeNull();
    // Results include loaded matches too, so Load more can still add some.
    expect(screen.getByRole('button', { name: 'Load more songs' })).toBeTruthy();
  });

  it('falls back to loaded songs with a note when the Apple library search fails', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (options.q) throw new Error('Too many requests');
        return { items: [song('a', 'Angel', 'apple_music')], nextCursor: null };
      },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('Angel')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'angel' },
    });

    expect(
      await screen.findByText(
        'Couldn’t search your whole Apple Music library. Showing matches in loaded songs.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Angel')).toBeTruthy();
  });

  it('keeps loading pages while searching, stops at 1,000 songs, then offers Keep loading', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      const from = calls * 200;
      calls += 1;
      return {
        items: Array.from({ length: 200 }, (_, i) => song(`s${from + i}`)),
        nextCursor: `cursor-${calls}`,
      };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Song s0')).toBeTruthy();
    vi.useFakeTimers();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'not in the first thousand' },
    });

    await advance(2_000);
    expect(screen.getByText('Searched your first 1,000 liked songs.')).toBeTruthy();
    expect(calls).toBe(5);
    expect(screen.getByText('No matches.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Keep loading' }));
    await advance(400);
    expect(calls).toBeGreaterThan(5);
  });

  // Regression (#665 review item 1): a connections refresh re-ran the first-page
  // load and replaced the provider's likes with page 1, dropping Load more pages.
  it('keeps loaded pages when the connection list refreshes and the provider is unchanged', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    // A fresh array per read, as from the network, so the refresh re-renders.
    vi.mocked(api.listConnections).mockImplementation(async () => [spotifyConnection()]);
    vi.mocked(api.listPlaylists)
      .mockRejectedValueOnce(new Error('Playlists down'))
      .mockResolvedValue([]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) =>
        options.cursor === 'cursor-1'
          ? { items: [song('2', 'Second Page Song')], nextCursor: null }
          : { items: [song('1', 'First Page Song')], nextCursor: 'cursor-1' },
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    // The playlists shelf failed; its Retry re-fetches the connection list.
    expect(await screen.findByRole('button', { name: 'Retry Spotify library' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Load more songs' }));
    expect(await screen.findByText('Second Page Song')).toBeTruthy();

    const connectionReads = vi.mocked(api.listConnections).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry Spotify library' }));
    await waitFor(() =>
      expect(vi.mocked(api.listConnections).mock.calls.length).toBeGreaterThan(connectionReads),
    );
    // The refreshed list reached the shelves: the playlists shelf re-read.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retry Spotify library' })).toBeNull(),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    expect(await screen.findByText('Second Page Song')).toBeTruthy();
    expect(screen.getByText('First Page Song')).toBeTruthy();
    // Page 1 was read once; the refresh did not reload it.
    expect(
      vi
        .mocked(api.listLikesPage)
        .mock.calls.filter((call: unknown[]) => !(call[1] as LikesQuery | undefined)?.cursor),
    ).toHaveLength(1);
  });

  // Regression (#665 review item 3): Load more was hidden whenever a server search
  // result existed, even a failed one, stranding the user on loaded songs.
  it('offers Load more when the Apple library search failed', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (options.q) throw new Error('Too many requests');
        if (options.cursor === 'apple-cursor') {
          return { items: [song('b', 'Angel Two', 'apple_music')], nextCursor: null };
        }
        return { items: [song('a', 'Angel One', 'apple_music')], nextCursor: 'apple-cursor' };
      },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('Angel One')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'angel' },
    });
    expect(
      await screen.findByText(
        'Couldn’t search your whole Apple Music library. Showing matches in loaded songs.',
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load more songs' }));
    expect(await screen.findByText('Angel Two')).toBeTruthy();
    expect(api.listLikesPage).toHaveBeenCalledWith('apple_music', { cursor: 'apple-cursor' });
    // A heavily loaded local run exceeded Vitest's 5 s default for this search failure path.
  }, 15_000);

  // Regression (#665 review item 5): pages that add no new songs never reached the
  // 1,000-song bound, so one query kept requesting pages.
  it('stops a search autoload after 5 requests when pages add no new songs', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      calls += 1;
      // Fail loudly instead of hanging if the bound regresses.
      if (calls > 20) throw new Error('Runaway autoload');
      // Every page repeats the same song and still says more remain.
      return { items: [song('same', 'Same Song')], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    vi.useFakeTimers();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'nothing matches' },
    });

    await advance(2_000);
    expect(screen.getByText('Searched your first 1 liked songs.')).toBeTruthy();
    // First page plus 5 autoload requests for this query, then it stops.
    await advance(400);
    expect(calls).toBe(6);
    expect(screen.getByRole('button', { name: 'Keep loading' })).toBeTruthy();
  });

  // Regression (#665 second review item 2): the autoload budget was keyed on the
  // exact query and not debounced, so every keystroke got 5 fresh requests.
  it('keeps one autoload budget across keystrokes in a search', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      calls += 1;
      if (calls > 40) throw new Error('Runaway autoload');
      // Pages that add no new songs never move the song bound.
      return { items: [song('same', 'Same Song')], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    vi.useFakeTimers();
    const query = 'nothing matches';
    for (let i = 1; i <= query.length; i += 1) {
      fireEvent.change(search, { target: { value: query.slice(0, i) } });
      await advance(40);
    }

    await advance(2_000);
    expect(screen.getByText('Searched your first 1 liked songs.')).toBeTruthy();
    await advance(400);
    expect(cursorRequests().length).toBeLessThanOrEqual(5);
  });

  // RF-152 item 1: clearing and retyping searches each got a fresh 5-request budget,
  // so a few searches in a minute used up the server's 20/min likes limit.
  it('keeps search autoload inside a per-minute budget across cleared searches (RF-152)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      calls += 1;
      if (calls > 40) throw new Error('Runaway autoload');
      return { items: [song('same', 'Same Song')], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    vi.useFakeTimers();
    for (const query of ['first', 'second', 'third']) {
      fireEvent.change(search, { target: { value: query } });
      await advance(2_200);
      fireEvent.change(search, { target: { value: '' } });
    }
    expect(cursorRequests().length).toBeGreaterThanOrEqual(5);
    expect(cursorRequests().length).toBeLessThanOrEqual(10);
  });

  // RF-152 review: the server's likes limit is per user, so searching one service and
  // then another must share one per-minute autoload budget.
  it('shares the per-minute search autoload budget across services (RF-152)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection(),
      { ...spotifyConnection(), id: 'conn-soundcloud', provider: 'soundcloud' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async (provider: Provider) => {
      calls += 1;
      if (calls > 40) throw new Error('Runaway autoload');
      return { items: [song('same', 'Same Song', provider)], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    let search = screen.getByRole('searchbox', { name: 'Search songs' });
    vi.useFakeTimers();
    for (const query of ['first', 'second']) {
      fireEvent.change(search, { target: { value: query } });
      await advance(2_200);
      fireEvent.change(search, { target: { value: '' } });
    }
    // The service switch and page loads need the real clock's promise handling only;
    // a tick of the fake clock settles them.
    fireEvent.click(screen.getByRole('button', { name: /^SoundCloud,/ }));
    await advanceUntil(
      () =>
        screen.getByRole('button', { name: /^SoundCloud,/ }).getAttribute('aria-pressed') ===
        'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    await advanceUntil(
      () =>
        screen.queryByRole('searchbox', { name: 'Search songs' }) !== null &&
        screen.queryByText('Same Song') !== null,
    );
    search = screen.getByRole('searchbox', { name: 'Search songs' });
    fireEvent.change(search, { target: { value: 'third' } });
    await advance(2_200);
    expect(cursorRequests().length).toBeLessThanOrEqual(10);
  });

  // RF-152 review: leaving Music and coming back must not reset the per-minute budget.
  it('keeps the per-minute search autoload budget across leaving Music (RF-152)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      calls += 1;
      if (calls > 40) throw new Error('Runaway autoload');
      return { items: [song('same', 'Same Song')], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    vi.useFakeTimers();
    for (const query of ['first', 'second']) {
      const search = screen.getByRole('searchbox', { name: 'Search songs' });
      fireEvent.change(search, { target: { value: query } });
      await advance(2_200);
      fireEvent.change(search, { target: { value: '' } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Classes' }));
    await advanceUntil(() => screen.queryByRole('searchbox', { name: 'Search songs' }) === null);
    fireEvent.click(screen.getByRole('button', { name: 'Music' }));
    await advanceUntil(() => screen.queryByRole('button', { name: 'Songs' }) !== null);
    const songs = screen.getByRole('button', { name: 'Songs' });
    if (songs.getAttribute('aria-pressed') !== 'true') fireEvent.click(songs);
    await advanceUntil(
      () =>
        screen.queryByRole('searchbox', { name: 'Search songs' }) !== null &&
        screen.queryByText('Same Song') !== null,
    );
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'third' },
    });
    await advance(2_200);
    expect(cursorRequests().length).toBeLessThanOrEqual(10);
  });

  // RF-152 item 2: a whitespace-only edit re-sent the Apple library search.
  it('does not search the Apple library again for a whitespace-only edit (RF-152)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) =>
        options.q
          ? { items: [song('d', 'Deep Cut', 'apple_music')], nextCursor: null }
          : { items: [song('a', 'A.F.U.', 'apple_music')], nextCursor: null },
    );
    const searches = () =>
      vi
        .mocked(api.listLikesPage)
        .mock.calls.filter((call: unknown[]) => (call[1] as LikesQuery | undefined)?.q).length;

    await openSongs('Apple Music');
    expect(await screen.findByText('A.F.U.')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    fireEvent.change(search, { target: { value: 'deep' } });
    expect(await screen.findByText('Deep Cut')).toBeTruthy();
    expect(searches()).toBe(1);
    fireEvent.change(search, { target: { value: 'deep ' } });
    fireEvent.change(search, { target: { value: ' deep  ' } });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(searches()).toBe(1);
  });

  // RF-152 item 5: retyping a cleared query briefly showed the old Apple result.
  it('does not show a stale Apple search result when a cleared query is retyped (RF-152)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    const second = deferred<{ items: ReturnType<typeof song>[]; nextCursor: string | null }>();
    let searchCalls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (!options.q) return { items: [song('a', 'A.F.U.', 'apple_music')], nextCursor: null };
        searchCalls += 1;
        if (searchCalls === 1) {
          return { items: [song('o', 'Old Deep Result', 'apple_music')], nextCursor: null };
        }
        return second.promise;
      },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('A.F.U.')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    fireEvent.change(search, { target: { value: 'deep' } });
    expect(await screen.findByText('Old Deep Result')).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.change(search, { target: { value: 'deep' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('Old Deep Result')).toBeNull();
    await waitFor(() => expect(searchCalls).toBe(2));
    expect(screen.queryByText('Old Deep Result')).toBeNull();

    second.resolve({ items: [song('n', 'New Deep Result', 'apple_music')], nextCursor: null });
    expect(await screen.findByText('New Deep Result')).toBeTruthy();
  });

  // RF-152 item 3: a Keep loading tap during a running round restarted its budget.
  it('does not restart a running search round when Keep loading is tapped (RF-152)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      calls += 1;
      if (calls > 40) throw new Error('Runaway autoload');
      return { items: [song('same', 'Same Song')], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    vi.useFakeTimers();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'nothing matches' },
    });
    // Tap Keep loading twice while the round's 5 requests are still running.
    for (let i = 0; i < 2; i += 1) {
      await advance(0);
      const keep = screen.getByRole('button', { name: 'Keep loading' });
      expect(keep).toHaveProperty('disabled', false);
      fireEvent.click(keep);
      await advance(50);
    }
    await advance(2_000);
    expect(screen.getByText('Searched your first 1 liked songs.')).toBeTruthy();
    await advance(500);
    expect(cursorRequests()).toHaveLength(5);
  });

  // RF-264 line 1: a wait for the per-minute budget is not "Searching…" with nothing in
  // flight. RF-264 line 6: autoload resumes once the oldest request leaves the window.
  it('says a search autoload wait is paced, then resumes when the oldest request leaves the minute (RF-264)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      calls += 1;
      if (calls > 40) throw new Error('Runaway autoload');
      return { items: [song('same', 'Same Song')], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    vi.useFakeTimers();
    // Two searches send the minute's 10 autoload requests.
    for (const query of ['first', 'second']) {
      fireEvent.change(search, { target: { value: query } });
      await advance(2_200);
      fireEvent.change(search, { target: { value: '' } });
    }
    expect(cursorRequests()).toHaveLength(10);

    // A third search must wait, and says so instead of claiming a search is running.
    fireEvent.change(search, { target: { value: 'third' } });
    await advance(1_000);
    expect(
      screen.getByText(
        /^Waiting a moment for the service’s request limit, then the search continues… /,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/^Searching your liked songs/)).toBeNull();
    await advance(30_000, 1_000);
    expect(cursorRequests()).toHaveLength(10);

    // Once the oldest request is a minute old, autoload sends again.
    await advance(31_000, 1_000);
    expect(cursorRequests().length).toBeGreaterThan(10);
  });

  // RF-264 line 2: the budget reads a monotonic clock, so a wall clock set back an hour
  // cannot pause autoload for that hour.
  it('keeps pacing search autoload by a monotonic clock when the wall clock goes back (RF-264)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      calls += 1;
      if (calls > 40) throw new Error('Runaway autoload');
      return { items: [song('same', 'Same Song')], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    vi.useFakeTimers();
    for (const query of ['first', 'second']) {
      fireEvent.change(search, { target: { value: query } });
      await advance(2_200);
      fireEvent.change(search, { target: { value: '' } });
    }
    expect(cursorRequests()).toHaveLength(10);

    // The wall clock jumps back an hour while the minute's budget is spent.
    vi.setSystemTime(new Date(Date.now() - 3_600_000));
    fireEvent.change(search, { target: { value: 'third' } });
    await advance(61_000, 1_000);
    expect(cursorRequests().length).toBeGreaterThan(10);
  });

  // RF-264 line 1: a Keep loading tap is a likes read too, so it uses the minute's budget.
  it('counts a Keep loading tap against the per-minute search autoload budget (RF-264)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let calls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(async () => {
      calls += 1;
      if (calls > 40) throw new Error('Runaway autoload');
      return { items: [song('same', 'Same Song')], nextCursor: `cursor-${calls}` };
    });

    await openSongs('Spotify');
    expect(await screen.findByText('Same Song')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    vi.useFakeTimers();
    fireEvent.change(search, { target: { value: 'first' } });
    await advance(2_200);
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.change(search, { target: { value: 'second' } });
    // Stop the second search after 4 more requests: 9 in the minute.
    for (let i = 0; i < 60 && cursorRequests().length < 9; i += 1) await advance(100);
    expect(cursorRequests()).toHaveLength(9);
    fireEvent.change(search, { target: { value: '' } });
    await advance(100);

    // The tap is the 10th request of the minute, so the third search's autoload must wait.
    fireEvent.change(search, { target: { value: 'third' } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep loading' }));
    await advance(5_000, 500);
    expect(cursorRequests()).toHaveLength(10);
    expect(
      screen.getByText(
        /^Waiting a moment for the service’s request limit, then the search continues… /,
      ),
    ).toBeTruthy();
  });

  // RF-264 line 5 (owner, 2026-12-04: "Keep counting it, as today"): a retry tap after a
  // load error is one of the round's requests, not the start of a new round.
  it('counts a retry tap after a load error as one of the round’s 5 requests (RF-264)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    let cursorCalls = 0;
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (!options.cursor)
          return { items: [song('first', 'First Song')], nextCursor: 'cursor-0' };
        cursorCalls += 1;
        if (cursorCalls > 20) throw new Error('Runaway autoload');
        // The round's second request fails; every other page repeats one song.
        if (cursorCalls === 2) throw new Error('Spotify is slow');
        return { items: [song('same', 'Same Song')], nextCursor: `cursor-${cursorCalls}` };
      },
    );

    await openSongs('Spotify');
    expect(await screen.findByText('First Song')).toBeTruthy();
    vi.useFakeTimers();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'nothing matches' },
    });
    await advance(2_000);
    // Request 1 worked, request 2 failed, and autoload stopped on the error.
    expect(cursorRequests()).toHaveLength(2);
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t load more songs');

    fireEvent.click(screen.getByRole('button', { name: 'Keep loading' }));
    await advance(3_000);
    // The retry was request 3 of the round, so autoload sends only 4 and 5 after it.
    expect(cursorRequests()).toHaveLength(5);
    expect(screen.getByText('Searched your first 2 liked songs.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep loading' })).toBeTruthy();
  });

  // RF-264 line 7: RF-152 keys an Apple library result to the connection's account; no
  // component test reached a connection refresh from the Songs view until now.
  it('does not show an Apple library result from the previous account after a switch while the query stays typed (RF-264)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    let account = 'acct-a';
    vi.mocked(api.listConnections).mockImplementation(async () => [
      { ...spotifyConnection(), provider: 'apple_music', providerUserId: account },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    // RF-270: the Disconnect tap only makes the connection list refresh. Its mocked handler
    // flips the account, so the refreshed row is the same connection with another
    // providerUserId. This is not RF-202 line 9's re-authorization without a disconnect.
    vi.mocked(api.disconnectProvider).mockImplementation(async () => {
      account = 'acct-b';
    });
    const accountB = deferred<{ items: ReturnType<typeof song>[]; nextCursor: string | null }>();
    let searches = 0;
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (!options.q)
          return { items: [song('l', 'Loaded Song', 'apple_music')], nextCursor: null };
        searches += 1;
        if (searches === 1) {
          return { items: [song('a', 'Account A Deep Cut', 'apple_music')], nextCursor: null };
        }
        return accountB.promise;
      },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('Loaded Song')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'deep' },
    });
    expect(await screen.findByText('Account A Deep Cut')).toBeTruthy();

    // Another account is linked to Apple Music: the connection list refreshes while
    // "deep" stays typed.
    fireEvent.click(screen.getByRole('button', { name: 'Manage connections' }));
    await screen.findByRole('dialog', { name: 'Music connections' });
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Apple Music' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect Apple Music' }));
    await waitFor(() => expect(searches).toBe(2));
    expect(screen.queryByText('Account A Deep Cut')).toBeNull();
    expect(screen.getByText('Searching your Apple Music library…')).toBeTruthy();

    accountB.resolve({ items: [song('b', 'Account B Deep Cut', 'apple_music')], nextCursor: null });
    expect(await screen.findByText('Account B Deep Cut')).toBeTruthy();
    expect(screen.queryByText('Account A Deep Cut')).toBeNull();
  });

  // RF-264 line 8: a failed Apple library search retries without clearing the query.
  it('retries a failed Apple library search with Search again, not by editing the query (RF-264)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    let searches = 0;
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (!options.q)
          return { items: [song('l', 'Loaded Song', 'apple_music')], nextCursor: null };
        searches += 1;
        if (searches === 1) throw new Error('Too many requests');
        return { items: [song('d', 'Deep Cut', 'apple_music')], nextCursor: null };
      },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('Loaded Song')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    fireEvent.change(search, { target: { value: 'deep' } });
    expect(
      await screen.findByText(
        'Couldn’t search your whole Apple Music library. Showing matches in loaded songs.',
      ),
    ).toBeTruthy();

    // A whitespace-only edit still sends nothing (RF-152) ...
    fireEvent.change(search, { target: { value: 'deep ' } });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(searches).toBe(1);

    // ... and Search again sends the same query once more. The button goes while the
    // search runs, so a keyboard user's focus moves to the searchbox, not to the page.
    const again = screen.getByRole('button', { name: 'Search again' });
    again.focus();
    expect(document.activeElement).toBe(again);
    fireEvent.click(again);
    expect(document.activeElement).toBe(search);
    expect(await screen.findByText('Deep Cut')).toBeTruthy();
    expect(searches).toBe(2);
    expect(screen.queryByRole('button', { name: 'Search again' })).toBeNull();
    expect(document.activeElement).toBe(search);
    expect((search as HTMLInputElement).value).toBe('deep ');
  });

  // RF-249 line 28: Search again re-sent the search only after the typing debounce.
  it('sends Search again at once, while typing still waits out the 300 ms debounce (RF-249)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    let searches = 0;
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (!options.q)
          return { items: [song('l', 'Loaded Song', 'apple_music')], nextCursor: null };
        searches += 1;
        if (searches === 1) throw new Error('Too many requests');
        return { items: [song('d', 'Deep Cut', 'apple_music')], nextCursor: null };
      },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('Loaded Song')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    vi.useFakeTimers();
    // Typing waits out the debounce: nothing is sent at 299 ms, the search goes at 300.
    fireEvent.change(search, { target: { value: 'deep' } });
    await advance(299, 299);
    expect(searches).toBe(0);
    await advance(1, 1);
    await advance(0);
    expect(searches).toBe(1);
    expect(screen.getByRole('button', { name: 'Search again' })).toBeTruthy();

    // Search again goes out in the same tick, with no wait at all.
    fireEvent.click(screen.getByRole('button', { name: 'Search again' }));
    expect(searches).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(searches).toBe(2);
    expect(screen.getByText('Deep Cut')).toBeTruthy();

    // A later edit is typing again and waits as before.
    fireEvent.change(search, { target: { value: 'deeper' } });
    await advance(299, 299);
    expect(searches).toBe(2);
    await advance(1, 1);
    await advance(0);
    expect(searches).toBe(3);
  });

  // RF-264 line 8: a tap that never focused the button (touch) leaves focus, and the
  // on-screen keyboard, alone.
  it('leaves focus alone when Search again is tapped without focusing it (RF-264)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    let searches = 0;
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (!options.q)
          return { items: [song('l', 'Loaded Song', 'apple_music')], nextCursor: null };
        searches += 1;
        if (searches === 1) throw new Error('Too many requests');
        return { items: [song('d', 'Deep Cut', 'apple_music')], nextCursor: null };
      },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('Loaded Song')).toBeTruthy();
    const search = screen.getByRole('searchbox', { name: 'Search songs' });
    fireEvent.change(search, { target: { value: 'deep' } });
    const again = await screen.findByRole('button', { name: 'Search again' });
    expect(document.activeElement).not.toBe(again);
    fireEvent.click(again);
    expect(document.activeElement).not.toBe(search);
    expect(await screen.findByText('Deep Cut')).toBeTruthy();
    expect(searches).toBe(2);
  });

  // RF-264 line 8, RF-249 line 29: a result for the same query is not shown again after
  // switching away and back. Retyping a cleared query, which this test used to do too, is
  // locked by the RF-152 retype test above; this one locks what is specific to leaving: the
  // box comes back empty with the full list, and nothing is searched again.
  it('comes back to an empty Songs search with no old Apple library result after switching away and back (RF-264)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    let searches = 0;
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (!options.q)
          return { items: [song('l', 'Loaded Song', 'apple_music')], nextCursor: null };
        searches += 1;
        return { items: [song('o', 'Old Deep Result', 'apple_music')], nextCursor: null };
      },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('Loaded Song')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'deep' },
    });
    expect(await screen.findByText('Old Deep Result')).toBeTruthy();
    expect(searches).toBe(1);

    // Away to Playlists and back to Songs.
    fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Songs' }));
    const search = await screen.findByRole('searchbox', { name: 'Search songs' });
    expect((search as HTMLInputElement).value).toBe('');
    expect(await screen.findByText('Loaded Song')).toBeTruthy();
    expect(screen.queryByText('Old Deep Result')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(searches).toBe(1);
    expect(screen.queryByText('Old Deep Result')).toBeNull();
  });

  // Regression (#665 second review item 1): during a first-page reload for a new
  // account, Load more still used the old account's cursor and appended its songs.
  it('does not load more from the previous account while a new account reloads', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    let connectionReads = 0;
    vi.mocked(api.listConnections).mockImplementation(async () => {
      connectionReads += 1;
      return [
        { ...spotifyConnection(), providerUserId: connectionReads === 1 ? 'acct-a' : 'acct-b' },
      ];
    });
    vi.mocked(api.listPlaylists)
      .mockRejectedValueOnce(new Error('Playlists down'))
      .mockResolvedValue([]);
    const reload = deferred<{ items: ReturnType<typeof song>[]; nextCursor: string | null }>();
    let firstPages = 0;
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) => {
        if (options.cursor === 'a-cursor') {
          return { items: [song('a2', 'Old Account Page Two')], nextCursor: null };
        }
        firstPages += 1;
        if (firstPages === 1) {
          return { items: [song('a1', 'Old Account Song')], nextCursor: 'a-cursor' };
        }
        return reload.promise;
      },
    );

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Music' }));
    await selectMusicService('Spotify');
    fireEvent.click(await screen.findByRole('button', { name: 'Retry Spotify library' }));
    await waitFor(() => expect(firstPages).toBe(2));

    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    // RF-152 item 4: the old account's songs leave at once, not when page 1 lands.
    expect(screen.queryByText('Old Account Song')).toBeNull();
    const loadMore = screen.queryByRole('button', { name: 'Load more songs' });
    if (loadMore) fireEvent.click(loadMore);
    expect(api.listLikesPage).not.toHaveBeenCalledWith('spotify', { cursor: 'a-cursor' });

    reload.resolve({ items: [song('b1', 'New Account Song')], nextCursor: null });
    expect(await screen.findByText('New Account Song')).toBeTruthy();
    expect(screen.queryByText('Old Account Page Two')).toBeNull();
  });

  // Regression (#665 third review item 3): Apple's search (at most 100 matches)
  // replaced the local filter, hiding loaded matches beyond those 100.
  it('merges Apple library search matches with loaded matches, without duplicates', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      { ...spotifyConnection(), provider: 'apple_music' },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    // 600 loaded songs; 300 of them match "love".
    const loaded = Array.from({ length: 600 }, (_, i) =>
      song(`l${i}`, i < 300 ? `Love ${i}` : `Other ${i}`, 'apple_music'),
    );
    // 100 server matches: 50 already loaded, 50 not loaded yet.
    const server = [
      ...loaded.slice(0, 50),
      ...Array.from({ length: 50 }, (_, i) => song(`s${i}`, `Love deep ${i}`, 'apple_music')),
    ];
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) =>
        options.q
          ? { items: server, nextCursor: null }
          : { items: loaded, nextCursor: 'apple-cursor' },
    );

    await openSongs('Apple Music');
    expect(await screen.findByText('Other 599')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'love' },
    });

    expect(await screen.findByText('Love deep 0')).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Liked songs' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(350);
    expect(within(list).getByText('Love 299')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load more songs' })).toBeTruthy();
    // A heavily loaded local run took just over 30 s to render and reconcile the 350 rows.
  }, 45_000);

  it('keeps the song selection across search and Load more, and creates in list order (RF-151)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    vi.mocked(api.listLikesPage).mockImplementation(
      async (_provider: Provider, options: LikesQuery = {}) =>
        options.cursor
          ? { items: [song('3', 'Clarity')], nextCursor: null }
          : { items: [song('1', 'Levels'), song('2', 'Wake Me Up')], nextCursor: 'cursor-1' },
    );
    vi.mocked(api.createClass).mockResolvedValue(
      makeClass('Spotify likes') as Awaited<ReturnType<typeof api.createClass>>,
    );
    vi.mocked(api.importTrack).mockImplementation(
      async (_provider: Provider, id: string) =>
        ({ id: `imported-${id}` }) as Awaited<ReturnType<typeof api.importTrack>>,
    );
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));

    await openSongs('Spotify');
    // Ticked out of list order: Wake Me Up, then Levels.
    fireEvent.click(await screen.findByRole('checkbox', { name: /Wake Me Up/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Levels/ }));
    expect(screen.getByText('2 of 15 selected')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: 'Levels' },
    });
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /Wake Me Up/ })).toBeNull());
    expect(screen.getByText('2 of 15 selected')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search songs' }), {
      target: { value: '' },
    });

    const loadMore = await screen.findByRole('button', { name: 'Load more songs' });
    fireEvent.click(loadMore);
    expect(await screen.findByRole('checkbox', { name: /Clarity/ })).toBeTruthy();
    expect(screen.getByText('2 of 15 selected')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /Wake Me Up/ }) as HTMLInputElement).checked).toBe(
      true,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create a class' }));
    const sheet = await screen.findByRole('dialog', { name: 'Create a class' });
    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Create class' }));
    });
    await waitFor(() => expect(api.importClassTracks).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.importTrack).mock.calls.map((call: unknown[]) => call[1])).toEqual([
      '1',
      '2',
    ]);
  });

  it('clears the song selection when the provider changes (RF-151)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection(),
      { ...spotifyConnection(), id: 'conn-apple', provider: 'apple_music', providerUserId: null },
    ]);
    vi.mocked(api.listPlaylists).mockResolvedValue([]);
    vi.mocked(api.listLikesPage).mockImplementation(async (provider: Provider) => ({
      items: [song(`${provider}-1`, `${provider} song`, provider)],
      nextCursor: null,
    }));

    await openSongs('Spotify');
    fireEvent.click(await screen.findByRole('checkbox', { name: /spotify song/ }));
    expect(screen.getByText('1 of 15 selected')).toBeTruthy();

    await selectMusicService('Apple Music');
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    expect(await screen.findByRole('checkbox', { name: /apple_music song/ })).toBeTruthy();
    expect(screen.getByText('Tick up to 15 songs to create a class.')).toBeTruthy();

    await selectMusicService('Spotify');
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    const box = (await screen.findByRole('checkbox', { name: /spotify song/ })) as HTMLInputElement;
    expect(box.checked).toBe(false);
  });

  it('caps Spotify likes at 15, refuses a 16th by checkbox and row, and still unticks (RF-157)', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection()]);
    const title = (n: number) => `Pick ${String(n).padStart(2, '0')}`;
    vi.mocked(api.listLikesPage).mockResolvedValue({
      items: Array.from({ length: 16 }, (_, i) => song(`pick-${i + 1}`, title(i + 1))),
      nextCursor: null,
    });
    const checkbox = (n: number) =>
      screen.getByRole('checkbox', { name: new RegExp(title(n)) }) as HTMLInputElement;

    await openSongs('Spotify');
    await screen.findByRole('checkbox', { name: new RegExp(title(16)) });
    for (let n = 1; n <= 15; n += 1) fireEvent.click(checkbox(n));
    expect(screen.getByText('15 of 15 selected')).toBeTruthy();
    expect(
      screen.getByText('That’s the most a class takes. Untick a song to choose another.'),
    ).toBeTruthy();

    // The 16th song is refused by its checkbox and by a tap on its row text alike.
    expect(checkbox(16).disabled).toBe(true);
    fireEvent.click(checkbox(16));
    fireEvent.click(screen.getByText(title(16)));
    expect(checkbox(16).checked).toBe(false);
    expect(screen.getByText('15 of 15 selected')).toBeTruthy();

    // A ticked song still unticks at the cap, which frees a place.
    expect(checkbox(1).disabled).toBe(false);
    fireEvent.click(checkbox(1));
    expect(checkbox(1).checked).toBe(false);
    expect(screen.getByText('14 of 15 selected')).toBeTruthy();
    expect(checkbox(16).disabled).toBe(false);
    // Fifteen selection updates have previously approached Vitest's 5 s default.
  }, 15_000);
});

describe('Dashboard URLs (RF-129)', () => {
  it('keeps a new account’s route when the prior Live preflight fails after unmount', async () => {
    const ride = makeClass('Previous ride');
    const preflight = deferred<RunPayload>();
    window.history.replaceState(null, '', `/classes/${ride.id}/live`);
    vi.mocked(api.getClass).mockResolvedValue(ride);
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    // RF-207: the restore reuses the detail read's run payload, so the only
    // preflight in flight is that read's.
    vi.mocked(api.getRunPayload).mockReturnValueOnce(preflight.promise);
    const old = renderDashboard();
    await waitFor(() => expect(api.getRunPayload).toHaveBeenCalledTimes(1));
    old.unmount();
    window.history.replaceState(null, '', '/music');
    render(<Dashboard userId="another" userName="Other" />);
    await screen.findByRole('heading', { name: 'Your library' });
    await act(async () => preflight.reject(new Error('Old preflight unavailable')));
    expect(window.location.pathname).toBe('/music');
    expect(screen.getByRole('heading', { name: 'Your library' })).toBeTruthy();
  });

  const ME = {
    id: 'me',
    name: 'Tester',
    email: 'tester@example.test',
  } as unknown as Awaited<ReturnType<typeof api.getMe>>;

  function runnable(ride: ClassWithAccess): RunPayload {
    const payload = liveRunPayload([
      { classTrackId: 'ct-1', durationMs: 240000, title: 'First Light' },
    ]);
    payload.class = { ...payload.class, id: ride.id, title: ride.title, totalDurationMs: 240000 };
    payload.sections = [];
    return payload;
  }

  function stubClass(ride: ClassListItem) {
    vi.mocked(api.listClasses).mockResolvedValue(page([ride]));
    vi.mocked(api.getClass).mockResolvedValue(ride);
    vi.mocked(api.listClassTracks).mockResolvedValue([] as ClassTrack[]);
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.getMe).mockResolvedValue(ME);
  }

  /** What the browser does on Back/Forward: the path changes, then popstate. */
  function browserGoesTo(path: string) {
    act(() => {
      window.history.replaceState(null, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  }

  it('reopens the class a refreshed path names', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    window.history.replaceState(null, '', `/classes/${ride.id}`);

    renderDashboard();

    expect(await screen.findByRole('heading', { name: 'Sunset climb' })).toBeTruthy();
    expect(api.getClass).toHaveBeenCalledWith(ride.id);
    expect(window.location.pathname).toBe(`/classes/${ride.id}`);
  });

  it('reopens Live at its preflight after a refresh, and Exit returns to the class', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    vi.mocked(api.getRunPayload).mockResolvedValue(runnable(ride));
    window.history.replaceState(null, '', `/classes/${ride.id}/live`);

    renderDashboard();

    const exit = await screen.findByRole('button', { name: 'Exit' }, { timeout: 5_000 });
    expect(isLiveActive()).toBe(true);
    expect(window.location.pathname).toBe(`/classes/${ride.id}/live`);
    // The class detail read already holds the run payload; Live reuses it (RF-195).
    expect(api.getRunPayload).toHaveBeenCalledTimes(1);

    fireEvent.click(exit);
    expect(await screen.findByRole('heading', { name: 'Sunset climb' })).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toBe(`/classes/${ride.id}`));
  });

  it('shows the original run-payload error on a failed Live restore without retrying (RF-207)', async () => {
    const ride = { ...makeClass('Sunset climb'), trackCount: 1 };
    stubClass(ride);
    vi.mocked(api.listClassTracks).mockResolvedValue([makeClassTrack('ct-1', 0)]);
    vi.mocked(api.getRunPayload)
      .mockRejectedValueOnce(new Error('The run payload could not be loaded.'))
      .mockResolvedValue(runnable(ride));
    window.history.replaceState(null, '', `/classes/${ride.id}/live`);

    renderDashboard();

    expect(await screen.findByText('The run payload could not be loaded.')).toBeTruthy();
    expect(api.getRunPayload).toHaveBeenCalledExactlyOnceWith(ride.id);
    expect(window.location.pathname).toBe(`/classes/${ride.id}`);
    expect(isLiveActive()).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.queryByText('The run payload could not be loaded.')).toBeNull(),
    );
    expect(api.getRunPayload).toHaveBeenCalledTimes(2);
    expect(isLiveActive()).toBe(false);
  });

  it.each(['success', 'failure'] as const)(
    'keeps the failed Live restore error when the delayed library read settles with %s (RF-207)',
    async (outcome: 'success' | 'failure') => {
      const ride = makeClass('Sunset climb');
      stubClass(ride);
      const library = deferred<ClassListPage>();
      vi.mocked(api.listClasses).mockReturnValue(library.promise);
      const message = 'The original run-payload request failed.';
      vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error(message));
      window.history.replaceState(null, '', `/classes/${ride.id}/live`);

      renderDashboard();
      expect(await screen.findByText(message)).toBeTruthy();

      await act(async () => {
        if (outcome === 'success') library.resolve(page([ride]));
        else library.reject(new Error('Could not load the class library.'));
      });

      expect(screen.getByText(message)).toBeTruthy();
      expect(api.getRunPayload).toHaveBeenCalledExactlyOnceWith(ride.id);
    },
  );

  it('does not warm the Classes shelf while a Live deep link looks up its class (RF-207)', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    const detail = deferred<ClassWithAccess>();
    vi.mocked(api.getClass).mockReturnValue(detail.promise);
    vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error('Could not read run payload.'));
    window.history.replaceState(null, '', `/classes/${ride.id}/live`);

    renderDashboard();
    await act(async () => {});
    expect(api.getClass).toHaveBeenCalledExactlyOnceWith(ride.id);
    expect(api.getClassShelfPayload).not.toHaveBeenCalled();

    await act(async () => detail.resolve(ride));
    expect(await screen.findByText('Could not read run payload.')).toBeTruthy();
    expect(api.getRunPayload).toHaveBeenCalledExactlyOnceWith(ride.id);
  });

  it('shows a newer Builder action error after a failed Live restore (RF-207)', async () => {
    const ride = { ...makeClass('Sunset climb'), tags: ['tempo'] };
    stubClass(ride);
    vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error('Could not read run payload.'));
    vi.mocked(api.removeClassTag).mockRejectedValueOnce(new Error('Could not remove the tag.'));
    window.history.replaceState(null, '', `/classes/${ride.id}/live`);

    renderDashboard();
    expect(await screen.findByText('Could not read run payload.')).toBeTruthy();
    fireEvent.click(screen.getByText('Class details'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag tempo' }));

    expect(await screen.findByText('Could not remove the tag.')).toBeTruthy();
  });

  it('keeps a delayed library failure out of Builder after the payload retry succeeds (RF-207)', async () => {
    const ride = { ...makeClass('Sunset climb'), trackCount: 1 };
    stubClass(ride);
    const nextPage = deferred<ClassListPage>();
    vi.mocked(api.listClasses)
      .mockResolvedValueOnce({ items: [ride], nextCursor: 'page-2' })
      .mockReturnValueOnce(nextPage.promise);
    vi.mocked(api.listClassTracks).mockResolvedValue([makeClassTrack('ct-1', 0)]);
    vi.mocked(api.getRunPayload)
      .mockRejectedValueOnce(new Error('Could not read run payload.'))
      .mockResolvedValue(runnable(ride));

    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: 'Load more classes' }));
    browserGoesTo(`/classes/${ride.id}/live`);
    expect(await screen.findByText('Could not read run payload.')).toBeTruthy();

    await act(async () => nextPage.reject(new Error('Could not load more classes.')));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByText('Could not read run payload.')).toBeNull());
    expect(screen.queryByText('Could not load more classes.')).toBeNull();
    expect(isLiveActive()).toBe(false);
  });

  describe('a Run live error belongs to its Builder (RF-207)', () => {
    async function failRunLive() {
      const ride = { ...makeClass('Sunset climb'), trackCount: 1 };
      const other = { ...makeClass('Other ride'), trackCount: 1 };
      vi.mocked(api.listClasses).mockResolvedValue(page([ride, other]));
      vi.mocked(api.getClass).mockImplementation((id: string) =>
        Promise.resolve(id === other.id ? other : ride),
      );
      vi.mocked(api.listClassTracks).mockResolvedValue([makeClassTrack('ct-1', 0)]);
      vi.mocked(api.listConnections).mockResolvedValue([]);
      vi.mocked(api.getMe).mockResolvedValue(ME);
      vi.mocked(api.getRunPayload).mockResolvedValue(runnable(ride));
      renderDashboard();
      fireEvent.click(await screen.findByRole('button', { name: classRowName('Sunset climb') }));
      const run = await screen.findByRole('button', { name: /Run live/ });
      await waitFor(() => expect(run).toHaveProperty('disabled', false));
      vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error('Could not start Live.'));
      fireEvent.click(run);
      expect(await screen.findByText('Could not start Live.')).toBeTruthy();
      return { ride, other };
    }

    it('drops it when its class is deleted without leaving the Builder first (RF-249 line 89)', async () => {
      await failRunLive();
      const deletion = deferred<void>();
      vi.mocked(api.deleteClass).mockReturnValueOnce(deletion.promise);
      vi.mocked(api.listClasses).mockResolvedValue(page([]));
      fireEvent.click(screen.getByText('Class details'));
      fireEvent.click(screen.getByRole('button', { name: 'Delete this class' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete class' }));
      await waitFor(() => expect(api.deleteClass).toHaveBeenCalledTimes(1));
      // Starting the deletion cleared the first notice; the Builder reports another while
      // the request is still out.
      expect(screen.queryByText('Could not start Live.')).toBeNull();
      vi.mocked(api.getRunPayload).mockRejectedValueOnce(new Error('Could not start Live again.'));
      fireEvent.click(screen.getByRole('button', { name: /Run live/ }));
      expect(await screen.findByText('Could not start Live again.')).toBeTruthy();

      await act(async () => deletion.resolve());

      await screen.findByRole('heading', { name: 'Your Classes' });
      expect(screen.queryByText('Could not start Live again.')).toBeNull();
    });

    it('does not follow Back to Classes', async () => {
      await failRunLive();
      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      await screen.findByRole('button', { name: classRowName('Other ride') });
      expect(screen.queryByText('Could not start Live.')).toBeNull();
    });

    it('does not carry into another Builder', async () => {
      await failRunLive();
      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      fireEvent.click(await screen.findByRole('button', { name: classRowName('Other ride') }));
      await screen.findByRole('heading', { name: 'Other ride' });
      expect(screen.queryByText('Could not start Live.')).toBeNull();
    });
  });

  describe('Builder notices are owned explicitly (RF-292)', () => {
    afterEach(() => vi.restoreAllMocks());

    async function openTaggedBuilder(readyForLive = false) {
      const ride = {
        ...makeClass('Sunset climb'),
        tags: ['tempo'],
        trackCount: readyForLive ? 1 : 0,
      };
      stubClass(ride);
      if (readyForLive) {
        vi.mocked(api.listClassTracks).mockResolvedValue([makeClassTrack('ct-1', 0)]);
        vi.mocked(api.getRunPayload).mockResolvedValue(runnable(ride));
      }
      renderDashboard();
      await enterTaggedBuilder();
    }

    async function enterTaggedBuilder() {
      fireEvent.click(await screen.findByRole('button', { name: classRowName('Sunset climb') }));
      await screen.findByRole('heading', { name: 'Sunset climb' });
      fireEvent.click(screen.getByText('Class details'));
    }

    async function enterLiveFromBuilder() {
      const run = screen.getByRole('button', { name: /Run live/ });
      await waitFor(() => expect(run).toHaveProperty('disabled', false));
      fireEvent.click(run);
      return screen.findByRole('button', { name: 'Exit' });
    }

    it('drops a Builder error that arrives after its Builder closed (RF-249 line 88)', async () => {
      await openTaggedBuilder();
      const removal = deferred<void>();
      vi.mocked(api.removeClassTag).mockReturnValueOnce(removal.promise as never);
      fireEvent.click(screen.getByRole('button', { name: 'Remove tag tempo' }));
      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      await screen.findByRole('heading', { name: 'Your Classes' });

      await act(async () => removal.reject(new Error('Could not remove the tag.')));

      expect(screen.queryByText('Could not remove the tag.')).toBeNull();
    });

    it('still shows a Builder error that arrives while its Builder is open (RF-249 line 88)', async () => {
      await openTaggedBuilder();
      vi.mocked(api.removeClassTag).mockRejectedValueOnce(new Error('Could not remove the tag.'));
      fireEvent.click(screen.getByRole('button', { name: 'Remove tag tempo' }));

      expect(await screen.findByText('Could not remove the tag.')).toBeTruthy();
    });

    it('drops an earlier tag error after reopening Builder for the same class (RF-299)', async () => {
      await openTaggedBuilder();
      const removal = deferred<void>();
      vi.mocked(api.removeClassTag).mockReturnValueOnce(removal.promise as never);
      fireEvent.click(screen.getByRole('button', { name: 'Remove tag tempo' }));
      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      await enterTaggedBuilder();

      vi.mocked(api.removeClassTag).mockRejectedValueOnce(new Error('Current visit failed.'));
      fireEvent.click(screen.getByRole('button', { name: 'Remove tag tempo' }));
      await screen.findByText('Current visit failed.');
      await act(async () => removal.reject(new Error('Earlier visit failed.')));

      expect(screen.queryByText('Earlier visit failed.')).toBeNull();
      expect(screen.getByText('Current visit failed.')).toBeTruthy();
    });

    it.each(['open', 'paused by Live'])(
      'drops an earlier clear when the reopened Builder is %s (RF-299)',
      async (presentation: 'open' | 'paused by Live') => {
        // Actions clear at start. Retain the reporter to exercise a clear arriving after unmount.
        const action = vi.spyOn(asyncAction, 'useAsyncAction');
        const entersLive = presentation === 'paused by Live';
        await openTaggedBuilder(entersLive);
        const earlierReport = action.mock.lastCall![0];
        fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
        await enterTaggedBuilder();

        const removal = deferred<void>();
        vi.mocked(api.removeClassTag).mockReturnValueOnce(removal.promise as never);
        fireEvent.click(screen.getByRole('button', { name: 'Remove tag tempo' }));
        const exit = entersLive ? await enterLiveFromBuilder() : null;
        await act(async () => removal.reject(new Error('Current visit failed.')));
        act(() => earlierReport(null));

        if (exit) {
          fireEvent.click(exit);
          await screen.findByRole('heading', { name: 'Sunset climb' });
        }
        expect(screen.getByText('Current visit failed.')).toBeTruthy();
      },
    );

    it('accepts a clear for the Builder visit paused by Live (RF-299)', async () => {
      const action = vi.spyOn(asyncAction, 'useAsyncAction');
      await openTaggedBuilder(true);
      const report = action.mock.lastCall![0];
      const exit = await enterLiveFromBuilder();

      act(() => report('Suspended visit failed.'));
      act(() => report(null));
      fireEvent.click(exit);
      await screen.findByRole('heading', { name: 'Sunset climb' });

      expect(screen.queryByText('Suspended visit failed.')).toBeNull();
    });

    it.each(['during Live', 'after Exit'])(
      'keeps a Builder error that arrives %s for the same visit (RF-249 lines 88 and 102)',
      async (settles: 'during Live' | 'after Exit') => {
        await openTaggedBuilder(true);
        const removal = deferred<void>();
        vi.mocked(api.removeClassTag).mockReturnValueOnce(removal.promise as never);
        fireEvent.click(screen.getByRole('button', { name: 'Remove tag tempo' }));

        const exit = await enterLiveFromBuilder();
        const failure = 'Could not remove the tag.';
        if (settles === 'during Live') {
          await act(async () => removal.reject(new Error(failure)));
          expect(screen.queryByText(failure)).toBeNull();
        }
        fireEvent.click(exit);
        await screen.findByRole('heading', { name: 'Sunset climb' });
        if (settles === 'after Exit') await act(async () => removal.reject(new Error(failure)));
        expect(await screen.findByText(failure)).toBeTruthy();
      },
    );

    it('keeps a notice no class owns when it repeats the words of a Builder error (RF-249 line 87)', async () => {
      await openTaggedBuilder();
      // The Builder's own error, owned by the open class.
      vi.mocked(api.removeClassTag).mockRejectedValueOnce(new Error('Something went wrong.'));
      fireEvent.click(screen.getByRole('button', { name: 'Remove tag tempo' }));
      await screen.findByText('Something went wrong.');
      // The same words again, from opening another class out of Movement pairing:
      // nothing owns this one, so it must outlast the Builder's own notice.
      vi.mocked(api.listMoves).mockResolvedValue([
        {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Climb',
          description: null,
          template: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ] as never);
      vi.mocked(api.listUserMoves).mockResolvedValue([]);
      vi.mocked(api.songsByMove).mockResolvedValue([
        {
          track: {
            id: '00000000-0000-4000-8000-0000000000f1',
            ownerUserId: 'me',
            title: 'Shared Anthem',
            artist: 'DJ Test',
            albumArtUrl: null,
            durationMs: 180000,
            displayBpm: 128,
            isrc: null,
            createdAt: 1,
            updatedAt: 1,
          },
          placements: [
            {
              classId: '00000000-0000-4000-8000-0000000000e9',
              classTitle: 'Monday Power',
              classTrackId: '00000000-0000-4000-8000-0000000000d1',
              anchorMs: 60000,
              intensity: 'hard',
            },
          ],
        },
      ] as never);
      fireEvent.click(screen.getByRole('button', { name: 'Movement pairing' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByRole('combobox'), {
        target: { value: 'm:00000000-0000-4000-8000-000000000001' },
      });
      vi.mocked(api.getClass).mockRejectedValueOnce(new Error('Something went wrong.'));
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Monday Power' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: 'Back to Classes' }));
      await screen.findByRole('heading', { name: 'Your Classes' });
      expect(screen.getByText('Something went wrong.')).toBeTruthy();
    });
  });

  it('keeps Live on Back, so an edge swipe mid-class does not end it', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    vi.mocked(api.getRunPayload).mockResolvedValue(runnable(ride));
    window.history.replaceState(null, '', `/classes/${ride.id}/live`);
    renderDashboard();
    await screen.findByRole('button', { name: 'Exit' });

    browserGoesTo(`/classes/${ride.id}`);

    expect(window.location.pathname).toBe(`/classes/${ride.id}/live`);
    expect(screen.getByRole('button', { name: 'Exit' })).toBeTruthy();
    expect(isLiveActive()).toBe(true);
  });

  it('shows Class not found for a dead link, with a way back to Classes', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    const missing = Object.assign(new api.ApiError('Not found', 'not_found', 404), {
      status: 404,
      message: 'Not found',
    });
    vi.mocked(api.getClass).mockRejectedValue(missing);
    const deadPath = '/classes/00000000-0000-4000-8000-999999999999';
    window.history.replaceState(null, '', deadPath);

    renderDashboard();

    expect(await screen.findByText("This class isn't available.")).toBeTruthy();
    expect(window.location.pathname).toBe(deadPath);
    fireEvent.click(screen.getByRole('button', { name: 'Go to Classes' }));
    expect(await screen.findByRole('button', { name: classRowName('Sunset climb') })).toBeTruthy();
    expect(window.location.pathname).toBe('/');
  });

  it('offers Retry when a class path fails for another reason', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    vi.mocked(api.getClass)
      .mockRejectedValueOnce(new Error('Network is down'))
      .mockResolvedValue(ride);
    window.history.replaceState(null, '', `/classes/${ride.id}`);

    renderDashboard();

    expect(await screen.findByText("This class didn't load.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Sunset climb' })).toBeTruthy();
  });

  it('writes the path for each destination and follows Back to the Classes home', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Sunset climb') }));
    await screen.findByRole('heading', { name: 'Sunset climb' });
    expect(window.location.pathname).toBe(`/classes/${ride.id}`);

    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(window.location.pathname).toBe('/account');

    browserGoesTo('/');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Classes' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
    expect(screen.queryByRole('heading', { name: 'Sunset climb' })).toBeNull();
    expect(window.location.pathname).toBe('/');
  });

  it('shows the open class again on Back from Account, without refetching it (RF-195)', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    vi.mocked(api.getRunPayload).mockResolvedValueOnce(runnable(ride));
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('Could not run this class.'));
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Sunset climb') }));
    await screen.findByRole('heading', { name: 'Sunset climb' });
    const run = screen.getByRole('button', { name: /Run live/ });
    await waitFor(() => expect(run).toHaveProperty('disabled', false));
    fireEvent.click(run);
    await screen.findByText('Could not run this class.');
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(window.location.pathname).toBe('/account');
    const reads = {
      getClass: vi.mocked(api.getClass).mock.calls.length,
      tracks: vi.mocked(api.listClassTracks).mock.calls.length,
      payload: vi.mocked(api.getRunPayload).mock.calls.length,
    };

    browserGoesTo(`/classes/${ride.id}`);

    expect(await screen.findByRole('heading', { name: 'Sunset climb' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Classes' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(window.location.pathname).toBe(`/classes/${ride.id}`);
    expect(screen.queryByText('Could not run this class.')).toBeNull();
    expect(vi.mocked(api.getClass).mock.calls.length).toBe(reads.getClass);
    expect(vi.mocked(api.listClassTracks).mock.calls.length).toBe(reads.tracks);
    expect(vi.mocked(api.getRunPayload).mock.calls.length).toBe(reads.payload);
  });

  it('clears a page message raised while away when Back shows the open class again (RF-195, RF-249 line 86)', async () => {
    const ride = makeClass('Sunset climb');
    stubClass(ride);
    vi.mocked(api.getRunPayload).mockRejectedValue(new Error('no payload'));
    vi.mocked(api.listMoves).mockResolvedValue([
      {
        id: '00000000-0000-4000-8000-000000000001',
        name: 'Climb',
        description: null,
        template: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ] as never);
    vi.mocked(api.listUserMoves).mockResolvedValue([]);
    vi.mocked(api.songsByMove).mockResolvedValue([
      {
        track: {
          id: '00000000-0000-4000-8000-0000000000f1',
          ownerUserId: 'me',
          title: 'Shared Anthem',
          artist: 'DJ Test',
          albumArtUrl: null,
          durationMs: 180000,
          displayBpm: 128,
          isrc: null,
          createdAt: 1,
          updatedAt: 1,
        },
        placements: [
          {
            classId: '00000000-0000-4000-8000-0000000000e9',
            classTitle: 'Monday Power',
            classTrackId: '00000000-0000-4000-8000-0000000000d1',
            anchorMs: 60000,
            intensity: 'hard',
          },
        ],
      },
    ] as never);
    renderDashboard();
    fireEvent.click(await screen.findByRole('button', { name: classRowName('Sunset climb') }));
    await screen.findByRole('heading', { name: 'Sunset climb' });

    // Opening another class out of Movement pairing fails. No class owns that message, so it
    // outlasts leaving the Builder for Account.
    fireEvent.click(screen.getByRole('button', { name: 'Movement pairing' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('combobox'), {
      target: { value: 'm:00000000-0000-4000-8000-000000000001' },
    });
    vi.mocked(api.getClass).mockRejectedValueOnce(new Error('Could not open Monday Power.'));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Monday Power' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Could not open Monday Power.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(window.location.pathname).toBe('/account');
    expect(screen.getByText('Could not open Monday Power.')).toBeTruthy();

    // Back shows the class again, as it was, without the message from the other page.
    browserGoesTo(`/classes/${ride.id}`);

    expect(await screen.findByRole('heading', { name: 'Sunset climb' })).toBeTruthy();
    expect(window.location.pathname).toBe(`/classes/${ride.id}`);
    expect(screen.queryByText('Could not open Monday Power.')).toBeNull();
  });

  it('opens the destination a refreshed path names', async () => {
    vi.mocked(api.listClasses).mockResolvedValue(page([]));
    vi.mocked(api.listConnections).mockResolvedValue([]);
    vi.mocked(api.getMe).mockResolvedValue(ME);
    window.history.replaceState(null, '', '/account');
    renderDashboard();
    expect(
      (await screen.findByRole('button', { name: 'Account' })).getAttribute('aria-current'),
    ).toBe('page');
    expect(window.location.pathname).toBe('/account');
  });
});

describe('Live queue readiness Retry races (RF-201)', () => {
  const make = (title: string) => ({
    ...makeClass(title, 'owner', 'me'),
    trackCount: 1,
    totalDurationMs: 60_000,
  });
  const payload = () => {
    const p = liveRunPayload([{ classTrackId: 'ct-1', durationMs: 60_000 }]);
    p.sections = [];
    return p;
  };
  function queue(classes: ClassListItem[]) {
    return (
      <LiveWorkspace
        classes={classes}
        status="ready"
        onRetry={vi.fn()}
        onRunClass={vi.fn()}
        onOpenClass={vi.fn(async () => {})}
      />
    );
  }
  /** Beta fails its first read, then each later read waits on the next deferred. */
  function betaReads(beta: ClassListItem) {
    const reads: Array<ReturnType<typeof deferred<RunPayload>>> = [];
    let calls = 0;
    vi.mocked(api.getRunPayload).mockImplementation(async (id: string) => {
      if (id !== beta.id) return payload();
      calls += 1;
      if (calls === 1) throw new Error('readiness check failed');
      const read = deferred<RunPayload>();
      reads.push(read);
      return read.promise;
    });
    return reads;
  }

  it('drops a Retry result that an effect read for the same class overtook', async () => {
    const alpha = make('Alpha ride');
    const beta = make('Beta ride');
    const gamma = make('Gamma ride');
    const reads = betaReads(beta);
    const view = render(queue([alpha, beta]));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry readiness — Beta ride' }));
    // A candidate change while the Retry is in flight reads Beta again.
    view.rerender(queue([alpha, beta, gamma]));
    await waitFor(() => expect(reads).toHaveLength(2));
    expect(screen.queryByText('Checking readiness for Beta ride…')).toBeNull();

    // The newer read fails; the older Retry then lands ready. The older one is dropped.
    await act(async () => {
      reads[1]!.reject(new Error('still failing'));
      await reads[1]!.promise.catch(() => {});
    });
    await act(async () => {
      reads[0]!.resolve(payload());
      await reads[0]!.promise;
    });
    expect(await screen.findByRole('button', { name: 'Retry readiness — Beta ride' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Preflight Beta ride' })).toBeNull();
  });

  it('leaves no orphan result for a class removed during its Retry and added back', async () => {
    const alpha = make('Alpha ride');
    const beta = make('Beta ride');
    const reads = betaReads(beta);
    const view = render(queue([alpha, beta]));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry readiness — Beta ride' }));
    view.rerender(queue([alpha]));

    // Added back while the removed lifetime's Retry is still pending, Beta is
    // read again instead of waiting for that orphan read.
    view.rerender(queue([alpha, beta]));
    await waitFor(() => expect(reads).toHaveLength(2));
    const betaCard = screen
      .getAllByRole('article')
      .find((card) => card.textContent?.includes('Beta ride'))!;
    expect(betaCard.getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Preflight Beta ride' })).toBeNull();

    // Fail the re-added class's first lifetime read, then Retry it. Its Retry
    // must not reuse the removed lifetime's identity.
    await act(async () => {
      reads[1]!.reject(new Error('still failing'));
      await reads[1]!.promise.catch(() => {});
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry readiness — Beta ride' }));
    await waitFor(() => expect(reads).toHaveLength(3));
    await act(async () => {
      reads[0]!.resolve(payload());
      await reads[0]!.promise;
    });
    expect(screen.getByRole('button', { name: 'Checking readiness — Beta ride' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Preflight Beta ride' })).toBeNull();
  });
});
