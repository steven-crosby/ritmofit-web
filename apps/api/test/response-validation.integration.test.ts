import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { classes, tracks, users } from '../src/db/schema.js';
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

  it('reads an existing non-URL profile image as absent and uses a neutral label for an unnamed publisher', async () => {
    const user = await signUpUser();
    const viewer = await signUpUser();
    const id = crypto.randomUUID();
    const db = createDb(env);
    await db
      .update(users)
      .set({ imageUrl: 'legacy-image', displayName: '' })
      .where(eq(users.id, user.userId));
    await db
      .insert(classes)
      .values({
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
