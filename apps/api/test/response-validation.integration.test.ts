import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { classes, classPlanBlocks, classTrackMoves, tracks, users } from '../src/db/schema.js';
import { createDb } from '../src/lib/db.js';
import { authed, signUpUser } from './helpers.js';

describe('response validation', () => {
  it('returns a generic 500 and one sanitized diagnostic for invalid stored data', async () => {
    const user = await signUpUser();
    const id = crypto.randomUUID();
    await createDb(env).insert(tracks).values({
      id,
      ownerUserId: user.userId,
      title: 'Private title',
      artist: '',
      matchKey: 'private',
      createdAt: 1,
      updatedAt: 1,
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await authed(user.cookie)(`/api/v1/tracks/${id}`);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
      });
      expect(log.mock.calls).toEqual([['Unhandled error:', 'ResponseValidationError']]);
    } finally {
      log.mockRestore();
    }
  });

  it('attributes invalid plan-block guidance to its source before applying a patch', async () => {
    const api = authed((await signUpUser()).cookie);
    const created = await api('/api/v1/classes', {
      method: 'POST',
      body: JSON.stringify({ mode: 'scaffold', title: 'Ride', recipeId: 'cycle_30_v1' }),
    });
    expect(created.status).toBe(201);
    const { id: classId } = await created.json<{ id: string }>();
    const db = createDb(env);
    const block = await db
      .select()
      .from(classPlanBlocks)
      .where(eq(classPlanBlocks.classId, classId))
      .get();
    expect(block).toBeDefined();
    const id = block!.id;
    const patch = (body: object) =>
      api(`/api/v1/plan-blocks/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
    const invalidInput = await patch({ guidance: { kind: 'unknown' } });
    expect(invalidInput.status).toBe(422);
    expect(await invalidInput.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const [guidanceJson, diagnostic] of [
        ['{"kind":"private-stored-value"}', 'ResponseValidationError'],
        ['private-malformed-json', 'Error'],
      ] as const) {
        await db.update(classPlanBlocks).set({ guidanceJson }).where(eq(classPlanBlocks.id, id));
        const response = await patch({ label: 'Changed' });
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({
          error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
        });
        expect(log.mock.calls).toEqual([['Unhandled error:', diagnostic]]);
        log.mockClear();
      }
    } finally {
      log.mockRestore();
    }
    const stored = await db.select().from(classPlanBlocks).where(eq(classPlanBlocks.id, id)).get();
    expect(stored?.label).toBe(block!.label);
  });

  it('distinguishes a bad placement edit from stored drift and permits a repair', async () => {
    const api = authed((await signUpUser()).cookie);
    async function create(path: string, body: object) {
      const res = await api(path, { method: 'POST', body: JSON.stringify(body) });
      expect(res.status).toBe(201);
      return (await res.json<{ id: string }>()).id;
    }
    const classId = await create('/api/v1/classes', { title: 'Practice' });
    const trackId = await create(`/api/v1/classes/${classId}/tracks`, {
      track: { title: 'Track', artist: 'Artist', durationMs: 60000 },
    });
    const id = await create(`/api/v1/class-tracks/${trackId}/moves`, {
      anchorMs: 0,
      nameOverride: 'Freeform',
    });
    const patch = (body: object) =>
      api(`/api/v1/class-track-moves/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
    const badEdit = await patch({ nameOverride: null });
    expect(badEdit.status).toBe(422);
    expect(await badEdit.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    const db = createDb(env);
    await db.update(classTrackMoves).set({ nameOverride: '' }).where(eq(classTrackMoves.id, id));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await patch({ intensity: 'easy' });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
      });
      expect(log.mock.calls).toEqual([['Unhandled error:', 'ResponseValidationError']]);
    } finally {
      log.mockRestore();
    }
    const repaired = await patch({ nameOverride: 'Repaired' });
    expect(repaired.status).toBe(200);
    expect(await repaired.json()).toMatchObject({ nameOverride: 'Repaired', intensity: null });
  });

  it('reads an existing non-URL profile image as absent and uses a neutral label for an unnamed publisher', async () => {
    const user = await signUpUser();
    const viewer = await signUpUser();
    const id = crypto.randomUUID();
    const db = createDb(env);
    await db
      .update(users)
      .set({ imageUrl: 'legacy-image', displayName: '' })
      .where(eq(users.id, user.userId));
    await db.insert(classes).values({
      id,
      title: 'Published',
      ownerUserId: user.userId,
      visibility: 'public',
      createdAt: 1,
      updatedAt: 1,
    });
    const api = authed(user.cookie);
    const read = await api('/api/v1/auth/me');
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ id: user.userId, imageUrl: null });
    const update = await api('/api/v1/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ displayName: '' }),
    });
    expect(update.status).toBe(200);
    expect(await update.json()).toMatchObject({ id: user.userId, imageUrl: null });
    const explore = await authed(viewer.cookie)('/api/v1/explore');
    expect(explore.status).toBe(200);
    expect(await explore.json()).toContainEqual(
      expect.objectContaining({ id, ownerName: 'Ritmo Studio instructor' }),
    );
  });
});
