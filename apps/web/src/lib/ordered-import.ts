import type {
  GuardedImportClassTracks,
  RunPayloadTrackEntry,
  TrackSearchResult,
} from '@ritmofit/shared';
import { ApiError, getRunPayload, importClassTracks, importTrack, listClassTracks } from './api.js';
import { errMessage } from './errors.js';
import { providerTrackKey, staleImportSnapshot } from './import-identity.js';

/** Index every placement by provider identity, including songs from another editor's library. */
export function providerPlacements(
  tracks: RunPayloadTrackEntry[],
  entries: ImportOccurrence[] = [],
) {
  const placements = new Map<string, string[]>();
  for (const row of tracks) {
    const keys = new Set(
      row.providerRefs.map((ref) => providerTrackKey(ref.provider, ref.providerTrackId)),
    );
    for (const { trackId, candidate } of entries) {
      if (trackId && trackId === row.track.id)
        keys.add(providerTrackKey(candidate.provider, candidate.providerTrackId));
    }
    for (const key of keys) {
      const ids = placements.get(key) ?? [];
      ids.push(row.classTrackId);
      placements.set(key, ids);
    }
  }
  return placements;
}

export interface ImportOccurrence {
  id: string;
  candidate: TrackSearchResult;
  trackId?: string;
  added: boolean;
  removed?: boolean;
  /** Existing placements shown as duplicates when the instructor chose this occurrence. */
  confirmedPlacementIds?: string[];
}
export interface OrderedImportSession {
  entries: ImportOccurrence[];
  pending?: GuardedImportClassTracks;
  pendingPartialError?: string;
  completed?: boolean;
  storageKey?: string;
}

export const URL_IMPORT_PREFIX = 'ritmo-url-import:';
const urlImportFallbacks = new Map<string, OrderedImportSession>();

/** Restore the saved intent without needing the provider to return its playlist. */
export function restoreOrderedImport(storageKey: string): OrderedImportSession | null {
  const fallback = urlImportFallbacks.get(storageKey);
  if (fallback) return fallback;
  try {
    const saved = JSON.parse(
      sessionStorage.getItem(storageKey) ?? 'null',
    ) as OrderedImportSession | null;
    if (
      saved &&
      Array.isArray(saved.entries) &&
      saved.entries.every(
        (e) => typeof e.id === 'string' && typeof e.added === 'boolean' && e.candidate,
      )
    )
      return { ...saved, storageKey };
  } catch {
    /* Storage may be unavailable or obsolete. */
  }
  return null;
}

export function createOrderedImport(candidates: TrackSearchResult[]): OrderedImportSession {
  return {
    entries: candidates.map((candidate) => ({ id: crypto.randomUUID(), candidate, added: false })),
  };
}

export function clearOrderedImport(storageKey: string) {
  urlImportFallbacks.delete(storageKey);
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    /* Storage may be unavailable. */
  }
}

function persist(session: OrderedImportSession) {
  if (!session.storageKey) return;
  try {
    sessionStorage.setItem(session.storageKey, JSON.stringify(session));
    urlImportFallbacks.delete(session.storageKey);
  } catch {
    if (session.storageKey.startsWith(URL_IMPORT_PREFIX))
      urlImportFallbacks.set(session.storageKey, session);
  }
}

/** Saved receipts describe past commits. The class remains the membership truth. */
export async function reconcileOrderedImport(classId: string, session: OrderedImportSession) {
  const current = await listClassTracks(classId);
  const ids = new Set(current.map((row) => row.id));
  for (const entry of session.entries) {
    if (entry.added && !ids.has(entry.id)) entry.removed = true;
    entry.added = ids.has(entry.id);
    if (entry.added) entry.removed = false;
  }
  persist(session);
  return current;
}

/** Resolve a pasted playlist's library songs with bounded concurrency, then commit its
 * placements as an ordered unit. Failed provider resolution doesn't erase source ordinals.
 * Keep the exact pending operation after an uncertain response; never append anew.
 * Saved playlists and My likes use playlist-imports.ts instead.
 */
export async function runOrderedImport(
  classId: string,
  session: OrderedImportSession,
  options: {
    expectedUserId: string;
    isAccountCurrent?: () => boolean;
    recoverTransport?: () => boolean;
  },
) {
  persist(session);
  const ensureCurrentAccount = () => {
    if (options.isAccountCurrent?.() === false)
      throw new Error('The active account changed. Sign in to resume this import.');
  };
  const commitPending = async (allowRetiredAccount = false) => {
    const pending = session.pending!;
    persist(session);
    const clearPending = () => {
      session.pending = undefined;
      session.pendingPartialError = undefined;
    };
    try {
      // A retired Dashboard may only replay a previously submitted guarded
      // body. The Worker binds that body to its original account before lookup
      // or placement, including when another account is now authenticated.
      if (!allowRetiredAccount) ensureCurrentAccount();
      await importClassTracks(classId, pending, 'guarded');
      const committed = new Set(pending.placements.map((p) => p.id));
      session.entries.forEach((e) => {
        if (committed.has(e.id)) e.added = true;
      });
      clearPending();
      persist(session);
    } catch (error) {
      // Auth and access checks run before the receipt lookup. A rejected replay
      // cannot confirm what happened to the original write.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        if (![401, 403, 404].includes(error.status)) clearPending();
      }
      persist(session);
      throw error;
    }
  };
  const settlePending = async () => {
    try {
      await commitPending();
    } catch (error) {
      if (
        !session.pending ||
        !options.recoverTransport?.() ||
        !(
          error instanceof TypeError ||
          (error instanceof ApiError && (error.code === 'NETWORK_ERROR' || error.status >= 500))
        )
      )
        throw error;
      // The submitted placement can still commit after either a failed fetch
      // or a failed response body. Retry the same guarded operation once.
      await commitPending(true);
    }
  };
  try {
    ensureCurrentAccount();
    let recoveredPartial: { ids: Set<string>; error: string } | undefined;
    if (session.pending) {
      const pending = session.pending;
      const partialError = session.pendingPartialError;
      try {
        await settlePending();
      } catch (error) {
        if (!partialError || !staleImportSnapshot(error)) throw error;
        recoveredPartial = {
          ids: new Set(pending.placements.map(({ id }) => id)),
          error: partialError,
        };
      }
    }
    ensureCurrentAccount();
    await reconcileOrderedImport(classId, session);
    const wanted = session.entries.filter(
      (e) => !e.added && !e.removed && (!recoveredPartial || recoveredPartial.ids.has(e.id)),
    );
    const failures: unknown[] = [];
    const resolved = new Map<string, Promise<string>>();
    for (const e of session.entries) {
      if (e.trackId)
        resolved.set(
          `${e.candidate.provider}:${e.candidate.providerTrackId}`,
          Promise.resolve(e.trackId),
        );
    }
    for (let i = 0; i < wanted.length; i += 4) {
      ensureCurrentAccount();
      await Promise.all(
        wanted.slice(i, i + 4).map(async (entry) => {
          if (entry.trackId) return;
          const { candidate } = entry;
          const key = `${candidate.provider}:${candidate.providerTrackId}`;
          if (!resolved.has(key)) {
            const track = importTrack(
              candidate.provider,
              candidate.providerTrackId,
              options.expectedUserId,
            );
            resolved.set(
              key,
              track.then((t) => t.id),
            );
          }
          try {
            entry.trackId = await resolved.get(key)!;
          } catch (error) {
            failures.push(error);
          }
        }),
      );
    }
    const ownedPlacementIds = new Set(session.entries.map((entry) => entry.id));
    const resolvedEntries = wanted.filter(
      (entry): entry is ImportOccurrence & { trackId: string } => entry.trackId != null,
    );
    const rateLimit = failures.find((error) => error instanceof ApiError && error.status === 429);
    const missed = wanted.length === 1 ? '1 song' : `${failures.length} of ${wanted.length} songs`;
    const partialError =
      recoveredPartial?.error ??
      (failures.length > 0
        ? `Couldn’t import ${missed}. ${errMessage(rateLimit ?? failures[0])}`
        : undefined);
    const commitChunk = async (chunk: typeof resolvedEntries): Promise<boolean> => {
      ensureCurrentAccount();
      // Resolution can outlast a Builder edit. Use the exact snapshot the
      // Worker will guard for both the placement order and collection counts.
      const current = await listClassTracks(classId);
      ensureCurrentAccount();
      // Compare resolved library IDs against the exact placement snapshot guarded
      // by expectedTracks. A URL receipt owns its own source repetitions only.
      const foreign = current.filter((row) => !ownedPlacementIds.has(row.id));
      const identities = foreign.length
        ? providerPlacements((await getRunPayload(classId)).tracks)
        : new Map<string, string[]>();
      const duplicate = chunk.some((entry) => {
        const matches = identities.get(
          providerTrackKey(entry.candidate.provider, entry.candidate.providerTrackId),
        );
        return foreign.some(
          (row) =>
            (row.trackId === entry.trackId || matches?.includes(row.id)) &&
            !entry.confirmedPlacementIds?.includes(row.id),
        );
      });
      if (duplicate) return false;
      // One request holds every song: the cap is 15. URL imports append song blocks after
      // any blocks that already exist.
      session.pending = {
        operationId: crypto.randomUUID(),
        expectedTracks: current.map(({ id, position, updatedAt }) => ({ id, position, updatedAt })),
        orderedIds: [...new Set([...current.map((row) => row.id), ...chunk.map(({ id }) => id)])],
        expectedUserId: options.expectedUserId,
        songBlocks: true,
        placements: chunk.map(({ id, trackId, candidate, confirmedPlacementIds }) => ({
          id,
          trackId,
          duplicateGuard: {
            provider: candidate.provider,
            providerTrackId: candidate.providerTrackId,
            allowedPlacementIds: [...ownedPlacementIds, ...(confirmedPlacementIds ?? [])],
          },
        })),
      };
      session.pendingPartialError = partialError;
      await settlePending();
      return true;
    };
    const commitPartialChunk = async (chunk: typeof resolvedEntries) => {
      try {
        return await commitChunk(chunk);
      } catch (error) {
        // A definitive conflict on this fresh write leaves no uncertain
        // receipt. Recheck membership once before saving the resolved subset.
        if (staleImportSnapshot(error) && !session.pending) return commitChunk(chunk);
        throw error;
      }
    };
    if (resolvedEntries.length > 0) {
      const committed = partialError
        ? await commitPartialChunk(resolvedEntries)
        : await commitChunk(resolvedEntries);
      if (!committed)
        return {
          error: 'A song is already in this class. Review the remaining songs.',
          membershipChanged: true,
        };
    }
    if (partialError) return { error: partialError, reviewable: true };
    session.completed = true;
    return { error: null };
  } catch (error) {
    return {
      error: errMessage(error),
      membershipChanged: error instanceof ApiError && error.status === 409,
    };
  } finally {
    persist(session);
  }
}
