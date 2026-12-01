/**
 * Run-payload assembly (step 10) — composes the read-optimized live contract for
 * `GET /classes/:id/run-payload`. Access is checked by the route (VIEW); this
 * just builds the projection with batched queries (no N+1) and the server-side
 * field resolutions the clients depend on (api.md):
 *   - displayBpm = class_track.display_bpm_override ?? track.display_bpm
 *   - baseDurationMs = class_track.duration_ms_override ?? track.duration_ms
 *   - durationMs = effective clipped length of that base (clip start/end applied)
 *   - move name  = move.name ?? user_move.name ?? class_track_move.name_override
 *   - tracks in position order; the timeline (startOffsetMs + class totalDurationMs)
 *     is recomputed here (M3 hardening) so it is authoritative even if a persisted
 *     start_offset_ms ever drifts.
 *   - cue durationMs, bpm, intensity, and position are copied as stored. `note`
 *     stays off. Cues stay in `anchorMs` order. Beat/bar stay on the track tempo.
 */
import { parseResponse } from './errors.js';
import { eq, inArray } from 'drizzle-orm';
import {
  runPayloadSchema,
  RUN_PAYLOAD_SCHEMA_VERSION,
  beatPositionAt,
  type RunPayload,
} from '@ritmofit/shared';
import {
  classes,
  classTracks,
  tracks,
  trackProviderIds,
  cues,
  classTrackMoves,
  classSections,
  moves,
  userMoves,
} from '../db/schema.js';
import type { Db } from './db.js';
import { computeSequence } from './sequencing.js';
import { effectiveDurationMs, resolveBaseDurationMs } from './duration.js';

/**
 * Resolve a placement's display name. The placement invariant guarantees a source
 * exists (a library ref, or a snapshotted/freeform name), so the fallback is only
 * a defensive last resort.
 */
export function resolveMoveName(
  libraryName: string | null | undefined,
  userMoveName: string | null | undefined,
  nameOverride: string | null,
): string {
  return libraryName ?? userMoveName ?? nameOverride ?? '';
}

/**
 * The class timeline derived from position-ordered (classTrackId, durationMs)
 * pairs: each track's absolute `startOffsetMs` (back-to-back, null duration = 0)
 * and the class `totalDurationMs`. Recomputed at read time so the live contract
 * is authoritative even if a persisted offset drifted (M3 hardening). Pure, so it
 * is unit-tested without a database.
 */
export function computeClassTimeline(
  ordered: ReadonlyArray<{ id: string; durationMs: number | null }>,
): { startOffsetByCt: Map<string, number>; totalDurationMs: number } {
  const sequence = computeSequence(ordered);
  const startOffsetByCt = new Map(sequence.map((s) => [s.id, s.startOffsetMs]));
  const totalDurationMs = ordered.reduce((sum, t) => sum + (t.durationMs ?? 0), 0);
  return { startOffsetByCt, totalDurationMs };
}

/**
 * Free-mode timeline: offsets are the **authored** `startOffsetMs` (clamped ≥ 0,
 * null → 0), and the class total is the latest track end (`max(start + duration)`),
 * so trailing gaps don't extend the class but a gap before the last track does.
 * Pure, so it is unit-tested without a database.
 */
export function computeFreeTimeline(
  items: ReadonlyArray<{ id: string; startOffsetMs: number | null; durationMs: number | null }>,
): { startOffsetByCt: Map<string, number>; totalDurationMs: number } {
  const startOffsetByCt = new Map(items.map((t) => [t.id, Math.max(0, t.startOffsetMs ?? 0)]));
  const totalDurationMs = items.reduce(
    (max, t) => Math.max(max, Math.max(0, t.startOffsetMs ?? 0) + (t.durationMs ?? 0)),
    0,
  );
  return { startOffsetByCt, totalDurationMs };
}

/** Group rows into a Map keyed by one of their fields. */
function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

/** Assemble the run-payload for a class (caller already authorized for VIEW). */
export async function assembleRunPayload(db: Db, classId: string): Promise<RunPayload> {
  // Wave 1: the class, its ordered class_tracks, and its sections are independent.
  const [cls, cts, sectionRows] = await Promise.all([
    db.select().from(classes).where(eq(classes.id, classId)).get(),
    db
      .select()
      .from(classTracks)
      .where(eq(classTracks.classId, classId))
      .orderBy(classTracks.position)
      .all(),
    db
      .select()
      .from(classSections)
      .where(eq(classSections.classId, classId))
      .orderBy(classSections.startOffsetMs)
      .all(),
  ]);
  if (!cls) throw new Error(`class ${classId} not found during run-payload assembly`);

  const trackIds = [...new Set(cts.map((ct) => ct.trackId))];
  const ctIds = cts.map((ct) => ct.id);

  // Wave 2: tracks / provider refs / cues / moves all depend only on the ct list,
  // so fire them together. Each is guarded against an empty `IN ()`.
  const [trackRows, providerRows, cueRows, moveRows] = await Promise.all([
    trackIds.length ? db.select().from(tracks).where(inArray(tracks.id, trackIds)).all() : [],
    trackIds.length
      ? db.select().from(trackProviderIds).where(inArray(trackProviderIds.trackId, trackIds)).all()
      : [],
    ctIds.length
      ? db.select().from(cues).where(inArray(cues.classTrackId, ctIds)).orderBy(cues.anchorMs).all()
      : [],
    ctIds.length
      ? db
          .select()
          .from(classTrackMoves)
          .where(inArray(classTrackMoves.classTrackId, ctIds))
          .orderBy(classTrackMoves.anchorMs)
          .all()
      : [],
  ]);

  // Wave 3: resolve the library names referenced by placements (both independent).
  const refMoveIds = [
    ...new Set(moveRows.map((m) => m.moveId).filter((v): v is string => v != null)),
  ];
  const refUserMoveIds = [
    ...new Set(moveRows.map((m) => m.userMoveId).filter((v): v is string => v != null)),
  ];
  const [moveNameRows, userMoveNameRows] = await Promise.all([
    refMoveIds.length
      ? db
          .select({ id: moves.id, name: moves.name })
          .from(moves)
          .where(inArray(moves.id, refMoveIds))
          .all()
      : [],
    refUserMoveIds.length
      ? db
          .select({ id: userMoves.id, name: userMoves.name })
          .from(userMoves)
          .where(inArray(userMoves.id, refUserMoveIds))
          .all()
      : [],
  ]);
  const moveNameById = new Map(moveNameRows.map((m) => [m.id, m.name]));
  const userMoveNameById = new Map(userMoveNameRows.map((m) => [m.id, m.name]));

  const trackById = new Map(trackRows.map((t) => [t.id, t]));
  const providersByTrack = groupBy(providerRows, (p) => p.trackId);
  const cuesByCt = groupBy(cueRows, (c) => c.classTrackId);
  const movesByCt = groupBy(moveRows, (m) => m.classTrackId);

  // Timeline: in sequential mode it's recomputed back-to-back at read time (M3
  // hardening, self-heals a drifted offset); in free mode the authored offsets are
  // authoritative and the total is the latest track end.
  const durationOf = (ct: (typeof cts)[number]) =>
    effectiveDurationMs(
      trackById.get(ct.trackId)?.durationMs ?? null,
      ct.durationMsOverride,
      ct.clipStartMs,
      ct.clipEndMs,
    );
  const { startOffsetByCt, totalDurationMs } =
    cls.timelineMode === 'free'
      ? computeFreeTimeline(
          cts.map((ct) => ({
            id: ct.id,
            startOffsetMs: ct.startOffsetMs,
            durationMs: durationOf(ct),
          })),
        )
      : computeClassTimeline(cts.map((ct) => ({ id: ct.id, durationMs: durationOf(ct) })));

  const payload: RunPayload = {
    schemaVersion: RUN_PAYLOAD_SCHEMA_VERSION,
    class: {
      id: cls.id,
      title: cls.title,
      template: cls.template,
      targetDurationMs: cls.targetDurationMs,
      totalDurationMs,
      timelineMode: cls.timelineMode,
    },
    tracks: cts.map((ct) => {
      const track = trackById.get(ct.trackId)!;
      const baseDurationMs = resolveBaseDurationMs(track.durationMs, ct.durationMsOverride);
      const durationMs = effectiveDurationMs(
        track.durationMs,
        ct.durationMsOverride,
        ct.clipStartMs,
        ct.clipEndMs,
      );
      // Cue/move anchors are stored track-relative; re-base them to the clip start
      // so the live timeline lines up when the intro is trimmed (clamp ≥ 0 — the
      // edit route guarantees anchors fall inside the window, this is defensive).
      const rebase = (anchorMs: number) => Math.max(0, anchorMs - ct.clipStartMs);
      const displayBpm = ct.displayBpmOverride ?? track.displayBpm;
      // Beat/bar derived from the track-relative anchor (before re-basing) + tempo +
      // downbeat. Null when there's no tempo, or for an anchor before the first bar.
      const beatAt = (anchorMs: number): { beat: number | null; bar: number | null } => {
        const p = beatPositionAt(anchorMs, displayBpm, ct.beatAnchorMs);
        return p && p.bar >= 1 ? { beat: p.beat, bar: p.bar } : { beat: null, bar: null };
      };
      return {
        classTrackId: ct.id,
        position: ct.position,
        displayBpm,
        displayRpm: ct.displayRpm ?? null,
        holdCount: ct.holdCount ?? null,
        intensity: ct.intensity,
        startOffsetMs: startOffsetByCt.get(ct.id) ?? ct.startOffsetMs,
        clipStartMs: ct.clipStartMs,
        beatAnchorMs: ct.beatAnchorMs,
        notes: ct.notes,
        track: {
          id: track.id,
          title: track.title,
          artist: track.artist,
          durationMs,
          baseDurationMs,
          albumArtUrl: track.albumArtUrl,
        },
        providerRefs: (providersByTrack.get(ct.trackId) ?? []).map((p) => ({
          provider: p.provider,
          providerTrackId: p.providerTrackId,
          providerUri: p.providerUri,
        })),
        // Duration, BPM, intensity (including Open), and teaching position are
        // copied as stored. `note` stays off. The array stays in `anchorMs`
        // order; `position` is data on the object. `text` remains the move name
        // the existing prompter already reads. Beat/bar stay on the track tempo,
        // not the cue BPM. Clip re-base applies to `anchorMs` only.
        cues: (cuesByCt.get(ct.id) ?? []).map((cue) => ({
          id: cue.id,
          anchorMs: rebase(cue.anchorMs),
          ...beatAt(cue.anchorMs),
          text: cue.text,
          color: cue.color,
          durationMs: cue.durationMs,
          bpm: cue.bpm,
          intensity: cue.intensity,
          position: cue.position,
        })),
        moves: (movesByCt.get(ct.id) ?? []).map((m) => ({
          id: m.id,
          anchorMs: rebase(m.anchorMs),
          ...beatAt(m.anchorMs),
          name: resolveMoveName(
            m.moveId ? moveNameById.get(m.moveId) : null,
            m.userMoveId ? userMoveNameById.get(m.userMoveId) : null,
            m.nameOverride,
          ),
          intensity: m.intensity,
        })),
      };
    }),
    // Segment bands, already ordered by start (additive v1 field; may be empty).
    sections: sectionRows.map((s) => ({ id: s.id, type: s.type, startOffsetMs: s.startOffsetMs })),
  };

  // Validate the projection against the contract before it leaves the server.
  return parseResponse(runPayloadSchema, payload);
}
