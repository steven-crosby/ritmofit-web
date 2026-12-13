// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ClassListItem, ClassPlanBlock, RunPayload } from '@ritmofit/shared';
import { ClassesHome } from './ClassesHome.js';
import * as api from '../lib/api.js';
import type { LibraryTemplate } from '../lib/library-shell.js';
import { labelInNameMismatches } from '../lib/label-in-name.js';

vi.mock('../lib/api.js');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(api.listClassPlanBlocks).mockReset();
  vi.mocked(api.listClassTracks).mockReset();
  window.sessionStorage.clear();
});

function cls(index: number, over: Partial<ClassListItem> = {}): ClassListItem {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    ownerUserId: 'owner',
    title: `Class ${index}`,
    description: null,
    template: 'cycle',
    status: 'draft',
    visibility: 'private',
    timelineMode: 'sequential',
    targetDurationMs: null,
    scaffoldRecipeId: null,
    featuredCategory: null,
    coverImageUrl: null,
    tags: [],
    createdAt: index,
    updatedAt: index,
    lastOpenedAt: null,
    accessLevel: 'owner',
    trackCount: 1,
    totalDurationMs: 60_000,
    albumArtUrls: [],
    ...over,
  };
}

function payload(title: string): RunPayload {
  return {
    class: { title, totalDurationMs: 120_000 },
    tracks: [0, 1].map((position) => ({
      classTrackId: `${title}-track-${position}`,
      position,
      intensity: 'hard',
      track: { durationMs: 60_000 },
      providerRefs: [],
      cues: [],
      moves: [],
      displayBpm: null,
    })),
  } as unknown as RunPayload;
}

function renderHome(
  classes: ClassListItem[],
  options: {
    status?: 'loading' | 'ready' | 'error';
    activeTag?: string | null;
    knownTags?: string[];
    hasMore?: boolean;
    onOpen?: (cls: ClassListItem) => void;
    onPreview?: (cls: ClassListItem) => void;
    onDelete?: (cls: ClassListItem) => Promise<void>;
    onStartClass?: (mode?: 'scaffold' | 'empty') => void;
    onStartTemplate?: (template: LibraryTemplate) => void;
    onImportPlaylist?: () => void;
    onSelectTag?: (tag: string | null) => void;
  } = {},
) {
  const home = (items: ClassListItem[]) => (
    <ClassesHome
      classes={items}
      status={options.status ?? 'ready'}
      libraryError={null}
      activeTag={options.activeTag ?? null}
      knownTags={options.knownTags ?? []}
      hasMore={options.hasMore ?? false}
      loadingMore={false}
      onOpen={options.onOpen ?? (() => {})}
      onPreview={options.onPreview ?? (() => {})}
      onDuplicate={async () => {}}
      onDelete={options.onDelete ?? (async () => {})}
      onSelectTag={options.onSelectTag ?? (() => {})}
      onClearTag={() => {}}
      onRetry={() => {}}
      onLoadMore={() => {}}
      onStartClass={options.onStartClass ?? (() => {})}
      onStartTemplate={options.onStartTemplate ?? (() => {})}
      onImportPlaylist={options.onImportPlaylist ?? (() => {})}
    />
  );
  const view = render(home(classes));
  return { ...view, updateRows: (items: ClassListItem[]) => view.rerender(home(items)) };
}

function expectClassRows(section: HTMLElement, titles: string[]) {
  const rows = within(section).getAllByRole('listitem');
  expect(rows).toHaveLength(titles.length);
  for (const [index, title] of titles.entries()) {
    expect(
      within(rows[index]!).getByRole('button', { name: `${title} Cycle · 1 track · 1:00` }),
    ).toBeTruthy();
  }
}

describe('ClassesHome library shell', () => {
  it('keeps focus on the same class controls when a row switches shelves in either direction', () => {
    const classes = [1, 2, 3, 4, 5].map((index) => cls(index));
    const { updateRows } = renderHome(classes);
    const jump = screen.getByRole('region', { name: 'Jump back in' });
    const recents = screen.getByRole('region', { name: 'Recents' });
    const name = 'More actions — Class 5';
    const trigger = within(recents).getByRole('button', { name });
    trigger.focus();
    updateRows(classes.slice(1));
    const promoted = within(jump).getByRole('button', { name });
    expect(document.activeElement).toBe(promoted);
    fireEvent.click(promoted);
    const action = { name: 'Duplicate — Class 5' };
    within(jump).getByRole('button', action).focus();
    updateRows(classes);
    expect(document.activeElement).toBe(within(recents).getByRole('button', action));
    updateRows(classes.slice(1));
    expect(document.activeElement).toBe(within(jump).getByRole('button', action));
    const search = screen.getByRole('searchbox');
    fireEvent.focusOut(document.activeElement!, { relatedTarget: search });
    search.focus();
    updateRows(classes);
    expect(document.activeElement).toBe(search);
    expect(within(recents).getByRole('button', { name }).getAttribute('aria-expanded')).toBe(
      'false',
    );
  });

  it('drops the hero line and the readiness tabs', () => {
    renderHome([cls(1)]);
    expect(
      screen.queryByRole('heading', { name: 'Pick up where the energy left off.' }),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', {
        name: 'Pick a discipline. Ritmo lays out the class. You bring the music.',
      }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ready to teach' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Needs work' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Your Classes' })).toBeTruthy();
  });

  it('offers Cycle, Pilates and HIIT templates in the Create dialog order', () => {
    const onStartTemplate = vi.fn();
    renderHome([cls(1)], { onStartTemplate });
    const templates = screen.getByRole('group', { name: 'Class templates' });
    const tiles = within(templates).getAllByRole('button');
    const cycle = within(templates).getByRole('button', { name: 'Cycle Blocks for a ride.' });
    const pilates = within(templates).getByRole('button', { name: 'Pilates Blocks for the mat.' });
    const hiit = within(templates).getByRole('button', { name: 'HIIT Blocks for intervals.' });
    expect(tiles).toEqual([cycle, pilates, hiit]);
    fireEvent.click(hiit);
    expect(onStartTemplate).toHaveBeenCalledWith('hiit');
    fireEvent.click(cycle);
    expect(onStartTemplate).toHaveBeenCalledWith('cycle');
  });

  it('lays the three templates out with no orphan: stacked on a phone, three across from sm', () => {
    renderHome([cls(1)]);
    const classes = screen.getByRole('group', { name: 'Class templates' }).className.split(' ');
    expect(classes).toContain('grid-cols-1');
    expect(classes).toContain('sm:grid-cols-3');
    expect(classes).not.toContain('grid-cols-2');
  });

  it('does not add a HIIT filter chip with the HIIT template', () => {
    renderHome([cls(1)]);
    const filters = screen.getByRole('group', { name: 'Filter classes' });
    expect(within(filters).getByRole('button', { name: 'Cycle' })).toBeTruthy();
    expect(within(filters).getByRole('button', { name: 'Pilates' })).toBeTruthy();
    expect(within(filters).queryByRole('button', { name: /HIIT/ })).toBeNull();
  });

  it('shows readiness as text, with the dot only repeating it', async () => {
    vi.mocked(api.getClassShelfPayload).mockResolvedValue(payload('Class 1'));
    renderHome([cls(1, { title: 'Needs choreography' })]);
    const label = await screen.findByText('Needs cues');
    expect(label.className).not.toContain('sr-only');
    const dot = label.parentElement?.querySelector('[data-readiness-dot]');
    expect(dot?.getAttribute('aria-hidden')).toBe('true');
    // Status is caution, never copper: copper marks identity and the primary action (RF-135).
    expect(dot?.className).toContain('bg-state-caution');
    expect(dot?.className).not.toContain('bg-brand');
  });

  it('does not flag a class whose only gap is missing tempo (RF-166)', async () => {
    const base = payload('Class 1');
    const tempoOnly = {
      ...base,
      tracks: base.tracks.map((entry) => ({
        ...entry,
        providerRefs: [{ provider: 'spotify' }],
        cues: [{ id: `${entry.classTrackId}-cue` }],
        moves: [{ id: `${entry.classTrackId}-move` }],
        displayBpm: null,
      })),
    } as unknown as RunPayload;
    vi.mocked(api.getClassShelfPayload).mockResolvedValue(tempoOnly);
    renderHome([cls(1, { title: 'No tempo yet' })]);
    expect(await screen.findByText('Ready')).toBeTruthy();
    expect(screen.queryByText('Needs tempo')).toBeNull();
    expect(document.querySelector('[data-readiness-dot]')).toBeNull();
  });

  it('orders Recents by last opened, not last edited', () => {
    renderHome([
      cls(1, { title: '[QA] Edited lately', lastOpenedAt: 100, updatedAt: 9_000 }),
      cls(2, { title: '[QA] Opened lately', lastOpenedAt: 300, updatedAt: 1 }),
      cls(3, { title: '[QA] Never opened', lastOpenedAt: null, updatedAt: 8_000 }),
    ]);
    expectClassRows(screen.getByRole('region', { name: 'Recents' }), [
      '[QA] Opened lately',
      '[QA] Edited lately',
      '[QA] Never opened',
    ]);
  });

  it('keeps [QA] classes in All and out of Jump back in', () => {
    renderHome([
      cls(1, { title: '[QA] Session expired', lastOpenedAt: 900 }),
      cls(2, { title: 'Saturday ride', lastOpenedAt: 400 }),
      cls(3, { title: 'Morning ride', lastOpenedAt: 100 }),
    ]);
    const jump = screen.getByRole('region', { name: 'Jump back in' });
    expect(within(jump).queryByText('[QA] Session expired')).toBeNull();
    expectClassRows(jump, ['Saturday ride', 'Morning ride']);
    expect(within(jump).getByRole('button', { name: 'Go to Recents' })).toBeTruthy();
    const recents = screen.getByRole('region', { name: 'Recents' });
    expectClassRows(recents, ['[QA] Session expired']);
  });

  it('hides Jump back in when every class is a [QA] class, and All still lists it', () => {
    renderHome([cls(1, { title: '[QA] Import smoke', lastOpenedAt: 50 })]);
    expect(screen.queryByRole('region', { name: 'Jump back in' })).toBeNull();
    expect(
      screen.getByRole('button', { name: '[QA] Import smoke Cycle · 1 track · 1:00' }),
    ).toBeTruthy();
  });

  it('limits Jump back in to four classes', () => {
    renderHome(
      [1, 2, 3, 4, 5].map((index) =>
        cls(index, { title: `Ride ${index}`, lastOpenedAt: index * 10 }),
      ),
    );
    const jump = screen.getByRole('region', { name: 'Jump back in' });
    expectClassRows(jump, ['Ride 5', 'Ride 4', 'Ride 3', 'Ride 2']);
    expectClassRows(screen.getByRole('region', { name: 'Recents' }), ['Ride 1']);
  });

  it('keeps a long title inside its Jump back in card on a phone', () => {
    const long = 'Supercalifragilisticexpialidociousridethatneverendsandkeepsgoingforever';
    renderHome([cls(1, { title: long, lastOpenedAt: 10 })]);
    const jump = screen.getByRole('region', { name: 'Jump back in' });
    const list = within(jump).getByRole('list');
    // jsdom cannot measure layout. A zero-minimum column is what lets `truncate` clip:
    // the implicit `auto` column grows to the title's full width and widens the page.
    expect(list.className.split(' ')).toContain('grid-cols-1');
    expect(list.className.split(' ')).toContain('xl:grid-cols-2');
    const item = within(list).getByRole('listitem');
    expect(item.className.split(' ')).toContain('min-w-0');
    expect(within(item).getByText(long).className).toContain('truncate');
  });

  it('keeps templates and hides Jump back in when there are no classes yet', () => {
    renderHome([]);
    expect(screen.getByText('There are no classes yet.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Start from a template' })).toBeTruthy();
    expect(
      screen.getByRole('group', { name: 'Class templates' }).querySelectorAll('button'),
    ).toHaveLength(3);
    expect(screen.queryByRole('region', { name: 'Jump back in' })).toBeNull();
  });

  it('places templates before the class list on a phone, and keeps Create on screen', () => {
    renderHome([cls(1, { title: 'Saturday ride' })]);
    const templates = screen
      .getByRole('heading', { name: 'Start from a template' })
      .closest('section');
    const recents = screen.getByRole('heading', { name: 'Recents' }).closest('section');
    const create = screen.getByRole('button', { name: 'Create' });
    const header = create.closest('header');
    // Phone is one column and follows the DOM order for keyboard navigation.
    expect(header?.nextElementSibling).toBe(templates?.parentElement);
    expect(templates?.parentElement?.nextElementSibling).toBe(recents);
    expect(templates?.parentElement?.className).toContain('lg:col-start-2');
    expect(recents?.className).toContain('lg:col-start-1');
    const shell = document.querySelector('[data-library-shell]');
    expect(shell?.className).toContain('flex-col');
    expect(shell?.className).toContain('lg:grid');
    expect(header?.className).toContain('sticky');
    expect(create.className).toContain('rf-btn-primary');
  });

  it('opens New class, From a template, and Import a playlist from Create', () => {
    const onStartClass = vi.fn();
    const onImportPlaylist = vi.fn();
    renderHome([cls(1)], { onStartClass, onImportPlaylist });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByRole('button', { name: 'New class' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'From a template' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import a playlist' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New class' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'From a template' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import a playlist' }));
    expect(onStartClass).toHaveBeenNthCalledWith(1, 'empty');
    expect(onStartClass).toHaveBeenNthCalledWith(2, 'scaffold');
    expect(onImportPlaylist).toHaveBeenCalledTimes(1);
  });

  it('labels the search field and filters the list without hiding [QA] classes from All', () => {
    renderHome(
      [
        cls(1, { title: 'Saturday ride', tags: ['morning'] }),
        cls(2, { title: '[QA] Session expired' }),
      ],
      { knownTags: ['morning'] },
    );
    expect(screen.getByRole('searchbox', { name: 'Search classes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '#morning' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search classes' }), {
      target: { value: 'saturday' },
    });
    expectClassRows(screen.getByRole('region', { name: 'Recents' }), ['Saturday ride']);
    expect(screen.queryByRole('region', { name: 'Jump back in' })).toBeNull();
  });

  it('uses a stored cover and never provider artwork', () => {
    const art = 'https://i.scdn.co/image/provider-art.jpg';
    const cover = 'https://example.com/stored-cover.jpg';
    renderHome([
      cls(1, { title: 'Covered', coverImageUrl: cover, albumArtUrls: [art] }),
      cls(2, { title: 'Gradient', template: 'sculpt', albumArtUrls: [art] }),
    ]);
    expect(document.body.innerHTML).toContain(cover);
    expect(document.body.innerHTML).not.toContain(art);
    const gradient = document.querySelector('[data-cover="type-gradient"]');
    expect(gradient?.getAttribute('data-template')).toBe('sculpt');
    expect(gradient?.className).toContain('from-interactive');
  });

  it('reads every loaded class for the readiness label', async () => {
    vi.mocked(api.getClassShelfPayload).mockImplementation(async (id: string) => payload(id));
    renderHome(Array.from({ length: 3 }, (_, index) => cls(index + 1)));
    await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(3));
    expect(await screen.findAllByText('Needs cues')).toHaveLength(3);
    expect(api.listClassTracks).not.toHaveBeenCalled();
  });

  it('keeps every control name containing its visible text, in every state (RF-142, WCAG 2.5.3)', async () => {
    vi.mocked(api.getClassShelfPayload).mockRejectedValue(new Error('offline'));
    const classes = [1, 2, 3, 4, 5].map((index) => cls(index, { tags: ['morning'] }));
    const view = renderHome(classes, { hasMore: true, knownTags: ['morning'] });
    await screen.findAllByText('Unavailable');
    const check = () => labelInNameMismatches(view.container.ownerDocument.body);
    expect(check()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByRole('button', { name: 'New class' })).toBeTruthy();
    expect(check()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    // The row menu, with its owner actions and the failed-detail retry, at once.
    fireEvent.click(screen.getAllByRole('button', { name: /^More actions — / })[0]!);
    expect(screen.getByRole('button', { name: /^Retry details — / })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Duplicate — / })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Delete — / })).toBeTruthy();
    expect(check()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: /^Delete — / }));
    expect(screen.getByRole('button', { name: 'Delete class' })).toBeTruthy();
    expect(check()).toEqual([]);
  });

  it('keeps the empty and filtered-empty control names containing their visible text', () => {
    const empty = renderHome([]);
    expect(labelInNameMismatches(empty.container)).toEqual([]);
    empty.unmount();
    const filtered = renderHome([cls(1)]);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search classes' }), {
      target: { value: 'zzz' },
    });
    expect(screen.getByRole('button', { name: 'Show all classes' })).toBeTruthy();
    expect(labelInNameMismatches(filtered.container)).toEqual([]);
  });

  it('keeps a failed detail distinct and retries without hiding the class', async () => {
    vi.mocked(api.getClassShelfPayload).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(api.getClassShelfPayload).mockResolvedValue(payload('Class 1'));
    renderHome([cls(1)]);
    expect(await screen.findByText('Unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Class 1 Cycle · 1 track · 1:00' })).toBeTruthy();
    const menu = screen.getByRole('button', { name: 'More actions — Class 1' });
    fireEvent.click(menu);
    const retry = screen.getByRole('button', { name: 'Retry details — Class 1' });
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByText('Needs cues')).toBeTruthy();
    expect(document.activeElement).toBe(menu);
    fireEvent.click(menu);
    const duplicate = screen.getByRole('button', { name: 'Duplicate — Class 1' });
    duplicate.focus();
    fireEvent.click(duplicate);
    expect(document.activeElement).toBe(menu);
    fireEvent.click(screen.getByRole('button', { name: 'More actions — Class 1' }));
    expect(screen.getByRole('button', { name: 'Rehearsal view — Class 1' })).toBeTruthy();
  });

  describe('a row re-read after its card totals change (RF-111, RF-249 lines 74 and 77)', () => {
    const changed = (over: Partial<ClassListItem> = {}) =>
      cls(1, { trackCount: 2, totalDurationMs: 120_000, ...over });

    function deferred<T>() {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    /** A payload whose row label is "No tracks", to tell it from payload()'s "Needs cues". */
    const emptyPayload = () =>
      ({ class: { title: 'Class 1', totalDurationMs: 0 }, tracks: [] }) as unknown as RunPayload;

    it('keeps the row label when a re-read fails, instead of "Unavailable" beside real totals', async () => {
      vi.mocked(api.getClassShelfPayload).mockResolvedValueOnce(payload('Class 1'));
      const { updateRows } = renderHome([cls(1)]);
      expect(await screen.findByText('Needs cues')).toBeTruthy();

      const reread = deferred<RunPayload>();
      vi.mocked(api.getClassShelfPayload).mockReturnValueOnce(reread.promise);
      updateRows([changed()]);
      await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(2));
      await act(async () => reread.reject(new Error('offline')));

      expect(screen.getByRole('button', { name: 'Class 1 Cycle · 2 tracks · 2:00' })).toBeTruthy();
      expect(screen.getByText('Needs cues')).toBeTruthy();
      expect(screen.queryByText('Unavailable')).toBeNull();
    });

    it('still shows a failed first read as unavailable, and a later re-read can fix it', async () => {
      vi.mocked(api.getClassShelfPayload).mockRejectedValueOnce(new Error('offline'));
      const { updateRows } = renderHome([cls(1)]);
      expect(await screen.findByText('Unavailable')).toBeTruthy();
      const menu = screen.getByRole('button', { name: 'More actions — Class 1' });
      fireEvent.click(menu);
      expect(screen.getByRole('button', { name: 'Retry details — Class 1' })).toBeTruthy();
      fireEvent.click(menu);
      expect(screen.queryByRole('button', { name: 'Retry details — Class 1' })).toBeNull();

      vi.mocked(api.getClassShelfPayload).mockResolvedValueOnce(payload('Class 1'));
      updateRows([changed()]);
      expect(await screen.findByText('Needs cues')).toBeTruthy();
      expect(screen.queryByText('Unavailable')).toBeNull();
    });

    it('drops a re-read that started before the class set changed, so a failed new read shows unavailable (RF-296)', async () => {
      vi.mocked(api.getClassShelfPayload).mockResolvedValueOnce(payload('Class 1'));
      const { updateRows } = renderHome([cls(1)]);
      expect(await screen.findByText('Needs cues')).toBeTruthy();

      const older = deferred<RunPayload>();
      vi.mocked(api.getClassShelfPayload).mockReturnValueOnce(older.promise);
      updateRows([changed()]);
      await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(2));

      // The set of class ids changes while that aggregate re-read is still pending.
      const newer = deferred<RunPayload>();
      vi.mocked(api.getClassShelfPayload).mockReturnValueOnce(newer.promise);
      vi.mocked(api.getClassShelfPayload).mockResolvedValue(payload('Class 2'));
      updateRows([changed(), cls(2)]);
      await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(4));

      await act(async () => older.resolve(payload('Class 1')));
      await act(async () => newer.reject(new Error('offline')));

      expect(await screen.findByText('Unavailable')).toBeTruthy();
      expect(screen.getAllByText('Unavailable')).toHaveLength(1);
      expect(screen.getAllByText('Needs cues')).toHaveLength(1);
    });

    it('keeps Recents unavailable when the new class-set read fails before an old re-read succeeds (RF-300)', async () => {
      const older = deferred<RunPayload>();
      const newer = deferred<RunPayload>();
      const read = vi.mocked(api.getClassShelfPayload);
      read
        .mockResolvedValueOnce(payload('Class 1'))
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise)
        .mockResolvedValue(payload('Class 2'));
      const { updateRows } = renderHome([cls(1)]);
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search classes' }), {
        target: { value: 'Class 1' },
      });
      const recents = within(screen.getByRole('region', { name: 'Recents' }));
      expect(await recents.findByText('Needs cues')).toBeTruthy();

      updateRows([changed()]);
      await waitFor(() => expect(read).toHaveBeenNthCalledWith(2, cls(1).id));

      updateRows([changed(), cls(2)]);
      await waitFor(() => expect(read).toHaveBeenNthCalledWith(3, cls(1).id));
      expect(recents.getByText('Checking')).toBeTruthy();
      await act(async () => newer.reject(new Error('offline')));

      expect(recents.getByText('Unavailable')).toBeTruthy();
      fireEvent.click(recents.getByRole('button', { name: 'More actions — Class 1' }));
      expect(recents.getByRole('button', { name: 'Retry details — Class 1' })).toBeTruthy();

      await act(async () => older.resolve(emptyPayload()));

      expect(recents.getByText('Unavailable')).toBeTruthy();
      expect(recents.getByRole('button', { name: 'Retry details — Class 1' })).toBeTruthy();
      expect(recents.queryByText('No tracks')).toBeNull();
    });

    it('keeps an older read that succeeds when a newer read of the row fails', async () => {
      const first = deferred<RunPayload>();
      const second = deferred<RunPayload>();
      vi.mocked(api.getClassShelfPayload)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const { updateRows } = renderHome([cls(1)]);
      await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(1));
      updateRows([changed()]);
      await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(2));

      await act(async () => second.reject(new Error('offline')));
      expect(screen.queryByText('Unavailable')).toBeNull();
      await act(async () => first.resolve(payload('Class 1')));

      expect(await screen.findByText('Needs cues')).toBeTruthy();
      expect(screen.queryByText('Unavailable')).toBeNull();
    });

    it('drops an older read that lands after a newer read of the row succeeded', async () => {
      const first = deferred<RunPayload>();
      const second = deferred<RunPayload>();
      vi.mocked(api.getClassShelfPayload)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const { updateRows } = renderHome([cls(1)]);
      await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(1));
      updateRows([changed()]);
      await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(2));

      await act(async () => second.resolve(emptyPayload()));
      expect(await screen.findByText('No tracks')).toBeTruthy();
      await act(async () => first.resolve(payload('Class 1')));

      expect(screen.getByText('No tracks')).toBeTruthy();
      expect(screen.queryByText('Needs cues')).toBeNull();
    });

    it('ignores a re-read that lands after the library unmounts', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(api.getClassShelfPayload).mockResolvedValueOnce(payload('Class 1'));
      const { updateRows, unmount } = renderHome([cls(1)]);
      expect(await screen.findByText('Needs cues')).toBeTruthy();

      const reread = deferred<RunPayload>();
      vi.mocked(api.getClassShelfPayload).mockReturnValueOnce(reread.promise);
      updateRows([changed()]);
      await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(2));
      unmount();
      await act(async () => reread.resolve(payload('Class 1')));

      expect(api.listClassPlanBlocks).toHaveBeenCalledTimes(1);
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    });
  });

  it('names the exact plan gap on the row (RF-134)', async () => {
    const empty = payload('UXF-1');
    empty.tracks = [];
    empty.class.totalDurationMs = 0;
    vi.mocked(api.getClassShelfPayload).mockResolvedValue(empty);
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([
      { id: 'b1', position: 0, targetDurationMs: 360_000 } as ClassPlanBlock,
    ]);
    vi.mocked(api.listClassTracks).mockResolvedValue([]);
    renderHome([
      cls(1, {
        title: 'UXF-1',
        trackCount: 0,
        totalDurationMs: 0,
        scaffoldRecipeId: 'cycle_45_v1',
      }),
    ]);
    expect(await screen.findByText('1 block empty')).toBeTruthy();
    expect(screen.queryByText('Needs music')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ready to teach' })).toBeNull();
    expect(api.listClassPlanBlocks).toHaveBeenCalledWith(cls(1).id);
    expect(api.listClassTracks).toHaveBeenCalledWith(cls(1).id);
  });

  it('recognizes an empty draft after the last scaffold block was removed', async () => {
    const empty = payload('Emptied');
    empty.tracks = [];
    empty.class.totalDurationMs = 0;
    vi.mocked(api.getClassShelfPayload).mockResolvedValue(empty);
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([]);
    renderHome([cls(1, { trackCount: 0, totalDurationMs: 0, scaffoldRecipeId: 'cycle_45_v1' })]);
    expect(await screen.findByText('No tracks')).toBeTruthy();
    expect(screen.queryByText('Plan has no music')).toBeNull();
    expect(api.listClassTracks).not.toHaveBeenCalled();
  });

  it('shows an over-time manual block as runnable without a scaffold recipe', async () => {
    const run = payload('Manual');
    run.tracks.splice(1);
    run.tracks[0]!.track.durationMs = 190_000;
    run.class.totalDurationMs = 190_000;
    vi.mocked(api.getClassShelfPayload).mockResolvedValue(run);
    vi.mocked(api.listClassPlanBlocks).mockResolvedValue([
      { id: 'manual', position: 0, targetDurationMs: 60_000 } as ClassPlanBlock,
    ]);
    vi.mocked(api.listClassTracks).mockResolvedValue([
      { id: run.tracks[0]!.classTrackId, planBlockId: 'manual' } as Awaited<
        ReturnType<typeof api.listClassTracks>
      >[number],
    ]);
    renderHome([cls(1, { title: 'Manual' })]);
    expect(await screen.findByText('Ready to run')).toBeTruthy();
    expect(document.querySelector('[data-readiness-dot]')).toBeNull();
  });

  it('limits concurrent detail requests to two', async () => {
    const releases: Array<(value: RunPayload) => void> = [];
    vi.mocked(api.getClassShelfPayload).mockImplementation(
      () =>
        new Promise<RunPayload>((resolve) => {
          releases.push(resolve);
        }),
    );
    renderHome([
      cls(1, { title: 'First', lastOpenedAt: 2 }),
      cls(2, { title: 'Second', lastOpenedAt: 1 }),
    ]);
    await waitFor(() => expect(api.getClassShelfPayload).toHaveBeenCalledTimes(2));
    expectClassRows(screen.getByRole('region', { name: 'Jump back in' }), ['First', 'Second']);
    releases[0]?.(payload('First'));
    releases[1]?.(payload('Second'));
    await screen.findAllByText('Needs cues');
    expectClassRows(screen.getByRole('region', { name: 'Jump back in' }), ['First', 'Second']);
  });

  it('confirms with the class title before deleting', async () => {
    const onDelete = vi.fn(async () => {});
    renderHome([cls(1, { title: 'Morning Climb' }), cls(2, { title: 'Evening Ride' })], {
      onDelete,
    });

    fireEvent.click(screen.getByRole('button', { name: 'More actions — Morning Climb' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete — Morning Climb' }));
    expect(
      screen.getByRole('dialog', { name: "Delete 'Morning Climb'? This can't be undone." }),
    ).toBeTruthy();
    expect(screen.getByText("Delete 'Morning Climb'? This can't be undone.")).toBeTruthy();
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Morning Climb Cycle · 1 track · 1:00' }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'More actions — Morning Climb' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete — Morning Climb' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete class' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
    expect(onDelete.mock.calls[0]?.[0]?.title).toBe('Morning Climb');
    expect(screen.queryByRole('button', { name: 'Delete — Evening Ride' })).toBeNull();
  });

  it('returns focus to the row menu when delete is cancelled or dismissed', () => {
    renderHome([cls(1, { title: 'Morning Climb' })]);
    const menu = screen.getByRole('button', { name: 'More actions — Morning Climb' });

    menu.focus();
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole('button', { name: 'Delete — Morning Climb' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(menu);

    fireEvent.click(menu);
    fireEvent.click(screen.getByRole('button', { name: 'Delete — Morning Climb' }));
    fireEvent.keyDown(
      screen.getByRole('dialog', { name: "Delete 'Morning Climb'? This can't be undone." }),
      { key: 'Escape' },
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(menu);
  });

  it('keeps the class listed when delete fails', async () => {
    const onDelete = vi.fn(async () => {
      throw new Error('still in a live set');
    });
    renderHome([cls(1, { title: 'Morning Climb' })], { onDelete });
    fireEvent.click(screen.getByRole('button', { name: 'More actions — Morning Climb' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete — Morning Climb' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete class' }));
    expect((await screen.findByRole('alert')).textContent).toContain('still in a live set');
    expect(screen.getByText("Delete 'Morning Climb'? This can't be undone.")).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Morning Climb Cycle · 1 track · 1:00' }),
    ).toBeTruthy();
  });

  it('hides delete from an editor and a viewer', () => {
    renderHome([cls(1, { title: 'Shared ride', accessLevel: 'edit' })]);
    fireEvent.click(screen.getByRole('button', { name: 'More actions — Shared ride' }));
    expect(screen.queryByRole('button', { name: 'Delete — Shared ride' })).toBeNull();
    cleanup();
    renderHome([cls(2, { title: 'Viewed ride', accessLevel: 'view' })]);
    fireEvent.click(screen.getByRole('button', { name: 'More actions — Viewed ride' }));
    expect(screen.queryByRole('button', { name: 'Delete — Viewed ride' })).toBeNull();
  });
});
