/**
 * Tracks & provider IDs — `tracks`, `track_provider_ids` (schema.md).
 */
import { z } from 'zod';
import { uuidSchema, timestampsShape } from '../common.js';
import { providerSchema } from '../enums.js';

/**
 * The provider-agnostic song — a **per-user library** in M1 (decision D4); only
 * the owner may edit. `displayBpm` is manual entry in M1 (never Spotify BPM).
 */
export const trackSchema = z.object({
  id: uuidSchema,
  ownerUserId: z.string().min(1),
  title: z.string().min(1).max(300),
  artist: z.string().min(1).max(300),
  albumArtUrl: z.url().nullable(),
  durationMs: z.int().positive().nullable(),
  displayBpm: z.int().positive().nullable(),
  isrc: z.string().nullable(),
  ...timestampsShape,
});
export type Track = z.infer<typeof trackSchema>;

/**
 * Request body to create a track. Server sets `id` / `ownerUserId` / timestamps.
 * Used by the inline-create branch of `POST /classes/:id/tracks` (step 6) and
 * reused verbatim by `POST /tracks` (step 8) — one shape for both entry points.
 */
export const createTrackSchema = trackSchema
  .pick({
    title: true,
    artist: true,
    albumArtUrl: true,
    durationMs: true,
    displayBpm: true,
    isrc: true,
  })
  .partial({ albumArtUrl: true, durationMs: true, displayBpm: true, isrc: true });
export type CreateTrack = z.infer<typeof createTrackSchema>;

/** One row per provider for a track. Unique on (provider, providerTrackId). */
export const trackProviderIdSchema = z.object({
  id: uuidSchema,
  trackId: uuidSchema,
  provider: providerSchema,
  providerTrackId: z.string().min(1),
  providerUri: z.string().nullable(),
  ...timestampsShape,
});
export type TrackProviderId = z.infer<typeof trackProviderIdSchema>;

// ── Request / response variants (step 8 routes) ─────────────────────────────

/** Patch a track — every mutable field optional (e.g. set/correct manual BPM). */
export const updateTrackSchema = createTrackSchema.partial();
export type UpdateTrack = z.infer<typeof updateTrackSchema>;

/** The library recording the server searched before returning candidates. */
const recordingSnapshotSchema = trackSchema.pick({
  title: true,
  artist: true,
  durationMs: true,
});

/** Attach a provider id, optionally conditioned on the recording that was searched. */
export const createTrackProviderIdSchema = trackProviderIdSchema
  .pick({ provider: true, providerTrackId: true, providerUri: true })
  .partial({ providerUri: true })
  .extend({ recording: recordingSnapshotSchema.optional() });
export type CreateTrackProviderId = z.infer<typeof createTrackProviderIdSchema>;

/** A track with its provider ids — the `GET /tracks/:id` response shape. */
export const trackWithProviderIdsSchema = trackSchema.extend({
  providerIds: z.array(trackProviderIdSchema),
});
export type TrackWithProviderIds = z.infer<typeof trackWithProviderIdsSchema>;

/**
 * A provider search candidate — the shape M2's `GET /search` will return, and
 * what the M1 dev-only mock seam emits. No BPM: it's manual in M1 (music rules).
 */
export const trackSearchResultSchema = z.object({
  provider: providerSchema,
  providerTrackId: z.string().min(1),
  providerUri: z.string().nullable(),
  title: z.string().min(1).max(300),
  artist: z.string().min(1).max(300),
  albumArtUrl: z.url().nullable(),
  durationMs: z.int().positive().nullable(),
});
export type TrackSearchResult = z.infer<typeof trackSearchResultSchema>;

/**
 * Import a search candidate into the caller's library, by provider reference.
 * Used by both the M2 `POST /providers/track-import` route and the M1 dev-only
 * mock seam — one shape for both, since import is provider-agnostic.
 */
export const importProviderTrackSchema = z.object({
  provider: providerSchema,
  providerTrackId: z.string().min(1),
});
export type ImportProviderTrack = z.infer<typeof importProviderTrackSchema>;

export const guardedImportProviderTrackSchema = importProviderTrackSchema.extend({
  expectedUserId: z.string().min(1),
});

/**
 * Resolve a track to an in-app-*playable* provider it lacks (cross-provider
 * resolution): the server searches each requested provider's catalog for the
 * same song. `providers` is the ordered set to try — the caller's playable
 * providers; the server skips any the track already carries.
 */
export const resolveProviderRequestSchema = z.object({
  providers: z.array(providerSchema).min(1),
  recording: recordingSnapshotSchema.pick({ title: true, artist: true }).optional(),
});
export type ResolveProviderRequest = z.infer<typeof resolveProviderRequestSchema>;

/**
 * Result of a resolve attempt: either a strong same-song match was attached (the
 * updated track is returned, now carrying the new provider), or no confident
 * match was found and the caller is handed the candidates to choose from.
 */
export const resolveProviderResultSchema = z.discriminatedUnion('resolved', [
  z.object({
    resolved: z.literal(true),
    provider: providerSchema,
    track: trackWithProviderIdsSchema,
  }),
  z.object({
    resolved: z.literal(false),
    candidates: z.array(trackSearchResultSchema),
    recording: recordingSnapshotSchema.optional(),
    recordingChanged: z
      .literal(true)
      .describe('The track metadata changed before or during search. Candidates were discarded.')
      .optional(),
  }),
]);
export type ResolveProviderResult = z.infer<typeof resolveProviderResultSchema>;
