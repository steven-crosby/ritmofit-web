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
import { useEffect, useRef, useState } from 'react';
import {
  clearOrderedImport,
  createOrderedImport,
  restoreOrderedImport,
  reconcileOrderedImport,
  savedSelection,
  savedBatchPlacements,
  providerTrackKey,
  providerPlacements,
  pendingOrderedImports,
  runOrderedImport,
  URL_IMPORT_PREFIX,
  type OrderedImportSession,
} from '../lib/ordered-import.js';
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
import { PlaylistSongPicker } from './PlaylistSongPicker.js';
import { PlaylistCautionAlert } from './PlaylistCautionAlert.js';

/** A stable key for a candidate (provider + provider track id). */
const candidateKey = sourceCandidateKey;

type Mode = 'search' | 'likes' | 'saved_playlists' | 'playlist';

const EMPTY_PROVIDER_TRACK_KEYS: ReadonlySet<string> = new Set();
// A playlist can be reopened (even by a remounted picker) before resolution
// has produced a receipt. Only that write owns the session until it settles.
const savedImportAttempts = new Map<
  string,
  {
    session: OrderedImportSession;
    done: ReturnType<typeof runOrderedImport>;
  }
>();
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
  existingProviderTrackKeys = EMPTY_PROVIDER_TRACK_KEYS,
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
   * Provider track ids already on this class, from the loaded run payload.
   * Empty when playback details are unavailable — no extra fetch.
   */
  existingProviderTrackKeys?: ReadonlySet<string>;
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
  const playlistImport = useRef<OrderedImportSession | null>(null);
  const playlistGeneration = useRef(0);
  const mounted = useRef(true);
  const playlistContext = `${classId}:${planBlockId ?? 'class'}:${provider}:${mode}`;
  const activePlaylistContext = useRef(playlistContext);
  if (activePlaylistContext.current !== playlistContext) {
    activePlaylistContext.current = playlistContext;
    playlistGeneration.current++;
    playlistImport.current = null;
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
  const [savedSongPicker, setSavedSongPicker] = useState<{
    session: OrderedImportSession;
    initialIds: string[];
    membership: Map<string, string[]>;
  } | null>(null);
  const [savedPlaylists, setSavedPlaylists] = useState<ProviderPlaylistSummary[] | null>(null);
  const [selectedPlaylist, setSelectedPlaylist] = useState<ProviderPlaylistSummary | null>(null);
  const pendingPrefix = `ritmo-import:${classId}:${planBlockId ?? 'class'}:${provider}:`;
  const [pendingImports, setPendingImports] = useState<OrderedImportSession[]>([]);
  const [loadingSavedPlaylists, setLoadingSavedPlaylists] = useState(false);
  const [importingAllFromPlaylist, setImportingAllFromPlaylist] = useState(false);
  // Once a bulk add has run, keep its outcome beside the playlist instead of
  // silently treating a partial batch as success. The counts themselves derive
  // from `addedKeys`, so a per-row retry also advances the same honest ledger.
  const [bulkImportAttempted, setBulkImportAttempted] = useState(false);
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
    setPendingImports(pendingOrderedImports(pendingPrefix));
  }, [pendingPrefix, mode]);
  useEffect(() => {
    setSelectedPlaylist(null);
    setResults(null);
    setAddedKeys(new Set());
    setSearching(false);
    setBulkImportAttempted(false);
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
    setBulkImportAttempted(false);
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
    const storageKey = `ritmo-import:${classId}:${planBlockId ?? 'class'}:${provider}:${playlist.playlistId}`;
    playlistImport.current = null;
    setSelectedPlaylist(playlist);
    setSearching(true);
    setError(null);
    setLibraryErrorCode(undefined);
    setResults(null);
    setAddedKeys(new Set());
    setBulkImportAttempted(false);
    try {
      const active = savedImportAttempts.get(storageKey);
      if (active) {
        // Browse the source immediately. Do not attach an actionable session
        // or reconcile a stale storage copy while the original write is running.
        setResults(active.session.entries.map((e) => e.candidate));
        await active.done;
        if (!isCurrent()) return;
      }
      const saved = active?.session ?? restoreOrderedImport(storageKey);
      if (saved && (active || saved.pending)) {
        // Confirm the original operation from its saved intent, independently of
        // provider availability. Never silently resolve additional songs here.
        await reconcileOrderedImport(classId, saved, isCurrent);
        if (!isCurrent()) return;
        playlistImport.current = saved;
        setAddedKeys(new Set(saved.entries.filter((e) => e.added).map((e) => e.id)));
        setResults(saved.entries.map((e) => e.candidate));
        return;
      }
      const candidates = await listPlaylistTracks(provider, playlist.playlistId);
      if (!isCurrent()) return;
      const session = createOrderedImport(candidates, storageKey);
      session.sourcePlaylist = playlist;
      if (session.started) await reconcileOrderedImport(classId, session, isCurrent);
      if (!isCurrent()) return;
      playlistImport.current = session;
      setAddedKeys(new Set(playlistImport.current.entries.filter((e) => e.added).map((e) => e.id)));
      setResults(playlistImport.current.entries.map((e) => e.candidate));
      if (playlistImport.current.sourceChanged)
        setError(
          'This playlist changed after the import started. Showing the original songs so you can retry that import safely.',
        );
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

  const importPlaylistOccurrences = async (
    selectedIds?: Set<string>,
    confirmOnly = false,
    songBlocks = false,
    reviewedMembership?: Map<string, string[]>,
  ) => {
    const session = playlistImport.current;
    const key = session?.storageKey;
    if (importBusy.current || !session || !key || savedImportAttempts.has(key)) return;
    importBusy.current = true;
    setImportingAllFromPlaylist(true);
    if (songBlocks || confirmOnly) setBulkImportAttempted(true);
    setError(null);
    const generation = playlistGeneration.current;
    const before = new Set(session.entries.filter((e) => e.added).map((e) => e.id));
    try {
      const done = runOrderedImport(classId, session, selectedIds, planBlockId, {
        source: 'saved',
        reviewedMembership,
        confirmOnly,
        songBlocks,
      });
      savedImportAttempts.set(key, { session, done });
      const outcome = await done;
      if (mounted.current && generation === playlistGeneration.current) {
        // null clears a successful import. errMessage(null) is the fallback sentence.
        setError(outcome.error === null ? null : errMessage(outcome.error));
        setAddedKeys(new Set(session.entries.filter((e) => e.added).map((e) => e.id)));
      }
      if (mounted.current && activePlaylistContext.current === playlistContext)
        setPendingImports(pendingOrderedImports(pendingPrefix));
      const added = session.entries.filter((e) => e.added && !before.has(e.id));
      if (added.length > 0 && mounted.current && activePlaylistContext.current === playlistContext)
        onAdded(selectedIds ? added.find((e) => selectedIds.has(e.id))?.id : undefined);
    } finally {
      savedImportAttempts.delete(key);
      importBusy.current = false;
      if (mounted.current) setImportingAllFromPlaylist(false);
    }
  };

  const trackAlreadyInClass = (provider: Provider, providerTrackId: string) =>
    existingProviderTrackKeys.has(providerTrackKey(provider, providerTrackId));

  const reviewSavedSongs = async () => {
    const session = playlistImport.current;
    if (!session || importBusy.current || session.pending) return;
    const generation = playlistGeneration.current;
    importBusy.current = true;
    setImportingAllFromPlaylist(true);
    try {
      const { tracks } = await getRunPayload(classId);
      if (mounted.current && generation === playlistGeneration.current) {
        setError(null);
        const membership = providerPlacements(tracks, session.entries);
        const owned = new Set(session.entries.map((entry) => entry.id));
        // An unresolved choice only opted into the foreign placements shown
        // when it was picked. A newly matching placement needs a fresh check.
        const initialIds = unresolved
          .filter((entry) => {
            const { provider, providerTrackId } = entry.candidate;
            const matches = membership.get(providerTrackKey(provider, providerTrackId)) ?? [];
            return matches.every(
              (id) => owned.has(id) || entry.confirmedPlacementIds?.includes(id),
            );
          })
          .map((entry) => entry.id);
        setSavedSongPicker({ session, membership, initialIds });
      }
    } catch (error) {
      if (mounted.current && generation === playlistGeneration.current) setError(errMessage(error));
    } finally {
      importBusy.current = false;
      if (mounted.current) setImportingAllFromPlaylist(false);
    }
  };

  const importAll = async () => {
    if (planBlockId) return;
    if (!results?.length || importingKey !== null || importingAllFromPlaylist) return;
    if (playlistImport.current?.started) {
      if (unresolved.length) await importPlaylistOccurrences(undefined, false, true);
      else void reviewSavedSongs();
      return;
    }
    const hasDuplicate = results.some((candidate) =>
      trackAlreadyInClass(candidate.provider, candidate.providerTrackId),
    );
    if (results.length > PLAYLIST_SONG_BLOCK_CAP || hasDuplicate) {
      void reviewSavedSongs();
      return;
    }
    await importPlaylistOccurrences(undefined, false, true);
  };

  const add = async (candidate: TrackSearchResult, index: number) => {
    if (importBusy.current || importingAllFromPlaylist) return;
    if (selectedPlaylist && !playlistImport.current) return;
    if (selectedPlaylist && playlistImport.current?.entries[index]) {
      await importPlaylistOccurrences(new Set([playlistImport.current.entries[index].id]));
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
            undefined,
            null,
            {
              source: 'url',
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
  const session = playlistImport.current;
  const selection = session && !planBlockId ? savedSelection(session) : null;
  const unresolved = selection?.filter((e) => !e.added) ?? [];

  const playlistTrackCount = selection?.length ?? results?.length ?? 0;
  const addedPlaylistTrackCount =
    session && !planBlockId ? savedBatchPlacements(session).length : 0;
  const remainingPlaylistTrackCount = playlistTrackCount - addedPlaylistTrackCount;
  const review =
    session?.started && (!selection || session.selectionNeedsReview) && !importingAllFromPlaylist;
  const showBulkAction =
    results?.length &&
    session &&
    !planBlockId &&
    !session.pending &&
    !review &&
    playlistTrackCount > 0;
  const canEdit =
    session?.started &&
    !session.pending &&
    addedPlaylistTrackCount < PLAYLIST_SONG_BLOCK_CAP &&
    session.entries.some((e) => !e.added);

  const bulkImportOutcome =
    bulkImportAttempted &&
    selection &&
    !review &&
    !importingAllFromPlaylist &&
    playlistTrackCount > 0
      ? remainingPlaylistTrackCount === 0
        ? `Added all ${playlistTrackCount} ${playlistTrackCount === 1 ? 'track' : 'tracks'}.`
        : playlistImport.current?.pending
          ? `Added ${addedPlaylistTrackCount} of ${playlistTrackCount} tracks. We couldn’t confirm whether the remaining tracks were added. Confirm the previous import before retrying.`
          : `Added ${addedPlaylistTrackCount} of ${playlistTrackCount} tracks. ${remainingPlaylistTrackCount} couldn’t be added — retry the remaining ${remainingPlaylistTrackCount === 1 ? 'track' : 'tracks'}.`
      : null;

  // Catalog, likes, and playlist drill-in all consume the same source-list rows
  // that Music uses. Builder supplies the immediate-import destination contract.
  const renderTrackList = (list: TrackSearchResult[]) => (
    <SourceList
      tracks={list}
      action={{
        kind: 'import',
        addedKeys,
        keyFor: selectedPlaylist
          ? (candidate, index) =>
              playlistImport.current?.entries[index]?.id ?? candidateKey(candidate)
          : undefined,
        busyKey: importingKey,
        bulkBusy:
          importingAllFromPlaylist ||
          (!!selectedPlaylist && !session) ||
          !!session?.pending ||
          !!session?.selectionNeedsReview,
        addedLabel: 'Added',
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
                ref={m === 'likes' ? likesToggleRef : undefined}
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

      {mode === 'saved_playlists' && !selectedPlaylist && pendingImports.length > 0 && (
        <div
          role="status"
          className="rounded-control border border-state-caution/40 p-3 font-ui text-xs text-text-secondary"
        >
          <p>
            You have an unconfirmed playlist import. Review it even if the playlist is no longer
            available.
          </p>
          {pendingImports.map((session) => {
            const playlist = session.sourcePlaylist ?? {
              provider,
              playlistId: session.storageKey!.slice(pendingPrefix.length),
              name: 'Previous playlist',
              providerUri: null,
              ownerName: null,
              trackCount: session.entries.length,
              coverImageUrl: null,
            };
            return (
              <button
                key={session.storageKey}
                type="button"
                onClick={() => void openSavedPlaylist(playlist)}
                className="mt-2 min-h-11 rounded-control sm:rounded-pill border border-interactive/30 px-3 rf-focus-ring"
              >
                Review unconfirmed import from {playlist.name}
              </button>
            );
          })}
        </div>
      )}

      {mode === 'saved_playlists' && selectedPlaylist && (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              playlistGeneration.current++;
              playlistImport.current = null;
              setSelectedPlaylist(null);
              setResults(null);
              setAddedKeys(new Set());
              setError(null);
              setSearching(false);
              setBulkImportAttempted(false);
            }}
            className="min-h-11 rounded-control sm:rounded-pill border border-interactive/30 px-3 font-ui text-xs text-text-secondary hover:text-text-primary"
          >
            Back to playlists
          </button>
          <p className="min-w-0 flex-1 truncate font-ui text-xs text-text-secondary">
            {selectedPlaylist.name}
          </p>
          {!!showBulkAction && (
            <button
              type="button"
              onClick={() => void importAll()}
              disabled={
                importingAllFromPlaylist ||
                importingKey !== null ||
                remainingPlaylistTrackCount === 0
              }
              aria-busy={importingAllFromPlaylist || importingKey !== null}
              aria-label={
                remainingPlaylistTrackCount === 0
                  ? `All ${playlistTrackCount} tracks from ${selectedPlaylist.name} added`
                  : unresolved.length > 0
                    ? `Retry ${remainingPlaylistTrackCount} remaining ${remainingPlaylistTrackCount === 1 ? 'track' : 'tracks'} from ${selectedPlaylist.name}`
                    : `Import all ${results.length} tracks from ${selectedPlaylist.name}`
              }
              className="min-h-11 shrink-0 rounded-control sm:rounded-pill rf-btn-primary px-3 font-ui text-xs font-semibold text-text-on-accent disabled:opacity-50"
            >
              {importingAllFromPlaylist
                ? 'Importing…'
                : importingKey !== null
                  ? 'Adding track…'
                  : remainingPlaylistTrackCount === 0
                    ? `All ${playlistTrackCount} added`
                    : unresolved.length > 0
                      ? `Retry ${remainingPlaylistTrackCount} remaining`
                      : `Import all ${results.length}`}
            </button>
          )}
        </div>
      )}

      {mode === 'saved_playlists' && selectedPlaylist && playlistImport.current?.pending && (
        <div
          role="status"
          className="rounded-control border border-state-caution/40 p-3 font-ui text-xs text-text-secondary"
        >
          <p>An earlier import is unconfirmed. Confirm it before adding more songs.</p>
          <button
            type="button"
            disabled={importingAllFromPlaylist}
            onClick={() => void importPlaylistOccurrences(new Set(), true)}
            className="mt-2 min-h-11 rounded-control sm:rounded-pill rf-btn-primary px-3 rf-focus-ring"
          >
            Confirm previous import
          </button>
        </div>
      )}

      {mode === 'saved_playlists' &&
        selectedPlaylist &&
        playlistImport.current?.entries.some((e) => e.removed) && (
          <p role="status" className="font-ui text-xs text-text-secondary">
            Some previously added songs were removed from this class. Use Add to restore one.
          </p>
        )}

      {mode === 'saved_playlists' && selectedPlaylist && !planBlockId && canEdit && (
        <div className="flex flex-wrap items-center gap-2 font-ui text-xs text-text-secondary">
          {review && <p role="status">Review your selection before adding more songs.</p>}
          <button
            type="button"
            disabled={importingAllFromPlaylist || importingKey !== null}
            onClick={() => void reviewSavedSongs()}
            className="min-h-11 rounded-control sm:rounded-pill border border-interactive/30 px-3 rf-focus-ring"
          >
            Edit selection
          </button>
        </div>
      )}

      {mode === 'saved_playlists' && selectedPlaylist && bulkImportOutcome && (
        <p
          role="status"
          aria-live="polite"
          className={`flex items-start gap-1.5 font-ui text-xs ${
            remainingPlaylistTrackCount === 0 ? 'text-state-positive' : 'text-state-caution'
          }`}
        >
          <span aria-hidden>{remainingPlaylistTrackCount === 0 ? '✓' : '!'}</span>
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
      {savedSongPicker &&
        savedSongPicker.session === playlistImport.current &&
        playlistImport.current &&
        !planBlockId && (
          <PlaylistSongPicker
            mode="import"
            initialSelectedIds={session?.started ? savedSongPicker.initialIds : undefined}
            placedCount={addedPlaylistTrackCount}
            items={playlistImport.current.entries.map((entry, index) => ({
              placed: entry.added,
              id: entry.id,
              position: index + 1,
              title: entry.candidate.title,
              artist: entry.candidate.artist,
              durationMs: entry.candidate.durationMs,
              alreadyInClass:
                savedSongPicker.membership.has(
                  providerTrackKey(entry.candidate.provider, entry.candidate.providerTrackId),
                ) || trackAlreadyInClass(entry.candidate.provider, entry.candidate.providerTrackId),
            }))}
            onCancel={() => setSavedSongPicker(null)}
            onConfirm={(ids) => {
              setSavedSongPicker(null);
              void importPlaylistOccurrences(new Set(ids), false, true, savedSongPicker.membership);
            }}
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
