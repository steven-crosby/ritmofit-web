/**
 * Track routes — the hand-entered, per-user track library (D4) and its provider
 * ids. M1 has no provider API calls (that's M2); BPM is manual.
 *
 * Tracks are **owner-scoped**: every read/write requires `track.owner_user_id ==
 * me`, a simple local check (NOT requireAccess — authorization.md §Non-class).
 * Unknown / not-owned tracks return 404 so a user can't probe another's library.
 */
import { Hono } from 'hono';
import { and, eq, gte, isNull, notExists, sql } from 'drizzle-orm';
import {
  createTrackSchema,
  updateTrackSchema,
  createTrackProviderIdSchema,
  resolveProviderRequestSchema,
  type TrackWithProviderIds,
  type ResolveProviderResult,
  type Provider,
} from '@ritmofit/shared';
import type { AppEnv } from '../lib/types.js';
import { requireSession } from '../middleware/auth.js';
import { createDb } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { serializeTrack, serializeTrackProviderId } from '../lib/serialize.js';
import { buildPatch } from '../lib/patch.js';
import { lookupAndApplyBpm } from '../lib/music/bpm-lookup.js';
import { getMusicProvider } from '../lib/music/registry.js';
import { makeMatchKey, sameRecordingFields, type MatchableTrack } from '../lib/same-song.js';
import { resolveTrackProvider } from '../lib/resolve-provider.js';
import { attachProviderId, registerTrackProviderId } from '../lib/track-import.js';
import { classTrackMoves, classTracks, cues, tracks, trackProviderIds } from '../db/schema.js';
import type { Db } from '../lib/db.js';

/** Load a track the caller owns, or throw 404 (existence hidden). */
async function requireOwnedTrack(db: Db, userId: string, trackId: string) {
  const row = await db.select().from(tracks).where(eq(tracks.id, trackId)).get();
  if (!row || row.ownerUserId !== userId) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  return row;
}

export const trackRoutes = new Hono<AppEnv>();
trackRoutes.use('*', requireSession);

/** POST /tracks — create a provider-agnostic track owned by the caller. */
trackRoutes.post('/tracks', async (c) => {
  const db = createDb(c.env);
  const body = createTrackSchema.parse(await c.req.json());
  const now = Date.now();
  const row = {
    id: crypto.randomUUID(),
    ownerUserId: c.get('userId'),
    title: body.title,
    artist: body.artist,
    albumArtUrl: body.albumArtUrl ?? null,
    durationMs: body.durationMs ?? null,
    displayBpm: body.displayBpm ?? null,
    isrc: body.isrc ?? null,
    matchKey: makeMatchKey(body.title, body.artist),
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(tracks).values(row);
  return c.json(serializeTrack(row), 201);
});

/** GET /tracks/:id — a track with its provider ids (owner only). */
trackRoutes.get('/tracks/:id', async (c) => {
  const db = createDb(c.env);
  const id = c.req.param('id');
  const track = await requireOwnedTrack(db, c.get('userId'), id);
  const providers = await db
    .select()
    .from(trackProviderIds)
    .where(eq(trackProviderIds.trackId, id))
    .all();
  const result: TrackWithProviderIds = {
    ...serializeTrack(track),
    providerIds: providers.map(serializeTrackProviderId),
  };
  return c.json(result);
});

/** PATCH /tracks/:id — update track fields, e.g. set/correct manual BPM (owner only). */
trackRoutes.patch('/tracks/:id', async (c) => {
  const db = createDb(c.env);
  const id = c.req.param('id');
  const existing = await requireOwnedTrack(db, c.get('userId'), id);
  const body = updateTrackSchema.parse(await c.req.json());

  const patch = buildPatch(body) as ReturnType<typeof buildPatch<typeof body>> & {
    matchKey?: string;
  };
  // Keep the same-song match key in sync when title/artist change.
  if ('title' in body || 'artist' in body) {
    patch.matchKey = makeMatchKey(body.title ?? existing.title, body.artist ?? existing.artist);
  }

  if ('durationMs' in body) {
    // Placements without a class-specific duration override inherit this library
    // duration. The new half-open end must remain after every clip start, cue, and
    // placed move; otherwise the run payload either fails validation at zero length
    // or silently carries choreography that playback can never reach.
    const collapsedPlacement = db
      .select({ id: classTracks.id })
      .from(classTracks)
      .where(
        and(
          eq(classTracks.trackId, id),
          isNull(classTracks.durationMsOverride),
          gte(classTracks.clipStartMs, body.durationMs!),
        ),
      );
    const unreachableCue = db
      .select({ id: cues.id })
      .from(cues)
      .innerJoin(classTracks, eq(classTracks.id, cues.classTrackId))
      .where(
        and(
          eq(classTracks.trackId, id),
          isNull(classTracks.durationMsOverride),
          gte(cues.anchorMs, body.durationMs!),
        ),
      );
    const unreachableMove = db
      .select({ id: classTrackMoves.id })
      .from(classTrackMoves)
      .innerJoin(classTracks, eq(classTracks.id, classTrackMoves.classTrackId))
      .where(
        and(
          eq(classTracks.trackId, id),
          isNull(classTracks.durationMsOverride),
          gte(classTrackMoves.anchorMs, body.durationMs!),
        ),
      );
    // A library duration is inherited by every placement without an override.
    // Reject the write if any such placement in a free timeline would overlap a
    // sibling after applying both placements' clip windows. Keeping this as a
    // correlated NOT EXISTS on the UPDATE makes the invariant atomic with the
    // duration write, just like the choreography bounds below.
    const resultingDuration = body.durationMs;
    const overlappingFreePlacement = sql`
      select 1
      from class_tracks candidate
      inner join classes timeline_class on timeline_class.id = candidate.class_id
      inner join class_tracks sibling
        on sibling.class_id = candidate.class_id and sibling.id <> candidate.id
      inner join tracks sibling_track on sibling_track.id = sibling.track_id
      where candidate.track_id = ${id}
        and candidate.duration_ms_override is null
        and timeline_class.timeline_mode = 'free'
        and max(
          coalesce(candidate.start_offset_ms, 0),
          coalesce(sibling.start_offset_ms, 0)
        ) < min(
          coalesce(sibling.start_offset_ms, 0) + max(
            0,
            case
              when sibling.clip_end_ms is not null then min(
                coalesce(
                  sibling.duration_ms_override,
                  case when sibling.track_id = ${id} then ${resultingDuration} else sibling_track.duration_ms end,
                  sibling.clip_end_ms
                ),
                sibling.clip_end_ms
              )
              else coalesce(
                sibling.duration_ms_override,
                case when sibling.track_id = ${id} then ${resultingDuration} else sibling_track.duration_ms end,
                0
              )
            end - sibling.clip_start_ms
          ),
          coalesce(candidate.start_offset_ms, 0) + max(
            0,
            case
              when candidate.clip_end_ms is not null then
                min(coalesce(${resultingDuration}, candidate.clip_end_ms), candidate.clip_end_ms)
              else coalesce(${resultingDuration}, 0)
            end - candidate.clip_start_ms
          )
        )
      limit 1
    `;

    // Keep the guard and write in one SQLite statement. A separate preflight read
    // would leave a race where choreography could be inserted before the update.
    const updated = await db
      .update(tracks)
      .set(patch)
      .where(
        and(
          eq(tracks.id, id),
          body.durationMs == null ? undefined : notExists(collapsedPlacement),
          body.durationMs == null ? undefined : notExists(unreachableCue),
          body.durationMs == null ? undefined : notExists(unreachableMove),
          sql`not exists (${overlappingFreePlacement})`,
        ),
      )
      .returning({ id: tracks.id });
    if (updated.length === 0) {
      throw new HttpError(
        422,
        'VALIDATION_ERROR',
        'Track duration must stay after every clip start, cue, or move and must not overlap another track in each inherited clipped class placement.',
      );
    }
  } else {
    await db.update(tracks).set(patch).where(eq(tracks.id, id));
  }
  const row = await db.select().from(tracks).where(eq(tracks.id, id)).get();
  return c.json(serializeTrack(row!));
});

/**
 * POST /tracks/:id/bpm-lookup — fill `display_bpm` from a third-party BPM provider
 * (M2, optional; never Spotify). Owner only. A confident match is persisted; no
 * match leaves the existing BPM untouched. 503 when no BPM provider is configured.
 */
trackRoutes.post('/tracks/:id/bpm-lookup', async (c) => {
  const db = createDb(c.env);
  const result = await lookupAndApplyBpm(db, c.env, c.get('userId'), c.req.param('id'));
  const row = await db
    .select()
    .from(tracks)
    .where(eq(tracks.id, c.req.param('id')))
    .get();
  return c.json({ ...serializeTrack(row!), bpmApplied: result.applied });
});

function recordingChanged() {
  return new HttpError(409, 'CONFLICT', 'The track changed. Search again to find a match.');
}

const staleResolveResult = {
  resolved: false,
  candidates: [],
  recordingChanged: true,
} satisfies ResolveProviderResult;

/** POST /tracks/:id/provider-ids — attach a provider id (owner only). */
trackRoutes.post('/tracks/:id/provider-ids', async (c) => {
  const db = createDb(c.env);
  const trackId = c.req.param('id');
  const me = c.get('userId');
  await requireOwnedTrack(db, me, trackId);
  const body = createTrackProviderIdSchema.parse(await c.req.json());

  const row = await registerTrackProviderId(db, me, trackId, body, body.recording);
  if (!row) {
    await requireOwnedTrack(db, me, trackId);
    throw recordingChanged();
  }
  return c.json(serializeTrackProviderId(row), 201);
});

/**
 * POST /tracks/:id/resolve-provider — cross-provider resolution. Search each
 * requested playable provider the track lacks for the same song; attach a unique strong
 * same-song match (normalized title+artist + duration tolerance) automatically,
 * else return the candidates so the caller can confirm one. Owner only. Lets a
 * track added from a provider Ritmo can't play in-app (e.g. Spotify) gain a
 * playable provider ref instead of reading as a dead end.
 */
trackRoutes.post('/tracks/:id/resolve-provider', async (c) => {
  const db = createDb(c.env);
  const trackId = c.req.param('id');
  const me = c.get('userId');
  const track = await requireOwnedTrack(db, me, trackId);
  const { providers, recording } = resolveProviderRequestSchema.parse(await c.req.json());
  if (recording && (track.title !== recording.title || track.artist !== recording.artist)) {
    return c.json(staleResolveResult);
  }

  const existing = await db
    .select({ provider: trackProviderIds.provider })
    .from(trackProviderIds)
    .where(eq(trackProviderIds.trackId, trackId))
    .all();
  const have = new Set(existing.map((r) => r.provider as Provider));
  const matchable: MatchableTrack = {
    id: track.id,
    title: track.title,
    artist: track.artist,
    durationMs: track.durationMs,
    providers: [...have],
  };

  const outcome = await resolveTrackProvider(matchable, providers, (provider, query) =>
    getMusicProvider(provider, c.env).then((adapter) => adapter.search(query)),
  );
  if (outcome.kind === 'match') {
    const attached = await attachProviderId(db, me, matchable, outcome.candidate);
    if (attached) {
      return c.json({
        resolved: true,
        provider: outcome.provider,
        track: attached,
      } satisfies ResolveProviderResult);
    }
  }

  // A catalog response belongs to the exact recording sent to the provider.
  // Return that same snapshot for confirmation, even if the track changes again.
  const current = await requireOwnedTrack(db, me, trackId);
  const { title, artist, durationMs } = matchable;
  if (!sameRecordingFields(current, matchable)) return c.json(staleResolveResult);
  const candidates = outcome.kind === 'candidates' ? outcome.candidates : [];
  return c.json({
    resolved: false,
    candidates,
    ...(candidates.length > 0 ? { recording: { title, artist, durationMs } } : {}),
  } satisfies ResolveProviderResult);
});

/** DELETE /track-provider-ids/:id — remove a provider id (owner of the parent track only). */
trackRoutes.delete('/track-provider-ids/:id', async (c) => {
  const db = createDb(c.env);
  const id = c.req.param('id');
  const row = await db
    .select({ trackId: trackProviderIds.trackId })
    .from(trackProviderIds)
    .where(eq(trackProviderIds.id, id))
    .get();
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  await requireOwnedTrack(db, c.get('userId'), row.trackId);
  await db.delete(trackProviderIds).where(eq(trackProviderIds.id, id));
  return c.body(null, 204);
});
