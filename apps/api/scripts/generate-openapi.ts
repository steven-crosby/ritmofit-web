/**
 * Generate the OpenAPI spec from the shared Zod schemas (step 12) — so web and
 * iOS share one contract derived from the single source of truth in
 * `packages/shared`. Run with `pnpm --filter @ritmofit/api openapi`.
 *
 * Components are produced by Zod 4's `z.toJSONSchema`; refinements (the share /
 * placed-move invariants) aren't expressible in JSON Schema and are dropped via
 * `unrepresentable: 'any'` — they remain enforced server-side. Paths cover the
 * M1 REST surface (api.md); request/response bodies reference the components.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  API_VERSION,
  CLASS_LIST_DEFAULT_LIMIT,
  CLASS_LIST_MAX_LIMIT,
  CLASS_LIST_NEXT_CURSOR_HEADER,
  MAX_CLASS_COVER_BYTES,
  MAX_CLASS_TAG_LENGTH,
  MAX_CLASS_TAGS,
  classSchema,
  classWithAccessSchema,
  classListItemSchema,
  exploreClassSchema,
  createClassSchema,
  updateClassSchema,
  copyClassSchema,
  classPlanBlockSchema,
  createClassPlanBlockSchema,
  updateClassPlanBlockSchema,
  reorderClassPlanBlocksSchema,
  assignClassTrackPlanBlockSchema,
  classTrackSchema,
  addClassTrackSchema,
  guardedImportClassTracksSchema,
  importClassTracksSchema,
  PLAYLIST_SONG_BLOCK_CAP,
  PLAYLIST_URL_OCCURRENCE_LIMIT,
  playlistPreviewResponseSchema,
  updateClassTrackSchema,
  reorderClassTracksSchema,
  copyClassTrackSchema,
  cueSchema,
  createCueSchema,
  updateCueSchema,
  staleWriteErrorSchema,
  classSectionSchema,
  createClassSectionSchema,
  updateClassSectionSchema,
  classTrackMoveSchema,
  placeClassTrackMoveSchema,
  updateClassTrackMoveSchema,
  moveSchema,
  userMoveSchema,
  songByMoveSchema,
  createUserMoveSchema,
  updateUserMoveSchema,
  trackSchema,
  createTrackSchema,
  updateTrackSchema,
  trackProviderIdSchema,
  createTrackProviderIdSchema,
  trackWithProviderIdsSchema,
  trackSearchResultSchema,
  importProviderTrackSchema,
  guardedImportProviderTrackSchema,
  resolveProviderRequestSchema,
  resolveProviderResultSchema,
  musicConnectionViewSchema,
  connectProviderResponseSchema,
  appleMusicClientConfigSchema,
  spotifyPlaybackTokenSchema,
  connectAppleMusicSchema,
  providerPlaylistSummarySchema,
  providerPlaylistImportResultSchema,
  teamSchema,
  teamWithRoleSchema,
  createTeamSchema,
  addTeamMemberSchema,
  teamMemberViewSchema,
  shareSchema,
  createShareSchema,
  updateShareSchema,
  runPayloadSchema,
  userSchema,
  updateUserProfileSchema,
} from '@ritmofit/shared';

const named: Record<string, z.ZodType> = {
  Class: classSchema,
  ClassWithAccess: classWithAccessSchema,
  ClassListItem: classListItemSchema,
  ExploreClass: exploreClassSchema,
  CreateClass: createClassSchema,
  UpdateClass: updateClassSchema,
  CopyClass: copyClassSchema,
  ClassPlanBlock: classPlanBlockSchema,
  CreateClassPlanBlock: createClassPlanBlockSchema,
  UpdateClassPlanBlock: updateClassPlanBlockSchema,
  ReorderClassPlanBlocks: reorderClassPlanBlocksSchema,
  AssignClassTrackPlanBlock: assignClassTrackPlanBlockSchema,
  ClassTrack: classTrackSchema,
  AddClassTrack: addClassTrackSchema,
  ImportClassTracks: importClassTracksSchema,
  GuardedImportClassTracks: guardedImportClassTracksSchema,
  PlaylistPreviewResponse: playlistPreviewResponseSchema,
  UpdateClassTrack: updateClassTrackSchema,
  ReorderClassTracks: reorderClassTracksSchema,
  CopyClassTrack: copyClassTrackSchema,
  Cue: cueSchema,
  CreateCue: createCueSchema,
  UpdateCue: updateCueSchema,
  StaleWriteError: staleWriteErrorSchema,
  ClassSection: classSectionSchema,
  CreateClassSection: createClassSectionSchema,
  UpdateClassSection: updateClassSectionSchema,
  ClassTrackMove: classTrackMoveSchema,
  PlaceClassTrackMove: placeClassTrackMoveSchema,
  UpdateClassTrackMove: updateClassTrackMoveSchema,
  Move: moveSchema,
  UserMove: userMoveSchema,
  SongByMove: songByMoveSchema,
  CreateUserMove: createUserMoveSchema,
  UpdateUserMove: updateUserMoveSchema,
  Track: trackSchema,
  CreateTrack: createTrackSchema,
  UpdateTrack: updateTrackSchema,
  TrackProviderId: trackProviderIdSchema,
  CreateTrackProviderId: createTrackProviderIdSchema,
  TrackWithProviderIds: trackWithProviderIdsSchema,
  TrackSearchResult: trackSearchResultSchema,
  ImportProviderTrack: importProviderTrackSchema,
  GuardedImportProviderTrack: guardedImportProviderTrackSchema,
  ResolveProviderRequest: resolveProviderRequestSchema,
  ResolveProviderResult: resolveProviderResultSchema,
  MusicConnectionView: musicConnectionViewSchema,
  ConnectProviderResponse: connectProviderResponseSchema,
  AppleMusicClientConfig: appleMusicClientConfigSchema,
  SpotifyPlaybackToken: spotifyPlaybackTokenSchema,
  ConnectAppleMusic: connectAppleMusicSchema,
  ProviderPlaylistSummary: providerPlaylistSummarySchema,
  ProviderPlaylistImportResult: providerPlaylistImportResultSchema,
  Team: teamSchema,
  TeamWithRole: teamWithRoleSchema,
  CreateTeam: createTeamSchema,
  AddTeamMember: addTeamMemberSchema,
  TeamMemberView: teamMemberViewSchema,
  Share: shareSchema,
  CreateShare: createShareSchema,
  UpdateShare: updateShareSchema,
  RunPayload: runPayloadSchema,
  User: userSchema,
  UpdateUserProfile: updateUserProfileSchema,
};

const schemas: Record<string, unknown> = {};
for (const [name, schema] of Object.entries(named)) {
  schemas[name] = z.toJSONSchema(schema, { target: 'draft-2020-12', unrepresentable: 'any' });
}

const SPOTIFY_QUOTA_429 =
  "PROVIDER_QUOTA_EXCEEDED — Spotify's usage limit for Ritmo is used up. Try again later. Not retried. No writes.";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const jsonBody = (name: string, required = true) => ({
  required,
  content: { 'application/json': { schema: ref(name) } },
});
const jsonResp = (name: string, desc: string) => ({
  description: desc,
  content: { 'application/json': { schema: ref(name) } },
});
const arrayResp = (name: string, desc: string) => ({
  description: desc,
  content: { 'application/json': { schema: { type: 'array', items: ref(name) } } },
});
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };

const doc = {
  openapi: '3.1.0',
  info: {
    title: 'Ritmo Studio API',
    version: API_VERSION,
    description:
      'Ritmo Studio REST surface. Generated from the @ritmofit/shared Zod schemas — the single source of truth. Most endpoints require a Better Auth session; public exceptions explicitly override the global security requirement.',
  },
  servers: [{ url: `/api/${API_VERSION}` }],
  paths: {
    '/auth/session': {
      post: {
        summary: 'Validate session, return canonical profile',
        description:
          'Native clients call this at launch and on foreground to keep a session alive. It is the only REST operation that refreshes the session: when the session is older than Better Auth updateAge (1 day), the server extends it. No response sets a session cookie; the client keeps its cookie unchanged, and a 401 means signed out.',
        responses: {
          '200': jsonResp('User', 'Canonical profile'),
          '401': { description: 'Not authenticated (signed out); no cookie is set' },
        },
      },
    },
    '/auth/me': {
      get: {
        summary: 'Fetch caller profile',
        responses: {
          '200': jsonResp('User', 'Canonical profile'),
          '401': { description: 'Not authenticated' },
        },
      },
      patch: {
        summary: 'Update caller profile',
        requestBody: jsonBody('UpdateUserProfile'),
        responses: {
          '200': jsonResp('User', 'Updated profile'),
          '401': { description: 'Not authenticated' },
          '422': { description: 'Profile failed validation' },
        },
      },
    },
    '/classes': {
      get: {
        summary: 'List visible classes (owned ∪ shared), optionally paginated',
        parameters: [
          {
            name: 'limit',
            in: 'query',
            required: false,
            schema: {
              type: 'integer',
              minimum: 1,
              maximum: CLASS_LIST_MAX_LIMIT,
            },
            description: `Page size. Supplying limit or cursor enables keyset pagination; cursor without limit uses ${CLASS_LIST_DEFAULT_LIMIT}.`,
          },
          {
            name: 'cursor',
            in: 'query',
            required: false,
            schema: { type: 'string', maxLength: 512 },
            description: 'Opaque continuation cursor from the prior response header.',
          },
          {
            name: 'tag',
            in: 'query',
            required: false,
            schema: { type: 'string', maxLength: 50 },
            description:
              'Filter to classes carrying this tag (trimmed + lowercased). Composes with pagination.',
          },
        ],
        responses: {
          '200': {
            ...arrayResp('ClassListItem', 'Visible classes'),
            headers: {
              [CLASS_LIST_NEXT_CURSOR_HEADER]: {
                description: 'Opaque cursor for the next page; absent on the final page.',
                schema: { type: 'string' },
              },
            },
          },
          '422': { description: 'Invalid pagination parameters or cursor' },
        },
      },
      post: {
        summary: 'Create a class',
        requestBody: jsonBody('CreateClass'),
        responses: { '201': jsonResp('Class', 'Created') },
      },
    },
    '/classes/{id}': {
      parameters: [idParam],
      get: {
        summary: 'Fetch a class',
        responses: {
          '200': jsonResp('ClassWithAccess', 'The class'),
          '404': { description: 'Not found / hidden' },
        },
      },
      patch: {
        summary: 'Update class fields (edit)',
        requestBody: jsonBody('UpdateClass'),
        responses: {
          '200': jsonResp('Class', 'Updated'),
          '412': jsonResp('StaleWriteError', 'expectedUpdatedAt no longer matches'),
        },
      },
      delete: {
        summary: 'Delete a class (owner)',
        responses: { '204': { description: 'Deleted' } },
      },
    },
    '/classes/{id}/opened': {
      parameters: [idParam],
      post: {
        summary: 'Record that the class was opened or that Live started',
        description:
          'Sets lastOpenedAt to the server clock. Does not change updatedAt, so Recents stays independent of edits. View access is enough.',
        responses: {
          '200': jsonResp('Class', 'Class with lastOpenedAt set'),
          '404': { description: 'Not found / hidden' },
        },
      },
    },
    '/classes/{id}/run-payload': {
      parameters: [idParam],
      get: {
        summary: 'Versioned single-fetch live payload',
        responses: { '200': jsonResp('RunPayload', 'Run payload') },
      },
    },
    '/classes/{id}/copy': {
      parameters: [idParam],
      post: {
        summary: "Save a copy of a visible class into the caller's library",
        requestBody: jsonBody('CopyClass', false),
        responses: {
          '201': jsonResp('Class', 'Fresh private draft owned by the caller'),
          '404': { description: 'Source class not found / hidden' },
        },
      },
    },
    '/classes/{id}/cover': {
      parameters: [idParam],
      post: {
        summary: 'Upload a class cover image (edit)',
        description: `Multipart JPEG, PNG, or WebP; maximum ${MAX_CLASS_COVER_BYTES} bytes (5 MiB).`,
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: { file: { type: 'string', format: 'binary' } },
                required: ['file'],
              },
            },
          },
        },
        responses: {
          '200': jsonResp('Class', 'Updated class with coverImageUrl'),
          '400': { description: 'Missing file, or not a JPEG/PNG/WebP image' },
          '413': { description: 'Cover image exceeds 5 MiB' },
        },
      },
    },
    '/classes/{id}/tags': {
      parameters: [idParam],
      post: {
        summary: `Add a tag to a class (edit; maximum ${MAX_CLASS_TAGS}). Tag is lowercased; duplicates are no-ops.`,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  tag: { type: 'string', minLength: 1, maxLength: MAX_CLASS_TAG_LENGTH },
                },
                required: ['tag'],
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Tag added (or already present)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { success: { type: 'boolean' }, tag: { type: 'string' } },
                  required: ['success', 'tag'],
                },
              },
            },
          },
          '422': {
            description: `Invalid tag, or the class already has ${MAX_CLASS_TAGS} unique tags`,
          },
        },
      },
    },
    '/classes/{id}/tags/{tag}': {
      parameters: [
        idParam,
        { name: 'tag', in: 'path', required: true, schema: { type: 'string' } },
      ],
      delete: {
        summary: 'Remove a tag from a class (edit)',
        responses: { '204': { description: 'Removed' } },
      },
    },
    '/classes/{id}/sections': {
      parameters: [idParam],
      get: {
        summary: 'List segment bands in timeline order (view)',
        responses: { '200': arrayResp('ClassSection', 'Class sections') },
      },
      post: {
        summary: 'Add a segment band (edit)',
        requestBody: jsonBody('CreateClassSection'),
        responses: { '201': jsonResp('ClassSection', 'Created') },
      },
    },
    '/sections/{id}': {
      parameters: [idParam],
      patch: {
        summary: 'Update a segment band (edit)',
        requestBody: jsonBody('UpdateClassSection'),
        responses: { '200': jsonResp('ClassSection', 'Updated') },
      },
      delete: {
        summary: 'Delete a segment band (edit)',
        responses: { '204': { description: 'Deleted' } },
      },
    },
    '/classes/{id}/import-playlist': {
      parameters: [idParam],
      post: {
        summary:
          'Preview a public Spotify, SoundCloud, or Apple Music catalog playlist URL (edit). Writes nothing. ' +
          `Playlists over ${PLAYLIST_URL_OCCURRENCE_LIMIT} occurrences are rejected. ` +
          'A preview that exceeds 8 seconds returns 504 PROVIDER_TIMEOUT. ' +
          "Spotify playlist items use the requesting instructor's connected Spotify user token.",
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { url: { type: 'string', format: 'uri' } },
                required: ['url'],
              },
            },
          },
        },
        responses: {
          '200': jsonResp(
            'PlaylistPreviewResponse',
            'Ordered occurrences for the song picker. No class or library writes.',
          ),
          '400': { description: 'Invalid or unsupported playlist URL, or empty playlist' },
          '403': {
            description:
              'PROVIDER_FORBIDDEN — Spotify denied this playlist to the connected user. Reconnecting does not grant access. No writes.',
          },
          '409': {
            description:
              'NOT_CONNECTED — Connect Spotify to import this playlist. REAUTH_REQUIRED — Reconnect Spotify to import this playlist. No writes.',
          },
          '422': {
            description: `Playlist has more than ${PLAYLIST_URL_OCCURRENCE_LIMIT} songs`,
          },
          '429': { description: SPOTIFY_QUOTA_429 },
          '504': {
            description:
              'PROVIDER_TIMEOUT — the playlist took too long to load. Try again. No writes.',
          },
        },
      },
    },
    '/uploads/covers/{filename}': {
      parameters: [{ name: 'filename', in: 'path', required: true, schema: { type: 'string' } }],
      get: {
        summary: 'Serve a stored cover image from R2',
        security: [],
        responses: {
          '200': {
            description: 'Image bytes',
            content: { 'image/*': { schema: { type: 'string', format: 'binary' } } },
          },
          '404': { description: 'Image not found' },
        },
      },
    },
    '/classes/{id}/tracks': {
      parameters: [idParam],
      get: {
        summary: 'List class_tracks in position order',
        responses: { '200': arrayResp('ClassTrack', 'Class tracks') },
      },
      post: {
        summary: 'Add a track (reference or inline-create)',
        requestBody: jsonBody('AddClassTrack'),
        responses: {
          '201': jsonResp('ClassTrack', 'Added'),
          '409': { description: 'Class layout changed during add; refresh and retry' },
        },
      },
    },
    '/classes/{id}/tracks/import': {
      parameters: [idParam],
      post: {
        summary: 'Atomically commit ordered playlist occurrences; replay operationId safely',
        requestBody: jsonBody('ImportClassTracks'),
        responses: {
          '201': arrayResp('ClassTrack', 'Committed class order'),
          '409': { description: 'Stale snapshot or reused operation ID; standard error envelope' },
          '422': {
            description: `A songBlocks commit accepts at most ${PLAYLIST_SONG_BLOCK_CAP} placements in that request. Tracks already on the class do not count. The commit rejects planBlockId, with no partial write.`,
          },
        },
      },
    },
    '/classes/{id}/tracks/import-guarded': {
      parameters: [idParam],
      post: {
        summary: 'Commit URL playlist occurrences with transactional provider duplicate checks',
        requestBody: jsonBody('GuardedImportClassTracks'),
        responses: {
          '201': arrayResp('ClassTrack', 'Committed class order'),
          '403': { description: 'Session account changed or lacks class edit access' },
          '409': { description: 'Unconfirmed duplicate, stale snapshot, or reused operation ID' },
          '422': { description: 'Invalid guarded song-block import' },
        },
      },
    },
    '/classes/{id}/plan-blocks': {
      parameters: [idParam],
      get: {
        summary: 'List music-independent class plan blocks in planned order',
        responses: { '200': arrayResp('ClassPlanBlock', 'Class plan blocks') },
      },
      post: {
        summary: 'Append an instructor-authored plan block',
        requestBody: jsonBody('CreateClassPlanBlock'),
        responses: { '201': jsonResp('ClassPlanBlock', 'Created') },
      },
    },
    '/classes/{id}/plan-blocks/reorder': {
      parameters: [idParam],
      post: {
        summary: 'Reorder all class plan blocks',
        requestBody: jsonBody('ReorderClassPlanBlocks'),
        responses: { '200': arrayResp('ClassPlanBlock', 'New order') },
      },
    },
    '/plan-blocks/{id}': {
      parameters: [idParam],
      patch: {
        summary: 'Update a class plan block',
        requestBody: jsonBody('UpdateClassPlanBlock'),
        responses: { '200': jsonResp('ClassPlanBlock', 'Updated') },
      },
      delete: {
        summary: 'Delete an empty class plan block',
        responses: { '204': { description: 'Deleted' } },
      },
    },
    '/classes/{id}/tracks/reorder': {
      parameters: [idParam],
      post: {
        summary: 'Reorder class_tracks',
        requestBody: jsonBody('ReorderClassTracks'),
        responses: { '200': arrayResp('ClassTrack', 'New order') },
      },
    },
    '/class-tracks/{id}': {
      parameters: [idParam],
      patch: {
        summary: 'Update a class_track',
        requestBody: jsonBody('UpdateClassTrack'),
        responses: { '200': jsonResp('ClassTrack', 'Updated') },
      },
      delete: { summary: 'Remove a class_track', responses: { '204': { description: 'Removed' } } },
    },
    '/class-tracks/{id}/copy': {
      parameters: [idParam],
      post: {
        summary: 'Copy a class_track with its cues/moves',
        requestBody: jsonBody('CopyClassTrack'),
        responses: { '201': jsonResp('ClassTrack', 'Copy') },
      },
    },
    '/class-tracks/{id}/plan-block': {
      parameters: [idParam],
      patch: {
        summary: 'Assign or detach a class_track plan block',
        requestBody: jsonBody('AssignClassTrackPlanBlock'),
        responses: { '200': jsonResp('ClassTrack', 'Updated') },
      },
    },
    '/class-tracks/{id}/cues': {
      parameters: [idParam],
      get: { summary: 'List cues', responses: { '200': arrayResp('Cue', 'Cues') } },
      post: {
        summary: 'Create a cue',
        requestBody: jsonBody('CreateCue'),
        responses: { '201': jsonResp('Cue', 'Created') },
      },
    },
    '/cues/{id}': {
      parameters: [idParam],
      patch: {
        summary: 'Update a cue',
        requestBody: jsonBody('UpdateCue'),
        responses: {
          '200': jsonResp('Cue', 'Updated'),
          '412': jsonResp('StaleWriteError', 'expectedUpdatedAt no longer matches'),
        },
      },
      delete: { summary: 'Delete a cue', responses: { '204': { description: 'Deleted' } } },
    },
    '/class-tracks/{id}/moves': {
      parameters: [idParam],
      get: {
        summary: 'List placed moves',
        responses: { '200': arrayResp('ClassTrackMove', 'Placed moves') },
      },
      post: {
        summary: 'Place a move',
        requestBody: jsonBody('PlaceClassTrackMove'),
        responses: { '201': jsonResp('ClassTrackMove', 'Placed') },
      },
    },
    '/class-track-moves/{id}': {
      parameters: [idParam],
      patch: {
        summary: 'Update a placed move',
        requestBody: jsonBody('UpdateClassTrackMove'),
        responses: { '200': jsonResp('ClassTrackMove', 'Updated') },
      },
      delete: { summary: 'Remove a placed move', responses: { '204': { description: 'Removed' } } },
    },
    '/moves': {
      get: {
        summary: 'List global library moves',
        parameters: [
          { name: 'template', in: 'query', required: false, schema: { type: 'string' } },
        ],
        responses: { '200': arrayResp('Move', 'Global moves') },
      },
    },
    '/moves/{id}/songs': {
      parameters: [idParam],
      get: {
        summary: "The caller's songs choreographed with this global move",
        responses: { '200': arrayResp('SongByMove', 'Songs grouped by track') },
      },
    },
    '/user-moves': {
      get: {
        summary: "List the caller's custom moves",
        responses: { '200': arrayResp('UserMove', 'User moves') },
      },
      post: {
        summary: 'Create a custom move',
        requestBody: jsonBody('CreateUserMove'),
        responses: { '201': jsonResp('UserMove', 'Created') },
      },
    },
    '/user-moves/{id}': {
      parameters: [idParam],
      patch: {
        summary: 'Update a custom move',
        requestBody: jsonBody('UpdateUserMove'),
        responses: { '200': jsonResp('UserMove', 'Updated') },
      },
      delete: { summary: 'Delete a custom move', responses: { '204': { description: 'Deleted' } } },
    },
    '/user-moves/{id}/songs': {
      parameters: [idParam],
      get: {
        summary: "The caller's songs choreographed with this custom move",
        responses: {
          '200': arrayResp('SongByMove', 'Songs grouped by track'),
          '404': { description: 'Not found or not owned' },
        },
      },
    },
    '/tracks': {
      post: {
        summary: 'Create a track',
        requestBody: jsonBody('CreateTrack'),
        responses: { '201': jsonResp('Track', 'Created') },
      },
    },
    '/tracks/{id}': {
      parameters: [idParam],
      get: {
        summary: 'Fetch a track with provider ids',
        responses: { '200': jsonResp('TrackWithProviderIds', 'Track') },
      },
      patch: {
        summary: 'Update a track',
        requestBody: jsonBody('UpdateTrack'),
        responses: { '200': jsonResp('Track', 'Updated') },
      },
    },
    '/tracks/{id}/provider-ids': {
      parameters: [idParam],
      post: {
        summary: 'Attach a provider id',
        requestBody: jsonBody('CreateTrackProviderId'),
        responses: {
          '201': jsonResp('TrackProviderId', 'Attached'),
          '409': {
            description: 'Duplicate provider id, changed recording, or provider already linked',
          },
        },
      },
    },
    '/tracks/{id}/resolve-provider': {
      parameters: [idParam],
      post: {
        summary: 'Resolve a track to a playable provider by same-song catalog search',
        requestBody: jsonBody('ResolveProviderRequest'),
        responses: {
          '200': jsonResp(
            'ResolveProviderResult',
            'A strong match was attached, candidates were found, or the search ended without a match',
          ),
          '404': { description: 'Not found' },
          '409': { description: 'A provider ID conflicts' },
        },
      },
    },
    '/tracks/{id}/bpm-lookup': {
      parameters: [idParam],
      post: {
        summary: 'Fill display_bpm from a third-party BPM provider (M2; never Spotify)',
        responses: {
          '200': jsonResp(
            'Track',
            'Track (with display_bpm applied if a confident match was found)',
          ),
          '404': { description: 'Not found' },
          '503': { description: 'BPM provider not configured' },
        },
      },
    },
    '/track-provider-ids/{id}': {
      parameters: [idParam],
      delete: { summary: 'Remove a provider id', responses: { '204': { description: 'Removed' } } },
    },
    '/providers/{provider}/search': {
      parameters: [
        {
          name: 'provider',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['spotify', 'apple_music', 'soundcloud'] },
        },
      ],
      get: {
        summary: 'Search a configured music provider catalog',
        parameters: [{ name: 'q', in: 'query', required: false, schema: { type: 'string' } }],
        responses: {
          '200': arrayResp('TrackSearchResult', 'Candidates'),
          '429': { description: SPOTIFY_QUOTA_429 },
          '501': { description: 'Provider not yet integrated' },
          '503': { description: 'Provider not configured' },
        },
      },
    },
    '/providers/{provider}/likes': {
      parameters: [
        {
          name: 'provider',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['spotify', 'apple_music', 'soundcloud'] },
        },
      ],
      get: {
        summary: "List the caller's liked tracks (M2; spends their per-user OAuth token)",
        description:
          "One bounded page (about 200 songs, whole provider pages) in the provider's own order. " +
          'When more remain, the opaque cursor for the next page is in the ' +
          `${CLASS_LIST_NEXT_CURSOR_HEADER} response header; pass it back as ?cursor=. ` +
          "The cursor wraps the provider's own continuation and is not stored server-side.",
        parameters: [
          {
            name: 'cursor',
            in: 'query',
            required: false,
            schema: { type: 'string', maxLength: 4096 },
            description:
              "Opaque continuation cursor from the prior response header. Bound to the provider; another provider's cursor is rejected.",
          },
          {
            name: 'q',
            in: 'query',
            required: false,
            schema: { type: 'string', maxLength: 200 },
            description:
              "Apple Music only: search the user's library songs server-side (up to 100 matches, unpaged). Cannot be combined with cursor.",
          },
        ],
        responses: {
          '200': {
            ...arrayResp('TrackSearchResult', 'Liked tracks'),
            headers: {
              [CLASS_LIST_NEXT_CURSOR_HEADER]: {
                description: 'Opaque cursor for the next page; absent on the final page.',
                schema: { type: 'string' },
              },
            },
          },
          '403': {
            description:
              'SPOTIFY_DEVELOPMENT_MODE — this Spotify account is not on the app allowlist. Reconnect does not add it.',
          },
          '409': { description: 'Not connected / reconnect required' },
          '422': {
            description:
              'Invalid or foreign cursor, q on a provider without library search, or q with cursor',
          },
          '429': { description: SPOTIFY_QUOTA_429 },
          '501': { description: 'Provider not yet integrated' },
          '503': { description: 'Provider not configured' },
        },
      },
    },
    '/providers/{provider}/playlists': {
      parameters: [
        {
          name: 'provider',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['spotify', 'apple_music', 'soundcloud'] },
        },
      ],
      get: {
        summary: "List the caller's saved playlists (D21; spends their per-user OAuth token)",
        responses: {
          '200': arrayResp('ProviderPlaylistSummary', 'Saved playlists'),
          '403': {
            description:
              'SPOTIFY_DEVELOPMENT_MODE — this Spotify account is not on the app allowlist. Reconnect does not add it.',
          },
          '409': { description: 'Not connected / reconnect required' },
          '429': { description: SPOTIFY_QUOTA_429 },
          '501': { description: 'Provider saved playlists not integrated' },
          '503': { description: 'Provider not configured' },
        },
      },
    },
    '/providers/{provider}/playlists/{playlistId}/tracks': {
      parameters: [
        {
          name: 'provider',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['spotify', 'apple_music', 'soundcloud'] },
        },
        { name: 'playlistId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      get: {
        summary:
          'List tracks in one saved playlist for browse/drill-in (D21; spends their per-user OAuth token)',
        responses: {
          '200': arrayResp('TrackSearchResult', 'Playlist tracks'),
          '409': { description: 'Not connected / reconnect required' },
          '429': { description: SPOTIFY_QUOTA_429 },
          '501': { description: 'Provider saved playlists not integrated' },
          '503': { description: 'Provider not configured' },
        },
      },
    },
    '/providers/{provider}/playlists/{playlistId}/import': {
      parameters: [
        {
          name: 'provider',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['spotify', 'apple_music', 'soundcloud'] },
        },
        { name: 'playlistId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      post: {
        summary:
          'Bulk-import a saved playlist as track references (D21; deduped, one bulk op, references only)',
        responses: {
          '201': jsonResp(
            'ProviderPlaylistImportResult',
            'Imported; at least one new track created',
          ),
          '200': jsonResp(
            'ProviderPlaylistImportResult',
            'Imported; every song already existed in the library',
          ),
          '409': { description: 'Not connected / reconnect required' },
          '422': { description: 'Playlist has too many distinct tracks to import at once' },
          '429': { description: SPOTIFY_QUOTA_429 },
          '501': { description: 'Provider saved playlists not integrated' },
          '503': { description: 'Provider not configured' },
        },
      },
    },
    '/providers/track-import': {
      post: {
        summary: 'Import a provider candidate into the library',
        requestBody: jsonBody('ImportProviderTrack'),
        responses: {
          '201': jsonResp('TrackWithProviderIds', 'Created a new track'),
          '200': jsonResp(
            'TrackWithProviderIds',
            'Resolved to an existing track (idempotent / same-song attach)',
          ),
          '404': { description: 'No such provider track' },
          '409': { description: "Another user's library already holds this provider ref" },
        },
      },
    },
    '/providers/track-import-guarded': {
      post: {
        summary: 'Resolve a URL playlist song into the initiating account’s library',
        requestBody: jsonBody('GuardedImportProviderTrack'),
        responses: {
          '200': jsonResp('TrackWithProviderIds', 'Existing library track'),
          '201': jsonResp('TrackWithProviderIds', 'Created library track'),
          '403': { description: 'Session account changed' },
          '404': { description: 'Track unavailable at provider' },
        },
      },
    },
    '/providers/connections': {
      get: {
        summary: "List the caller's provider connections (tokens stripped)",
        responses: { '200': arrayResp('MusicConnectionView', 'Connections') },
      },
    },
    '/providers/{provider}/connect': {
      parameters: [
        {
          name: 'provider',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['spotify', 'apple_music', 'soundcloud'] },
        },
      ],
      post: {
        summary: 'Start a provider OAuth connection (returns authorize URL)',
        responses: {
          '200': jsonResp('ConnectProviderResponse', 'Authorize URL or mock-connected'),
          '501': { description: 'Provider not yet integrated' },
          '503': { description: 'Provider not configured' },
        },
      },
    },
    '/providers/{provider}/callback': {
      parameters: [
        {
          name: 'provider',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['spotify', 'apple_music', 'soundcloud'] },
        },
      ],
      get: {
        summary: 'OAuth redirect target — exchanges the code, then 302s to the SPA',
        parameters: [
          { name: 'code', in: 'query', required: false, schema: { type: 'string' } },
          { name: 'state', in: 'query', required: false, schema: { type: 'string' } },
        ],
        // Public: authenticated by its encrypted state cookie, not the session.
        security: [],
        responses: { '302': { description: 'Redirect to the web app (connected or error)' } },
      },
    },
    '/providers/{provider}/connection': {
      parameters: [
        {
          name: 'provider',
          in: 'path',
          required: true,
          schema: { type: 'string', enum: ['spotify', 'apple_music', 'soundcloud'] },
        },
      ],
      delete: {
        summary: 'Disconnect a provider (immediate token forget)',
        responses: { '204': { description: 'Disconnected' } },
      },
    },
    // Apple Music has no redirect OAuth: these two concrete routes replace the
    // generic connect/callback pair (MusicKit JS authorizes in the browser).
    '/providers/apple_music/config': {
      get: {
        summary: 'Apple Music developer token + storefront for MusicKit.configure()',
        responses: {
          '200': jsonResp('AppleMusicClientConfig', 'Developer token + storefront'),
          '401': { description: 'Authentication required' },
          '503': { description: 'Apple Music not configured' },
        },
      },
    },
    // Spotify Web Playback SDK needs a live access token in the browser; this serves
    // a short-lived one (never the refresh token) for a playback-scoped connection.
    '/providers/spotify/playback-token': {
      get: {
        summary: 'Short-lived Spotify access token for the Web Playback SDK',
        responses: {
          '200': jsonResp('SpotifyPlaybackToken', 'Short-lived access token + TTL'),
          '401': { description: 'Authentication required' },
          '409': {
            description:
              'NOT_CONNECTED, PLAYBACK_REAUTH_REQUIRED (reconnect for the playback scope), or REAUTH_REQUIRED (Spotify refused the refresh grant: reconnect)',
          },
          '429': {
            description:
              'PROVIDER_QUOTA_EXCEEDED — Spotify rate-limited the server-side token refresh. Retryable later; not a reconnect.',
          },
          '502': {
            description:
              'PROVIDER_UNAVAILABLE — the server-side token refresh hit a Spotify outage or network failure. Retryable; not a reconnect.',
          },
          '503': { description: 'Spotify not configured' },
        },
      },
    },
    '/providers/apple_music/connection': {
      post: {
        summary: 'Store the Music-User-Token MusicKit returned (encrypted; no refresh)',
        requestBody: jsonBody('ConnectAppleMusic'),
        responses: {
          '204': { description: 'Stored' },
          '401': { description: 'Authentication required' },
          '422': { description: 'Invalid request body' },
          '503': { description: 'Apple Music not configured' },
        },
      },
    },
    '/mock/track-search': {
      get: {
        summary: 'Dev-only mock provider search',
        parameters: [{ name: 'q', in: 'query', required: false, schema: { type: 'string' } }],
        responses: { '200': arrayResp('TrackSearchResult', 'Candidates') },
      },
    },
    '/mock/track-import': {
      post: {
        summary: 'Dev-only import a mock candidate',
        requestBody: jsonBody('ImportProviderTrack'),
        responses: {
          '201': jsonResp('TrackWithProviderIds', 'Created a new track'),
          '200': jsonResp('TrackWithProviderIds', 'Resolved to an existing track'),
        },
      },
    },
    '/explore': {
      get: {
        summary: 'List public classes in recency order (dormant D20 surface)',
        parameters: [
          {
            name: 'limit',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 1, maximum: 50, default: 30 },
          },
          {
            name: 'offset',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 0, default: 0 },
          },
        ],
        responses: { '200': arrayResp('ExploreClass', 'Public classes') },
      },
    },
    '/teams': {
      get: { summary: 'List my teams', responses: { '200': arrayResp('TeamWithRole', 'Teams') } },
      post: {
        summary: 'Create a team',
        requestBody: jsonBody('CreateTeam'),
        responses: { '201': jsonResp('Team', 'Created') },
      },
    },
    '/teams/{id}': {
      parameters: [idParam],
      get: { summary: 'Fetch a team (member)', responses: { '200': jsonResp('Team', 'Team') } },
    },
    '/teams/{id}/members': {
      parameters: [idParam],
      get: {
        summary: 'List members',
        responses: { '200': arrayResp('TeamMemberView', 'Members') },
      },
      post: {
        summary: 'Add a member (owner/admin)',
        requestBody: jsonBody('AddTeamMember'),
        responses: { '201': { description: 'Added' } },
      },
    },
    '/teams/{id}/members/{userId}': {
      parameters: [
        idParam,
        { name: 'userId', in: 'path', required: true, schema: { type: 'string' } },
      ],
      delete: {
        summary: 'Remove a member (owner/admin or self)',
        responses: { '204': { description: 'Removed' } },
      },
    },
    '/classes/{id}/shares': {
      parameters: [idParam],
      get: {
        summary: 'List shares on a class (owner)',
        responses: { '200': arrayResp('Share', 'Shares') },
      },
    },
    '/shares': {
      post: {
        summary: 'Share a class with a user or team',
        requestBody: jsonBody('CreateShare'),
        responses: {
          '201': jsonResp('Share', 'Created'),
          '200': jsonResp('Share', 'Updated (re-share)'),
        },
      },
    },
    '/shares/{id}': {
      parameters: [idParam],
      patch: {
        summary: 'Change a share permission',
        requestBody: jsonBody('UpdateShare'),
        responses: { '200': jsonResp('Share', 'Updated') },
      },
      delete: { summary: 'Revoke a share', responses: { '204': { description: 'Revoked' } } },
    },
  },
  components: {
    securitySchemes: {
      sessionCookie: { type: 'apiKey', in: 'cookie', name: 'better-auth.session_token' },
    },
    schemas,
  },
  security: [{ sessionCookie: [] }],
};

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'openapi');
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'openapi.json');
writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n');
console.log(
  `Wrote ${outFile} — ${Object.keys(schemas).length} schemas, ${Object.keys(doc.paths).length} paths.`,
);
