import type { CreateClassMode } from './CreateClassDialog.js';
import {
  Component,
  createRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import type { ClassListItem } from '@ritmofit/shared';
import { getClassShelfPayload, listClassPlanBlocks, listClassTracks } from '../lib/api.js';
import { deleteClassConfirmMessage } from '../lib/class-delete.js';
import { observeViewportLayout } from '../lib/viewport-layout.js';
import { errMessage } from '../lib/errors.js';
import { DestructiveErrorIcon } from './DestructiveErrorIcon.js';
import { DIALOG_FOCUS_FALLBACK_ATTR, Dialog } from './Dialog.js';
import type { ClassDetailState } from '../lib/class-ordering.js';
import { creationNextStep, type CreationPlanContext } from '../lib/creation-next-step.js';
import { formatDuration, formatTemplateLabel } from '../lib/class-summary.js';
import { errorReference } from '../lib/error-reference.js';
import { libraryView, organizeClasses, type ListStatus } from '../lib/library-state.js';
import {
  coverGradientClass,
  jumpBackInClasses,
  LIBRARY_TEMPLATES,
  readinessMark,
  recentClasses,
  type LibraryTemplate,
} from '../lib/library-shell.js';
import { LoadingSkeleton, RecoveryState, RETRY_BUTTON_CLASS } from './SharedState.js';

const DETAIL_CONCURRENCY = 2;

/**
 * The library filter chips, kept apart from LIBRARY_TEMPLATES on purpose: a new
 * template card (HIIT, RF-165) does not add a filter chip by itself.
 */
type DisciplineFilter = 'all' | 'cycle' | 'sculpt';

type ClassesHomeProps = {
  classes: ClassListItem[];
  status: ListStatus;
  libraryError: string | null;
  activeTag: string | null;
  knownTags: string[];
  hasMore: boolean;
  loadingMore: boolean;
  copyBusy?: boolean;
  onOpen: (cls: ClassListItem) => void;
  onPreview: (cls: ClassListItem) => void;
  onDuplicate: (cls: ClassListItem) => Promise<void>;
  onDelete: (cls: ClassListItem) => Promise<void>;
  onSelectTag: (tag: string | null) => void;
  onClearTag: () => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onStartClass: (mode?: CreateClassMode) => void;
  onStartTemplate: (template: LibraryTemplate) => void;
  onImportPlaylist: () => void;
};

// React replaces the shelf, loading and recovery subtrees during library reads.
// Capture focus before that DOM mutation: the user may have moved anywhere since
// the request started. Only replace focus when this commit removed its owner.
export class ClassesHome extends Component<ClassesHomeProps> {
  private region = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate() {
    const active = document.activeElement;
    return this.region.current?.contains(active) ? active : null;
  }

  componentDidUpdate(_prev: ClassesHomeProps, _state: unknown, focused: Element | null) {
    if (focused && !focused.isConnected && document.activeElement === document.body) {
      const replacement = document.getElementById(focused.id);
      (
        replacement ??
        this.region.current?.querySelector<HTMLElement>(`[${DIALOG_FOCUS_FALLBACK_ATTR}]`)
      )?.focus();
    }
  }

  private library() {
    const { classes, status, libraryError, onRetry, onStartClass } = this.props;
    const view = libraryView(status, classes.length);

    if (view === 'loading') {
      return (
        <div data-dialog-focus-fallback="" tabIndex={-1}>
          <LoadingSkeleton label="Loading your classes" className="mx-auto w-full max-w-3xl" />
        </div>
      );
    }

    if (view === 'error') {
      return (
        <div className="mx-auto min-w-0 w-full max-w-3xl">
          <RecoveryState
            kind="unavailable"
            role="alert"
            statusLabel="Class library unavailable"
            title="Your library is temporarily unavailable."
            event={`Ritmo could not read the class list. Reference ${errorReference(
              'CLS',
              libraryError,
            )}.`}
            safety="Reading the list leaves saved classes unchanged."
            primaryAction={
              <button
                type="button"
                data-dialog-focus-fallback=""
                onClick={onRetry}
                className={RETRY_BUTTON_CLASS}
              >
                Try the library again
              </button>
            }
            secondaryAction={
              <button
                type="button"
                onClick={() => onStartClass()}
                className="min-h-11 rounded-control border border-interactive/50 px-4 font-ui text-sm font-semibold text-interactive sm:rounded-pill"
              >
                Start a new draft
              </button>
            }
          />
        </div>
      );
    }

    return (
      <>
        {status === 'error' && (
          <div className="mb-4 font-ui text-sm text-state-danger">
            <p role="alert">{libraryError}</p>
            <button type="button" className={RETRY_BUTTON_CLASS} onClick={onRetry}>
              Retry library
            </button>
          </div>
        )}
        <LibraryShell {...this.props} />
      </>
    );
  }

  render() {
    return (
      <div ref={this.region} className="contents">
        {this.library()}
      </div>
    );
  }
}

function LibraryShell({
  classes,
  activeTag,
  knownTags,
  hasMore,
  loadingMore,
  copyBusy,
  onOpen,
  onPreview,
  onDuplicate,
  onDelete,
  onSelectTag,
  onClearTag,
  onLoadMore,
  onStartClass,
  onStartTemplate,
  onImportPlaylist,
}: {
  classes: ClassListItem[];
  activeTag: string | null;
  knownTags: string[];
  hasMore: boolean;
  loadingMore: boolean;
  copyBusy?: boolean;
  onOpen: (cls: ClassListItem) => void;
  onPreview: (cls: ClassListItem) => void;
  onDuplicate: (cls: ClassListItem) => Promise<void>;
  onDelete: (cls: ClassListItem) => Promise<void>;
  onSelectTag: (tag: string | null) => void;
  onClearTag: () => void;
  onLoadMore: () => void;
  onStartClass: (mode?: CreateClassMode) => void;
  onStartTemplate: (template: LibraryTemplate) => void;
  onImportPlaylist: () => void;
}) {
  const searchId = useId();
  const recentsHeadingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const pinnedAppHeight = useRef(0);
  const keyboardNavigation = useRef(false);
  const classesToolbarRef = useRef<HTMLElement>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  const deletedRowIndex = useRef<number | null>(null);
  const rowMenus = useState<string | null>(null);
  const [openRow, setOpenRow] = rowMenus;
  const [query, setQuery] = useState('');
  const [pendingDelete, setPendingDelete] = useState<ClassListItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [copyError, setCopyError] = useState<{ id: string; message: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [discipline, setDiscipline] = useState<DisciplineFilter>('all');
  const [details, setDetails] = useState<Record<string, ClassDetailState>>({});
  const [plans, setPlans] = useState<Record<string, CreationPlanContext | null>>({});
  const [retryRevision, setRetryRevision] = useState(0);

  const candidateKey = classes.map((cls) => cls.id).join('|');
  // A row's readiness label comes from its own detail read. The list card's totals
  // change when a walk-away import finishes (RF-111) without the set of ids changing.
  const aggregateKey = classes
    .map((cls) => `${cls.id}:${cls.trackCount}:${cls.totalDurationMs}`)
    .join('|');
  const mounted = useRef(true);
  const rowReads = useRef(new Map<string, number>());
  const appliedReads = useRef(new Map<string, number>());
  // The count of each row's reads still pending, kept per run of the initial effect: a
  // run swaps in a new Map, and a read that started under an older Map is dropped, so
  // the reset never inherits an older run's reads (RF-296, RF-249 line 107).
  const readsInFlight = useRef(new Map<string, number>());
  const loadedAggregates = useRef(new Map<string, string>());

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Read one row's details. Reads of one row are numbered. A successful read applies
  // only if no newer successful read has applied, so a late older answer never
  // overwrites newer details, and a newer read that fails never throws away an older
  // read that succeeds (RF-291, RF-249 line 74). A read that started before the initial
  // effect last reset the rows never applies afterwards, so a row whose new read then
  // fails shows "Unavailable" instead of the older label (RF-296).
  const readRow = useCallback(async (cls: ClassListItem, live: () => boolean) => {
    const read = (rowReads.current.get(cls.id) ?? 0) + 1;
    rowReads.current.set(cls.id, read);
    const inFlight = readsInFlight.current;
    inFlight.set(cls.id, (inFlight.get(cls.id) ?? 0) + 1);
    const superseded = () =>
      !live() ||
      inFlight !== readsInFlight.current ||
      (appliedReads.current.get(cls.id) ?? 0) > read;
    try {
      const payload = await getClassShelfPayload(cls.id);
      if (!payload || !Array.isArray(payload.tracks)) {
        throw new Error('Class details unavailable');
      }
      if (superseded()) return;
      let plan: CreationPlanContext | null = null;
      try {
        // A plan can also start with a manual block or a playlist import.
        const blocks = await listClassPlanBlocks(cls.id);
        if (superseded()) return;
        const tracks = blocks.length ? await listClassTracks(cls.id) : [];
        if (superseded()) return;
        plan = { blocks, tracks };
      } catch {
        if (superseded()) return;
      }
      appliedReads.current.set(cls.id, read);
      setPlans((plansNow) => ({ ...plansNow, [cls.id]: plan }));
      setDetails((detailsNow) => ({ ...detailsNow, [cls.id]: { status: 'ready', payload } }));
    } catch {
      if (superseded()) return;
      // A failed re-read keeps the label the row already has, so the row never
      // says "Unavailable" beside a card whose totals the list just reported. A row
      // with no details yet shows the failure once no other read of it is pending,
      // because an older read may still succeed.
      const pending = (inFlight.get(cls.id) ?? 1) - 1;
      setDetails((detailsNow) =>
        detailsNow[cls.id]?.status === 'ready' || pending > 0
          ? detailsNow
          : { ...detailsNow, [cls.id]: { status: 'error' } },
      );
    } finally {
      inFlight.set(cls.id, (inFlight.get(cls.id) ?? 1) - 1);
    }
  }, []);

  useEffect(() => {
    let active = true;
    readsInFlight.current = new Map();
    setDetails(Object.fromEntries(classes.map((cls) => [cls.id, { status: 'loading' }])));
    setPlans({});
    loadedAggregates.current = new Map(
      classes.map((cls) => [cls.id, `${cls.trackCount}:${cls.totalDurationMs}`]),
    );
    const queue = [...classes];

    const worker = async () => {
      while (queue.length > 0) {
        const cls = queue.shift();
        if (!cls) return;
        await readRow(cls, () => active);
        if (!active) return;
      }
    };

    void Promise.all(
      Array.from({ length: Math.min(DETAIL_CONCURRENCY, queue.length) }, () => worker()),
    );
    return () => {
      active = false;
    };
  }, [candidateKey, retryRevision, readRow]);

  // A card update (an import that finished after the instructor walked away) makes
  // the row's details stale. Re-read just that row; the old label stays until the
  // new read lands, so the list does not flash.
  useEffect(() => {
    for (const cls of classes) {
      const signature = `${cls.trackCount}:${cls.totalDurationMs}`;
      const loaded = loadedAggregates.current.get(cls.id);
      if (loaded === undefined || loaded === signature) continue;
      loadedAggregates.current.set(cls.id, signature);
      void readRow(cls, () => mounted.current);
    }
  }, [aggregateKey]);

  const { jumpBack, recents } = useMemo(() => {
    const byDiscipline =
      discipline === 'all' || activeTag
        ? classes
        : classes.filter((cls) => cls.template === discipline);
    const visible = recentClasses(
      organizeClasses(byDiscipline, { query, sort: 'recently_updated' }),
    );
    const filtering = discipline !== 'all' || activeTag !== null || query.trim() !== '';
    const jumpBack = filtering ? [] : jumpBackInClasses(visible);
    const recents = visible.filter(({ id }) => !jumpBack.some((cls) => cls.id === id));
    return { jumpBack, recents };
  }, [activeTag, classes, discipline, query]);
  if (openRow && ![...jumpBack, ...recents].some((row) => row.id === openRow)) setOpenRow(null);
  const tagChips = [...new Set(activeTag ? [activeTag, ...knownTags] : knownTags)];

  const chooseDiscipline = (next: DisciplineFilter) => {
    setDiscipline(next);
    if (activeTag) onSelectTag(null);
  };

  const revealFocus = (target: HTMLElement, alignToTop = false) => {
    const { top, height } = target.getBoundingClientRect();
    if (!height) return;
    const toolbar = classesToolbarRef.current;
    const classesHeight =
      toolbar && !toolbar.contains(target) && getComputedStyle(toolbar).position === 'sticky'
        ? toolbar.getBoundingClientRect().height
        : 0;
    const offset = top - (pinnedAppHeight.current + classesHeight + 8);
    if (alignToTop || offset < 0) window.scrollBy(0, offset);
  };

  useLayoutEffect(() => {
    const shell = shellRef.current;
    const appToolbar = shell?.closest('main')?.querySelector<HTMLElement>('.rf-topbar');
    const classesToolbar = classesToolbarRef.current;
    if (!shell || !appToolbar || !classesToolbar) return;
    let previousOffset = -1;
    const updateOffset = () => {
      const appHeight = appToolbar.getBoundingClientRect().height;
      const classesHeight = classesToolbar.getBoundingClientRect().height;
      // Leave at least half of the viewport for class content. When the bars
      // would dominate it (zoom, short windows, wrapped navigation), scroll both.
      const pin = (appHeight + classesHeight) * 2 <= window.innerHeight;
      appToolbar.style.position = pin ? '' : 'static';
      classesToolbar.style.position = pin ? '' : 'static';
      const oldAppHeight = pinnedAppHeight.current;
      pinnedAppHeight.current = pin ? appHeight : 0;
      shell.style.setProperty('--classes-app-toolbar-height', `${pinnedAppHeight.current}px`);
      shell.style.setProperty('--classes-toolbar-height', `${pin ? classesHeight : 0}px`);
      const offset = pin ? appHeight + classesHeight : 0;
      const active = document.activeElement;
      if (
        (offset !== previousOffset || oldAppHeight !== pinnedAppHeight.current) &&
        keyboardNavigation.current &&
        active instanceof HTMLElement &&
        shell.contains(active)
      ) {
        revealFocus(active);
      }
      previousOffset = offset;
    };
    const stop = observeViewportLayout(updateOffset, appToolbar, classesToolbar);
    return () => {
      stop();
      // The app toolbar survives when Classes is replaced by another destination.
      appToolbar.style.removeProperty('position');
    };
  }, []);

  useEffect(() => {
    // Keyboard focus can enter from the app navigation outside this component.
    const onKey = () => {
      keyboardNavigation.current = true;
    };
    const onPointer = () => {
      keyboardNavigation.current = false;
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, []);

  const focusRecents = () => {
    const heading = recentsHeadingRef.current;
    if (!heading) return;
    revealFocus(heading, true);
    heading.focus({ preventScroll: true });
  };

  const closeDelete = () => {
    if (deleting) return;
    setPendingDelete(null);
    setDeleteError(null);
  };

  const confirmDelete = () => {
    if (!pendingDelete || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    setDeleteError(null);
    void (async () => {
      try {
        await onDelete(target);
        deletedRowIndex.current = [...jumpBack, ...recents].findIndex(
          (cls) => cls.id === target.id,
        );
        setPendingDelete(null);
      } catch (error) {
        setDeleteError(errMessage(error));
      } finally {
        setDeleting(false);
      }
    })();
  };

  // Dialog restores the surviving opener on cancellation. On success its row is
  // gone; after dialog cleanup, select the neighbor in the newly rendered list.
  useEffect(() => {
    const index = deletedRowIndex.current;
    if (pendingDelete || index === null) return;
    deletedRowIndex.current = null;
    const rows = shellRef.current?.querySelectorAll<HTMLButtonElement>('[data-class-open]');
    const neighbor = rows?.[Math.min(index, rows.length - 1)] ?? recentsHeadingRef.current;
    neighbor?.focus();
  }, [pendingDelete]);

  const renderClassRow = (cls: ClassListItem, featured = false) => (
    <ClassRow
      key={cls.id}
      cls={cls}
      featured={featured}
      copyError={copyError?.id === cls.id ? copyError.message : null}
      detail={details[cls.id]}
      plan={plans[cls.id]}
      onOpen={onOpen}
    >
      <RowMenu
        cls={cls}
        menus={rowMenus}
        detailStatus={details[cls.id]?.status}
        onPreview={onPreview}
        copyBusy={copyBusy}
        onDuplicate={async () => {
          setCopyError(null);
          try {
            await onDuplicate(cls);
          } catch (e) {
            setCopyError({
              id: cls.id,
              message: `Could not duplicate ${cls.title}. ${errMessage(e)}`,
            });
          }
        }}
        onAskDelete={() => {
          setDeleteError(null);
          setPendingDelete(cls);
        }}
        onRetryDetails={() => setRetryRevision((revision) => revision + 1)}
      />
    </ClassRow>
  );

  return (
    <div
      ref={shellRef}
      data-library-shell=""
      className="flex-col lg:grid"
      onFocus={(event) => {
        const { target, currentTarget } = event;
        if (!keyboardNavigation.current || !currentTarget.contains(target)) return;
        // Let native focus scrolling finish before correcting for the sticky headers.
        requestAnimationFrame(() => {
          if (keyboardNavigation.current && document.activeElement === target) revealFocus(target);
        });
      }}
    >
      <header ref={classesToolbarRef} className="sticky lg:static">
        <h2 className="font-display text-xl font-semibold text-text-primary">Your Classes</h2>
        <CreateMenu onStartClass={onStartClass} onImportPlaylist={onImportPlaylist} />
      </header>

      <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <section aria-labelledby="template-heading">
          <h2
            id="template-heading"
            tabIndex={-1}
            className="font-display text-2xl font-semibold tracking-[-0.02em] text-text-primary focus:outline-none"
          >
            Start from a template
          </h2>
          <div
            role="group"
            aria-label="Class templates"
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
          >
            {LIBRARY_TEMPLATES.map((tile) => (
              <button
                key={tile.template}
                type="button"
                onClick={() => onStartTemplate(tile.template)}
                className="flex min-h-24 flex-col items-start justify-between rounded-card border border-border-subtle bg-bg-raised p-4 text-left rf-focus-ring hover:border-border"
              >
                <span className="font-display text-xl font-semibold text-text-primary">
                  {tile.label}
                </span>{' '}
                <span className="mt-2 font-ui text-sm text-text-secondary">{tile.detail}</span>
              </button>
            ))}
          </div>
        </section>

        {jumpBack.length > 0 && (
          <section aria-labelledby="jump-back-heading" className="mt-8">
            <div className="flex items-end justify-between gap-3">
              <h2
                id="jump-back-heading"
                className="font-display text-2xl font-semibold tracking-[-0.02em] text-text-primary"
              >
                Jump back in
              </h2>
              <button
                type="button"
                onClick={focusRecents}
                className="min-h-11 shrink-0 rounded-control px-2 font-ui text-sm font-semibold text-interactive rf-focus-ring"
              >
                Go to Recents
              </button>
            </div>
            <ul className="mt-4 grid grid-cols-1 gap-3 xl:grid-cols-2">
              {jumpBack.map((cls) => renderClassRow(cls, true))}
            </ul>
          </section>
        )}
      </div>

      <section
        aria-labelledby="class-recents-heading"
        className="min-w-0 lg:col-start-1 lg:row-start-2"
      >
        <h2
          ref={recentsHeadingRef}
          data-dialog-focus-fallback=""
          id="class-recents-heading"
          tabIndex={-1}
          className="rounded-control font-display text-lg font-semibold text-text-primary rf-focus-ring"
        >
          Recents
        </h2>
        <div role="group" aria-label="Filter classes" className="mt-3 flex flex-wrap gap-2">
          {(['all', 'cycle', 'sculpt'] as const).map((filter) => (
            <FilterChip
              key={filter}
              pressed={!activeTag && discipline === filter}
              onClick={() => chooseDiscipline(filter)}
            >
              {filter === 'all' ? 'All' : formatTemplateLabel(filter)}
            </FilterChip>
          ))}
          {tagChips.map((tag) => (
            <FilterChip
              key={tag}
              pressed={activeTag === tag}
              onClick={() => {
                setDiscipline('all');
                onSelectTag(tag);
              }}
            >
              #{tag}
            </FilterChip>
          ))}
        </div>

        <div className="mt-4">
          <label htmlFor={searchId} className="font-ui text-xs font-semibold text-text-secondary">
            Search classes
          </label>
          <input
            id={searchId}
            type="text"
            role="searchbox"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name"
            className="mt-1.5 min-h-11 w-full rounded-control border border-border bg-bg-raised px-3 font-ui text-sm text-text-primary rf-focus-ring"
          />
        </div>

        {classes.length === 0 && !activeTag ? (
          <p className="mt-3 font-ui text-sm text-text-secondary">There are no classes yet.</p>
        ) : recents.length === 0 && jumpBack.length === 0 ? (
          <div className="mt-3">
            <p className="font-ui text-sm text-text-secondary">
              {classes.length === 0
                ? `No classes tagged #${activeTag}.`
                : 'No classes match this filter.'}
            </p>
            <button
              type="button"
              onClick={() => {
                document.getElementById(searchId)?.focus();
                if (classes.length > 0) {
                  setQuery('');
                  setDiscipline('all');
                }
                if (activeTag) onClearTag();
              }}
              className="rf-classes-reset-filter rf-focus-ring"
            >
              {classes.length === 0 ? `Clear #${activeTag} filter` : 'Show all classes'}
            </button>
          </div>
        ) : recents.length === 0 ? (
          <p className="mt-3 font-ui text-sm text-text-secondary">No other classes.</p>
        ) : (
          <ol className="mt-2 divide-y divide-border-subtle">
            {recents.map((cls) => renderClassRow(cls))}
          </ol>
        )}

        {hasMore && (
          <div className="mt-4">
            <button
              type="button"
              className="min-h-11 rounded-control sm:rounded-pill border border-interactive px-4 font-ui text-sm text-interactive aria-disabled:opacity-40 rf-focus-ring"
              onClick={loadingMore ? undefined : onLoadMore}
              aria-disabled={loadingMore}
            >
              {loadingMore ? 'Loading…' : 'Load more classes'}
            </button>
          </div>
        )}
      </section>
      {pendingDelete && (
        <Dialog
          onClose={closeDelete}
          label={deleteClassConfirmMessage(pendingDelete.title)}
          panelClassName="w-full max-w-md rounded-card bg-bg-raised p-5 shadow-lifted"
          initialFocusRef={cancelDeleteRef}
        >
          <p className="font-ui text-base leading-6 text-text-primary">
            {deleteClassConfirmMessage(pendingDelete.title)}
          </p>
          {deleteError && (
            <p role="alert" className="mt-3 font-ui text-sm text-state-danger">
              {deleteError}
            </p>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={confirmDelete}
              disabled={deleting}
              className="rf-classes-confirm-delete rf-focus-ring"
            >
              <DestructiveErrorIcon />
              {deleting ? '…' : 'Delete class'}
            </button>
            <button
              ref={cancelDeleteRef}
              type="button"
              onClick={closeDelete}
              disabled={deleting}
              className="rf-classes-cancel-delete rf-focus-ring"
            >
              Cancel
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

type MenuState = [string | null, Dispatch<SetStateAction<string | null>>];

function useClassActionsMenu(id: string, [openId, setOpenId]: MenuState) {
  const open = id === openId;
  const close = useCallback(
    () => setOpenId((current) => (current === id ? null : current)),
    [id, setOpenId],
  );
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      close();
      if (menuRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  return {
    open,
    toggle: () => setOpenId(open ? null : id),
    choose(action: () => void) {
      // A menu item unmounts after activation. Keep a surviving focus target
      // for in-place actions and dialogs that restore their opener.
      triggerRef.current?.focus({ preventScroll: true });
      close();
      action();
    },
    triggerRef,
    menuProps: {
      ref: menuRef,
      onBlur(event: ReactFocusEvent<HTMLDivElement>) {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      },
      onMouseDown(event: ReactMouseEvent<HTMLDivElement>) {
        if (event.button !== 0 || !(event.target instanceof Element)) return;
        const button = event.target.closest('button');
        if (!button) return;
        // Safari can blur the old button to body on mousedown, hiding the new
        // action before click. Move focus directly and leave click to activate it.
        event.preventDefault();
        button.focus({ preventScroll: true });
      },
    },
  };
}

function CreateMenu({
  onStartClass,
  onImportPlaylist,
}: {
  onStartClass: (mode?: CreateClassMode) => void;
  onImportPlaylist: () => void;
}) {
  const menuId = useId();
  const menus = useState<string | null>(null);
  const { open, toggle, choose, menuProps, triggerRef } = useClassActionsMenu(menuId, menus);

  return (
    <div {...menuProps} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={toggle}
        className="inline-flex min-h-11 items-center gap-1 rounded-control sm:rounded-pill rf-btn-primary px-4 font-ui text-sm font-semibold text-text-on-accent rf-focus-ring"
      >
        <span aria-hidden="true">+</span>
        Create
      </button>
      {open && (
        <div
          id={menuId}
          role="group"
          aria-label="Create a class"
          className="rf-classes-create-menu"
        >
          <MenuButton onClick={() => choose(() => onStartClass('empty'))}>New class</MenuButton>
          <MenuButton onClick={() => choose(() => onStartClass('scaffold'))}>
            From a template
          </MenuButton>
          <MenuButton onClick={() => choose(onImportPlaylist)}>Import a playlist</MenuButton>
        </div>
      )}
    </div>
  );
}

function MenuButton({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="rf-focus-ring">
      {children}
    </button>
  );
}

function FilterChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`min-h-11 rounded-pill border px-3 font-ui text-sm font-semibold rf-focus-ring ${
        pressed
          ? 'border-interactive bg-interactive/15 text-text-primary'
          : 'border-border-subtle text-text-secondary hover:border-interactive/45 hover:text-text-primary'
      }`}
    >
      {children}
    </button>
  );
}

function classMeta(
  cls: Pick<ClassListItem, 'template' | 'trackCount' | 'totalDurationMs'>,
): string {
  const type = formatTemplateLabel(cls.template) ?? 'Class';
  const tracks = `${cls.trackCount} ${cls.trackCount === 1 ? 'track' : 'tracks'}`;
  return `${type} · ${tracks} · ${formatDuration(cls.totalDurationMs)}`;
}

function ClassCover({ cls }: { cls: Pick<ClassListItem, 'coverImageUrl' | 'template'> }) {
  if (cls.coverImageUrl) {
    return (
      <img
        src={cls.coverImageUrl}
        alt=""
        className="h-10 w-10 shrink-0 rounded-control object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      data-cover="type-gradient"
      data-template={cls.template ?? 'none'}
      className={`h-10 w-10 shrink-0 rounded-control ${coverGradientClass(cls.template)}`}
    />
  );
}

function ClassRow({
  cls,
  featured,
  detail,
  plan,
  onOpen,
  children,
  copyError,
}: {
  cls: ClassListItem;
  featured: boolean;
  detail: ClassDetailState | undefined;
  plan: CreationPlanContext | null | undefined;
  onOpen: (cls: ClassListItem) => void;
  children: ReactNode;
  copyError: string | null;
}) {
  const step = creationNextStep(cls, detail, plan);
  const mark = readinessMark(step);
  const readinessId = `${cls.id}-readiness`;

  return (
    <li
      className={
        featured ? 'min-w-0 rounded-card border border-border-subtle bg-bg-raised p-2' : 'py-1'
      }
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-class-open=""
          id={`class-open-${cls.id}`}
          aria-describedby={readinessId}
          onClick={() => onOpen(cls)}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-control py-1 text-left rf-focus-ring"
        >
          <ClassCover cls={cls} />
          <span className="min-w-0">
            <span className="block truncate font-display text-base font-semibold text-text-primary">
              {cls.title}
            </span>{' '}
            <span
              className={`block font-data text-xs text-text-tertiary ${featured ? 'break-words' : 'truncate'}`}
            >
              {classMeta(cls)}
            </span>
          </span>
        </button>
        <span
          id={readinessId}
          className="inline-flex shrink-0 items-center gap-1.5 font-ui text-xs text-text-secondary"
        >
          {mark.dot ? (
            <span
              aria-hidden="true"
              data-readiness-dot=""
              className="h-2 w-2 shrink-0 rounded-full bg-state-caution"
            />
          ) : null}
          {mark.label}
        </span>
        {children}
      </div>
      {copyError && (
        <p className="font-ui text-sm text-state-danger" role="alert">
          {copyError}
        </p>
      )}
    </li>
  );
}

function RowMenu({
  cls,
  menus,
  detailStatus,
  onPreview,
  onDuplicate,
  copyBusy,
  onAskDelete,
  onRetryDetails,
}: {
  cls: ClassListItem;
  menus: MenuState;
  detailStatus: ClassDetailState['status'] | undefined;
  onPreview: (cls: ClassListItem) => void;
  onDuplicate: () => Promise<void>;
  copyBusy?: boolean;
  onAskDelete: () => void;
  onRetryDetails: () => void;
}) {
  const { open, toggle, choose, menuProps, triggerRef } = useClassActionsMenu(cls.id, menus);

  const detailAction = detailStatus === 'error' ? 'Retry details' : 'Rehearsal view';
  const activateDetail =
    detailStatus === 'error'
      ? onRetryDetails
      : detailStatus === 'ready'
        ? () => onPreview(cls)
        : undefined;

  return (
    <div {...menuProps} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        id={`class-actions-${cls.id}`}
        aria-label={`More actions — ${cls.title}`}
        onClick={toggle}
        className="rf-classes-row-trigger rf-focus-ring"
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <div className="rf-classes-row-menu">
          <button
            type="button"
            id={`class-detail-${cls.id}`}
            aria-disabled={!activateDetail}
            onClick={activateDetail && (() => choose(activateDetail))}
            aria-label={`${detailAction} — ${cls.title}`}
            className="rf-focus-ring"
          >
            {detailAction}
          </button>
          {cls.accessLevel === 'owner' && (
            <>
              <button
                type="button"
                aria-disabled={copyBusy}
                onClick={copyBusy ? undefined : () => choose(() => void onDuplicate())}
                id={`class-duplicate-${cls.id}`}
                aria-label={`Duplicate — ${cls.title}`}
                className="rf-focus-ring"
              >
                Duplicate
              </button>
              <button
                type="button"
                onClick={() => choose(onAskDelete)}
                id={`class-delete-${cls.id}`}
                aria-label={`Delete — ${cls.title}`}
                className="rf-classes-danger rf-focus-ring"
              >
                <DestructiveErrorIcon />
                Delete
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
