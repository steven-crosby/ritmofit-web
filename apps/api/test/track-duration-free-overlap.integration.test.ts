import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { authed, signUpUser, type TestUser } from './helpers.js';

type Placement = {
  id: string;
  trackId: string;
  startOffsetMs: number;
  durationMsOverride: number | null;
  clipEndMs: number | null;
};

describe('PATCH /tracks/:id free-mode duration integrity (integration)', () => {
  let owner: TestUser;

  beforeAll(async () => {
    owner = await signUpUser();
  });

  const request = (path: string, method: string, body: unknown) =>
    authed(owner.cookie)(path, { method, body: JSON.stringify(body) });

  async function createTrack(title: string, durationMs: number | null): Promise<string> {
    const response = await request('/api/v1/tracks', 'POST', {
      title,
      artist: 'RF-113 fixture',
      ...(durationMs == null ? {} : { durationMs }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }

  async function createFreeClass(
    title: string,
    inheritedTrackId: string,
    inheritedDurationMs: number,
  ): Promise<{ classId: string; inherited: Placement; sibling: Placement }> {
    const created = await request('/api/v1/classes', 'POST', { title });
    expect(created.status).toBe(201);
    const classId = ((await created.json()) as { id: string }).id;
    const siblingTrackId = await createTrack(`${title} sibling`, 40_000);

    for (const trackId of [inheritedTrackId, siblingTrackId]) {
      const added = await request(`/api/v1/classes/${classId}/tracks`, 'POST', { trackId });
      expect(added.status).toBe(201);
    }
    const free = await request(`/api/v1/classes/${classId}`, 'PATCH', {
      timelineMode: 'free',
    });
    expect(free.status).toBe(200);

    const placements = (await (
      await authed(owner.cookie)(`/api/v1/classes/${classId}/tracks`)
    ).json()) as Placement[];
    const inherited = placements.find((placement) => placement.trackId === inheritedTrackId)!;
    const sibling = placements.find((placement) => placement.trackId === siblingTrackId)!;
    expect(inherited.startOffsetMs).toBe(0);
    expect(sibling.startOffsetMs).toBe(inheritedDurationMs);
    return { classId, inherited, sibling };
  }

  async function storedDuration(trackId: string): Promise<number | null> {
    const row = await env.DB.prepare('SELECT duration_ms FROM tracks WHERE id = ?')
      .bind(trackId)
      .first<{ duration_ms: number | null }>();
    return row?.duration_ms ?? null;
  }

  async function createFreeTimeline(title: string, trackIds: string[]): Promise<Placement[]> {
    const created = await request('/api/v1/classes', 'POST', { title });
    expect(created.status).toBe(201);
    const classId = ((await created.json()) as { id: string }).id;
    for (const trackId of trackIds) {
      const added = await request(`/api/v1/classes/${classId}/tracks`, 'POST', { trackId });
      expect(added.status).toBe(201);
    }
    const free = await request(`/api/v1/classes/${classId}`, 'PATCH', {
      timelineMode: 'free',
    });
    expect(free.status).toBe(200);
    return (await (
      await authed(owner.cookie)(`/api/v1/classes/${classId}/tracks`)
    ).json()) as Placement[];
  }

  it('rejects an inherited overlap atomically while allowing adjacency, overrides, and clips', async () => {
    const trackId = await createTrack('Shared inherited duration', 100_000);
    const first = await createFreeClass('RF-113 first placement', trackId, 100_000);

    const overlapping = await request(`/api/v1/tracks/${trackId}`, 'PATCH', {
      durationMs: 100_001,
    });
    expect(overlapping.status).toBe(422);
    expect(((await overlapping.json()) as { error: { message: string } }).error.message).toBe(
      'Track duration must stay after every clip start, cue, or move and must not overlap another track in each inherited clipped class placement.',
    );
    expect(await storedDuration(trackId)).toBe(100_000);

    const unchangedPayload = (await (
      await authed(owner.cookie)(`/api/v1/classes/${first.classId}/run-payload`)
    ).json()) as {
      tracks: Array<{
        classTrackId: string;
        startOffsetMs: number;
        track: { durationMs: number };
      }>;
    };
    expect(unchangedPayload.tracks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classTrackId: first.inherited.id,
          startOffsetMs: 0,
          track: expect.objectContaining({ durationMs: 100_000 }),
        }),
        expect.objectContaining({ classTrackId: first.sibling.id, startOffsetMs: 100_000 }),
      ]),
    );

    // Half-open windows may remain exactly adjacent.
    const adjacent = await request(`/api/v1/tracks/${trackId}`, 'PATCH', {
      durationMs: 100_000,
    });
    expect(adjacent.status).toBe(200);

    // A placement override isolates this placement from library-duration changes.
    const override = await request(`/api/v1/class-tracks/${first.inherited.id}`, 'PATCH', {
      durationMsOverride: 100_000,
    });
    expect(override.status).toBe(200);
    const overriddenGrowth = await request(`/api/v1/tracks/${trackId}`, 'PATCH', {
      durationMs: 180_000,
    });
    expect(overriddenGrowth.status).toBe(200);
    expect(await storedDuration(trackId)).toBe(180_000);

    // An inherited placement with a bounded clip also ignores growth beyond its clip end.
    const clipped = await request(`/api/v1/class-tracks/${first.inherited.id}`, 'PATCH', {
      durationMsOverride: null,
      clipEndMs: 100_000,
    });
    expect(clipped.status).toBe(200);
    const clippedGrowth = await request(`/api/v1/tracks/${trackId}`, 'PATCH', {
      durationMs: 200_000,
    });
    expect(clippedGrowth.status).toBe(200);

    // The same library track can be inherited by several classes. One unsafe
    // placement rejects the whole write; the safe clipped placement stays intact.
    const second = await createFreeClass('RF-113 second placement', trackId, 200_000);
    const multiPlacementOverlap = await request(`/api/v1/tracks/${trackId}`, 'PATCH', {
      durationMs: 200_001,
    });
    expect(multiPlacementOverlap.status).toBe(422);
    expect(await storedDuration(trackId)).toBe(200_000);

    const [firstPayload, secondPayload] = await Promise.all(
      [first.classId, second.classId].map(async (classId) =>
        (await authed(owner.cookie)(`/api/v1/classes/${classId}/run-payload`)).json(),
      ),
    );
    expect(
      firstPayload.tracks.find(
        (entry: { classTrackId: string }) => entry.classTrackId === first.inherited.id,
      ).track.durationMs,
    ).toBe(100_000);
    expect(
      secondPayload.tracks.find(
        (entry: { classTrackId: string }) => entry.classTrackId === second.inherited.id,
      ).track.durationMs,
    ).toBe(200_000);
  });

  it('checks explicit null because removing a base cap can expand a bounded clip', async () => {
    const trackId = await createTrack('Bounded inherited duration', 50_000);
    const siblingId = await createTrack('Bounded sibling', 40_000);
    const placements = await createFreeTimeline('RF-113 remove duration', [trackId, siblingId]);
    const placement = placements[0]!;

    const bounded = await request(`/api/v1/class-tracks/${placement.id}`, 'PATCH', {
      clipEndMs: 100_000,
    });
    expect(bounded.status).toBe(200);

    const removingCap = await request(`/api/v1/tracks/${trackId}`, 'PATCH', {
      durationMs: null,
    });
    expect(removingCap.status).toBe(422);
    expect(await storedDuration(trackId)).toBe(50_000);
  });

  it('treats unknown widths as empty but checks every coincident placement after growth', async () => {
    const unknownId = await createTrack('Unknown duration', null);
    const positiveSiblingId = await createTrack('Positive sibling', 40_000);
    const unknownBesidePositive = await createFreeTimeline('RF-113 unknown sibling', [
      unknownId,
      positiveSiblingId,
    ]);
    expect(unknownBesidePositive.map((placement) => placement.startOffsetMs)).toEqual([0, 0]);

    // An explicit unknown duration remains unrestricted and has zero width for overlap checks.
    const stillUnknown = await request(`/api/v1/tracks/${unknownId}`, 'PATCH', {
      durationMs: null,
    });
    expect(stillUnknown.status).toBe(200);

    const sharedUnknownId = await createTrack('Repeated unknown duration', null);
    const coincident = await createFreeTimeline('RF-113 repeated unknown', [
      sharedUnknownId,
      sharedUnknownId,
    ]);
    expect(coincident).toHaveLength(2);
    expect(coincident.map((placement) => placement.startOffsetMs)).toEqual([0, 0]);

    // Both placements inherit the edited track. They become positive together, so the
    // sibling side of the overlap predicate must use the post-edit duration as well.
    const coincidentGrowth = await request(`/api/v1/tracks/${sharedUnknownId}`, 'PATCH', {
      durationMs: 1,
    });
    expect(coincidentGrowth.status).toBe(422);
    expect(await storedDuration(sharedUnknownId)).toBeNull();
  });

  it('allows an unknown-duration point strictly inside a positive placement', async () => {
    const positiveId = await createTrack('Positive containing track', 100_000);
    const unknownId = await createTrack('Unknown interior track', null);
    const placements = await createFreeTimeline('RF-113 unknown interior', [positiveId, unknownId]);
    const unknownPlacement = placements.find((placement) => placement.trackId === unknownId)!;

    const movedInside = await request(`/api/v1/class-tracks/${unknownPlacement.id}`, 'PATCH', {
      startOffsetMs: 50_000,
    });
    expect(movedInside.status).toBe(200);

    const shortenPositive = await request(`/api/v1/tracks/${positiveId}`, 'PATCH', {
      durationMs: 80_000,
    });
    expect(shortenPositive.status).toBe(200);
    expect(await storedDuration(positiveId)).toBe(80_000);

    const keepUnknown = await request(`/api/v1/tracks/${unknownId}`, 'PATCH', {
      durationMs: null,
    });
    expect(keepUnknown.status).toBe(200);
    expect(await storedDuration(unknownId)).toBeNull();

    const persistedPlacement = await env.DB.prepare(
      'SELECT start_offset_ms FROM class_tracks WHERE id = ?',
    )
      .bind(unknownPlacement.id)
      .first<{ start_offset_ms: number }>();
    expect(persistedPlacement?.start_offset_ms).toBe(50_000);
  });
});
