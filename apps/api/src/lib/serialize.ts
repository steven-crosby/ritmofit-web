/**
 * Boundary serializers: map Better Auth / Drizzle row shapes to the shared contract.
 *
 * Each serializer validates with the shared schema so a drift between
 * the DB and the contract fails loudly at the boundary rather than leaking out.
 */
import { parseResponse } from './errors.js';
import {
  userSchema,
  classSchema,
  classTrackSchema,
  cueSchema,
  classTrackMoveSchema,
  classSectionSchema,
  classPlanBlockSchema,
  moveSchema,
  userMoveSchema,
  songByMoveSchema,
  trackSchema,
  trackProviderIdSchema,
  teamSchema,
  teamMembershipSchema,
  teamMemberViewSchema,
  shareSchema,
  shareViewSchema,
  type User,
  type Team,
  type TeamMembership,
  type TeamMemberView,
  type Share,
  type ShareView,
  type Class,
  type ClassTrack,
  type Cue,
  type ClassTrackMove,
  type ClassSection,
  type ClassPlanBlock,
  type Move,
  type UserMove,
  type SongByMove,
  type SongByMovePlacement,
  type Track,
  type TrackProviderId,
} from '@ritmofit/shared';
import type {
  classes,
  classTracks,
  cues,
  classTrackMoves,
  classSections,
  classPlanBlocks,
  moves,
  userMoves,
  tracks,
  trackProviderIds,
  teams,
  users,
  shares,
} from '../db/schema.js';

type ClassRow = typeof classes.$inferSelect;
type ClassTrackRow = typeof classTracks.$inferSelect;
type CueRow = typeof cues.$inferSelect;
type ClassTrackMoveRow = typeof classTrackMoves.$inferSelect;
type ClassSectionRow = typeof classSections.$inferSelect;
type ClassPlanBlockRow = typeof classPlanBlocks.$inferSelect;
type MoveRow = typeof moves.$inferSelect;
type UserMoveRow = typeof userMoves.$inferSelect;

/** Map a `classes` row to the shared `Class`. Timestamps are plain ms integers. */
export function serializeClass(row: ClassRow & { tags?: string[] }): Class {
  return parseResponse(classSchema, row);
}

/** Map a `class_tracks` row to the shared `ClassTrack`. */
export function serializeClassTrack(row: ClassTrackRow): ClassTrack {
  return parseResponse(classTrackSchema, row);
}

/** Map a `cues` row to the shared `Cue`. */
export function serializeCue(row: CueRow): Cue {
  return parseResponse(cueSchema, row);
}

/** Map a `class_track_moves` row to the shared `ClassTrackMove`. */
export function serializeClassTrackMove(row: ClassTrackMoveRow): ClassTrackMove {
  return parseResponse(classTrackMoveSchema, row);
}

/** Map a `class_sections` row to the shared `ClassSection`. */
export function serializeClassSection(row: ClassSectionRow): ClassSection {
  return parseResponse(classSectionSchema, row);
}

/** Parse stored guidance JSON and map a `class_plan_blocks` row to the shared contract. */
export function serializeClassPlanBlock(row: ClassPlanBlockRow): ClassPlanBlock {
  return parseResponse(classPlanBlockSchema, {
    ...row,
    guidance: JSON.parse(row.guidanceJson) as unknown,
  });
}

/** Map a `moves` row to the shared `Move`. */
export function serializeMove(row: MoveRow): Move {
  return parseResponse(moveSchema, row);
}

/** Map a `user_moves` row to the shared `UserMove`. */
export function serializeUserMove(row: UserMoveRow): UserMove {
  return parseResponse(userMoveSchema, row);
}

/**
 * Validate a "songs by move" group — a track plus its placements across the
 * caller's classes — against the shared contract (the reverse-search response).
 */
export function serializeSongByMove(
  track: TrackRow,
  placements: SongByMovePlacement[],
): SongByMove {
  return parseResponse(songByMoveSchema, { track, placements });
}

type TrackRow = typeof tracks.$inferSelect;
type TrackProviderIdRow = typeof trackProviderIds.$inferSelect;

/** Map a `tracks` row to the shared `Track`. */
export function serializeTrack(row: TrackRow): Track {
  return parseResponse(trackSchema, row);
}

/** Map a `track_provider_ids` row to the shared `TrackProviderId`. */
export function serializeTrackProviderId(row: TrackProviderIdRow): TrackProviderId {
  return parseResponse(trackProviderIdSchema, row);
}

type TeamRow = typeof teams.$inferSelect;
type UserRow = typeof users.$inferSelect;
type ShareRow = typeof shares.$inferSelect;

/** Map a `teams` row to the shared `Team`. */
export function serializeTeam(row: TeamRow): Team {
  return parseResponse(teamSchema, row);
}

/** Map a `team_memberships` row to the shared `TeamMembership`. */
export function serializeTeamMembership(row: TeamMembership): TeamMembership {
  return parseResponse(teamMembershipSchema, row);
}

/** Validate a joined member-with-profile row against the `TeamMemberView` contract. */
export function serializeTeamMemberView(row: TeamMemberView): TeamMemberView {
  return parseResponse(teamMemberViewSchema, row);
}

/** Map a `shares` row to the shared `Share`. */
export function serializeShare(row: ShareRow): Share {
  return parseResponse(shareSchema, row);
}

/**
 * Map a `shares` row plus its joined target display fields to the `ShareView`
 * contract. `target` carries the left-joined user/team columns (null on the side
 * that doesn't match the share's target kind).
 */
export function serializeShareView(
  row: ShareRow,
  target: { email: string | null; displayName: string | null; teamName: string | null },
): ShareView {
  return parseResponse(shareViewSchema, {
    ...row,
    targetEmail: target.email,
    targetDisplayName: target.displayName,
    targetTeamName: target.teamName,
  });
}

// Better Auth allows arbitrary image strings, including in profiles already stored.
function profileImageUrl(image: string | null): string | null {
  return typeof image === 'string' && !userSchema.shape.imageUrl.safeParse(image).success
    ? null
    : image;
}

/** Map a `users` row to the shared `User`. */
export function serializeUserRow(row: UserRow): User {
  return parseResponse(userSchema, {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    imageUrl: profileImageUrl(row.imageUrl),
    createdAt: toMs(row.createdAt),
    updatedAt: toMs(row.updatedAt),
  });
}

/** Better Auth returns `Date`s (timestamp_ms columns); the wire format is epoch ms. */
function toMs(value: Date | number): number {
  return value instanceof Date ? value.getTime() : value;
}

/**
 * The subset of a Better Auth user object we read. `name` / `image` are Better
 * Auth's field names, populated from our `display_name` / `image_url` columns.
 */
interface AuthUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  createdAt: Date | number;
  updatedAt: Date | number;
}

/** Map a Better Auth user to the canonical `User`, validated against the contract. */
export function serializeUser(u: AuthUser): User {
  return parseResponse(userSchema, {
    id: u.id,
    email: u.email,
    displayName: u.name ?? null,
    imageUrl: profileImageUrl(u.image ?? null),
    createdAt: toMs(u.createdAt),
    updatedAt: toMs(u.updatedAt),
  });
}
