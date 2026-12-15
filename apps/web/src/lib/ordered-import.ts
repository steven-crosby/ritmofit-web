import { providerTrackIdAliases } from '@ritmofit/music';
import { PLAYLIST_SONG_BLOCK_CAP } from '@ritmofit/shared';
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
  /** A standalone row Add does not consume a slot in a later batch. */
  addedIndividually?: boolean;
  /** Existing placements shown as duplicates when the instructor chose this occurrence. */
  confirmedPlacementIds?: string[];
  /** Last observed reassignment of this occurrence, separate from its resolved source. */
  observedTrackId?: string;
}
export interface OrderedImportSession {
  entries: ImportOccurrence[];
  /** Class-level saved playlist picks, including successes. Null requires fresh review. */
  songBlockIds?: string[] | null;
  /** Review blocks automatic retry without discarding the batch's occupied slots. */
  selectionNeedsReview?: boolean;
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

/** Missing or invalid intent must never mean "select the whole playlist". */
export function savedSelection(session: OrderedImportSession) {
  const ids = session.songBlockIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > PLAYLIST_SONG_BLOCK_CAP) return null;
  const selected = new Set(ids);
  const entries = session.entries.filter((e) => selected.has(e.id));
  if (
    selected.size !== ids.length ||
    entries.length !== ids.length ||
    new Set(entries.map((e) => e.id)).size !== ids.length
  )
    return null;
  return entries.filter((e) => !e.removed);
}

/** Legacy sessions lack pick IDs. Reserve known placements without inferring
 * any unresolved choices, excluding only rows known to be standalone adds. */
export function savedBatchPlacements(session: OrderedImportSession) {
  const selection = savedSelection(session);
  return selection
    ? selection.filter((e) => e.added)
    : session.entries.filter((e) => e.added && !e.addedIndividually);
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
    const matches =
      saved.entries.length === candidates.length &&
      saved.entries.every(
        (e, i) =>
          e.candidate.provider === candidates[i]!.provider &&
          e.candidate.providerTrackId === candidates[i]!.providerTrackId,
      );
    if (matches || saved.pending || (saved.started && saved.entries.some((e) => !e.added))) {
      // Preserve the original selection and order if the source changed mid-import.
      return { ...saved, sourceChanged: !matches };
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
export async function reconcileOrderedImport(
  classId: string,
  session: OrderedImportSession,
  isCurrent?: () => boolean,
) {
  const current = await listClassTracks(classId);
  // A retired playlist read must not overwrite a newer selection or receipt.
  if (isCurrent?.() === false) return current;
  const trackByPlacement = new Map(current.map((row) => [row.id, row.trackId]));
  for (const entry of session.entries) {
    if (entry.added && !trackByPlacement.has(entry.id)) entry.removed = true;
    entry.added = trackByPlacement.has(entry.id);
    if (entry.added) {
      entry.removed = false;
      // A placement can have been reassigned since this tab last saw it.
      if (
        Array.isArray(session.songBlockIds) &&
        session.songBlockIds.includes(entry.id) &&
        trackByPlacement.get(entry.id) !== (entry.observedTrackId ?? entry.trackId)
      ) {
        session.selectionNeedsReview = true;
        entry.observedTrackId = trackByPlacement.get(entry.id);
      }
    }
  }
  try {
    // Song blocks always append. A reorder never creates new work.
    if (!session.songBlockIds) mergeImportOrder(current, session.entries, []);
    session.needsRecovery = false;
  } catch {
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
  onConflict: 'reject' | 'append-row' = 'reject',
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
    // An explicit Add authorizes just one placement, even in a plan block.
    // Preserve the instructor's order instead of offering a bulk recovery action.
    if (onConflict === 'append-row' && placements.length === 1)
      return [...new Set([...currentIds, ...incomingIds])];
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
  } & (
    | { source?: 'saved'; reviewedMembership?: ReadonlyMap<string, string[]> }
    | { source: 'url'; expectedUserId: string }
  ) = {},
) {
  const fromUrl = options.source === 'url';
  const saved =
    !fromUrl &&
    !planBlockId &&
    (options.source === 'saved' ||
      session.songBlockIds !== undefined ||
      (options.songBlocks && selectedIds !== undefined));
  // An explicit row Add targets just that row. A bulk retry without IDs must
  // recover the stored selection, never fall through to all source entries.
  const retry = saved && !selectedIds && session.started;
  const blockSelection = saved && (options.songBlocks || !selectedIds);
  const songBlocks =
    fromUrl ||
    options.songBlocks ||
    blockSelection ||
    (saved && savedSelection(session)?.some((e) => selectedIds?.has(e.id)));
  if (saved && !options.confirmOnly) {
    if (session.pending) return { error: 'Confirm the previous import first.' };
    if (session.selectionNeedsReview && (retry || !blockSelection))
      return { error: 'Review your song selection before importing.' };
    if (blockSelection && !retry) {
      // Persist before the first await, including when every resolution fails.
      // Edits replace unresolved picks, never the successful part of this batch.
      const ids = new Set(selectedIds ?? session.entries.map((e) => e.id));
      for (const entry of savedBatchPlacements(session)) ids.add(entry.id);
      const picks = session.entries.filter((e) => ids.has(e.id));
      if (!picks.length || picks.length > PLAYLIST_SONG_BLOCK_CAP || picks.length !== ids.size)
        return { error: 'Review your song selection before importing.' };
      session.songBlockIds = picks.map((e) => e.id);
      session.selectionNeedsReview = false;
      for (const entry of picks) {
        entry.removed = false;
        if (entry.added) continue;
        entry.addedIndividually = false;
        entry.observedTrackId = undefined;
        // Only the occurrences shown with a duplicate badge can authorize repeats.
        const { provider, providerTrackId } = entry.candidate;
        entry.confirmedPlacementIds =
          options.source === 'saved'
            ? (options.reviewedMembership?.get(providerTrackKey(provider, providerTrackId)) ?? [])
            : [];
      }
    } else if (!songBlocks && selectedIds) {
      for (const entry of session.entries)
        if (!entry.added && selectedIds.has(entry.id)) entry.addedIndividually = true;
    }
  }
  session.started = true;
  persist(session);
  const ensureCurrentAccount = () => {
    if (options.isAccountCurrent?.() === false)
      throw new Error('The active account changed. Sign in to resume this import.');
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
    if (options.confirmOnly) {
      await reconcileOrderedImport(classId, session);
      return { error: null };
    }
    await reconcileOrderedImport(classId, session);
    if (blockSelection) {
      const selection = savedSelection(session);
      if (!selection || session.selectionNeedsReview)
        return { error: 'Review your song selection before importing.' };
      selectedIds = new Set(selection.map((e) => e.id));
    }
    // A URL retry finishes its original selection without restoring deleted songs.
    const wanted = session.entries.filter(
      (e) =>
        !e.added &&
        !(fromUrl && e.removed) &&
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
      const current = await listClassTracks(classId);
      ensureCurrentAccount();
      if (fromUrl || (saved && songBlocks)) {
        // Compare both library and provider identity against the placement snapshot
        // guarded by expectedTracks. Source repetitions belong to this import.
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
        if (
          saved &&
          (duplicate || chunk.some((entry) => current.some((row) => row.id === entry.id)))
        ) {
          session.selectionNeedsReview = true;
          throw new Error(
            'The class changed during import. Review your selection before adding more songs.',
          );
        }
        if (duplicate) return false;
      }
      const placements = chunk.map(({ id, trackId }) => ({ id, trackId }));
      // URL imports append song blocks after any blocks that already exist.
      const operation = {
        operationId: crypto.randomUUID(),
        expectedTracks: current.map(({ id, position, updatedAt }) => ({ id, position, updatedAt })),
        orderedIds:
          fromUrl || (saved && songBlocks) || session.keepCurrentOrder
            ? [
                ...current.map((row) => row.id),
                ...placements
                  .filter((p) => !current.some((row) => row.id === p.id))
                  .map((p) => p.id),
              ]
            : mergeImportOrder(
                current,
                session.entries,
                placements,
                options.source === 'saved' && selectedIds?.size === 1 ? 'append-row' : 'reject',
              ),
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
    if (partialError) return { error: partialError, reviewable: true };
    if (fromUrl) session.completed = true;
    return { error: null };
  } catch (error) {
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
