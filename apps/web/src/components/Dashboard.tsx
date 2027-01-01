/** Minimal authenticated builder: create a class, add a tagged track, see the timeline. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  Suspense,
  Component,
  lazy,
  type ButtonHTMLAttributes,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import {
  PLAYLIST_SONG_BLOCK_CAP,
  providerCapabilities,
  type Class,
  type ClassPlanBlock,
  type ClassWithAccess,
  type ClassListItem,
  type ClassTemplate,
  type ClassTrack,
  type Intensity,
  type MusicConnectionView,
  type Provider,
  type ProviderPlaylistSummary,
  type RunPayload,
  type RunPayloadTrackEntry,
  type TrackSearchResult,
  type User,
} from '@ritmofit/shared';
import {
  listClasses,
  createClass,
  copyClass,
  copyClassTrack,
  updateClass,
  deleteClass,
  listClassTracks,
  addTrack,
  updateClassTrack,
  deleteClassTrack,
  reorderTracks,
  updateCue,
  updatePlacedMove,
  getRunPayload,
  lookupBpm,
  addClassTag,
  removeClassTag,
  uploadClassCover,
  getClass,
  ApiError,
  markClassOpened,
  listConnections,
  listLikesPage,
  listPlaylists,
  listPlaylistTracks,
  searchProvider,
  getMe,
  updateMe,
} from '../lib/api.js';
import {
  isDashboardRoute,
  navigate,
  parseRoute,
  stepTo,
  takeSelfPop,
  usePathname,
  type AppRoute,
} from '../lib/app-route.js';
import {
  classCopies,
  createPlaylistImport,
  dismissPlaylistImport,
  isUnfinished,
  loadDifferentSongs,
  openSongs,
  playlistRepeats,
  replacePlaylistImport,
  runPlaylistImport,
  settleImports,
  usePlaylistImport,
  type ClassContents,
  type DifferentSong,
  type PlaylistImport,
} from '../lib/playlist-imports.js';
import { useProviderConnect } from '../lib/use-provider-connect.js';
import { ProviderConnectAction } from './ProviderConnectAction.js';
import { DifferentSongsPicker, PlaylistSongPicker } from './PlaylistSongPicker.js';
import { consumeConnectionReturn, rememberConnectionReturn } from '../lib/connection-return.js';
import { setLiveActive, signOutByUser } from '../lib/session-guard.js';
import {
  ConnectionStateMark,
  accountConnectionMark,
  musicConnectionMark,
  type ConnectionMarkKind,
} from './ConnectionStateMark.js';
import { moveItem } from '../lib/reorder.js';
import {
  avgBpm,
  formatDuration,
  cardSummaryFromPayload,
  CREATE_TEMPLATE_OPTIONS,
  formatTemplateLabel,
} from '../lib/class-summary.js';
import { formatLastOpened } from '../lib/relative-time.js';
import {
  canRunPayload,
  formatDurationInput,
  isStoredClock,
  parseClockToMs,
  parseDurationInput,
  runBlockedMessage,
} from '../lib/duration.js';
import { classReadiness } from '../lib/readiness.js';
import {
  nextEmptyPlanBlock,
  type PlanGap,
  type ScaffoldDiscipline,
} from '../lib/class-scaffold.js';
import { deleteClassConfirmMessage } from '../lib/class-delete.js';
import { errMessage } from '../lib/errors.js';
import { errorReference } from '../lib/error-reference.js';
import { classDetailReducer, initialClassDetailState } from '../lib/class-detail-state.js';
import {
  libraryView,
  organizeClasses,
  DEFAULT_CLASS_SORT,
  type ClassSortKey,
  type ListStatus,
} from '../lib/library-state.js';
import { useOnline } from '../lib/use-online.js';
import { useAsyncAction } from '../lib/use-async-action.js';
import {
  PROVIDER_ORDER,
  providerCapabilityTruth,
  providerConnectionState,
  providerLabel,
} from '../lib/providers.js';
import {
  appendSongPage,
  classifyPlaylistDrillInError,
  defaultLibraryKind,
  filterLibrary,
  LIBRARY_SORT_OPTIONS,
  serverSongSearchState,
  recordSongSearchAutoLoadSend,
  shouldAutoLoadForSearch,
  SONG_SEARCH_AUTOLOAD_BOUND,
  songSearchAutoLoadClock,
  songSearchAutoLoadDelay,
  songSearchKeepLoadingTap,
  songSearchAutoLoadPaced,
  songSearchAutoLoadSpent,
  songSearchMode,
  songSearchScopeNote,
  musicChipBadge,
  musicChipOffersReconnect,
  musicConnectionNotice,
  musicLibraryFailure,
  musicLibraryKinds,
  orderLibrary,
  playlistMetaLine,
  SPOTIFY_ALLOWLIST_CODE,
  PROVIDER_QUOTA_CODE,
  libraryFailureExplainsItself,
  recallMusicView,
  rememberMusicView,
  resolveMusicKind,
  resolveMusicProvider,
  type LibrarySort,
  type MusicLibraryKind,
  type MusicView,
} from '../lib/music-library.js';
import { flushSync } from 'react-dom';
import { DIALOG_FOCUS_FALLBACK_ATTR, Dialog } from './Dialog.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import { ClassPulse } from './ClassPulse.js';
import { TimelineStrip } from './TimelineStrip.js';
import { SegmentBand } from './SegmentBand.js';
import { lazyWithReload, lazyWithReloadAndPreload } from '../lib/lazyWithReload.js';
import { loadSongRowPreview, preloadSongRowPreview } from './song-row-preview-load.js';
import { IntensityReadout } from './IntensityReadout.js';
import { IntensitySegmentedControl } from './IntensitySegmentedControl.js';
import { ClassReadinessSummary } from './ClassReadinessSummary.js';
import { PlaylistCautionAlert } from './PlaylistCautionAlert.js';
import type { CreateClassMode } from './CreateClassDialog.js';
import type { StartClassFromPlacement } from './SongsByMoveDialog.js';
import { ClassPlanBlocks, planBlockOptionLabel, type PlanBlockTarget } from './ClassPlanBlocks.js';
import { SourceList, sourceCandidateKey } from './SourceList.js';
import { placementArrived } from '../lib/placement-copy.js';
import { orderPicks, songPickKey, songPickScope, useSongPicks } from '../lib/song-picks.js';
import {
  consumeOnboardingVideoPending,
  markOnboardingVideoDismissed,
} from '../lib/onboarding-video.js';
import { DestructiveErrorIcon } from './DestructiveErrorIcon.js';
import { observeViewportLayout } from '../lib/viewport-layout.js';
import { BuilderWorkspace } from './BuilderWorkspace.js';
import { ClassesHome } from './ClassesHome.js';
import { LibraryOrganizeControls, TagFilter } from './LibraryOrganize.js';
import { LoadingSkeleton, RecoveryState, RETRY_BUTTON_CLASS, StatusLabel } from './SharedState.js';
import { ProviderCapabilityLedger } from './ProviderCapabilityLedger.js';
import { ClassCoverArt, TrackArt } from './TrackArt.js';
import { LiveWorkspaceLayout } from './LiveWorkspaceLayout.js';

// Code-split the heavy, interaction-gated surfaces into their own chunks so the
// initial builder paint doesn't ship Live mode, the choreography editor, or the
// modal dialogs. Each loads on first use behind a <Suspense> boundary below.
const LiveMode = lazyWithReload(() =>
  import('./LiveMode.js').then((m) => ({ default: m.LiveMode })),
);
// The Live queue (RF-208): loaded the first time Live opens, which keeps the
// startup bundle under its budget.
const liveWorkspaceChunk = lazyWithReloadAndPreload(() =>
  import('./LiveWorkspace.js').then((m) => ({ default: m.LiveWorkspace })),
);
const LiveWorkspace = liveWorkspaceChunk.Component;
const TrackSearch = lazyWithReload(() =>
  import('./TrackSearch.js').then((m) => ({ default: m.TrackSearch })),
);
const OnboardingVideoDialog = lazyWithReload(() =>
  import('./OnboardingVideoDialog.js').then((m) => ({ default: m.OnboardingVideoDialog })),
);
// Form failures belong to the initiating dialog. A late rejection must not
// reload a workspace the instructor has already returned to.
const CreateClassDialog = lazy<typeof import('./CreateClassDialog.js').CreateClassDialog>(() =>
  import('./CreateClassDialog.js').then(
    (m) => ({ default: m.CreateClassDialog }),
    () => ({ default: CreateFormStatus }),
  ),
);
function CreateFormStatus({ onClose, loading }: { onClose: () => void; loading?: boolean }) {
  return (
    <Dialog
      label="Create a class"
      onClose={onClose}
      panelClassName="rounded-panel bg-bg-raised p-4"
    >
      <p role={loading ? 'status' : 'alert'}>
        {loading ? 'Loading class form…' : 'The class form could not load.'}
      </p>
      <button type="button" className="min-h-11 px-2 rf-focus-ring" onClick={onClose}>
        Cancel
      </button>
      {!loading && (
        <button
          type="button"
          className="min-h-11 px-2 rf-focus-ring"
          onClick={() => window.location.reload()}
        >
          Reload app
        </button>
      )}
    </Dialog>
  );
}
const ConnectionsDialog = lazyWithReload(() =>
  import('./ConnectionsDialog.js').then((m) => ({ default: m.ConnectionsDialog })),
);
const SongsByMoveDialog = lazyWithReload(() =>
  import('./SongsByMoveDialog.js').then((m) => ({ default: m.SongsByMoveDialog })),
);
const ClassSummaryView = lazyWithReload(() =>
  import('./ClassSummaryView.js').then((m) => ({ default: m.ClassSummaryView })),
);
const CuesSection = lazyWithReload(() =>
  import('./ChoreographyEditor.js').then((m) => ({ default: m.CuesSection })),
);
const MovesSection = lazyWithReload(() =>
  import('./ChoreographyEditor.js').then((m) => ({ default: m.MovesSection })),
);
// Manual clip-window preview for the selected track — shares the playback adapter
// stack with Live Mode, so it code-splits alongside those chunks (not the initial
// builder paint) and loads when a track is selected.
const TrackPreview = lazyWithReload(() =>
  import('./TrackPreview.js').then((m) => ({ default: m.TrackPreview })),
);
// Music › Songs inline row player (RF-172). Same playback chunks as TrackPreview.
// MusicWorkspace loads it with the Songs view and renders the loaded component
// directly, so a ▶ tap mounts it (and calls play()) inside the tap. A lazy
// component would suspend on its first render even with the chunk cached, and
// play after the tap. The lazy one covers only a tap before the chunk arrives.
const SongRowPreviewLazy = lazyWithReload(loadSongRowPreview);
type SongRowPreviewComponent = Awaited<ReturnType<typeof loadSongRowPreview>>['default'];
// Music › Songs pick mode (RF-151) loads with the Songs view, not the startup
// bundle: its rows, bar and sheet share one chunk.
const loadSongPicks = () => import('./SongPicks.js');
const SongPickList = lazyWithReload(() =>
  loadSongPicks().then((m) => ({ default: m.SongPickList })),
);
const SongPickBar = lazyWithReload(() => loadSongPicks().then((m) => ({ default: m.SongPickBar })));
const SongPickCreateDialog = lazyWithReload(() =>
  loadSongPicks().then((m) => ({ default: m.SongPickCreateDialog })),
);

type DashboardDestination = 'classes' | 'music' | 'live' | 'account';

/** The destination a path names (RF-129). Class paths live under Classes. */
function destinationForRoute(route: AppRoute): DashboardDestination {
  if (route.kind === 'music') return 'music';
  if (route.kind === 'live-home') return 'live';
  if (route.kind === 'account') return 'account';
  return 'classes';
}

const destinationLabels = { classes: 'Classes', music: 'Music', live: 'Live', account: 'Account' };
const destinations = Object.keys(destinationLabels) as DashboardDestination[];

/** A class path that could not be opened: a wrong or dead link, or a failed load. */
interface RouteProblem {
  classId: string;
  toLive: boolean;
  missing: boolean;
  message: string;
}

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * The first character of a name for an avatar chip, upper-cased. It takes a whole
 * grapheme cluster, not a UTF-16 unit or a code point, so an emoji or other non-BMP first
 * character is not split into half a surrogate pair (RF-292, RF-249 line 80) and ZWJ
 * sequences, flags, skin tones, keycaps and combining marks stay whole (RF-298, RF-249
 * line 99).
 */
function initialOf(name: string): string {
  const first = GRAPHEME_SEGMENTER.segment(name)[Symbol.iterator]().next();
  return first.done ? '' : first.value.segment.toUpperCase();
}

/** How long the "Class created" notice stays up (RF-111). */
const CREATED_NOTICE_MS = 6_000;

interface CollectionImportResult {
  classId: string;
  classTitle: string;
  /** The import's record. Saved playlists reads and finishes the same one. */
  importId: string;
}

/** The class couldn't be read, or a write may have landed, so no count is certain. */
const importUnconfirmed = (record: PlaylistImport) =>
  record.pending != null || record.classUnread === true;

function collectionImportMessage(classTitle: string, record: PlaylistImport) {
  if (importUnconfirmed(record)) {
    return `The import into ${classTitle} is unconfirmed. Confirm the previous import before adding more songs.`;
  }
  const total = record.songs.length;
  const open = openSongs(record).length;
  const removed = record.songs.filter((song) => song.deleted).length;
  // A song the class got another way is in the class all the same.
  const imported = record.songs.filter(
    (song) => song.state === 'covered' || (song.state === 'placed' && !song.deleted),
  ).length;
  const tracks = total === 1 ? '1 track' : `${total} tracks`;
  const remaining = open ? ` ${open} still ${open === 1 ? 'needs' : 'need'} attention.` : '';
  if (removed) {
    return `${imported} of ${tracks} in ${classTitle}. ${removed} removed.${remaining}`;
  }
  if (imported === total) {
    return `${total === 1 ? '' : 'All '}${tracks} imported into ${classTitle}.`;
  }
  return `${imported} of ${tracks} imported into ${classTitle}.${remaining}`;
}

/** Full-screen Suspense fallback while a lazy chunk (e.g. Live mode) loads. */
function LoadingScreen() {
  return (
    <main className="flex min-h-screen items-center justify-center">
      <p className="font-ui text-text-tertiary">Loading…</p>
    </main>
  );
}

type DetailWorkspaceOwner = { classId: string; session: object };
type DetailRefreshOrigin = 'mutation' | 'live-return' | 'playlist-import';

// An authorized request can settle after signing out and remounting Dashboard.
const playlistImportListeners = new Set<(userId: string, classId: string) => void>();
type ClassMetadataPatch = Partial<
  Pick<Class, 'title' | 'updatedAt' | 'tags' | 'coverImageUrl' | 'timelineMode'>
>;
type ApplyClassUpdate = (classId: string, patch: ClassMetadataPatch, renameOrder?: number) => void;
type ClassReadState = {
  published: number;
  partial?: number;
  detailed?: boolean;
  mutation: number;
  version: number;
  title?: string;
  signature?: string;
};

function classReadState(reads: Map<string, ClassReadState>, classId: string): ClassReadState {
  const existing = reads.get(classId);
  if (existing) return existing;
  const state = { published: 0, mutation: 0, version: 0 };
  reads.set(classId, state);
  return state;
}

function mergeClassPatch<T extends Class>(cls: T, patch: Partial<NoInfer<T>>): T {
  return { ...cls, ...patch, updatedAt: Math.max(cls.updatedAt, patch.updatedAt ?? 0) };
}

/** Builder and Classes share the newest known title for each class. */
function reconcileClassTitle<T extends Class>(card: ClassReadState, cls: T): T {
  if (card.title === undefined || cls.updatedAt > card.version) {
    card.title = cls.title;
    card.version = cls.updatedAt;
  }
  return cls.title === card.title && cls.updatedAt >= card.version
    ? cls
    : { ...cls, title: card.title, updatedAt: Math.max(cls.updatedAt, card.version) };
}

export function Dashboard({
  userId,
  userName,
  sessionLost = false,
}: {
  userId: string;
  userName: string;
  /** The session ended while Live was running; Live stays up with a quiet line. */
  sessionLost?: boolean;
}) {
  const [profileName, setProfileName] = useState(userName);
  useEffect(() => {
    // Warm Live only after the initial dashboard paint. A failed speculative
    // import is intentionally quiet; lazyWithReloadAndPreload leaves reload
    // recovery for an explicit Live open.
    const preload = () => void liveWorkspaceChunk.preload();
    if (typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(preload, { timeout: 1_500 });
      return () => window.cancelIdleCallback(idleId);
    }
    const timeoutId = window.setTimeout(preload, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);
  // The URL names the screen (RF-129): read once here, then kept in sync below.
  const pathname = usePathname();
  const [initialRoute] = useState(() => parseRoute(window.location.pathname));
  const [destination, setDestination] = useState<DashboardDestination>(() =>
    destinationForRoute(initialRoute),
  );
  // Music reopens where the viewer left it (RF-137). State here outlives the
  // MusicWorkspace mount, so this works even when storage is unavailable.
  const [musicView, setMusicView] = useState<MusicView | null>(() => recallMusicView(userId));
  // A successful redirect is consumed when Music resolves its initial service.
  const musicReturnProvider = useRef<Provider | null>(null);
  // RF-152: when each Songs search autoload request went out (on `songSearchAutoLoadClock`,
  // a monotonic clock, RF-264), across search sessions and
  // services. Held here, not in MusicWorkspace, so leaving Music and coming back within
  // the minute keeps the budget (the server's likes limit is per user).
  const songAutoLoadSentAt = useRef<number[]>([]);
  const rememberView = useCallback(
    (view: MusicView) => {
      setMusicView(view);
      rememberMusicView(userId, view);
    },
    [userId],
  );
  const [classes, setClasses] = useState<ClassListItem[]>([]);
  const updateCard = useCallback((id: string, patch: Partial<ClassListItem>) => {
    setClasses((items) =>
      items.map((item) => (item.id === id ? mergeClassPatch(item, patch) : item)),
    );
  }, []);
  const [listStatus, setListStatus] = useState<ListStatus>('loading');
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [hasMoreClasses, setHasMoreClasses] = useState(false);
  const [loadingMoreClasses, setLoadingMoreClasses] = useState(false);
  // Server-side tag (theme) search. `activeTag` drives the UI; the ref lets the
  // memoized loaders read the current filter without re-creating on every change.
  // `knownTags` accumulates every tag seen on an unfiltered page so the quick-fill
  // pills persist even while a filter narrows the list to one tag.
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const activeTagRef = useRef<string | null>(null);
  // Reads crossing a confirmed class update need a fresh page.
  const listRequest = useRef<{ cursor: string | null; tag?: string; members?: Set<string> }>({
    cursor: null,
  });
  const account = useMemo(
    () => ({
      active: true,
      revision: 0,
      opened: new Map<string, number>(),
      readSequence: 0,
      cardReads: new Map<string, ClassReadState>(),
      renames: new Map<string, { updatedAt: number; order: number }>(),
    }),
    [userId],
  );
  const isAccountCurrent = useCallback(() => account.active, [account]);
  // The pending 1 s retry timers of the card lookup (RF-297, RF-249 line 96). They are
  // cleared when the Dashboard unmounts or the account changes, so none outlives it.
  const cardRetryTimers = useRef(new Set<number>());
  const [knownTags, setKnownTags] = useState<string[]>([]);
  const [selected, setSelected] = useState<ClassWithAccess | null>(null);
  const [detail, dispatchDetail] = useReducer(classDetailReducer, initialClassDetailState);
  const detailRequestId = useRef(0);
  const liveRequestId = useRef(0);
  const pendingLiveRequest = useRef<{ classId: string; requestId: number } | null>(null);
  // Each class opening has a logical session; Live suspends its presentation.
  // Reopening A after visiting B creates another session, while returning from
  // Live must still reconcile legitimate writes from the suspended session.
  const detailWorkspace = useRef<DetailWorkspaceOwner | null>(null);
  const readyWorkspace = useRef<DetailWorkspaceOwner | null>(null);
  const detailCacheIsFresh = useRef(false);
  // Enter and Exit update ownership synchronously so pending reports can settle
  // during the transition before React commits the next screen.
  const liveSession = useRef<{ suspendedBuilder: DetailWorkspaceOwner | null } | null>(null);
  const workspaceOwner = detailWorkspace.current;
  const [refreshWarning, setRefreshWarning] = useState<{
    owner: DetailWorkspaceOwner;
    origin: DetailRefreshOrigin;
    message: string;
    retrying: boolean;
  } | null>(null);
  const refreshRetryRef = useRef<HTMLButtonElement>(null);
  const restoreRefreshFocus = useRef(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const builderEntry = useRef<{ classId: string; preferAddMusic: boolean } | null>(null);
  const libraryRef = useRef<ClassesHome>(null);
  const copyRequest = useRef<object | null>(null);
  const [copyBusy, setCopyBusy] = useState(false);
  const [live, setLive] = useState<RunPayload | null>(null);
  useEffect(() => setLiveActive(live != null), [live]);
  useEffect(() => () => setLiveActive(false), []);
  const online = useOnline();
  // Live Mode is a full-tree swap (see the `if (live)` early return below), so the
  // control that opened it never survives to be refocused on exit — the dashboard
  // remounts fresh. Restore focus to the primary heading instead, the same
  // deterministic-landmark discipline as #250's preflight entry-focus fix.
  const focusMusicOnImport = useRef(false);
  const dashboardHeadingRef = useRef<HTMLHeadingElement>(null);
  const restoreFocusOnExitRef = useRef(false);
  useEffect(() => {
    if (live || !restoreFocusOnExitRef.current) return;
    restoreFocusOnExitRef.current = false;
    dashboardHeadingRef.current?.focus();
  }, [live]);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const [songsByMoveOpen, setSongsByMoveOpen] = useState(false);
  const [playlistBrowse, setPlaylistBrowse] = useState<{
    provider: Provider;
    playlists: ProviderPlaylistSummary[];
    playlistId: string;
  } | null>(null);
  useLayoutEffect(() => {
    account.active = true;
    setCopyBusy(false);
    setPlaylistBrowse(null);
    setSongsByMoveOpen(false);
    const retryTimers = cardRetryTimers.current;
    return () => {
      copyRequest.current = null;
      account.active = false;
      for (const timer of retryTimers) window.clearTimeout(timer);
      retryTimers.clear();
      listRequest.current = { cursor: null };
    };
  }, [account]);
  const [onboardingVideoOpen, setOnboardingVideoOpen] = useState(false);
  const [oauthResult, setOauthResult] = useState<{ connected?: string; error?: string } | null>(
    null,
  );
  // A Builder action notice (a failed Run live, a failed track save) belongs to the
  // class it came from. It leaves with that class: Back to Classes, another
  // destination or another Builder. Notices nothing owns (the import handoff, a
  // library action) stay until something replaces them. The owner travels with the
  // message (RF-292, RF-249 line 87), so a later notice with the same words but no
  // owner is never mistaken for it.
  const [notice, setNotice] = useState<{
    message: string;
    ownerClassId: string | null;
    importId?: string;
  } | null>(null);
  const error = notice?.message ?? null;
  const setError = useCallback(
    (message: string | null) => setNotice(message ? { message, ownerClassId: null } : null),
    [],
  );
  const reportOwnedNotice = useCallback((classId: string, message: string | null) => {
    setNotice(message ? { message, ownerClassId: classId } : null);
  }, []);
  const dropOwnedNotice = useCallback((keepClassId?: string) => {
    setNotice((current) =>
      current?.ownerClassId != null && current.ownerClassId !== keepClassId ? null : current,
    );
  }, []);
  // An error or clear belongs to the visit that started it, even if the same
  // class has reopened. Live pauses the visit, and Exit restores its session.
  const reportBuilderNotice = useCallback(
    (owner: DetailWorkspaceOwner | null, message: string | null) => {
      const activeLiveSession = liveSession.current;
      const current = activeLiveSession
        ? activeLiveSession.suspendedBuilder
        : detailWorkspace.current;
      if (!owner || owner.session !== current?.session) return;
      reportOwnedNotice(owner.classId, message);
    },
    [reportOwnedNotice],
  );
  const [liveRestoreError, setLiveRestoreError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<CollectionImportResult | null>(null);
  const importRecord = usePlaylistImport(importResult?.importId);
  const importNeedsAttention =
    importRecord != null && (isUnfinished(importRecord) || importUnconfirmed(importRecord));
  // The Builder can show that a lost write landed. Its error then goes too, but a refusal stays.
  useEffect(() => {
    if (!importRecord || importRecord.error) return;
    setNotice((current) => (current?.importId === importRecord.id ? null : current));
  }, [importRecord]);
  // Choosing different songs, here or in Saved playlists, replaces the import this message shows.
  useEffect(() => {
    const next = importRecord?.replacedBy;
    if (!next) return;
    setImportResult((current) =>
      current?.importId === importRecord.id ? { ...current, importId: next } : current,
    );
  }, [importRecord]);
  /** What the message's import is doing now. */
  const [importAction, setImportAction] = useState<
    'retry' | 'dismiss' | 'choose' | 'replace' | null
  >(null);
  const refocusImport = useRef(false);
  const importMessageRef = useRef<HTMLParagraphElement>(null);
  // An action can remove or disable the button that was tapped. Focus then goes to the message.
  useEffect(() => {
    if (importAction) {
      refocusImport.current = true;
      return;
    }
    if (refocusImport.current && document.activeElement === document.body)
      importMessageRef.current?.focus({ preventScroll: true });
    refocusImport.current = false;
  }, [importAction]);
  const [differentSongs, setDifferentSongs] = useState<{
    importId: string;
    songs: DifferentSong[];
  } | null>(null);
  // RF-111: a class finished creating after its dialog was closed. Say so briefly
  // instead of pulling the instructor into it; a fresh object restarts the timer.
  const [createdNotice, setCreatedNotice] = useState<{ title: string } | null>(null);
  useEffect(() => {
    if (!createdNotice) return;
    const timer = window.setTimeout(() => setCreatedNotice(null), CREATED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [createdNotice]);

  const [creator, setCreator] = useState<{
    mode: CreateClassMode;
    discipline: ScaffoldDiscipline | null;
  } | null>(null);
  const libraryActive = destination === 'classes' && !selected && !live;
  const [cardPreview, setCardPreview] = useState<ClassListItem | null>(null);
  useLayoutEffect(() => {
    if (!libraryActive) {
      setCardPreview(null);
      return;
    }
    // Retire rehearsal on Back or Forward even if its module has not mounted
    // or the browser lands on another entry for the same Classes URL.
    const dismissPreview = () => setCardPreview(null);
    window.addEventListener('popstate', dismissPreview);
    return () => window.removeEventListener('popstate', dismissPreview);
  }, [libraryActive]);
  const closeCreator = () => setCreator(null);
  useLayoutEffect(() => {
    if (!libraryActive) setCreator(null);
  }, [libraryActive]);
  const focusClassCreator = (
    mode: CreateClassMode = 'scaffold',
    discipline: ScaffoldDiscipline | null = null,
  ) => setCreator({ mode, discipline });

  const loadClassPage = useCallback(
    async (append = false) => {
      if (!account.active) return;
      if (!append) {
        listRequest.current = { cursor: null, tag: activeTagRef.current ?? undefined };
        setHasMoreClasses(false);
      }
      const request = listRequest.current;
      const cursor = request.cursor;
      if (append && !cursor) return;
      // Consume the cursor synchronously. Only this request can publish its
      // successor or return it for retry after a pagination failure.
      request.cursor = null;
      setLoadingMoreClasses(append);
      setLibraryError(null);
      try {
        while (request === listRequest.current) {
          const revision = account.revision;
          const read = ++account.readSequence;
          const page = await listClasses(undefined, cursor ?? undefined, request.tag);
          if (request !== listRequest.current) return;
          if (revision !== account.revision) continue;
          const members = (request.members ??= new Set());
          const items = page.items
            .filter((cls) => cls.ownerUserId === userId && !members.has(cls.id))
            .map((cls) => reconcileClassTitle(classReadState(account.cardReads, cls.id), cls));
          for (const cls of items) {
            members.add(cls.id);
            const card = classReadState(account.cardReads, cls.id);
            card.published = Math.max(card.published, read);
            card.signature = JSON.stringify({
              trackCount: cls.trackCount,
              totalDurationMs: cls.totalDurationMs,
              albumArtUrls: cls.albumArtUrls,
            });
          }
          setClasses((current) => (append ? [...current, ...items] : items));
          setSelected((current) => {
            const listed = current && items.find(({ id }) => id === current.id);
            return current && listed && current.title !== listed.title
              ? mergeClassPatch(current, { title: listed.title, updatedAt: listed.updatedAt })
              : current;
          });
          request.cursor = page.nextCursor;
          setHasMoreClasses(!!page.nextCursor);
          setKnownTags((previous) =>
            [...new Set([...previous, ...items.flatMap((cls) => cls.tags)])].sort(),
          );
          setListStatus('ready');
          return;
        }
      } catch (e) {
        if (request !== listRequest.current) return;
        request.cursor = cursor;
        if (!append) setListStatus('error');
        setLibraryError(errMessage(e));
      } finally {
        if (request === listRequest.current) setLoadingMoreClasses(false);
      }
    },
    [account, userId],
  );

  // Switch the server-side tag filter (null clears it) and reload from page 1.
  const applyTagFilter = useCallback(
    async (tag: string | null) => {
      if (!account.active) return;
      activeTagRef.current = tag;
      setActiveTag(tag);
      setListStatus('loading');
      await loadClassPage();
    },
    [account, loadClassPage],
  );

  useEffect(() => {
    void loadClassPage();
  }, [loadClassPage]);

  useEffect(() => {
    if (consumeOnboardingVideoPending()) setOnboardingVideoOpen(true);
  }, []);

  useEffect(() => {
    // The Classes library names itself; an open class names the page after the class.
    const title =
      destination === 'classes'
        ? (selected?.title ?? destinationLabels.classes)
        : destinationLabels[destination];
    document.title = `${title} - Ritmo Studio`;
  }, [destination, selected]);

  // Load (or reload) one class detail under a monotonic request generation. The
  // reducer ignores late responses, and begin immediately masks the prior class.
  //
  // `silent` skips the loading mask: the current 'ready' detail stays on screen
  // until 'success' replaces it, so an in-place refresh (e.g. after a keyboard
  // reorder) never unmounts the workspace — preserving grip focus and the reorder
  // announcement. Only use it to refresh the class already open, never to switch.
  //
  // Return the settled run-payload read to Live restore so either its value or
  // its original error can be reused. A discarded read returns undefined.
  const loadDetail = useCallback(
    async (
      classId: string,
      opts?: {
        silent?: boolean;
        owner?: DetailWorkspaceOwner | null;
        origin?: DetailRefreshOrigin;
        refreshCard?: boolean;
        /**
         * The open workbench predates a change this read was meant to show (an import
         * that finished while the Builder was open), so if the read fails the
         * workbench is replaced by the load error and its Retry, not kept (RF-292,
         * RF-249 line 78).
         */
        supersedesWorkbench?: boolean;
      },
    ): Promise<PromiseSettledResult<RunPayload> | undefined> => {
      const requestedOwner = opts?.silent ? opts.owner : detailWorkspace.current;
      const owner = detailWorkspace.current;
      // A successful mutation from the session suspended by Live may complete
      // after Exit. Reconcile through its current presentation, never revive an
      // old class-opening session or publish a response from an old presentation.
      const ownsDetail =
        owner && requestedOwner?.session === owner.session && owner.classId === classId;
      if (!account.active || (!ownsDetail && !opts?.refreshCard)) return;
      const requestId = ownsDetail ? ++detailRequestId.current : null;
      const read = ++account.readSequence;
      const card = classReadState(account.cardReads, classId);
      if (opts?.refreshCard) card.mutation = read;
      if (requestId !== null) {
        detailCacheIsFresh.current = false;
        if (!opts?.silent) {
          readyWorkspace.current = null;
          dispatchDetail({ type: 'begin', classId, requestId });
        }
        setRefreshWarning((current) =>
          current?.owner === owner ? { ...current, retrying: true } : current,
        );
      }
      const [tracksResult, payloadResult] = await Promise.allSettled([
        listClassTracks(classId),
        getRunPayload(classId),
      ]);

      if (!account.active) return;
      const payload = payloadResult.status === 'fulfilled' ? payloadResult.value : null;
      const ownsCurrentDetail =
        requestId !== null &&
        owner &&
        owner === detailWorkspace.current &&
        requestId === detailRequestId.current;
      // A newer accepted page or known mutation can supersede this result.
      const canPublishCard = () =>
        account.active &&
        card.published < read &&
        card.mutation <= read &&
        (!card.partial || card.partial <= read) &&
        account.cardReads.get(classId) === card;
      const publishCard = (summary: Partial<ClassListItem>) => {
        if (!canPublishCard()) return;
        card.published = read;
        const signature = JSON.stringify(summary);
        if (card.signature !== signature) {
          card.signature = signature;
          account.revision++;
        }
        updateCard(classId, summary);
      };
      // A track-only result cannot establish the class runtime. Read the
      // authoritative card without changing the instructor's page or tag.
      // A failed lookup is tried once more after a short wait (RF-291, RF-249 line 75),
      // so a rare double failure with the track read does not leave "0 tracks · 0:00".
      const refreshCardFromLibrary = (retry = true) => {
        void (async () => {
          let cursor: string | undefined;
          do {
            const page = await listClasses(undefined, cursor);
            if (!canPublishCard()) return;
            const cls = page.items.find(
              (item) => item.id === classId && item.ownerUserId === userId,
            );
            if (cls) {
              publishCard({
                trackCount: cls.trackCount,
                totalDurationMs: cls.totalDurationMs,
                albumArtUrls: cls.albumArtUrls,
              });
              return;
            }
            if (page.nextCursor === cursor) return;
            cursor = page.nextCursor ?? undefined;
          } while (cursor && canPublishCard());
        })().catch(() => {
          if (!retry || !canPublishCard()) return;
          const timer = window.setTimeout(() => {
            cardRetryTimers.current.delete(timer);
            if (canPublishCard()) refreshCardFromLibrary(false);
          }, 1_000);
          cardRetryTimers.current.add(timer);
        });
      };
      // Only known aggregate changes can update the card after Builder leaves.
      if (
        (ownsCurrentDetail || opts?.refreshCard) &&
        canPublishCard() &&
        tracksResult.status === 'fulfilled'
      ) {
        if (payload) {
          // A newer partial detail read delegates its aggregate to the
          // authoritative card. The paired GETs need not see the same layout.
          publishCard(cardSummaryFromPayload(payload));
          card.detailed = true;
        } else if (opts?.refreshCard || card.detailed || card.mutation > 0) {
          card.partial = read;
          refreshCardFromLibrary();
        }
      } else if (
        opts?.refreshCard &&
        tracksResult.status === 'rejected' &&
        // The walk-away reload of a finished import (RF-111). The class holds the
        // imported songs even though this read of them failed, so ask the library
        // for the card's totals rather than leave "0 tracks · 0:00" on Classes.
        opts.origin === 'playlist-import' &&
        canPublishCard()
      ) {
        card.partial = read;
        refreshCardFromLibrary();
      }

      // Detail and its focus are owned by the current Builder presentation.
      if (!ownsCurrentDetail) return;

      if (tracksResult.status === 'rejected') {
        const message = errMessage(tracksResult.reason, 'Could not load this class.');
        // An in-place refresh follows a mutation that already succeeded. Keep the
        // current workbench and any local inspector draft mounted if that refresh
        // fails; a scoped status reports the stale read without pretending the
        // class disappeared or clearing the selected track.
        if (opts?.silent && !opts.supersedesWorkbench) {
          setRefreshWarning({
            owner,
            origin: opts.origin ?? 'mutation',
            message:
              opts.origin === 'playlist-import'
                ? `Couldn’t refresh class details after the playlist import. ${message}`
                : `${opts.origin === 'live-return' ? 'Back in Builder' : 'Saved'}, but the latest class details could not be refreshed: ${message}`,
            retrying: false,
          });
          return;
        }
        // The workbench this read replaces goes away with the load error, so an
        // earlier Refresh warning ("… Your current workbench remains open.") must
        // not stay above "This class didn't load" (RF-292, RF-249 line 78).
        if (opts?.supersedesWorkbench) {
          setRefreshWarning((current) => (current?.owner === owner ? null : current));
        }
        dispatchDetail({
          type: 'failure',
          classId,
          requestId,
          error: message,
        });
        return payloadResult;
      }

      // Restore retry focus after the fresh detail commits: its selected song
      // may disappear from the authoritative response, so the old DOM is unsafe.
      if (document.activeElement === refreshRetryRef.current) restoreRefreshFocus.current = true;
      setRefreshWarning((current) => (current?.owner === owner ? null : current));
      readyWorkspace.current = owner;
      detailCacheIsFresh.current = true;
      if (payload) setLiveRestoreError(null);
      dispatchDetail({
        type: 'success',
        classId,
        requestId,
        tracks: tracksResult.value,
        payload,
      });

      return payloadResult;
    },
    [account, updateCard, userId],
  );

  const reconcilePlaylistImport = useCallback(
    (classId: string, walkedAway = false) => {
      if (!isAccountCurrent()) return;
      account.revision++;
      const current = detailWorkspace.current;
      const owner = current?.classId === classId ? current : null;
      if (readyWorkspace.current?.classId === classId) detailCacheIsFresh.current = false;
      void loadDetail(classId, {
        silent: !owner || readyWorkspace.current === owner,
        owner,
        origin: 'playlist-import',
        refreshCard: true,
        // The import ended after the instructor left its dialog, so a Builder opened
        // meanwhile still shows the class as it was before the import.
        supersedesWorkbench: walkedAway,
      });
    },
    [account, isAccountCurrent, loadDetail],
  );

  useLayoutEffect(() => {
    const receive = (importUserId: string, classId: string) => {
      if (importUserId === userId) reconcilePlaylistImport(classId);
    };
    playlistImportListeners.add(receive);
    return () => {
      playlistImportListeners.delete(receive);
    };
  }, [reconcilePlaylistImport, userId]);

  const refreshAfterPlaylistImport = (classId: string) => {
    for (const receive of playlistImportListeners) receive(userId, classId);
  };

  const exitLive = useCallback(() => {
    liveRequestId.current += 1;
    restoreFocusOnExitRef.current = true;
    const suspended = liveSession.current?.suspendedBuilder ?? null;
    liveSession.current = null;
    const owner =
      suspended?.classId === selected?.id && suspended
        ? { classId: suspended.classId, session: suspended.session }
        : null;
    detailWorkspace.current = owner;
    if (readyWorkspace.current === suspended) readyWorkspace.current = owner;
    setLive(null);
    if (owner) void loadDetail(owner.classId, { silent: true, owner, origin: 'live-return' });
  }, [selected, loadDetail]);

  // Open and Live start share one clock. The write does not bump updatedAt.
  const noteClassOpened = useCallback(
    async (classId: string) => {
      updateCard(classId, { lastOpenedAt: Date.now() });
      try {
        const updated = await markClassOpened(classId);
        if (updated?.lastOpenedAt == null || !account.active) return;
        const lastOpenedAt = Math.max(account.opened.get(classId) ?? 0, updated.lastOpenedAt);
        account.opened.set(classId, lastOpenedAt);
        account.revision++;
        updateCard(classId, { lastOpenedAt });
      } catch {
        /* The optimistic stamp stands until the next list load. */
      }
    },
    [account, updateCard],
  );

  const enterLive = useCallback(
    (payload: RunPayload, resumeBuilder = true) => {
      noteClassOpened(payload.class.id);
      liveSession.current = { suspendedBuilder: resumeBuilder ? detailWorkspace.current : null };
      detailWorkspace.current = null;
      setRefreshWarning(null);
      pendingLiveRequest.current = null;
      setLive(payload);
    },
    [noteClassOpened],
  );

  useLayoutEffect(() => {
    if (!restoreRefreshFocus.current) return;
    restoreRefreshFocus.current = false;
    // The reorder list mirrors payload in an effect, so its first committed DOM
    // can still contain old rows. Focus only a row present in the fresh payload.
    const currentIds = new Set(detail.payload?.tracks.map((entry) => entry.classTrackId));
    const rows = workspaceRef.current?.querySelectorAll<HTMLElement>('[data-track-select-id]');
    const survivingRows = Array.from(rows ?? []).filter((row) =>
      currentIds.has(row.dataset.trackSelectId!),
    );
    const selectedRow = survivingRows.find((row) => row.getAttribute('aria-pressed') === 'true');
    (selectedRow ?? survivingRows[0] ?? dashboardHeadingRef.current)?.focus();
  }, [detail]);

  const openClass = useCallback(
    async (cls: ClassWithAccess, readFromServer = false) => {
      if (!account.active) return;
      const card = classReadState(account.cardReads, cls.id);
      const previousTitle = card.title;
      const reconciled = reconcileClassTitle(card, cls);
      if (readFromServer && reconciled.title !== previousTitle) {
        account.revision++;
        updateCard(cls.id, { title: reconciled.title, updatedAt: reconciled.updatedAt });
      }
      noteClassOpened(cls.id);
      dropOwnedNotice(cls.id);
      liveRequestId.current += 1;
      detailWorkspace.current = { classId: cls.id, session: {} };
      setRefreshWarning(null);
      setLiveRestoreError(null);
      setSelected(reconciled);
      return loadDetail(cls.id);
    },
    [account, dropOwnedNotice, loadDetail, noteClassOpened, updateCard],
  );

  const refreshAfterTrackChange = (changesAggregates = false) => {
    if (!account.active || !workspaceOwner) return;
    // The write can outlive this workspace, so invalidate older library reads
    // before the presentation-owned detail refresh has a chance to settle.
    if (changesAggregates) account.revision++;
    void loadDetail(workspaceOwner.classId, {
      silent: true,
      owner: workspaceOwner,
      refreshCard: changesAggregates,
    });
  };

  const openFromLibrary = (cls: ClassWithAccess, preferAddMusic = false) => {
    builderEntry.current = { classId: cls.id, preferAddMusic };
    return openClass(cls);
  };

  const duplicateFromLibrary = async (cls: ClassListItem) => {
    if (copyRequest.current) return;
    const request = {};
    copyRequest.current = request;
    setCopyBusy(true);
    const origin = libraryRef.current;
    const tag = activeTagRef.current;
    try {
      const copy = await copyClass(cls.id);
      if (copyRequest.current !== request) return;
      const openCopy =
        origin &&
        libraryRef.current === origin &&
        activeTagRef.current === tag &&
        document.activeElement?.id === `class-actions-${cls.id}`;
      // POST /copy returns the class but not its track aggregates. Refresh
      // the current query even if the instructor has since moved elsewhere.
      if (openCopy && tag) void applyTagFilter(null);
      else void loadClassPage();
      if (openCopy) void openFromLibrary({ ...copy, accessLevel: 'owner' });
    } catch (error) {
      if (copyRequest.current === request) throw error;
    } finally {
      if (copyRequest.current === request) {
        copyRequest.current = null;
        setCopyBusy(false);
      }
    }
  };

  // Leave the full-focus builder for the Classes library. Bump the live and
  // detail generations so a response still in flight cannot reopen this class.
  const closeBuilder = useCallback(() => {
    const classId = detailWorkspace.current?.classId;
    liveRequestId.current += 1;
    detailWorkspace.current = null;
    dropOwnedNotice();
    flushSync(() => {
      setRefreshWarning(null);
      setLiveRestoreError(null);
      setSelected(null);
      dispatchDetail({ type: 'reset', requestId: ++detailRequestId.current });
    });
    if (classId && document.activeElement === document.body) {
      const row =
        document.getElementById(`class-open-${classId}`) ??
        document.querySelector<HTMLElement>(`[${DIALOG_FOCUS_FALLBACK_ATTR}]`);
      row?.focus();
      row?.scrollIntoView?.({ block: 'center' });
    }
  }, [dropOwnedNotice]);

  // A provider OAuth round-trip returns the browser to "/?connected=…" or
  // "/?error=…". Open the connections dialog with that result, then strip the
  // query so a refresh or back-nav doesn't replay it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    const errorReason = params.get('error');
    if (!connected && !errorReason) return;
    const validProvider = PROVIDER_ORDER.find((provider) => provider === connected);
    const origin = consumeConnectionReturn(userId, validProvider);
    if (origin) {
      if (origin.destination === 'music' && validProvider && !errorReason)
        musicReturnProvider.current = validProvider;
      setDestination(origin.destination === 'builder' ? 'classes' : origin.destination);
      if (origin.classId) {
        void getClass(origin.classId)
          .then((cls) => {
            void openClass(cls, true);
            if (origin.destination === 'live') {
              const requestId = ++liveRequestId.current;
              pendingLiveRequest.current = { classId: cls.id, requestId };
              const owner = detailWorkspace.current;
              void getRunPayload(cls.id)
                .then((payload) => {
                  if (requestId === liveRequestId.current && owner === detailWorkspace.current)
                    enterLive(payload, false);
                })
                .catch(() => {
                  if (requestId === liveRequestId.current) setDestination('classes');
                })
                .finally(() => {
                  if (pendingLiveRequest.current?.requestId === requestId)
                    pendingLiveRequest.current = null;
                });
            }
          })
          .catch(() => setDestination('classes'));
      }
    }
    setOauthResult({ connected: validProvider, error: errorReason ?? undefined });
    setConnectionsOpen(true);
    window.history.replaceState(null, '', window.location.pathname);
  }, [userId, openClass, enterLive]);

  // Start a new class seeded from a previously choreographed song (Songs by Move):
  // create a blank class, then copy that class_track — with its cues and placed
  // moves — into it, and open it in the builder. Reuses the copy-class-track route,
  // so the move/cue work carries over rather than starting from an empty track.
  // A failed copy keeps its class for the dialog's next try, and a start that ends
  // after the dialog closed never navigates (RF-325).
  const placementNotice = useRef<typeof notice>(null);
  const startClassFromPlacement = useCallback<StartClassFromPlacement>(
    async (source, title, { isOpen, kept }) => {
      // Only this flow's own page error goes; any other notice stays.
      const stale = placementNotice.current;
      setNotice((current) => (current === stale ? null : current));
      let cls = kept.get(source.classTrackId);
      try {
        let arrived = false;
        if (cls) {
          // The last copy may have landed with only its response lost. Compare the kept
          // class with the source, so another song or a bare one never passes for it.
          const [saved, original] = await Promise.all([
            getRunPayload(cls.id).catch((e: unknown) => {
              // Deleted elsewhere since: the next try may create another.
              if (e instanceof ApiError && e.status === 404) kept.delete(source.classTrackId);
              throw e;
            }),
            getRunPayload(source.classId),
          ]);
          arrived = placementArrived(saved, original, source.classTrackId);
        } else {
          cls = await createClass({ title });
          kept.set(source.classTrackId, cls);
        }
        // Signed out or switched account meanwhile: send nothing more.
        if (!account.active) return;
        if (!arrived) await copyClassTrack(source.classTrackId, cls.id);
      } catch (e) {
        if (!account.active) return;
        const open = isOpen();
        if (cls) {
          // The copy may still have landed in a kept class now open in Builder.
          if (!open) reconcilePlaylistImport(cls.id, true);
          void loadClassPage();
        }
        if (open) throw e;
        const message = cls
          ? `Couldn’t copy the song into “${cls.title}”. ${errMessage(e)}`
          : errMessage(e);
        placementNotice.current = { message, ownerClassId: null };
        setNotice(placementNotice.current);
        return;
      }
      if (!account.active) return;
      if (!isOpen()) {
        setCreatedNotice({ title: cls.title });
        // The kept class may already be open in Builder, without this song.
        reconcilePlaylistImport(cls.id, true);
        void loadClassPage();
        return;
      }
      // Clear any active tag filter so the new (untagged) class is visible, then open it.
      // Neither load is awaited: closing the dialog meanwhile must not change the outcome.
      void applyTagFilter(null);
      void openClass({ ...cls, accessLevel: 'owner' });
    },
    [account, applyTagFilter, loadClassPage, openClass, reconcilePlaylistImport],
  );

  // Open a class by id when we don't already hold its full record (e.g. from the
  // Songs-by-Move results, where a match may be on a library page we haven't
  // loaded). Prefer the in-memory list; otherwise fetch it.
  const openClassById = useCallback(
    async (classId: string, fromLibrary = false) => {
      const known = classes.find((c) => c.id === classId);
      try {
        const cls = known ?? (await getClass(classId));
        if (fromLibrary) builderEntry.current = { classId, preferAddMusic: false };
        await openClass(cls, !known);
      } catch (e) {
        setError(errMessage(e));
      }
    },
    [classes, openClass],
  );

  const runClass = useCallback(
    async (classId: string) => {
      setLiveRestoreError(null);
      const requestId = ++liveRequestId.current;
      pendingLiveRequest.current = { classId, requestId };
      const owner = detailWorkspace.current;
      const current = () =>
        requestId === liveRequestId.current && owner === detailWorkspace.current;
      try {
        const payload = await getRunPayload(classId);
        if (!current()) return;
        const blocked = runBlockedMessage(payload);
        if (blocked) {
          reportOwnedNotice(classId, blocked);
          return;
        }
        enterLive(payload);
        reportOwnedNotice(classId, null);
      } catch (e) {
        if (current()) reportOwnedNotice(classId, errMessage(e));
      } finally {
        if (pendingLiveRequest.current?.requestId === requestId) pendingLiveRequest.current = null;
      }
    },
    [enterLive, reportOwnedNotice],
  );

  // --- URL sync (RF-129) -------------------------------------------------------
  // State is the source of truth. One effect writes the URL from it; Back/Forward
  // (a path change this component did not write) call the same open/close paths a
  // click would. A class path is restored by fetching that class, never trusted.
  const [routeProblem, setRouteProblem] = useState<RouteProblem | null>(null);
  // True while a class path is being restored, so the writer does not replace the
  // path with the Classes home before the class arrives.
  const restoringRoute = useRef(
    initialRoute.kind === 'class' || initialRoute.kind === 'class-live',
  );
  const restoreRequest = useRef(0);
  const appliedPath = useRef(pathname);
  // Re-runs the writer once a restore settles: a click during the restore (Back to
  // Classes, say) changed state while the writer was holding the path.
  const [restoreEpoch, settleRestore] = useReducer((n: number) => n + 1, 0);

  // Open the class a path names, and for a /live path, Live at its preflight
  // (Start). Live never starts playing on its own after a refresh.
  const restoreClass = useCallback(
    async (classId: string, toLive: boolean) => {
      const request = ++restoreRequest.current;
      const stale = () => !account.active || request !== restoreRequest.current;
      restoringRoute.current = true;
      setRouteProblem(null);
      setError(null);
      setDestination('classes');
      try {
        let cls: ClassWithAccess;
        try {
          cls = await getClass(classId);
        } catch (e) {
          if (stale()) return;
          setSelected(null);
          setRouteProblem({
            classId,
            toLive,
            missing: e instanceof ApiError && e.status === 404,
            message: errMessage(e),
          });
          return;
        }
        if (stale()) return;
        const loaded = await openClass(cls, true);
        if (stale() || !toLive || !loaded) return;
        if (loaded.status === 'fulfilled') {
          const blocked = runBlockedMessage(loaded.value);
          if (!blocked) {
            restoringRoute.current = false;
            enterLive(loaded.value);
            return;
          }
          setLiveRestoreError(blocked);
        } else setLiveRestoreError(errMessage(loaded.reason));
        // The detail read already handled this class. Treat the fallback as a
        // path we wrote, even if React hasn't published the selected class yet.
        appliedPath.current = `/classes/${classId}`;
        navigate(appliedPath.current, { replace: true });
      } finally {
        if (!stale()) {
          restoringRoute.current = false;
          settleRestore();
        }
      }
    },
    [account, openClass, enterLive],
  );

  // A top-level destination (the nav, Back/Forward, a dead link's way out).
  const goDestination = useCallback(
    (value: DashboardDestination) => {
      restoreRequest.current += 1;
      restoringRoute.current = false;
      setRouteProblem(null);
      liveRequestId.current += 1;
      detailWorkspace.current = null;
      dropOwnedNotice();
      setRefreshWarning(null);
      setLiveRestoreError(null);
      setDestination(value);
      if (value === 'classes') {
        setSelected(null);
        dispatchDetail({ type: 'reset', requestId: ++detailRequestId.current });
      }
    },
    [dropOwnedNotice],
  );

  // Restore the screen a refresh or a link names, once (empty deps: on mount only).
  useEffect(() => {
    if (initialRoute.kind === 'class' || initialRoute.kind === 'class-live')
      void restoreClass(initialRoute.classId, initialRoute.kind === 'class-live');
  }, []);

  // The writer: the path follows state. A return to the page this entry came
  // from goes Back instead of stacking a duplicate (`stepTo`).
  const selectedId = selected?.id;
  const liveClassId = live?.class.id;
  useEffect(() => {
    if (restoringRoute.current) return;
    if (liveClassId) return stepTo(`/classes/${liveClassId}/live`);
    // A dead link keeps its path, so it can be read and retried.
    if (routeProblem) return;
    if (destination === 'classes') return stepTo(selectedId ? `/classes/${selectedId}` : '/');
    stepTo(`/${destination}`);
  }, [destination, selectedId, liveClassId, routeProblem, restoreEpoch]);

  // The reader: a path this component did not write (Back/Forward).
  useEffect(() => {
    if (appliedPath.current === pathname) return;
    appliedPath.current = pathname;
    // Our own Back landed. State may have moved on meanwhile (Back to Classes, then
    // another class at once), so let the writer bring the path up to date.
    if (takeSelfPop()) {
      // A history traversal can restore the old scroll position after Back has
      // focused its row. Let the browser finish before revealing it again.
      const row = document.activeElement;
      if (pathname === '/' && row?.matches('[data-class-open]')) {
        requestAnimationFrame(() => {
          if (document.activeElement === row) row.scrollIntoView?.({ block: 'center' });
        });
      }
      settleRestore();
      return;
    }
    const route = parseRoute(pathname);
    if (!isDashboardRoute(route)) return;
    if (liveClassId) {
      if (route.kind === 'class-live' && route.classId === liveClassId) return;
      // Back and Forward never leave Live; its Exit does. An edge swipe mid-class
      // must not stop the music, so put Live's path back.
      navigate(`/classes/${liveClassId}/live`);
      return;
    }
    if (route.kind === 'class' || route.kind === 'class-live') {
      const { classId } = route;
      if (route.kind === 'class' && !routeProblem && selectedId === classId) {
        if (destination === 'classes') return;
        // Back/Forward to the class still selected and loaded (from Music or
        // Account, say): show it again as it is, with no refetch (RF-195). A newer
        // Live or restore request is dropped, as a nav click would drop it.
        if (
          detail.classId === classId &&
          detail.status === 'ready' &&
          readyWorkspace.current?.classId === classId &&
          detailCacheIsFresh.current
        ) {
          restoreRequest.current += 1;
          restoringRoute.current = false;
          liveRequestId.current += 1;
          if (detailWorkspace.current?.classId !== classId) {
            const owner = { classId, session: {} };
            detailWorkspace.current = owner;
            readyWorkspace.current = owner;
          }
          setError(null);
          setDestination('classes');
          return;
        }
      }
      void restoreClass(route.classId, route.kind === 'class-live');
      return;
    }
    const target = destinationForRoute(route);
    if (target === destination && !routeProblem && (target !== 'classes' || !selectedId)) return;
    goDestination(target);
  }, [
    pathname,
    liveClassId,
    selectedId,
    destination,
    routeProblem,
    detail.classId,
    detail.status,
    restoreClass,
    goDestination,
  ]);

  // Publish only the fields changed by the acknowledged write. A response for
  // a cover, tag or timeline edit can cross a later rename.
  const applyClassUpdate = useCallback<ApplyClassUpdate>(
    (classId, patch, renameOrder) => {
      if (!account.active) return;
      const { updatedAt } = patch;
      if (renameOrder !== undefined && updatedAt !== undefined) {
        const card = classReadState(account.cardReads, classId);
        if (updatedAt < card.version) return;
        const previous = account.renames.get(classId);
        if (
          previous &&
          (updatedAt < previous.updatedAt ||
            (updatedAt === previous.updatedAt && renameOrder < previous.order))
        )
          return;
        account.renames.set(classId, { updatedAt, order: renameOrder });
        card.version = updatedAt;
        card.title = patch.title;
      }
      account.revision++;
      updateCard(classId, patch);
      setSelected((prev) => (prev?.id === classId ? mergeClassPatch(prev, patch) : prev));
    },
    [account, updateCard],
  );

  // A deleted class closes its workspace (clearing the detail panes) and refreshes
  // the library list.
  const handleClassDeleted = useCallback(
    (classId: string) => {
      if (!account.active) return;
      account.cardReads.delete(classId);
      const ownsPresentation = detailWorkspace.current?.classId === classId;
      const activeLiveSession = liveSession.current;
      const ownsSuspension = activeLiveSession?.suspendedBuilder?.classId === classId;
      const ownsLiveRequest =
        pendingLiveRequest.current?.classId === classId &&
        pendingLiveRequest.current.requestId === liveRequestId.current;
      // An authoritative deletion closes that class, including a reopened A.
      // Its old callback must not invalidate B's detail, notice or pending Run.
      if (ownsPresentation || ownsSuspension || ownsLiveRequest) liveRequestId.current += 1;
      if (ownsLiveRequest) pendingLiveRequest.current = null;
      if (ownsPresentation) detailWorkspace.current = null;
      if (ownsSuspension) activeLiveSession.suspendedBuilder = null;
      setSelected((prev) => (prev && prev.id === classId ? null : prev));
      setRefreshWarning((current) => (current?.owner.classId === classId ? null : current));
      // A notice the deleted class's Builder reported while the deletion was still out has no
      // class left to belong to (RF-249 line 89).
      setNotice((current) => (current?.ownerClassId === classId ? null : current));
      if (ownsPresentation || ownsSuspension)
        dispatchDetail({ type: 'reset', requestId: ++detailRequestId.current });
      setClasses((prev) => prev.filter((c) => c.id !== classId));
      void loadClassPage();
    },
    [account, loadClassPage],
  );

  const importCollectionTracks = useCallback(
    async (importId: string, confirmOnly = false) => {
      const { error: message } = await runPlaylistImport(importId, {
        confirmOnly,
        isAccountCurrent,
      });
      if (account.active) setNotice(message ? { message, ownerClassId: null, importId } : null);
    },
    [account, isAccountCurrent],
  );

  const createClassForMusicImport = useCallback(
    async (title: string, template: ClassTemplate) => {
      const cls = await createClass({ title, template });
      await applyTagFilter(null);
      return cls;
    },
    [applyTagFilter],
  );

  /** Keep source occurrences through partial resolution and ambiguous commits. */
  const handleCreateClassFromPlaylist = useCallback(
    async (
      provider: Provider,
      playlistId: string,
      playlistName: string,
      template: ClassTemplate,
      tracks: TrackSearchResult[],
      dialogOpen: () => boolean,
      repeats: readonly number[],
    ) => {
      if (tracks.length === 0) {
        throw new Error(
          'No tracks found in this playlist. Choose another playlist to start a class.',
        );
      }
      const cls = await createClassForMusicImport(playlistName, template);
      if (!account.active) return;
      const { id: importId } = createPlaylistImport({
        userId,
        classId: cls.id,
        songBlocks: true,
        sourcePlaylist: {
          provider,
          playlistId,
          name: playlistName,
          providerUri: null,
          ownerName: null,
          trackCount: tracks.length,
          coverImageUrl: null,
        },
        songs: tracks.map((candidate, index) => ({
          candidate,
          repeat: repeats[index],
        })),
      });
      await importCollectionTracks(importId);
      if (!account.active) return;
      setImportResult({ classId: cls.id, classTitle: cls.title, importId });
      // RF-111: closed during Creating, so the instructor has moved on.
      if (!dialogOpen()) {
        setCreatedNotice({ title: cls.title });
        reconcilePlaylistImport(cls.id, true);
        return;
      }
      setPlaylistBrowse(null);
      // The builder only mounts on Classes. Closing the dialog is not navigation.
      setDestination('classes');
      await openClass({ ...cls, accessLevel: 'owner' });
    },
    [
      account,
      createClassForMusicImport,
      importCollectionTracks,
      openClass,
      reconcilePlaylistImport,
      userId,
    ],
  );

  /**
   * Create a new class from a provider's liked tracks. Likes are one collection
   * (not many named playlists), so the caller supplies the class title; the
   * tracks were already loaded for the resting shelf, so import them directly.
   * Best-effort per track so a single failing song doesn't abort the import.
   */
  const handleCreateClassFromLikes = useCallback(
    async (
      tracks: TrackSearchResult[],
      title: string,
      template: ClassTemplate,
      songBlocks = false,
      dialogOpen?: () => boolean,
    ) => {
      const cls = await createClassForMusicImport(title, template);
      if (!account.active) return;
      const { id: importId } = createPlaylistImport({
        userId,
        classId: cls.id,
        songBlocks,
        songs: tracks.map((candidate) => ({ candidate })),
      });
      await importCollectionTracks(importId);
      if (!account.active) return;
      setImportResult({ classId: cls.id, classTitle: cls.title, importId });
      // RF-111: closed during Creating, so the instructor has moved on.
      if (dialogOpen && !dialogOpen()) {
        setCreatedNotice({ title: cls.title });
        reconcilePlaylistImport(cls.id, true);
        return;
      }
      setDestination('classes');
      await openClass({ ...cls, accessLevel: 'owner' });
    },
    [
      account,
      createClassForMusicImport,
      importCollectionTracks,
      openClass,
      reconcilePlaylistImport,
      userId,
    ],
  );

  /** Finish, drop or replace the message's import, then show the class as it now is. */
  const settleImportResult = useCallback(
    async (action: 'retry' | 'dismiss' | 'choose' | DifferentSong[]) => {
      if (!importResult || !importRecord || importAction) return;
      const { classId, importId } = importResult;
      const close = () =>
        setImportResult((current) => (current?.importId === importId ? null : current));
      if (action === 'dismiss' && !isUnfinished(importRecord)) {
        close();
        return;
      }
      setImportAction(typeof action === 'string' ? action : 'replace');
      const owner = detailWorkspace.current;
      try {
        if (action === 'dismiss') {
          const uncertain = importRecord.pending != null;
          const { dismissed, message } = await dismissPlaylistImport(importId, isAccountCurrent);
          if (account.active) setError(message);
          if (dismissed) close();
          // Only confirming an uncertain write can have changed the class.
          if (!uncertain) return;
        } else if (action === 'choose') {
          const { songs, message } = await loadDifferentSongs(importId, isAccountCurrent);
          if (!account.active) return;
          setNotice(message ? { message, ownerClassId: null, importId } : null);
          // A picker never opens over Live. The message still offers it afterwards.
          if (songs && !liveSession.current) setDifferentSongs({ importId, songs });
          // Confirming can have changed the class. The picker doesn't wait for this read.
          if (owner?.classId === classId) void loadDetail(classId, { silent: true, owner });
          return;
        } else if (action !== 'retry') {
          const { id, message } = await replacePlaylistImport(importId, action, isAccountCurrent);
          if (id) await importCollectionTracks(id);
          else if (account.active) setNotice({ message: message!, ownerClassId: null, importId });
        } else {
          await importCollectionTracks(importId, importUnconfirmed(importRecord));
        }
        // A successful retry can settle after Live return advanced the read generation.
        // Shared loadDetail validates its logical session before requesting fresh detail.
        if (owner?.classId === classId) await loadDetail(classId, { silent: true, owner });
      } finally {
        setImportAction(null);
      }
    },
    [
      account,
      importAction,
      importCollectionTracks,
      importRecord,
      importResult,
      isAccountCurrent,
      loadDetail,
    ],
  );

  // The signed-out line pushes Live down by one row. Only then does the wrapper
  // become a containing block for Live's fixed shell; otherwise it is `contents`.
  if (live)
    return (
      <div className={sessionLost ? 'flex h-dvh flex-col' : 'contents'}>
        {sessionLost && (
          <p
            role="status"
            className="shrink-0 border-b border-border-subtle bg-bg-raised px-4 py-2 text-center font-ui text-sm text-text-secondary"
          >
            Signed out. Finish the class, then sign in.
          </p>
        )}
        <div
          className={sessionLost ? 'relative min-h-0 flex-1 [transform:translateZ(0)]' : 'contents'}
        >
          <ErrorBoundary resetLabel="Exit live mode" onReset={exitLive}>
            <Suspense fallback={<LoadingScreen />}>
              <LiveMode
                payload={live}
                onExit={exitLive}
                connectionResult={oauthResult}
                onConnectionResultDismissed={() => {
                  setOauthResult(null);
                  setConnectionsOpen(false);
                }}
                beforeConnectionRedirect={(provider) =>
                  rememberConnectionReturn({
                    userId,
                    destination: 'live',
                    classId: live.class.id,
                    provider,
                  })
                }
              />
            </Suspense>
          </ErrorBoundary>
        </div>
        {/* Live is a full-tree swap, so the toast of a class that finished creating
            meanwhile (RF-111) rides over it. It is z-50 like Live's own shell and comes
            later in the tree, so it paints over the shell; Dialog portals to the end of
            body at z-50 as well, so a dialog opened inside Live paints over the toast
            (RF-298, RF-249 line 100). */}
        <CreatedNotice title={createdNotice?.title ?? null} layer="z-50" />
      </div>
    );

  const showingLibrary = libraryActive && !routeProblem && !restoringRoute.current;
  const pageError =
    error ??
    (destination === 'classes' && selected ? liveRestoreError : null) ??
    (showingLibrary && listStatus !== 'error' ? libraryError : null);

  return (
    <main id="main-content" className="flex min-h-screen flex-col">
      {/* Persistent top bar — glass nav surface (design system 04/05): brand
          mark + wordmark, then the cross-cutting destinations. */}
      <header className="rf-topbar flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5">
          <span className="rf-brand-mark" aria-hidden="true">
            R
          </span>
          <h1
            ref={dashboardHeadingRef}
            tabIndex={-1}
            className="font-display text-xl font-bold tracking-[-0.01em] text-text-primary focus:outline-none"
          >
            Ritmo Studio
          </h1>
          {!online && (
            <span
              role="status"
              className="inline-flex items-center gap-1 rounded-pill border border-state-caution/40 px-2 py-0.5 font-ui text-xs font-semibold text-state-caution"
            >
              <span aria-hidden className="font-data leading-none">
                !
              </span>
              Offline
            </span>
          )}
        </div>
        {/* Primary destinations — the same map on every viewport. Mobile compresses
            the rail horizontally; desktop breathes it into the top shell. */}
        <nav className="rf-destination-nav">
          {destination !== 'account' && (
            // Who is signed in: an initial chip and a spoken "Signed in as" prefix tell it apart
            // from the destination tabs beside it (RF-142). It is text, never a control.
            <p className="hidden min-w-0 items-center gap-2 font-ui text-sm text-text-secondary sm:flex">
              <span className="sr-only">Signed in as </span>
              <span
                aria-hidden="true"
                data-testid="nav-identity-chip"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-bg-base font-display text-xs font-semibold text-text-primary"
              >
                {initialOf(profileName)}
              </span>
              <span className="max-w-[12rem] truncate">{profileName}</span>
            </p>
          )}
          {destinations.map((value) => {
            const active = destination === value;
            return (
              <button
                key={value}
                type="button"
                aria-current={active ? 'page' : undefined}
                className={`min-h-11 shrink-0 rounded-control border px-3 font-ui text-xs font-semibold transition-colors sm:rounded-pill sm:px-4 sm:text-sm ${
                  active
                    ? 'border-transparent bg-transparent text-text-primary underline decoration-interactive decoration-2 underline-offset-8'
                    : 'border-transparent bg-transparent text-text-secondary hover:text-text-primary'
                }`}
                onClick={() => goDestination(value)}
              >
                {destinationLabels[value]}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Lazy modal chunks — fallback null so the trigger feels instant; the modal
          paints once its chunk resolves (near-instant on a warm cache). */}
      <Suspense fallback={null}>
        {connectionsOpen && (
          <ConnectionsDialog
            oauthResult={oauthResult}
            beforeRedirect={(provider) =>
              rememberConnectionReturn({
                userId,
                destination,
                classId: selected?.id,
                provider,
              })
            }
            onConnectionsChanged={() => setConnectionRevision((revision) => revision + 1)}
            onClose={() => {
              setConnectionsOpen(false);
              setOauthResult(null);
            }}
          />
        )}
        {songsByMoveOpen && (
          <SongsByMoveDialog
            onClose={() => setSongsByMoveOpen(false)}
            onOpenClass={openClassById}
            onStartClass={startClassFromPlacement}
          />
        )}
        {playlistBrowse && (
          <PlaylistBrowserDialog
            provider={playlistBrowse.provider}
            playlists={playlistBrowse.playlists}
            initialPlaylistId={playlistBrowse.playlistId}
            onClose={() => setPlaylistBrowse(null)}
            onCreateClass={handleCreateClassFromPlaylist}
            onOpenConnections={() => {
              setPlaylistBrowse(null);
              setConnectionsOpen(true);
            }}
          />
        )}
        {libraryActive && cardPreview && (
          <ClassSummaryView
            classId={cardPreview.id}
            onClose={() => setCardPreview(null)}
            onOpenInBuilder={() => {
              const classId = cardPreview.id;
              // Release the modal's inert background and restore its row before
              // Builder takes focus away from the library.
              flushSync(() => setCardPreview(null));
              void openClassById(classId, true);
            }}
          />
        )}
      </Suspense>
      {/* The cold tutorial waits for the dialog the instructor opened. */}
      <Suspense fallback={null}>
        {onboardingVideoOpen &&
          !creator &&
          !connectionsOpen &&
          !songsByMoveOpen &&
          !playlistBrowse &&
          !cardPreview &&
          !live && (
            <OnboardingVideoDialog
              onClose={() => {
                markOnboardingVideoDismissed();
                setOnboardingVideoOpen(false);
              }}
            />
          )}
      </Suspense>

      {libraryActive && creator && (
        <Suspense fallback={<CreateFormStatus loading onClose={closeCreator} />}>
          <CreateClassDialog
            {...creator}
            onClose={closeCreator}
            onError={setError}
            onCreated={(cls, dismissed) => {
              if (!account.active) return;
              if (dismissed) {
                void loadClassPage();
                return;
              }
              flushSync(closeCreator);
              void applyTagFilter(null);
              void openFromLibrary({ ...cls, accessLevel: 'owner' }, cls.scaffoldRecipeId == null);
            }}
          />
        </Suspense>
      )}

      <div className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6">
        {pageError && <p className="mb-4 font-ui text-sm text-state-danger">{pageError}</p>}
        {refreshWarning && refreshWarning.owner === workspaceOwner && destination === 'classes' && (
          <section
            role="status"
            aria-label="Class detail refresh"
            className="mb-4 flex min-w-0 flex-wrap items-center gap-3 rounded-card border border-state-caution/30 bg-state-caution/5 p-3 font-ui text-sm text-text-primary"
          >
            <p className="min-w-0 flex-[1_1_100%] sm:flex-1">
              <span aria-hidden="true">! </span>
              {refreshWarning.message} Your current workbench remains open.
            </p>
            <button
              ref={refreshRetryRef}
              type="button"
              aria-disabled={refreshWarning.retrying}
              onClick={() => {
                if (!refreshWarning.retrying && selected) {
                  void loadDetail(selected.id, {
                    silent: true,
                    owner: refreshWarning.owner,
                    origin: refreshWarning.origin,
                  });
                }
              }}
              className="min-h-11 rounded-control sm:rounded-pill rf-btn-primary px-4 font-ui text-sm font-semibold text-text-on-accent rf-focus-ring"
            >
              {refreshWarning.retrying ? 'Refreshing class details…' : 'Refresh class details'}
            </button>
          </section>
        )}
        {importResult && importRecord && (
          <div
            role={importNeedsAttention ? 'alert' : 'status'}
            className={`mb-4 flex min-w-0 flex-wrap items-center gap-3 rounded-card border p-3 font-ui text-sm ${
              importNeedsAttention
                ? 'border-state-caution/30 bg-state-caution/5 text-text-primary'
                : 'border-state-positive/25 bg-state-positive/5 text-text-secondary'
            }`}
          >
            <p
              ref={importMessageRef}
              tabIndex={-1}
              className="rf-focus-ring min-w-0 flex-[1_1_20rem] [overflow-wrap:anywhere]"
            >
              {collectionImportMessage(importResult.classTitle, importRecord)}
            </p>
            {importNeedsAttention && (
              <button
                type="button"
                disabled={importAction !== null}
                onClick={() => void settleImportResult('retry')}
                className="rf-focus-ring min-h-11 rounded-control bg-interactive px-4 font-ui text-sm font-semibold text-text-on-accent disabled:opacity-50 sm:min-h-9 sm:rounded-pill"
              >
                {importAction === 'retry'
                  ? 'Retrying…'
                  : importAction === 'replace'
                    ? 'Importing…'
                    : importUnconfirmed(importRecord)
                      ? 'Confirm previous import'
                      : `Retry ${openSongs(importRecord).length} failed`}
              </button>
            )}
            {/* An uncertain import is confirmed first, with the button above. Choosing reads the
                class too, and this stays put meanwhile so it keeps focus. */}
            {importRecord.sourcePlaylist &&
              openSongs(importRecord).length > 0 &&
              (importAction === 'choose' || !importUnconfirmed(importRecord)) && (
                <button
                  type="button"
                  aria-disabled={importAction !== null}
                  onClick={() => void settleImportResult('choose')}
                  className="rf-focus-ring min-h-11 rounded-control border border-interactive/30 px-3 font-ui text-sm text-text-secondary hover:text-text-primary aria-disabled:opacity-50 sm:min-h-9 sm:rounded-pill"
                >
                  {importAction === 'choose' ? 'Loading songs…' : 'Choose different songs'}
                </button>
              )}
            <button
              type="button"
              disabled={importAction !== null}
              onClick={() => void settleImportResult('dismiss')}
              className="rf-focus-ring min-h-11 rounded-control px-3 font-ui text-sm text-text-secondary hover:text-text-primary disabled:opacity-50 sm:min-h-9 sm:rounded-pill"
            >
              Dismiss
            </button>
          </div>
        )}
        {differentSongs && differentSongs.importId === importResult?.importId && (
          <DifferentSongsPicker
            songs={differentSongs.songs}
            onCancel={() => setDifferentSongs(null)}
            onConfirm={(chosen) => {
              setDifferentSongs(null);
              void settleImportResult(chosen);
            }}
          />
        )}

        {/* A crash in one destination keeps the nav. Keyed so switching page or
            class always starts with a fresh boundary. */}
        <ErrorBoundary
          key={`${destination}:${selected?.id ?? ''}`}
          variant="section"
          resetLabel="Back to Classes"
          onReset={() => {
            setDestination('classes');
            closeBuilder();
          }}
        >
          {destination === 'classes' ? (
            routeProblem ? (
              <RecoveryState
                kind={routeProblem.missing ? 'unavailable' : 'error'}
                role="alert"
                title={
                  routeProblem.missing ? "This class isn't available." : "This class didn't load."
                }
                event={
                  routeProblem.missing
                    ? 'The link may be wrong, or the class was deleted.'
                    : routeProblem.message
                }
                safety="Your other classes are unchanged."
                primaryAction={
                  routeProblem.missing ? (
                    <button
                      type="button"
                      className={RETRY_BUTTON_CLASS}
                      onClick={() => goDestination('classes')}
                    >
                      Go to Classes
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={RETRY_BUTTON_CLASS}
                      onClick={() => void restoreClass(routeProblem.classId, routeProblem.toLive)}
                    >
                      Retry
                    </button>
                  )
                }
                secondaryAction={
                  routeProblem.missing ? undefined : (
                    <button
                      type="button"
                      onClick={() => goDestination('classes')}
                      className="min-h-11 rounded-control border border-interactive/35 px-4 font-ui text-sm font-semibold text-interactive sm:rounded-pill"
                    >
                      Go to Classes
                    </button>
                  )
                }
              />
            ) : selected ? (
              /* Full-focus builder: the class and its inspector. The Classes library
              stays on its own page, reached by the back link. */
              <BuilderWorkspace
                workspace={workspaceRef}
                requested={builderEntry}
                classId={selected.id}
                ready={detail.classId === selected.id && detail.status === 'ready'}
              >
                {detail.classId === selected.id && detail.status === 'ready' ? (
                  <ClassWorkspace
                    userId={userId}
                    isAccountCurrent={isAccountCurrent}
                    key={selected.id}
                    cls={selected}
                    tracks={detail.tracks}
                    payload={detail.payload}
                    onError={(message) => reportBuilderNotice(workspaceOwner, message)}
                    onTrackChanged={refreshAfterTrackChange}
                    onPlaylistImportRefresh={() => refreshAfterPlaylistImport(selected.id)}
                    onChoreographyChanged={async () => {
                      const read = await loadDetail(selected.id, {
                        silent: true,
                        owner: workspaceOwner,
                      });
                      return read && (read.status === 'fulfilled' ? read.value : null);
                    }}
                    onRun={() => runClass(selected.id)}
                    onClassUpdated={applyClassUpdate}
                    onClassDeleted={handleClassDeleted}
                    onOpenSongsByMove={() => setSongsByMoveOpen(true)}
                    onOpenConnections={() => setConnectionsOpen(true)}
                    connectionRevision={connectionRevision}
                    onBackToClasses={closeBuilder}
                    onRetryDetails={() => void loadDetail(selected.id)}
                    onCheckClass={() =>
                      loadDetail(selected.id, { silent: true, owner: workspaceOwner })
                    }
                  />
                ) : detail.classId === selected.id && detail.status === 'error' ? (
                  <section className="flex min-w-0 flex-col gap-4">
                    <BackToClassesButton onClick={closeBuilder} />
                    <RecoveryState
                      kind="error"
                      compact
                      role="alert"
                      title="This class didn't load."
                      event={detail.error}
                      safety="Your class is saved. Nothing changed."
                      primaryAction={
                        <button
                          type="button"
                          className={RETRY_BUTTON_CLASS}
                          data-builder-entry=""
                          onClick={() => void loadDetail(selected.id)}
                        >
                          Retry
                        </button>
                      }
                    />
                  </section>
                ) : (
                  <section key="loading" className="flex min-w-0 flex-col gap-4">
                    <BackToClassesButton entry onClick={closeBuilder} />
                    <LoadingSkeleton label="Loading class" shape="card" />
                  </section>
                )}
              </BuilderWorkspace>
            ) : restoringRoute.current ? (
              <LoadingSkeleton label="Loading class" shape="card" />
            ) : (
              <ClassesHome
                key={userId}
                ref={libraryRef}
                copyBusy={copyBusy}
                classes={classes}
                status={listStatus}
                libraryError={libraryError}
                activeTag={activeTag}
                knownTags={knownTags}
                hasMore={hasMoreClasses}
                loadingMore={loadingMoreClasses}
                onOpen={openFromLibrary}
                onPreview={(cls) => setCardPreview(cls)}
                onDuplicate={duplicateFromLibrary}
                onDelete={async (cls) => {
                  await deleteClass(cls.id);
                  handleClassDeleted(cls.id);
                }}
                onSelectTag={applyTagFilter}
                onClearTag={() => void applyTagFilter(null)}
                onRetry={() => applyTagFilter(activeTag)}
                onLoadMore={() => loadClassPage(true)}
                onStartClass={focusClassCreator}
                onStartTemplate={(template) => focusClassCreator('scaffold', template)}
                onImportPlaylist={() => {
                  focusMusicOnImport.current = true;
                  setDestination('music');
                }}
              />
            )
          ) : destination === 'music' ? (
            <MusicWorkspace
              focusHeading={focusMusicOnImport}
              userId={userId}
              autoLoadSentAt={songAutoLoadSentAt}
              connectionRevision={connectionRevision}
              returnProvider={musicReturnProvider}
              rememberedView={musicView}
              onViewChange={rememberView}
              onOpenConnections={() => setConnectionsOpen(true)}
              onOpenPlaylist={(provider, playlists, playlistId) =>
                setPlaylistBrowse({ provider, playlists, playlistId })
              }
              onCreateClass={handleCreateClassFromLikes}
            />
          ) : destination === 'live' ? (
            <LiveChunkBoundary>
              <Suspense fallback={<LiveWorkspaceLoading />}>
                <LiveWorkspace
                  classes={classes}
                  status={listStatus}
                  onRetry={() => {
                    setListStatus('loading');
                    void loadClassPage();
                  }}
                  onRunClass={runClass}
                  onOpenClass={async (cls) => {
                    setDestination('classes');
                    await openClass(cls);
                  }}
                />
              </Suspense>
            </LiveChunkBoundary>
          ) : (
            <AccountWorkspace
              profileName={profileName}
              connectionRevision={connectionRevision}
              onProfileUpdated={(user) => setProfileName(user.displayName ?? user.email)}
              onOpenConnections={() => setConnectionsOpen(true)}
            />
          )}
        </ErrorBoundary>
      </div>
      <CreatedNotice title={createdNotice?.title ?? null} layer="z-40" />
    </main>
  );
}

/**
 * RF-111: the "Class created" toast. Its live region stays mounted so the notice is
 * announced. Dashboard renders it in both trees, the page and Live (RF-292, RF-249
 * line 73), because Live replaces the page and the timer keeps running underneath.
 */
function CreatedNotice({ title, layer }: { title: string | null; layer: 'z-40' | 'z-50' }) {
  return (
    <div
      role="status"
      className={`pointer-events-none fixed inset-x-0 bottom-0 ${layer} flex justify-center px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))]`}
    >
      {title !== null && (
        <p className="max-w-md break-words rounded-card border border-border-subtle bg-bg-raised px-4 py-3 font-ui text-sm text-text-primary shadow-lifted">
          Class created: {title}
        </p>
      )}
    </div>
  );
}

function LiveWorkspaceFrame({ children }: { children: ReactNode }) {
  return (
    <LiveWorkspaceLayout
      controls={
        <div
          aria-hidden="true"
          className="h-11 w-full shrink-0 rounded-control bg-bg-sunken motion-safe:animate-pulse sm:w-52 sm:rounded-pill"
        />
      }
    >
      {children}
    </LiveWorkspaceLayout>
  );
}

function LiveWorkspaceLoading() {
  return (
    <LiveWorkspaceFrame>
      <LoadingSkeleton label="Loading Live" rows={1} />
      {[1, 2, 3].map((row) => (
        <span
          key={row}
          aria-hidden="true"
          className="block h-16 rounded-card border border-border-subtle bg-bg-raised motion-safe:animate-pulse"
        />
      ))}
    </LiveWorkspaceFrame>
  );
}

/** Keeps a repeat Live chunk failure inside the Live destination and its layout. */
class LiveChunkBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('Live queue chunk failed to load:', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <LiveWorkspaceFrame>
        <RecoveryState
          kind="error"
          role="alert"
          title="Live didn't load."
          event="Ritmo could not open the Live queue."
          safety="Your classes and saved work are still safe."
          primaryAction={
            <button
              type="button"
              autoFocus
              className={RETRY_BUTTON_CLASS}
              onClick={() => window.location.reload()}
            >
              Reload Live
            </button>
          }
        />
      </LiveWorkspaceFrame>
    );
  }
}

/** Leaves the full-focus builder for the Classes library. */
function BackToClassesButton({ onClick, entry }: { onClick: () => void; entry?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-builder-entry={entry ? '' : undefined}
      className="min-h-11 self-start rounded-control px-1 font-ui text-sm font-semibold text-interactive hover:text-interactive-hover rf-focus-ring"
    >
      <span aria-hidden="true">← </span>
      Back to Classes
    </button>
  );
}

/**
 * Add a playlist, with the append note beside the button when the class already
 * has songs. New songs append; this control does not stretch blocks.
 */
function AddPlaylistControl({
  expanded,
  note,
  noteId,
  onClick,
  prominent = false,
}: {
  expanded: boolean;
  note: string | null;
  noteId: string;
  onClick: () => void;
  prominent?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <button
        data-builder-empty-action={prominent ? '' : undefined}
        type="button"
        onClick={onClick}
        aria-expanded={expanded}
        aria-describedby={note ? noteId : undefined}
        className={
          prominent
            ? 'min-h-11 rounded-control sm:rounded-pill rf-btn-primary px-3 font-ui text-sm font-semibold text-text-on-accent rf-focus-ring'
            : 'min-h-11 rounded-control sm:rounded-pill border border-interactive/50 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring'
        }
      >
        Add a playlist
      </button>
      {note ? (
        <p id={noteId} className="font-ui text-xs leading-5 text-text-tertiary">
          {note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Left rail — the class library (design system 09). Create a class and pick one
 * to open; the active class is marked with a ring (not color alone). On xl it is
 * a sticky column so the list stays in view while the center scrolls.
 */
export function LibraryRail({
  className,
  classes,
  status,
  hasMore,
  loadingMore,
  selectedId,
  knownTags,
  activeTag,
  creatorOpen,
  onCreatorOpenChange,
  onSelectTag,
  onError,
  onStartClass,
  onDuplicate,
  onPreview,
  onOpen,
  onLoadMore,
  onRetry,
}: {
  className?: string;
  classes: ClassListItem[];
  status: ListStatus;
  hasMore: boolean;
  loadingMore: boolean;
  selectedId: string | null;
  /** Every tag seen on an unfiltered page — the quick-fill pill set. */
  knownTags: string[];
  /** The active server-side tag filter, or null when unfiltered. */
  activeTag: string | null;
  /** Whether the creation/filter disclosure is expanded (lifted so "Start a
   *  template" from the resting state can open it before focusing the title). */
  creatorOpen: boolean;
  onCreatorOpenChange: (open: boolean) => void;
  /** Apply (or clear, with null) the server-side tag filter; reloads from page 1. */
  onSelectTag: (tag: string | null) => void;
  onError: (msg: string | null) => void;
  onStartClass: () => void;
  /** Duplicate an owned class into the library (resolves when done). */
  onDuplicate: (cls: ClassListItem) => Promise<void>;
  /** Open a read-only preview of the class (without entering the builder). */
  onPreview: (cls: ClassListItem) => void;
  onOpen: (cls: ClassListItem) => void;
  onLoadMore: () => void;
  /** Reload the class library from page 1 after a failed initial load. */
  onRetry: () => void;
}) {
  // `classes` is already the server-filtered set, so an empty list under an active
  // tag is "no matches", not "no classes at all".
  const view = libraryView(status, classes.length);
  const showTagFilter = knownTags.length > 0 || activeTag != null;

  // Client-side organize over the *loaded* page set (search + sort). Server tag
  // filtering still happens upstream via `onSelectTag`; this narrows and re-orders
  // what's already in hand without another request.
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ClassSortKey>(DEFAULT_CLASS_SORT);
  const organized = useMemo(
    () => organizeClasses(classes, { query, sort }),
    [classes, query, sort],
  );
  const trimmedQuery = query.trim();
  // Only meaningful once there's a loaded list to organize.
  const showOrganize = view === 'list';
  // Narrowed by a client search: honest "X of N loaded" framing.
  const narrowed = trimmedQuery.length > 0 && organized.length !== classes.length;

  return (
    <aside
      className={`flex min-w-0 flex-col gap-3 xl:sticky xl:top-6 xl:col-start-1 xl:row-start-1 ${className ?? ''}`}
    >
      <div className="flex items-center justify-between">
        <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
          Your classes
        </span>
        <span className="font-data text-xs text-text-tertiary">
          {narrowed
            ? `${organized.length} of ${classes.length} loaded`
            : `${classes.length} loaded`}
        </span>
      </div>
      {/* One affordance for everything that is *about* the library rather than in
          it — creating, tag-filtering, searching, sorting. Expanded on the wide
          workstation; collapsed on a phone, where these four stacked controls are
          the preamble that pushes the class list off the first screen. */}
      <details
        open={creatorOpen}
        onToggle={(e) => onCreatorOpenChange((e.currentTarget as HTMLDetailsElement).open)}
        className="rounded-control border border-border-subtle bg-bg-raised/40"
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 font-ui text-xs font-semibold text-text-secondary rf-focus-ring">
          <span>New class, filters, and search</span>
          <span aria-hidden className="font-data text-[10px] text-text-tertiary">
            {creatorOpen ? '▾' : '▸'}
          </span>
        </summary>
        <div className="flex flex-col gap-3 border-t border-border-subtle p-3">
          <button
            type="button"
            onClick={onStartClass}
            className="min-h-11 rounded-control sm:rounded-pill rf-btn-primary px-4 font-ui text-sm font-semibold text-text-on-accent rf-focus-ring"
          >
            New class
          </button>
          {showTagFilter && (
            <TagFilter knownTags={knownTags} activeTag={activeTag} onSelectTag={onSelectTag} />
          )}
          {showOrganize && (
            <LibraryOrganizeControls
              query={query}
              sort={sort}
              onQueryChange={setQuery}
              onSortChange={setSort}
            />
          )}
        </div>
      </details>
      {view === 'loading' ? (
        <p className="font-ui text-sm text-text-tertiary">Loading your classes…</p>
      ) : view === 'error' ? (
        <div className="flex flex-col items-start gap-2" role="alert">
          <p className="font-ui text-sm text-state-danger">Couldn’t load your classes.</p>
          <button
            type="button"
            className="rounded-control sm:rounded-pill border border-interactive px-3 py-1.5 font-ui text-sm text-interactive"
            onClick={onRetry}
          >
            Try again
          </button>
        </div>
      ) : view === 'empty' ? (
        activeTag != null ? (
          <p className="font-ui text-sm text-text-tertiary">
            No classes tagged <span className="text-text-secondary">#{activeTag}</span>.
          </p>
        ) : (
          <p className="font-ui text-sm text-text-tertiary">
            No classes yet — create your first above.
          </p>
        )
      ) : organized.length === 0 ? (
        // Loaded classes exist, but the client search matched none of them. Distinct
        // from a genuinely empty library, and recoverable without a reload.
        <div className="flex flex-col items-start gap-2">
          <p className="font-ui text-sm text-text-tertiary">
            No loaded classes match “<span className="text-text-secondary">{trimmedQuery}</span>”.
          </p>
          <button
            type="button"
            className="min-h-11 rounded-control border border-interactive px-3 font-ui text-sm text-interactive sm:min-h-8 sm:rounded-pill"
            onClick={() => setQuery('')}
          >
            Show all classes
          </button>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {organized.map((cls) => (
            <ClassCard
              key={cls.id}
              cls={cls}
              selected={selectedId === cls.id}
              onOpen={onOpen}
              onPreview={onPreview}
              onDuplicate={onDuplicate}
              onError={onError}
            />
          ))}
          {hasMore && (
            <li className="flex justify-center pt-1">
              <button
                type="button"
                className="min-h-11 rounded-control border border-interactive px-4 font-ui text-sm text-interactive disabled:opacity-40 sm:min-h-8 sm:rounded-pill"
                onClick={onLoadMore}
                disabled={loadingMore}
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
            </li>
          )}
        </ul>
      )}
    </aside>
  );
}

/**
 * A single Library card (design system 11, tightened for music-forward queue):
 * bounded album-art collage, title, shape-first meta (template · track count · runtime),
 * quiet last-opened. Primary action is opening the card (main area). Duplicate and
 * Rehearsal view are deliberately quieter secondary actions in a compact footer (no
 * dominating vertical divider). The solo-first library is owner-only (D20), so no
 * ownership chip is shown.
 * Independently focusable controls; ring for selection (never color alone).
 */
function ClassCard({
  cls,
  selected,
  onOpen,
  onPreview,
  onDuplicate,
  onError,
}: {
  cls: ClassListItem;
  selected: boolean;
  onOpen: (cls: ClassListItem) => void;
  onPreview: (cls: ClassListItem) => void;
  onDuplicate: (cls: ClassListItem) => Promise<void>;
  onError: (msg: string | null) => void;
}) {
  const { busy, run } = useAsyncAction(onError);
  const lastOpened = formatLastOpened(cls.lastOpenedAt, Date.now());
  const trackLabel = `${cls.trackCount} ${cls.trackCount === 1 ? 'track' : 'tracks'}`;
  const templateLabel = formatTemplateLabel(cls.template);
  return (
    <li>
      <div
        className={`relative flex flex-col overflow-hidden rounded-card bg-bg-raised shadow-card ${
          selected ? 'ring-2 ring-interactive' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => onOpen(cls)}
          aria-pressed={selected}
          className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left font-ui rf-focus-ring"
        >
          <ArtCollage urls={cls.albumArtUrls} classId={cls.id} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-text-primary">{cls.title}</span>
            {/* Which card is open, in a word. "Editing now" overstated — selected
                is not the same as a dirty inspector. The ring plus this name the
                click; the workspace heading names the class. */}
            {selected && (
              <span className="mt-0.5 inline-flex rounded-pill bg-interactive/15 px-1.5 font-data text-[10px] uppercase tracking-wide text-interactive">
                Open
              </span>
            )}
            <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 font-data text-xs text-text-tertiary">
              {templateLabel && (
                <>
                  <span className="text-text-secondary">{templateLabel}</span>
                  <span aria-hidden>·</span>
                </>
              )}
              <span>{trackLabel}</span>
              {cls.totalDurationMs > 0 && (
                <>
                  <span aria-hidden>·</span>
                  <span>{formatDuration(cls.totalDurationMs)}</span>
                </>
              )}
            </span>
            {lastOpened && (
              <span className="mt-0.5 block font-ui text-xs text-text-tertiary">{lastOpened}</span>
            )}
          </span>
        </button>
        {/* Quiet horizontal footer for secondary actions. Each independently focusable
            and labeled (no nested buttons). Much lower visual weight than before. */}
        <div className="flex items-center justify-end gap-x-1 border-t border-border-subtle px-2 font-ui text-xs text-text-tertiary">
          {/* Same action, same name as the shelf's secondary — "View" and
              "Rehearsal view" used to be two words for opening `ClassSummaryView`
              (P1-07). The surface calls itself the read-only rehearsal view, so
              that is the name everywhere. */}
          <button
            type="button"
            onClick={() => onPreview(cls)}
            aria-label={`Rehearsal view — ${cls.title}`}
            title="Read-only rehearsal view"
            className="min-h-11 rounded-control sm:rounded-pill px-3 hover:bg-bg-base hover:text-text-primary rf-focus-ring sm:min-h-8"
          >
            Rehearsal view
          </button>
          <span aria-hidden className="text-text-tertiary/40">
            ·
          </span>
          <button
            type="button"
            onClick={() => void run(() => onDuplicate(cls))}
            disabled={busy}
            // "Copy" read as copy-to-clipboard or copy-a-link. The action makes a
            // second editable class, so the verb says that.
            aria-label={`Duplicate ${cls.title}`}
            title="Save an editable copy of this class"
            className="min-h-11 rounded-control sm:rounded-pill px-3 hover:bg-bg-base hover:text-text-primary rf-focus-ring disabled:opacity-40 sm:min-h-8"
          >
            {busy ? '…' : 'Duplicate'}
          </button>
        </div>
      </div>
    </li>
  );
}

/**
 * The track-art collage (design system 11: "small bounded artwork"). A bounded 44px
 * tile: one image when there's a single art, a 2×2 mosaic for several, and a derived
 * tile keyed to the class's id when it has no track art yet — the same tile the builder
 * cover uses (05-components.md — never a bare note glyph). Purely decorative — the title
 * carries the meaning — so images are empty-alt and the container is aria-hidden.
 */
function ArtCollage({ urls, classId }: { urls: string[]; classId: string }) {
  if (urls.length === 0) {
    return <TrackArt url={null} identity={classId} size={44} />;
  }
  if (urls.length === 1) {
    return (
      <img
        src={urls[0]}
        alt=""
        loading="lazy"
        decoding="async"
        className="h-11 w-11 shrink-0 rounded-card object-cover"
      />
    );
  }
  return (
    <span
      className="grid h-11 w-11 shrink-0 grid-cols-2 grid-rows-2 gap-px overflow-hidden rounded-card bg-bg-base"
      aria-hidden
    >
      {urls.slice(0, 4).map((url, i) => (
        <img
          key={i}
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover"
        />
      ))}
    </span>
  );
}

function retainConnectedProviderState<T>(
  state: Partial<Record<Provider, T>>,
  connectedProviders: ReadonlySet<Provider>,
): Partial<Record<Provider, T>> {
  const next: Partial<Record<Provider, T>> = {};
  for (const provider of PROVIDER_ORDER) {
    if (connectedProviders.has(provider) && state[provider] !== undefined) {
      next[provider] = state[provider];
    }
  }
  return next;
}

type ShelfFailure = { message: string; code?: string };

/**
 * Which library a provider's loaded likes belong to: the connection row and the
 * provider account. A re-fetched connection list, or a server-side token refresh
 * (which bumps `updatedAt`), keeps it; a new connection or another account changes it.
 */
function likesConnectionKey(connection: MusicConnectionView): string {
  return `${connection.id}:${connection.providerUserId ?? ''}`;
}

function shelfFailure(error: unknown): ShelfFailure {
  const code =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
  return { message: errMessage(error), ...(code ? { code } : {}) };
}

function useProviderBrowseState(connectionRevision = 0) {
  const [connections, setConnections] = useState<MusicConnectionView[]>([]);
  const [connectionsStatus, setConnectionsStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [playlists, setPlaylists] = useState<Partial<Record<Provider, ProviderPlaylistSummary[]>>>(
    {},
  );
  const [playlistsLoading, setPlaylistsLoading] = useState<Partial<Record<Provider, boolean>>>({});
  const [playlistsError, setPlaylistsError] = useState<Partial<Record<Provider, ShelfFailure>>>({});
  const [likes, setLikes] = useState<Partial<Record<Provider, TrackSearchResult[]>>>({});
  const [likesLoading, setLikesLoading] = useState<Partial<Record<Provider, boolean>>>({});
  const [likesError, setLikesError] = useState<Partial<Record<Provider, ShelfFailure>>>({});
  // Paging (RF-132): the provider's next-page cursor (null on the last page), a
  // "Load more" in flight, and a "Load more" failure that keeps the loaded rows.
  const [likesNext, setLikesNext] = useState<Partial<Record<Provider, string | null>>>({});
  const [likesLoadingMore, setLikesLoadingMore] = useState<Partial<Record<Provider, boolean>>>({});
  const [likesMoreError, setLikesMoreError] = useState<Partial<Record<Provider, string>>>({});
  const likesNextRef = useRef<Partial<Record<Provider, string | null>>>({});
  const likesMoreInFlight = useRef<Set<Provider>>(new Set());
  // Per provider: a token bumped by every first-page read (an older read or a
  // "Load more" started before it no longer applies), and the connection key the
  // loaded pages belong to (or that a first-page read is fetching), so a
  // `connections` refresh only reloads a provider whose connection changed.
  const likesToken = useRef<Partial<Record<Provider, number>>>({});
  const likesLoadedKey = useRef<Partial<Record<Provider, string>>>({});
  const likesRequestKey = useRef<Partial<Record<Provider, string>>>({});
  const likesMounted = useRef(true);
  useEffect(() => {
    likesMounted.current = true;
    return () => {
      likesMounted.current = false;
    };
  }, []);
  const connectedProvidersRef = useRef<ReadonlySet<Provider>>(new Set());

  useEffect(() => {
    let alive = true;
    setConnectionsStatus('loading');
    void (async () => {
      try {
        const rows = await listConnections();
        if (!alive || !Array.isArray(rows)) return;
        const now = Date.now();
        const connectedProviders = new Set(
          PROVIDER_ORDER.filter(
            (provider) =>
              providerConnectionState(
                provider,
                rows.find((row) => row.provider === provider),
                now,
              ) === 'connected',
          ),
        );
        // Publish authoritative connection truth before React runs the browse-effect
        // cleanups so a racing shelf request cannot repopulate a disconnected source.
        connectedProvidersRef.current = connectedProviders;
        setPlaylists((prev) => retainConnectedProviderState(prev, connectedProviders));
        setPlaylistsLoading((prev) => retainConnectedProviderState(prev, connectedProviders));
        setPlaylistsError((prev) => retainConnectedProviderState(prev, connectedProviders));
        setLikes((prev) => retainConnectedProviderState(prev, connectedProviders));
        setLikesLoading((prev) => retainConnectedProviderState(prev, connectedProviders));
        setLikesError((prev) => retainConnectedProviderState(prev, connectedProviders));
        setLikesNext((prev) => retainConnectedProviderState(prev, connectedProviders));
        likesNextRef.current = retainConnectedProviderState(
          likesNextRef.current,
          connectedProviders,
        );
        setLikesLoadingMore((prev) => retainConnectedProviderState(prev, connectedProviders));
        setLikesMoreError((prev) => retainConnectedProviderState(prev, connectedProviders));
        setConnections(rows);
        setConnectionsStatus('ready');
      } catch {
        // A failed status check is not evidence that the instructor disconnected.
        // Keep any last-known connections/shelves visible and offer an explicit retry.
        if (alive) setConnectionsStatus('error');
      }
    })();
    return () => {
      alive = false;
    };
  }, [connectionAttempt, connectionRevision]);

  useEffect(() => {
    let alive = true;
    for (const provider of PROVIDER_ORDER) {
      if (!providerCapabilities[provider].savedPlaylists) continue;
      const state = providerConnectionState(
        provider,
        connections.find((row) => row.provider === provider),
        Date.now(),
      );
      if (state !== 'connected') continue;
      setPlaylistsLoading((prev) => ({ ...prev, [provider]: true }));
      void (async () => {
        try {
          const rows = await listPlaylists(provider);
          if (!alive || !connectedProvidersRef.current.has(provider)) return;
          setPlaylists((prev) => ({ ...prev, [provider]: Array.isArray(rows) ? rows : [] }));
          setPlaylistsError((prev) => ({ ...prev, [provider]: undefined }));
        } catch (e) {
          if (!alive || !connectedProvidersRef.current.has(provider)) return;
          setPlaylistsError((prev) => ({ ...prev, [provider]: shelfFailure(e) }));
        } finally {
          if (alive && connectedProvidersRef.current.has(provider)) {
            setPlaylistsLoading((prev) => ({ ...prev, [provider]: false }));
          }
        }
      })();
    }
    return () => {
      alive = false;
    };
  }, [connections]);

  // Liked tracks per connected provider — mirrors the playlist load above so the
  // shelf can show a live count and open the likes browser from the resting state.
  useEffect(() => {
    for (const provider of PROVIDER_ORDER) {
      if (!providerCapabilities[provider].userLikes) continue;
      const connection = connections.find((row) => row.provider === provider);
      const state = providerConnectionState(provider, connection, Date.now());
      if (state !== 'connected' || !connection) {
        // Disconnected: forget its pages so a reconnect starts from page 1, and its songs,
        // so a reconnect as another account never shows them (RF-152).
        if (likesLoadedKey.current[provider] !== undefined) {
          setLikes((prev) => ({ ...prev, [provider]: undefined }));
          likesNextRef.current = { ...likesNextRef.current, [provider]: null };
          setLikesNext((prev) => ({ ...prev, [provider]: null }));
        }
        delete likesLoadedKey.current[provider];
        delete likesRequestKey.current[provider];
        likesToken.current[provider] = (likesToken.current[provider] ?? 0) + 1;
        continue;
      }
      // Keep pages already loaded (Load more, search autoload) while this
      // provider's connection is unchanged; a refresh of another provider or a
      // re-fetched connection list must not reset it to page 1.
      const key = likesConnectionKey(connection);
      if (likesLoadedKey.current[provider] === key || likesRequestKey.current[provider] === key) {
        continue;
      }
      const token = (likesToken.current[provider] ?? 0) + 1;
      likesToken.current[provider] = token;
      likesRequestKey.current[provider] = key;
      // A reload for a new connection or account drops the old cursor at once, so
      // "Load more" cannot append the previous library's next page (#665 review).
      likesNextRef.current = { ...likesNextRef.current, [provider]: null };
      setLikesNext((prev) => ({ ...prev, [provider]: null }));
      // RF-152: another account's (or connection's) songs leave at once, rather than
      // staying on screen as this library until its first page arrives.
      if (likesLoadedKey.current[provider] !== undefined) {
        delete likesLoadedKey.current[provider];
        setLikes((prev) => ({ ...prev, [provider]: undefined }));
        setLikesMoreError((prev) => ({ ...prev, [provider]: undefined }));
      }
      const current = () =>
        likesMounted.current &&
        likesToken.current[provider] === token &&
        connectedProvidersRef.current.has(provider);
      setLikesLoading((prev) => ({ ...prev, [provider]: true }));
      void (async () => {
        try {
          const page = await listLikesPage(provider);
          if (!current()) return;
          const rows = Array.isArray(page?.items) ? page.items : [];
          const next = page?.nextCursor ?? null;
          likesNextRef.current = { ...likesNextRef.current, [provider]: next };
          likesLoadedKey.current[provider] = key;
          setLikes((prev) => ({ ...prev, [provider]: rows }));
          setLikesNext((prev) => ({ ...prev, [provider]: next }));
          setLikesMoreError((prev) => ({ ...prev, [provider]: undefined }));
          setLikesError((prev) => ({ ...prev, [provider]: undefined }));
        } catch (e) {
          if (!current()) return;
          // A failed first page is retried by the next connections refresh.
          delete likesLoadedKey.current[provider];
          setLikesError((prev) => ({ ...prev, [provider]: shelfFailure(e) }));
        } finally {
          if (likesToken.current[provider] === token) {
            delete likesRequestKey.current[provider];
            if (connectedProvidersRef.current.has(provider)) {
              setLikesLoading((prev) => ({ ...prev, [provider]: false }));
            }
          }
        }
      })();
    }
  }, [connections]);

  /**
   * Whether `loadMoreLikes(provider)` would send a request now: a next-page cursor, no
   * page already in flight, and no first page loading (its cursor is not known yet).
   */
  const canLoadMoreLikes = useCallback(
    (provider: Provider) =>
      Boolean(likesNextRef.current[provider]) &&
      !likesMoreInFlight.current.has(provider) &&
      !likesRequestKey.current[provider],
    [],
  );

  /** Load the next page of `provider`'s liked songs with its own cursor (RF-132). */
  const loadMoreLikes = useCallback(
    async (provider: Provider) => {
      const cursor = likesNextRef.current[provider];
      if (!canLoadMoreLikes(provider) || !cursor) return;
      const token = likesToken.current[provider];
      likesMoreInFlight.current.add(provider);
      setLikesLoadingMore((prev) => ({ ...prev, [provider]: true }));
      setLikesMoreError((prev) => ({ ...prev, [provider]: undefined }));
      const current = () =>
        likesToken.current[provider] === token && connectedProvidersRef.current.has(provider);
      try {
        const page = await listLikesPage(provider, { cursor });
        if (!current()) return;
        const next = page.nextCursor ?? null;
        likesNextRef.current = { ...likesNextRef.current, [provider]: next };
        setLikes((prev) => ({
          ...prev,
          [provider]: appendSongPage(prev[provider] ?? [], page.items),
        }));
        setLikesNext((prev) => ({ ...prev, [provider]: next }));
      } catch (e) {
        if (!current()) return;
        setLikesMoreError((prev) => ({ ...prev, [provider]: shelfFailure(e).message }));
      } finally {
        likesMoreInFlight.current.delete(provider);
        setLikesLoadingMore((prev) => ({ ...prev, [provider]: false }));
      }
    },
    [canLoadMoreLikes],
  );

  return {
    connections,
    connectionsStatus,
    isProviderConnected: (provider: Provider) =>
      providerConnectionState(
        provider,
        connections.find((row) => row.provider === provider),
        Date.now(),
      ) === 'connected',
    retryConnections: () => setConnectionAttempt((attempt) => attempt + 1),
    playlists,
    playlistsLoading,
    playlistsError,
    likes,
    likesLoading,
    likesError,
    likesNext,
    likesLoadingMore,
    likesMoreError,
    loadMoreLikes,
    canLoadMoreLikes,
  };
}

function ProviderConnectionsLoadState({
  status,
  hasKnownConnections,
  onRetry,
}: {
  status: 'loading' | 'ready' | 'error';
  hasKnownConnections: boolean;
  onRetry: () => void;
}) {
  if (status === 'ready') return null;

  if (status === 'loading') {
    return <LoadingSkeleton label="Checking music connections" shape="line" />;
  }

  return (
    <RecoveryState
      kind="unavailable"
      compact
      role="alert"
      title="Music connections didn't load."
      event={
        hasKnownConnections
          ? 'Showing your last known sources.'
          : 'Source status is unavailable until Ritmo can check again.'
      }
      safety="No connection changed. Catalog search still works."
      primaryAction={
        <button type="button" onClick={onRetry} className={RETRY_BUTTON_CLASS}>
          Retry
        </button>
      }
    />
  );
}

function MusicWorkspace({
  focusHeading,
  userId,
  autoLoadSentAt: songAutoLoadSentAt,
  connectionRevision,
  rememberedView,
  returnProvider,
  onViewChange,
  onOpenConnections,
  onOpenPlaylist,
  onCreateClass,
}: {
  userId: string;
  focusHeading: { current: boolean };
  /** RF-152: search autoload send times, owned by Dashboard (see there). */
  autoLoadSentAt: { current: number[] };
  connectionRevision: number;
  rememberedView: MusicView | null;
  returnProvider: { current: Provider | null };
  onViewChange: (view: MusicView) => void;
  onOpenConnections: () => void;
  onOpenPlaylist: (
    provider: Provider,
    playlists: ProviderPlaylistSummary[],
    playlistId: string,
  ) => void;
  onCreateClass: (
    tracks: TrackSearchResult[],
    title: string,
    template: ClassTemplate,
    songBlocks?: boolean,
    dialogOpen?: () => boolean,
  ) => Promise<void>;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const heading = headingRef.current;
    const toolbar = heading?.closest('main')?.querySelector<HTMLElement>('.rf-topbar');
    if (!heading || !toolbar) return;
    const fit = () => {
      // Wrapped navigation can leave too little room for the heading at high zoom.
      const barHeight = toolbar.getBoundingClientRect().height;
      const headingHeight = heading.getBoundingClientRect().height;
      toolbar.style.position = barHeight + headingHeight > window.innerHeight ? 'static' : '';
      if (heading === document.activeElement) heading.scrollIntoView?.({ block: 'end' });
    };
    if (focusHeading.current) {
      focusHeading.current = false;
      heading.focus({ preventScroll: true });
    }
    const stop = observeViewportLayout(fit, toolbar, heading);
    return () => {
      stop();
      toolbar.style.removeProperty('position');
    };
  }, [focusHeading]);

  const {
    connections,
    connectionsStatus,
    retryConnections,
    playlists,
    playlistsLoading,
    playlistsError,
    likes,
    likesLoading,
    likesError,
    likesNext,
    likesLoadingMore,
    likesMoreError,
    loadMoreLikes,
    canLoadMoreLikes,
  } = useProviderBrowseState(connectionRevision);
  const flow = useProviderConnect({
    onConnected: retryConnections,
    beforeRedirect: (provider) =>
      rememberConnectionReturn({ userId, destination: 'music', provider }),
  });
  // The view to restore is read once at mount; later updates only record it.
  const restoreView = useRef(rememberedView);
  const [selectedProvider, setSelectedProvider] = useState<Provider>(
    rememberedView?.provider ?? PROVIDER_ORDER[0]!,
  );
  const [libraryKind, setLibraryKind] = useState<MusicLibraryKind>('catalog');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [sort, setSort] = useState<LibrarySort>('library');
  // Songs search past the loaded pages (RF-132). Apple Music: a debounced library
  // search on the server. Others: keep loading pages while a query is typed, up to
  // 1,000 songs or 5 requests for that query; "Keep loading" grants another round.
  // The budget lives in a ref so the effect counts every request synchronously;
  // the state copy only re-renders the note.
  const songAutoLoadRef = useRef({ key: '', bound: SONG_SEARCH_AUTOLOAD_BOUND, requests: 0 });
  const [songAutoLoad, setSongAutoLoad] = useState(songAutoLoadRef.current);
  // RF-270: set by the autoload effect, which knows the delay it chose, so the note never
  // reads the send-time ref or the clock while rendering.
  const [songAutoLoadPaced, setSongAutoLoadPaced] = useState(false);
  const [librarySearch, setLibrarySearch] = useState<{
    provider: Provider;
    /** RF-152: the connection and account the result came from (`likesConnectionKey`). */
    connectionKey: string;
    query: string;
    results: TrackSearchResult[] | null;
    failed: boolean;
  } | null>(null);
  const librarySearchId = useRef(0);
  // RF-264: bumped by "Search again" so a failed Apple library search re-sends without
  // the query changing (a whitespace-only edit still sends nothing).
  const [librarySearchRetry, setLibrarySearchRetry] = useState(0);
  // RF-270: the retry count the library search last acted on. A new count means "Search
  // again" was tapped, which sends at once; only typing waits out the 300 ms debounce.
  const librarySearchRetrySeen = useRef(0);
  const librarySearchInput = useRef<HTMLInputElement>(null);
  /** The catalog searchbox; Start class again hands focus to it (RF-249 line 72). */
  const catalogSearchInput = useRef<HTMLInputElement>(null);
  const typeTouched = useRef(false);
  // Until connections first load, the provider is provisional; a chip tap settles it too.
  const providerResolved = useRef(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TrackSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  /** API code of a failed catalog search; decides the sentence and Try again (RF-219). */
  const [searchErrorCode, setSearchErrorCode] = useState<string | undefined>();
  const [searchRetryKey, setSearchRetryKey] = useState(0);
  /**
   * Why Start class failed (RF-249). Its own line, not the search error line: a search
   * Try again beside it would repeat the search, clear the results and drop the tray
   * the failed start came from. The tray shows it above Start class, the retry; with
   * the tray gone it keeps a Start class again button (line 34).
   */
  const [startError, setStartError] = useState<string | null>(null);
  const [selectedTracks, setSelectedTracks] = useState<TrackSearchResult[]>([]);
  const [classTitle, setClassTitle] = useState('New music class');
  const [template, setTemplate] = useState<ClassTemplate>('cycle');
  const [creating, setCreating] = useState(false);
  const startInFlight = useRef(false);
  const requestId = useRef(0);

  const isConnected = (provider: Provider) =>
    providerConnectionState(
      provider,
      connections.find((row) => row.provider === provider),
      Date.now(),
    ) === 'connected';
  const libraryKindFor = (provider: Provider): MusicLibraryKind =>
    defaultLibraryKind(isConnected(provider), musicLibraryKinds(provider));

  // Runs before the resolve effect so the provisional pre-load view is never recorded.
  useEffect(() => {
    if (providerResolved.current) onViewChange({ provider: selectedProvider, kind: libraryKind });
  }, [selectedProvider, libraryKind]);

  useEffect(() => {
    if (connectionsStatus === 'loading') return;
    // A failed load is not an answer: stay provisional so a successful Retry resolves.
    if (!providerResolved.current && connectionsStatus === 'ready') {
      providerResolved.current = true;
      const restore = restoreView.current;
      const provider =
        returnProvider.current ??
        resolveMusicProvider(
          restore?.provider ?? null,
          PROVIDER_ORDER.filter(isConnected),
          connections.map((row) => row.provider),
        );
      returnProvider.current = null;
      const kind = resolveMusicKind(
        provider === restore?.provider ? restore.kind : null,
        isConnected(provider),
        musicLibraryKinds(provider),
      );
      // A restored shelf other than the default counts as the viewer's own choice.
      if (kind !== libraryKindFor(provider)) typeTouched.current = true;
      setSelectedProvider(provider);
      setLibraryKind(kind);
      return;
    }
    if (typeTouched.current) return;
    setLibraryKind(libraryKindFor(selectedProvider));
  }, [connections, connectionsStatus, selectedProvider]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      requestId.current += 1;
      setResults(null);
      setSearching(false);
      setSearchError(null);
      setSearchErrorCode(undefined);
      setStartError(null);
      return;
    }
    const id = ++requestId.current;
    setResults(null);
    setSearching(true);
    setSearchError(null);
    setSearchErrorCode(undefined);
    setStartError(null);
    const timeout = window.setTimeout(() => {
      void searchProvider(selectedProvider, trimmed)
        .then((tracks) => {
          if (id === requestId.current) setResults(tracks);
        })
        .catch((error: unknown) => {
          if (id === requestId.current) {
            // A spent quota or the Spotify allowlist already says why and what to do
            // (RF-219); anything else stays the generic sentence, never a raw error.
            const failure = shelfFailure(error);
            const explained = libraryFailureExplainsItself(failure.code);
            setSearchError(
              explained
                ? failure.message
                : `Couldn’t search ${providerLabel(selectedProvider)} right now. Try again.`,
            );
            setSearchErrorCode(explained ? failure.code : undefined);
          }
        })
        .finally(() => {
          if (id === requestId.current) setSearching(false);
        });
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [selectedProvider, query, searchRetryKey]);

  // Depend on the selected service's connection state, not the list's identity, so
  // a connections refresh does not resend the same library search.
  const searchConnectionState = providerConnectionState(
    selectedProvider,
    connections.find((row) => row.provider === selectedProvider),
    Date.now(),
  );
  const searchConnection = connections.find((row) => row.provider === selectedProvider);
  const searchConnectionKey = searchConnection ? likesConnectionKey(searchConnection) : '';
  // Apple Music: search the whole library on the server as the instructor types.
  // Keyed on the trimmed query (RF-152): a whitespace-only edit is not a new search.
  const libraryQueryTrimmed = libraryQuery.trim();
  useEffect(() => {
    const trimmed = libraryQueryTrimmed;
    const retried = librarySearchRetry !== librarySearchRetrySeen.current;
    if (libraryKind !== 'songs' || songSearchMode(selectedProvider) !== 'server' || !trimmed) {
      librarySearchRetrySeen.current = librarySearchRetry;
      librarySearchId.current += 1;
      // RF-152: a cleared search forgets its result, so retyping the same query waits
      // for a fresh answer instead of briefly showing the old result or failure.
      if (!trimmed) setLibrarySearch(null);
      return;
    }
    if (searchConnectionState !== 'connected') {
      librarySearchRetrySeen.current = librarySearchRetry;
      return;
    }
    const id = ++librarySearchId.current;
    const provider = selectedProvider;
    const connectionKey = searchConnectionKey;
    const delayMs = retried ? 0 : 300;
    const timeout = window.setTimeout(() => {
      librarySearchRetrySeen.current = librarySearchRetry;
      void listLikesPage(provider, { q: trimmed })
        .then((page) => {
          if (id !== librarySearchId.current) return;
          setLibrarySearch({
            provider,
            connectionKey,
            query: trimmed,
            results: page.items,
            failed: false,
          });
        })
        .catch(() => {
          if (id !== librarySearchId.current) return;
          setLibrarySearch({
            provider,
            connectionKey,
            query: trimmed,
            results: null,
            failed: true,
          });
        });
    }, delayMs);
    return () => window.clearTimeout(timeout);
  }, [
    selectedProvider,
    libraryKind,
    libraryQueryTrimmed,
    searchConnectionState,
    searchConnectionKey,
    librarySearchRetry,
  ]);

  // Other services: keep loading pages while a query is typed, debounced, within
  // one budget per search session (songs and requests), so typing more characters
  // neither resets the owner's 1,000-song / 5-request limit nor drops a "Keep
  // loading" grant. Clearing the query or switching service ends the session.
  const autoLoadLikedTracks = likes[selectedProvider];
  const songAutoLoadKey = libraryQueryTrimmed ? selectedProvider : '';
  const songAutoLoadNow =
    songAutoLoad.key === songAutoLoadKey
      ? songAutoLoad
      : { key: songAutoLoadKey, bound: SONG_SEARCH_AUTOLOAD_BOUND, requests: 0 };
  useEffect(() => {
    if (songAutoLoadRef.current.key !== songAutoLoadKey) {
      songAutoLoadRef.current = {
        key: songAutoLoadKey,
        bound: SONG_SEARCH_AUTOLOAD_BOUND,
        requests: 0,
      };
      // RF-264: the state copy follows, so a spent round of the last search cannot keep
      // the note of a new search at "Searched your first N" while its autoload waits.
      setSongAutoLoad(songAutoLoadRef.current);
    }
    if (libraryKind !== 'songs' || songSearchMode(selectedProvider) !== 'loaded') {
      setSongAutoLoadPaced(false);
      return;
    }
    const budget = songAutoLoadRef.current;
    if (
      !shouldAutoLoadForSearch({
        query: libraryQueryTrimmed,
        hasMore: Boolean(likesNext[selectedProvider]),
        // A first page never has a cursor yet, so only Load more can be in flight here
        // (RF-249 line 48).
        loading: Boolean(likesLoadingMore[selectedProvider]),
        failed: Boolean(likesMoreError[selectedProvider]),
        loadedCount: autoLoadLikedTracks?.length ?? 0,
        bound: budget.bound,
        requests: budget.requests,
      })
    ) {
      setSongAutoLoadPaced(false);
      return;
    }
    const provider = selectedProvider;
    const now = songSearchAutoLoadClock();
    setSongAutoLoadPaced(songSearchAutoLoadPaced(songAutoLoadSentAt.current, now));
    const delay = songSearchAutoLoadDelay(songAutoLoadSentAt.current, now);
    const timeout = window.setTimeout(() => {
      setSongAutoLoadPaced(false);
      const current = songAutoLoadRef.current;
      const loadedCount = autoLoadLikedTracks?.length ?? 0;
      if (current.key !== provider || songSearchAutoLoadSpent({ ...current, loadedCount })) return;
      // RF-152: only a request that actually goes out counts against the budgets.
      if (!canLoadMoreLikes(provider)) return;
      songAutoLoadSentAt.current = recordSongSearchAutoLoadSend(
        songAutoLoadSentAt.current,
        songSearchAutoLoadClock(),
      );
      const next = { ...current, requests: current.requests + 1 };
      songAutoLoadRef.current = next;
      setSongAutoLoad(next);
      void loadMoreLikes(provider);
    }, delay);
    return () => window.clearTimeout(timeout);
  }, [
    libraryKind,
    selectedProvider,
    libraryQueryTrimmed,
    likesNext,
    likesLoadingMore,
    likesMoreError,
    autoLoadLikedTracks,
    songAutoLoadKey,
    songAutoLoad,
    loadMoreLikes,
    canLoadMoreLikes,
  ]);

  const selectedKeys = useMemo(
    () => new Set(selectedTracks.map(sourceCandidateKey)),
    [selectedTracks],
  );
  const toggleTrack = (track: TrackSearchResult) => {
    const key = sourceCandidateKey(track);
    setSelectedTracks((current) =>
      current.some((candidate) => sourceCandidateKey(candidate) === key)
        ? current.filter((candidate) => sourceCandidateKey(candidate) !== key)
        : [...current, track],
    );
  };
  const startClass = async () => {
    // Both start buttons can be activated again before React renders the busy state.
    if (selectedTracks.length === 0 || startInFlight.current) return;
    startInFlight.current = true;
    setCreating(true);
    setStartError(null);
    try {
      await onCreateClass(
        selectedTracks,
        classTitle.trim() || `New ${formatTemplateLabel(template)} class`,
        template,
      );
    } catch (error) {
      // Not a search failure, so it never touches the search error or its Try again
      // (RF-219 kept the quota treatment off it; RF-249 gave it its own line).
      startInFlight.current = false;
      setStartError(errMessage(error));
      setCreating(false);
    }
  };

  const label = providerLabel(selectedProvider);
  const connection = connections.find((row) => row.provider === selectedProvider);
  const connectionState = providerConnectionState(selectedProvider, connection, Date.now());
  // Songs pick mode (RF-151): one selection per provider account.
  const songPicks = useSongPicks(
    songPickScope(selectedProvider, connectionState === 'connected', connection),
  );
  const [songPickCreateOpen, setSongPickCreateOpen] = useState(false);
  // RF-111: bumped when the sheet closes or Music unmounts, so a create still
  // running knows the instructor walked away and does not open the class.
  const songPickCreateSession = useRef(0);
  useEffect(() => {
    const session = songPickCreateSession;
    return () => {
      session.current += 1;
    };
  }, []);
  const [SongRowPreview, setSongRowPreview] = useState<SongRowPreviewComponent | null>(null);
  // RF-172: the one Songs row whose inline player is open. Changing provider or
  // leaving Songs closes it, which unmounts the player and releases the SDK.
  // RF-199: it keeps the player it opened with (the loaded one, or null for the
  // lazy one) until it closes, so a preload landing later cannot remount it, and
  // each mount starts the song again.
  const [songPreview, setSongPreview] = useState<{
    key: string;
    player: SongRowPreviewComponent | null;
  } | null>(null);
  const closeSongPreview = () => setSongPreview(null);
  useEffect(() => setSongPreview(null), [selectedProvider, libraryKind]);
  const songsView = libraryKind === 'songs';
  // The helper owns the retry budget. Re-entering Songs starts a fresh helper
  // call, while leaving cancels that visit's delayed retries.
  useEffect(() => {
    if (!songsView || SongRowPreview) return;
    const controller = new AbortController();
    let cancelled = false;
    preloadSongRowPreview(controller.signal)
      .then((m) => {
        if (!cancelled) setSongRowPreview(() => m.default);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [songsView, SongRowPreview]);
  const statusMark = musicConnectionMark(connectionsStatus, connectionState);
  const truth = providerCapabilityTruth(selectedProvider, connection, Date.now());
  const connectBusy = !!flow.operation && !flow.operation.error && flow.operation.stage !== 'ready';
  const ownOperation = flow.operation?.provider === selectedProvider ? flow.operation : null;
  const notice = musicConnectionNotice({
    label: providerLabel(selectedProvider),
    fetchStatus: connectionsStatus,
    connectionState,
    libraryKind,
    scopeGap:
      connectionState !== 'connected'
        ? null
        : truth.library.state === 'partial'
          ? 'playlists'
          : truth.playback.state === 'action-required'
            ? 'playback'
            : null,
    connectInFlight: !!ownOperation,
  });
  // The expired chip already carries Reconnect and its error; the notice only
  // adds the in-flight steps (progress, Cancel, Authorize Apple Music).
  const chipOwnsReconnect =
    connectionState === 'expired' && (!ownOperation || !!ownOperation.error);
  const noticeBlock = notice && (
    <div
      data-music-connection-notice=""
      className={`flex flex-col items-start gap-2 font-ui text-sm sm:flex-row sm:items-center sm:justify-between ${
        notice.tone === 'caution'
          ? 'rounded-control border border-state-caution/35 bg-state-caution/10 p-3'
          : ''
      }`}
    >
      <p className="flex min-w-0 flex-col gap-1">
        {notice.tone === 'caution' && (
          <ConnectionStateMark
            kind="expired"
            label={connectionState === 'expired' ? 'Session expired' : 'Reconnect needed'}
            className="text-xs"
          />
        )}
        <span className="text-text-secondary">{notice.message}</span>
      </p>
      {!chipOwnsReconnect && (
        <ProviderConnectAction
          provider={selectedProvider}
          label={`${notice.action === 'reconnect' ? 'Reconnect' : 'Connect'} ${providerLabel(selectedProvider)}`}
          flow={flow}
        />
      )}
    </div>
  );
  const savedPlaylists = playlists[selectedProvider] ?? null;
  const likedTracks = likes[selectedProvider] ?? null;
  const likesHasMore = Boolean(likesNext[selectedProvider]);
  const loadingMoreLikes = Boolean(likesLoadingMore[selectedProvider]);
  const loadMoreLikesError = likesMoreError[selectedProvider] ?? null;
  const songQuery = libraryQueryTrimmed;
  const songSearch = songSearchMode(selectedProvider);
  const serverSearchState = serverSongSearchState({
    onSongs: libraryKind === 'songs',
    mode: songSearch,
    query: songQuery,
    connected: connectionState === 'connected',
    result:
      // RF-152: only a result from this account counts; another account's matches never show.
      librarySearch?.provider === selectedProvider &&
      librarySearch.connectionKey === searchConnectionKey
        ? { query: librarySearch.query, failed: librarySearch.failed }
        : null,
  });
  const serverSearchResults =
    serverSearchState === 'done' ? (librarySearch?.results ?? null) : null;
  const playlistRows = orderLibrary(
    filterLibrary(
      savedPlaylists ?? [],
      libraryQuery,
      (row) => `${row.name} ${row.ownerName ?? ''}`,
    ),
    sort,
    (row) => row.name,
  );
  const loadedSongMatches = filterLibrary(
    likedTracks ?? [],
    libraryQuery,
    (row) => `${row.title} ${row.artist}`,
  );
  // Apple's library search returns at most 100 matches; keep loaded matches past
  // those too, without duplicates.
  const songRows = orderLibrary(
    serverSearchResults
      ? appendSongPage(serverSearchResults, loadedSongMatches)
      : loadedSongMatches,
    sort,
    (row) => row.title,
  );
  const songAutoLoadBudget = {
    loadedCount: likedTracks?.length ?? 0,
    bound: songAutoLoadNow.bound,
    requests: songAutoLoadNow.requests,
  };
  // A search is still reaching songs, so "No matches." would be premature.
  const songSearchInFlight =
    serverSearchState === 'pending' ||
    (songSearch === 'loaded' &&
      libraryKind === 'songs' &&
      songQuery !== '' &&
      likesHasMore &&
      !loadMoreLikesError &&
      (loadingMoreLikes || !songSearchAutoLoadSpent(songAutoLoadBudget)));
  const songNote =
    songSearch === 'server'
      ? serverSearchState === 'pending'
        ? `Searching your ${label} library…`
        : serverSearchState === 'failed'
          ? `Couldn’t search your whole ${label} library. Showing matches in loaded songs.`
          : null
      : songSearchScopeNote({
          ...songAutoLoadBudget,
          query: songQuery,
          hasMore: likesHasMore,
          loading: loadingMoreLikes,
          failed: Boolean(loadMoreLikesError),
          paced: songAutoLoadPaced,
        });
  const chooseProvider = (provider: Provider) => {
    returnProvider.current = null;
    providerResolved.current = true;
    if (flow.operation && flow.operation.provider !== provider) flow.cancel();
    if (provider !== selectedProvider) {
      typeTouched.current = false;
      setLibraryQuery('');
      setLibraryKind(libraryKindFor(provider));
    }
    setSelectedProvider(provider);
  };
  const chooseKind = (kind: MusicLibraryKind) => {
    typeTouched.current = true;
    setLibraryKind(kind);
    setLibraryQuery('');
  };

  return (
    <section data-music-layout="stack" className="flex flex-col">
      <header>
        <div className="min-w-0">
          <p className="rf-eyebrow">Music</p>
          <h2 ref={headingRef} tabIndex={-1} className="rf-focus-ring">
            Your library
          </h2>
        </div>
        <button
          type="button"
          onClick={onOpenConnections}
          disabled={connectBusy}
          className="rf-focus-ring"
        >
          Manage connections
        </button>
      </header>

      <ProviderConnectionsLoadState
        status={connectionsStatus}
        hasKnownConnections={connections.length > 0}
        onRetry={retryConnections}
      />

      <div
        data-music-switcher=""
        role="group"
        aria-label="Music services"
        className="flex flex-col gap-2 sm:flex-row sm:flex-wrap"
      >
        {PROVIDER_ORDER.map((provider) => {
          const row = connections.find((item) => item.provider === provider);
          const state = providerConnectionState(provider, row, Date.now());
          const chip = musicChipBadge({
            fetchStatus: connectionsStatus,
            connectionState: state,
            libraryFailure: musicLibraryFailure([playlistsError[provider], likesError[provider]]),
          });
          const selected = selectedProvider === provider;
          const name = providerLabel(provider);
          // One pill for every chip; the reconnect chip puts its width on a wrapper.
          const pill = `flex min-h-11 w-full items-center gap-2 rounded-pill border ${
            selected
              ? 'border-border-strong bg-bg-overlay font-semibold'
              : 'border-border-subtle bg-bg-base font-medium'
          }`;
          // Wide enough for the name and its status at once, so a service name is never cut
          // to "SoundC…" at tablet widths; a narrower row wraps its chips instead (RF-142).
          const width = 'sm:w-auto sm:min-w-[15rem] sm:flex-1';
          if (musicChipOffersReconnect(chip.kind)) {
            const own = flow.operation?.provider === provider ? flow.operation : null;
            const busy = !!own && !own.error && own.stage !== 'ready';
            return (
              <div key={provider} className={`flex w-full min-w-0 flex-col gap-1 ${width}`}>
                <div className={pill}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => chooseProvider(provider)}
                    className="flex min-h-11 min-w-0 flex-1 items-center px-3 text-left font-ui text-sm text-text-primary rf-focus-ring"
                  >
                    <span className="truncate">{name}</span>
                  </button>
                  {/* The name starts with the visible "Reconnect" or "Reconnecting…"
                      (WCAG 2.5.3 Label in Name, RF-200). */}
                  <button
                    type="button"
                    aria-label={`${busy ? 'Reconnecting…' : 'Reconnect'} ${name}`}
                    disabled={busy}
                    onClick={() => {
                      chooseProvider(provider);
                      void flow.start(provider);
                    }}
                    className="inline-flex min-h-11 shrink-0 items-center px-3 rf-focus-ring disabled:opacity-50"
                  >
                    <ConnectionStateMark
                      kind="expired"
                      label={busy ? 'Reconnecting…' : 'Reconnect'}
                      className="shrink-0 font-data text-caption"
                    />
                  </button>
                </div>
                {own?.error && (
                  <p role="alert" className="px-1 font-ui text-xs text-state-danger">
                    {own.error}
                  </p>
                )}
              </div>
            );
          }
          return (
            <button
              key={provider}
              type="button"
              aria-pressed={selected}
              aria-label={`${name}, ${chip.label}`}
              onClick={() => chooseProvider(provider)}
              className={`${pill} ${width} justify-between px-3 rf-focus-ring`}
            >
              {/* The trailing space is part of the name's own text, so the visible text
                  reads "SoundCloud Catalog only", two words inside the aria-label (WCAG 2.5.3
                  Label in Name; axe joins child text without spaces). RF-173, RF-200. */}
              <span className="truncate font-ui text-sm text-text-primary">{`${name} `}</span>
              <ConnectionStateMark
                kind={chip.kind}
                label={chip.label}
                className="shrink-0 font-data text-caption"
              />
            </button>
          );
        })}
      </div>

      <div role="group" aria-label="Library" className="flex flex-wrap gap-2">
        {musicLibraryKinds(selectedProvider).map((kind) => {
          const kindLabel =
            kind === 'playlists' ? 'Playlists' : kind === 'songs' ? 'Songs' : 'Search music';
          const selected = libraryKind === kind;
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={selected}
              onClick={() => chooseKind(kind)}
              className={`min-h-11 rounded-pill border px-3 font-ui text-sm rf-focus-ring ${
                selected
                  ? 'border-border-strong bg-bg-overlay font-semibold text-text-primary'
                  : 'border-border-subtle font-medium text-text-secondary'
              }`}
            >
              {kindLabel}
            </button>
          );
        })}
      </div>

      {libraryKind !== 'catalog' &&
        connectionState === 'connected' &&
        !(libraryKind === 'playlists'
          ? playlistsError[selectedProvider]
          : likesError[selectedProvider]) && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <label
              htmlFor="music-library-search"
              className="block min-w-0 flex-1 font-ui text-xs font-semibold text-text-secondary"
            >
              {libraryKind === 'playlists' ? 'Search playlists' : 'Search songs'}
              <input
                id="music-library-search"
                ref={librarySearchInput}
                type="search"
                value={libraryQuery}
                onChange={(event) => setLibraryQuery(event.target.value)}
                className="mt-2 min-h-11 w-full rounded-control border border-interactive/30 bg-bg-base px-3 font-ui text-sm text-text-primary rf-focus-ring sm:rounded-pill"
              />
            </label>
            <div role="group" aria-label="Sort" className="flex gap-2">
              {LIBRARY_SORT_OPTIONS.map(([value, sortLabel]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={sort === value}
                  onClick={() => setSort(value)}
                  className={`min-h-11 rounded-pill border px-3 font-ui text-sm rf-focus-ring ${
                    sort === value
                      ? 'border-border-strong bg-bg-overlay font-semibold text-text-primary'
                      : 'border-border-subtle font-medium text-text-secondary'
                  }`}
                >
                  {sortLabel}
                </button>
              ))}
            </div>
          </div>
        )}

      {libraryKind !== 'catalog' && noticeBlock}

      {libraryKind === 'playlists' ? (
        <PlaylistShelf
          label={label}
          loading={Boolean(playlistsLoading[selectedProvider])}
          error={playlistsError[selectedProvider] ?? null}
          connected={connectionState === 'connected'}
          statusMark={noticeBlock ? null : statusMark}
          onRetry={retryConnections}
          rows={playlistRows}
          filtered={libraryQuery.trim() !== ''}
          onOpen={(playlistId) => {
            if (!savedPlaylists?.length) return;
            onOpenPlaylist(selectedProvider, savedPlaylists, playlistId);
          }}
        />
      ) : libraryKind === 'songs' ? (
        <SongShelf
          label={label}
          loading={Boolean(likesLoading[selectedProvider])}
          error={likesError[selectedProvider] ?? null}
          connected={connectionState === 'connected'}
          statusMark={noticeBlock ? null : statusMark}
          onRetry={retryConnections}
          rows={songRows}
          filtered={libraryQuery.trim() !== ''}
          searching={songSearchInFlight}
          note={songNote}
          noteAction={
            songSearch === 'server' && serverSearchState === 'failed'
              ? {
                  label: 'Search again',
                  onClick: (event) => {
                    // The tap removes this button while the search runs, so a keyboard or
                    // switch user's focus moves to the searchbox on purpose, not to the page
                    // (RF-264). A touch tap that never focused the button leaves focus (and
                    // the on-screen keyboard) alone.
                    if (document.activeElement === event.currentTarget) {
                      librarySearchInput.current?.focus();
                    }
                    setLibrarySearch(null);
                    setLibrarySearchRetry((count) => count + 1);
                  },
                }
              : null
          }
          loadMore={
            // Search results include loaded matches, so Load more can still add some.
            likesHasMore && serverSearchState !== 'pending'
              ? {
                  label: songQuery && songSearch === 'loaded' ? 'Keep loading' : 'Load more songs',
                  loading: loadingMoreLikes,
                  error: loadMoreLikesError,
                  onLoadMore: () => {
                    // A request goes out only when a next-page cursor exists and none is in
                    // flight; only then does the tap count against the budgets (RF-264).
                    const sends = canLoadMoreLikes(selectedProvider);
                    if (songQuery && songSearch === 'loaded') {
                      // RF-152: a round still running keeps its budget (a tap counts as one
                      // of its requests); a spent one starts another round of 1,000 more
                      // songs or 5 more requests. RF-264: the tap is a likes read too, so it
                      // counts against the per-minute budget, and autoload then waits for it
                      // to leave the window. A tap that sends nothing counts nothing.
                      const tap = songSearchKeepLoadingTap({
                        current: songAutoLoadRef.current,
                        key: songAutoLoadKey,
                        loadedCount: likedTracks?.length ?? 0,
                        sentAt: songAutoLoadSentAt.current,
                        now: songSearchAutoLoadClock(),
                        sends,
                      });
                      if (sends) {
                        songAutoLoadRef.current = tap.budget;
                        setSongAutoLoad(tap.budget);
                        songAutoLoadSentAt.current = [...tap.sentAt];
                      }
                    }
                    if (sends) void loadMoreLikes(selectedProvider);
                  },
                }
              : null
          }
          picks={{
            selectedKeys: songPicks.keys,
            count: songPicks.tracks.length,
            cap: songPicks.cap,
            full: songPicks.full,
            onToggle: songPicks.toggle,
            onClear: songPicks.clear,
            onCreate: () => setSongPickCreateOpen(true),
          }}
          preview={{
            key: songPreview?.key ?? null,
            onPreview: (track) => {
              const key = songPickKey(track);
              setSongPreview((open) =>
                open?.key === key ? null : { key, player: SongRowPreview },
              );
            },
            onClose: closeSongPreview,
            render: (track) => {
              const Player = songPreview?.player;
              return Player ? (
                <Player track={track} connections={connections} onStop={closeSongPreview} />
              ) : (
                <Suspense
                  fallback={
                    <p role="status" className="ml-14 mt-1 font-data text-xs text-text-secondary">
                      Starting preview…
                    </p>
                  }
                >
                  <SongRowPreviewLazy
                    track={track}
                    connections={connections}
                    onStop={closeSongPreview}
                  />
                </Suspense>
              );
            },
          }}
        />
      ) : (
        <section className="min-w-0">
          <label
            htmlFor="music-catalog-search"
            className="font-ui text-xs font-semibold text-text-secondary"
          >
            Search {label} catalog
          </label>
          <input
            ref={catalogSearchInput}
            id="music-catalog-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Track, artist, or remix on ${label}…`}
            className="mt-2 min-h-11 w-full rounded-control border border-interactive/30 bg-bg-base px-3 font-ui text-sm text-text-primary rf-focus-ring sm:rounded-pill"
          />

          {noticeBlock && <div className="mt-3">{noticeBlock}</div>}

          <p role="status" className="sr-only">
            {searching
              ? `Searching ${label}…`
              : results
                ? `${results.length} ${results.length === 1 ? 'result' : 'results'} on ${label}.`
                : ''}
          </p>

          {searchError && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <p
                role="alert"
                className={`font-ui text-sm ${
                  searchErrorCode === PROVIDER_QUOTA_CODE
                    ? 'text-state-caution'
                    : 'text-state-danger'
                }`}
              >
                {searchError}
              </p>
              {/* A spent quota says to wait; retrying now repeats the 429 (RF-219). */}
              {searchErrorCode !== PROVIDER_QUOTA_CODE &&
                results === null &&
                query.trim() !== '' && (
                  <button
                    type="button"
                    onClick={() => setSearchRetryKey((key) => key + 1)}
                    className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring"
                  >
                    Try again
                  </button>
                )}
            </div>
          )}

          {/* With the tray up the failure shows inside it, above Start class, the retry.
              With no results the tray is gone, so the line carries its own retry
              (RF-249 line 34). */}
          {startError && !(results && results.length > 0) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <p role="alert" className="font-ui text-sm text-state-danger">
                {startError}
              </p>
              {selectedTracks.length > 0 && (
                <button
                  type="button"
                  onClick={(event) => {
                    // The tap clears the failure, which removes this button while the start
                    // runs, so a keyboard or switch user's focus moves to the searchbox above
                    // on purpose, not to the page, as Search again does (RF-249 line 72). A
                    // touch tap that never focused the button leaves focus alone.
                    if (document.activeElement === event.currentTarget) {
                      catalogSearchInput.current?.focus();
                    }
                    void startClass();
                  }}
                  className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring"
                >
                  Start class again
                </button>
              )}
            </div>
          )}

          {searching && results === null && query.trim() !== '' ? (
            <p className="mt-3 font-ui text-sm text-text-tertiary">Searching {label}…</p>
          ) : results && results.length === 0 ? (
            <p className="mt-3 font-ui text-sm font-semibold text-text-primary">No matches yet.</p>
          ) : results && results.length > 0 ? (
            <div className="mt-3">
              {selectedTracks.length > 0 && (
                <label className="mb-3 block font-ui text-xs font-semibold text-text-secondary">
                  Class name
                  <input
                    type="text"
                    value={classTitle}
                    onChange={(event) => setClassTitle(event.target.value)}
                    className="mt-1 min-h-11 w-full rounded-control border border-interactive/30 bg-bg-base px-3 font-ui text-sm text-text-primary rf-focus-ring sm:max-w-sm sm:rounded-pill"
                  />
                </label>
              )}
              <SourceList
                tracks={results}
                ariaLabel={`${label} catalog results`}
                action={{
                  kind: 'selection',
                  selectedKeys,
                  selectedTracks,
                  onToggle: toggleTrack,
                  tray: {
                    title: classTitle,
                    template,
                    templateControl: (
                      <div
                        role="group"
                        aria-label="New class template"
                        className="flex min-w-0 gap-1"
                      >
                        {CREATE_TEMPLATE_OPTIONS.map(({ value, label: optionLabel }) =>
                          value ? (
                            <button
                              key={value}
                              type="button"
                              aria-pressed={template === value}
                              onClick={() => setTemplate(value)}
                              className={`min-h-11 rounded-control border px-2 font-ui text-xs rf-focus-ring ${
                                template === value
                                  ? 'border-interactive bg-interactive/15 text-text-primary'
                                  : 'border-border-subtle text-text-secondary'
                              }`}
                            >
                              {optionLabel}
                            </button>
                          ) : null,
                        )}
                      </div>
                    ),
                    primaryLabel: 'Start class',
                    primaryBusyLabel: 'Starting…',
                    primaryBusy: creating,
                    onPrimary: () => void startClass(),
                    error: startError,
                  },
                }}
              />
            </div>
          ) : null}
        </section>
      )}
      {songPickCreateOpen && songPicks.tracks.length > 0 && (
        <Suspense fallback={null}>
          <SongPickCreateDialog
            count={songPicks.tracks.length}
            defaultTitle={`${label} likes`}
            onClose={() => {
              songPickCreateSession.current += 1;
              setSongPickCreateOpen(false);
            }}
            onCreate={(title, chosenTemplate) => {
              const session = songPickCreateSession.current;
              return onCreateClass(
                // The class follows the list order the instructor sees.
                orderPicks(
                  songPicks.tracks,
                  orderLibrary(likedTracks ?? [], sort, (row) => row.title),
                ),
                title,
                chosenTemplate,
                true,
                () => songPickCreateSession.current === session,
              );
            }}
          />
        </Suspense>
      )}
    </section>
  );
}

function ShelfFailureNotice({
  label,
  error,
  fallback,
  onRetry,
}: {
  label: string;
  error: ShelfFailure;
  fallback: string;
  onRetry: () => void;
}) {
  const allowlist = error.code === SPOTIFY_ALLOWLIST_CODE;
  const quota = error.code === PROVIDER_QUOTA_CODE;
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-control border border-state-caution/35 bg-state-caution/10 p-3 font-ui text-sm"
    >
      <ConnectionStateMark
        kind="expired"
        label={allowlist ? 'Not allowlisted' : quota ? 'Limit reached' : fallback}
        className="text-xs"
      />
      {libraryFailureExplainsItself(error.code) && (
        <p className="text-text-secondary">{error.message}</p>
      )}
      <button
        type="button"
        onClick={onRetry}
        className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive hover:bg-interactive/10 rf-focus-ring"
      >
        Retry {label} library
      </button>
    </div>
  );
}

function PlaylistShelf({
  label,
  loading,
  error,
  connected,
  statusMark,
  onRetry,
  rows,
  filtered,
  onOpen,
}: {
  label: string;
  loading: boolean;
  error: ShelfFailure | null;
  connected: boolean;
  statusMark: { kind: ConnectionMarkKind; label: string } | null;
  onRetry: () => void;
  rows: ProviderPlaylistSummary[];
  filtered: boolean;
  onOpen: (playlistId: string) => void;
}) {
  if (!connected) {
    if (!statusMark) return null;
    return (
      <ConnectionStateMark
        kind={statusMark.kind}
        label={statusMark.label}
        className="font-ui text-sm"
      />
    );
  }
  if (loading && rows.length === 0) {
    return (
      <p role="status" className="font-ui text-sm text-text-tertiary">
        Loading playlists…
      </p>
    );
  }
  if (error) {
    return (
      <ShelfFailureNotice
        label={label}
        error={error}
        fallback="Playlists unavailable"
        onRetry={onRetry}
      />
    );
  }
  if (rows.length === 0) {
    return (
      <p role="status" className="font-ui text-sm text-text-secondary">
        {filtered ? 'No matches.' : 'No saved playlists'}
      </p>
    );
  }
  return (
    <ul aria-label={`${label} playlists`} className="flex flex-col gap-1">
      {rows.map((playlist) => {
        const meta = playlistMetaLine(playlist.ownerName, playlist.trackCount, label);
        return (
          <li
            key={playlist.playlistId}
            data-build-class-slot="playlist"
            className="flex items-center"
          >
            {/* Build a class (pull request C) mounts as the next sibling of this row. */}
            {/* RF-270: the name carries the whole visible text (title, then the owner and
                track count) after the verb, so a voice-control user can say what they see. */}
            <button
              type="button"
              aria-label={`Open ${playlist.name}, ${meta}`}
              onClick={() => onOpen(playlist.playlistId)}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-control px-1 text-left rf-focus-ring"
            >
              {playlist.coverImageUrl ? (
                <img
                  src={playlist.coverImageUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="h-11 w-11 max-h-11 max-w-11 shrink-0 rounded-card object-cover"
                />
              ) : (
                <TrackArt
                  url={null}
                  identity={playlist.name}
                  size={44}
                  className="max-h-11 max-w-11"
                />
              )}
              <span className="min-w-0">
                <span className="block truncate font-ui text-sm font-semibold text-text-primary">
                  {playlist.name}
                </span>
                <span className="block truncate font-ui text-xs text-text-secondary">{meta}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function SongShelf({
  label,
  loading,
  error,
  connected,
  statusMark,
  onRetry,
  rows,
  filtered,
  searching = false,
  note = null,
  noteAction = null,
  loadMore = null,
  picks,
  preview = null,
}: {
  label: string;
  loading: boolean;
  error: ShelfFailure | null;
  connected: boolean;
  statusMark: { kind: ConnectionMarkKind; label: string } | null;
  onRetry: () => void;
  rows: TrackSearchResult[];
  filtered: boolean;
  /** A library search is in flight, so "No matches." would be premature. */
  searching?: boolean;
  /** What a search covered, or that it is still loading (RF-132). */
  note?: string | null;
  /** A retry beside the note when a server-side library search failed (RF-264). */
  noteAction?: {
    label: string;
    onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  } | null;
  /** The next page of liked songs, when the provider has more (RF-132). */
  loadMore?: {
    label: string;
    loading: boolean;
    error: string | null;
    onLoadMore: () => void;
  } | null;
  /** Pick mode (RF-151): the selection for this provider account. */
  picks: {
    selectedKeys: ReadonlySet<string>;
    count: number;
    cap: number;
    full: boolean;
    onToggle: (track: TrackSearchResult) => void;
    onClear: () => void;
    onCreate: () => void;
  };
  /** The ▶ artwork preview (RF-172): the open row, its toggle, and its player. */
  preview?: {
    key: string | null;
    onPreview: (track: TrackSearchResult) => void;
    onClose: () => void;
    render: (track: TrackSearchResult) => ReactNode;
  } | null;
}) {
  // A preview whose row leaves the list (a search hides it) closes, so the row
  // coming back never restarts the song without a tap.
  const openPreview = preview?.key ?? null;
  const openRowShown = openPreview != null && rows.some((row) => songPickKey(row) === openPreview);
  const closePreview = preview?.onClose;
  useEffect(() => {
    if (openPreview != null && !openRowShown) closePreview?.();
  }, [openPreview, openRowShown, closePreview]);
  // The bar outlives an empty search so the selection stays reachable.
  const bar =
    rows.length > 0 || picks.count > 0 ? (
      <Suspense fallback={null}>
        <SongPickBar
          count={picks.count}
          cap={picks.cap}
          onClear={picks.onClear}
          onCreate={picks.onCreate}
        />
      </Suspense>
    ) : null;
  const footer =
    note || loadMore ? (
      <div className="flex flex-col items-start gap-2">
        {note && (
          <p role="status" className="font-ui text-xs text-text-secondary">
            {note}
          </p>
        )}
        {note && noteAction && (
          <button
            type="button"
            onClick={noteAction.onClick}
            className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring"
          >
            {noteAction.label}
          </button>
        )}
        {loadMore?.error && (
          <p role="alert" className="font-ui text-xs text-state-danger">
            Couldn’t load more songs: {loadMore.error}
          </p>
        )}
        {loadMore && (
          <button
            type="button"
            onClick={loadMore.onLoadMore}
            disabled={loadMore.loading}
            aria-busy={loadMore.loading}
            className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring disabled:opacity-50"
          >
            {loadMore.loading ? 'Loading more songs…' : loadMore.label}
          </button>
        )}
      </div>
    ) : null;
  if (!connected) {
    if (!statusMark) return null;
    return (
      <ConnectionStateMark
        kind={statusMark.kind}
        label={statusMark.label}
        className="font-ui text-sm"
      />
    );
  }
  if (loading && rows.length === 0) {
    return (
      <p role="status" className="font-ui text-sm text-text-tertiary">
        Loading songs…
      </p>
    );
  }
  if (error) {
    return (
      <ShelfFailureNotice
        label={label}
        error={error}
        fallback="Likes unavailable"
        onRetry={onRetry}
      />
    );
  }
  if (rows.length === 0) {
    if (searching)
      return (
        <div className="flex flex-col gap-2">
          {footer}
          {bar}
        </div>
      );
    return (
      <div className="flex flex-col gap-2">
        <p role="status" className="font-ui text-sm text-text-secondary">
          {filtered
            ? 'No matches.'
            : // An empty first page with more behind it is not an empty library (RF-249).
              loadMore
              ? 'No liked songs loaded yet'
              : 'No liked songs'}
        </p>
        {footer}
        {bar}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Suspense fallback={null}>
        <SongPickList
          rows={rows}
          selectedKeys={picks.selectedKeys}
          full={picks.full}
          onToggle={picks.onToggle}
          previewKey={preview?.key ?? null}
          onPreview={preview?.onPreview}
          renderPreview={preview?.render}
        />
      </Suspense>
      {footer}
      {bar}
    </div>
  );
}

function normalizeOptional(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function AccountWorkspace({
  profileName,
  connectionRevision,
  onProfileUpdated,
  onOpenConnections,
}: {
  profileName: string;
  connectionRevision: number;
  onProfileUpdated: (user: User) => void;
  onOpenConnections: () => void;
}) {
  const [profile, setProfile] = useState<User | null>(null);
  const [displayName, setDisplayName] = useState(profileName);
  const [imageUrl, setImageUrl] = useState('');
  const [connections, setConnections] = useState<MusicConnectionView[] | null>(null);
  const [profileStatus, setProfileStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [connectionsStatus, setConnectionsStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [profileAttempt, setProfileAttempt] = useState(0);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
  const [connectionsLoadError, setConnectionsLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveErrorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    setProfileStatus('loading');
    setProfileLoadError(null);
    void getMe()
      .then((user) => {
        if (!alive) return;
        setProfile(user);
        setDisplayName(user.displayName ?? '');
        setImageUrl(user.imageUrl ?? '');
        setProfileStatus('ready');
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setProfileLoadError(errMessage(e));
        setProfileStatus('error');
      });
    return () => {
      alive = false;
    };
  }, [profileAttempt]);

  useEffect(() => {
    let alive = true;
    setConnectionsStatus('loading');
    setConnectionsLoadError(null);
    void listConnections()
      .then((rows) => {
        if (!alive) return;
        setConnections(rows);
        setConnectionsStatus('ready');
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setConnectionsLoadError(errMessage(e));
        setConnectionsStatus('error');
      });
    return () => {
      alive = false;
    };
  }, [connectionAttempt, connectionRevision]);

  useEffect(() => {
    if (saveError) saveErrorRef.current?.focus();
  }, [saveError]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const updated = await updateMe({
        displayName: normalizeOptional(displayName),
        imageUrl: normalizeOptional(imageUrl),
      });
      setProfile(updated);
      setDisplayName(updated.displayName ?? '');
      setImageUrl(updated.imageUrl ?? '');
      setNotice('Profile updated.');
      onProfileUpdated(updated);
    } catch (err) {
      setSaveError(errMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const profileTrusted = profile !== null;
  const accountName = profile ? (profile.displayName ?? profile.email) : profileName;
  const connectionFreshness =
    connectionsStatus === 'ready'
      ? 'verified'
      : connectionsStatus === 'loading'
        ? 'checking'
        : 'unverified';

  return (
    <section className="grid w-full min-w-0 gap-5 xl:grid-cols-[220px_minmax(0,1fr)] xl:items-start">
      <aside className="min-w-0 border-b border-border-subtle pb-4 xl:sticky xl:top-6 xl:border-r xl:border-b-0 xl:pr-4 xl:pb-0">
        <p className="rf-eyebrow">Account</p>
        <nav
          aria-label="Account sections"
          className="mt-3 flex max-w-full gap-2 overflow-x-auto xl:flex-col xl:overflow-visible"
        >
          {['Profile', 'Music connections', 'Security'].map((item) => (
            <a
              key={item}
              href={`#account-${item.toLowerCase().replace(/\s+/g, '-')}`}
              className="flex min-h-11 min-w-0 shrink-0 items-center rounded-control px-3 font-ui text-sm text-text-secondary hover:bg-bg-raised hover:text-text-primary xl:w-full"
            >
              {item}
            </a>
          ))}
        </nav>
      </aside>

      <div className="w-full min-w-0 overflow-hidden rounded-panel border border-border-subtle bg-bg-raised">
        <header className="border-b border-border-subtle p-5 sm:p-6">
          <p className="rf-eyebrow">Your account</p>
          <div className="mt-3 flex min-w-0 flex-wrap items-end justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div
                aria-hidden="true"
                className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border-subtle bg-bg-base font-display text-xl font-semibold text-text-primary"
              >
                {profile?.imageUrl ? (
                  <img
                    src={profile.imageUrl}
                    alt=""
                    className="h-full w-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  initialOf(accountName)
                )}
              </div>
              <div className="min-w-0">
                <h2 className="break-words font-display text-3xl font-semibold text-text-primary">
                  {accountName}
                </h2>
                {profileStatus === 'loading' ? (
                  <LoadingSkeleton label="Loading profile" shape="line" className="mt-2" />
                ) : (
                  profile?.email !== accountName && (
                    <p className="mt-1 break-all font-ui text-xs text-text-tertiary">
                      {profile?.email ?? 'Profile details unavailable'}
                    </p>
                  )
                )}
              </div>
            </div>
            {/* This measures whether the profile payload loaded — nothing here
                verifies an identity or an email address (P1-05). A loaded profile
                needs no mark; only a failed read does. */}
            {profileStatus === 'error' && (
              <StatusLabel kind="unavailable" label="Profile unavailable" />
            )}
          </div>
        </header>

        {(profileStatus === 'error' || connectionsStatus === 'error') && (
          <div className="border-b border-border-subtle p-4 sm:p-5">
            <RecoveryState
              kind="unavailable"
              compact
              role="alert"
              title="Some account status is unavailable"
              event={
                profileStatus === 'error' && connectionsStatus === 'error'
                  ? `Ritmo could not read profile or music-connection status. Reference ${errorReference('ACC', profileLoadError ?? connectionsLoadError)}.`
                  : profileStatus === 'error'
                    ? `Ritmo could not read the profile. Reference ${errorReference('ACC', profileLoadError)}.`
                    : `Ritmo could not read music connections. Reference ${errorReference('CONN', connectionsLoadError)}.`
              }
              safety="No profile or provider setting changed. Loaded sections remain usable; edits are paused and provider capabilities are marked unverified."
              primaryAction={
                <button
                  type="button"
                  onClick={() => {
                    if (profileStatus === 'error') setProfileAttempt((attempt) => attempt + 1);
                    if (connectionsStatus === 'error')
                      setConnectionAttempt((attempt) => attempt + 1);
                  }}
                  className="min-h-11 rounded-control rf-btn-primary px-4 font-ui text-sm font-semibold text-text-on-accent sm:rounded-pill"
                >
                  Check status again
                </button>
              }
              secondaryAction={
                <button
                  type="button"
                  onClick={onOpenConnections}
                  className="min-h-11 rounded-control border border-interactive/35 px-4 font-ui text-sm font-semibold text-interactive sm:rounded-pill"
                >
                  Review music connections
                </button>
              }
            />
          </div>
        )}

        <section
          id="account-profile"
          aria-labelledby="account-profile-heading"
          className="rf-anchor-offset min-w-0 border-b border-border-subtle p-5 sm:p-6"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-ui text-xs uppercase tracking-wide text-text-tertiary">Profile</p>
              <h3
                id="account-profile-heading"
                className="mt-2 font-display text-xl font-semibold text-text-primary"
              >
                Identity
              </h3>
            </div>
            {profileStatus === 'error' && (
              <StatusLabel kind="disabled" label="Edits paused until the profile loads" />
            )}
          </div>
          {notice && (
            <p className="mt-3 font-ui text-sm text-state-positive" role="status">
              {notice}
            </p>
          )}
          {saveError && (
            <div
              ref={saveErrorRef}
              tabIndex={-1}
              className="mt-3 rounded-control border border-state-danger/30 bg-state-danger/5 p-3 font-ui text-sm text-state-danger outline-none"
              role="alert"
            >
              <strong className="block text-text-primary">Profile was not changed</strong>
              <span>{saveError}</span>
              <span className="mt-1 block text-xs text-text-secondary">
                Your entered values are still in the form.
              </span>
            </div>
          )}

          <form className="mt-5 flex min-w-0 flex-col gap-4" onSubmit={submit} aria-busy={saving}>
            <div className="grid min-w-0 gap-4 lg:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1.5 font-ui text-sm text-text-secondary">
                Display name
                <input
                  className="min-h-11 w-full min-w-0 rounded-control border border-border-subtle bg-bg-base px-3 text-text-primary outline-none focus:border-interactive"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Instructor name"
                  maxLength={200}
                  autoComplete="name"
                  disabled={!profileTrusted}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1.5 font-ui text-sm text-text-secondary">
                Profile image URL
                <input
                  className="min-h-11 w-full min-w-0 rounded-control border border-border-subtle bg-bg-base px-3 text-text-primary outline-none focus:border-interactive"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://..."
                  inputMode="url"
                  disabled={!profileTrusted}
                />
              </label>
            </div>
            <div className="flex justify-end border-t border-border-subtle pt-4">
              <button
                type="submit"
                disabled={saving || !profileTrusted}
                className="min-h-11 rounded-control rf-btn-primary px-4 font-ui text-sm font-semibold text-text-on-accent disabled:opacity-50 sm:rounded-pill"
              >
                {saving ? 'Saving…' : 'Save profile'}
              </button>
            </div>
          </form>
        </section>

        <section
          id="account-music-connections"
          aria-labelledby="account-music-connections-heading"
          className="rf-anchor-offset min-w-0 border-b border-border-subtle p-5 sm:p-6"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                Music connections
              </p>
              <h3
                id="account-music-connections-heading"
                className="mt-2 font-display text-xl font-semibold text-text-primary"
              >
                Provider accounts
              </h3>
              <p className="mt-1 font-ui text-xs leading-5 text-text-tertiary">
                See which services you can search, play music from, or use to open your library.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenConnections}
              className="min-h-11 rounded-control border border-interactive/35 px-4 font-ui text-sm font-semibold text-interactive hover:bg-interactive/10 sm:rounded-pill"
            >
              Manage connections
            </button>
          </div>
          <div className="mt-4 grid gap-2">
            {PROVIDER_ORDER.map((provider) => {
              const connection = connections?.find((row) => row.provider === provider);
              const truth = providerCapabilityTruth(
                provider,
                connection,
                Date.now(),
                connectionFreshness,
              );
              const statusMark = accountConnectionMark(
                connectionsStatus,
                truth.connectionState,
                Boolean(connection),
              );
              return (
                <article
                  key={provider}
                  className="rounded-card border border-border-subtle bg-bg-base p-4"
                >
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-ui text-sm font-semibold text-text-primary">
                        {providerLabel(provider)}
                      </p>
                      {connectionsStatus === 'error' && (
                        <p className="mt-1 font-ui text-xs text-text-tertiary">
                          Current account authorization could not be verified.
                        </p>
                      )}
                    </div>
                    <ConnectionStateMark
                      kind={statusMark.kind}
                      label={statusMark.label}
                      className="shrink-0 font-ui text-xs"
                    />
                  </div>
                  <ProviderCapabilityLedger provider={provider} truth={truth} className="mt-3" />
                </article>
              );
            })}
          </div>
        </section>

        <section
          id="account-security"
          aria-labelledby="account-security-heading"
          className="rf-anchor-offset p-5 sm:p-6"
        >
          <h3
            id="account-security-heading"
            className="font-display text-xl font-semibold text-text-primary"
          >
            Security
          </h3>
          <p className="mt-2 font-ui text-sm leading-6 text-text-secondary">
            Email, password, and social sign-in remain with the active sign-in provider. Sign in
            with Apple is separate from an Apple Music connection.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <a
              href="/privacy"
              className="inline-flex min-h-11 items-center rounded-control border border-interactive/35 px-4 font-ui text-sm font-semibold text-interactive hover:bg-interactive/10 rf-focus-ring sm:rounded-pill"
            >
              Privacy and data notice
            </a>
            <button
              type="button"
              className="min-h-11 rounded-control border border-border-subtle px-4 font-ui text-sm text-text-secondary transition-colors hover:text-text-primary rf-focus-ring sm:rounded-pill"
              onClick={() => void signOutByUser()}
            >
              Sign out
            </button>
          </div>
        </section>
      </div>
    </section>
  );
}

export function ProviderShelfCard({
  provider,
  connection,
  connectionStatus,
  playlists,
  loadingPlaylists,
  playlistError,
  onBrowse,
  likes,
  loadingLikes,
  likesError,
  onBrowseLikes,
  onManageConnections,
}: {
  provider: (typeof PROVIDER_ORDER)[number];
  connection: MusicConnectionView | undefined;
  connectionStatus: 'loading' | 'ready' | 'error';
  playlists: ProviderPlaylistSummary[] | null;
  loadingPlaylists: boolean;
  playlistError: string | null;
  onBrowse?: () => void;
  likes: TrackSearchResult[] | null;
  loadingLikes: boolean;
  likesError: string | null;
  onBrowseLikes?: () => void;
  onManageConnections: () => void;
}) {
  const label = providerLabel(provider);
  const canBrowseSavedPlaylists = providerCapabilities[provider].savedPlaylists;
  const canUseLikes = providerCapabilities[provider].userLikes;
  const truth = providerCapabilityTruth(
    provider,
    connection,
    Date.now(),
    connectionStatus === 'ready' ? 'verified' : 'unverified',
  );
  const connectionState = truth.connectionState;

  let likesSummary = 'Liked-track browsing is coming soon for this provider.';
  if (canUseLikes && truth.library.state === 'unverified') {
    likesSummary = connection
      ? 'Showing last-known liked-track access; connection is unverified.'
      : 'Liked-track access is unavailable until connection status returns.';
  } else if (canUseLikes && connectionState === 'connected') {
    if (loadingLikes) {
      likesSummary = 'Loading your liked tracks…';
    } else if (likesError) {
      likesSummary = `Couldn’t load likes right now: ${likesError}`;
    } else if (likes && likes.length > 0) {
      const names = likes
        .slice(0, 2)
        .map((row) => row.title)
        .join(' • ');
      const extra = likes.length > 2 ? ` (+${likes.length - 2} more)` : '';
      likesSummary = `${likes.length} liked tracks: ${names}${extra}`;
    } else {
      likesSummary = 'No liked tracks yet on this account.';
    }
  } else if (canUseLikes && connectionState !== 'connected') {
    likesSummary = 'Connect this provider to browse liked tracks.';
  }

  let playlistSummary = 'Saved-playlist browsing is coming soon for this provider.';
  if (canBrowseSavedPlaylists && truth.library.state === 'unverified') {
    playlistSummary = connection
      ? 'Showing last-known playlist access; connection is unverified.'
      : 'Playlist access is unavailable until connection status returns.';
  } else if (canBrowseSavedPlaylists && connectionState === 'connected') {
    if (loadingPlaylists) {
      playlistSummary = 'Loading your saved playlists…';
    } else if (playlistError) {
      playlistSummary = `Couldn’t load playlists right now: ${playlistError}`;
    } else if (playlists && playlists.length > 0) {
      const names = playlists
        .slice(0, 2)
        .map((row) => row.name)
        .join(' • ');
      const extra = playlists.length > 2 ? ` (+${playlists.length - 2} more)` : '';
      playlistSummary = `${playlists.length} saved playlists: ${names}${extra}`;
    } else {
      playlistSummary = 'No saved playlists yet on this account.';
    }
  } else if (canBrowseSavedPlaylists && connectionState !== 'connected') {
    playlistSummary = 'Connect this provider to browse saved playlists.';
  }

  const connected = connectionState === 'connected';
  const statusLabel =
    connectionStatus === 'error'
      ? 'Last known'
      : connected
        ? 'Connected'
        : connectionState === 'expired'
          ? 'Session expired'
          : connectionStatus === 'loading'
            ? 'Checking'
            : 'Catalog only';
  return (
    <article className="min-w-0 rounded-card border border-interactive/10 bg-bg-base p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="font-ui text-sm font-semibold text-text-primary">{label}</h4>
          <p className="mt-1 font-ui text-xs leading-5 text-text-tertiary">
            {connectionStatus === 'error'
              ? 'Connection status could not be refreshed.'
              : connectionStatus === 'loading'
                ? 'Checking library and playback authorization.'
                : connected
                  ? 'Your provider library is in reach.'
                  : 'Catalog browsing stays available without a linked account.'}
          </p>
        </div>
        <span className="shrink-0 rounded-pill bg-bg-raised px-2 py-1 font-data text-[10px] uppercase tracking-wide text-text-secondary">
          {statusLabel}
        </span>
      </div>
      <ProviderCapabilityLedger provider={provider} truth={truth} className="mt-4 border-y py-3" />
      <div className="mt-4 grid min-w-0 gap-2">
        {onBrowseLikes ? (
          <button
            type="button"
            onClick={onBrowseLikes}
            className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-control bg-bg-raised px-3 py-2 text-left font-ui text-sm font-semibold text-interactive hover:bg-interactive/10"
          >
            <span>Browse liked tracks</span>
            <span className="shrink-0 font-data text-xs text-text-tertiary">
              {likes?.length ?? 0}
            </span>
          </button>
        ) : (
          <span className="min-w-0 rounded-control bg-bg-raised px-3 py-2 font-ui text-xs text-text-tertiary">
            {likesSummary}
          </span>
        )}
        {onBrowse ? (
          <button
            type="button"
            onClick={onBrowse}
            className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-control bg-bg-raised px-3 py-2 text-left font-ui text-sm font-semibold text-interactive hover:bg-interactive/10"
          >
            <span>Browse saved playlists</span>
            <span className="shrink-0 font-data text-xs text-text-tertiary">
              {playlists?.length ?? 0}
            </span>
          </button>
        ) : (
          <span className="min-w-0 rounded-control bg-bg-raised px-3 py-2 font-ui text-xs text-text-tertiary">
            {playlistSummary}
          </span>
        )}
        {!connected && connectionStatus !== 'error' && (
          <button
            type="button"
            onClick={onManageConnections}
            className="min-h-11 rounded-control sm:rounded-pill bg-interactive px-3 font-ui text-sm font-semibold text-text-on-accent"
          >
            Connect {label}
          </button>
        )}
      </div>
    </article>
  );
}

function MusicCarryPath({ source, destination }: { source: string; destination: string }) {
  return (
    <div
      className="mb-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-control border border-interactive/20 bg-interactive/5 px-3 py-2 font-ui text-xs"
      aria-label={`From ${source} to ${destination}`}
    >
      <span className="min-w-0">
        <span className="block text-[10px] uppercase tracking-wide text-text-tertiary">From</span>
        <strong className="block truncate font-semibold text-text-primary">{source}</strong>
      </span>
      <span aria-hidden className="text-interactive">
        →
      </span>
      <span className="min-w-0 text-right">
        <span className="block text-[10px] uppercase tracking-wide text-text-tertiary">To</span>
        <strong className="block truncate font-semibold text-text-primary">{destination}</strong>
      </span>
    </div>
  );
}

/**
 * " · N tracks", or nothing at all when the provider never told us. Apple Music's
 * library-playlist attributes carry no count, so a `0` fallback made all 70 saved
 * playlists claim "0 tracks" directly above their real tracks (P1-05: never assert
 * what the system has not verified).
 */
function playlistCountLabel(trackCount: number | null): string {
  if (trackCount == null) return '';
  return ` · ${trackCount} ${trackCount === 1 ? 'track' : 'tracks'}`;
}

/**
 * Browse a provider's saved playlists and create a new class from one. Browse-first:
 * open a playlist to inspect its tracks, then "Start class" imports the whole
 * playlist and opens it in the builder. The discipline template picker is shared
 * across the dialog so the choice carries into whichever playlist is started.
 */
function PlaylistBrowserDialog({
  provider,
  playlists,
  initialPlaylistId = null,
  onClose,
  onCreateClass,
  onOpenConnections,
}: {
  provider: Provider;
  playlists: ProviderPlaylistSummary[];
  /** Open this playlist's tracks immediately. The library row already listed it. */
  initialPlaylistId?: string | null;
  onClose: () => void;
  onCreateClass: (
    provider: Provider,
    playlistId: string,
    playlistName: string,
    template: ClassTemplate,
    tracks: TrackSearchResult[],
    /** False once this dialog has closed (RF-111). */
    dialogOpen: () => boolean,
    /** Which of its recording's rows in the playlist each track is, from 1. */
    repeats: readonly number[],
  ) => Promise<void>;
  /** Reconnect path for a playlist that needs the account reconnected (RF-74). */
  onOpenConnections?: () => void;
}) {
  const [template, setTemplate] = useState<ClassTemplate>('cycle');
  const [selectedPlaylist, setSelectedPlaylist] = useState<ProviderPlaylistSummary | null>(null);
  const [tracks, setTracks] = useState<TrackSearchResult[] | null>(null);
  const [loadingTracks, setLoadingTracks] = useState(false);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const submitting = useRef(false);
  const [rowError, setRowError] = useState<string | null>(null);
  /** API code of a failed playlist open; decides whether Try again can help (RF-74). */
  const [openErrorCode, setOpenErrorCode] = useState<string | undefined>();
  const [picking, setPicking] = useState(false);
  // Occurrence ids are positions in the tracks loaded for this playlist.
  const [pickedIds, setPickedIds] = useState<string[]>();
  const label = providerLabel(provider);
  // RF-111: bumped when the dialog unmounts (Close, Escape, backdrop), so a class
  // still being created knows the instructor walked away from it.
  const dialogSession = useRef(0);
  useEffect(() => {
    const session = dialogSession;
    return () => {
      session.current += 1;
    };
  }, []);

  // RF-111: only the newest open may write. Back and a later open bump this, so a
  // slow reply for a playlist no longer shown cannot fill another playlist's songs.
  const playlistRequest = useRef(0);
  const openPlaylist = useCallback(
    async (playlist: ProviderPlaylistSummary) => {
      const request = ++playlistRequest.current;
      setSelectedPlaylist(playlist);
      setTracks(null);
      setPickedIds(undefined);
      setLoadingTracks(true);
      setRowError(null);
      setOpenErrorCode(undefined);
      try {
        const rows = await listPlaylistTracks(provider, playlist.playlistId);
        if (request === playlistRequest.current) setTracks(rows);
      } catch (e) {
        if (request !== playlistRequest.current) return;
        setRowError(errMessage(e));
        setOpenErrorCode(e instanceof ApiError ? e.code : undefined);
      } finally {
        if (request === playlistRequest.current) setLoadingTracks(false);
      }
    },
    [provider],
  );

  const openedInitial = useRef(false);
  useEffect(() => {
    if (openedInitial.current || !initialPlaylistId) return;
    const playlist = playlists.find((row) => row.playlistId === initialPlaylistId);
    if (!playlist) return;
    openedInitial.current = true;
    void openPlaylist(playlist);
  }, [initialPlaylistId, openPlaylist, playlists]);

  const submitTracks = async (
    playlist: ProviderPlaylistSummary,
    chosen: TrackSearchResult[],
    ids?: string[],
  ) => {
    if (submitting.current) return;
    submitting.current = true;
    setCreatingId(playlist.playlistId);
    setPickedIds(ids);
    setPicking(false);
    setRowError(null);
    try {
      const session = dialogSession.current;
      const repeats = playlistRepeats(tracks ?? []);
      await onCreateClass(
        provider,
        playlist.playlistId,
        playlist.name,
        template,
        chosen,
        () => dialogSession.current === session,
        ids ? ids.map((id) => repeats[Number(id)]!) : repeats,
      );
    } catch (e) {
      setRowError(errMessage(e));
      setCreatingId(null);
    } finally {
      submitting.current = false;
    }
  };

  // A failed open leaves no tracks; classify it so Try again shows only where it can help.
  const openFailureKind =
    rowError && selectedPlaylist && tracks == null && !loadingTracks
      ? classifyPlaylistDrillInError(rowError, openErrorCode)
      : null;

  const handleCreate = async (playlist: ProviderPlaylistSummary) => {
    if (!tracks?.length) {
      setRowError('No tracks found in this playlist. Choose another playlist to start a class.');
      return;
    }
    if (tracks.length > PLAYLIST_SONG_BLOCK_CAP) {
      setPicking(true);
      return;
    }
    await submitTracks(playlist, tracks);
  };

  if (picking && selectedPlaylist && tracks && tracks.length > PLAYLIST_SONG_BLOCK_CAP) {
    return (
      <PlaylistSongPicker
        mode="create"
        initialSelectedIds={pickedIds}
        items={tracks.map((track, index) => ({
          id: String(index),
          position: index + 1,
          title: track.title,
          artist: track.artist,
          durationMs: track.durationMs,
        }))}
        onCancel={() => {
          setPicking(false);
          setPickedIds(undefined);
        }}
        onConfirm={(ids) => {
          const chosen = ids
            .map((id) => tracks[Number(id)])
            .filter((track): track is TrackSearchResult => track != null);
          void submitTracks(selectedPlaylist, chosen, ids);
        }}
      />
    );
  }

  return (
    <Dialog
      label={`Browse ${label} playlists`}
      onClose={onClose}
      panelClassName="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-card bg-bg-raised p-6 shadow-overlay"
    >
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <p className="font-ui text-xs uppercase tracking-wide text-text-tertiary">Playlists</p>
          <h2 className="mt-1 font-display text-xl font-semibold text-text-primary">
            {selectedPlaylist ? selectedPlaylist.name : `${label} playlists`}
          </h2>
          {selectedPlaylist && (
            <p className="mt-1 font-ui text-xs text-text-tertiary">
              {selectedPlaylist.ownerName ?? label}
              {playlistCountLabel(selectedPlaylist.trackCount)}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close playlist browser"
          className="min-h-11 shrink-0 rounded-control sm:rounded-pill border border-interactive/30 px-3 font-ui text-xs text-text-secondary hover:text-text-primary"
        >
          Close
        </button>
      </div>

      <MusicCarryPath
        source={selectedPlaylist ? `${label} · ${selectedPlaylist.name}` : `${label} playlists`}
        destination={`New ${formatTemplateLabel(template)} class`}
      />

      {/* Template picker — applies to every "Create class" action in this dialog. */}
      <div className="mb-4">
        <p className="mb-2 font-ui text-xs font-semibold text-text-secondary">New class template</p>
        <div role="group" aria-label="Class template" className="flex gap-1.5">
          {CREATE_TEMPLATE_OPTIONS.map(({ value, label: tLabel }) => {
            if (!value) return null;
            const selected = template === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={selected}
                onClick={() => setTemplate(value)}
                className={`min-h-11 rounded-pill border px-3 font-ui text-xs ${
                  selected
                    ? 'border-interactive bg-interactive/15 text-text-primary'
                    : 'border-interactive/30 text-text-secondary hover:text-text-primary'
                }`}
              >
                {tLabel}
              </button>
            );
          })}
        </div>
      </div>

      {rowError && openFailureKind !== null && openFailureKind !== 'generic' ? (
        <div className="mb-3">
          <PlaylistCautionAlert
            message={rowError}
            onOpenConnections={openFailureKind === 'reauth' ? onOpenConnections : undefined}
          />
        </div>
      ) : rowError ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <p role="alert" className="font-ui text-sm text-state-danger">
            {rowError}
          </p>
          {openFailureKind === 'generic' && selectedPlaylist && (
            <button
              type="button"
              onClick={() => void openPlaylist(selectedPlaylist)}
              className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring"
            >
              Try again
            </button>
          )}
        </div>
      ) : null}

      {selectedPlaylist ? (
        <div className="flex flex-col gap-3">
          <p className="font-ui text-xs text-text-secondary">
            Each song becomes a class block. Choose the type of class you teach.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                playlistRequest.current += 1;
                setSelectedPlaylist(null);
                setTracks(null);
                setLoadingTracks(false);
                setRowError(null);
                setOpenErrorCode(undefined);
                setPicking(false);
                setPickedIds(undefined);
              }}
              className="min-h-11 rounded-control sm:rounded-pill border border-interactive/30 px-3 font-ui text-xs text-text-secondary hover:text-text-primary"
            >
              Back to playlists
            </button>
            <button
              type="button"
              onClick={() => void handleCreate(selectedPlaylist)}
              disabled={!!creatingId || loadingTracks || !tracks?.length}
              aria-label={`Start class from ${selectedPlaylist.name}`}
              className="min-h-11 rounded-control sm:rounded-pill rf-btn-primary px-3 font-ui text-xs font-semibold text-text-on-accent disabled:opacity-50"
            >
              {creatingId === selectedPlaylist.playlistId ? 'Creating...' : 'Start class'}
            </button>
          </div>
          <div className="max-h-[58vh] overflow-y-auto rounded-card border border-interactive/10 bg-bg-base p-2">
            {loadingTracks ? (
              <p className="p-3 font-ui text-sm text-text-tertiary">Loading playlist tracks...</p>
            ) : tracks && tracks.length > 0 ? (
              <ol className="flex flex-col gap-1.5">
                {tracks.map((track, index) => (
                  <li
                    key={`${index}:${track.provider}:${track.providerTrackId}`}
                    className="flex items-center gap-3 rounded-card bg-bg-raised px-2 py-1.5"
                  >
                    <span className="w-5 shrink-0 text-right font-data text-xs text-text-tertiary">
                      {index + 1}
                    </span>
                    <TrackArt
                      url={track.albumArtUrl}
                      identity={`${track.title}:${track.artist}`}
                      size={40}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-ui text-sm font-semibold text-text-primary">
                        {track.title}
                      </p>
                      <p className="truncate font-ui text-xs text-text-secondary">{track.artist}</p>
                    </div>
                    {track.durationMs != null && (
                      <span className="shrink-0 font-data text-xs text-text-tertiary">
                        {formatDuration(track.durationMs)}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            ) : tracks && tracks.length === 0 ? (
              <p className="p-3 font-ui text-sm text-text-tertiary">
                No tracks found in this playlist.
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <ul className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
          {playlists.map((playlist) => (
            <li
              key={playlist.playlistId}
              className="flex items-center gap-3 rounded-card border border-interactive/10 bg-bg-base p-3"
            >
              {playlist.coverImageUrl ? (
                <img
                  src={playlist.coverImageUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="h-11 w-11 shrink-0 rounded-card object-cover"
                />
              ) : (
                <span
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-card bg-bg-raised font-ui text-lg text-text-tertiary"
                  aria-hidden
                >
                  ▤
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-ui text-sm font-semibold text-text-primary">
                  {playlist.name}
                </p>
                <p className="truncate font-ui text-xs text-text-secondary">
                  {playlist.ownerName ?? label}
                  {playlistCountLabel(playlist.trackCount)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void openPlaylist(playlist)}
                aria-label={`Open ${playlist.name}`}
                className="min-h-11 shrink-0 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-xs font-semibold text-text-secondary hover:text-text-primary"
              >
                Open
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/**
 * The class workspace — the center column (header summary + energy ribbon +
 * track list + add-track) and the sticky right-hand inspector (design system
 * 09). Returns a fragment so both land as the two columns of the full-focus
 * builder. Mounted with `key={cls.id}` by the parent, so opening another
 * class remounts it — clearing the track selection without an effect.
 */
function ClassWorkspace({
  userId,
  isAccountCurrent,
  cls,
  tracks,
  payload,
  onError,
  onTrackChanged,
  onPlaylistImportRefresh,
  onChoreographyChanged,
  onRun,
  onClassUpdated,
  onClassDeleted,
  onOpenSongsByMove,
  onOpenConnections,
  connectionRevision,
  onBackToClasses,
  onRetryDetails,
  onCheckClass,
}: {
  userId: string;
  isAccountCurrent: () => boolean;
  cls: ClassWithAccess;
  tracks: ClassTrack[];
  payload: RunPayload | null;
  onError: (msg: string | null) => void;
  /** Refresh after track changes without unmounting the list or inspector. */
  onTrackChanged: (changesAggregates?: boolean) => void;
  onPlaylistImportRefresh: () => void;
  /** Silent refresh after cue/move mutations so inspector focus stays in place. */
  onChoreographyChanged: () => Promise<RunPayload | null | undefined>;
  onRun: () => void;
  onClassUpdated: ApplyClassUpdate;
  onClassDeleted: (classId: string) => void;
  /** Open the Songs-by-Move dialog (the top-bar dialog, reused in the builder). */
  onOpenSongsByMove: () => void;
  /** Open centralized provider recovery without leaving the class builder. */
  onOpenConnections: () => void;
  /** Refresh picker connection truth after the recovery dialog changes it. */
  connectionRevision: number;
  /** Return from the full-focus builder to the Classes library. */
  onBackToClasses: () => void;
  /** Reload the whole class after its details failed to load. */
  onRetryDetails: () => void;
  /** Read the class again in place, keeping the open music picker. */
  onCheckClass: () => Promise<unknown>;
}) {
  // The selected track (by class_track id) drives the inspector.
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [classMusicMode, setClassMusicMode] = useState<'search' | 'playlist'>('search');
  const [classMusicModeKey, setClassMusicModeKey] = useState(0);
  const [assigningPlanBlock, setAssigningPlanBlock] = useState<PlanBlockTarget | null>(null);
  const assigningPlanBlockId = assigningPlanBlock?.id ?? null;
  const [assignStay, setAssignStay] = useState(false);
  const [planLead, setPlanLead] = useState<Pick<PlanGap, 'kind' | 'lead'> | null>(null);
  const [planFailed, setPlanFailed] = useState(false);
  const [planBlocks, setPlanBlocks] = useState<ClassPlanBlock[]>([]);
  const currentAssigningPlanBlock = assigningPlanBlock
    ? (planBlocks.find((block) => block.id === assigningPlanBlock.id) ?? assigningPlanBlock)
    : null;
  const [hasPlanBlocks, setHasPlanBlocks] = useState(cls.scaffoldRecipeId != null);
  // A cue/move marker click also asks the inspector to focus that row. The `nonce`
  // bumps on every marker click so re-clicking the same marker re-flashes.
  const [markerFocus, setMarkerFocus] = useState<{
    classTrackId: string;
    kind: 'cue' | 'move';
    id: string;
    anchorMs: number;
    nonce: number;
  } | null>(null);
  const isOwner = cls.accessLevel === 'owner';
  const canEdit = cls.accessLevel === 'owner' || cls.accessLevel === 'edit';
  const isFree = cls.timelineMode === 'free';
  const showStackAddMusic = canEdit && cls.scaffoldRecipeId == null && !hasPlanBlocks;
  const playlistAppendNote =
    tracks.length > 0
      ? `Adds after your current ${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'}`
      : null;
  const playlistAppendNoteId = `playlist-append-note-${cls.id}`;
  // No music and no teaching plan: Add a playlist is the empty-state call to
  // action. Otherwise it lives in the header, beside the append note.
  const playlistInEmptyState =
    canEdit && tracks.length === 0 && cls.scaffoldRecipeId == null && !hasPlanBlocks;
  const playlistInHeader = canEdit && !playlistInEmptyState;
  const playlistExpanded = sourceOpen && !assigningPlanBlock;
  const classContents = useMemo<ClassContents>(
    () => ({
      trackIds: new Set(tracks.map((track) => track.id)),
      copies: payload ? classCopies(tracks, payload.tracks) : null,
    }),
    [tracks, payload],
  );
  // A song an import couldn't add may have reached the class another way since.
  useEffect(() => {
    if (classContents.copies) settleImports(userId, cls.id, classContents.copies);
  }, [classContents, cls.id, userId]);

  useEffect(() => {
    setHasPlanBlocks(cls.scaffoldRecipeId != null);
  }, [cls.id, cls.scaffoldRecipeId]);

  // Focus return after removing a track: the inspector (holding the focused "Remove
  // track" button) unmounts on removal, so focus would fall to <body> and a keyboard
  // user would lose their place. We move it to the nearest remaining track's row
  // control, or the inspector placeholder when the class is now empty. A layout
  // effect applies it before paint (no flash of lost focus); the removed row is still
  // in the DOM at that point (the reload hasn't landed), so the anchor query resolves.
  const trackListRef = useRef<HTMLDivElement | null>(null);
  const trackSourceRef = useRef<HTMLElement | null>(null);
  const pickerOpener = useRef<Element | null>(null);
  const trackSourceToggleRef = useRef<HTMLButtonElement | null>(null);
  const manualEntryRef = useRef<HTMLDetailsElement | null>(null);
  const inspectorPlaceholderRef = useRef<HTMLDivElement | null>(null);
  const [pendingRowFocus, setPendingRowFocus] = useState<string | 'placeholder' | null>(null);
  useLayoutEffect(() => {
    if (pendingRowFocus === null) return;
    if (pendingRowFocus !== 'placeholder') {
      // Match on dataset rather than a dynamic attribute selector — avoids CSS.escape
      // (absent in jsdom) and any need to escape the id.
      const rows = trackListRef.current?.querySelectorAll<HTMLElement>('[data-track-select-id]');
      const anchor = rows
        ? Array.from(rows).find((el) => el.dataset.trackSelectId === pendingRowFocus)
        : undefined;
      if (anchor) {
        anchor.focus();
        setPendingRowFocus(null);
        return;
      }
      // If we are focusing a specific row and it isn't in the DOM yet, we wait.
      // (e.g., adding a track that hasn't loaded in the payload yet).
      return;
    }
    // No anchor (class now empty, or the degraded lean list has no row control):
    // fall back to the placeholder so focus never lands on <body>.
    inspectorPlaceholderRef.current?.focus();
    setPendingRowFocus(null);
  }, [pendingRowFocus, tracks, payload]);

  /** Compute the focus anchor for a removal, in the order the user sees the list. */
  const focusAnchorAfterRemoving = (classTrackId: string): string | 'placeholder' => {
    const order = payload?.tracks ?? [];
    const removedIndex = order.findIndex((e) => e.classTrackId === classTrackId);
    const remaining = order.filter((e) => e.classTrackId !== classTrackId);
    if (remaining.length === 0) return 'placeholder';
    // Nearest convention: the track that slides into the removed slot, else the new
    // last (the previous track) when the last row was removed.
    const nearest = remaining[removedIndex] ?? remaining[remaining.length - 1];
    return nearest ? nearest.classTrackId : 'placeholder';
  };

  // Toggle the class between back-to-back (sequential) and free placement. The
  // server seeds/repacks offsets; refresh both the class and the run-payload.
  const toggleTimelineMode = async () => {
    try {
      const updated = await updateClass(cls.id, {
        timelineMode: isFree ? 'sequential' : 'free',
      });
      onClassUpdated(cls.id, { timelineMode: updated.timelineMode, updatedAt: updated.updatedAt });
      onTrackChanged(true);
    } catch (e) {
      onError(errMessage(e));
    }
  };

  const selectedTrack = tracks.find((t) => t.id === selectedTrackId) ?? null;
  const selectedEntry = payload?.tracks.find((e) => e.classTrackId === selectedTrackId) ?? null;

  /**
   * Readiness' choreography row is the one gap with no flagged track to jump
   * to, so it hands the instructor the act instead: open the first track and
   * put the caret in its cue box. The nonce re-arms the request when the track
   * is already selected.
   */
  const [cueEntryRequest, setCueEntryRequest] = useState(0);
  const startChoreography = () => {
    const first = payload?.tracks[0]?.classTrackId ?? tracks[0]?.id ?? null;
    if (!first) return;
    setSelectedTrackId(first);
    setCueEntryRequest((request) => request + 1);
  };

  // Select a track from the timeline; a marker click also targets a cue/move row.
  const selectFromTimeline = (
    classTrackId: string,
    marker?: { kind: 'cue' | 'move'; id: string; anchorMs: number },
  ) => {
    setSelectedTrackId(classTrackId);
    if (marker) {
      setMarkerFocus((prev) => ({ classTrackId, ...marker, nonce: (prev?.nonce ?? 0) + 1 }));
    }
  };
  const inspectorFocus =
    markerFocus && selectedTrack && markerFocus.classTrackId === selectedTrack.id
      ? markerFocus
      : null;

  const revealPlanDest = (blockId: string) => {
    document.getElementById(`plan-block-card-${blockId}`)?.scrollIntoView({
      block: 'nearest',
      behavior: 'auto',
    });
  };

  useLayoutEffect(() => {
    if (sourceOpen && assigningPlanBlock) revealPlanDest(assigningPlanBlock.id);
  }, [sourceOpen, assigningPlanBlock]);

  const focusPickerSearch = (blockId?: string) => {
    requestAnimationFrame(() => {
      const search =
        trackSourceRef.current?.querySelector<HTMLInputElement>('input[type="search"]');
      search?.focus({ preventScroll: true });
      const destId = blockId ?? assigningPlanBlock?.id;
      if (destId) {
        revealPlanDest(destId);
        return;
      }
      trackSourceRef.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    });
  };
  const openClassMusic = (mode: 'search' | 'playlist') => {
    pickerOpener.current = document.activeElement;
    setAssigningPlanBlock(null);
    setClassMusicMode(mode);
    setClassMusicModeKey((key) => key + 1);
    setSourceOpen(true);
  };
  const focusTrackSources = () => {
    if (sourceOpen && !assigningPlanBlock) return;
    openClassMusic('search');
  };
  const chooseMusicForBlock = (block: PlanBlockTarget, options?: { stay?: boolean }) => {
    pickerOpener.current = document.activeElement;
    setAssigningPlanBlock(block);
    setAssignStay(Boolean(options?.stay));
    setSourceOpen(true);
  };
  const closeMusicSources = () => {
    const closingPlanDest = assigningPlanBlock != null;
    const closingFocus = document.activeElement;
    setSourceOpen(false);
    setAssigningPlanBlock(null);
    if (closingPlanDest) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!trackSourceRef.current && (active === document.body || active === closingFocus)) {
        trackSourceToggleRef.current?.focus();
      }
    });
  };
  const continuePlanAfterAdd = () => {
    let destId = assigningPlanBlock?.id;
    if (!assignStay && assigningPlanBlock) {
      const next = nextEmptyPlanBlock(planBlocks, tracks, payload, assigningPlanBlock.id);
      if (next) {
        setAssigningPlanBlock({
          id: next.id,
          label: next.label,
          position: next.position,
        });
        destId = next.id;
      }
    }
    focusPickerSearch(destId);
  };
  const handleMusicAdded = (id?: string) => {
    if (assigningPlanBlock) {
      onTrackChanged(true);
      continuePlanAfterAdd();
      return;
    }
    if (id) {
      setSelectedTrackId(id);
      setPendingRowFocus(id);
    }
    onTrackChanged(true);
    revealAssignedBlock(assigningPlanBlockId);
  };
  const revealAssignedBlock = (blockId: string | null) => {
    if (!blockId) return;
    requestAnimationFrame(() => {
      document.getElementById(`plan-block-card-${blockId}`)?.scrollIntoView({
        block: 'nearest',
        behavior: 'auto',
      });
    });
  };

  const toggleTrackSources = () => {
    if (sourceOpen && !assigningPlanBlock) {
      closeMusicSources();
      return;
    }
    openClassMusic('search');
  };

  const openManualEntry = () => {
    if (!sourceOpen || assigningPlanBlock) openClassMusic('search');
    requestAnimationFrame(() => {
      if (!manualEntryRef.current) return;
      manualEntryRef.current.open = true;
      manualEntryRef.current.querySelector<HTMLElement>('input')?.focus();
    });
  };

  const timelinePanelId = `builder-timeline-${cls.id}`;
  const sourcePanelId = `builder-source-${cls.id}`;

  const addPlaylistAction = canEdit
    ? {
        expanded: playlistExpanded,
        note: playlistAppendNote,
        noteId: playlistAppendNoteId,
        onClick: () => openClassMusic('playlist'),
      }
    : null;

  return (
    <>
      {/* ── Center column: header summary · energy ribbon · track list ── */}
      <section className="order-1 flex min-w-0 flex-col gap-4 xl:col-start-1 xl:row-start-1">
        <div role="region" aria-label="Class builder" className="flex flex-col gap-3">
          <BackToClassesButton onClick={onBackToClasses} />
          <ClassHeaderCard
            cls={cls}
            payload={payload}
            trackCount={payload?.tracks.length ?? tracks.length}
            isOwner={isOwner}
            canEdit={canEdit}
            canRun={payload != null && canRunPayload(payload)}
            onError={onError}
            onRun={onRun}
            onSelectTrack={setSelectedTrackId}
            onStartChoreography={startChoreography}
            onClassUpdated={onClassUpdated}
            onDeleted={() => onClassDeleted(cls.id)}
            planLead={planLead}
            addPlaylist={playlistInHeader ? addPlaylistAction : null}
            detailsFailed={payload == null || planFailed}
            onRetryDetails={onRetryDetails}
          />
        </div>

        {/* Slice 2 owns this derived presentation. Builder consumes it unchanged as
            the persistent class-shape instrument above the editable track score.
            While the plan is unfinished, keep Pulse/Preview off the first rest. */}
        {payload && payload.tracks.length > 0 && !planLead && (
          <ClassPulse payload={payload} sectionTrack />
        )}

        {selectedEntry && !planLead && (
          <Suspense fallback={null}>
            <TrackPreview entry={selectedEntry} returnTo={{ userId, classId: cls.id }} />
          </Suspense>
        )}

        <ClassPlanBlocks
          classId={cls.id}
          scaffoldRecipeId={cls.scaffoldRecipeId}
          targetDurationMs={cls.targetDurationMs}
          tracks={tracks}
          payload={payload}
          canEdit={canEdit}
          assigningPlanBlockId={assigningPlanBlockId}
          focusFirstChoose={tracks.length === 0}
          onChooseMusic={chooseMusicForBlock}
          onCloseMusic={closeMusicSources}
          musicPicker={
            sourceOpen && assigningPlanBlock ? (
              <BuilderMusicPicker
                userId={userId}
                isAccountCurrent={isAccountCurrent}
                classId={cls.id}
                classTitle={cls.title}
                assigningPlanBlock={currentAssigningPlanBlock}
                sourcePanelId={sourcePanelId}
                pickerOpener={pickerOpener}
                onPlaylistImportRefresh={onPlaylistImportRefresh}
                trackSourceRef={trackSourceRef}
                manualEntryRef={manualEntryRef}
                connectionRevision={connectionRevision}
                onOpenConnections={onOpenConnections}
                onAdded={handleMusicAdded}
                onError={onError}
                classContents={classContents}
                onCheckClass={onCheckClass}
              />
            ) : null
          }
          onSelectTrack={(id) => setSelectedTrackId((cur) => (cur === id ? null : id))}
          onTracksChanged={onTrackChanged}
          onPlanNextStep={setPlanLead}
          onPlanFailed={setPlanFailed}
          onHasPlanBlocks={setHasPlanBlocks}
          onPlanBlocks={setPlanBlocks}
        />
        {payload && payload.tracks.length > 0 && timelineOpen && (
          <section
            id={timelinePanelId}
            role="region"
            aria-label="Timeline precision"
            className="flex flex-col gap-3 rounded-card border border-border-subtle bg-bg-raised p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="rf-eyebrow">Placement focus</p>
                <h3 className="mt-1 font-display text-lg font-semibold text-text-primary">
                  {isFree ? 'Free placement · gaps allowed' : 'Back-to-back timeline'}
                </h3>
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={toggleTimelineMode}
                  className="min-h-11 rounded-control sm:rounded-pill border border-interactive/40 px-3 font-ui text-xs font-semibold text-interactive rf-focus-ring"
                >
                  {isFree ? 'Switch to back-to-back' : 'Switch to free placement'}
                </button>
              )}
            </div>
            <div className="min-w-0 overflow-x-auto rounded-card bg-bg-sunken p-3">
              <TimelineStrip
                payload={payload}
                selectedTrackId={selectedTrackId}
                onSelectTrack={selectFromTimeline}
                onMoveMarker={
                  canEdit
                    ? async (marker, anchorMs) => {
                        if (marker.kind === 'cue') await updateCue(marker.id, { anchorMs });
                        else await updatePlacedMove(marker.id, { anchorMs });
                        onTrackChanged();
                      }
                    : undefined
                }
                onMoveTrack={
                  canEdit && isFree
                    ? async (classTrackId, startOffsetMs) => {
                        await updateClassTrack(classTrackId, { startOffsetMs });
                        onTrackChanged(true);
                      }
                    : undefined
                }
              />
            </div>
            <SegmentBand
              classId={cls.id}
              totalDurationMs={payload.class.totalDurationMs}
              canEdit={canEdit}
              trackStartsMs={payload.tracks.map((t) => t.startOffsetMs ?? 0)}
              onChanged={onTrackChanged}
            />
          </section>
        )}

        <div
          ref={trackListRef}
          className="flex flex-col gap-2 rounded-card bg-bg-raised p-4 shadow-card"
        >
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <span className="rf-eyebrow">Run of show</span>
              <h3 className="mt-1 font-display text-lg font-semibold text-text-primary">
                Playback order
              </h3>
              <p className="mt-1 font-ui text-sm leading-5 text-text-secondary">
                {!payload && tracks.length > 0
                  ? 'Playback details are unavailable. Reload the class to restore song timing and ordering.'
                  : isFree
                    ? 'Song timing is set in the timeline. Select a song to inspect it.'
                    : canEdit
                      ? 'Songs play in this order. Drag a grip or use its arrow keys to reorder.'
                      : 'Songs play in this order. Select a song to inspect it.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(showStackAddMusic || (sourceOpen && !assigningPlanBlock)) && (
                <button
                  ref={trackSourceToggleRef}
                  type="button"
                  onClick={toggleTrackSources}
                  aria-expanded={sourceOpen}
                  aria-controls={sourcePanelId}
                  className="min-h-11 rounded-control sm:rounded-pill border border-interactive/50 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring"
                >
                  {sourceOpen ? 'Close music' : 'Add music'}
                </button>
              )}
              {payload && payload.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTimelineOpen((open) => !open)}
                  aria-expanded={timelineOpen}
                  aria-controls={timelinePanelId}
                  className="min-h-11 rounded-control sm:rounded-pill px-3 font-ui text-sm font-semibold text-text-secondary hover:text-text-primary rf-focus-ring"
                >
                  {timelineOpen ? 'Hide timeline' : 'Show timeline'}
                </button>
              )}
            </div>
          </div>
          {tracks.length === 0 && cls.scaffoldRecipeId == null && (
            <div className="rounded-card border border-border-subtle bg-bg-sunken p-4">
              <StatusLabel kind="empty" label="Empty run of show" />
              <h3 className="mt-2 font-display text-lg font-semibold text-text-primary">
                This class has no music yet.
              </h3>
              <p className="mt-1 font-ui text-sm leading-5 text-text-secondary">
                Add a playlist to start the run of show. New songs append after the songs already
                here. Search, a move, or a manual track still add to this class.
              </p>
              {playlistInEmptyState && addPlaylistAction && (
                <div className="mt-3">
                  <AddPlaylistControl {...addPlaylistAction} prominent />
                </div>
              )}
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={focusTrackSources}
                  className="min-h-11 rounded-control border border-interactive/40 px-3 text-left font-ui text-sm font-semibold text-interactive sm:rounded-pill"
                >
                  Music search
                </button>
                <button
                  type="button"
                  onClick={focusTrackSources}
                  className="min-h-11 rounded-control border border-interactive/40 px-3 text-left font-ui text-sm font-semibold text-interactive sm:rounded-pill"
                >
                  Playlist or source
                </button>
                <button
                  type="button"
                  onClick={onOpenSongsByMove}
                  className="min-h-11 rounded-control border border-interactive/40 px-3 text-left font-ui text-sm font-semibold text-interactive sm:rounded-pill"
                >
                  Movement pairing
                </button>
                <button
                  type="button"
                  onClick={openManualEntry}
                  className="min-h-11 rounded-control border border-interactive/40 px-3 text-left font-ui text-sm font-semibold text-interactive sm:rounded-pill"
                >
                  Manual track
                </button>
              </div>
            </div>
          )}
          {/* Rich, reorderable song rows from the run-payload (title/artist/BPM/art);
              fall back to the lean, non-reorderable rows only if the payload couldn't
              load but tracks exist. */}
          {tracks.length > 0 &&
            (payload ? (
              <ReorderableTrackList
                classId={cls.id}
                entries={payload.tracks}
                canReorder={canEdit && !isFree}
                selectedTrackId={selectedTrackId}
                onSelect={(id) => setSelectedTrackId((cur) => (cur === id ? null : id))}
                onReordered={onTrackChanged}
              />
            ) : (
              <ol className="flex flex-col gap-2">
                {tracks.map((t) => (
                  <LeanTrackRow key={t.id} track={t} />
                ))}
              </ol>
            ))}
          {sourceOpen && !assigningPlanBlock ? (
            <BuilderMusicPicker
              userId={userId}
              isAccountCurrent={isAccountCurrent}
              classId={cls.id}
              classTitle={cls.title}
              assigningPlanBlock={null}
              sourcePanelId={sourcePanelId}
              pickerOpener={pickerOpener}
              onPlaylistImportRefresh={onPlaylistImportRefresh}
              trackSourceRef={trackSourceRef}
              manualEntryRef={manualEntryRef}
              connectionRevision={connectionRevision}
              onOpenConnections={onOpenConnections}
              onAdded={handleMusicAdded}
              onError={onError}
              requestedMode={classMusicMode}
              requestedModeKey={classMusicModeKey}
              classContents={classContents}
              onCheckClass={onCheckClass}
            />
          ) : null}
        </div>
      </section>

      {/* ── Right column: the sticky inspector for the selected track ── */}
      <aside className="order-2 min-w-0 xl:sticky xl:top-6 xl:col-start-2 xl:row-start-1 xl:max-h-[calc(100vh-3rem)] xl:overflow-y-auto">
        {selectedTrack ? (
          <div className="flex flex-col gap-3">
            <TrackInspector
              key={selectedTrack.id}
              track={selectedTrack}
              title={selectedEntry?.track.title ?? 'Track'}
              durationMs={selectedEntry?.track.durationMs ?? null}
              baseDurationMs={selectedEntry?.track.baseDurationMs ?? null}
              cueSyncKey={selectedEntry?.cues}
              moveSyncKey={selectedEntry?.moves}
              displayBpm={selectedEntry?.displayBpm ?? null}
              template={cls.template}
              canEdit={canEdit}
              canPlaceFreely={isFree}
              focus={inspectorFocus}
              startCueEntry={cueEntryRequest}
              onSaved={onTrackChanged}
              onChoreographyChanged={onChoreographyChanged}
              onRemoved={() => {
                if (selectedTrackId) {
                  setPendingRowFocus(focusAnchorAfterRemoving(selectedTrackId));
                }
                setSelectedTrackId(null);
                // Keep the workspace mounted so focus can return to a surviving row.
                onTrackChanged(true);
              }}
              onOpenSongsByMove={onOpenSongsByMove}
            />
          </div>
        ) : (
          <div
            ref={inspectorPlaceholderRef}
            tabIndex={-1}
            className="flex flex-col gap-1 rounded-card border border-interactive/20 bg-bg-base p-5 outline-none rf-focus-ring"
          >
            {/* An unnamed empty box asked the reader to work out both what the
                panel is and where the tracks are. */}
            <p className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
              Track inspector
            </p>
            <p className="font-ui text-sm text-text-tertiary">
              Select a song in Playback order to inspect its intensity, BPM, notes, cues, and moves.
            </p>
          </div>
        )}
      </aside>
    </>
  );
}

/**
 * Canonical destructive control (05-components): transparent fill, no border,
 * ember text, mandatory `error` icon. Hover tints ember; press depresses;
 * disabled drops opacity and removes pointer. Color never carries meaning alone.
 */

const destructiveControlClass =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-control sm:rounded-pill bg-transparent px-3 font-ui text-sm text-state-danger hover:bg-state-danger/10 active:translate-y-px rf-focus-ring disabled:pointer-events-none disabled:opacity-40 sm:px-4';

function DestructiveControl({
  children,
  busy = false,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || busy}
      className={`${destructiveControlClass} ${className}`.trim()}
    >
      <DestructiveErrorIcon />
      {busy ? '…' : children}
    </button>
  );
}

/**
 * The class header card (design system 09): title, the derived
 * summary stats (track count · assembled total · average BPM, all from the
 * run-payload — no new data), and the owner/run actions. Stats use label +
 * number, never color alone.
 */
const CLASS_DETAILS_NOT_LOADED = "Class details didn't load.";
let classRenameOrder = 0;

export function ClassHeaderCard({
  cls,
  payload,
  trackCount,
  isOwner,
  canEdit,
  canRun,
  onError,
  onRun,
  onSelectTrack,
  onStartChoreography,
  onClassUpdated,
  onDeleted,
  planLead = null,
  addPlaylist = null,
  detailsFailed = false,
  onRetryDetails,
}: {
  cls: ClassWithAccess;
  payload: RunPayload | null;
  trackCount: number;
  isOwner: boolean;
  canEdit: boolean;
  canRun: boolean;
  onError: (msg: string | null) => void;
  onRun: () => void;
  onSelectTrack: (classTrackId: string) => void;
  /** Send the instructor to the first track's cue entry (readiness action). */
  onStartChoreography: () => void;
  onClassUpdated: ApplyClassUpdate;
  onDeleted: () => void;
  /** Plan-block next step, shown ahead of Live-readiness when the class can already run. */
  planLead?: Pick<PlanGap, 'kind' | 'lead'> | null;
  /** Header Add a playlist. Absent when the empty run of show owns that action. */
  addPlaylist?: {
    expanded: boolean;
    note: string | null;
    noteId: string;
    onClick: () => void;
  } | null;
  /** The run payload or the plan blocks failed to load, so readiness is unknown. */
  detailsFailed?: boolean;
  onRetryDetails?: () => void;
}) {
  const { busy: detailsBusy, run } = useAsyncAction(onError);
  const { busy: deleting, run: runDelete } = useAsyncAction(onError);
  const { busy: renaming, run: runRename } = useAsyncAction(onError);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(cls.title);
  const [tagInput, setTagInput] = useState('');
  const tagEdits = useRef(0);
  const [savingTag, setSavingTag] = useState<string | null>(null);
  const [failedTag, setFailedTag] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const detailsSummaryRef = useRef<HTMLElement>(null);
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const renameFormRef = useRef<HTMLFormElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameReturnFocusRef = useRef(false);
  const renameSubmissionOwnsFocusRef = useRef(false);
  const renameFailureReturnFocusRef = useRef(false);
  useEffect(() => {
    if (!renaming) return;
    const relinquishFocus = (event: FocusEvent) => {
      // Disabling the submitted input/button can blur Chrome to body. A later
      // deliberate focus move ends ownership, even if that control also blurs.
      if (
        event.target !== document.body &&
        !renameFormRef.current?.contains(event.target as Node)
      ) {
        renameSubmissionOwnsFocusRef.current = false;
        renameFailureReturnFocusRef.current = false;
      }
    };
    document.addEventListener('focusin', relinquishFocus);
    return () => document.removeEventListener('focusin', relinquishFocus);
  }, [renaming]);
  useLayoutEffect(() => {
    if (editingTitle || !renameReturnFocusRef.current) return;
    renameReturnFocusRef.current = false;
    if (detailsRef.current?.open) renameButtonRef.current?.focus();
    else detailsSummaryRef.current?.focus();
  }, [editingTitle]);
  useLayoutEffect(() => {
    // A failed request keeps the form mounted. Wait until busy controls are
    // enabled again before restoring a keyboard origin that blurred to body.
    if (renaming || !renameFailureReturnFocusRef.current) return;
    renameFailureReturnFocusRef.current = false;
    if (document.activeElement !== document.body) return;
    if (detailsRef.current?.open) renameInputRef.current?.focus();
    else detailsSummaryRef.current?.focus();
  }, [renaming]);
  const finishRename = () => {
    // An async save can finish after the instructor has moved elsewhere. Restore
    // only the focus owned by the form that is about to disappear.
    renameReturnFocusRef.current =
      !!renameFormRef.current?.contains(document.activeElement) ||
      (document.activeElement === document.body && renameSubmissionOwnsFocusRef.current);
    setEditingTitle(false);
  };
  const averageBpm = payload ? avgBpm(payload) : null;
  // Readiness is derived from the run-payload (no new data): duration/tempo/
  // cues-moves/music, surfaced before Live instead of on stage (P0 #2).
  const readiness = payload ? classReadiness(payload) : null;
  // Why Run live is disabled, said at the button itself (not only a hover title)
  // and associated for assistive tech via aria-describedby. One run rule (RF-133):
  // durations decide (canRunPayload), so the reason is either "no tracks yet" or
  // "a track without a length". Plan gaps and over-time blocks are guidance shown
  // in the readiness summary, never a reason here. Especially matters for an empty
  // class, where the readiness panel isn't shown and the greyed button is the only signal.
  const runBlockedId = `run-blocked-${cls.id}`;
  // A failed load says so; it never blames track lengths it could not read.
  const runEnabled = canRun;
  const runBlockedReason = runEnabled
    ? null
    : trackCount === 0
      ? 'Add a track to run this class.'
      : detailsFailed
        ? CLASS_DETAILS_NOT_LOADED
        : payload && canRunPayload(payload)
          ? null
          : 'Give every track a length to run.';
  const templateLabel = formatTemplateLabel(cls.template);

  const startRename = () => {
    setTitleDraft(cls.title);
    setEditingTitle(true);
  };

  const saveRename = () => {
    if (renaming) return;
    const next = titleDraft.trim();
    if (next === '' || next === cls.title) {
      finishRename();
      return;
    }
    // Capture the submission origin before busy controls disable and blur.
    renameSubmissionOwnsFocusRef.current = !!renameFormRef.current?.contains(
      document.activeElement,
    );
    renameFailureReturnFocusRef.current = false;
    const order = ++classRenameOrder;
    void runRename(async () => {
      try {
        const { title, updatedAt } = await updateClass(cls.id, { title: next });
        onClassUpdated(cls.id, { title, updatedAt }, order);
        finishRename();
      } catch (error) {
        renameFailureReturnFocusRef.current =
          document.activeElement === document.body && renameSubmissionOwnsFocusRef.current;
        throw error;
      }
    }).finally(() => {
      renameSubmissionOwnsFocusRef.current = false;
    });
  };

  const confirmDelete = () =>
    void runDelete(async () => {
      await deleteClass(cls.id);
      onDeleted();
    });

  // Match the server's normalization for both the hint and the submitted tag.
  const tag = tagInput.trim().toLowerCase();
  const handleTagSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!tag || detailsBusy) return;
    if (cls.tags.includes(tag)) {
      setTagInput('');
      return;
    }
    void run(async () => {
      // Only an accepted write consumes the draft. Even typing and then
      // deleting a newer tag must prevent a failed save restoring old input.
      const submittedAt = tagEdits.current;
      setTagInput('');
      setSavingTag(tag);
      setFailedTag(null);
      try {
        await addClassTag(cls.id, tag);
        onClassUpdated(cls.id, { tags: [...cls.tags, tag] });
      } catch (error) {
        if (tagEdits.current === submittedAt) setTagInput(tagInput);
        setFailedTag(tag);
        throw error;
      } finally {
        setSavingTag(null);
      }
    });
  };

  const removeTag = (tag: string) => {
    void run(async () => {
      await removeClassTag(cls.id, tag);
      onClassUpdated(cls.id, { tags: cls.tags.filter((t) => t !== tag) });
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Permit choosing the same file again after a validation/network failure.
    e.target.value = '';
    void run(async () => {
      const { coverImageUrl, updatedAt } = await uploadClassCover(cls.id, file);
      onClassUpdated(cls.id, { coverImageUrl, updatedAt });
    });
  };

  // The instructor keeps class identity and readiness in view; occasional
  // management lives in a native disclosure without unmounting its drafts.
  return (
    <div className="flex flex-col gap-3 rounded-card bg-bg-raised p-5 shadow-card">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:gap-2">
        <div className="flex min-w-0 flex-1 flex-col items-start gap-4 sm:min-w-[20rem] sm:flex-row">
          <div className="relative shrink-0 flex flex-col items-center">
            {cls.coverImageUrl ? (
              <img
                src={cls.coverImageUrl}
                alt="Class Cover"
                fetchPriority="high"
                className="h-[120px] w-[120px] rounded-card object-cover border border-interactive/20"
              />
            ) : (
              // Derived cover: the class's gradient with its title on the art — same
              // identity key as the list card's ArtCollage, so a class keeps one cover
              // across surfaces and renames. Never a bare placeholder glyph.
              <ClassCoverArt classId={cls.id} title={cls.title} />
            )}
          </div>
          <div className="min-w-0 max-w-full">
            <h2
              data-builder-entry=""
              tabIndex={-1}
              className="truncate font-display text-xl font-semibold text-text-primary rf-focus-ring"
            >
              {cls.title}
            </h2>
            {templateLabel && (
              <p className="mt-1 font-ui text-sm text-text-secondary">{templateLabel}</p>
            )}
          </div>
        </div>
        <div className="flex w-full flex-col items-stretch gap-2 sm:w-auto sm:shrink-0 sm:items-end">
          {addPlaylist && <AddPlaylistControl {...addPlaylist} />}
          <button
            // Enabled whenever durations allow (RF-133). Copper only when it is the
            // surface’s one primary: an editable music placement/fill step leads over Run.
            className={
              runEnabled && (!planLead || planLead.kind === 'over' || !canEdit)
                ? 'order-first col-span-2 min-h-11 rounded-control rf-btn-primary px-3 font-ui text-sm font-semibold text-text-on-accent disabled:opacity-40 sm:order-none sm:col-span-auto sm:rounded-pill sm:px-4'
                : 'order-first col-span-2 min-h-11 rounded-control border border-interactive/35 px-3 font-ui text-sm font-semibold text-text-secondary disabled:opacity-40 sm:order-none sm:col-span-auto sm:rounded-pill sm:px-4'
            }
            onClick={onRun}
            disabled={!runEnabled}
            aria-describedby={runBlockedReason ? runBlockedId : undefined}
            title={runEnabled ? 'Run this class live' : undefined}
          >
            ▶ Run live
          </button>
        </div>
      </div>
      {/* Why Run live is unavailable — the caution channel (glyph + words, never
          color alone), tied to the button via aria-describedby above. */}
      {runBlockedReason && (
        <p
          id={runBlockedId}
          className="flex items-center gap-1.5 font-ui text-xs text-state-caution"
        >
          <span aria-hidden className="font-data leading-none">
            !
          </span>
          {runBlockedReason}
          {runBlockedReason === CLASS_DETAILS_NOT_LOADED && onRetryDetails && (
            <button
              type="button"
              data-builder-entry=""
              onClick={onRetryDetails}
              className="ml-1 min-h-11 rounded-control px-2 font-ui text-xs font-semibold text-interactive hover:text-interactive-hover rf-focus-ring"
            >
              Retry
            </button>
          )}
        </p>
      )}
      {/* Summary stats — BPM/time weighted in the Azeret Mono data face. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-data text-xs text-text-secondary">
        <span>
          {trackCount} {trackCount === 1 ? 'track' : 'tracks'}
        </span>
        {payload && (
          <>
            <span aria-hidden className="text-text-tertiary">
              ·
            </span>
            <span>{formatDuration(payload.class.totalDurationMs)} total</span>
          </>
        )}
        {payload && trackCount > 0 && (
          <>
            <span aria-hidden className="text-text-tertiary">
              ·
            </span>
            {averageBpm != null ? (
              <span>
                avg <span className="text-text-primary">{averageBpm}</span> BPM
              </span>
            ) : (
              // No track carries a BPM yet — name the gap instead of silently dropping
              // the stat (design system 10 §1a). Caution channel; BPM never blocks a run.
              // This line is stats, so it states the gap; the readiness row directly
              // below owns the action and the consequence.
              <span className="font-semibold text-state-caution">no BPM set</span>
            )}
          </>
        )}
      </div>
      {/* Plan next step can speak at 0 tracks. Live readiness waits until there
          are tracks, then shows the timeline gaps alongside any plan guidance. */}
      {(planLead || (readiness && trackCount > 0)) && (
        <ClassReadinessSummary
          readiness={readiness && trackCount > 0 ? readiness : null}
          canEdit={canEdit}
          onSelectTrack={onSelectTrack}
          onStartChoreography={onStartChoreography}
          planLead={planLead?.lead}
          compact
        />
      )}
      {(isOwner || canEdit || cls.tags.length > 0) && (
        <details
          ref={detailsRef}
          onToggle={(event) => {
            if (event.currentTarget.open) return;
            if (!deleting) setConfirmingDelete(false);
            if (event.currentTarget.contains(document.activeElement)) {
              detailsSummaryRef.current?.focus();
            }
          }}
          className="border-t border-border-subtle pt-2"
        >
          <summary
            ref={detailsSummaryRef}
            className="min-h-11 cursor-pointer rounded-control px-2 py-3 font-ui text-sm font-semibold text-text-secondary rf-focus-ring"
          >
            Class details
          </summary>
          <div className="flex min-w-0 flex-col gap-3 pt-2">
            {isOwner &&
              (editingTitle ? (
                <form
                  ref={renameFormRef}
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveRename();
                  }}
                >
                  <label className="sr-only" htmlFor="class-title-input">
                    Class name
                  </label>
                  <input
                    id="class-title-input"
                    ref={renameInputRef}
                    autoFocus
                    disabled={renaming}
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && !renaming) finishRename();
                    }}
                    maxLength={200}
                    className="min-h-11 min-w-0 flex-1 rounded-card border border-interactive/40 bg-bg-sunken px-2 font-display text-xl font-semibold text-text-primary"
                  />
                  <button
                    type="submit"
                    className="min-h-11 rounded-control rf-btn-primary px-3 font-ui text-sm font-semibold text-text-on-accent disabled:opacity-40 sm:rounded-pill"
                    disabled={renaming}
                  >
                    {renaming ? '…' : 'Save'}
                  </button>
                  <button
                    type="button"
                    className="min-h-11 rounded-control border border-interactive/40 px-3 font-ui text-sm text-text-secondary sm:rounded-pill"
                    onClick={finishRename}
                    disabled={renaming}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className="min-h-11 self-start rounded-control border border-interactive/40 px-2 font-ui text-xs text-text-secondary hover:text-text-primary rf-focus-ring sm:rounded-pill"
                  ref={renameButtonRef}
                  onClick={startRename}
                  aria-label="Rename class"
                >
                  Rename
                </button>
              ))}
            {isOwner && (
              <>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-11 self-start rounded-control sm:rounded-pill px-2 font-ui text-xs font-semibold text-interactive hover:bg-interactive/10 rf-focus-ring"
                >
                  {cls.coverImageUrl ? 'Change cover' : 'Upload cover'}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png, image/jpeg, image/webp"
                  className="sr-only"
                  tabIndex={-1}
                  onChange={handleFileChange}
                />
              </>
            )}

            {/* Tags */}
            <div className="mt-3 flex flex-wrap gap-2 items-center">
              {cls.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-pill bg-interactive/15 px-2.5 py-1 font-ui text-xs text-text-primary border border-interactive/30"
                >
                  #{tag}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => removeTag(tag)}
                      disabled={detailsBusy}
                      className="ml-0.5 inline-flex min-h-11 min-w-11 items-center justify-center rounded-control text-text-secondary hover:text-state-danger"
                      aria-label={`Remove tag ${tag}`}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
              {canEdit && (
                <form
                  onSubmit={handleTagSubmit}
                  className="flex min-w-0 max-w-full flex-wrap items-center gap-1"
                >
                  <input
                    type="text"
                    placeholder="Add tag…"
                    aria-label="Add tag"
                    value={tagInput}
                    onChange={(e) => {
                      tagEdits.current++;
                      setTagInput(e.target.value);
                    }}
                    aria-describedby="class-tag-status"
                    // min-w-0 + max-w-full: the default input min-width overflowed
                    // the class header by 7px at a 320px viewport.
                    className="min-h-11 min-w-0 max-w-full rounded-control border border-interactive/30 bg-bg-sunken px-2.5 font-ui text-xs text-text-primary sm:rounded-pill"
                    maxLength={50}
                  />
                  <span
                    id="class-tag-status"
                    role="status"
                    className="min-w-0 break-words font-ui text-xs text-text-secondary"
                  >
                    {savingTag && `Saving #${savingTag}… `}
                    {failedTag && `Could not save #${failedTag}. `}
                    {tag &&
                      (detailsBusy
                        ? 'Draft only. Wait for the save to finish, then press Enter.'
                        : cls.tags.includes(tag)
                          ? 'This tag is already saved.'
                          : 'Press Enter to save this tag.')}
                  </span>
                </form>
              )}
            </div>
            {/* Owner-only delete with inline confirm (no native confirm() dialog). */}
            {isOwner &&
              (confirmingDelete ? (
                <span className="col-span-2 flex flex-col items-start gap-2">
                  <p className="font-ui text-sm text-text-primary">
                    {deleteClassConfirmMessage(cls.title)}
                  </p>
                  <span className="grid grid-cols-2 gap-1 sm:flex sm:items-center">
                    <DestructiveControl
                      onClick={confirmDelete}
                      busy={deleting}
                      aria-label="Delete class"
                    >
                      Delete class
                    </DestructiveControl>
                    <button
                      type="button"
                      className="min-h-11 rounded-control border border-interactive/40 px-3 font-ui text-sm text-text-secondary disabled:opacity-40 sm:rounded-pill"
                      onClick={() => setConfirmingDelete(false)}
                      disabled={deleting}
                    >
                      Cancel
                    </button>
                  </span>
                </span>
              ) : (
                <DestructiveControl
                  onClick={() => setConfirmingDelete(true)}
                  busy={deleting}
                  title="Delete this class"
                  aria-label="Delete this class"
                >
                  Delete
                </DestructiveControl>
              ))}
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * The ordered, reorderable track list (design system `09-class-builder-guidelines.md`).
 * Reorder is both **drag** (a dedicated grip handle, so the row click still selects)
 * and **keyboard** (↑/↓ on the focused grip — native DnD isn't keyboard-operable).
 *
 * Local `order` mirrors the server's run-payload order and is updated optimistically;
 * the reorder POST (a full permutation, edit access) then drives a detail reload so the
 * ribbon + per-track offsets recompute. A failed POST rolls the order back. Only the
 * owner/editor sees the grip (the route enforces edit access regardless).
 */
export function ReorderableTrackList({
  classId,
  entries,
  canReorder,
  selectedTrackId,
  onSelect,
  onReordered,
}: {
  classId: string;
  entries: RunPayloadTrackEntry[];
  canReorder: boolean;
  selectedTrackId: string | null;
  onSelect: (classTrackId: string) => void;
  onReordered: () => void;
}) {
  const [order, setOrder] = useState<RunPayloadTrackEntry[]>(entries);
  // Re-sync whenever a reload delivers a fresh payload (confirms or replaces the
  // optimistic order). Rows keep stable keys, so focus survives the reorder.
  useEffect(() => setOrder(entries), [entries]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Assistive-tech narration for KEYBOARD reorder only — a sighted drag user already
  // sees the result, so drag stays silent to avoid chatty announcements. `polite`
  // carries successful moves and already-first/last boundaries; `assertive` carries a
  // failed persist so it interrupts (the visible red row below stays too).
  const [politeMessage, setPoliteMessage] = useState('');
  const [assertiveMessage, setAssertiveMessage] = useState('');

  const commit = async (
    next: RunPayloadTrackEntry[],
    announce?: { title: string; fromPosition: number },
  ) => {
    const prev = order;
    setOrder(next); // optimistic
    setBusy(true);
    setError(null);
    setAssertiveMessage('');
    try {
      await reorderTracks(
        classId,
        next.map((e) => e.classTrackId),
      );
      onReordered(); // reload so the ribbon + offsets reflect the new order
    } catch (e) {
      setOrder(prev); // roll back
      const message = errMessage(e);
      setError(message);
      if (announce) {
        setAssertiveMessage(
          `Couldn’t reorder — “${announce.title}” moved back to position ${announce.fromPosition} of ${prev.length}.`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  // Drag path: silent for assistive tech (no announce argument).
  const move = (from: number, to: number) => {
    if (busy || to < 0 || to >= order.length || from === to) return;
    void commit(moveItem(order, from, to));
  };

  // Keyboard path: announce the move, the boundary no-op, and any failed persist.
  const keyboardMove = (from: number, direction: 1 | -1) => {
    if (busy) return;
    const title = order[from]?.track.title ?? 'Track';
    const to = from + direction;
    if (to < 0 || to >= order.length) {
      setPoliteMessage(`“${title}” is already ${direction < 0 ? 'first' : 'last'}.`);
      return;
    }
    setPoliteMessage(`Moved “${title}” to position ${to + 1} of ${order.length}.`);
    void commit(moveItem(order, from, to), { title, fromPosition: from + 1 });
  };

  const endDrag = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  return (
    <>
      <ol className="flex flex-col gap-2">
        {order.map((t, i) => (
          <SongRow
            key={t.classTrackId}
            entry={t}
            position={i}
            count={order.length}
            canReorder={canReorder}
            selected={t.classTrackId === selectedTrackId}
            dragging={dragIndex === i}
            dropTarget={overIndex === i && dragIndex !== null && dragIndex !== i}
            onSelect={() => onSelect(t.classTrackId)}
            onDragStart={() => setDragIndex(i)}
            onDragEnter={() => dragIndex !== null && setOverIndex(i)}
            onDragEnd={endDrag}
            onDrop={() => {
              if (dragIndex !== null) move(dragIndex, i);
              endDrag();
            }}
            onKeyMove={(dir) => keyboardMove(i, dir)}
          />
        ))}
        {error && <li className="font-ui text-xs text-state-danger">{error}</li>}
      </ol>
      {/* Keyboard-reorder narration. Separate polite/assertive regions because a node
          can't reliably switch politeness after mount. Always present so a text change
          is announced as a mutation. */}
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {politeMessage}
      </p>
      <p className="sr-only" aria-live="assertive" aria-atomic="true">
        {assertiveMessage}
      </p>
    </>
  );
}

/**
 * The low-noise song row (design system `09-class-builder-guidelines.md`): small
 * album art, title + artist, BPM weighted in the Azeret Mono data face, and
 * intensity as bars+label — never color alone. No oversized art, no chrome.
 * The selection button (the bulk of the row) opens the inspector; a separate drag
 * **grip** handles reorder so the two interactions never collide. `position` is the
 * live list index (1-based for display), authoritative over the payload's stale
 * `entry.position` during an optimistic reorder.
 */
function SongRow({
  entry,
  position,
  count,
  selected,
  canReorder,
  dragging,
  dropTarget,
  onSelect,
  onDragStart,
  onDragEnter,
  onDragEnd,
  onDrop,
  onKeyMove,
}: {
  entry: RunPayloadTrackEntry;
  position: number;
  count: number;
  selected: boolean;
  canReorder: boolean;
  dragging: boolean;
  dropTarget: boolean;
  onSelect: () => void;
  onDragStart: () => void;
  onDragEnter: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
  onKeyMove: (direction: 1 | -1) => void;
}) {
  return (
    <li
      onDragOver={canReorder ? (e) => e.preventDefault() : undefined}
      onDragEnter={canReorder ? onDragEnter : undefined}
      onDrop={
        canReorder
          ? (e) => {
              e.preventDefault();
              onDrop();
            }
          : undefined
      }
      className={`flex min-w-0 flex-wrap items-stretch gap-1 rounded-card transition-opacity sm:flex-nowrap sm:items-center ${
        dropTarget ? 'ring-2 ring-interactive/60' : ''
      } ${dragging ? 'opacity-50' : ''}`}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        data-track-select-id={entry.classTrackId}
        className={`flex min-w-0 flex-[1_1_16rem] flex-wrap items-center gap-2 rounded-card bg-bg-base px-3 py-2 text-left sm:flex-nowrap sm:gap-3 ${
          selected ? 'ring-2 ring-interactive' : ''
        }`}
      >
        <span className="w-5 shrink-0 font-data text-xs text-text-tertiary">{position + 1}</span>
        {/* Album art is a small creative trigger (44px), not a focal point. */}
        <TrackArt
          url={entry.track.albumArtUrl}
          identity={`${entry.track.title}:${entry.track.artist}`}
          size={44}
        />
        <div className="min-w-0 flex-[1_1_9rem]">
          <p className="truncate font-ui text-sm font-semibold text-text-primary">
            {entry.track.title}
          </p>
          <p className="truncate font-ui text-xs text-text-secondary">{entry.track.artist}</p>
        </div>
        <span className="flex min-w-0 flex-[1_1_100%] flex-wrap items-center gap-x-2 gap-y-1 sm:flex-[0_0_auto] sm:flex-nowrap">
          <IntensityReadout intensity={entry.intensity} />
          {entry.displayBpm != null ? (
            <span className="shrink-0 font-data text-sm text-text-secondary">
              {entry.displayBpm}
              <span className="ml-1 text-xs text-text-tertiary">BPM</span>
            </span>
          ) : (
            // Missing BPM is a next-action, not silent metadata (design system 10 §1a):
            // name it in place, on the caution channel, parallel to "Duration needed".
            // BPM is not a hard gate (only duration blocks Live), so it warns amber
            // rather than intensity-hard, and never claims a fabricated "~auto" value.
            <span className="shrink-0 font-ui text-xs font-semibold text-state-caution">
              No BPM set
            </span>
          )}
          {entry.displayRpm != null && (
            <>
              {entry.displayBpm != null && (
                <span className="shrink-0 text-xs text-text-tertiary" aria-hidden="true">
                  ·
                </span>
              )}
              <span className="shrink-0 font-data text-sm text-text-secondary">
                {entry.displayRpm}
                <span className="ml-1 text-xs text-text-tertiary">RPM</span>
              </span>
            </>
          )}
          {entry.holdCount != null && (
            <>
              {(entry.displayBpm != null || entry.displayRpm != null) && (
                <span className="shrink-0 text-xs text-text-tertiary" aria-hidden="true">
                  ·
                </span>
              )}
              <span className="shrink-0 font-data text-sm text-text-secondary">
                {entry.holdCount}
                <span className="ml-1 text-xs text-text-tertiary">
                  {entry.holdCount === 1 ? 'Hold' : 'Holds'}
                </span>
              </span>
            </>
          )}
          {entry.track.durationMs == null && (
            <span className="shrink-0 font-ui text-xs font-semibold text-intensity-hard">
              Duration needed
            </span>
          )}
        </span>
      </button>
      {/* Drag grip — a dedicated reorder handle (drag) that is also keyboard-operable
          (↑/↓). Kept off the selection button so neither gesture clobbers the other. */}
      {canReorder && (
        <button
          type="button"
          draggable
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              onKeyMove(-1);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              onKeyMove(1);
            }
          }}
          aria-label={`Reorder ${entry.track.title}, position ${position + 1} of ${count}. Use arrow up and down.`}
          title="Drag, or use ↑/↓, to reorder"
          className="min-h-11 min-w-11 shrink-0 cursor-grab rounded-card px-2 font-data text-text-tertiary hover:text-text-secondary rf-focus-ring active:cursor-grabbing"
        >
          ⋮⋮
        </button>
      )}
    </li>
  );
}

/** Fallback row when the run-payload is unavailable: just the persisted class-track. */
function LeanTrackRow({ track }: { track: ClassTrack }) {
  return (
    <li className="flex items-center gap-3 rounded-pill bg-bg-base px-3 py-2">
      <span className="font-data text-xs text-text-tertiary">#{track.position + 1}</span>
      <IntensityReadout intensity={track.intensity} />
      <span className="ml-auto font-data text-xs text-text-tertiary">
        +{Math.round((track.startOffsetMs ?? 0) / 1000)}s
      </span>
    </li>
  );
}

/** The inspector's "Start at" text for a stored start: blank means 0:00. */
function startAtFieldValue(startOffsetMs: number | null): string {
  return startOffsetMs ? formatDurationInput(startOffsetMs) : '';
}

/** Preserve stored precision on unrelated saves; typed anchors use the m:ss contract. */
function parseInspectorAnchor(value: string, storedMs: number | null): number | null {
  if (isStoredClock(value, storedMs ?? 0, startAtFieldValue)) return storedMs ?? 0;
  return value.trim() === '' ? 0 : parseClockToMs(value);
}

/**
 * One typed timing field of the track inspector (Clip start, Clip end, Downbeat).
 * 'anchor' fields treat blank as 0:00; 'end' treats blank as null (to the track's end).
 *
 * Stored value: the row's published value, or what the last acknowledged PATCH wrote
 * until a newer row is published. The receipt is tied to the row as it was when the save
 * was submitted, so a failed follow-up reload keeps the acknowledged value, and a newer
 * row published while the write was pending (another tab's newer value) wins over it.
 * The one exception is a row that only republished a value this save already stored or
 * sent (a refresh that read before the write committed): it carries no newer
 * information, so the receipt moves to it and the acknowledged value is not lost.
 * Edit: an untouched field follows every refresh and is never sent. A typed edit is the
 * instructor's intent until a request that sent the field acknowledges it, judged by the
 * edit event rather than its text. The exception is text typed away and back to the stored
 * value: that was never a change, so it follows a later refresh unless it still reads
 * the same as the refreshed value (a deliberate rounded value, kept).
 */
function useInspectorTime(row: ClassTrack, publishedMs: number | null, mode: 'anchor' | 'end') {
  const [edit, setEdit] = useState<{ text: string; intent: boolean } | null>(null);
  const [receipt, setReceipt] = useState<{ row: ClassTrack; ms: number | null } | null>(null);
  const storedMs: number | null =
    receipt?.row === row ? receipt.ms : mode === 'anchor' ? (publishedMs ?? 0) : publishedMs;
  const textOf = (ms: number | null) =>
    mode === 'anchor' ? startAtFieldValue(ms ?? 0) : ms == null ? '' : formatDurationInput(ms);
  const storedText = textOf(storedMs);
  /** The value a text means; undefined when it is not a valid time. */
  const parse = (value: string): number | null | undefined => {
    if (mode === 'anchor') return parseInspectorAnchor(value, null) ?? undefined;
    if (value.trim() === '') return null;
    // Text equal to the stored end keeps its stored sub-second precision.
    if (value === storedText) return storedMs;
    return parseDurationInput(value) ?? undefined;
  };
  const live =
    edit && (edit.intent || edit.text === storedText || parse(edit.text) === storedMs)
      ? edit
      : null;
  const text = live ? live.text : storedText;
  const ms = live ? parse(live.text) : storedMs;
  // What an acknowledgement compares against: the newest render. The submitting render's
  // own row, storedMs and publishedNow stay in its closure.
  const publishedNow = mode === 'anchor' ? (publishedMs ?? 0) : publishedMs;
  const latest = useRef({ row, storedMs, parse, published: publishedNow });
  latest.current = { row, storedMs, parse, published: publishedNow };
  return {
    text,
    ms,
    valid: ms !== undefined,
    changed: live !== null && ms !== storedMs,
    dirty: live !== null && (text !== storedText || ms !== storedMs),
    change: (next: string) => setEdit({ text: next, intent: parse(next) !== storedMs }),
    /** Call after a PATCH. Pass what was sent, or undefined when the field was omitted. */
    acknowledge: (sent: { ms: number | null } | undefined) => {
      const now = latest.current;
      if (sent) {
        // Bind to the row as submitted, so any newer row replaces the receipt. A newer
        // row that only repeats the value known at submit (or the value sent) is a
        // refresh that read before the write committed, not another tab's change. The
        // row's own value at submit is no proof of that: after a failed reload the known
        // value is the receipt's, so another tab writing the old row value back is news.
        const republished =
          now.row !== row && (now.published === storedMs || now.published === sent.ms);
        setReceipt({ row: republished ? now.row : row, ms: sent.ms });
        // Identity belongs to the edit event, even if the instructor typed away
        // and back to exactly the submitted text while the request was pending.
        setEdit((current) => (current === edit ? null : current));
      } else if (edit && now.parse(edit.text) === now.storedMs) {
        // Omitted because it matched the stored value. If a refresh has since made
        // it a real change, it stays as the instructor's pending edit.
        setEdit((current) => (current === edit ? null : current));
      }
    },
  };
}

/** The inspector's typed timing fields that Save validates before writing. */
type InspectorField = 'duration' | 'clipStart' | 'clipEnd' | 'downbeat' | 'startAt';

/**
 * The detail editor / inspector (design system `09-class-builder-guidelines.md`):
 * edit the selected track's intensity, display-BPM override, and notes — and
 * remove it. Seeds from the persisted ClassTrack (which carries the raw override,
 * unlike the run-payload's resolved `displayBpm`). Saving reloads the class so the
 * ribbon + rows reflect the change immediately. View-only access ⇒ read-only.
 */
function TrackInspector({
  track,
  title,
  durationMs,
  baseDurationMs,
  displayBpm,
  template,
  canEdit,
  canPlaceFreely,
  focus,
  startCueEntry,
  onSaved,
  onChoreographyChanged,
  onRemoved,
  onOpenSongsByMove,
  cueSyncKey,
  moveSyncKey,
}: {
  track: ClassTrack;
  title: string;
  durationMs: number | null;
  /** Resolved track length before clipping — the editable Track length field. */
  baseDurationMs: number | null;
  /** Resolved BPM (override ?? base) — drives beat-snapping in the choreography editor. */
  displayBpm: number | null;
  /** The class's discipline, so the move picker leads with its own moves (P1-04). */
  template: ClassTemplate | null;
  canEdit: boolean;
  /** Free-placement mode: show the editable "Start at" timeline offset. */
  canPlaceFreely: boolean;
  /** A marker click asking to focus a cue/move row on this track (or null). */
  focus: { kind: 'cue' | 'move'; id: string; anchorMs: number; nonce: number } | null;
  /** Bumped when readiness sends the instructor here to write the first cue. */
  startCueEntry: number;
  onSaved: (changesAggregates?: boolean) => void;
  onChoreographyChanged: () => Promise<RunPayload | null | undefined>;
  onRemoved: () => void;
  /** Open the Songs-by-Move dialog from the Moves section. */
  onOpenSongsByMove: () => void;
  /**
   * This track's cues / moves as the run payload last saw them. A change (a
   * timeline marker drag) reloads the inspector's lists (RF-90, Codex B-2).
   */
  cueSyncKey?: RunPayloadTrackEntry['cues'];
  moveSyncKey?: RunPayloadTrackEntry['moves'];
}) {
  const containerRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    containerRef.current?.focus();
  }, []);
  const [intensity, setIntensity] = useState<Intensity>(track.intensity);
  const [bpm, setBpm] = useState(track.displayBpmOverride?.toString() ?? '');
  const [rpm, setRpm] = useState(track.displayRpm?.toString() ?? '');
  const [holdCountVal, setHoldCountVal] = useState(track.holdCount?.toString() ?? '');
  const [duration, setDuration] = useState(formatDurationInput(baseDurationMs));
  const clipStart = useInspectorTime(track, track.clipStartMs, 'anchor');
  const clipEnd = useInspectorTime(track, track.clipEndMs, 'end');
  const downbeat = useInspectorTime(track, track.beatAnchorMs, 'anchor');
  // The timeline can move the class-relative Start at underneath the inspector.
  const [startAt, setStartAt] = useState(() => startAtFieldValue(track.startOffsetMs));
  const [startAtStoredMs, setStartAtStoredMs] = useState(track.startOffsetMs ?? 0);
  const startAtRef = useRef(startAt);
  startAtRef.current = startAt;
  const [notes, setNotes] = useState(track.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The field a validation message is about: marked invalid, described by the
  // message, and focused. Server and action failures leave it null.
  const [errorField, setErrorField] = useState<InspectorField | null>(null);
  const fieldRefs = useRef<Partial<Record<InspectorField, HTMLInputElement | null>>>({});
  const advancedRef = useRef<HTMLDetailsElement>(null);
  const errorId = `inspector-error-${track.id}`;
  const clearError = () => {
    setError(null);
    setErrorField(null);
  };
  const rejectField = (field: InspectorField, message: string) => {
    setError(message);
    setErrorField(field);
    // Downbeat and Start at sit in the collapsed Advanced group; open it so the
    // field can take focus.
    if ((field === 'downbeat' || field === 'startAt') && advancedRef.current) {
      advancedRef.current.open = true;
    }
    fieldRefs.current[field]?.focus();
  };
  const fieldProps = (field: InspectorField, helpId: string) => ({
    ref: (el: HTMLInputElement | null) => {
      fieldRefs.current[field] = el;
    },
    'aria-invalid': errorField === field || undefined,
    'aria-describedby': errorField === field ? `${helpId} ${errorId}` : helpId,
  });
  const timeFieldClass = (field: InspectorField, width: string) =>
    `min-h-11 ${width} rounded-control border ${
      errorField === field ? 'border-state-danger' : 'border-interactive/30'
    } bg-bg-sunken px-3 font-data text-sm text-text-primary sm:rounded-pill`;
  // Typed fields only. Scoring a zone is a discrete, always-valid choice, so it
  // commits on click (see `chooseIntensity`) and reports next to its own
  // control; this draft is the text the instructor has entered and not yet
  // committed, which is what the Save line speaks about (canon 09
  // "Unsaved/unsynced").
  const draft = JSON.stringify({
    bpm,
    rpm,
    holdCountVal,
    duration,
    startAt,
    notes,
  });
  const [savedDraft, setSavedDraft] = useState(draft);
  const savedDraftRef = useRef(savedDraft);
  savedDraftRef.current = savedDraft;
  const replaceSavedDraft = (saved: Record<string, string>) => {
    const next = JSON.stringify(saved);
    savedDraftRef.current = next;
    setSavedDraft(next);
  };
  // When the stored start moves, re-seed Start at with its canonical text if the
  // field has no explicit local intent (adjusting state during render, so the
  // field never shows the stale value). The saved snapshot moves with the field,
  // so the re-seed does not read as unsaved.
  const storedStartMs = track.startOffsetMs ?? 0;
  if (storedStartMs !== startAtStoredMs) {
    setStartAtStoredMs(storedStartMs);
    if (parseInspectorAnchor(startAt, startAtStoredMs) === startAtStoredMs) {
      const reseeded = startAtFieldValue(track.startOffsetMs);
      setStartAt(reseeded);
      const saved = JSON.parse(savedDraftRef.current) as Record<string, string>;
      if (saved.startAt === startAt) {
        replaceSavedDraft({ ...saved, startAt: reseeded });
      }
    }
  }
  const [justSaved, setJustSaved] = useState(false);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const saveStatusRef = useRef<HTMLParagraphElement>(null);
  const dirty = draft !== savedDraft || clipStart.dirty || clipEnd.dirty || downbeat.dirty;
  // BPM lookup (the third-party tempo provider — never Spotify) fills the track's
  // base display BPM; the resolved row BPM is still override ?? base.
  const [bpmBusy, setBpmBusy] = useState(false);
  const [bpmStatus, setBpmStatus] = useState<string | null>(null);

  /**
   * Scoring a class is the act this panel exists for, and it used to cost three
   * clicks a track: pick the zone, find Save, press it. A zone is a discrete
   * choice that cannot be half-entered, so it commits itself.
   *
   * Debounced, because the segmented control's arrow keys move the selection as
   * they travel — without this, walking Z0→Z4 would fire five writes. The
   * pending write is flushed on unmount so selecting the next track never
   * silently drops the zone just clicked.
   */
  const [zoneState, setZoneState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const savedIntensity = useRef<Intensity>(track.intensity);
  const pendingIntensity = useRef<Intensity | null>(null);
  const zoneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  const commitIntensity = async () => {
    const next = pendingIntensity.current;
    pendingIntensity.current = null;
    if (next == null || next === savedIntensity.current) return;
    if (mounted.current) {
      setZoneState('saving');
      clearError();
    }
    try {
      await updateClassTrack(track.id, { intensity: next });
      savedIntensity.current = next;
      if (mounted.current) setZoneState('saved');
      onSaved();
    } catch (e) {
      // The write did not land, so the control must not keep claiming it did.
      if (mounted.current) {
        setIntensity(savedIntensity.current);
        setZoneState('idle');
        setError(errMessage(e, 'Could not save the intensity. Try again.'));
      }
    }
  };
  // Held in a ref so the unmount flush and the timer both reach the current
  // closure without the parent's inline callbacks re-arming the effect.
  const commitIntensityRef = useRef(commitIntensity);
  useEffect(() => {
    commitIntensityRef.current = commitIntensity;
  });
  useEffect(() => {
    // Re-armed on mount, not just cleared on unmount: StrictMode mounts, tears
    // down, and remounts in development, and a flag that only ever goes false
    // leaves every later write unable to report itself.
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (zoneTimer.current) clearTimeout(zoneTimer.current);
      void commitIntensityRef.current();
    };
  }, []);

  const chooseIntensity = (next: Intensity) => {
    setIntensity(next);
    pendingIntensity.current = next;
    if (zoneTimer.current) clearTimeout(zoneTimer.current);
    zoneTimer.current = setTimeout(() => void commitIntensityRef.current(), 400);
  };

  const lookupTrackBpm = async () => {
    setBpmBusy(true);
    setBpmStatus(null);
    clearError();
    try {
      const updated = await lookupBpm(track.trackId);
      setBpmStatus(
        updated.bpmApplied && updated.displayBpm != null
          ? `Found ${updated.displayBpm} BPM`
          : 'No BPM found',
      );
      onSaved(); // reload so the resolved row/ribbon BPM reflects the new base
    } catch (e) {
      setError(errMessage(e, 'Could not look up the BPM. Try again.'));
    } finally {
      setBpmBusy(false);
    }
  };

  const save = async () => {
    const parsedDuration = parseDurationInput(duration);
    if (parsedDuration == null) {
      rejectField('duration', 'Enter a positive duration as minutes:seconds, for example 3:45.');
      return;
    }
    // The field only expresses whole seconds, so compare against baseDurationMs
    // rounded the same way — otherwise a real (sub-second) source duration never
    // round-trips equal and every "untouched" save manufactures an override.
    const roundedBaseDurationMs =
      baseDurationMs == null ? null : parseDurationInput(formatDurationInput(baseDurationMs));
    // Clip start: blank = 0 (from the beginning). Clip end: blank = null (to the end).
    const parsedClipStartMs = clipStart.ms;
    if (parsedClipStartMs == null) {
      rejectField(
        'clipStart',
        'Enter the clip start as minutes:seconds, for example 0:30 (or leave it blank).',
      );
      return;
    }
    // The end the instructor sees: an untouched end is the stored one with its sub-second
    // precision, or the last acknowledged write while a reload is missing. Blank is null.
    const clipEndMs = clipEnd.ms;
    if (clipEndMs === undefined) {
      rejectField(
        'clipEnd',
        'Enter the clip end as minutes:seconds, for example 2:15 (or leave it blank).',
      );
      return;
    }
    if (clipEndMs != null && clipEndMs <= parsedClipStartMs) {
      rejectField('clipEnd', 'Clip end must be after clip start.');
      return;
    }
    // Downbeat: blank = 0 (grid starts at the track start).
    const parsedBeatAnchorMs = downbeat.ms;
    if (parsedBeatAnchorMs == null) {
      rejectField(
        'downbeat',
        'Enter the downbeat as minutes:seconds, for example 0:02 (or leave it blank).',
      );
      return;
    }
    const clipStartMs = clipStart.changed ? parsedClipStartMs : undefined;
    const beatAnchorMs = downbeat.changed ? parsedBeatAnchorMs : undefined;
    // Free-placement start: sent only in free mode (the server rejects it
    // otherwise) and only when the field's value differs from the stored start,
    // so a notes save cannot revert a timeline drag (RF-90, Codex B-1).
    let startOffsetMs: number | undefined;
    if (canPlaceFreely) {
      const parsed = parseInspectorAnchor(startAt, track.startOffsetMs);
      if (parsed == null) {
        rejectField(
          'startAt',
          'Enter the start time as minutes:seconds, for example 3:20 (or leave it blank).',
        );
        return;
      }
      if (parsed !== (track.startOffsetMs ?? 0)) startOffsetMs = parsed;
    }
    // Save disables as soon as the request starts. Move focus to its nearby
    // status first, so a button-initiated save does not strand focus on <body>.
    if (document.activeElement === saveButtonRef.current) saveStatusRef.current?.focus();
    const submittedStartAt = startAt;
    const submittedSavedStartAt = (JSON.parse(savedDraftRef.current) as Record<string, string>)
      .startAt;
    setBusy(true);
    clearError();
    try {
      const trimmedBpm = bpm.trim();
      const trimmedRpm = rpm.trim();
      const trimmedHolds = holdCountVal.trim();
      const durationMsOverride =
        parsedDuration !== roundedBaseDurationMs ? parsedDuration : undefined;
      const updated = await updateClassTrack(track.id, {
        intensity,
        displayBpmOverride: trimmedBpm === '' ? null : Number(trimmedBpm),
        displayRpm: trimmedRpm === '' ? null : Number(trimmedRpm),
        holdCount: trimmedHolds === '' ? null : Number(trimmedHolds),
        ...(durationMsOverride !== undefined ? { durationMsOverride } : {}),
        ...(clipStartMs !== undefined ? { clipStartMs } : {}),
        clipEndMs,
        ...(beatAnchorMs !== undefined ? { beatAnchorMs } : {}),
        ...(startOffsetMs !== undefined ? { startOffsetMs } : {}),
        notes: notes.trim() === '' ? null : notes.trim(),
      });
      // A sent start now shows what the server stored, which may be clamped
      // (even back to the unchanged value). Text typed while the save was in
      // flight is a newer edit and is kept.
      const submitted = JSON.parse(draft) as Record<string, string>;
      const refreshed = JSON.parse(savedDraftRef.current) as Record<string, string>;
      const saved = {
        ...submitted,
        ...(startOffsetMs === undefined && refreshed.startAt !== submittedSavedStartAt
          ? { startAt: refreshed.startAt }
          : {}),
      };
      clipStart.acknowledge(
        clipStartMs === undefined ? undefined : { ms: updated ? updated.clipStartMs : clipStartMs },
      );
      // The response is the row after the write. A null end there is a cleared end (a newer
      // write by another tab), not an absent one, so it is not replaced by what was sent.
      clipEnd.acknowledge({ ms: updated ? updated.clipEndMs : clipEndMs });
      downbeat.acknowledge(
        beatAnchorMs === undefined
          ? undefined
          : { ms: updated ? updated.beatAnchorMs : beatAnchorMs },
      );
      if (startOffsetMs !== undefined && startAtRef.current === submittedStartAt) {
        const storedText = startAtFieldValue(updated?.startOffsetMs ?? startOffsetMs);
        setStartAt(storedText);
        saved.startAt = storedText;
      }
      replaceSavedDraft(saved);
      setJustSaved(true);
      onSaved(
        (durationMsOverride !== undefined && durationMsOverride !== track.durationMsOverride) ||
          clipStartMs !== undefined ||
          clipEnd.changed ||
          startOffsetMs !== undefined,
      );
    } catch (e) {
      setError(errMessage(e, 'Could not save the track. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    clearError();
    try {
      await deleteClassTrack(track.id);
      onRemoved();
    } catch (e) {
      setError(errMessage(e, 'Could not remove the track. Try again.'));
      setBusy(false);
    }
  };

  /**
   * Keyboard commits for the typed fields: Enter from any single-line field,
   * ⌘/Ctrl+S anywhere in the field block. Scoped to that block rather than the
   * whole panel so an Enter inside a cue or move row still belongs to that row.
   * The notes textarea keeps Enter for newlines.
   */
  const commitFromKeyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const saveShortcut = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's';
    const enterInField = event.key === 'Enter' && event.target instanceof HTMLInputElement;
    if (!saveShortcut && !enterInField) return;
    event.preventDefault();
    if (dirty && !busy) void save();
  };

  return (
    <section
      ref={containerRef}
      tabIndex={-1}
      aria-label={`Track inspector for ${title}`}
      className="flex flex-col gap-3 rounded-card border border-interactive/20 bg-bg-base p-4 outline-none rf-focus-ring"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="truncate font-display text-sm font-semibold text-text-primary">{title}</h3>
        <span className="shrink-0 font-ui text-xs uppercase tracking-wide text-text-tertiary">
          Track {track.position + 1}
        </span>
      </div>

      {!canEdit ? (
        // Read-only: show the current values without editable controls.
        <div className="flex items-center gap-4">
          <IntensityReadout intensity={track.intensity} />
          {track.displayBpmOverride != null && (
            <span className="font-data text-sm text-text-secondary">
              {track.displayBpmOverride} BPM
            </span>
          )}
          {track.displayRpm != null && (
            <span className="font-data text-sm text-text-secondary">{track.displayRpm} RPM</span>
          )}
          {track.holdCount != null && (
            <span className="font-data text-sm text-text-secondary">
              {track.holdCount} {track.holdCount === 1 ? 'Hold' : 'Holds'}
            </span>
          )}
          {track.notes && <span className="font-ui text-xs text-text-tertiary">{track.notes}</span>}
        </div>
      ) : (
        <>
          {/* `contents` keeps the panel's own vertical rhythm while giving the
              typed fields one keyboard-commit scope. */}
          <div className="contents" onKeyDown={commitFromKeyboard}>
            <label className="flex flex-col gap-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                  Intensity
                </span>
                {/* The zone commits on click, so it confirms itself here, beside
                  the control — a confirmation six fields lower is a confirmation
                  the eye never meets. */}
                {zoneState !== 'idle' && (
                  <span
                    aria-live="polite"
                    className={`font-ui text-xs ${
                      zoneState === 'saved' ? 'text-state-positive' : 'text-text-tertiary'
                    }`}
                  >
                    {zoneState === 'saved' ? '✓ Saved' : 'Saving…'}
                  </span>
                )}
              </span>
              {/* The control prints the pick in zone number, bars, word and gloss;
                the separate readout beside it repeated the same value in a third
                notation, which read as a second, unexplained state. */}
              <IntensitySegmentedControl
                value={intensity}
                onChange={chooseIntensity}
                ariaLabel="Track intensity"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                BPM for this class
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={1}
                  inputMode="numeric"
                  placeholder="—"
                  aria-describedby={`bpm-help-${track.id}`}
                  className="min-h-11 w-32 rounded-control border border-interactive/30 bg-bg-sunken px-3 font-data text-sm text-text-primary sm:rounded-pill"
                  value={bpm}
                  onChange={(e) => setBpm(e.target.value)}
                />
                {/* Auto-fill the track's base BPM from the tempo service (never Spotify). */}
                <button
                  type="button"
                  onClick={lookupTrackBpm}
                  disabled={bpmBusy}
                  className="min-h-11 rounded-control border border-interactive/40 px-3 font-ui text-xs font-semibold text-interactive hover:bg-interactive/10 disabled:opacity-50 sm:rounded-pill"
                >
                  {bpmBusy ? 'Looking up…' : 'Look up BPM'}
                </button>
                {bpmStatus && (
                  <span className="font-data text-xs text-text-tertiary">{bpmStatus}</span>
                )}
              </div>
              {/* "Display BPM override" named the column, not the act. What the
                reader needs is what happens if the box is left empty. */}
              <span id={`bpm-help-${track.id}`} className="font-ui text-xs text-text-tertiary">
                {bpm.trim() !== ''
                  ? 'Used instead of the track’s own BPM, in this class only. Clear it to go back.'
                  : displayBpm != null
                    ? `Blank uses the track’s own ${displayBpm} BPM. Type a number to use a different one here.`
                    : 'This track has no BPM yet. Type one, or use Look up BPM.'}
              </span>
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                Track length
              </span>
              <input
                type="text"
                inputMode="numeric"
                placeholder="m:ss"
                {...fieldProps('duration', `duration-help-${track.id}`)}
                className={timeFieldClass('duration', 'w-32')}
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
              />
              <span id={`duration-help-${track.id}`} className="font-ui text-xs text-text-tertiary">
                Minutes:seconds.
              </span>
            </label>

            <fieldset className="flex flex-col gap-1">
              <legend className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                Clip window — play part of the track
              </legend>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="start"
                  aria-label="Clip start (minutes:seconds)"
                  {...fieldProps('clipStart', `clip-help-${track.id}`)}
                  className={timeFieldClass('clipStart', 'w-24')}
                  value={clipStart.text}
                  onChange={(e) => clipStart.change(e.target.value)}
                />
                <span aria-hidden className="font-ui text-sm text-text-tertiary">
                  –
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="end"
                  aria-label="Clip end (minutes:seconds)"
                  {...fieldProps('clipEnd', `clip-help-${track.id}`)}
                  className={timeFieldClass('clipEnd', 'w-24')}
                  value={clipEnd.text}
                  onChange={(e) => clipEnd.change(e.target.value)}
                />
              </div>
              <span id={`clip-help-${track.id}`} className="font-ui text-xs text-text-tertiary">
                Start and end as minutes:seconds, for example 0:30 and 2:15. Previews and Live play
                only this part. Leave start blank to begin at 0:00. Leave end blank to follow Track
                length.
              </span>
            </fieldset>

            <label className="flex flex-col gap-1">
              <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                Creator notes
              </span>
              <textarea
                aria-label="Creator notes"
                rows={2}
                className="min-h-20 resize-none rounded-card border border-interactive/30 bg-bg-sunken px-3 py-2 font-ui text-sm text-text-primary"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>

            {/* Advanced — the long tail (cadence, holds, downbeat, placement),
              collapsed by default so the common act reads as scoring the class, not
              filling every field before the shape is visible (design system 09
              §Inspector "score, don't fill"). Native <details>: the inputs stay
              mounted, so the single Save below still commits them while collapsed. */}
            <details ref={advancedRef}>
              <summary className="flex min-h-11 cursor-pointer items-center font-ui text-xs font-semibold uppercase tracking-wide text-interactive hover:text-interactive-hover rf-focus-ring">
                Advanced timing and placement
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <div className="flex flex-col gap-3 sm:flex-row">
                  <label className="flex flex-col gap-1">
                    <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                      RPM
                    </span>
                    <input
                      type="number"
                      min={1}
                      inputMode="numeric"
                      placeholder="—"
                      aria-describedby={`rpm-help-${track.id}`}
                      className="min-h-11 w-32 rounded-control border border-interactive/30 bg-bg-sunken px-3 font-data text-sm text-text-primary sm:rounded-pill"
                      value={rpm}
                      onChange={(e) => setRpm(e.target.value)}
                    />
                    <span
                      id={`rpm-help-${track.id}`}
                      className="font-ui text-xs text-text-tertiary"
                    >
                      Cadence — not derived from BPM
                    </span>
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                      Holds
                    </span>
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      placeholder="—"
                      aria-describedby={`holds-help-${track.id}`}
                      className="min-h-11 w-32 rounded-control border border-interactive/30 bg-bg-sunken px-3 font-data text-sm text-text-primary sm:rounded-pill"
                      value={holdCountVal}
                      onChange={(e) => setHoldCountVal(e.target.value)}
                    />
                    <span
                      id={`holds-help-${track.id}`}
                      className="font-ui text-xs text-text-tertiary"
                    >
                      Hold count for this track
                    </span>
                  </label>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                    Downbeat
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="m:ss"
                    {...fieldProps('downbeat', `downbeat-help-${track.id}`)}
                    className={timeFieldClass('downbeat', 'w-32')}
                    value={downbeat.text}
                    onChange={(e) => downbeat.change(e.target.value)}
                  />
                  <span
                    id={`downbeat-help-${track.id}`}
                    className="font-ui text-xs text-text-tertiary"
                  >
                    {displayBpm
                      ? `Where beat 1 lands. Sets the ${displayBpm} BPM grid for snapping (4/4).`
                      : 'Set a BPM above to enable beat-snapping.'}
                  </span>
                </label>

                {canPlaceFreely && (
                  <label className="flex flex-col gap-1">
                    <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
                      Start at
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="m:ss"
                      {...fieldProps('startAt', `startat-help-${track.id}`)}
                      className={timeFieldClass('startAt', 'w-32')}
                      value={startAt}
                      onChange={(e) => setStartAt(e.target.value)}
                    />
                    <span
                      id={`startat-help-${track.id}`}
                      className="font-ui text-xs text-text-tertiary"
                    >
                      Where this track starts on the class timeline. Gaps are allowed; overlaps are
                      not.
                    </span>
                  </label>
                )}
              </div>
            </details>

            {error && (
              <p id={errorId} role="alert" className="font-ui text-sm text-state-danger">
                {error}
              </p>
            )}

            {/* Whether the panel matches what is stored, said in words next to the
              control that resolves it. Glyph + word, never colour alone (07). */}
            <p
              ref={saveStatusRef}
              tabIndex={-1}
              aria-live="polite"
              className={`flex items-center gap-1.5 font-ui text-xs outline-none rf-focus-ring ${
                dirty
                  ? 'text-state-caution'
                  : justSaved
                    ? 'text-state-positive'
                    : 'text-text-tertiary'
              }`}
            >
              <span aria-hidden className="font-data leading-none">
                {dirty ? '!' : justSaved ? '✓' : '·'}
              </span>
              {dirty
                ? 'Unsaved typing — press Save or Enter to keep it.'
                : justSaved
                  ? 'Saved.'
                  : 'Nothing typed to save. Intensity saves as you pick it.'}
            </p>

            <div className="flex items-center gap-2">
              <button
                ref={saveButtonRef}
                className="min-h-11 rounded-control rf-btn-primary px-4 font-ui text-sm font-semibold text-text-on-accent disabled:opacity-40 sm:rounded-pill"
                onClick={save}
                disabled={busy || !dirty}
              >
                Save
              </button>
              <DestructiveControl className="ml-auto" onClick={() => void remove()} disabled={busy}>
                Remove track
              </DestructiveControl>
            </div>
          </div>

          {/* Choreography anchored to this track — cues + placed moves. Lazy-loaded
              (one shared ChoreographyEditor chunk) behind a Suspense fallback. */}
          <hr className="border-interactive/20" />
          <Suspense
            fallback={<p className="font-ui text-xs text-text-tertiary">Loading choreography…</p>}
          >
            <CuesSection
              classTrackId={track.id}
              durationMs={durationMs}
              bpm={displayBpm}
              beatAnchorMs={track.beatAnchorMs}
              startEntryNonce={startCueEntry}
              focus={
                focus?.kind === 'cue'
                  ? { id: focus.id, anchorMs: focus.anchorMs, nonce: focus.nonce }
                  : null
              }
              onChanged={onChoreographyChanged}
              syncKey={cueSyncKey}
            />
            <MovesSection
              classTrackId={track.id}
              durationMs={durationMs}
              template={template}
              bpm={displayBpm}
              beatAnchorMs={track.beatAnchorMs}
              focus={
                focus?.kind === 'move'
                  ? { id: focus.id, anchorMs: focus.anchorMs, nonce: focus.nonce }
                  : null
              }
              onChanged={onChoreographyChanged}
              onOpenSongsByMove={onOpenSongsByMove}
              syncKey={moveSyncKey}
            />
          </Suspense>
        </>
      )}
    </section>
  );
}

function BuilderMusicPicker({
  userId,
  isAccountCurrent,
  classId,
  classTitle,
  assigningPlanBlock,
  sourcePanelId,
  trackSourceRef,
  pickerOpener,
  onPlaylistImportRefresh,
  manualEntryRef,
  connectionRevision,
  onOpenConnections,
  onAdded,
  onError,
  requestedMode = null,
  requestedModeKey = 0,
  classContents,
  onCheckClass,
}: {
  userId: string;
  isAccountCurrent: () => boolean;
  classId: string;
  classTitle: string;
  assigningPlanBlock: PlanBlockTarget | null;
  sourcePanelId: string;
  trackSourceRef: Ref<HTMLElement>;
  pickerOpener: { current: Element | null };
  onPlaylistImportRefresh: () => void;
  manualEntryRef: Ref<HTMLDetailsElement>;
  connectionRevision: number;
  onOpenConnections: () => void;
  onAdded: (classTrackId?: string) => void;
  onError: (msg: string | null) => void;
  requestedMode?: 'search' | 'playlist' | null;
  requestedModeKey?: number;
  classContents: ClassContents;
  onCheckClass: () => Promise<unknown>;
}) {
  const focusSearch = assigningPlanBlock != null;
  const focusPicker = useCallback(
    (panel: HTMLDivElement | null) => {
      if (!panel) return;
      const active = document.activeElement;
      const opener = pickerOpener.current;
      if (active !== opener && !(active === document.body && !opener?.isConnected)) return;
      const search = focusSearch ? panel.querySelector<HTMLElement>('input[type="search"]') : null;
      (search ?? panel.querySelector<HTMLElement>('button'))?.focus({ preventScroll: focusSearch });
    },
    [focusSearch, pickerOpener],
  );

  return (
    <section
      id={sourcePanelId}
      ref={trackSourceRef}
      role="region"
      aria-label={
        assigningPlanBlock
          ? `Choose music for ${planBlockOptionLabel(assigningPlanBlock)} in ${classTitle}`
          : `Add music to ${classTitle}`
      }
      className="rounded-card border border-border-subtle bg-bg-sunken p-3 outline-none rf-focus-ring"
    >
      <Suspense
        fallback={
          <p role="status" className="font-ui text-sm text-text-secondary">
            Loading music search…
          </p>
        }
      >
        <TrackSearch
          userId={userId}
          isAccountCurrent={isAccountCurrent}
          pickerRef={focusPicker}
          onPlaylistImportRefresh={onPlaylistImportRefresh}
          classId={classId}
          planBlockId={assigningPlanBlock?.id ?? null}
          destinationLabel={assigningPlanBlock ? planBlockOptionLabel(assigningPlanBlock) : null}
          onOpenConnections={onOpenConnections}
          connectionRevision={connectionRevision}
          onAdded={onAdded}
          requestedMode={assigningPlanBlock ? null : requestedMode}
          requestedModeKey={requestedModeKey}
          classContents={classContents}
          onCheckClass={onCheckClass}
        />
      </Suspense>
      {/* Manual entry stays available but de-emphasized (search/import is the
          primary path; 09). For a track a provider can't return, or no creds. */}
      <details ref={manualEntryRef} className="mt-3 border-t border-border-subtle pt-3">
        <summary className="flex min-h-11 cursor-pointer items-center font-ui text-xs font-semibold text-text-secondary hover:text-text-primary">
          Add manually
        </summary>
        <AddTrackForm
          classId={classId}
          planBlockId={assigningPlanBlock?.id ?? null}
          onAdded={onAdded}
          onError={onError}
        />
      </details>
    </section>
  );
}

function AddTrackForm({
  classId,
  planBlockId = null,
  onAdded,
  onError,
}: {
  classId: string;
  planBlockId?: string | null;
  onAdded: (classTrackId?: string) => void;
  onError: (msg: string | null) => void;
}) {
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [duration, setDuration] = useState('3:00');
  const [intensity, setIntensity] = useState<Intensity>('mod');
  const { busy, run } = useAsyncAction(onError);

  return (
    <form
      className="flex flex-col gap-2 border-t border-interactive/20 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim() || !artist.trim()) return;
        const parsedDuration = parseDurationInput(duration);
        if (parsedDuration == null) {
          onError('Enter a positive duration as minutes:seconds, for example 3:45.');
          return;
        }
        onError(null);
        void run(async () => {
          const classTrack = await addTrack(classId, {
            track: {
              title: title.trim(),
              artist: artist.trim(),
              durationMs: parsedDuration,
            },
            intensity,
            ...(planBlockId ? { planBlockId } : {}),
          });
          setTitle('');
          setArtist('');
          onAdded(classTrack.id);
        });
      }}
    >
      <p className="font-ui text-xs uppercase tracking-wide text-text-tertiary">Add a track</p>
      <div className="flex flex-wrap gap-2">
        <input
          className="min-h-11 min-w-0 flex-1 rounded-control border border-interactive/30 bg-bg-sunken px-3 font-ui text-sm text-text-primary sm:rounded-pill"
          placeholder="Title"
          aria-label="Track title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <input
          className="min-h-11 min-w-0 flex-1 rounded-control border border-interactive/30 bg-bg-sunken px-3 font-ui text-sm text-text-primary sm:rounded-pill"
          placeholder="Artist"
          aria-label="Track artist"
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <IntensitySegmentedControl
          value={intensity}
          onChange={setIntensity}
          ariaLabel="Track intensity"
        />
        <input
          className="min-h-11 w-28 rounded-control border border-interactive/30 bg-bg-sunken px-3 font-data text-sm text-text-primary sm:rounded-pill"
          inputMode="numeric"
          placeholder="3:00"
          aria-label="Track duration in minutes and seconds"
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
        />
        <button
          disabled={busy}
          className="ml-auto min-h-11 rounded-control rf-btn-primary px-4 font-ui text-sm font-semibold text-text-on-accent disabled:opacity-50 sm:rounded-pill"
        >
          {busy ? '…' : 'Add track'}
        </button>
      </div>
    </form>
  );
}
