/**
 * Import a provider search candidate into a user's library — shared by the M2
 * provider route and the M1 dev-only mock seam, so both create tracks identically.
 *
 * Provider-ID resolution (M2 slice 5): a candidate is resolved against the user's
 * existing library before a new track is forged, so one song handed off to several
 * provider apps stays a single `track` with many `track_provider_ids`:
 *  1. Exact ref — `(owner, provider, providerTrackId)` already in the caller's
 *     library: return it idempotently. Another user owning the same provider ref is
 *     irrelevant (per-user libraries, D4); the owner-scoped unique index lets each
 *     user import the same song into their own library.
 *  2. Same song, new provider — fuzzy match (`same-song.ts`) attaches the new
 *     provider ID to the existing track instead of duplicating it.
 *  3. Otherwise create a fresh owner-scoped track (manual BPM — never a
 *     provider-sourced BPM, per the music rules) plus its provider id.
 */
import type {
  CreateTrackProviderId,
  TrackSearchResult,
  TrackWithProviderIds,
  Provider,
} from '@ritmofit/shared';
import { providerTrackIdAliases } from '@ritmofit/music';
import { and, between, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import type { Db } from './db.js';
import { HttpError, isUniqueViolation } from './errors.js';
import { serializeTrack, serializeTrackProviderId } from './serialize.js';
import {
  DURATION_TOLERANCE_MS,
  findSameSongMatch,
  makeMatchKey,
  type MatchableTrack,
} from './same-song.js';
import { tracks, trackProviderIds } from '../db/schema.js';

/** Bind a multi-request URL import to the account that initiated it. */
export function assertImportAccount(expectedUserId: string, userId: string): void {
  if (expectedUserId !== userId) {
    throw new HttpError(403, 'FORBIDDEN', 'Sign in to the account that started this import.');
  }
}

/** Outcome of an import: the resolved track and whether a NEW track row was created. */
export interface ImportResult {
  track: TrackWithProviderIds;
  created: boolean;
}

/** Load a track with its provider ids and shape it as the contract DTO. */
async function loadTrackWithProviders(db: Db, trackId: string): Promise<TrackWithProviderIds> {
  const track = await db.select().from(tracks).where(eq(tracks.id, trackId)).get();
  if (!track) throw new HttpError(404, 'NOT_FOUND', 'Track not found.');
  const providers = await db
    .select()
    .from(trackProviderIds)
    .where(eq(trackProviderIds.trackId, trackId))
    .all();
  return { ...serializeTrack(track), providerIds: providers.map(serializeTrackProviderId) };
}

/**
 * Attach a new provider id row to an existing track and return the merged track —
 * or `null` if the recording changed, disappeared, or gained a different ID
 * from this provider after matching.
 */
export async function attachProviderId(
  db: Db,
  ownerUserId: string,
  recording: Pick<MatchableTrack, 'id' | 'title' | 'artist' | 'durationMs'>,
  candidate: CreateTrackProviderId,
): Promise<TrackWithProviderIds | null> {
  const attached = await registerTrackProviderId(
    db,
    ownerUserId,
    recording.id,
    candidate,
    recording,
  );
  return attached && loadTrackWithProviders(db, recording.id);
}

/** Write the confirmed or matched ref to an owned track. Alias and ownership
 * checks are part of the INSERT so simultaneous attaches can't split one ID.
 */
export async function registerTrackProviderId(
  db: Db,
  ownerUserId: string,
  trackId: string,
  candidate: CreateTrackProviderId,
  recording?: Pick<MatchableTrack, 'title' | 'artist' | 'durationMs'>,
) {
  const { provider, providerTrackId, providerUri = null } = candidate;
  const aliases = providerTrackIdAliases(provider, providerTrackId);
  const equivalentRefs = selectProviderRefs(db, ownerUserId, provider, aliases);
  const existingProvider = db
    .select({ id: trackProviderIds.id })
    .from(trackProviderIds)
    .where(and(eq(trackProviderIds.trackId, trackId), eq(trackProviderIds.provider, provider)));
  const eligibleTrack = and(
    eq(tracks.id, trackId),
    eq(tracks.ownerUserId, ownerUserId),
    recording ? eq(tracks.title, recording.title) : undefined,
    recording ? eq(tracks.artist, recording.artist) : undefined,
    recording
      ? recording.durationMs === null
        ? isNull(tracks.durationMs)
        : eq(tracks.durationMs, recording.durationMs)
      : undefined,
  );
  const now = Date.now();
  const [inserted] = await db
    .insert(trackProviderIds)
    .select(
      db
        .select({
          id: sql<string>`${crypto.randomUUID()}`.as('id'),
          trackId: tracks.id,
          ownerUserId: tracks.ownerUserId,
          provider: sql<Provider>`${provider}`.as('provider'),
          providerTrackId: sql<string>`${providerTrackId}`.as('provider_track_id'),
          providerUri: sql<string | null>`${providerUri}`.as('provider_uri'),
          createdAt: sql<number>`${now}`.as('created_at'),
          updatedAt: sql<number>`${now}`.as('updated_at'),
        })
        .from(tracks)
        .where(
          and(
            eligibleTrack,
            notExists(equivalentRefs),
            recording ? notExists(existingProvider) : undefined,
          ),
        ),
    )
    .returning();
  if (inserted) return inserted;

  // Observe recording eligibility and any racing alias in one D1 snapshot.
  const [eligible, refs] = await db.batch([
    db.select({ id: tracks.id }).from(tracks).where(eligibleTrack),
    equivalentRefs,
  ]);
  if (!eligible.length) return null;
  if (recording) {
    // The recording may have gained a different ID from this provider.
    // An import can still create a fresh track for the unregistered ID.
    if (refs.length === 0) return null;
    // If either historical spelling belongs elsewhere, reject the conflict.
    if (refs.every((ref) => ref.trackId === trackId)) {
      return refs.find((ref) => ref.providerTrackId === providerTrackId) ?? refs[0]!;
    }
  }
  throw new HttpError(409, 'CONFLICT', 'That provider id is already registered.');
}

function providerRefFilter(ownerUserId: string, provider: Provider, aliases: string[]) {
  return and(
    eq(trackProviderIds.ownerUserId, ownerUserId),
    eq(trackProviderIds.provider, provider),
    inArray(trackProviderIds.providerTrackId, aliases),
  );
}

function selectProviderRefs(db: Db, ownerUserId: string, provider: Provider, aliases: string[]) {
  return db
    .select()
    .from(trackProviderIds)
    .where(providerRefFilter(ownerUserId, provider, aliases));
}

/**
 * Select only the owner's duration-compatible tracks. A cosmetic annotation
 * can put the same recording in a different legacy song-key bucket, so every
 * candidate in the duration window must reach the strict matcher.
 */
async function loadMatchableLibrary(
  db: Db,
  ownerUserId: string,
  provider: Provider,
  durationMs: number,
): Promise<MatchableTrack[]> {
  const providerAlreadyAttached = db
    .select({ id: trackProviderIds.id })
    .from(trackProviderIds)
    .where(and(eq(trackProviderIds.trackId, tracks.id), eq(trackProviderIds.provider, provider)));
  const rows = await db
    .select({
      id: tracks.id,
      title: tracks.title,
      artist: tracks.artist,
      durationMs: tracks.durationMs,
    })
    .from(tracks)
    .where(
      and(
        eq(tracks.ownerUserId, ownerUserId),
        between(
          tracks.durationMs,
          durationMs - DURATION_TOLERANCE_MS,
          durationMs + DURATION_TOLERANCE_MS,
        ),
        notExists(providerAlreadyAttached),
      ),
    )
    .all();

  return rows.map((row) => ({ ...row, providers: [] }));
}

/** Create a fresh owner-scoped track + its first provider id (the no-match path). */
async function createNewTrack(
  db: Db,
  ownerUserId: string,
  candidate: TrackSearchResult,
): Promise<TrackWithProviderIds> {
  const now = Date.now();
  const trackRow = {
    id: crypto.randomUUID(),
    ownerUserId,
    title: candidate.title,
    artist: candidate.artist,
    albumArtUrl: candidate.albumArtUrl,
    durationMs: candidate.durationMs,
    displayBpm: null, // manual in M1 — never imported from a provider
    isrc: null,
    matchKey: makeMatchKey(candidate.title, candidate.artist),
    createdAt: now,
    updatedAt: now,
  };
  const providerRow = {
    id: crypto.randomUUID(),
    trackId: trackRow.id,
    ownerUserId,
    provider: candidate.provider,
    providerTrackId: candidate.providerTrackId,
    providerUri: candidate.providerUri,
    createdAt: now,
    updatedAt: now,
  };

  // If an equivalent ref was written after the import lookup, use its ID in
  // the attempted insert. The unique constraint then rolls back the entire
  // batch just as it does for a concurrent insert of the literal spelling.
  const aliases = providerTrackIdAliases(candidate.provider, candidate.providerTrackId);
  const existingAlias = db
    .select({ id: trackProviderIds.providerTrackId })
    .from(trackProviderIds)
    .where(providerRefFilter(ownerUserId, candidate.provider, aliases))
    .limit(1);
  try {
    await db.batch([
      db.insert(tracks).values(trackRow),
      db.insert(trackProviderIds).values({
        ...providerRow,
        providerTrackId:
          aliases.length > 1
            ? sql`coalesce((${existingAlias}), ${providerRow.providerTrackId})`
            : providerRow.providerTrackId,
      }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, 'CONFLICT', 'That provider track is already in a library.');
    }
    throw err;
  }

  return { ...serializeTrack(trackRow), providerIds: [serializeTrackProviderId(providerRow)] };
}

export async function importTrackFromCandidate(
  db: Db,
  ownerUserId: string,
  candidate: TrackSearchResult,
): Promise<ImportResult> {
  // 1. Exact/equivalent ref — the provider track is already in THIS user's library.
  //    Scoped to the caller (tracks are a per-user library, D4): another user owning
  //    the same provider ref is irrelevant. SoundCloud's legacy numeric IDs and
  //    canonical URNs are queried together, but new imports still persist the
  //    candidate's forward identifier unchanged.
  const equivalentProviderTrackIds = providerTrackIdAliases(
    candidate.provider,
    candidate.providerTrackId,
  );
  const existingRefs = await selectProviderRefs(
    db,
    ownerUserId,
    candidate.provider,
    equivalentProviderTrackIds,
  ).all();
  const [existingRef] = existingRefs;
  if (existingRef) {
    if (existingRefs.some(({ trackId }) => trackId !== existingRef.trackId)) {
      throw new HttpError(
        409,
        'CONFLICT',
        'Equivalent provider IDs are registered to different tracks.',
      );
    }
    // Idempotent re-import — the track already exists, nothing created.
    return { track: await loadTrackWithProviders(db, existingRef.trackId), created: false };
  }

  // 2. Same song from a different provider — attach to the existing track.
  if (candidate.durationMs !== null) {
    const library = await loadMatchableLibrary(
      db,
      ownerUserId,
      candidate.provider,
      candidate.durationMs,
    );
    const matchId = findSameSongMatch(candidate, library);
    const match = library.find(({ id }) => id === matchId);
    if (match) {
      const merged = await attachProviderId(db, ownerUserId, match, candidate);
      if (merged) return { track: merged, created: false };
    }
  }

  // 3. No eligible match — create the track and its first provider id.
  return { track: await createNewTrack(db, ownerUserId, candidate), created: true };
}
