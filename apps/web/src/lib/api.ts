/**
 * Typed API client over the shared contract. Sends the Better Auth session cookie
 * (credentials: 'include') to the API Worker's /api/v1 surface.
 */
import type {
  ClassWithAccess,
  ClassListItem,
  Class,
  CreateClass,
  UpdateClass,
  ExploreClass,
  ClassTrack,
  AddClassTrack,
  GuardedImportClassTracks,
  ImportClassTracks,
  UpdateClassTrack,
  ClassPlanBlock,
  AssignClassTrackPlanBlock,
  CreateClassPlanBlock,
  ReorderClassPlanBlocks,
  UpdateClassPlanBlock,
  Track,
  TrackSearchResult,
  TrackProviderId,
  CreateTrackProviderId,
  ResolveProviderRequest,
  ResolveProviderResult,
  Provider,
  MusicConnectionView,
  PlaylistPreviewResponse,
  ProviderPlaylistSummary,
  ConnectProviderResponse,
  AppleMusicClientConfig,
  SpotifyPlaybackToken,
  Cue,
  CreateCue,
  UpdateCue,
  ClassTrackMove,
  PlaceClassTrackMove,
  UpdateClassTrackMove,
  Move,
  UserMove,
  CreateUserMove,
  UpdateUserMove,
  SongByMove,
  ClassSection,
  CreateClassSection,
  UpdateClassSection,
  RunPayload,
  Share,
  ShareView,
  CreateShare,
  SharePermission,
  TeamWithRole,
  Team,
  TeamMembership,
  TeamMemberView,
  TeamRole,
  User,
  UpdateUserProfile,
} from '@ritmofit/shared';
import {
  CLASS_LIST_DEFAULT_LIMIT,
  CLASS_LIST_NEXT_CURSOR_HEADER,
  MAX_CLASS_COVER_BYTES,
} from '@ritmofit/shared';
import { API_BASE_URL, authClient } from './auth-client.js';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const NETWORK_ERROR_MESSAGE = "Can't reach Ritmo. Check your connection, then try again.";

async function apiResponse(
  path: string,
  init?: RequestInit,
  preserveSession = false,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/api/v1${path}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...init,
    });
  } catch (e) {
    // fetch rejects with a TypeError ("Failed to fetch", "Load failed") only when
    // the request never got a response. An abort is a DOMException and passes through.
    if (e instanceof TypeError) throw new ApiError(NETWORK_ERROR_MESSAGE, 'NETWORK_ERROR', 0);
    throw e;
  }
  if (!res.ok) {
    // Session expired or was revoked mid-use: clear it so App's useSession() flips
    // back to <Login> rather than dead-ending every action with a generic error.
    // An account-bound import is different: its 401 can arrive after another
    // account signs in. Return that failure to the caller without signing out.
    // signOut goes through Better Auth (not this wrapper), so there's no recursion.
    if (res.status === 401 && !preserveSession) void authClient.signOut();
    let code: string | undefined;
    let details: unknown;
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      code = body.error?.code;
      details = body.error?.details;
      if (body.error?.message) message = body.error.message;
    } catch {
      /* non-JSON error */
    }
    throw new ApiError(message, code, res.status, details);
  }
  return res;
}

async function api<T>(path: string, init?: RequestInit, preserveSession?: boolean): Promise<T> {
  const res = await apiResponse(path, init, preserveSession);
  if (res.status === 204) {
    // Drain the empty body; an unread response is logged by Chromium as net::ERR_ABORTED.
    await res.text();
    return undefined as T;
  }
  return (await res.json()) as T;
}

export interface ClassListPage {
  items: ClassListItem[];
  nextCursor: string | null;
}

export interface AuthCapabilities {
  access: {
    /** Derived from the live account-creation gate, not a constant. */
    mode: 'invite_only' | 'open';
  };
  socialProviders: {
    apple: boolean;
  };
}

// ── Caller profile ──────────────────────────────────────────────────────────
export const getAuthCapabilities = () => api<AuthCapabilities>('/auth/capabilities');
export const getMe = () => api<User>('/auth/me');
export const updateMe = (body: UpdateUserProfile) =>
  api<User>('/auth/me', { method: 'PATCH', body: JSON.stringify(body) });

export const listClasses = async (
  limit = CLASS_LIST_DEFAULT_LIMIT,
  cursor?: string,
  tag?: string,
): Promise<ClassListPage> => {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  if (tag) params.set('tag', tag);
  const res = await apiResponse(`/classes?${params}`);
  return {
    items: (await res.json()) as ClassListItem[],
    nextCursor: res.headers.get(CLASS_LIST_NEXT_CURSOR_HEADER),
  };
};
export const createClass = (body: CreateClass) =>
  api<Class>('/classes', { method: 'POST', body: JSON.stringify(body) });
export const updateClass = (classId: string, body: UpdateClass) =>
  api<Class>(`/classes/${classId}`, { method: 'PATCH', body: JSON.stringify(body) });
export const deleteClass = (classId: string) =>
  api<void>(`/classes/${classId}`, { method: 'DELETE' });
/** Fetch one class with the caller's access level (used to open a class by id). */
export const getClass = (classId: string) => api<ClassWithAccess>(`/classes/${classId}`);
/** Record an open or a Live start. The server sets lastOpenedAt and leaves updatedAt alone. */
export const markClassOpened = (classId: string) =>
  api<Class>(`/classes/${classId}/opened`, { method: 'POST' });
export const addClassTag = (classId: string, tag: string) =>
  api<{ success: true; tag: string }>(`/classes/${classId}/tags`, {
    method: 'POST',
    body: JSON.stringify({ tag }),
  });
export const removeClassTag = (classId: string, tag: string) =>
  api<void>(`/classes/${classId}/tags/${encodeURIComponent(tag)}`, { method: 'DELETE' });
export const uploadClassCover = async (classId: string, file: File): Promise<Class> => {
  if (file.size > MAX_CLASS_COVER_BYTES) {
    throw new Error('Cover image must be 5 MiB or smaller.');
  }
  const formData = new FormData();
  formData.append('file', file);
  const res = await apiResponse(`/classes/${classId}/cover`, {
    method: 'POST',
    headers: {},
    body: formData,
  });
  return res.json() as Promise<Class>;
};
export const importPlaylist = (classId: string, url: string) =>
  api<PlaylistPreviewResponse>(`/classes/${classId}/import-playlist`, {
    method: 'POST',
    body: JSON.stringify({ url }),
  });
/** One page of the public Explore feed (newest-first). The server clamps `limit`
 * to 50; the caller pages with `offset` and stops when a short page comes back. */
export const listExplore = (limit = 30, offset = 0) =>
  api<ExploreClass[]>(`/explore?limit=${limit}&offset=${offset}`);
export const copyClass = (classId: string, title?: string) =>
  api<Class>(`/classes/${classId}/copy`, {
    method: 'POST',
    body: JSON.stringify(title ? { title } : {}),
  });
export const listClassTracks = (classId: string) => api<ClassTrack[]>(`/classes/${classId}/tracks`);
export const addTrack = (classId: string, body: AddClassTrack) =>
  api<ClassTrack>(`/classes/${classId}/tracks`, { method: 'POST', body: JSON.stringify(body) });
export const importClassTracks = (
  classId: string,
  body: ImportClassTracks | GuardedImportClassTracks,
  endpoint?: 'guarded',
) =>
  api<ClassTrack[]>(
    `/classes/${classId}/tracks/${endpoint === 'guarded' ? 'import-guarded' : 'import'}`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
    endpoint === 'guarded',
  );
export const updateClassTrack = (classTrackId: string, body: UpdateClassTrack) =>
  api<ClassTrack>(`/class-tracks/${classTrackId}`, { method: 'PATCH', body: JSON.stringify(body) });
export const deleteClassTrack = (classTrackId: string) =>
  api<void>(`/class-tracks/${classTrackId}`, { method: 'DELETE' });
/** Copy a class_track — with its cues and placed moves — into another class (edit on both). */
export const copyClassTrack = (classTrackId: string, targetClassId: string) =>
  api<ClassTrack>(`/class-tracks/${classTrackId}/copy`, {
    method: 'POST',
    body: JSON.stringify({ targetClassId }),
  });
/** Set the complete new ordering of a class's class_tracks (a full permutation). */
export const reorderTracks = (classId: string, classTrackIds: string[]) =>
  api<ClassTrack[]>(`/classes/${classId}/tracks/reorder`, {
    method: 'POST',
    body: JSON.stringify({ classTrackIds }),
  });
export const getRunPayload = (classId: string) =>
  api<RunPayload>(`/classes/${classId}/run-payload`);

/** Music-independent teaching plan for a class scaffold. */
export const listClassPlanBlocks = (classId: string) =>
  api<ClassPlanBlock[]>(`/classes/${classId}/plan-blocks`);
/** Append an instructor-authored teaching block. */
export const createClassPlanBlock = (classId: string, body: CreateClassPlanBlock) =>
  api<ClassPlanBlock>(`/classes/${classId}/plan-blocks`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
/** Edit planned structure only. The class target and music duration are untouched. */
export const updateClassPlanBlock = (planBlockId: string, body: UpdateClassPlanBlock) =>
  api<ClassPlanBlock>(`/plan-blocks/${planBlockId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
/** Send the complete block order; the server applies the timeline guard. */
export const reorderClassPlanBlocks = (classId: string, body: ReorderClassPlanBlocks) =>
  api<ClassPlanBlock[]>(`/classes/${classId}/plan-blocks/reorder`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
/** Only empty teaching blocks can be deleted. */
export const deleteClassPlanBlock = (planBlockId: string) =>
  api<void>(`/plan-blocks/${planBlockId}`, { method: 'DELETE' });
export const assignClassTrackPlanBlock = (classTrackId: string, body: AssignClassTrackPlanBlock) =>
  api<ClassTrack>(`/class-tracks/${classTrackId}/plan-block`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/** Same read-only projection, named separately so bounded Classes-shelf enrichment
 * remains an independently mockable consumer and cannot consume Builder/Live test
 * request sequences. The HTTP contract and endpoint are unchanged. */
export const getClassShelfPayload = (classId: string) => getRunPayload(classId);

// ── Music providers: search a provider, import a candidate into the library ───
/** Provider search candidates (server serves the live adapter or the dev mock). */
export const searchProvider = (provider: Provider, q: string) =>
  api<TrackSearchResult[]>(`/providers/${provider}/search?q=${encodeURIComponent(q)}`);
/** The caller's liked tracks at a provider — spends their stored OAuth token. First page only. */
export const listLikes = (provider: Provider) =>
  api<TrackSearchResult[]>(`/providers/${provider}/likes`);

/** One page of liked/library songs plus the opaque cursor for the next page (RF-132). */
export interface LikesPage {
  items: TrackSearchResult[];
  nextCursor: string | null;
}

/**
 * A page of the caller's liked tracks. `cursor` continues from a previous page's
 * `nextCursor`; `q` (Apple Music only) searches the library server-side instead.
 * The body is the same bare array as `listLikes`; the cursor rides in the
 * `X-RitmoFit-Next-Cursor` header, absent on the last page.
 */
export const listLikesPage = async (
  provider: Provider,
  options: { cursor?: string; q?: string } = {},
): Promise<LikesPage> => {
  const params = new URLSearchParams();
  if (options.cursor) params.set('cursor', options.cursor);
  if (options.q) params.set('q', options.q);
  const query = params.toString();
  const res = await apiResponse(`/providers/${provider}/likes${query ? `?${query}` : ''}`);
  const body = (await res.json()) as unknown;
  return {
    items: Array.isArray(body) ? (body as TrackSearchResult[]) : [],
    nextCursor: res.headers.get(CLASS_LIST_NEXT_CURSOR_HEADER),
  };
};
/** The caller's saved playlists at a provider (where integrated). */
export const listPlaylists = (provider: Provider) =>
  api<ProviderPlaylistSummary[]>(`/providers/${provider}/playlists`);
/** Tracks inside one saved playlist for playlist drill-in preview/import. */
export const listPlaylistTracks = (provider: Provider, playlistId: string) =>
  api<TrackSearchResult[]>(
    `/providers/${provider}/playlists/${encodeURIComponent(playlistId)}/tracks`,
  );
/** Import a candidate by provider reference → the owned track (created or matched). */
export const importTrack = (provider: Provider, providerTrackId: string, expectedUserId?: string) =>
  api<Track>(
    expectedUserId == null ? '/providers/track-import' : '/providers/track-import-guarded',
    {
      method: 'POST',
      body: JSON.stringify({ provider, providerTrackId, expectedUserId }),
    },
    expectedUserId != null,
  );

// ── Provider connections (per-user OAuth) ─────────────────────────────────────
/** The caller's provider connections (token blobs stripped server-side). */
export const listConnections = () => api<MusicConnectionView[]>('/providers/connections');
/** Start a connection. Mock seam connects immediately; live returns an authorizeUrl. */
export const connectProvider = (provider: Provider, signal?: AbortSignal) =>
  api<ConnectProviderResponse>(`/providers/${provider}/connect`, { method: 'POST', signal });
/** Disconnect — forgets tokens now; enqueues the 7-day metadata purge server-side. */
export const disconnectProvider = (provider: Provider) =>
  api<void>(`/providers/${provider}/connection`, { method: 'DELETE' });
/** The Apple Music developer token MusicKit JS needs to configure in the browser. */
export const getAppleMusicConfig = (signal?: AbortSignal) =>
  api<AppleMusicClientConfig>('/providers/apple_music/config', { signal });
/** Store the Music-User-Token MusicKit returned after the user authorized. */
export const connectAppleMusic = (musicUserToken: string, signal?: AbortSignal) =>
  api<void>('/providers/apple_music/connection', {
    method: 'POST',
    body: JSON.stringify({ musicUserToken }),
    signal,
  });

/**
 * An error from the Spotify playback-token endpoint that preserves the server
 * `error.code` — the Spotify adapter branches on `PLAYBACK_REAUTH_REQUIRED` (grant
 * the playback scope) vs `NOT_CONNECTED` / `REAUTH_REQUIRED` (reconnect) to surface
 * the right reconnect prompt, which the generic `api()` wrapper would flatten away.
 */
export class SpotifyPlaybackTokenError extends ApiError {
  constructor(message: string, code: string | undefined, status: number) {
    super(message, code, status);
    this.name = 'SpotifyPlaybackTokenError';
  }
}

/**
 * A short-lived Spotify access token for the Web Playback SDK's `getOAuthToken`
 * callback + the Connect Web API transport. Never persisted. Preserves the error
 * code on failure so the adapter can tell "reconnect for playback" from "reconnect".
 */
export const getSpotifyPlaybackToken = async (): Promise<SpotifyPlaybackToken> => {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/api/v1/providers/spotify/playback-token`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
    });
  } catch {
    // The request never completed (offline, DNS, dropped connection). Status 0
    // marks it as a network failure, which is retryable (RF-216).
    throw new SpotifyPlaybackTokenError(
      'Could not reach Ritmo to authorize Spotify playback.',
      'NETWORK_ERROR',
      0,
    );
  }
  if (res.status === 401) void authClient.signOut();
  if (!res.ok) {
    let code: string | undefined;
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code;
      if (body.error?.message) message = body.error.message;
    } catch {
      /* non-JSON error */
    }
    throw new SpotifyPlaybackTokenError(message, code, res.status);
  }
  return (await res.json()) as SpotifyPlaybackToken;
};

// ── BPM lookup (third-party tempo provider — never Spotify) ───────────────────
/** Owner-only: fill the track's display BPM from the tempo service (or mock). */
export const lookupBpm = (trackId: string) =>
  api<Track & { bpmApplied: boolean }>(`/tracks/${trackId}/bpm-lookup`, { method: 'POST' });

// ── Cross-provider resolution ─────────────────────────────────────────────────
/**
 * Owner-only: find this track's song on a playable provider it lacks. A strong
 * same-song match is attached (`resolved: true`); otherwise candidates come back
 * to confirm. `providers` is the ordered set of playable providers to try.
 */
export const resolveTrackProvider = (trackId: string, request: ResolveProviderRequest) =>
  api<ResolveProviderResult>(`/tracks/${trackId}/resolve-provider`, {
    method: 'POST',
    body: JSON.stringify(request),
  });
/** Owner-only: attach a chosen provider ref onto a track (the confirm path). */
export const attachTrackProviderId = (trackId: string, ref: CreateTrackProviderId) =>
  api<TrackProviderId>(`/tracks/${trackId}/provider-ids`, {
    method: 'POST',
    body: JSON.stringify(ref),
  });

// ── Choreography: cues + placed moves anchored to a class_track ───────────────
export const listCues = (classTrackId: string) => api<Cue[]>(`/class-tracks/${classTrackId}/cues`);
export const createCue = (classTrackId: string, body: CreateCue) =>
  api<Cue>(`/class-tracks/${classTrackId}/cues`, { method: 'POST', body: JSON.stringify(body) });
export const updateCue = (cueId: string, body: UpdateCue) =>
  api<Cue>(`/cues/${cueId}`, { method: 'PATCH', body: JSON.stringify(body) });
export const deleteCue = (cueId: string) => api<void>(`/cues/${cueId}`, { method: 'DELETE' });

export const listPlacedMoves = (classTrackId: string) =>
  api<ClassTrackMove[]>(`/class-tracks/${classTrackId}/moves`);
export const placeMove = (classTrackId: string, body: PlaceClassTrackMove) =>
  api<ClassTrackMove>(`/class-tracks/${classTrackId}/moves`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
export const updatePlacedMove = (id: string, body: UpdateClassTrackMove) =>
  api<ClassTrackMove>(`/class-track-moves/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
export const deletePlacedMove = (id: string) =>
  api<void>(`/class-track-moves/${id}`, { method: 'DELETE' });

/** The global moves library (read-only seed). */
export const listMoves = () => api<Move[]>('/moves');

/** The caller's custom moves (owner-scoped). */
export const listUserMoves = () => api<UserMove[]>('/user-moves');
export const createUserMove = (body: CreateUserMove) =>
  api<UserMove>('/user-moves', { method: 'POST', body: JSON.stringify(body) });
export const updateUserMove = (id: string, body: UpdateUserMove) =>
  api<UserMove>(`/user-moves/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
export const deleteUserMove = (id: string) => api<void>(`/user-moves/${id}`, { method: 'DELETE' });

/**
 * "Songs by move" reverse search: the caller's songs previously choreographed
 * with a move, grouped by track (owner-scoped server-side). `kind` selects the
 * global library vs. the caller's custom-move namespace (their ids overlap).
 */
export const songsByMove = (move: { kind: 'library' | 'user'; id: string }) =>
  api<SongByMove[]>(
    move.kind === 'library' ? `/moves/${move.id}/songs` : `/user-moves/${move.id}/songs`,
  );

/** Class sections — the energy-arc segment bands (class-scoped, edit access to write). */
export const listSections = (classId: string) =>
  api<ClassSection[]>(`/classes/${classId}/sections`);
export const createSection = (classId: string, body: CreateClassSection) =>
  api<ClassSection>(`/classes/${classId}/sections`, { method: 'POST', body: JSON.stringify(body) });
export const updateSection = (id: string, body: UpdateClassSection) =>
  api<ClassSection>(`/sections/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
export const deleteSection = (id: string) => api<void>(`/sections/${id}`, { method: 'DELETE' });

// ── Sharing (M4) ────────────────────────────────────────────────────────────
export const listShares = (classId: string) => api<ShareView[]>(`/classes/${classId}/shares`);
export const createShare = (body: CreateShare) =>
  api<Share>('/shares', { method: 'POST', body: JSON.stringify(body) });
export const updateShare = (shareId: string, permission: SharePermission) =>
  api<Share>(`/shares/${shareId}`, { method: 'PATCH', body: JSON.stringify({ permission }) });
export const deleteShare = (shareId: string) =>
  api<void>(`/shares/${shareId}`, { method: 'DELETE' });

// ── Teams (M4) ────────────────────────────────────────────────────────────--
export const listTeams = () => api<TeamWithRole[]>('/teams');
export const createTeam = (name: string) =>
  api<Team>('/teams', { method: 'POST', body: JSON.stringify({ name }) });
export const listMembers = (teamId: string) => api<TeamMemberView[]>(`/teams/${teamId}/members`);
export const addMember = (teamId: string, email: string, role?: TeamRole) =>
  api<TeamMembership>(`/teams/${teamId}/members`, {
    method: 'POST',
    body: JSON.stringify({ email, ...(role ? { role } : {}) }),
  });
export const removeMember = (teamId: string, userId: string) =>
  api<void>(`/teams/${teamId}/members/${userId}`, { method: 'DELETE' });
