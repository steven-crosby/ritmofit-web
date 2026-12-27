import { providerTrackIdAliases } from '@ritmofit/music';
import type {
  ClassTrack,
  GuardedImportClassTracks,
  ImportClassTracks,
  Provider,
  ProviderPlaylistSummary,
  RunPayloadTrackEntry,
  TrackSearchResult,
} from '@ritmofit/shared';
import { ApiError, getRunPayload, importClassTracks, importTrack, listClassTracks } from './api.js';
import { errMessage } from './errors.js';

/** Class membership key shared by equivalent provider references. */
export function providerTrackKey(provider: Provider, providerTrackId: string): string {
  const alias = providerTrackIdAliases(provider, providerTrackId)[1];
  const id = alias && alias < providerTrackId ? alias : providerTrackId;
  return `${provider}:${id}`;
}

export function providerTrackKeysFromRun(
  tracks:
    | readonly {
        providerRefs?: readonly { provider: Provider; providerTrackId: string }[];
      }[]
    | null
    | undefined,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const entry of tracks ?? []) {
    for (const ref of entry.providerRefs ?? []) {
      keys.add(providerTrackKey(ref.provider, ref.providerTrackId));
    }
  }
  return keys;
}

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
  /** Occurrence ids the instructor chose. Absent when the import is the whole list. */
  chosen?: string[];
  pending?: ImportClassTracks | GuardedImportClassTracks;
  pendingEndpoint?: 'guarded';
  pendingPartialError?: string;
  completed?: boolean;
  storageKey?: string;
  started?: boolean;
  sourceChanged?: boolean;
  needsRecovery?: boolean;
  keepCurrentOrder?: boolean;
  sourcePlaylist?: ProviderPlaylistSummary;
}

/** The occurrences this import is for: the chosen ones, or every one without a choice. */
export function importedEntries({ entries, chosen }: OrderedImportSession): ImportOccurrence[] {
  return chosen ? entries.filter((e) => chosen.includes(e.id)) : entries;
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

export function pendingOrderedImports(prefix: string): OrderedImportSession[] {
  const pending: OrderedImportSession[] = [];
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const saved = restoreOrderedImport(key);
      if (saved?.pending) pending.push(saved);
    }
  } catch {
    /* In-memory recovery is still available when storage is disabled. */
  }
  return pending;
}
export function createOrderedImport(
  candidates: TrackSearchResult[],
  storageKey?: string,
): OrderedImportSession {
  const saved = storageKey ? restoreOrderedImport(storageKey) : null;
  if (saved) {
    const same = (e: ImportOccurrence, candidate: TrackSearchResult) =>
      e.candidate.provider === candidate.provider &&
      e.candidate.providerTrackId === candidate.providerTrackId;
    const matches =
      saved.entries.length === candidates.length &&
      saved.entries.every((e, i) => same(e, candidates[i]!));
    // A choice holds nothing back: no action here finishes it without a new, explicit pick.
    const unfinished = !saved.chosen && saved.entries.some((e) => !e.added);
    if (matches || saved.pending || (saved.started && unfinished)) {
      // Preserve the original selection and order if the source changed mid-import.
      return { ...saved, sourceChanged: !matches };
    }
    if (saved.chosen) {
      // Follow the new list, but keep the ids of songs already placed. A repeated recording
      // keeps the chosen copy next, so a later Retry of the choice finds it already added.
      const rank = (e: ImportOccurrence) => (e.added ? 2 : Number(saved.chosen!.includes(e.id)));
      const left = [...saved.entries].sort((a, b) => rank(b) - rank(a));
      const entries = candidates.map((candidate) => {
        const index = left.findIndex((e) => same(e, candidate));
        return index < 0
          ? { id: crypto.randomUUID(), candidate, added: false }
          : left.splice(index, 1)[0]!;
      });
      return { ...saved, entries, sourceChanged: false };
    }
  }
  return {
    entries: candidates.map((candidate) => ({ id: crypto.randomUUID(), candidate, added: false })),
    storageKey,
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
  try {
    mergeImportOrder(current, session.entries, []);
    session.needsRecovery = false;
    if (session.chosen) session.keepCurrentOrder = false;
  } catch {
    // The Worker appends song blocks, so a class can leave playlist order on its own. A choice
    // then adds at the end without asking.
    if (session.chosen) session.keepCurrentOrder = true;
    session.needsRecovery = !session.keepCurrentOrder && session.entries.some((e) => !e.added);
  }
  persist(session);
  return current;
}

/** Explicitly honor the instructor's current arrangement on subsequent retries. */
export function preserveImportArrangement(session: OrderedImportSession) {
  session.keepCurrentOrder = true;
  session.needsRecovery = false;
  persist(session);
}

/** Insert recovered occurrences at their source position without moving unrelated
 * songs. Refuse to undo a deliberate reorder/deletion of previously imported work.
 */
export function mergeImportOrder(
  existing: ClassTrack[],
  entries: ImportOccurrence[],
  placements: ImportClassTracks['placements'],
): string[] {
  const currentIds = new Set(existing.map((r) => r.id));
  const incomingIds = new Set(placements.map((r) => r.id));
  const group = entries
    .filter((e) => currentIds.has(e.id) || incomingIds.has(e.id))
    .map((e) => e.id);
  const groupSet = new Set(group);
  const existingGroup = existing.filter((r) => groupSet.has(r.id)).map((r) => r.id);
  const groupPositions = existing.flatMap((r, index) => (groupSet.has(r.id) ? [index] : []));
  if (
    existingGroup.join() !== group.filter((id) => currentIds.has(id)).join() ||
    groupPositions.some((position, index) => position !== groupPositions[0]! + index) ||
    entries.some((e) => e.added && !currentIds.has(e.id))
  ) {
    throw new Error(
      'Previously imported songs were moved or removed. Add remaining songs at end to keep your current arrangement.',
    );
  }
  const first = existing.findIndex((r) => groupSet.has(r.id));
  const insertion =
    first < 0
      ? existing.length
      : existing.slice(0, first).filter((r) => !groupSet.has(r.id)).length;
  const unrelated = existing.filter((r) => !groupSet.has(r.id)).map((r) => r.id);
  unrelated.splice(insertion, 0, ...group);
  return unrelated;
}

// Only the guarded snapshot conflict can be rebuilt. It may include a
// concurrent duplicate, so rebuilding must still recheck membership.
function staleImportSnapshot(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === 'CONFLICT' &&
    error.message === 'The class changed during import. Retry to use its current order.'
  );
}

/** Resolve library songs with bounded concurrency, then commit placements as an
 * ordered unit. Failed provider resolution doesn't erase source ordinals. Keep
 * the exact pending operation after an uncertain response; never append anew.
 */
export async function runOrderedImport(
  classId: string,
  session: OrderedImportSession,
  selectedIds?: Set<string>,
  planBlockId?: string | null,
  options: {
    confirmOnly?: boolean;
    songBlocks?: boolean;
    isAccountCurrent?: () => boolean;
    recoverTransport?: () => boolean;
  } & ({ source?: 'collection' } | { source: 'url'; expectedUserId: string }) = {},
) {
  const fromUrl = options.source === 'url';
  const songBlocks = options.songBlocks || fromUrl;
  session.started = true;
  persist(session);
  const ensureCurrentAccount = () => {
    if (options.isAccountCurrent?.() === false)
      throw new Error('The active account changed. Sign in to resume this import.');
  };
  // Music counts must describe a successful membership read. If the read
  // fails, keep confirmation available without treating old flags as current.
  const collection = options.source === 'collection';
  let membershipUnknown = false;
  const readMembership = async () => {
    membershipUnknown = collection;
    const current = await reconcileOrderedImport(classId, session);
    membershipUnknown = false;
    return current;
  };
  const commitPending = async (replaying: boolean, allowRetiredAccount = false) => {
    const pending = session.pending!;
    persist(session);
    const clearPending = () => {
      session.pending = undefined;
      session.pendingEndpoint = undefined;
      session.pendingPartialError = undefined;
    };
    try {
      // A retired Dashboard may only replay a previously submitted guarded
      // body. The Worker binds that body to its original account before lookup
      // or placement, including when another account is now authenticated.
      if (!allowRetiredAccount) ensureCurrentAccount();
      if (session.pendingEndpoint === 'guarded')
        await importClassTracks(classId, pending, 'guarded');
      else await importClassTracks(classId, pending);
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
        const blockedBeforeReceipt =
          (replaying || session.pendingEndpoint === 'guarded') &&
          [401, 403, 404].includes(error.status);
        if (!blockedBeforeReceipt) clearPending();
      }
      persist(session);
      throw error;
    }
  };
  const settlePending = async (replaying: boolean) => {
    try {
      await commitPending(replaying);
    } catch (error) {
      if (
        !fromUrl ||
        !session.pending ||
        session.pendingEndpoint !== 'guarded' ||
        !options.recoverTransport?.() ||
        !(
          error instanceof TypeError ||
          (error instanceof ApiError && (error.code === 'NETWORK_ERROR' || error.status >= 500))
        )
      )
        throw error;
      // The submitted placement can still commit after either a failed fetch
      // or a failed response body. Retry the same guarded operation once.
      await commitPending(true, true);
    }
  };
  try {
    ensureCurrentAccount();
    let recoveredPartial: { ids: Set<string>; error: string } | undefined;
    if (session.pending) {
      const pending = session.pending;
      const partialError = session.pendingPartialError;
      try {
        await settlePending(true);
      } catch (error) {
        if (!fromUrl || !partialError || options.confirmOnly || !staleImportSnapshot(error))
          throw error;
        recoveredPartial = {
          ids: new Set(pending.placements.map(({ id }) => id)),
          error: partialError,
        };
      }
    }
    ensureCurrentAccount();
    await readMembership();
    if (options.confirmOnly) return { error: null };
    // A collection or URL retry finishes the original selection. The saved
    // picker can explicitly select a removed occurrence again.
    const respectRemovals = fromUrl || collection;
    const wanted = (selectedIds ? session.entries : importedEntries(session)).filter(
      (e) =>
        !e.added &&
        !(respectRemovals && e.removed) &&
        (recoveredPartial ? recoveredPartial.ids.has(e.id) : !selectedIds || selectedIds.has(e.id)),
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
            const track =
              options.source === 'url'
                ? importTrack(candidate.provider, candidate.providerTrackId, options.expectedUserId)
                : importTrack(candidate.provider, candidate.providerTrackId);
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
    // Song-block commits are one request: the cap is 15 placements, and a
    // planBlockId on the same body is rejected. Other commits keep 100-chunks.
    const ownedPlacementIds = new Set(session.entries.map((entry) => entry.id));
    const resolvedEntries = wanted.filter(
      (entry): entry is ImportOccurrence & { trackId: string } => entry.trackId != null,
    );
    const chunkSize = songBlocks ? Math.max(resolvedEntries.length, 1) : 100;
    const rateLimit = failures.find((error) => error instanceof ApiError && error.status === 429);
    const missed = wanted.length === 1 ? '1 song' : `${failures.length} of ${wanted.length} songs`;
    const partialError =
      recoveredPartial?.error ??
      (fromUrl && failures.length > 0
        ? `Couldn’t import ${missed}. ${errMessage(rateLimit ?? failures[0])}`
        : undefined);
    const commitChunk = async (chunk: typeof resolvedEntries): Promise<boolean> => {
      ensureCurrentAccount();
      // Resolution can outlast a Builder edit. Use the exact snapshot the
      // Worker will guard for both the placement order and collection counts.
      const current =
        collection || session.chosen ? await readMembership() : await listClassTracks(classId);
      if (collection) {
        chunk = chunk.filter((entry) => !entry.added && !entry.removed);
        if (!chunk.length) return true;
      }
      ensureCurrentAccount();
      if (fromUrl) {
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
      }
      const placements = chunk.map(({ id, trackId }) => ({ id, trackId }));
      // URL imports append song blocks after any blocks that already exist.
      const operation = {
        operationId: crypto.randomUUID(),
        expectedTracks: current.map(({ id, position, updatedAt }) => ({ id, position, updatedAt })),
        orderedIds:
          fromUrl || session.keepCurrentOrder
            ? [
                ...current.map((row) => row.id),
                ...placements
                  .filter((p) => !current.some((row) => row.id === p.id))
                  .map((p) => p.id),
              ]
            : mergeImportOrder(current, session.entries, placements),
      };
      session.pending =
        options.source === 'url'
          ? {
              ...operation,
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
            }
          : {
              ...operation,
              placements,
              ...(songBlocks ? { songBlocks: true as const } : planBlockId ? { planBlockId } : {}),
            };
      session.pendingEndpoint = fromUrl ? 'guarded' : undefined;
      session.pendingPartialError = partialError;
      await settlePending(false);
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
    for (let i = 0; i < resolvedEntries.length; i += chunkSize) {
      const chunk = resolvedEntries.slice(i, i + chunkSize);
      const committed = partialError ? await commitPartialChunk(chunk) : await commitChunk(chunk);
      if (!committed)
        return {
          error: 'A song is already in this class. Review the remaining songs.',
          membershipChanged: true,
        };
    }
    if (collection && failures.length && !resolvedEntries.length) await readMembership();
    if (partialError) return { error: partialError, reviewable: true };
    if (fromUrl) session.completed = true;
    return { error: null };
  } catch (error) {
    // A rejected snapshot means even the last successful GET is stale.
    // Reconcile only, leaving any new write to an explicit retry.
    if (
      collection &&
      !membershipUnknown &&
      !session.pending &&
      error instanceof ApiError &&
      error.status === 409
    ) {
      try {
        await readMembership();
      } catch (readError) {
        return { error: errMessage(readError), membershipUnknown: true };
      }
    }
    if (membershipUnknown) return { error: errMessage(error), membershipUnknown: true };
    const message = errMessage(error);
    if (message.startsWith('Previously imported songs')) session.needsRecovery = true;
    return {
      error: message,
      membershipChanged: fromUrl && error instanceof ApiError && error.status === 409,
    };
  } finally {
    persist(session);
  }
}
