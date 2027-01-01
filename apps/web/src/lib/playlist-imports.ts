import { useSyncExternalStore } from 'react';
import type {
  ClassTrack,
  GuardedImportClassTracks,
  ImportClassTracks,
  ProviderPlaylistSummary,
  RunPayloadTrackEntry,
  TrackSearchResult,
} from '@ritmofit/shared';
import {
  ApiError,
  getRunPayload,
  importClassTracks,
  importTrack,
  listClassTracks,
  listPlaylistTracks,
} from './api.js';
import { errMessage } from './errors.js';
import { providerTrackKey, staleImportSnapshot } from './import-identity.js';

/**
 * One record per import (RF-330, saved-playlist-recovery-plan.md). It holds only the
 * songs the instructor asked for. The class, never this record, says what is in the
 * class, and the playlist is only a list to choose from.
 */
export interface PlaylistImportSong {
  /** The fixed placement ID. Every attempt uses it, so a late commit can't add a second copy. */
  id: string;
  candidate: TrackSearchResult;
  /**
   * Which of the recording's rows in the playlist this is, from 1. It tells repeats apart
   * even after other songs move. Older records don't have it.
   */
  repeat?: number;
  /** The library track, once resolved. */
  trackId?: string;
  /**
   * `open` still has to be added. The rest are settled and never reopen: `placed` by this
   * import, `covered` by a copy the instructor hadn't seen, or `dropped` by the instructor
   * or a write the class can't take.
   */
  state: 'open' | 'placed' | 'covered' | 'dropped';
  /** Copies already in the class that the instructor saw when choosing this song. */
  confirmedPlacementIds: string[];
  /** The copy that settled a covered song. One copy accounts for one song. */
  coveredBy?: string;
  /** A placed song the last class read didn't find: it was deleted since. */
  deleted?: boolean;
}

export interface PlaylistImport {
  id: string;
  userId: string;
  classId: string;
  /** The one plan block these songs go to, or null for the class. */
  planBlockId: string | null;
  /** Each song becomes its own block, through the guarded route. */
  songBlocks: boolean;
  sourcePlaylist?: ProviderPlaylistSummary;
  songs: PlaylistImportSong[];
  /** A write whose outcome is unknown. Only this exact request may settle it. */
  pending?: ImportClassTracks | GuardedImportClassTracks;
  /** The last attempt couldn't read the class, so counts may be out of date. */
  classUnread?: boolean;
  /** Why the last attempt stopped or left songs open. */
  error?: string | null;
  /** The import that took over when the instructor chose different songs. */
  replacedBy?: string;
}

export interface PlaylistImportOutcome {
  error: string | null;
  /** The placements the last class read found, or null when nothing was read. */
  placementIds: string[] | null;
  /** That read with every song's recordings, when `details` asked for them. */
  copies?: ClassCopies;
}

const STORAGE_PREFIX = 'ritmo-playlist-import:';
const MAX_CLASS_READS = 3;
const ACCOUNT_CHANGED = 'The active account changed. Sign in to resume this import.';

const records = new Map<string, PlaylistImport>();
const loadedScopes = new Set<string>();
const running = new Map<string, { run: Promise<PlaylistImportOutcome>; addsSongs: boolean }>();
/** Imports about to be replaced. A run that is still going starts no new write for them. */
const replacing = new Set<string>();
const listeners = new Set<() => void>();
const unfinishedCache = new Map<string, PlaylistImport[]>();

const scopeOf = (userId: string, classId: string) =>
  `${STORAGE_PREFIX}${encodeURIComponent(userId)}:${classId}:`;
const storageKey = (record: PlaylistImport) =>
  `${scopeOf(record.userId, record.classId)}${record.id}`;

export const openSongs = (record: PlaylistImport) =>
  record.songs.filter((song) => song.state === 'open');
export const isUnfinished = (record: PlaylistImport) =>
  record.pending != null || record.songs.some((song) => song.state === 'open');

function isRecord(value: unknown): value is PlaylistImport {
  const record = value as PlaylistImport | null;
  return (
    record != null &&
    typeof record.id === 'string' &&
    typeof record.userId === 'string' &&
    typeof record.classId === 'string' &&
    Array.isArray(record.songs) &&
    record.songs.every(
      (song) =>
        typeof song.id === 'string' &&
        typeof song.state === 'string' &&
        Array.isArray(song.confirmedPlacementIds) &&
        song.candidate != null,
    )
  );
}

/** Read this tab's saved imports for one account and class, once. */
function load(userId: string, classId: string) {
  const scope = scopeOf(userId, classId);
  if (loadedScopes.has(scope)) return;
  loadedScopes.add(scope);
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(scope)) continue;
      try {
        const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
        if (isRecord(saved) && saved.userId === userId && !records.has(saved.id))
          records.set(saved.id, saved);
      } catch {
        /* An unreadable record can't be finished. */
      }
    }
  } catch {
    /* Storage may be unavailable. Records then last until the page reloads. */
  }
}

function save(record: PlaylistImport) {
  records.set(record.id, record);
  try {
    if (isUnfinished(record)) sessionStorage.setItem(storageKey(record), JSON.stringify(record));
    else sessionStorage.removeItem(storageKey(record));
  } catch {
    /* The record in memory still works for this page. */
  }
  unfinishedCache.clear();
  for (const listener of listeners) listener();
}

const current = (id: string): PlaylistImport => {
  const record = records.get(id);
  if (!record) throw new Error('This import is no longer available.');
  return record;
};
const patch = (id: string, change: Partial<PlaylistImport>) => save({ ...current(id), ...change });

const keyOf = ({ provider, providerTrackId }: TrackSearchResult) =>
  providerTrackKey(provider, providerTrackId);

/** For each row of a whole playlist, which of its recording's rows it is, from 1. */
export function playlistRepeats(rows: readonly TrackSearchResult[]): number[] {
  const counts = new Map<string, number>();
  return rows.map((row) => {
    const count = (counts.get(keyOf(row)) ?? 0) + 1;
    counts.set(keyOf(row), count);
    return count;
  });
}

export function createPlaylistImport(input: {
  userId: string;
  classId: string;
  planBlockId?: string | null;
  songBlocks?: boolean;
  sourcePlaylist?: ProviderPlaylistSummary;
  songs: readonly {
    candidate: TrackSearchResult;
    repeat?: number;
    confirmedPlacementIds?: readonly string[];
  }[];
}): PlaylistImport {
  load(input.userId, input.classId);
  const record: PlaylistImport = {
    id: crypto.randomUUID(),
    userId: input.userId,
    classId: input.classId,
    planBlockId: input.planBlockId ?? null,
    songBlocks: input.songBlocks === true,
    sourcePlaylist: input.sourcePlaylist,
    songs: input.songs.map(({ candidate, repeat, confirmedPlacementIds }) => ({
      id: crypto.randomUUID(),
      candidate,
      repeat,
      state: 'open',
      confirmedPlacementIds: [...(confirmedPlacementIds ?? [])],
    })),
  };
  save(record);
  return record;
}

export function getPlaylistImport(id: string): PlaylistImport | undefined {
  return records.get(id);
}

const NONE: PlaylistImport[] = [];

/** The account's imports for a class that still have something to finish, oldest first. */
export function unfinishedImports(userId: string, classId: string): PlaylistImport[] {
  load(userId, classId);
  const scope = scopeOf(userId, classId);
  const cached = unfinishedCache.get(scope);
  if (cached) return cached;
  const found = [...records.values()].filter(
    (record) => record.userId === userId && record.classId === classId && isUnfinished(record),
  );
  const result = found.length > 0 ? found : NONE;
  unfinishedCache.set(scope, result);
  return result;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUnfinishedImports(userId: string, classId: string): PlaylistImport[] {
  return useSyncExternalStore(subscribe, () => unfinishedImports(userId, classId));
}

export function usePlaylistImport(id: string | undefined): PlaylistImport | undefined {
  return useSyncExternalStore(subscribe, () => (id ? records.get(id) : undefined));
}

/** A class as one read found it: its placements, and the recordings each one can be. */
export interface ClassCopies {
  rows: Pick<ClassTrack, 'id' | 'trackId' | 'planBlockId'>[];
  keys: ReadonlyMap<string, ReadonlySet<string>>;
}

export function classCopies(
  rows: ClassCopies['rows'],
  entries: readonly RunPayloadTrackEntry[],
): ClassCopies {
  return {
    rows,
    keys: new Map(
      entries.map((entry) => [
        entry.classTrackId,
        new Set(
          entry.providerRefs.map((ref) => providerTrackKey(ref.provider, ref.providerTrackId)),
        ),
      ]),
    ),
  };
}

/** What the open Builder shows of its class. */
export interface ClassContents {
  trackIds: ReadonlySet<string>;
  /** Null while the class details are missing, so nothing can say which songs are in class. */
  copies: ClassCopies | null;
}

/** Placement IDs by recording, for the class or for the songs of one plan block. */
export function placementsByRecording(
  copies: ClassCopies,
  planBlockId: string | null = null,
): ReadonlyMap<string, string[]> {
  const found = new Map<string, string[]>();
  for (const row of copies.rows) {
    if (planBlockId && row.planBlockId !== planBlockId) continue;
    for (const key of copies.keys.get(row.id) ?? []) {
      found.set(key, [...(found.get(key) ?? []), row.id]);
    }
  }
  return found;
}

/**
 * Settle the open songs the class already accounts for. A song in an uncertain write is
 * left alone, because only confirming that write can say whether it was placed.
 */
function settle(record: PlaylistImport, copies: ClassCopies): PlaylistImport {
  const present = new Set(copies.rows.map((row) => row.id));
  const own = new Set(record.songs.map((song) => song.id));
  const uncertain = new Set(record.pending?.placements.map((placement) => placement.id));
  const used = new Set(record.songs.flatMap((song) => song.coveredBy ?? []));
  let changed = false;
  const songs = record.songs.map((song): PlaylistImportSong => {
    if (song.state === 'placed') {
      const deleted = !present.has(song.id);
      if (deleted === (song.deleted === true)) return song;
      changed = true;
      return { ...song, deleted };
    }
    if (song.state !== 'open') return song;
    if (present.has(song.id)) {
      changed = true;
      return { ...song, state: 'placed', deleted: false };
    }
    if (uncertain.has(song.id)) return song;
    const key = providerTrackKey(song.candidate.provider, song.candidate.providerTrackId);
    const copy = copies.rows.find(
      (row) =>
        !own.has(row.id) &&
        !used.has(row.id) &&
        !song.confirmedPlacementIds.includes(row.id) &&
        (!record.planBlockId || row.planBlockId === record.planBlockId) &&
        (copies.keys.get(row.id)?.has(key) ||
          (song.trackId != null && row.trackId === song.trackId)),
    );
    if (!copy) return song;
    used.add(copy.id);
    changed = true;
    return { ...song, state: 'covered', coveredBy: copy.id };
  });
  if (!changed) return record;
  // A write saves all of its songs or none, so seeing every one of them confirms it.
  const confirmed = uncertain.size > 0 && [...uncertain].every((id) => present.has(id));
  return confirmed ? { ...record, songs, pending: undefined, error: null } : { ...record, songs };
}

/** Settle unfinished songs early, whenever the Builder loads the class's details. */
export function settleImports(userId: string, classId: string, copies: ClassCopies) {
  for (const record of unfinishedImports(userId, classId)) {
    const settled = settle(record, copies);
    if (settled !== record) save(settled);
  }
}

/** The class rows and the details that hold each song's provider reference, as one snapshot. */
async function readClass(
  classId: string,
  own: ReadonlySet<string>,
): Promise<{ rows: ClassTrack[]; copies: ClassCopies }> {
  for (let attempt = 0; attempt < MAX_CLASS_READS; attempt++) {
    const rows = await listClassTracks(classId);
    // Only another copy needs its provider reference. An import's own placements don't.
    if (rows.every((row) => own.has(row.id))) return { rows, copies: classCopies(rows, []) };
    const entries = (await getRunPayload(classId)).tracks;
    const trackOf = new Map(entries.map((entry) => [entry.classTrackId, entry.track.id]));
    if (entries.length === rows.length && rows.every((row) => trackOf.get(row.id) === row.trackId))
      return { rows, copies: classCopies(rows, entries) };
  }
  throw new Error('This class kept changing while we checked it. Try again.');
}

const isGuarded = (
  body: ImportClassTracks | GuardedImportClassTracks,
): body is GuardedImportClassTracks => 'expectedUserId' in body;

/**
 * Send the saved write. It stays pending unless the Worker's answer proves the outcome.
 * Account and access checks run before the receipt lookup, and a rate limit before
 * everything, so those answers to a repeat say nothing about the first attempt.
 */
async function sendPending(id: string, repeat: boolean) {
  const record = current(id);
  const pending = record.pending!;
  try {
    if (isGuarded(pending)) await importClassTracks(record.classId, pending, 'guarded');
    else await importClassTracks(record.classId, pending);
  } catch (error) {
    // The Builder's own read showed these songs while the answer was on its way.
    if (current(id).pending?.operationId !== pending.operationId) return;
    if (!(error instanceof ApiError) || error.status < 400 || error.status >= 500) throw error;
    if (error.status === 408) throw error;
    if (repeat && [401, 403, 404, 429].includes(error.status)) throw error;
    // The class can't take this write as it stands (a full free timeline, for example).
    // Offering Retry would only repeat the refusal.
    const refused = error.status === 409 && !staleImportSnapshot(error);
    const sent = new Set(pending.placements.map((placement) => placement.id));
    const latest = current(id);
    save({
      ...latest,
      pending: undefined,
      songs: refused
        ? latest.songs.map((song) =>
            sent.has(song.id) && song.state === 'open' ? { ...song, state: 'dropped' } : song,
          )
        : latest.songs,
    });
    throw error;
  }
  const placed = new Set(pending.placements.map((placement) => placement.id));
  const latest = current(id);
  save({
    ...latest,
    pending: undefined,
    songs: latest.songs.map((song) =>
      placed.has(song.id) ? { ...song, state: 'placed', coveredBy: undefined } : song,
    ),
  });
}

function buildWrite(
  record: PlaylistImport,
  rows: ClassTrack[],
  songs: (PlaylistImportSong & { trackId: string })[],
): ImportClassTracks | GuardedImportClassTracks {
  const operation = {
    operationId: crypto.randomUUID(),
    expectedTracks: rows.map(({ id, position, updatedAt }) => ({ id, position, updatedAt })),
    // Songs already in the class keep their order. New ones go at the end.
    orderedIds: [...rows.map((row) => row.id), ...songs.map((song) => song.id)],
  };
  if (!record.songBlocks) {
    return {
      ...operation,
      placements: songs.map(({ id, trackId }) => ({ id, trackId })),
      ...(record.planBlockId ? { planBlockId: record.planBlockId } : {}),
    };
  }
  const accounted = record.songs.flatMap((song) => [
    song.id,
    ...(song.coveredBy ? [song.coveredBy] : []),
  ]);
  return {
    ...operation,
    expectedUserId: record.userId,
    songBlocks: true,
    placements: songs.map(({ id, trackId, candidate, confirmedPlacementIds }) => ({
      id,
      trackId,
      duplicateGuard: {
        provider: candidate.provider,
        providerTrackId: candidate.providerTrackId,
        allowedPlacementIds: [...new Set([...accounted, ...confirmedPlacementIds])],
      },
    })),
  };
}

interface RunOptions {
  /** Settle an uncertain write and recount, without adding anything new. */
  confirmOnly?: boolean;
  /** Read every song's recordings, this import's own included. */
  details?: boolean;
  isAccountCurrent?: () => boolean;
}

async function perform(id: string, options: RunOptions): Promise<PlaylistImportOutcome> {
  let placementIds: string[] | null = null;
  let copies: ClassCopies | undefined;
  const ensureAccount = () => {
    if (options.isAccountCurrent?.() === false) throw new Error(ACCOUNT_CHANGED);
  };
  const read = async () => {
    ensureAccount();
    patch(id, { classUnread: true });
    const found = await readClass(
      current(id).classId,
      new Set(options.details ? [] : current(id).songs.map((song) => song.id)),
    );
    copies = found.copies;
    placementIds = found.rows.map((row) => row.id);
    save({ ...settle(current(id), copies), classUnread: false });
    return found.rows;
  };
  const stop = (error: unknown): PlaylistImportOutcome => {
    // The instructor chose other songs meanwhile, so this import has nothing left to report.
    if (current(id).replacedBy) return { error: null, placementIds };
    const message = errMessage(error);
    patch(id, { error: message });
    return { error: message, placementIds };
  };

  try {
    ensureAccount();
    patch(id, { error: null });
    if (current(id).pending) {
      try {
        await sendPending(id, true);
      } catch (error) {
        // The class changed and the write never landed, so it can be rebuilt below.
        if (!staleImportSnapshot(error)) throw error;
      }
    }
    await read();
    if (options.confirmOnly) return { error: null, placementIds, copies };

    const failures: unknown[] = [];
    const resolving = new Map<string, Promise<string>>();
    const unresolved = openSongs(current(id)).filter((song) => song.trackId == null);
    for (let i = 0; i < unresolved.length; i += 4) {
      ensureAccount();
      await Promise.all(
        unresolved.slice(i, i + 4).map(async ({ id: songId, candidate }) => {
          const key = `${candidate.provider}:${candidate.providerTrackId}`;
          if (!resolving.has(key)) {
            resolving.set(
              key,
              importTrack(candidate.provider, candidate.providerTrackId).then((track) => track.id),
            );
          }
          try {
            const trackId = await resolving.get(key)!;
            const latest = current(id);
            save({
              ...latest,
              songs: latest.songs.map((song) => (song.id === songId ? { ...song, trackId } : song)),
            });
          } catch (error) {
            failures.push(error);
          }
        }),
      );
    }

    let rebuilt = false;
    for (;;) {
      const ready = () =>
        openSongs(current(id)).filter(
          (song): song is PlaylistImportSong & { trackId: string } => song.trackId != null,
        );
      if (ready().length === 0 || replacing.has(id)) break;
      const rows = await read();
      // Settling may have finished some of them against this exact snapshot.
      const songs = ready().slice(0, 100);
      if (songs.length === 0) break;
      ensureAccount();
      patch(id, { pending: buildWrite(current(id), rows, songs) });
      try {
        await sendPending(id, false);
        placementIds = [...rows.map((row) => row.id), ...songs.map((song) => song.id)];
      } catch (error) {
        if (!staleImportSnapshot(error) || rebuilt) throw error;
        rebuilt = true;
      }
    }
    if (failures.length > 0) {
      // A song that couldn't be found may have been added another way meanwhile.
      await read();
      const limited = failures.find((error) => error instanceof ApiError && error.status === 429);
      if (!current(id).replacedBy) patch(id, { error: errMessage(limited ?? failures[0]) });
    }
    return { error: null, placementIds };
  } catch (error) {
    // The class refused the write, so even the last read is out of date. Read it again for
    // the counts, and leave any new write to Retry.
    if (error instanceof ApiError && error.status === 409 && !current(id).pending) {
      try {
        await read();
      } catch {
        /* `classUnread` now says the counts are unconfirmed. */
      }
    }
    return stop(error);
  }
}

/** Hold an import until this work is done, so a Retry and a Dismiss never overlap. */
function hold(
  id: string,
  work: Promise<PlaylistImportOutcome>,
  addsSongs: boolean,
): Promise<PlaylistImportOutcome> {
  const run = work.finally(() => running.delete(id));
  running.set(id, { run, addsSongs });
  return run;
}

/** Finish one import's open songs and nothing else. A second call joins the first. */
export function runPlaylistImport(
  id: string,
  options: RunOptions = {},
): Promise<PlaylistImportOutcome> {
  const active = running.get(id);
  // A run that only confirms, or a dismissal, doesn't do what this call asks for.
  if (active && !options.confirmOnly && !active.addsSongs)
    return active.run.then(() => runPlaylistImport(id, options));
  if (active) return active.run;
  return hold(id, perform(id, options), !options.confirmOnly);
}

export const DISMISS_UNCONFIRMED =
  'We couldn’t confirm the last import. A song from it may already be in this class.';

/**
 * Drop an import's open songs. An uncertain write is confirmed first. When the Worker
 * says the class is out of reach, it can't be confirmed now, so drop it with a warning.
 */
export async function dismissPlaylistImport(
  id: string,
  isAccountCurrent?: () => boolean,
): Promise<{ dismissed: boolean; message: string | null }> {
  for (let active = running.get(id); active; active = running.get(id)) await active.run;
  const dropping = drop(id, isAccountCurrent);
  void hold(
    id,
    dropping.then(({ message }) => ({ error: message, placementIds: null })),
    false,
  );
  return dropping;
}

async function drop(
  id: string,
  isAccountCurrent?: () => boolean,
): Promise<{ dismissed: boolean; message: string | null }> {
  let message: string | null = null;
  if (current(id).pending) {
    if (isAccountCurrent?.() === false)
      return {
        dismissed: false,
        message: ACCOUNT_CHANGED,
      };
    try {
      await sendPending(id, true);
    } catch (error) {
      const outOfReach = error instanceof ApiError && [403, 404].includes(error.status);
      if (outOfReach) {
        message = DISMISS_UNCONFIRMED;
      } else if (current(id).pending) {
        const reason = `Couldn’t confirm the last import, so it wasn’t dismissed. ${errMessage(error)}`;
        patch(id, { error: reason });
        return { dismissed: false, message: reason };
      }
    }
  }
  close(id);
  return { dismissed: true, message };
}

/** Drop whatever is still open. Songs already placed stay. */
function close(id: string, replacedBy?: string) {
  const latest = current(id);
  save({
    ...latest,
    pending: undefined,
    error: null,
    replacedBy,
    songs: latest.songs.map((song) =>
      song.state === 'open' ? { ...song, state: 'dropped' } : song,
    ),
  });
}

/** A song to choose from when an unfinished import is replaced. */
export interface DifferentSong {
  id: string;
  candidate: TrackSearchResult;
  /** Where it is in the playlist now, from 0, or null once it left. */
  position: number | null;
  repeat?: number;
  /** Still unfinished, so it starts checked. */
  unfinished: boolean;
  alreadyInClass: boolean;
  /** The copies in the class when the list was made. They never settle this song. */
  confirmedPlacementIds: readonly string[];
}

/**
 * Songs to choose instead of an import's unfinished ones: the playlist as it is now, after
 * any unfinished song that left it. An uncertain write is confirmed first. No songs means
 * it couldn't be confirmed or read, which the message says, or nothing is unfinished now.
 */
export async function loadDifferentSongs(
  id: string,
  isAccountCurrent?: () => boolean,
): Promise<{
  songs: DifferentSong[] | null;
  message: string | null;
  placementIds: string[] | null;
}> {
  for (let active = running.get(id); active; active = running.get(id)) await active.run;
  const { error, placementIds, copies } = await hold(
    id,
    perform(id, { confirmOnly: true, details: true, isAccountCurrent }),
    false,
  );
  const { sourcePlaylist, planBlockId } = current(id);
  if (!copies || !sourcePlaylist || openSongs(current(id)).length === 0)
    return { songs: null, message: error, placementIds };
  let rows: TrackSearchResult[];
  try {
    rows = await listPlaylistTracks(sourcePlaylist.provider, sourcePlaylist.playlistId);
  } catch (failure) {
    const message = `Couldn’t load ${sourcePlaylist.name}. ${errMessage(failure)}`;
    if (isUnfinished(current(id))) patch(id, { error: message });
    return { songs: null, message, placementIds };
  }
  const open = openSongs(current(id));
  if (open.length === 0) return { songs: null, message: null, placementIds };

  const inClass = placementsByRecording(copies, planBlockId);
  const copiesOf = (candidate: TrackSearchResult) => inClass.get(keyOf(candidate)) ?? [];
  // Find each unfinished song's row: the same repeat, then one the class doesn't account for,
  // then any row with the recording.
  const nth = playlistRepeats(rows);
  const taken = new Set<number>();
  const without = (songs: PlaylistImportSong[], fits: (row: number, repeat?: number) => boolean) =>
    songs.filter(({ candidate, repeat }) => {
      const row = rows.findIndex(
        (other, index) =>
          !taken.has(index) && keyOf(other) === keyOf(candidate) && fits(index, repeat),
      );
      if (row >= 0) taken.add(row);
      return row < 0;
    });
  let left = without(open, (row, repeat) => nth[row] === repeat);
  left = without(left, (row) => nth[row]! > copiesOf(rows[row]!).length);
  left = without(left, () => true);

  const songs: DifferentSong[] = [
    ...left.map((song) => ({
      id: song.id,
      candidate: song.candidate,
      position: null,
      repeat: song.repeat,
      unfinished: true,
    })),
    ...rows.map((candidate, position) => ({
      id: String(position),
      candidate,
      position,
      repeat: nth[position],
      unfinished: taken.has(position),
    })),
  ].map((song) => ({
    ...song,
    alreadyInClass: false,
    confirmedPlacementIds: copiesOf(song.candidate),
  }));
  // One copy marks one row, and a row that isn't unfinished first.
  const unmarked = new Map([...inClass].map(([key, ids]) => [key, ids.length]));
  for (const unfinished of [false, true])
    for (const song of songs) {
      const count = unmarked.get(keyOf(song.candidate)) ?? 0;
      if (song.unfinished !== unfinished || count === 0) continue;
      song.alreadyInClass = true;
      unmarked.set(keyOf(song.candidate), count - 1);
    }
  return { songs, message: null, placementIds };
}

/**
 * Close an import's unfinished songs and ask for these instead, as a new import that still
 * has to run. Anything uncertain is confirmed first, and when it can't be, nothing changes.
 * A second call for the same import returns the import that already replaced it.
 */
export async function replacePlaylistImport(
  id: string,
  chosen: readonly DifferentSong[],
  isAccountCurrent?: () => boolean,
): Promise<{ id: string | null; message: string | null }> {
  // Only a write already sent has to be waited for. A Retry still looking songs up finds
  // none open once they are closed below, so it can't add one the instructor unchecked.
  while (current(id).pending) {
    replacing.add(id);
    try {
      const { error } = await runPlaylistImport(id, { confirmOnly: true, isAccountCurrent });
      // A refusal settles it too, and the new import can go ahead.
      if (error && current(id).pending) return { id: null, message: error };
    } finally {
      replacing.delete(id);
    }
  }
  const { replacedBy } = current(id);
  if (replacedBy) return { id: replacedBy, message: null };
  if (isAccountCurrent?.() === false) return { id: null, message: ACCOUNT_CHANGED };
  // Nothing below waits, so no other action can come between closing and replacing.
  const { userId, classId, planBlockId, songBlocks, sourcePlaylist } = current(id);
  const next = createPlaylistImport({
    userId,
    classId,
    planBlockId,
    // Several songs chosen for the class each get a block, even in place of one tapped alone.
    songBlocks: planBlockId == null && (songBlocks || chosen.length > 1),
    sourcePlaylist,
    songs: chosen,
  });
  close(id, next.id);
  return { id: next.id, message: null };
}

/** Forget everything held in memory, as a page reload does. Tests only. */
export function reloadPlaylistImports() {
  records.clear();
  loadedScopes.clear();
  running.clear();
  replacing.clear();
  unfinishedCache.clear();
  for (const listener of listeners) listener();
}
