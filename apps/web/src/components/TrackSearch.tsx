/**
 * Track search & import (design system `09`: "building the playlist *is* building
 * the class — a clear path to search/import", "stronger SoundCloud support"). Pick
 * a provider, search, and add a result in one click — the candidate is imported
 * into the caller's library (`POST /providers/track-import`) and attached to the
 * class by `trackId`. No BPM here (manual, per the music rules); album art is the
 * small 44px creative trigger, title/artist + duration carry the row.
 *
 * Backed by the live adapter or the dev mock, transparently (registry decides).
 * States: idle prompt · searching · empty · error · per-row import busy/added.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { providerTrackKey } from '../lib/import-identity.js';
import {
  clearOrderedImport,
  createOrderedImport,
  restoreOrderedImport,
  providerPlacements,
  runOrderedImport,
  URL_IMPORT_PREFIX,
  type OrderedImportSession,
} from '../lib/ordered-import.js';
import {
  createPlaylistImport,
  dismissPlaylistImport,
  getPlaylistImport,
  isUnfinished,
  loadDifferentSongs,
  openSongs,
  placementsByRecording,
  playlistRepeats,
  replacePlaylistImport,
  runPlaylistImport,
  usePlaylistImport,
  useUnfinishedImports,
  type ClassContents,
  type DifferentSong,
} from '../lib/playlist-imports.js';
import {
  PLAYLIST_SONG_BLOCK_CAP,
  providerCapabilities,
  type MusicConnectionView,
  type PlaylistPreviewOccurrence,
  type PlaylistPreviewResponse,
  type ProviderPlaylistSummary,
  type Provider,
  type TrackSearchResult,
} from '@ritmofit/shared';
import {
  addTrack,
  getRunPayload,
  importPlaylist,
  listPlaylistTracks,
  listPlaylists,
  importTrack,
  listConnections,
  listLikesPage,
  searchProvider,
  ApiError,
} from '../lib/api.js';
import { errMessage } from '../lib/errors.js';
import {
  PROVIDER_QUOTA_CODE,
  appendSongPage,
  classifyPlaylistDrillInError,
  classifyProviderLibraryError,
  libraryFailureExplainsItself,
} from '../lib/music-library.js';
import {
  PLAYLIST_LINK_PLACEHOLDER,
  playlistProviderFromUrl,
  spotifyPlaylistLinkError,
} from '../lib/playlist-link.js';
import {
  DEFAULT_PROVIDER,
  PROVIDER_ORDER,
  providerCapabilityTruth,
  providerConnectionState,
  providerLabel,
  providerPlaylistHref,
} from '../lib/providers.js';
import { ConnectionStateMark, musicConnectionMark } from './ConnectionStateMark.js';
import { SourceList, sourceCandidateKey } from './SourceList.js';
import { DifferentSongsPicker, PlaylistSongPicker } from './PlaylistSongPicker.js';
import { PlaylistCautionAlert } from './PlaylistCautionAlert.js';
import { UnfinishedImports } from './UnfinishedImports.js';

/** A stable key for a candidate (provider + provider track id). */
const candidateKey = sourceCandidateKey;

type Mode = 'search' | 'likes' | 'saved_playlists' | 'playlist';

const urlImportAttempts = new Map<string, Promise<boolean>>();

/**
 * Whether the fetch effect can start a catalog read in this mode: a search, or My likes
 * on a provider that has them. It says nothing about the query: an empty search returns
 * earlier in the effect and reads nothing. The paste-a-link tab and a mode the provider
 * cannot serve read nothing from that effect, so it must not mark them as searching
 * (RF-249). The saved playlists tab is handled before this check and is not asked here.
 */
export function startsCatalogRead(mode: Mode, canUseLikes: boolean): boolean {
  return mode === 'search' || (mode === 'likes' && canUseLikes);
}

/**
 * A concise, screen-reader-only summary of the current browse outcome — mirrored
 * from the visible micro-labels plus the result *count* that sighted users read
 * straight off the list. Rendered in an always-mounted `role="status"` region so
 * `aria-live` announces each idle → searching → results / empty transition; the
 * visible labels live outside any live region, so without this the whole
 * searching→results handoff (and how many results arrived) is silent to AT.
 *
 * "No results" keys on a *settled empty array* only (never `results === null`), and
 * a new query resets `results` to null first, so a user mid-typing can't hear a
 * stale count or a premature "No results" before their fetch settles.
 *
 * `likesHasMore` is true while My likes has a next page: the count is then only what
 * has loaded so far, so it never reads as the whole library (RF-242).
 */
export function browseAnnouncement(input: {
  mode: Mode;
  providerName: string;
  query: string;
  searching: boolean;
  results: TrackSearchResult[] | null;
  loadingSavedPlaylists: boolean;
  savedPlaylists: ProviderPlaylistSummary[] | null;
  selectedPlaylist: ProviderPlaylistSummary | null;
  likesHasMore?: boolean;
}): string {
  const {
    mode,
    providerName,
    query,
    searching,
    results,
    loadingSavedPlaylists,
    savedPlaylists,
    selectedPlaylist,
    likesHasMore = false,
  } = input;
  const plural = (n: number) => (n === 1 ? '' : 's');

  // Playlist-URL import has no fetched result list to summarize.
  if (mode === 'playlist') return '';

  // Saved-playlists index (before a playlist is opened).
  if (mode === 'saved_playlists' && !selectedPlaylist) {
    if (loadingSavedPlaylists) return `Loading your ${providerName} playlists…`;
    if (savedPlaylists === null) return ''; // unloaded / error (error → role="alert")
    if (savedPlaylists.length === 0) return `No saved playlists found on ${providerName}.`;
    return `${savedPlaylists.length} saved playlist${plural(savedPlaylists.length)} on ${providerName}.`;
  }

  // Opened playlist still loading its tracks — named, so AT hears which one.
  if (mode === 'saved_playlists' && selectedPlaylist && searching && results === null) {
    return `Loading tracks from ${selectedPlaylist.name}…`;
  }

  // Idle search: nothing typed, nothing fetched.
  if (mode === 'search' && query === '') return '';

  // In-flight — announced before any settled empty/count (a re-fetch nulls results).
  if (searching && results === null) {
    return mode === 'likes' ? `Loading your ${providerName} likes…` : `Searching ${providerName}…`;
  }

  // A partial likes list: what has loaded so far, never the whole library.
  if (mode === 'likes' && likesHasMore && results) {
    const n = results.length;
    return n === 0
      ? `No liked tracks loaded so far from ${providerName}. More remain.`
      : `${n} liked track${plural(n)} loaded so far from ${providerName}. More remain.`;
  }

  // Settled empty *array* only — never results === null.
  if (results && results.length === 0) {
    if (mode === 'likes') return `No liked tracks on ${providerName}.`;
    if (mode === 'saved_playlists') return `This playlist has no tracks.`;
    return `No results for "${query}" on ${providerName}.`;
  }

  // Settled with results — surface the count sighted users read from the list.
  if (results && results.length > 0) {
    const n = results.length;
    if (mode === 'likes') return `${n} liked track${plural(n)} on ${providerName}.`;
    if (mode === 'saved_playlists') return `${n} track${plural(n)} in this playlist.`;
    return `${n} result${plural(n)} for "${query}" on ${providerName}.`;
  }

  return '';
}

/**
 * Why a My likes Load more failed (RF-242), which decides the way out:
 *   - 'reauth': the account needs reconnecting, so the provider's Reconnect shows.
 *   - 'quota': the provider's usage limit is spent (429 PROVIDER_QUOTA_EXCEEDED); a retry
 *     only repeats the 429, so Load more goes away and the sentence says to wait (RF-249).
 *   - 'cursor': the API rejected the cursor (422 "Invalid likes cursor."); the same
 *     cursor will fail again, so the list starts over from its first page.
 *   - 'generic': anything else keeps Load more, which retries the same page.
 */
export type LoadMoreFailure = 'reauth' | 'quota' | 'cursor' | 'generic';

export function classifyLoadMoreFailure(e: unknown): LoadMoreFailure {
  const code = e instanceof ApiError ? e.code : undefined;
  const message = e instanceof Error ? e.message : '';
  if (classifyProviderLibraryError(message, code) === 'reauth') return 'reauth';
  if (code === PROVIDER_QUOTA_CODE) return 'quota';
  if (e instanceof ApiError && e.status === 422) return 'cursor';
  return 'generic';
}

/**
 * Spotify paste-a-link auth failures. The API copy is the alert text. The
 * connections dialog is the reconnect affordance when the shell provides one.
 */
export function isPlaylistImportConnectError(message: string, code?: string): boolean {
  if (code === 'NOT_CONNECTED' || code === 'REAUTH_REQUIRED') return true;
  return /^(re)?connect spotify to import this playlist/i.test(message);
}

export function TrackSearch({
  userId,
  isAccountCurrent,
  classId,
  planBlockId = null,
  destinationLabel = null,
  onAdded,
  onOpenConnections,
  connectionRevision = 0,
  requestedMode = null,
  requestedModeKey = 0,
  classContents,
  onCheckClass,
  pickerRef,
  onPlaylistImportRefresh,
}: {
  userId: string;
  isAccountCurrent?: () => boolean;
  classId: string;
  planBlockId?: string | null;
  /**
   * Where an added song actually lands. Builder passes the plan block when the
   * picker was opened from one; everywhere else this stays null and the
   * destination is the class, as before.
   */
  destinationLabel?: string | null;
  onAdded: (classTrackId?: string) => void;
  onOpenConnections?: () => void;
  connectionRevision?: number;
  /**
   * Class-level entry can open on paste-a-link. A block destination ignores
   * this and stays on search; that picker has no paste tab.
   */
  requestedMode?: Mode | null;
  /** Bump to re-apply `requestedMode` without remounting the picker. */
  requestedModeKey?: number;
  /**
   * What the Builder shows of this class. Saved playlists marks its rows from it, and adds
   * nothing while the details are missing.
   */
  classContents: ClassContents;
  /** Read the class again after its details failed to load. */
  onCheckClass?: () => Promise<unknown>;
  onPlaylistImportRefresh?: () => void;
  pickerRef?: (panel: HTMLDivElement | null) => void;
}) {
  const [provider, setProvider] = useState<Provider>(DEFAULT_PROVIDER);
  const [mode, setMode] = useState<Mode>(requestedMode && !planBlockId ? requestedMode : 'search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TrackSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchRetryKey, setSearchRetryKey] = useState(0);
  const [error, setErrorText] = useState<string | null>(null);
  /**
   * The API code of a catalog search that failed with a sentence of its own, a spent
   * quota or the Spotify allowlist (RF-219, RF-249). `error` is shared with adds and
   * imports, so every write to it replaces this code (`setError`): a caller that has
   * none clears it, and only the search effect passes one, in the same call as its own
   * error, so nothing can sit between the two writes (RF-249).
   */
  const [searchFailureCode, setSearchFailureCode] = useState<string | undefined>();
  const setError = (message: string | null, failureCode?: string) => {
    setErrorText(message);
    setSearchFailureCode(failureCode);
  };
  const searchQuotaSpent =
    mode === 'search' && error !== null && searchFailureCode === PROVIDER_QUOTA_CODE;
  const [libraryErrorCode, setLibraryErrorCode] = useState<string | undefined>();
  const [playlistErrorCode, setPlaylistErrorCode] = useState<string | undefined>();
  // Per-candidate import state: which key is busy, and which keys were added.
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const pendingSongAdds = useRef(new Set<string>());
  const songAddRequest = useRef(0);
  const [addedKeys, setAddedKeys] = useState<Set<string>>(new Set());
  const playlistGeneration = useRef(0);
  const mounted = useRef(true);
  const playlistContext = `${classId}:${planBlockId ?? 'class'}:${provider}:${mode}`;
  const activePlaylistContext = useRef(playlistContext);
  if (activePlaylistContext.current !== playlistContext) {
    activePlaylistContext.current = playlistContext;
    playlistGeneration.current++;
  }
  const importBusy = useRef(false);
  const [playlistUrl, setPlaylistUrl] = useState('');
  const playlistUrlRevision = useRef(0);
  const urlImportBusy = useRef(false);
  const [importingPlaylist, setImportingPlaylist] = useState(false);
  const [reviewKey, setReviewKey] = useState<string>();
  const [urlPreview, setUrlPreview] = useState<{
    url: string;
    generation: number;
    preview: PlaylistPreviewResponse;
    membership: Map<string, string[]>;
    replaceSelection: boolean;
  } | null>(null);
  // The placements shown when the picker opened, by recording. A copy that arrives while it is
  // open wasn't seen, so it settles the song instead of allowing a second copy. Null is closed.
  const [savedSongPicker, setSavedSongPicker] = useState<ReadonlyMap<
    string,
    readonly string[]
  > | null>(null);
  const [savedPlaylists, setSavedPlaylists] = useState<ProviderPlaylistSummary[] | null>(null);
  const [selectedPlaylist, setSelectedPlaylist] = useState<ProviderPlaylistSummary | null>(null);
  const [loadingSavedPlaylists, setLoadingSavedPlaylists] = useState(false);
  const [importingAllFromPlaylist, setImportingAllFromPlaylist] = useState(false);
  // Imports live in their own records (RF-330). This view only points at the ones it shows.
  const [busyImportId, setBusyImportId] = useState<string | null>(null);
  const [bulkImportId, setBulkImportId] = useState<string>();
  const bulkImport = usePlaylistImport(bulkImportId);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  // The list to choose from instead of one unfinished import's songs (RF-308).
  const [differentSongs, setDifferentSongs] = useState<{
    importId: string;
    songs: DifferentSong[];
  } | null>(null);
  const [checkingClass, setCheckingClass] = useState(false);
  // Placements an import here has just accounted for. They stand in until the Builder's
  // next class read arrives, so a placed row never offers Add in between.
  const [justPlaced, setJustPlaced] = useState<{
    contents: ClassContents;
    placements: { key: string; id: string }[];
  } | null>(null);
  const latestContents = useRef(classContents);
  latestContents.current = classContents;
  const playlistActionRef = useRef<HTMLButtonElement>(null);
  const savedPlaylistsToggleRef = useRef<HTMLButtonElement>(null);
  const refocusSavedPlaylists = useRef(false);
  const unfinishedImports = useUnfinishedImports(userId, classId).filter(
    (record) => !planBlockId || record.planBlockId === planBlockId,
  );
  // Bumped by the playlist-index "Try again" affordance to re-run the list fetch.
  const [reloadKey, setReloadKey] = useState(0);
  // Guards against a stale async fetch overwriting a newer one's results.
  const reqId = useRef(0);
  const pendingLikesFirstPage = useRef<number | null>(null);
  // "My likes" paging (RF-149, reusing RF-132's client): the next page's cursor
  // (null on the last page), a Load more in flight, and a Load more failure that
  // keeps the rows already loaded. A Load more belongs to the generation of the
  // first page it continues, so a provider, mode or class switch drops it.
  const [likesNext, setLikesNext] = useState<string | null>(null);
  const [loadingMoreLikes, setLoadingMoreLikes] = useState(false);
  // RF-242: a reconnect or a rejected cursor needs a different way out than a retry.
  const [loadMoreLikesError, setLoadMoreLikesError] = useState<{
    kind: LoadMoreFailure;
    message: string;
  } | null>(null);
  const loadingMoreLikesRef = useRef(false);
  const likesPageGeneration = useRef(0);
  // RF-249: the footer under the likes list (Load more and its way outs), the My likes
  // toggle, and whether a Load more tap started with focus on the footer. When the tap
  // removes the control that held focus (an expired account, a rejected cursor, a spent
  // quota, the last page), focus moves on instead of falling to the page.
  const likesFooterRef = useRef<HTMLDivElement>(null);
  const likesToggleRef = useRef<HTMLButtonElement>(null);
  const refocusLikes = useRef(false);
  // Provider connection readiness — surfaced proactively so "search my Spotify"
  // reflects an expired/absent account *before* a failed likes fetch (audit #7,
  // cross-surface provider coherence). Best-effort: a failed fetch just hides it.
  const [connections, setConnections] = useState<MusicConnectionView[] | null>(null);
  // A library endpoint can discover token expiry before the connection summary
  // refreshes. Keep that provider on expired truth until reconnect/reload verifies it.
  const [libraryReauthProvider, setLibraryReauthProvider] = useState<Provider | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  // Connection reads share one generation so a slow first snapshot cannot
  // overwrite the reread that follows a Spotify paste.
  const connectionFetchGen = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      playlistGeneration.current++;
    };
  }, []);
  useEffect(() => {
    // A row's pending marker belongs to the browsing context that submitted it.
    // Its write may finish later, but must not lock a row in the next context.
    setImportingKey(null);
  }, [playlistContext]);
  useEffect(() => {
    setSelectedPlaylist(null);
    setResults(null);
    setAddedKeys(new Set());
    setSearching(false);
    setBulkImportId(undefined);
    setDifferentSongs(null);
    setImportNotice(null);
    setError(null);
    // A first page still in flight belonged to the rows just cleared, so it must not
    // pass its `id === reqId.current` guard and land in the new class's list (RF-249).
    reqId.current++;
    // The likes paging belonged to the rows just cleared (RF-149).
    likesPageGeneration.current++;
    loadingMoreLikesRef.current = false;
    setLikesNext(null);
    setLoadingMoreLikes(false);
    setLoadMoreLikesError(null);
  }, [classId, planBlockId]);
  useEffect(() => {
    const gen = ++connectionFetchGen.current;
    // A pending read used the previous connection. Restart the first page, or
    // let Load more retry the cursor that still belongs to the displayed rows.
    if (pendingLikesFirstPage.current === reqId.current) {
      reqId.current++;
      setSearchRetryKey((key) => key + 1);
    }
    if (loadingMoreLikesRef.current) {
      likesPageGeneration.current++;
      loadingMoreLikesRef.current = false;
      setLoadingMoreLikes(false);
    }
    let alive = true;
    setLibraryReauthProvider(null);
    void (async () => {
      try {
        const c = await listConnections();
        if (!alive || gen !== connectionFetchGen.current) return;
        setConnections(c);
        setConnectionStatus('ready');
      } catch {
        // Best-effort: readiness is a hint, not a blocker for catalog search.
        if (alive && gen === connectionFetchGen.current) setConnectionStatus('error');
      }
    })();
    return () => {
      alive = false;
    };
  }, [connectionRevision]);
  // Paste preview refreshes a still-valid Spotify grant and stores a new
  // access-token expiry. This snapshot was loaded before that write.
  const reloadSpotifyConnectionSnapshot = () => {
    const gen = ++connectionFetchGen.current;
    void (async () => {
      try {
        const next = await listConnections();
        if (!mounted.current || gen !== connectionFetchGen.current) return;
        setConnections(next);
        setConnectionStatus('ready');
        setLibraryReauthProvider((current) => (current === 'spotify' ? null : current));
      } catch {
        // Leave the snapshot already on screen. A failed reread is not a new expiry.
      }
    })();
  };
  const connection = connections?.find((row) => row.provider === provider);
  const effectiveConnection =
    connection && libraryReauthProvider === provider
      ? { ...connection, reauthRequired: true }
      : connection;
  const connectionState =
    libraryReauthProvider === provider
      ? 'expired'
      : connections
        ? providerConnectionState(provider, effectiveConnection, Date.now())
        : null;
  const providerTruth = providerCapabilityTruth(
    provider,
    effectiveConnection,
    Date.now(),
    connectionStatus === 'ready'
      ? 'verified'
      : connectionStatus === 'loading'
        ? 'checking'
        : 'unverified',
  );
  const connectionMark = musicConnectionMark(connectionStatus, connectionState ?? 'disconnected');

  // "My likes" reads the caller's connected account; only providers with a
  // per-user integration support it. Catalog search stays available for all.
  const canUseLikes = providerCapabilities[provider].userLikes;
  const canImportPlaylist = providerCapabilities[provider].playlistImport;
  const canBrowseSavedPlaylists = providerCapabilities[provider].savedPlaylists;

  // Class workspace asks for paste-a-link (or search) without remounting. A plan
  // block never receives the paste tab, so ignore the request there.
  useEffect(() => {
    if (!requestedMode || planBlockId) return;
    setMode(requestedMode);
  }, [requestedMode, requestedModeKey, planBlockId]);

  // If the selected provider can't serve the current mode, fall back to catalog
  // search so we never fire a request that would 501.
  useEffect(() => {
    if (mode === 'likes' && !canUseLikes) setMode('search');
    if (mode === 'playlist' && (!canImportPlaylist || planBlockId)) setMode('search');
    if (mode === 'saved_playlists' && !canBrowseSavedPlaylists) setMode('search');
  }, [mode, canUseLikes, canImportPlaylist, canBrowseSavedPlaylists, planBlockId]);

  // Fetch results on (mode, provider, query). Search debounces and clears on an
  // empty query; "My likes" fetches the caller's liked tracks (spends their token).
  useEffect(() => {
    const q = query.trim();
    // Any new read (mode, provider, query or retry) ends the likes paging that
    // belonged to the rows on screen (RF-149).
    likesPageGeneration.current++;
    loadingMoreLikesRef.current = false;
    setLikesNext(null);
    setLoadingMoreLikes(false);
    setLoadMoreLikesError(null);
    if (mode === 'search' && q === '') {
      // Invalidate any in-flight request: bumping the generation makes a late
      // response fail its `id === reqId.current` guard, so a search that resolves
      // after the field was cleared can't repopulate stale results.
      reqId.current++;
      setResults(null);
      setSearching(false);
      setError(null);
      setLibraryErrorCode(undefined);
      return;
    }
    if (mode === 'saved_playlists') {
      // Saved playlists load in their own effect below, but opening them still ends
      // the read in flight: a late likes or search page would otherwise pass the
      // `id === reqId.current` guard and land in the playlists view, replacing an
      // open playlist's rows and clearing its error, loading or reconnect state
      // (RF-241). That read's `finally` no longer clears `searching`, so do it here.
      reqId.current++;
      setSearching(false);
      return;
    }
    if (!startsCatalogRead(mode, canUseLikes)) {
      // Nothing to read: the paste-a-link tab imports from its own button, and a mode the
      // provider cannot serve is switched to search by the reset effect. Mark nothing as
      // searching, since no request would ever clear the flag, and still end any read in
      // flight from before, so a late response cannot land here (RF-249).
      reqId.current++;
      setSearching(false);
      setError(null);
      return;
    }
    const id = ++reqId.current;
    if (mode === 'search') setResults(null);
    setSearching(true);
    setError(null);
    const isCurrent = () => mounted.current && id === reqId.current;
    const run = async () => {
      try {
        // Likes arrive in pages (RF-132); the first page carries the next cursor.
        const page =
          mode === 'likes'
            ? await listLikesPage(provider)
            : { items: await searchProvider(provider, q), nextCursor: null };
        if (isCurrent()) {
          setResults(page.items);
          setLikesNext(page.nextCursor);
          setError(null);
          setLibraryErrorCode(undefined);
          if (mode === 'likes') {
            setLibraryReauthProvider((current) => (current === provider ? null : current));
          }
        }
      } catch (e) {
        if (isCurrent()) {
          const message = (e as Error).message;
          const apiCode = e instanceof ApiError ? e.code : undefined;
          const code = mode === 'likes' ? apiCode : undefined;
          const reauth =
            mode === 'likes' && classifyProviderLibraryError(message, code) === 'reauth';
          // A spent quota or the Spotify allowlist already says why and what to do
          // (RF-219, RF-249); anything else stays the generic sentence.
          const explained =
            mode === 'search'
              ? libraryFailureExplainsItself(apiCode)
              : apiCode === PROVIDER_QUOTA_CODE;
          const sentence =
            reauth || explained
              ? errMessage(e)
              : mode === 'likes'
                ? `Couldn’t load your ${providerLabel(provider)} likes.`
                : `Couldn’t search ${providerLabel(provider)} right now. Try again.`;
          setResults(null);
          setError(sentence, mode === 'search' && explained ? apiCode : undefined);
          setLibraryErrorCode(code);
          if (reauth) {
            setLibraryReauthProvider(provider);
          }
        }
      } finally {
        if (pendingLikesFirstPage.current === id) pendingLikesFirstPage.current = null;
        if (isCurrent()) setSearching(false);
      }
    };
    // Likes need no debounce; search waits for typing to settle.
    if (mode === 'likes') {
      pendingLikesFirstPage.current = id;
      void run();
      return () => {
        if (pendingLikesFirstPage.current === id) pendingLikesFirstPage.current = null;
      };
    }
    if (mode === 'search') {
      const t = setTimeout(run, 300);
      return () => clearTimeout(t);
    }
  }, [
    mode,
    query,
    provider,
    canUseLikes,
    canBrowseSavedPlaylists,
    searchRetryKey,
    // The effect that clears the rows when the class or plan block changes runs first,
    // so this one reads the page again (RF-249). Otherwise My likes stayed empty.
    classId,
    planBlockId,
  ]);

  // Load more liked songs (RF-149): the next page of the same likes read, appended
  // without duplicates. A failure keeps the rows already loaded and says so; an
  // expired account also flips the provider to its Reconnect state (RF-242).
  const loadMoreLikes = async () => {
    const cursor = likesNext;
    if (mode !== 'likes' || cursor == null || loadingMoreLikesRef.current) return;
    const generation = likesPageGeneration.current;
    const current = () => mounted.current && generation === likesPageGeneration.current;
    loadingMoreLikesRef.current = true;
    refocusLikes.current = likesFooterRef.current?.contains(document.activeElement) ?? false;
    setLoadingMoreLikes(true);
    setLoadMoreLikesError(null);
    try {
      const page = await listLikesPage(provider, { cursor });
      if (!current()) return;
      setResults((loaded) => appendSongPage(loaded ?? [], page.items));
      setLikesNext(page.nextCursor);
    } catch (e) {
      if (!current()) return;
      const kind = classifyLoadMoreFailure(e);
      setLoadMoreLikesError({ kind, message: errMessage(e) });
      if (kind === 'reauth') setLibraryReauthProvider(provider);
    } finally {
      if (current()) {
        loadingMoreLikesRef.current = false;
        setLoadingMoreLikes(false);
      }
    }
  };

  // A rejected cursor can't be retried, so start My likes again from its first page
  // (RF-242). The fetch effect ends this paging and reads the first page afresh.
  const restartLikes = () => {
    // The tap removes Start again with the rest of the list, so focus moves to the
    // My likes toggle that opened it rather than to the page (RF-249).
    if (likesFooterRef.current?.contains(document.activeElement)) likesToggleRef.current?.focus();
    setResults(null);
    setSearchRetryKey((key) => key + 1);
  };

  // After a Load more tap settles, put focus where the tap left it: the control that
  // replaced Load more (Manage connections, Start again), or the My likes toggle when
  // only a sentence replaced it or the list ended (RF-249). Focusing the footer itself
  // would wrap role=alert and announce the sentence twice. A control that kept focus,
  // or focus moved on purpose, is left alone.
  useEffect(() => {
    if (!refocusLikes.current || loadingMoreLikes) return;
    refocusLikes.current = false;
    const active = document.activeElement;
    // A removed control drops focus to the body, or in some browsers to the root element.
    if (active && active !== document.body && active !== document.documentElement) return;
    const footer = likesFooterRef.current;
    (
      footer?.querySelector<HTMLElement>('button:not(:disabled)') ?? likesToggleRef.current
    )?.focus();
  }, [loadingMoreLikes, likesNext, loadMoreLikesError, results]);

  useEffect(() => {
    if (mode !== 'saved_playlists') return;
    if (!canBrowseSavedPlaylists) return;
    setSelectedPlaylist(null);
    setResults(null);
    setBulkImportId(undefined);
    setImportNotice(null);
    setLoadingSavedPlaylists(true);
    setError(null);
    setLibraryErrorCode(undefined);
    let alive = true;
    void (async () => {
      try {
        const rows = await listPlaylists(provider);
        if (!alive) return;
        setSavedPlaylists(rows);
        setLibraryReauthProvider((current) => (current === provider ? null : current));
      } catch (e) {
        if (!alive) return;
        const message = errMessage(e);
        const code = e instanceof ApiError ? e.code : undefined;
        const kind = classifyPlaylistDrillInError(message, code);
        setSavedPlaylists(null);
        setError(
          kind !== 'generic' || libraryFailureExplainsItself(code)
            ? message
            : `Couldn’t load your ${providerLabel(provider)} playlists.`,
        );
        setLibraryErrorCode(code);
        if (kind === 'reauth') {
          setLibraryReauthProvider(provider);
        }
      } finally {
        if (alive) setLoadingSavedPlaylists(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [mode, provider, canBrowseSavedPlaylists, reloadKey]);

  const openSavedPlaylist = async (playlist: ProviderPlaylistSummary) => {
    const generation = ++playlistGeneration.current;
    const isCurrent = () => mounted.current && generation === playlistGeneration.current;
    setSelectedPlaylist(playlist);
    setSearching(true);
    setError(null);
    setLibraryErrorCode(undefined);
    setResults(null);
    setAddedKeys(new Set());
    setBulkImportId(undefined);
    setImportNotice(null);
    try {
      const candidates = await listPlaylistTracks(provider, playlist.playlistId);
      if (!isCurrent()) return;
      setResults(candidates);
      setLibraryReauthProvider((current) => (current === provider ? null : current));
    } catch (e) {
      if (!isCurrent()) return;
      const message = errMessage(e);
      const code = e instanceof ApiError ? e.code : undefined;
      setError(message);
      setLibraryErrorCode(code);
      if (classifyPlaylistDrillInError(message, code) === 'reauth') {
        setLibraryReauthProvider(provider);
      }
      setResults(null);
    } finally {
      if (isCurrent()) setSearching(false);
    }
  };

  // Which rows of the open playlist the class already accounts for. Repeats count copy for
  // copy: one copy in the class marks one of two repeated rows. Null means nobody knows.
  const knownPlacements = useMemo(() => {
    if (!classContents.copies) return null;
    const known = new Map(placementsByRecording(classContents.copies, planBlockId));
    if (justPlaced?.contents === classContents) {
      for (const { key, id } of justPlaced.placements) {
        const ids = known.get(key) ?? [];
        if (!ids.includes(id)) known.set(key, [...ids, id]);
      }
    }
    return known;
  }, [classContents, justPlaced, planBlockId]);
  const placementsOf = (
    candidate: TrackSearchResult,
    placements: ReadonlyMap<string, readonly string[]> | null = knownPlacements,
  ) => placements?.get(providerTrackKey(candidate.provider, candidate.providerTrackId)) ?? [];
  const rowKey = (candidate: TrackSearchResult, index: number) =>
    `${candidateKey(candidate)}:${index}`;
  const inClassRows = new Set<string>();
  if (selectedPlaylist && results) {
    const seen = new Map<string, number>();
    results.forEach((candidate, index) => {
      const key = providerTrackKey(candidate.provider, candidate.providerTrackId);
      const nth = (seen.get(key) ?? 0) + 1;
      seen.set(key, nth);
      if (nth <= placementsOf(candidate).length) inClassRows.add(rowKey(candidate, index));
    });
  }

  /** Run one saved-playlist action at a time, then show what it found. */
  const runImportAction = async (
    id: string,
    action: () => Promise<{
      message: string | null;
      placementIds: string[] | null;
      /** The import that replaced this one. */
      nextId?: string;
      /** A list to choose from is open now. */
      listOpen?: boolean;
    }>,
    single = false,
  ) => {
    if (importBusy.current) return;
    importBusy.current = true;
    refocusSavedPlaylists.current = true;
    const placedBefore = new Set(
      getPlaylistImport(id)?.songs.flatMap((song) => (song.state === 'placed' ? [song.id] : [])),
    );
    setBusyImportId(id);
    setImportingAllFromPlaylist(true);
    setImportNotice(null);
    try {
      const { message, placementIds, nextId, listOpen } = await action();
      const record = getPlaylistImport(nextId ?? id);
      if (!record) return;
      // Replacing an import can first confirm that some of its own songs were placed.
      const songs = [...(nextId ? (getPlaylistImport(id)?.songs ?? []) : []), ...record.songs];
      const attached = mounted.current && activePlaylistContext.current === playlistContext;
      const placed = songs.filter((song) => song.state === 'placed' && !placedBefore.has(song.id));
      const contents = latestContents.current;
      const unseen = placementIds?.some((placement) => !contents.trackIds.has(placement)) ?? false;
      if (attached) {
        const accounted = songs.flatMap((song) => {
          const placement =
            song.state === 'placed' && !song.deleted
              ? song.id
              : song.state === 'covered'
                ? song.coveredBy
                : undefined;
          const { provider, providerTrackId } = song.candidate;
          return placement
            ? [{ key: providerTrackKey(provider, providerTrackId), id: placement }]
            : [];
        });
        setJustPlaced((current) => ({
          contents,
          placements: [...(current?.contents === contents ? current.placements : []), ...accounted],
        }));
        setAddedKeys((current) => new Set([...current, ...placed.map((song) => song.id)]));
        // An unfinished import says why in its own panel.
        if (message && !isUnfinished(record)) setImportNotice(message);
      }
      // In a plan block, the Builder answers `onAdded` by moving to the next empty block, which
      // closes what this one shows. Stay while there is something left to do or to say here.
      const stay = planBlockId != null && (listOpen || message != null || isUnfinished(record));
      if (attached && placed.length > 0 && !stay) onAdded(single ? placed[0]!.id : undefined);
      // The class holds songs the Builder isn't showing yet, or this picker has moved on.
      else if (placed.length > 0 || unseen) onPlaylistImportRefresh?.();
    } finally {
      importBusy.current = false;
      if (mounted.current) {
        setBusyImportId(null);
        setImportingAllFromPlaylist(false);
      }
    }
  };

  const runImport = (id: string, single = false) =>
    runImportAction(
      id,
      async () => {
        const { error: message, placementIds } = await runPlaylistImport(id, { isAccountCurrent });
        return { message, placementIds };
      },
      single,
    );

  const retryImport = (id: string) => {
    setBulkImportId(undefined);
    void runImport(id);
  };

  const dismissImport = (id: string) => {
    setBulkImportId(undefined);
    void runImportAction(id, async () => {
      const { message } = await dismissPlaylistImport(id, isAccountCurrent);
      return { message, placementIds: null };
    });
  };

  /** List the playlist for an unfinished import, with its unfinished songs checked. */
  const chooseDifferentSongs = (id: string) => {
    if (importBusy.current) return;
    setBulkImportId(undefined);
    void runImportAction(id, async () => {
      const { songs, message, placementIds } = await loadDifferentSongs(id, isAccountCurrent);
      const attached = mounted.current && activePlaylistContext.current === playlistContext;
      if (attached && songs) setDifferentSongs({ importId: id, songs });
      // Confirming finished it, so there is nothing left to replace.
      else if (attached && !message) setBulkImportId(id);
      return { message, placementIds, listOpen: songs != null };
    });
  };

  const importDifferentSongs = (id: string, chosen: DifferentSong[]) => {
    setDifferentSongs(null);
    void runImportAction(id, async () => {
      const { id: nextId, message } = await replacePlaylistImport(id, chosen, isAccountCurrent);
      if (!nextId) return { message, placementIds: null };
      if (mounted.current && activePlaylistContext.current === playlistContext)
        setBulkImportId(nextId);
      const outcome = await runPlaylistImport(nextId, { isAccountCurrent });
      return { message: outcome.error, placementIds: outcome.placementIds, nextId };
    });
  };

  /** Ask for these rows of the open playlist, in playlist order. */
  const importRows = (
    indexes: readonly number[],
    songBlocks: boolean,
    seen: ReadonlyMap<string, readonly string[]> | null = knownPlacements,
  ) => {
    if (importBusy.current || !results || !knownPlacements || !selectedPlaylist) return;
    const repeats = playlistRepeats(results);
    const { id } = createPlaylistImport({
      userId,
      classId,
      planBlockId,
      songBlocks,
      sourcePlaylist: selectedPlaylist,
      // The copies shown now were seen when choosing, so they never settle these songs.
      songs: indexes.map((index) => ({
        candidate: results[index]!,
        repeat: repeats[index],
        confirmedPlacementIds: placementsOf(results[index]!, seen),
      })),
    });
    setBulkImportId(songBlocks ? id : undefined);
    void runImport(id, !songBlocks);
  };

  const importAll = () => {
    if (planBlockId || !results?.length || importingAllFromPlaylist || !knownPlacements) return;
    if (results.length > PLAYLIST_SONG_BLOCK_CAP || inClassRows.size > 0) {
      setSavedSongPicker(knownPlacements);
      return;
    }
    importRows(
      results.map((_, index) => index),
      true,
    );
  };

  const checkClass = async () => {
    if (checkingClass || !onCheckClass) return;
    refocusSavedPlaylists.current = true;
    setCheckingClass(true);
    try {
      await onCheckClass();
    } finally {
      if (mounted.current) setCheckingClass(false);
    }
  };

  // Retry, Dismiss and Try again can remove the control that was tapped. Keep focus in the
  // picker instead of letting it fall to the page.
  useEffect(() => {
    if (!refocusSavedPlaylists.current || importingAllFromPlaylist || checkingClass) return;
    refocusSavedPlaylists.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return;
    const action = playlistActionRef.current;
    (action && !action.disabled ? action : savedPlaylistsToggleRef.current)?.focus();
  }, [importingAllFromPlaylist, checkingClass]);

  const add = async (candidate: TrackSearchResult, index: number) => {
    if (importBusy.current || importingAllFromPlaylist) return;
    if (selectedPlaylist) {
      importRows([index], false);
      return;
    }
    const key = candidateKey(candidate);
    const generation = playlistGeneration.current;
    // Browse changes invalidate presentation, but the pending write still owns
    // this destination/song until it settles. A different destination is independent.
    const operationKey = `${classId}:${planBlockId ?? 'class'}:${key}`;
    if (pendingSongAdds.current.has(operationKey)) return;
    pendingSongAdds.current.add(operationKey);
    const request = ++songAddRequest.current;
    const isCurrent = () => mounted.current && generation === playlistGeneration.current;
    setImportingKey(key);
    setError(null);
    try {
      const track = await importTrack(candidate.provider, candidate.providerTrackId);
      const classTrack = await addTrack(classId, {
        trackId: track.id,
        intensity: 'mod',
        ...(planBlockId ? { planBlockId } : {}),
      });
      if (isCurrent()) {
        setAddedKeys((prev) => new Set(prev).add(key));
        onAdded(classTrack.id);
      }
    } catch (e) {
      if (isCurrent()) setError(errMessage(e));
    } finally {
      pendingSongAdds.current.delete(operationKey);
      if (mounted.current && request === songAddRequest.current) setImportingKey(null);
    }
  };

  const urlImportKey = (url: string) =>
    `${URL_IMPORT_PREFIX}${encodeURIComponent(userId)}:${classId}:${url}`;

  const createUrlImport = (url: string, occurrences: PlaylistPreviewOccurrence[]) => {
    const candidates = occurrences.map((occurrence) => ({
      provider: occurrence.provider,
      providerTrackId: occurrence.providerTrackId,
      providerUri: null,
      title: occurrence.title.trim() || `Song ${occurrence.index + 1}`,
      artist: occurrence.artist.trim() || 'Unknown artist',
      albumArtUrl: null,
      durationMs: occurrence.durationMs,
    }));
    return { ...createOrderedImport(candidates), storageKey: urlImportKey(url) };
  };

  const runUrlImport = async (
    url: string,
    prepare: (
      isCurrent: () => boolean,
      saved: OrderedImportSession | null,
    ) => Promise<OrderedImportSession | undefined>,
    fresh = false,
  ) => {
    if (urlImportBusy.current) return;
    urlImportBusy.current = true;
    const generation = playlistGeneration.current;
    const revision = playlistUrlRevision.current;
    const isCurrent = () =>
      mounted.current &&
      generation === playlistGeneration.current &&
      isAccountCurrent?.() !== false;
    const storageKey = urlImportKey(url);
    let attempt: Promise<boolean> | undefined;
    setImportingPlaylist(true);
    setUrlPreview(null);
    setReviewKey(undefined);
    setError(null);
    setPlaylistErrorCode(undefined);
    try {
      // A dismissed picker can still own this receipt. Read it only after the
      // previous attempt has finished writing or clearing it.
      let finished = false;
      let previous = urlImportAttempts.get(storageKey);
      while (previous && isCurrent()) {
        finished = await previous.catch(() => false);
        if (finished) break;
        previous = urlImportAttempts.get(storageKey);
      }
      if (!isCurrent()) return;
      if (!finished) {
        attempt = (async () => {
          const saved = restoreOrderedImport(storageKey);
          const session =
            saved && (saved.pending || (!fresh && !saved.completed))
              ? saved
              : await prepare(isCurrent, saved);
          if (!session || !isCurrent()) return false;
          const previouslyAdded = new Set(
            session.entries.filter((entry) => entry.added).map((entry) => entry.id),
          );
          const { error, reviewable, membershipChanged } = await runOrderedImport(
            classId,
            session,
            {
              expectedUserId: userId,
              isAccountCurrent,
              recoverTransport: () => !isCurrent(),
            },
          );
          // A retry can replace a deleted placement while the total stays the same.
          const placementsChanged = session.entries.some(
            (entry) => entry.added !== previouslyAdded.has(entry.id),
          );
          const attached = isCurrent();
          if (session.pending || (!attached && (!error || placementsChanged))) {
            // Reconcile uncertain and dismissed writes without clearing the
            // receipt or announcing an unconfirmed placement as added.
            onPlaylistImportRefresh?.();
          } else if (attached && error && placementsChanged) {
            onAdded();
          }
          if (membershipChanged && isCurrent() && revision === playlistUrlRevision.current) {
            // The write was definitively refused. Offer the unresolved selection
            // from its receipt even when the original provider URL is unavailable.
            setReviewKey(storageKey);
            const placements = (await getRunPayload(classId)).tracks;
            if (!isCurrent() || revision !== playlistUrlRevision.current) return false;
            const entries = session.entries.filter((entry) => !entry.added && !entry.removed);
            const membership = providerPlacements(placements, entries);
            setUrlPreview({
              url,
              generation,
              membership,
              replaceSelection: true,
              preview: {
                occurrences: entries.map(({ candidate }, index) => ({ ...candidate, index })),
              },
            });
          }
          if (error && isCurrent()) {
            setError(error);
            if (reviewable) setReviewKey(storageKey);
          }
          return !error;
        })();
        urlImportAttempts.set(storageKey, attempt);
        finished = await attempt;
      }
      if (finished && isCurrent()) {
        // Keep a dismissed completion until the same URL can be reviewed again.
        if (attempt) clearOrderedImport(storageKey);
        // The field stays editable while checking. Clear only the submitted draft.
        if (revision === playlistUrlRevision.current) setPlaylistUrl('');
        onAdded();
      }
    } catch (e) {
      if (!isCurrent()) return;
      if (fresh && !restoreOrderedImport(storageKey)?.pending) setReviewKey(storageKey);
      if (e instanceof ApiError && (e.code === 'PROVIDER_TIMEOUT' || e.status === 504)) {
        setError('The playlist took too long to load. Try again.');
      } else {
        setPlaylistErrorCode(e instanceof ApiError ? e.code : undefined);
        setError(errMessage(e));
      }
    } finally {
      if (attempt) urlImportAttempts.delete(storageKey);
      urlImportBusy.current = false;
      if (mounted.current) setImportingPlaylist(false);
    }
  };

  const importList = async (fresh = false) => {
    const url = playlistUrl.trim();
    if (!url || urlImportBusy.current) return;
    // A Spotify playlist id with the wrong shape never reaches the provider.
    // A well-shaped id, including an editorial playlist, still does: a 403
    // arrives as the ownership sentence, and a provider outage stays an outage.
    const linkError = spotifyPlaylistLinkError(url);
    if (linkError) {
      setUrlPreview(null);
      setPlaylistErrorCode(undefined);
      setError(linkError);
      return;
    }
    const generation = playlistGeneration.current;
    const revision = playlistUrlRevision.current;
    await runUrlImport(
      url,
      async (isCurrent, saved) => {
        const preview = await importPlaylist(classId, url);
        if (
          mounted.current &&
          preview.occurrences.some((occurrence) => occurrence.provider === 'spotify')
        ) {
          reloadSpotifyConnectionSnapshot();
        }
        if (!isCurrent()) return;
        // A receipt records the write, and the Builder may still be refreshing.
        // Use the Worker's current placements for both selection and row labels.
        const placements = (await getRunPayload(classId)).tracks;
        const membership = providerPlacements(placements);
        if (!isCurrent()) return;
        const hasDuplicate = preview.occurrences.some((occurrence) =>
          membership.has(providerTrackKey(occurrence.provider, occurrence.providerTrackId)),
        );
        if (
          fresh ||
          saved?.completed ||
          preview.occurrences.length > PLAYLIST_SONG_BLOCK_CAP ||
          hasDuplicate
        ) {
          if (revision === playlistUrlRevision.current) {
            setUrlPreview({
              url,
              generation,
              preview,
              membership,
              replaceSelection: fresh,
            });
            if (fresh) setReviewKey(urlImportKey(url));
          }
          return;
        }
        return createUrlImport(url, preview.occurrences);
      },
      fresh,
    );
  };

  const confirmUrlPreview = async (ids: string[]) => {
    if (!urlPreview || urlPreview.generation !== playlistGeneration.current) return;
    const { url, preview } = urlPreview;
    const chosen = preview.occurrences.filter((occurrence) =>
      ids.includes(`${occurrence.providerTrackId}:${occurrence.index}`),
    );
    await runUrlImport(
      url,
      async () => {
        const session = createUrlImport(url, chosen);
        for (const entry of session.entries) {
          const { provider, providerTrackId } = entry.candidate;
          entry.confirmedPlacementIds = urlPreview.membership.get(
            providerTrackKey(provider, providerTrackId),
          );
        }
        return session;
      },
      urlPreview.replaceSelection,
    );
  };

  // Screen-reader summary of the browse outcome — see browseAnnouncement.
  const announcement = browseAnnouncement({
    mode,
    providerName: providerLabel(provider),
    query: query.trim(),
    searching,
    results,
    loadingSavedPlaylists,
    savedPlaylists,
    selectedPlaylist,
    likesHasMore: likesNext != null,
  });
  // Load more's way out (RF-242): Reconnect while the account is expired, Start
  // again for a rejected cursor, otherwise Load more retries the same page.
  const loadMoreNeedsReconnect =
    loadMoreLikesError?.kind === 'reauth' && connectionState === 'expired';
  const loadMoreCursorRejected = loadMoreLikesError?.kind === 'cursor';
  // A spent quota keeps no Load more: a retry only repeats the 429 (RF-249).
  const loadMoreQuotaSpent = loadMoreLikesError?.kind === 'quota';
  const canLoadMoreLikes =
    likesNext != null && !loadMoreNeedsReconnect && !loadMoreCursorRejected && !loadMoreQuotaSpent;
  const loadMoreGenericError = loadMoreLikesError?.kind === 'generic' ? loadMoreLikesError : null;
  const chooseSongs = inClassRows.size > 0;
  const bulkImportOutcome = (() => {
    if (!bulkImport || importingAllFromPlaylist || isUnfinished(bulkImport)) return null;
    const total = bulkImport.songs.length;
    const count = (state: string) => bulkImport.songs.filter((song) => song.state === state).length;
    const placed = count('placed');
    const covered = count('covered');
    const tracks = `${total} ${total === 1 ? 'track' : 'tracks'}`;
    if (placed === total) return `Added all ${tracks}.`;
    if (placed + covered < total) return null;
    return `Added ${placed} of ${tracks}. ${covered} ${covered === 1 ? 'was' : 'were'} already in this class.`;
  })();

  // Catalog, likes, and playlist drill-in all consume the same source-list rows
  // that Music uses. Builder supplies the immediate-import destination contract.
  const renderTrackList = (list: TrackSearchResult[]) => (
    <SourceList
      tracks={list}
      action={{
        kind: 'import',
        addedKeys: selectedPlaylist ? inClassRows : addedKeys,
        keyFor: selectedPlaylist ? rowKey : undefined,
        busyKey: importingKey,
        bulkBusy: importingAllFromPlaylist,
        paused: selectedPlaylist !== null && !knownPlacements,
        addedLabel: selectedPlaylist ? 'In class' : 'Added',
        onAdd: (candidate, index) => void add(candidate, index),
      }}
    />
  );

  // Drill-in failure, classified so an expected limitation (you don't own this
  // playlist / must reconnect) reads as calm caution with no retry, while a genuine
  // load failure reads as danger with a retry. All keep role="alert" (announced on
  // the user's Open click). See classifyPlaylistDrillInError.
  const renderDrillInError = (selected: ProviderPlaylistSummary, message: string) => {
    const kind = classifyPlaylistDrillInError(message, libraryErrorCode);
    if (kind === 'generic') {
      return (
        <p role="alert" className="flex flex-col gap-1 font-ui text-sm text-state-danger">
          <span>{message}</span>
          <button
            type="button"
            onClick={() => void openSavedPlaylist(selected)}
            className="min-h-11 self-start rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-xs font-semibold text-text-secondary hover:text-text-primary"
          >
            Try again
          </button>
        </p>
      );
    }
    return <PlaylistCautionAlert message={message} />;
  };

  const renderLibraryReauth = (message: string) => (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-control border border-state-caution/35 bg-state-caution/10 p-3 font-ui text-sm text-state-caution"
    >
      <ConnectionStateMark kind="expired" label="Session expired" />
      <span>{message}</span>
      {/* The same action as the provider row, here where the failure shows (RF-249);
          the shell's own prop, so this never reaches past what it provides. */}
      {onOpenConnections && (
        <button
          type="button"
          onClick={onOpenConnections}
          aria-label="Manage connections (session expired)"
          className="min-h-11 rounded-control sm:rounded-pill border border-state-caution/40 px-3 font-ui text-xs font-semibold text-state-caution rf-focus-ring"
        >
          Manage connections
        </button>
      )}
    </div>
  );

  const playlistIndexFailure =
    mode === 'saved_playlists' && savedPlaylists === null && error
      ? classifyPlaylistDrillInError(error, libraryErrorCode)
      : null;

  return (
    <div ref={pickerRef} className="flex flex-col gap-2 border-t border-interactive/20 pt-4">
      <p className="font-ui text-xs uppercase tracking-wide text-text-tertiary">Add a track</p>

      {/* Provider picker — SoundCloud first; cyan is the only "interactive" color. */}
      <div role="group" aria-label="Music provider" className="flex flex-wrap gap-1.5">
        {PROVIDER_ORDER.map((p) => {
          const selected = p === provider;
          return (
            <button
              key={p}
              type="button"
              aria-pressed={selected}
              onClick={() => setProvider(p)}
              className={`min-h-11 rounded-pill border px-3 py-1 font-ui text-xs ${
                selected
                  ? 'border-interactive bg-interactive/15 text-text-primary'
                  : 'border-interactive/30 text-text-secondary hover:text-text-primary'
              }`}
            >
              {providerLabel(p)}
            </button>
          );
        })}
      </div>

      {/* Provider readiness uses the same mark vocabulary as Music, Account, and
          Connections. Catalog remains available independently of account state. */}
      <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 font-ui text-xs">
        <ConnectionStateMark kind={connectionMark.kind} label={connectionMark.label} />
        <span className="text-text-tertiary">
          {connectionStatus === 'error'
            ? `${providerLabel(provider)} account status is unavailable. Catalog search still works.`
            : connectionState === 'connected'
              ? `${providerLabel(provider)} library is available.`
              : connectionState === 'expired'
                ? `Reconnect ${providerLabel(provider)} to browse your library. Catalog search still works.`
                : `${providerLabel(provider)} catalog search works without an account.`}
        </span>
        {connectionState === 'expired' && onOpenConnections && (
          <button
            type="button"
            onClick={onOpenConnections}
            aria-label={`Manage connections for ${providerLabel(provider)}`}
            className="min-h-11 rounded-control sm:rounded-pill border border-state-caution/40 px-3 font-ui text-xs font-semibold text-state-caution rf-focus-ring"
          >
            Manage connections
          </button>
        )}
      </div>

      <div
        className="grid gap-1 rounded-card border border-interactive/10 bg-bg-base p-2 sm:grid-cols-3"
        aria-label={`${providerLabel(provider)} capability summary`}
      >
        {(
          [
            ['Catalog', providerTruth.catalog],
            ['Library', providerTruth.library],
            ['Playback', providerTruth.playback],
          ] as const
        ).map(([label, capability]) => (
          <div
            key={label}
            className="flex min-w-0 items-baseline justify-between gap-2 font-ui sm:block sm:text-center"
          >
            <p className="shrink-0 text-[10px] uppercase tracking-wide text-text-tertiary">
              {label}
            </p>
            <p
              className={`min-w-0 text-right text-[11px] sm:mt-0.5 sm:text-center ${
                capability.state === 'ready'
                  ? 'text-state-positive'
                  : capability.state === 'unverified' || capability.state === 'checking'
                    ? 'text-text-tertiary'
                    : 'text-state-caution'
              }`}
            >
              {capability.label}
            </p>
          </div>
        ))}
      </div>

      {/* Mode toggle — search the catalog, or browse the caller's own likes (S3).
          "My likes" only appears for providers with a per-user integration. */}
      <div role="group" aria-label="Source" className="flex flex-wrap gap-1.5">
        {(['search', 'likes', 'saved_playlists', 'playlist'] as Mode[])
          .filter(
            (m) =>
              (m !== 'likes' || canUseLikes) &&
              (m !== 'playlist' || (canImportPlaylist && !planBlockId)) &&
              (m !== 'saved_playlists' || canBrowseSavedPlaylists),
          )
          .map((m) => {
            const selected = m === mode;
            return (
              <button
                key={m}
                ref={
                  m === 'likes'
                    ? likesToggleRef
                    : m === 'saved_playlists'
                      ? savedPlaylistsToggleRef
                      : undefined
                }
                type="button"
                aria-pressed={selected}
                onClick={() => setMode(m)}
                className={`min-h-11 rounded-pill px-3 py-1 font-ui text-xs ${
                  selected
                    ? 'bg-interactive/15 text-text-primary'
                    : 'text-text-tertiary hover:text-text-secondary'
                }`}
              >
                {m === 'search'
                  ? 'Search'
                  : m === 'playlist'
                    ? 'Import Playlist URL'
                    : m === 'saved_playlists'
                      ? 'Saved playlists'
                      : 'My likes'}
              </button>
            );
          })}
      </div>

      <aside
        className="flex min-h-11 items-center justify-between gap-3 rounded-control border border-interactive/20 bg-interactive/5 px-3 py-2"
        aria-label="Track destination"
      >
        <span className="font-ui text-xs uppercase tracking-wide text-text-tertiary">
          Destination
        </span>
        <span className="min-w-0 text-right font-ui text-xs text-text-secondary">
          <strong className="font-semibold text-text-primary">
            {destinationLabel ?? 'Current class'}
          </strong>
          {addedKeys.size > 0 && ` · ${addedKeys.size} added this session`}
        </span>
      </aside>

      {mode === 'saved_playlists' &&
        unfinishedImports.map((record) => (
          <div key={record.id} className="flex min-w-0 flex-col items-start gap-2">
            <UnfinishedImports
              imports={[record]}
              busyId={busyImportId}
              disabled={importingAllFromPlaylist}
              onRetry={retryImport}
              onDismiss={dismissImport}
            />
            {record.sourcePlaylist && openSongs(record).length > 0 && (
              // Not `disabled`: it keeps focus while it works, so closing the picker returns here.
              <button
                type="button"
                aria-disabled={importingAllFromPlaylist}
                aria-label={`Choose different songs from ${record.sourcePlaylist.name}`}
                onClick={() => chooseDifferentSongs(record.id)}
                className="min-h-11 rounded-control border border-interactive/30 px-3 font-ui text-xs text-text-secondary hover:text-text-primary rf-focus-ring aria-disabled:opacity-50 sm:rounded-pill"
              >
                Choose different songs
              </button>
            )}
          </div>
        ))}

      {mode === 'saved_playlists' && selectedPlaylist && (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              playlistGeneration.current++;
              setSelectedPlaylist(null);
              setResults(null);
              setAddedKeys(new Set());
              setError(null);
              setSearching(false);
              setBulkImportId(undefined);
              setImportNotice(null);
            }}
            className="min-h-11 rounded-control sm:rounded-pill border border-interactive/30 px-3 font-ui text-xs text-text-secondary hover:text-text-primary"
          >
            Back to playlists
          </button>
          <p className="min-w-0 flex-1 truncate font-ui text-xs text-text-secondary">
            {selectedPlaylist.name}
          </p>
          {results && results.length > 0 && !planBlockId && (
            <button
              ref={playlistActionRef}
              type="button"
              onClick={importAll}
              disabled={importingAllFromPlaylist || importingKey !== null || !knownPlacements}
              aria-busy={importingAllFromPlaylist || importingKey !== null}
              aria-label={
                chooseSongs
                  ? `Choose songs from ${selectedPlaylist.name}`
                  : `Import all ${results.length} tracks from ${selectedPlaylist.name}`
              }
              className="min-h-11 shrink-0 rounded-control sm:rounded-pill rf-btn-primary px-3 font-ui text-xs font-semibold text-text-on-accent disabled:opacity-50"
            >
              {importingAllFromPlaylist
                ? 'Importing…'
                : importingKey !== null
                  ? 'Adding track…'
                  : chooseSongs
                    ? 'Choose songs'
                    : `Import all ${results.length}`}
            </button>
          )}
        </div>
      )}

      {mode === 'saved_playlists' && selectedPlaylist && !knownPlacements && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-control border border-state-caution/40 p-3 font-ui text-xs text-text-secondary"
        >
          <p className="min-w-0 flex-1">
            {checkingClass
              ? 'Checking what’s in this class…'
              : 'Couldn’t check what’s in this class. You can browse, but adding is paused.'}
          </p>
          {onCheckClass && (
            <button
              type="button"
              aria-disabled={checkingClass}
              onClick={() => void checkClass()}
              className="min-h-11 rounded-control border border-interactive/35 px-3 font-semibold text-text-secondary hover:text-text-primary rf-focus-ring sm:rounded-pill"
            >
              Try again
            </button>
          )}
        </div>
      )}

      {mode === 'saved_playlists' && importNotice && (
        <p role="alert" className="font-ui text-sm text-state-danger [overflow-wrap:anywhere]">
          {importNotice}
        </p>
      )}

      {mode === 'saved_playlists' && bulkImportOutcome && (
        <p
          role="status"
          aria-live="polite"
          className="flex items-start gap-1.5 font-ui text-xs text-state-positive"
        >
          <span aria-hidden>✓</span>
          <span>{bulkImportOutcome}</span>
        </p>
      )}

      {mode === 'search' && (
        <>
          <label className="sr-only" htmlFor="track-search-input">
            Search {providerLabel(provider)}
          </label>
          <input
            id="track-search-input"
            type="search"
            className="min-h-11 rounded-pill border border-interactive/30 bg-bg-base px-3 font-ui text-sm text-text-primary"
            placeholder={`Search ${providerLabel(provider)}…`}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              // Reset to null (not []) before the next fetch so the live region
              // announces "Searching…" during the re-fetch — never a stale count or
              // a premature "No results" for a query that hasn't settled yet.
              setResults(null);
            }}
          />
        </>
      )}

      {mode === 'playlist' && (
        <div className="flex gap-2">
          <label className="sr-only" htmlFor="playlist-url-input">
            Playlist URL
          </label>
          <input
            id="playlist-url-input"
            type="url"
            className="min-h-11 flex-1 rounded-pill border border-interactive/30 bg-bg-base px-3 font-ui text-sm text-text-primary"
            placeholder={PLAYLIST_LINK_PLACEHOLDER}
            value={playlistUrl}
            onChange={(e) => {
              playlistUrlRevision.current++;
              setUrlPreview(null);
              setReviewKey(undefined);
              const next = e.target.value;
              setPlaylistUrl(next);
              // The chip is a hint for connection copy. Import still posts the
              // raw URL, so a link the detector misses keeps working.
              const detected = playlistProviderFromUrl(next);
              if (detected && detected !== provider) setProvider(detected);
            }}
          />
          <button
            type="button"
            onClick={() => void importList()}
            disabled={importingPlaylist || !playlistUrl.trim()}
            className="min-h-11 rounded-control sm:rounded-pill rf-btn-primary px-3 font-ui text-sm font-semibold text-text-on-accent disabled:opacity-40"
          >
            {importingPlaylist ? 'Checking playlist…' : 'Import'}
          </button>
        </div>
      )}
      {mode === 'playlist' &&
        reviewKey === urlImportKey(playlistUrl.trim()) &&
        !importingPlaylist && (
          <button
            type="button"
            onClick={() => void importList(true)}
            className="min-h-11 self-start rounded-control sm:rounded-pill border border-interactive/30 px-3 font-ui text-xs text-text-secondary rf-focus-ring"
          >
            Preview playlist again
          </button>
        )}

      {/* Saved-playlists renders its own contextual error (index load vs drill-in),
          so suppress the generic alert there to avoid a duplicate announcement. */}
      {error &&
        mode !== 'saved_playlists' &&
        (mode === 'playlist' && isPlaylistImportConnectError(error, playlistErrorCode) ? (
          <div
            role="alert"
            className="flex flex-col items-start gap-2 rounded-control border border-state-caution/35 bg-state-caution/10 p-3 font-ui text-sm text-state-caution"
          >
            <span>{error}</span>
            {onOpenConnections && (
              <button
                type="button"
                onClick={onOpenConnections}
                aria-label="Manage connections for playlist import"
                className="min-h-11 rounded-control sm:rounded-pill border border-state-caution/40 px-3 font-ui text-xs font-semibold text-state-caution rf-focus-ring"
              >
                Manage connections
              </button>
            )}
          </div>
        ) : mode === 'likes' &&
          classifyProviderLibraryError(error, libraryErrorCode) === 'reauth' ? (
          renderLibraryReauth(error)
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p
              role="alert"
              className={`font-ui text-sm ${
                searchQuotaSpent ? 'text-state-caution' : 'text-state-danger'
              }`}
            >
              {error}
            </p>
            {/* A spent quota says to wait; retrying now repeats the 429 (RF-219). */}
            {mode === 'search' && !searchQuotaSpent && (
              <button
                type="button"
                onClick={() => setSearchRetryKey((key) => key + 1)}
                className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring"
              >
                Try again
              </button>
            )}
          </div>
        ))}

      {/* Always-mounted live region: mirrors the browse outcome (incl. result
          count) to assistive tech, since the visible labels below aren't live. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {/* States. Idle (search, no query) invites; the rest reflect the fetch. */}
      <section
        aria-label={mode === 'playlist' ? undefined : 'Track results'}
        aria-busy={searching}
        className="min-w-0 empty:hidden"
      >
        {mode === 'playlist' ? (
          <p className="font-ui text-xs text-text-tertiary">
            Paste a public playlist link. Playlists longer than 15 songs let you choose which ones
            become blocks.
          </p>
        ) : mode === 'saved_playlists' && !selectedPlaylist ? (
          // Playlist index: loading · load-failed (retryable) · list · truly-empty.
          // `savedPlaylists === null` without an error is the pre-fetch tick, not a
          // failure — treat it as loading so a failed load never flashes prematurely.
          loadingSavedPlaylists || (savedPlaylists === null && !error) ? (
            <p className="font-ui text-xs text-text-tertiary">
              Loading your {providerLabel(provider)} playlists…
            </p>
          ) : error && playlistIndexFailure && playlistIndexFailure !== 'generic' ? (
            <PlaylistCautionAlert
              title={
                playlistIndexFailure === 'reauth' &&
                libraryErrorCode !== 'NOT_CONNECTED' &&
                !/^connect your /i.test(error)
                  ? 'Session expired'
                  : undefined
              }
              message={error}
            />
          ) : savedPlaylists === null ? (
            <p role="alert" className="flex flex-col gap-1 font-ui text-sm text-state-danger">
              <span>{error ?? `Couldn’t load your ${providerLabel(provider)} playlists.`}</span>
              <button
                type="button"
                onClick={() => setReloadKey((k) => k + 1)}
                className="min-h-11 self-start rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-xs font-semibold text-text-secondary hover:text-text-primary"
              >
                Try again
              </button>
            </p>
          ) : savedPlaylists.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {savedPlaylists.map((playlist) => (
                <li
                  key={`${playlist.provider}:${playlist.playlistId}`}
                  className="flex items-center gap-3 rounded-card bg-bg-base px-2 py-1.5"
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
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-card bg-bg-raised text-text-tertiary"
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
                      {playlist.ownerName ?? providerLabel(provider)} · {playlist.trackCount} tracks
                    </p>
                    {providerPlaylistHref(playlist.provider, playlist.providerUri) && (
                      <a
                        href={providerPlaylistHref(playlist.provider, playlist.providerUri)!}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-0.5 inline-flex rounded-control font-ui text-[11px] font-semibold text-interactive hover:text-interactive-hover rf-focus-ring"
                        aria-label={`Open ${playlist.name} on ${providerLabel(playlist.provider)}`}
                      >
                        Source: {providerLabel(playlist.provider)} ↗
                      </a>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void openSavedPlaylist(playlist)}
                    className="min-h-11 shrink-0 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-xs font-semibold text-text-secondary hover:text-text-primary"
                  >
                    Open
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="font-ui text-xs text-text-tertiary">
              No saved playlists found on {providerLabel(provider)}.
            </p>
          )
        ) : mode === 'saved_playlists' && selectedPlaylist ? (
          // Opened playlist: loading · error (forbidden/reauth/generic) · empty · tracks.
          searching && results === null ? (
            <p className="font-ui text-xs text-text-tertiary">
              Loading tracks from {selectedPlaylist.name}…
            </p>
          ) : error ? (
            renderDrillInError(selectedPlaylist, error)
          ) : results && results.length === 0 ? (
            <p className="font-ui text-xs text-text-tertiary">This playlist has no tracks.</p>
          ) : results ? (
            renderTrackList(results)
          ) : null
        ) : mode === 'search' && query.trim() === '' ? (
          <p className="font-ui text-xs text-text-tertiary">
            Find a track to add — building the playlist is building the class.
          </p>
        ) : searching && results === null ? (
          <p className="font-ui text-xs text-text-tertiary">
            {mode === 'likes'
              ? `Loading your ${providerLabel(provider)} likes…`
              : `Searching ${providerLabel(provider)}…`}
          </p>
        ) : results && results.length === 0 ? (
          <p className="font-ui text-xs text-text-tertiary">
            {mode === 'likes'
              ? likesNext != null
                ? `No liked tracks loaded so far from ${providerLabel(provider)}.`
                : `No liked tracks on ${providerLabel(provider)}.`
              : `No results for "${query.trim()}" on ${providerLabel(provider)}.`}
          </p>
        ) : (
          results && renderTrackList(results)
        )}
      </section>
      {/* Liked songs past the first page (RF-149). Same copy and control as the
          Music workspace's Songs list (RF-132), which also offers Load more under
          an empty first page that has a next cursor (RF-242). */}
      {mode === 'likes' &&
        !searching &&
        results &&
        (canLoadMoreLikes ||
          loadMoreNeedsReconnect ||
          loadMoreCursorRejected ||
          loadMoreQuotaSpent ||
          loadMoreGenericError) && (
          <div ref={likesFooterRef} className="flex flex-col items-start gap-2">
            {loadMoreNeedsReconnect && renderLibraryReauth(loadMoreLikesError.message)}
            {loadMoreQuotaSpent && (
              <p role="alert" className="font-ui text-xs text-state-caution">
                {loadMoreLikesError.message}
              </p>
            )}
            {loadMoreCursorRejected && (
              <>
                <p role="alert" className="font-ui text-xs text-state-danger">
                  Couldn’t load more songs from here. Start the list again to keep going.
                </p>
                <button
                  type="button"
                  onClick={restartLikes}
                  className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring"
                >
                  Start again
                </button>
              </>
            )}
            {loadMoreGenericError && (
              <p role="alert" className="font-ui text-xs text-state-danger">
                Couldn’t load more songs: {loadMoreGenericError.message}
              </p>
            )}
            {canLoadMoreLikes && (
              <button
                type="button"
                onClick={() => void loadMoreLikes()}
                disabled={loadingMoreLikes}
                aria-busy={loadingMoreLikes}
                className="min-h-11 rounded-control sm:rounded-pill border border-interactive/35 px-3 font-ui text-sm font-semibold text-interactive rf-focus-ring disabled:opacity-50"
              >
                {loadingMoreLikes ? 'Loading more songs…' : 'Load more songs'}
              </button>
            )}
          </div>
        )}
      {savedSongPicker && selectedPlaylist && results && !planBlockId && (
        <PlaylistSongPicker
          mode="import"
          items={results.map((candidate, index) => ({
            id: rowKey(candidate, index),
            position: index + 1,
            title: candidate.title,
            artist: candidate.artist,
            durationMs: candidate.durationMs,
            alreadyInClass: placementsOf(candidate, savedSongPicker).length > 0,
          }))}
          onCancel={() => setSavedSongPicker(null)}
          onConfirm={(ids) => {
            setSavedSongPicker(null);
            importRows(
              results.flatMap((candidate, index) =>
                ids.includes(rowKey(candidate, index)) ? [index] : [],
              ),
              true,
              savedSongPicker,
            );
          }}
        />
      )}
      {/* The import message can list the same songs. Whichever is confirmed first closes both. */}
      {differentSongs && !getPlaylistImport(differentSongs.importId)?.replacedBy && (
        <DifferentSongsPicker
          songs={differentSongs.songs}
          onCancel={() => setDifferentSongs(null)}
          onConfirm={(chosen) => importDifferentSongs(differentSongs.importId, chosen)}
        />
      )}
      {urlPreview?.generation === playlistGeneration.current && (
        <PlaylistSongPicker
          mode="import"
          items={urlPreview.preview.occurrences.map((occurrence) => ({
            id: `${occurrence.providerTrackId}:${occurrence.index}`,
            position: occurrence.index + 1,
            title: occurrence.title.trim() || `Song ${occurrence.index + 1}`,
            artist: occurrence.artist.trim() || 'Unknown artist',
            durationMs: occurrence.durationMs,
            alreadyInClass: urlPreview.membership.has(
              providerTrackKey(occurrence.provider, occurrence.providerTrackId),
            ),
          }))}
          onCancel={() => setUrlPreview(null)}
          onConfirm={(ids) => void confirmUrlPreview(ids)}
        />
      )}
    </div>
  );
}
