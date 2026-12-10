import { describe, it, expect } from 'vitest';
import type { Provider, TrackSearchResult } from '@ritmofit/shared';
import {
  resolveTrackProvider,
  MAX_CANDIDATES_PER_PROVIDER,
  type ProviderSearch,
} from './resolve-provider.js';
import type { MatchableTrack } from './same-song.js';

const track: MatchableTrack = {
  id: 'track-1',
  title: 'Levels',
  artist: 'Avicii',
  durationMs: 203_000,
  providers: ['spotify'],
};

function candidate(provider: Provider, over?: Partial<TrackSearchResult>): TrackSearchResult {
  return {
    provider,
    providerTrackId: `${provider}-id`,
    providerUri: null,
    title: 'Levels',
    artist: 'Avicii',
    albumArtUrl: null,
    durationMs: 203_000,
    ...over,
  };
}

/** A search that returns fixed results per provider. */
function searchFrom(byProvider: Partial<Record<Provider, TrackSearchResult[]>>): ProviderSearch {
  return (provider) => Promise.resolve(byProvider[provider] ?? []);
}

describe('resolveTrackProvider', () => {
  it('auto-attaches a strong same-song match', async () => {
    const outcome = await resolveTrackProvider(
      track,
      ['soundcloud', 'apple_music'],
      searchFrom({ soundcloud: [candidate('soundcloud')] }),
    );
    expect(outcome).toEqual({
      kind: 'match',
      provider: 'soundcloud',
      candidate: candidate('soundcloud'),
    });
  });

  it('returns candidates when nothing matches strongly (duration beyond tolerance)', async () => {
    const weak = candidate('soundcloud', { durationMs: 203_000 + 10_000 });
    const outcome = await resolveTrackProvider(
      track,
      ['soundcloud'],
      searchFrom({ soundcloud: [weak] }),
    );
    expect(outcome).toEqual({ kind: 'candidates', candidates: [weak] });
  });

  it.each([
    'Levels (feat. RadioCut)',
    'Levels [feat. カラオケ]',
    'Levels — feat. Guest & Festival Mix',
    'Levels (feat. Guest & FestivalMixHD)',
    'Levels (feat. Guest & カラオケ)',
    'Levels (feat. Guest カラオケ)',
    'Levels (feat. Guest クラブミックス)',
    'Levels (feat. Guest, 12 Inch)',
    'Levels (feat. Guest & Little Mix)',
    'Levels (Instrumental)',
    'Levels (Live)',
    'Levels [Karaoke]',
    'Levels - Club Mix',
    'Levels — feat. Guest /12-inch Mix',
    'Levels (feat. Guest Extended Club 12-inch Mix)',
    'Levels (feat. Guest/ 12-inch Mix)',
    'Levels - feat. Guest (Instrumental)',
    'Levels - feat. Guest (Club Mix)',
    'Levels (feat. Guest,ClubMixRadioEdit)',
    'Levels (feat. Guest, ExtendedClubMixRemastered)',
    'Levels (feat. Guest, VIPClubMix)',
    'Levels (feat. Guest, Instrumental2024)',
    'Levels (feat. Guest, InstrumentalOnly)',
    'Levels (feat. Guest, allnewtake)',
    'Levels (feat. Guest [Instrumental2024])',
  ])('prefers the exact recording over %s even when the variant ranks first', async (title) => {
    const variant = candidate('soundcloud', {
      providerTrackId: 'sc-variant',
      title,
      durationMs: 202_000,
    });
    const exact = candidate('soundcloud');
    expect(
      await resolveTrackProvider(track, ['soundcloud'], searchFrom({ soundcloud: [variant] })),
    ).toEqual({ kind: 'candidates', candidates: [variant] });
    expect(
      await resolveTrackProvider(
        track,
        ['soundcloud'],
        searchFrom({ soundcloud: [variant, exact] }),
      ),
    ).toEqual({ kind: 'match', provider: 'soundcloud', candidate: exact });
  });

  it.each([
    ['Levels (feat. P!nk)', 'Avicii feat. P!nk'],
    ['Levels (feat. Jay-Z)', 'Avicii feat. Jay-Z'],
    ['Levels [Remastered]', 'Avicii'],
    ['Levels (2011 Remaster.)', 'Avicii'],
    ['Levels [2011Remastered]', 'Avicii'],
    ['Levels —2011 Remastered', 'Avicii'],
    ['Levels [Remastered2011]', 'Avicii'],
  ])(
    'uses %s as a cosmetic match only when a literal recording is unavailable',
    async (title, artist) => {
      const credit = candidate('soundcloud', { title, artist, providerTrackId: 'sc-credit' });
      const exact = candidate('soundcloud');
      const other = candidate('soundcloud', { providerTrackId: 'sc-other' });
      const resolve = (rows: TrackSearchResult[]) =>
        resolveTrackProvider(track, ['soundcloud'], searchFrom({ soundcloud: rows }));
      expect(await resolve([credit])).toEqual({
        kind: 'match',
        provider: 'soundcloud',
        candidate: credit,
      });
      expect(await resolve([credit, exact])).toEqual({
        kind: 'match',
        provider: 'soundcloud',
        candidate: exact,
      });
      expect(await resolve([credit, exact, other])).toEqual({
        kind: 'candidates',
        candidates: [exact, other, credit],
      });
    },
  );

  it.each(['Little Mix', 'Festival Mix', 'Winter Edit', 'Festival Version'])(
    'resolves an ambiguous title credit for %s only if the artist metadata identifies that performer',
    async (name) => {
      const title = `Levels (feat. Guest & ${name})`;
      const result = candidate('soundcloud', { title });
      const confirmed = candidate('soundcloud', {
        title,
        artist: `Avicii (feat. Guest & ${name})`,
      });
      expect(
        await resolveTrackProvider(track, ['soundcloud'], searchFrom({ soundcloud: [result] })),
      ).toEqual({ kind: 'candidates', candidates: [result] });
      expect(
        await resolveTrackProvider(track, ['soundcloud'], searchFrom({ soundcloud: [confirmed] })),
      ).toEqual({ kind: 'match', provider: 'soundcloud', candidate: confirmed });
    },
  );

  it('uses separate performer metadata for an otherwise ambiguous single-word credit in a list', async () => {
    const title = 'Levels (feat. Jay-Z, Beyoncé) [2011 Remaster]';
    const plain = candidate('soundcloud', { title });
    const credited = candidate('soundcloud', { title, artist: 'Avicii feat. Jay-Z & Beyoncé' });
    const resolve = (row: TrackSearchResult) =>
      resolveTrackProvider(track, ['soundcloud'], searchFrom({ soundcloud: [row] }));
    expect(await resolve(plain)).toEqual({ kind: 'candidates', candidates: [plain] });
    expect(await resolve(credited)).toEqual({
      kind: 'match',
      provider: 'soundcloud',
      candidate: credited,
    });
  });

  it('requires confirmation for conflicting featured performers, even when the lead artist and duration agree', async () => {
    const original = { ...track, title: 'Levels (feat. Alice)', artist: 'Avicii feat. Alice' };
    const different = candidate('soundcloud', {
      title: 'Levels (feat. Bob)',
      artist: 'Avicii feat. Bob',
    });
    const same = candidate('soundcloud', {
      title: 'Levels [ft. Alice]',
      artist: 'Avicii feat. Alice',
      providerTrackId: 'other',
    });
    expect(
      await resolveTrackProvider(original, ['soundcloud'], searchFrom({ soundcloud: [different] })),
    ).toEqual({ kind: 'candidates', candidates: [different] });
    expect(
      await resolveTrackProvider(
        original,
        ['soundcloud'],
        searchFrom({ soundcloud: [different, same] }),
      ),
    ).toEqual({ kind: 'match', provider: 'soundcloud', candidate: same });
  });

  it('prefers the literal title when the compatible artist differs by an accent', async () => {
    const original = { ...track, artist: 'Beyoncé' };
    const remaster = candidate('soundcloud', {
      title: 'Levels [2011 Remaster]',
      artist: 'Beyoncé',
      providerTrackId: 'sc-remaster',
    });
    const literal = candidate('soundcloud', { artist: 'Beyonce' });
    const outcome = await resolveTrackProvider(
      original,
      ['soundcloud'],
      searchFrom({ soundcloud: [remaster, literal] }),
    );
    expect(outcome).toEqual({ kind: 'match', provider: 'soundcloud', candidate: literal });
  });

  it('requires confirmation when two distinct refs strongly match', async () => {
    const variant = candidate('soundcloud', { providerTrackId: 'sc-live', title: 'Levels (Live)' });
    const exact = candidate('soundcloud');
    const another = candidate('soundcloud', { providerTrackId: 'sc-another' });
    const apple = candidate('apple_music');
    const outcome = await resolveTrackProvider(
      track,
      ['soundcloud', 'apple_music'],
      searchFrom({ soundcloud: [variant, exact, another], apple_music: [apple] }),
    );
    expect(outcome).toEqual({ kind: 'candidates', candidates: [exact, another, variant, apple] });
  });

  it('counts numeric and URN SoundCloud aliases as one recording', async () => {
    const urn = candidate('soundcloud', { providerTrackId: 'soundcloud:tracks:42' });
    const legacy = candidate('soundcloud', { providerTrackId: '42' });
    const outcome = await resolveTrackProvider(
      track,
      ['soundcloud'],
      searchFrom({ soundcloud: [urn, legacy] }),
    );
    expect(outcome).toEqual({ kind: 'match', provider: 'soundcloud', candidate: urn });
  });

  it('withholds both spellings of a SoundCloud reference with conflicting catalog metadata', async () => {
    const urn = candidate('soundcloud', { providerTrackId: 'soundcloud:tracks:42' });
    const legacy = candidate('soundcloud', {
      providerTrackId: '42',
      title: 'Levels (Instrumental)',
    });
    const apple = candidate('apple_music');
    const outcome = await resolveTrackProvider(
      track,
      ['soundcloud', 'apple_music'],
      searchFrom({ soundcloud: [legacy, urn], apple_music: [apple] }),
    );
    expect(outcome).toEqual({ kind: 'candidates', candidates: [apple] });
  });

  it('keeps independent candidates when a weak alias group has conflicting metadata', async () => {
    const urn = candidate('soundcloud', {
      providerTrackId: 'soundcloud:tracks:42',
      title: 'Levels (Live)',
    });
    const legacy = candidate('soundcloud', {
      providerTrackId: '42',
      title: 'Levels (Instrumental)',
    });
    const independent = candidate('soundcloud', {
      providerTrackId: '43',
      title: 'Levels (Radio Edit)',
    });
    for (const results of [
      [urn, legacy, independent],
      [legacy, independent, urn],
    ]) {
      const outcome = await resolveTrackProvider(
        track,
        ['soundcloud'],
        searchFrom({ soundcloud: results }),
      );
      expect(outcome).toEqual({ kind: 'candidates', candidates: [independent] });
    }
  });

  it('never searches a provider the track already carries', async () => {
    const searched: Provider[] = [];
    const outcome = await resolveTrackProvider(track, ['spotify', 'soundcloud'], (provider) => {
      searched.push(provider);
      return Promise.resolve(provider === 'soundcloud' ? [candidate('soundcloud')] : []);
    });
    expect(searched).toEqual(['soundcloud']); // spotify (already carried) is skipped
    expect(outcome).toMatchObject({ kind: 'match', provider: 'soundcloud' });
  });

  it('tries providers in order and returns the first strong match', async () => {
    const outcome = await resolveTrackProvider(
      track,
      ['soundcloud', 'apple_music'],
      searchFrom({
        soundcloud: [candidate('soundcloud')],
        apple_music: [candidate('apple_music')],
      }),
    );
    expect(outcome).toMatchObject({ kind: 'match', provider: 'soundcloud' });
  });

  it('skips a provider whose search throws, without failing the whole resolve', async () => {
    const outcome = await resolveTrackProvider(track, ['soundcloud', 'apple_music'], (provider) =>
      provider === 'soundcloud'
        ? Promise.reject(new Error('unconfigured'))
        : Promise.resolve([candidate('apple_music')]),
    );
    expect(outcome).toMatchObject({ kind: 'match', provider: 'apple_music' });
  });

  it('ignores results whose provider does not match the searched provider', async () => {
    // A misbehaving adapter returns a spotify result for a soundcloud search.
    const outcome = await resolveTrackProvider(
      track,
      ['soundcloud'],
      searchFrom({ soundcloud: [candidate('spotify')] }),
    );
    expect(outcome).toEqual({ kind: 'candidates', candidates: [] });
  });

  it('caps candidates per provider', async () => {
    const many = Array.from({ length: MAX_CANDIDATES_PER_PROVIDER + 3 }, (_, i) =>
      candidate('soundcloud', { providerTrackId: `sc-${i}`, durationMs: 203_000 + 10_000 }),
    );
    const outcome = await resolveTrackProvider(
      track,
      ['soundcloud'],
      searchFrom({ soundcloud: many }),
    );
    expect(outcome.kind).toBe('candidates');
    if (outcome.kind === 'candidates') {
      expect(outcome.candidates).toHaveLength(MAX_CANDIDATES_PER_PROVIDER);
    }
  });
});
