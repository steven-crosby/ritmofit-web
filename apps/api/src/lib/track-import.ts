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
import { and, eq, inArray, notExists, sql } from 'drizzle-orm';
import type { Db } from './db.js';
import { HttpError, isUniqueViolation } from './errors.js';
import { serializeTrack, serializeTrackProviderId } from './serialize.js';
import { findSameSongMatch, makeMatchKey, type MatchableTrack } from './same-song.js';
import { tracks, trackProviderIds } from '../db/schema.js';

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
 * or `null` if that track no longer exists (it was deleted between the same-song
 * match and this insert), so the caller can fall back to creating a fresh track.
 */
export async function attachProviderId(
  db: Db,
  ownerUserId: string,
  trackId: string,
  candidate: CreateTrackProviderId,
): Promise<TrackWithProviderIds | null> {
  const attached = await registerTrackProviderId(db, ownerUserId, trackId, candidate);
  return attached && loadTrackWithProviders(db, trackId);
}

/** Write the confirmed or matched ref to an owned track. Alias and ownership
 * checks are part of the INSERT so simultaneous attaches can't split one ID.
 */
export async function registerTrackProviderId(
  db: Db,
  ownerUserId: string,
  trackId: string,
  candidate: CreateTrackProviderId,
  mode: 'automatic' | 'manual' = 'automatic',
) {
  const { provider, providerTrackId, providerUri = null } = candidate;
  const aliases = providerTrackIdAliases(provider, providerTrackId);
  const equivalentRefs = selectProviderRefs(db, ownerUserId, provider, aliases);
  const existingProvider = db
    .select({ id: trackProviderIds.id })
    .from(trackProviderIds)
    .where(and(eq(trackProviderIds.trackId, trackId), eq(trackProviderIds.provider, provider)));
  const ownedTrack = and(eq(tracks.id, trackId), eq(tracks.ownerUserId, ownerUserId));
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
            ownedTrack,
            notExists(equivalentRefs),
            mode === 'automatic' ? notExists(existingProvider) : undefined,
          ),
        ),
    )
    .returning();
  if (inserted) return inserted;

  const track = await db.select({ id: tracks.id }).from(tracks).where(ownedTrack).get();
  if (!track) return null;

  const refs = await equivalentRefs.all();
  // Historical libraries can already have both spellings. If either spelling
  // belongs to another track, reject even if the other already exists here.
  const canReuseRef = mode === 'automatic' || aliases.length > 1;
  if (canReuseRef && refs.length > 0 && refs.every((ref) => ref.trackId === trackId)) {
    return refs.find((ref) => ref.providerTrackId === providerTrackId) ?? refs[0]!;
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
 * The caller's tracks that share the candidate's normalized match key, reduced to
 * the shape `findSameSongMatch` needs. Filtering on the indexed `match_key` avoids
 * scanning + normalizing the whole library on every import.
 */
async function loadMatchableLibrary(
  db: Db,
  ownerUserId: string,
  matchKey: string,
): Promise<MatchableTrack[]> {
  const rows = await db
    .select({
      id: tracks.id,
      title: tracks.title,
      artist: tracks.artist,
      durationMs: tracks.durationMs,
      provider: trackProviderIds.provider,
    })
    .from(tracks)
    .leftJoin(trackProviderIds, eq(trackProviderIds.trackId, tracks.id))
    .where(and(eq(tracks.ownerUserId, ownerUserId), eq(tracks.matchKey, matchKey)))
    .all();

  const byId = new Map<string, MatchableTrack>();
  for (const r of rows) {
    let t = byId.get(r.id);
    if (!t) {
      t = { id: r.id, title: r.title, artist: r.artist, durationMs: r.durationMs, providers: [] };
      byId.set(r.id, t);
    }
    if (r.provider) t.providers.push(r.provider as Provider);
  }
  return [...byId.values()];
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
  // Prefer the literal incoming ref if historical data somehow contains both
  // forms; the alias is compatibility for pre-URN rows, not a replacement.
  const existingRef =
    existingRefs.find((ref) => ref.providerTrackId === candidate.providerTrackId) ??
    existingRefs[0];
  if (existingRef) {
    // Idempotent re-import — the track already exists, nothing created.
    return { track: await loadTrackWithProviders(db, existingRef.trackId), created: false };
  }

  // 2. Same song from a different provider — attach to the existing track.
  const matchKey = makeMatchKey(candidate.title, candidate.artist);
  const match = findSameSongMatch(candidate, await loadMatchableLibrary(db, ownerUserId, matchKey));
  if (match) {
    const merged = await attachProviderId(db, ownerUserId, match, candidate);
    // merged === null means the matched track vanished mid-flight → fall through to create.
    if (merged) return { track: merged, created: false };
  }

  // 3. New song — create the track and its first provider id.
  return { track: await createNewTrack(db, ownerUserId, candidate), created: true };
}
