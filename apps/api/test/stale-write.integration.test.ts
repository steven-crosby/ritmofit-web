import { STALE_WRITE_CODE } from '@ritmofit/shared';
import { expect, it, vi } from 'vitest';
import { authed, signUpUser } from './helpers.js';

type Snapshot = { id: string; updatedAt: number };

it.each(['class', 'cue'] as const)(
  'guards %s PATCHes in D1 while allowing unconditional writes in the same millisecond',
  async (kind) => {
    const api = authed((await signUpUser()).cookie);
    async function create(path: string, body: object): Promise<Snapshot> {
      const response = await api(path, { method: 'POST', body: JSON.stringify(body) });
      expect(response.status).toBe(201);
      return (await response.json()) as Snapshot;
    }
    const cls = await create('/api/v1/classes', { title: 'Original' });
    const field = kind === 'class' ? 'title' : 'text';
    let snapshot = cls;
    let path = `/api/v1/classes/${cls.id}`;
    let read = () => api(path).then((response) => response.json());
    if (kind === 'cue') {
      const track = await create('/api/v1/tracks', {
        title: 'Track',
        artist: 'Artist',
        durationMs: 180_000,
      });
      const placement = await create(`${path}/tracks`, { trackId: track.id });
      const collection = `/api/v1/class-tracks/${placement.id}/cues`;
      snapshot = await create(collection, { anchorMs: 1000, text: 'Original' });
      path = `/api/v1/cues/${snapshot.id}`;
      read = async () => ((await (await api(collection)).json()) as Snapshot[])[0];
    }

    const patch = (body: object) => api(path, { method: 'PATCH', body: JSON.stringify(body) });
    const frozen = Math.max(Date.now(), snapshot.updatedAt + 1);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(frozen);
    try {
      const attempts = await Promise.all(
        ['First', 'Second'].map((value, index) =>
          patch({
            [field]: value,
            expectedUpdatedAt: snapshot.updatedAt,
            ...(kind === 'cue' ? { anchorMs: 2000 + index } : { timelineMode: 'free' }),
          }),
        ),
      );
      expect(attempts.map(({ status }) => status).sort()).toEqual([200, 412]);
      const winner = attempts.find(({ status }) => status === 200)!;
      const loser = attempts.find(({ status }) => status === 412)!;
      const saved = (await winner.json()) as Snapshot;
      expect(saved.updatedAt).toBe(frozen);
      expect(await loser.json()).toMatchObject({ error: { code: STALE_WRITE_CODE } });
      expect(await read()).toMatchObject(saved);

      const legacy = await patch({ [field]: 'Unconditional' });
      expect(legacy.status).toBe(200);
      expect(await legacy.json()).toMatchObject({
        [field]: 'Unconditional',
        updatedAt: frozen + 1,
      });

      const parentBefore = await api(`/api/v1/classes/${cls.id}`).then((res) => res.json());
      const stale = await patch({
        [field]: 'Stale',
        expectedUpdatedAt: saved.updatedAt,
        ...(kind === 'cue' ? { anchorMs: 3000 } : { timelineMode: 'sequential' }),
      });
      expect(stale.status).toBe(412);
      expect(await stale.json()).toMatchObject({ error: { code: STALE_WRITE_CODE } });
      expect(await read()).toMatchObject({
        ...saved,
        [field]: 'Unconditional',
        updatedAt: frozen + 1,
      });
      expect(await api(`/api/v1/classes/${cls.id}`).then((res) => res.json())).toEqual(
        parentBefore,
      );

      if (kind === 'cue') {
        const outOfBounds = await patch({ anchorMs: 180_000, expectedUpdatedAt: frozen + 1 });
        expect(outOfBounds.status).toBe(422);
        expect(await read()).toMatchObject({ updatedAt: frozen + 1 });
      }

      const current = await patch({ [field]: 'Reconciled', expectedUpdatedAt: frozen + 1 });
      expect(current.status).toBe(200);
      expect(await current.json()).toMatchObject({
        [field]: 'Reconciled',
        updatedAt: frozen + 2,
      });
    } finally {
      clock.mockRestore();
    }
  },
);
