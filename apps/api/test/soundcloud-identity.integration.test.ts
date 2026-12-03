import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { TrackSearchResult } from '@ritmofit/shared';
import { trackProviderIds, tracks } from '../src/db/schema.js';
import worker from '../src/index.js';
import { createDb } from '../src/lib/db.js';
import { attachProviderId, importTrackFromCandidate } from '../src/lib/track-import.js';
import { makeMatchKey } from '../src/lib/same-song.js';
import { authed, signUpUser, verifyUserEmail, type TestUser } from './helpers.js';

function candidate(over: Partial<TrackSearchResult> = {}): TrackSearchResult {
  return {
    provider: 'soundcloud',
    providerTrackId: 'soundcloud:tracks:4242',
    providerUri: null,
    title: 'Levels',
    artist: 'Avicii',
    albumArtUrl: null,
    durationMs: 203_000,
    ...over,
  };
}

function postTrackRequest(user: TestUser, trackId: string, action: string, body: unknown) {
  return authed(user.cookie)(`/api/v1/tracks/${trackId}/${action}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Inject a real D1 write just before the automatic attach statement executes. */
function beforeAutomaticAttach(write: () => Promise<unknown>) {
  let injected = false;
  const database = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'prepare') {
        return (query: string) => {
          const statement = target.prepare(query);
          if (!query.startsWith('insert into "track_provider_ids"') || injected) return statement;
          return {
            bind: (...params: unknown[]) => ({
              raw: async () => {
                injected = true;
                await write();
                return statement.bind(...params).raw();
              },
            }),
          };
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return createDb({ ...env, DB: database });
}

async function resolveWithCatalog(
  user: TestUser,
  trackId: string,
  results: TrackSearchResult[],
  beforeResults?: () => Promise<unknown>,
  recording?: Pick<TrackSearchResult, 'title' | 'artist'>,
) {
  const catalog = results.map((result) => ({
    urn: result.providerTrackId,
    title: result.title,
    duration: result.durationMs,
    user: { username: result.artist },
  }));
  // Stub every outbound request while exercising the real adapter and mounted route.
  const fetchFixture = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input.toString());
    if (url.href === 'https://secure.soundcloud.com/oauth/token') {
      return Response.json({ access_token: 'fixture-token' });
    }
    if (url.origin === 'https://api.soundcloud.com' && url.pathname === '/tracks') {
      await beforeResults?.();
      return Response.json({ collection: catalog });
    }
    throw new Error(`Unexpected fixture request to ${url.origin}${url.pathname}`);
  });
  const ctx = createExecutionContext();
  try {
    const response = await worker.fetch(
      new Request(`https://test.ritmofit.studio/api/v1/tracks/${trackId}/resolve-provider`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: user.cookie },
        body: JSON.stringify({ providers: ['soundcloud'], recording }),
      }),
      {
        ...env,
        MOCK_PROVIDERS: undefined,
        SOUNDCLOUD_CLIENT_ID: 'fixture-app',
        SOUNDCLOUD_CLIENT_SECRET: 'fixture-secret',
      },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return response;
  } finally {
    fetchFixture.mockRestore();
  }
}

describe('SoundCloud provider identity migration (integration)', () => {
  let user: TestUser;

  beforeAll(async () => {
    user = await signUpUser();
    await verifyUserEmail(user.userId);
  });

  it('resolves a canonical URN to a legacy numeric ref without rewriting or duplicating rows', async () => {
    const db = createDb(env);
    const trackId = crypto.randomUUID();
    const providerId = crypto.randomUUID();
    const now = Date.now();

    await db.batch([
      db.insert(tracks).values({
        id: trackId,
        ownerUserId: user.userId,
        title: 'Baianá',
        artist: 'Bakermat',
        albumArtUrl: null,
        durationMs: 180_000,
        displayBpm: null,
        isrc: null,
        matchKey: makeMatchKey('Baianá', 'Bakermat'),
        createdAt: now,
        updatedAt: now,
      }),
      db.insert(trackProviderIds).values({
        id: providerId,
        trackId,
        ownerUserId: user.userId,
        provider: 'soundcloud',
        providerTrackId: '12345',
        providerUri: 'https://soundcloud.com/bakermat/baiana',
        createdAt: now,
        updatedAt: now,
      }),
    ]);

    const result = await importTrackFromCandidate(db, user.userId, {
      provider: 'soundcloud',
      providerTrackId: 'soundcloud:tracks:12345',
      providerUri: 'https://soundcloud.com/bakermat/baiana',
      title: 'Baianá',
      artist: 'Bakermat',
      albumArtUrl: null,
      durationMs: 180_000,
    });

    expect(result.created).toBe(false);
    expect(result.track.id).toBe(trackId);
    expect(result.track.providerIds).toHaveLength(1);
    expect(result.track.providerIds[0]).toMatchObject({
      id: providerId,
      providerTrackId: '12345',
    });

    const ownerTracks = await db
      .select({ id: tracks.id })
      .from(tracks)
      .where(eq(tracks.ownerUserId, user.userId))
      .all();
    const soundCloudRefs = await db
      .select({ providerTrackId: trackProviderIds.providerTrackId })
      .from(trackProviderIds)
      .where(
        and(
          eq(trackProviderIds.ownerUserId, user.userId),
          eq(trackProviderIds.provider, 'soundcloud'),
        ),
      )
      .all();

    expect(ownerTracks).toEqual([{ id: trackId }]);
    expect(soundCloudRefs).toEqual([{ providerTrackId: '12345' }]);
  });

  it('rejects overlaps with a legacy alias on another track through both attach routes', async () => {
    const db = createDb(env);
    const legacy = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ providerTrackId: '4242', title: 'Alias Song A' }),
    );
    const { track: other } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-levels' }),
    );
    const urn = candidate();
    const automatic = await resolveWithCatalog(user, other.id, [urn]);
    expect(automatic.status).toBe(409);
    const manual = await postTrackRequest(user, other.id, 'provider-ids', urn);
    expect(manual.status).toBe(409);

    const retry = await importTrackFromCandidate(db, user.userId, urn);
    expect(retry.track.id).toBe(legacy.track.id);
    const unchanged = await authed(user.cookie)(`/api/v1/tracks/${other.id}`);
    expect(await unchanged.json()).toMatchObject({ providerIds: [{ provider: 'spotify' }] });
  });

  it('rejects re-import when legacy and canonical spellings already belong to different tracks', async () => {
    const db = createDb(env);
    const legacy = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ providerTrackId: '4242', title: 'Levels (Instrumental)' }),
    );
    const { track: original } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-original' }),
    );
    await db.insert(trackProviderIds).values({
      id: crypto.randomUUID(),
      trackId: original.id,
      ownerUserId: user.userId,
      provider: 'soundcloud',
      providerTrackId: 'soundcloud:tracks:4242',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    for (const providerTrackId of ['4242', 'soundcloud:tracks:4242']) {
      await expect(
        importTrackFromCandidate(db, user.userId, candidate({ providerTrackId })),
      ).rejects.toMatchObject({ status: 409 });
    }
    const references = await db
      .select({ trackId: trackProviderIds.trackId, id: trackProviderIds.providerTrackId })
      .from(trackProviderIds)
      .where(eq(trackProviderIds.provider, 'soundcloud'))
      .orderBy(trackProviderIds.providerTrackId);
    expect(references).toEqual([
      { trackId: legacy.track.id, id: '4242' },
      { trackId: original.id, id: 'soundcloud:tracks:4242' },
    ]);
  });

  it.each([
    ['4242', 'soundcloud:tracks:4242'],
    ['soundcloud:tracks:4242', '4242'],
  ])('keeps the original %s row when %s is attached to the same track', async (stored, alias) => {
    const db = createDb(env);
    const ref = candidate({
      providerTrackId: stored,
      providerUri: 'https://soundcloud.com/original',
    });
    const { track } = await importTrackFromCandidate(db, user.userId, ref);
    const response = await postTrackRequest(
      user,
      track.id,
      'provider-ids',
      candidate({ providerTrackId: alias, providerUri: 'https://soundcloud.com/replacement' }),
    );
    expect(response.status).toBe(409);
    const exactDuplicate = await postTrackRequest(user, track.id, 'provider-ids', ref);
    expect(exactDuplicate.status).toBe(409);
    const guardedAlias = await postTrackRequest(user, track.id, 'provider-ids', {
      ...candidate({ providerTrackId: alias, providerUri: 'https://soundcloud.com/replacement' }),
      recording: { title: track.title, artist: track.artist, durationMs: track.durationMs },
    });
    expect(guardedAlias.status).toBe(201);
    expect(await guardedAlias.json()).toEqual(track.providerIds[0]);
    const again = await attachProviderId(
      db,
      user.userId,
      track,
      candidate({ providerTrackId: alias }),
    );
    expect(again?.providerIds).toEqual(track.providerIds);
  });

  it.each([{ title: 'Levels (Live)' }, { artist: 'Another Artist' }, { durationMs: 215_000 }])(
    'discards the resolution when recording metadata changes during the catalog request: %j',
    async (changes) => {
      const db = createDb(env);
      const { track } = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({ provider: 'spotify', providerTrackId: 'sp-levels' }),
      );
      const response = await resolveWithCatalog(user, track.id, [candidate()], () =>
        db.update(tracks).set(changes).where(eq(tracks.id, track.id)),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        resolved: false,
        candidates: [],
        recordingChanged: true,
      });
      const current = await authed(user.cookie)(`/api/v1/tracks/${track.id}`);
      expect(await current.json()).toMatchObject({ ...changes, providerIds: track.providerIds });
    },
  );

  it('does not start a catalog search for a recording that changed before lookup', async () => {
    const db = createDb(env);
    const { track } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-levels' }),
    );
    const { title, artist } = track;
    await db.update(tracks).set({ title: 'Levels (Karaoke)' }).where(eq(tracks.id, track.id));
    const searched = vi.fn(async () => {});
    const response = await resolveWithCatalog(
      user,
      track.id,
      [candidate({ title: 'Levels (Karaoke)' })],
      searched,
      { title, artist },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      resolved: false,
      candidates: [],
      recordingChanged: true,
    });
    expect(searched).not.toHaveBeenCalled();
    const current = await authed(user.cookie)(`/api/v1/tracks/${track.id}`);
    expect(await current.json()).toMatchObject({
      title: 'Levels (Karaoke)',
      providerIds: track.providerIds,
    });
  });

  it('discards ambiguous candidates if the recording changes while the catalog is loading', async () => {
    const db = createDb(env);
    const { track } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-levels' }),
    );
    const resolution = await resolveWithCatalog(
      user,
      track.id,
      [candidate(), candidate({ providerTrackId: 'soundcloud:tracks:4243' })],
      () => db.update(tracks).set({ title: 'Levels (Live)' }).where(eq(tracks.id, track.id)),
    );
    expect(resolution.status).toBe(200);
    expect(await resolution.json()).toEqual({
      resolved: false,
      candidates: [],
      recordingChanged: true,
    });
    const current = await authed(user.cookie)(`/api/v1/tracks/${track.id}`);
    expect(await current.json()).toMatchObject({ providerIds: track.providerIds });
  });

  it('keeps an ambiguous resolution read-only until one ref is explicitly confirmed', async () => {
    const db = createDb(env);
    const { track } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-levels' }),
    );
    const first = candidate();
    const second = candidate({ providerTrackId: 'soundcloud:tracks:4243' });
    const resolution = await resolveWithCatalog(user, track.id, [first, second]);
    expect(resolution.status).toBe(200);
    const { title, artist, durationMs } = track;
    const recording = { title, artist, durationMs };
    expect(await resolution.json()).toEqual({
      resolved: false,
      candidates: [first, second],
      recording,
    });
    const before = await authed(user.cookie)(`/api/v1/tracks/${track.id}`);
    expect(await before.json()).toEqual(track);

    const confirmed = await postTrackRequest(user, track.id, 'provider-ids', {
      ...second,
      recording,
    });
    expect(confirmed.status).toBe(201);
    const after = await authed(user.cookie)(`/api/v1/tracks/${track.id}`);
    expect(await after.json()).toMatchObject({
      providerIds: expect.arrayContaining([
        expect.objectContaining({
          providerTrackId: second.providerTrackId,
        }),
      ]),
    });
  });

  it.each([{ title: 'Levels (Live)' }, { artist: 'Another Artist' }, { durationMs: 203_000 }])(
    'rejects confirmation after the searched recording changes: %j',
    async (changes) => {
      const db = createDb(env);
      const { track } = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({ provider: 'spotify', providerTrackId: 'sp-levels', durationMs: null }),
      );
      const first = candidate();
      const second = candidate({ providerTrackId: 'soundcloud:tracks:4243' });
      const resolution = await resolveWithCatalog(user, track.id, [first, second]);
      expect(resolution.status).toBe(200);
      const { recording } = await resolution.json<{ recording: unknown }>();
      expect(recording).toEqual({ title: track.title, artist: track.artist, durationMs: null });

      await db.update(tracks).set(changes).where(eq(tracks.id, track.id));
      const stale = await postTrackRequest(user, track.id, 'provider-ids', {
        ...second,
        recording,
      });
      expect(stale.status).toBe(409);
      const current = await authed(user.cookie)(`/api/v1/tracks/${track.id}`);
      expect(await current.json()).toMatchObject({ ...changes, providerIds: track.providerIds });
    },
  );

  it('cannot split numeric and URN spellings across simultaneous attaches', async () => {
    const db = createDb(env);
    const { track: a } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-a', title: 'Track A' }),
    );
    const { track: b } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-b', title: 'Track B' }),
    );
    const responses = await Promise.all([
      postTrackRequest(user, a.id, 'provider-ids', candidate()),
      postTrackRequest(user, b.id, 'provider-ids', candidate({ providerTrackId: '4242' })),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
  });

  it('rolls back a new import if a concurrent attach registered the alternate spelling', async () => {
    const db = createDb(env);
    const { track } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-a', title: 'Track A' }),
    );
    const batch = db.batch.bind(db);
    vi.spyOn(db, 'batch').mockImplementationOnce(async (queries) => {
      await attachProviderId(db, user.userId, track, candidate({ providerTrackId: '4242' }));
      return batch(queries);
    });

    await expect(importTrackFromCandidate(db, user.userId, candidate())).rejects.toMatchObject({
      status: 409,
    });
    expect((await importTrackFromCandidate(db, user.userId, candidate())).track.id).toBe(track.id);
    const owned = await db
      .select({ id: tracks.id })
      .from(tracks)
      .where(eq(tracks.ownerUserId, user.userId));
    expect(owned).toEqual([{ id: track.id }]);
  });

  it.each([
    { winningId: 'soundcloud:tracks:4243', created: true },
    { winningId: '4242', created: false },
  ])(
    'handles a concurrent import with ID $winningId before automatic attachment',
    async ({ winningId, created }) => {
      const db = createDb(env);
      const { track } = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({ provider: 'spotify', providerTrackId: 'sp-levels' }),
      );
      const competingDb = beforeAutomaticAttach(async () => {
        const winner = await importTrackFromCandidate(
          db,
          user.userId,
          candidate({ providerTrackId: winningId }),
        );
        expect(winner.created).toBe(false);
        expect(winner.track.id).toBe(track.id);
      });
      const incoming = candidate();
      const result = await importTrackFromCandidate(competingDb, user.userId, incoming);
      expect(result.created).toBe(created);
      expect(result.track.providerIds.filter(({ provider }) => provider === 'soundcloud')).toEqual([
        expect.objectContaining({
          providerTrackId: created ? incoming.providerTrackId : winningId,
        }),
      ]);
      if (created) {
        expect(result.track.id).not.toBe(track.id);
        expect(result.track.providerIds).toHaveLength(1);
      } else {
        expect(result.track.id).toBe(track.id);
      }
      const refs = await db
        .select({
          trackId: trackProviderIds.trackId,
          providerTrackId: trackProviderIds.providerTrackId,
        })
        .from(trackProviderIds)
        .where(
          and(
            eq(trackProviderIds.ownerUserId, user.userId),
            eq(trackProviderIds.provider, 'soundcloud'),
          ),
        )
        .orderBy(trackProviderIds.providerTrackId);
      const winnerRef = { trackId: track.id, providerTrackId: winningId };
      expect(refs).toEqual(
        created
          ? [{ trackId: result.track.id, providerTrackId: incoming.providerTrackId }, winnerRef]
          : [winnerRef],
      );
    },
  );

  it.each([
    [
      'Levels (feat. Guest, Instrumental2024)',
      'Levels (feat. Guest [2011 Remaster])',
      'Avicii feat. Guest',
    ],
    ['Levels — feat. Guest /12-inch Mix', 'Levels (2011 Remaster.)'],
    ['Levels (feat. Guest カラオケ)', 'Levels [2011Remastered]'],
    ['Levels —2011 Remastered Club Mix', 'Levels —2011 Remastered'],
    ['Levels (feat. Guest クラブミックス)', 'Levels [Remastered2011]'],
    ['Levels (feat. Guest Extended Club 12-inch Mix)', 'Levels (feat. P!nk)', 'Avicii feat. P!nk'],
  ])(
    'imports %s separately and reuses the original for %s',
    async (variantTitle, creditTitle, creditArtist) => {
      const db = createDb(env);
      const { track } = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({ provider: 'spotify', providerTrackId: 'sp-original' }),
      );
      const variant = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({
          providerTrackId: 'sc-variant',
          title: variantTitle,
        }),
      );
      expect(variant.created).toBe(true);
      expect(variant.track.id).not.toBe(track.id);
      const cosmetic = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({
          providerTrackId: 'sc-remaster',
          title: creditTitle,
          artist: creditArtist ?? 'Avicii',
        }),
      );
      expect(cosmetic.created).toBe(false);
      expect(cosmetic.track.id).toBe(track.id);
    },
  );

  it('keeps an uncorroborated Mix separate and recognizes a featured artist from catalog metadata', async () => {
    const db = createDb(env);
    const original = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-original' }),
    );
    const variant = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ title: 'Levels — feat. Guest & Festival Mix', providerTrackId: 'sc-variant' }),
    );
    expect(variant.created).toBe(true);
    expect(variant.track.id).not.toBe(original.track.id);
    const credited = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({
        title: 'Levels — feat. Guest & Little Mix',
        artist: 'Avicii (feat. Guest & Little Mix)',
        providerTrackId: 'sc-credit',
      }),
    );
    expect(credited.created).toBe(false);
    expect(credited.track.id).toBe(original.track.id);
  });

  it.each([
    ['Levels (feat. Alice)', 'Avicii feat. Alice', 'Levels (feat. Bob)', 'Avicii feat. Bob'],
    ['Levels', 'Avicii', 'Levels (feat. RadioCut)', 'Avicii'],
    ['Levels', 'Avicii', 'Levels [feat. カラオケ]', 'Avicii'],
    ['Levels', 'Avicii', 'Levels (feat. RadioCut & Alice)', 'Avicii feat. Alice'],
    ['Levels', 'Earth, Wind & Fire', 'Levels feat. Fire', 'Earth, Wind & Fire'],
    [
      'Levels',
      'Avicii feat. Earth, Wind & Fire',
      'Levels feat. Fire',
      'Avicii feat. Earth, Wind & Fire',
    ],
    [
      'Levels',
      'Avicii (Club Mix [feat. RadioCut])',
      'Levels (feat. RadioCut)',
      'Avicii (Club Mix [feat. RadioCut])',
    ],
    [
      'Levels',
      'Avicii 【Club Mix (feat. RadioCut)】',
      'Levels (feat. RadioCut)',
      'Avicii 【Club Mix (feat. RadioCut)】',
    ],
    ['Levels', 'Avicii (Club Mix)', 'Levels', 'Avicii (Club Mix [feat. カラオケ])'],
    ['Levels', 'Avicii “Club Mix”', 'Levels', 'Avicii “Club Mix [feat. カラオケ]”'],
    ['Levels', 'Avicii — Karaoke', 'Levels', 'Avicii — Karaoke [feat. カラオケ]'],
    ['Levels', 'Avicii', 'Levels', 'Avicii (feat. Instrumental)'],
    [
      'Levels',
      'Avicii «Club Mix (feat. RadioCut)»',
      'Levels (feat. RadioCut)',
      'Avicii «Club Mix (feat. RadioCut)»',
    ],
    ['Levels (feat. カラオケ)', 'Avicii', 'Levels', 'Avicii'],
    ['Levels', 'Avicii', 'Levels (feat. Guest & FestivalMixHD)', 'Avicii'],
    ['Levels [Club Mix]', 'Avicii', 'Levels —feat. Club Mix', 'Avicii'],
    ['Levels', 'Avicii', 'Levels (feat. Guest & カラオケ)', 'Avicii'],
    ['Levels', 'Avicii', 'Levels (feat. Guest カラオケ)', 'Avicii'],
    ['Levels', 'Avicii', 'Levels (feat. Guest クラブミックス)', 'Avicii'],
  ])(
    'leaves %s untouched when resolving or importing %s from the other catalog',
    async (title, artist, otherTitle, otherArtist) => {
      const db = createDb(env);
      const { track } = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({ provider: 'spotify', providerTrackId: 'sp-original', title, artist }),
      );
      const other = candidate({ title: otherTitle, artist: otherArtist });
      const response = await resolveWithCatalog(user, track.id, [other]);
      expect(await response.json()).toMatchObject({ resolved: false, candidates: [other] });
      const before = await authed(user.cookie)(`/api/v1/tracks/${track.id}`);
      expect(await before.json()).toEqual(track);
      const imported = await importTrackFromCandidate(db, user.userId, other);
      expect(imported.created).toBe(true);
      expect(imported.track.id).not.toBe(track.id);
      const replay = await importTrackFromCandidate(db, user.userId, other);
      expect(replay.created).toBe(false);
      expect(replay.track.id).toBe(imported.track.id);
    },
  );

  it.each([
    ['Levels (feat. Lady Gaga)', 'Levels[ft. Lady Gaga] (2011 Remaster)', 'Avicii'],
    ['Levels (feat. Lady Gaga)', 'Levels (feat. Lady Gaga [2011 Remaster])', 'Avicii'],
    ['Levels (feat. Guest & Alice)', 'Levels [ft. Guest, Alice]', 'Avicii'],
    ['Levels (ft. Lady Gaga)', 'Levels - featuring Lady Gaga - 2011 Remastered', 'Avicii'],
    ['Levels (feat. カラオケ)', 'Levels [feat. カラオケ]', 'Avicii'],
    ['Levels', 'Levels [feat. 宇多田ヒカル]', 'Avicii feat. 宇多田ヒカル'],
  ])('reuses %s for the same recording %s credited to %s', async (title, otherTitle, artist) => {
    const db = createDb(env);
    const { track } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-original', title }),
    );
    const other = candidate({ title: otherTitle, artist });
    const response = await resolveWithCatalog(user, track.id, [other]);
    expect(await response.json()).toMatchObject({ resolved: true, track: { id: track.id } });
    const imported = await importTrackFromCandidate(db, user.userId, {
      ...other,
      provider: 'apple_music',
      providerTrackId: 'am-source',
    });
    expect(imported.created).toBe(false);
    expect(imported.track.id).toBe(track.id);
  });

  it.each([true, false])(
    'handles partial title credits with matching complete performer data=%s',
    async (agrees) => {
      const db = createDb(env);
      const artist = 'Avicii feat. Alice & Bob';
      const { track } = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({
          provider: 'spotify',
          providerTrackId: 'sp-original',
          title: 'Levels (feat. Alice)',
          artist,
        }),
      );
      const other = candidate({
        title: agrees ? 'Levels (feat. Alice & Bob)' : 'Levels (feat. Alice & Carol)',
        artist: agrees ? artist : 'Avicii feat. Alice & Carol',
      });
      const response = await resolveWithCatalog(user, track.id, [other]);
      expect(await response.json()).toMatchObject(
        agrees
          ? { resolved: true, track: { id: track.id } }
          : { resolved: false, candidates: [other] },
      );
      const imported = await importTrackFromCandidate(db, user.userId, {
        ...other,
        provider: 'apple_music',
        providerTrackId: 'am-source',
      });
      expect(imported.created).toBe(!agrees);
      if (agrees) expect(imported.track.id).toBe(track.id);
      else expect(imported.track.id).not.toBe(track.id);
    },
  );

  it('rechecks the actual recording on tracks with historical song keys', async () => {
    const db = createDb(env);
    const { track: legacyVariant } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-live', title: 'Levels (Live)' }),
    );
    const { track: legacyExact } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-jp', title: '東京 Love' }),
    );
    await db.batch([
      db
        .update(tracks)
        .set({ matchKey: 'levels\u0000avicii' })
        .where(eq(tracks.id, legacyVariant.id)),
      db.update(tracks).set({ matchKey: 'love\u0000avicii' }).where(eq(tracks.id, legacyExact.id)),
    ]);

    const plain = await importTrackFromCandidate(db, user.userId, candidate());
    expect(plain.created).toBe(true);
    const exact = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ providerTrackId: 'soundcloud:tracks:4243', title: '東京 Love (Remastered)' }),
    );
    expect(exact.created).toBe(false);
    expect(exact.track.id).toBe(legacyExact.id);
  });

  it.each([false, true])(
    'matches across historical song keys and prefers an exact recording when present (exact=%s)',
    async (hasExact) => {
      const db = createDb(env);
      const original = 'Dreams';
      const remaster = 'Dreams - 2004 Remastered';
      expect(makeMatchKey(original, 'Avicii')).not.toBe(makeMatchKey(remaster, 'Avicii'));
      const { track } = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({ provider: 'spotify', providerTrackId: 'sp-remaster', title: remaster }),
      );
      const other = await signUpUser();
      await importTrackFromCandidate(
        db,
        other.userId,
        candidate({ provider: 'spotify', providerTrackId: 'sp-original', title: original }),
      );
      let expectedTrackId = track.id;
      if (hasExact) {
        const exact = await importTrackFromCandidate(
          db,
          user.userId,
          candidate({ provider: 'spotify', providerTrackId: 'sp-original', title: original }),
        );
        expectedTrackId = exact.track.id;
      }
      const result = await importTrackFromCandidate(
        db,
        user.userId,
        candidate({ title: original }),
      );
      expect(result.created).toBe(false);
      expect(result.track.id).toBe(expectedTrackId);
    },
  );

  it('falls back to a fresh import if the matched recording was edited before the write', async () => {
    const db = createDb(env);
    const { track } = await importTrackFromCandidate(
      db,
      user.userId,
      candidate({ provider: 'spotify', providerTrackId: 'sp-levels' }),
    );
    const competingDb = beforeAutomaticAttach(() =>
      db.update(tracks).set({ durationMs: 220_000 }).where(eq(tracks.id, track.id)),
    );
    const result = await importTrackFromCandidate(competingDb, user.userId, candidate());
    expect(result.created).toBe(true);
    const previous = await authed(user.cookie)(`/api/v1/tracks/${track.id}`);
    expect(await previous.json()).toMatchObject({
      durationMs: 220_000,
      providerIds: track.providerIds,
    });
  });
});
