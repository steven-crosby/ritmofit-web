/**
 * Classes & their tracks — `classes`, `class_tracks` (schema.md).
 */
import { z } from 'zod';
import {
  uuidSchema,
  timestampMsSchema,
  timestampsShape,
  MAX_DURATION_MS,
  expectedUpdatedAtSchema,
} from '../common.js';
import {
  classTemplateSchema,
  classStatusSchema,
  classVisibilitySchema,
  timelineModeSchema,
  intensitySchema,
  accessLevelSchema,
  providerSchema,
} from '../enums.js';
import { createTrackSchema } from './tracks.js';
import { scaffoldRecipeIdSchema } from './class-plan-blocks.js';

/** Maximum accepted custom class-cover size (5 MiB), shared by web and API validation. */
export const MAX_CLASS_COVER_BYTES = 5 * 1024 * 1024;

/** Class-tag bounds shared by response validation and the tag-write endpoint. */
export const MAX_CLASS_TAGS = 20;
export const MAX_CLASS_TAG_LENGTH = 50;
export const classTagSchema = z.string().min(1).max(MAX_CLASS_TAG_LENGTH);
export const classTagInputSchema = z.string().trim().toLowerCase().pipe(classTagSchema);
export const addClassTagSchema = z.object({ tag: classTagInputSchema });
export type AddClassTag = z.infer<typeof addClassTagSchema>;

/**
 * A class, owned by exactly one user. No `teamId` — others get access via shares.
 */
export const classSchema = z.object({
  id: uuidSchema,
  ownerUserId: z.string().min(1),
  title: z.string().min(1).max(200),
  description: z.string().max(2000).nullable(),
  template: classTemplateSchema.nullable(),
  status: classStatusSchema,
  visibility: classVisibilitySchema,
  timelineMode: timelineModeSchema,
  targetDurationMs: timestampMsSchema.nullable(),
  /** Immutable built-in recipe used to create this scaffold; null for empty/legacy classes. */
  scaffoldRecipeId: scaffoldRecipeIdSchema.nullable(),
  featuredCategory: z.string().max(100).nullable(),
  coverImageUrl: z.string().url().max(1000).nullable(),
  tags: z.array(classTagSchema).max(MAX_CLASS_TAGS).default([]),
  ...timestampsShape,
  lastOpenedAt: timestampMsSchema.nullable(),
});
export type Class = z.infer<typeof classSchema>;

/**
 * A track's place within a class — carries the per-class choreography context.
 *
 * `startOffsetMs` is **server-derived in M1** (sequential, back-to-back from the
 * sum of preceding effective durations); clients treat it as read-only.
 * `durationMsOverride` lets a class editor repair an unknown/incorrect provider
 * duration without mutating another user's library track. `position` is the
 * authoritative ordering. `clipStartMs` / `clipEndMs` are the per-class playback
 * window (trimming): the track contributes `min(clipEndMs ?? base, base) − clipStartMs`
 * to the timeline, where `base = durationMsOverride ?? track.durationMs`.
 */
export const classTrackSchema = z.object({
  id: uuidSchema,
  classId: uuidSchema,
  trackId: uuidSchema,
  /** Optional deterministic scaffold block that groups this real music placement. */
  planBlockId: uuidSchema.nullable(),
  position: z.int().nonnegative(),
  intensity: intensitySchema,
  displayBpmOverride: z.int().positive().nullable(),
  durationMsOverride: z.int().positive().nullable(),
  clipStartMs: z.int().nonnegative(),
  clipEndMs: z.int().positive().nullable(),
  // Downbeat offset for beat-snapping: track-relative ms where beat 1 of bar 1 lands.
  beatAnchorMs: z.int().nonnegative(),
  startOffsetMs: timestampMsSchema.nullable(),
  notes: z.string().max(2000).nullable(),
  /** Manual pedal cadence (RPM). Kept distinct from displayBpm — cadence ≠ music tempo (D14). */
  displayRpm: z.int().positive().nullable(),
  /** Manual hold count per track (D14 Option B). Null = unset. */
  holdCount: z.int().nonnegative().nullable(),
  ...timestampsShape,
});
export type ClassTrack = z.infer<typeof classTrackSchema>;

// ── Request / response variants (step 6 routes) ─────────────────────────────

/**
 * Create a class. Server sets `id` / `ownerUserId` / timestamps; `status` defaults
 * `draft` and `visibility` defaults `private` (a class is never born public).
 */
const legacyCreateClassSchema = classSchema
  // `coverImageUrl` is written only by the `/classes/:id/cover` upload endpoint and
  // `tags` only by the `/classes/:id/tags` endpoints (tags aren't even a column on
  // `classes`), so neither belongs in the create/update JSON contract.
  .pick({
    title: true,
    description: true,
    template: true,
    targetDurationMs: true,
    status: true,
    visibility: true,
    timelineMode: true,
    featuredCategory: true,
  })
  .partial({
    description: true,
    template: true,
    targetDurationMs: true,
    status: true,
    visibility: true,
    timelineMode: true,
    featuredCategory: true,
  });

/** Explicit empty creation. A discipline is required, but no scaffold rows are generated. */
export const createEmptyClassSchema = legacyCreateClassSchema
  .extend({
    mode: z.literal('empty'),
    template: classTemplateSchema,
  })
  .strict();

/** Deterministic scaffold creation. The recipe derives template + target duration server-side. */
export const createScaffoldClassSchema = z
  .object({
    mode: z.literal('scaffold'),
    title: z.string().min(1).max(200),
    description: z.string().max(2000).nullish(),
    recipeId: scaffoldRecipeIdSchema,
  })
  .strict();

const legacyCreateClassRequestSchema = legacyCreateClassSchema
  .passthrough()
  .refine((value) => !Object.prototype.hasOwnProperty.call(value, 'mode'), {
    message: 'A mode-bearing create request must match the empty or scaffold contract.',
  })
  .transform((value) => legacyCreateClassSchema.parse(value));

/**
 * Class creation stays backward-compatible with existing clients. The legacy shape
 * creates an empty class; explicit modes make new call sites unambiguous.
 */
export const createClassSchema = z.union([
  createScaffoldClassSchema,
  createEmptyClassSchema,
  legacyCreateClassRequestSchema,
]);
export type CreateClass = z.infer<typeof createClassSchema>;

/**
 * Patch a class — every mutable field optional. Ownership and ids are immutable.
 * `visibility` is how an owner publishes to / unpublishes from Explore (M4).
 */
export const updateClassSchema = legacyCreateClassSchema.partial().extend({
  expectedUpdatedAt: expectedUpdatedAtSchema,
});
export type UpdateClass = z.infer<typeof updateClassSchema>;

/** A class plus the caller's effective access level — the shape of the single-class GET. */
export const classWithAccessSchema = classSchema.extend({ accessLevel: accessLevelSchema });
export type ClassWithAccess = z.infer<typeof classWithAccessSchema>;

/** Max album-art thumbnails a Library card carries for its track-art collage. */
export const CLASS_LIST_ITEM_ART_LIMIT = 4;

/**
 * A class as it appears in the Library list — a `ClassWithAccess` plus the lightweight
 * card summary the rail renders without opening the class:
 * - `trackCount`: how many tracks the class holds.
 * - `totalDurationMs`: assembled total runtime, resolved the **same way** as the
 *   run-payload (clip windows + timeline mode), so the card matches the opened header.
 * - `albumArtUrls`: up to `CLASS_LIST_ITEM_ART_LIMIT` distinct album-art URLs in track
 *   order, for the track-art collage.
 *
 * These are list-only aggregates, so they live on this shape rather than the base class.
 */
export const classListItemSchema = classWithAccessSchema.extend({
  trackCount: z.int().nonnegative(),
  totalDurationMs: z.int().nonnegative(),
  albumArtUrls: z.array(z.url()).max(CLASS_LIST_ITEM_ART_LIMIT),
});
export type ClassListItem = z.infer<typeof classListItemSchema>;

/** Bounded keyset pagination for the private class library. */
export const CLASS_LIST_DEFAULT_LIMIT = 30;
export const CLASS_LIST_MAX_LIMIT = 50;
export const CLASS_LIST_NEXT_CURSOR_HEADER = 'X-RitmoFit-Next-Cursor';

export const classListCursorSchema = z.object({
  updatedAt: timestampMsSchema,
  id: uuidSchema,
});
export type ClassListCursor = z.infer<typeof classListCursorSchema>;

export const classListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(CLASS_LIST_MAX_LIMIT).optional(),
  cursor: z.string().min(1).max(512).optional(),
  // Filter the library to classes carrying this tag (server-side theme search).
  // Normalized to match how tags are stored (trimmed + lowercased).
  tag: classTagInputSchema.optional(),
});
export type ClassListQuery = z.infer<typeof classListQuerySchema>;

/**
 * A public class as it appears in the Explore feed (M4): the class plus its
 * owner's display label and track count, so a discovery card needs no extra
 * fetch. Read-only — discovering is not access; a viewer copies it to edit.
 */
export const exploreClassSchema = classSchema.extend({
  ownerName: z.string().min(1),
  trackCount: z.int().nonnegative(),
});
export type ExploreClass = z.infer<typeof exploreClassSchema>;

/** Per-class context a caller may set when placing / editing a class_track. */
const classTrackInputFields = z.object({
  intensity: intensitySchema.optional(),
  displayBpmOverride: z.int().positive().nullish(),
  durationMsOverride: z.int().positive().max(MAX_DURATION_MS).nullish(),
  // Trim window. `clipStartMs` null/omitted resets to 0; `clipEndMs` null = to the end.
  // The route validates the resulting window contains every cue/move anchor and that
  // the start falls before the track length. All bounded by MAX_DURATION_MS so a
  // pathological value can't bloat the timeline or overflow downstream math.
  clipStartMs: z.int().nonnegative().max(MAX_DURATION_MS).nullish(),
  clipEndMs: z.int().positive().max(MAX_DURATION_MS).nullish(),
  // Downbeat offset for beat-snapping; null/omitted resets to 0.
  beatAnchorMs: z.int().nonnegative().max(MAX_DURATION_MS).nullish(),
  // Explicit timeline placement — honored only in free mode (rejected in sequential,
  // where offsets are server-derived). Track-relative class-start ms.
  startOffsetMs: z.int().nonnegative().max(MAX_DURATION_MS).nullish(),
  notes: z.string().max(2000).nullish(),
  /** Manual pedal cadence (RPM). Null/omitted clears. Distinct from BPM (D14). */
  displayRpm: z.int().positive().nullish(),
  /** Manual hold count. Null/omitted clears. Zero is valid ("no holds"). (D14 Option B). */
  holdCount: z.int().nonnegative().nullish(),
});

/**
 * Add a track to a class — either reference an existing (owned) track by id, or
 * inline-create one. `position` and `startOffsetMs` are server-assigned.
 */
export const addClassTrackSchema = z.union([
  classTrackInputFields.extend({ trackId: uuidSchema, planBlockId: uuidSchema.nullish() }),
  classTrackInputFields.extend({ track: createTrackSchema, planBlockId: uuidSchema.nullish() }),
]);
export type AddClassTrack = z.infer<typeof addClassTrackSchema>;

/**
 * Playlist-import song blocks only. One import accepts at most this many placements.
 * Tracks already on the class do not count. Search, manual add, and Songs-by-Move
 * copy stay uncapped.
 */
export const PLAYLIST_SONG_BLOCK_CAP = 15;

/** Ordered playlist placements. IDs identify occurrences, not distinct library songs.
 * Reuse operationId and the exact body after an ambiguous response. A new attempt
 * uses a fresh snapshot and operationId, retaining the same occurrence IDs.
 * `songBlocks` creates one plan block per new placement inside that same commit.
 * Commits without the flag keep the 100-placement ceiling and a single planBlockId.
 */
const importPlacementSchema = z.object({ id: uuidSchema, trackId: uuidSchema });
const orderedImportBodySchema = z.object({
  operationId: uuidSchema,
  expectedTracks: z.array(classTrackSchema.pick({ id: true, position: true, updatedAt: true })),
  placements: z.array(importPlacementSchema).min(1).max(100),
  orderedIds: z.array(uuidSchema),
  planBlockId: uuidSchema.nullish(),
  songBlocks: z.literal(true).optional(),
});

export const importClassTracksSchema = orderedImportBodySchema.superRefine((value, ctx) => {
  if (!value.songBlocks) return;
  if (value.planBlockId) {
    ctx.addIssue({
      code: 'custom',
      path: ['planBlockId'],
      message: 'songBlocks cannot be combined with planBlockId.',
    });
  }
  if (value.placements.length > PLAYLIST_SONG_BLOCK_CAP) {
    ctx.addIssue({
      code: 'custom',
      path: ['placements'],
      message: `Playlist import accepts at most ${PLAYLIST_SONG_BLOCK_CAP} songs in one import.`,
    });
  }
});
export type ImportClassTracks = z.infer<typeof importClassTracksSchema>;

/** URL imports use a separate route so a Worker without the guard cannot accept the request. */
export const guardedImportClassTracksSchema = orderedImportBodySchema.extend({
  expectedUserId: z.string().min(1),
  placements: z
    .array(
      importPlacementSchema.extend({
        duplicateGuard: z.object({
          provider: providerSchema,
          providerTrackId: z.string().min(1),
          allowedPlacementIds: z.array(uuidSchema),
        }),
      }),
    )
    .min(1)
    .max(PLAYLIST_SONG_BLOCK_CAP),
  planBlockId: z.null().optional(),
  songBlocks: z.literal(true),
});
export type GuardedImportClassTracks = z.infer<typeof guardedImportClassTracksSchema>;

/**
 * Patch a class_track. `position` is server-derived, so not here. `startOffsetMs` is
 * accepted only in free placement (sequential offsets are server-derived).
 */
export const updateClassTrackSchema = classTrackInputFields;
export type UpdateClassTrack = z.infer<typeof updateClassTrackSchema>;

/** Reorder a class's class_tracks: the complete new ordering of their ids. */
export const reorderClassTracksSchema = z.object({
  classTrackIds: z.array(uuidSchema).min(1),
});
export type ReorderClassTracks = z.infer<typeof reorderClassTracksSchema>;

/** Copy a class_track (with its cues + moves) into another class. */
export const copyClassTrackSchema = z.object({ targetClassId: uuidSchema });
export type CopyClassTrack = z.infer<typeof copyClassTrackSchema>;

/**
 * Import a provider playlist into a class. The URL is length-bounded so a hostile
 * caller can't submit a megabyte string, and the server caps how many distinct
 * tracks one saved-playlist import resolves (`MAX_PLAYLIST_IMPORT_TRACKS`) to bound
 * upstream provider calls and D1 writes per request.
 */
export const MAX_PLAYLIST_IMPORT_TRACKS = 100;
export const importPlaylistSchema = z.object({ url: z.string().url().max(2000) });
export type ImportPlaylist = z.infer<typeof importPlaylistSchema>;

/**
 * Paste-a-link preview ceiling. Counts playlist occurrences in source order,
 * including repeated titles, not distinct match keys. Same number as
 * `MAX_PLAYLIST_IMPORT_TRACKS`.
 */
export const PLAYLIST_URL_OCCURRENCE_LIMIT = 100;

/** One song in a paste-a-link preview. Nothing is written to the class or library. */
export const playlistPreviewOccurrenceSchema = z.object({
  index: z.int().nonnegative(),
  title: z.string().max(300),
  artist: z.string().max(300),
  durationMs: z.int().positive().nullable(),
  provider: providerSchema,
  providerTrackId: z.string().min(1),
});
export type PlaylistPreviewOccurrence = z.infer<typeof playlistPreviewOccurrenceSchema>;

/** `POST /classes/:id/import-playlist` preview. 1–100 occurrences, source order. */
export const playlistPreviewResponseSchema = z.object({
  occurrences: z.array(playlistPreviewOccurrenceSchema).min(1).max(PLAYLIST_URL_OCCURRENCE_LIMIT),
});
export type PlaylistPreviewResponse = z.infer<typeof playlistPreviewResponseSchema>;

/**
 * Copy a whole class into the caller's library (M4 slice 3b — "save a copy" from
 * Explore). Optional `title` overrides the default `Copy of …`. The copy is always
 * a fresh `draft` / `private` class owned by the caller; foreign tracks + private
 * moves are cloned/snapshotted (same cross-user safety as the class_track copy).
 */
export const copyClassSchema = z.object({ title: z.string().min(1).max(200).optional() });
export type CopyClass = z.infer<typeof copyClassSchema>;
