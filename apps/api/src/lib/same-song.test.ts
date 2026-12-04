import { describe, it, expect } from 'vitest';
import {
  normalizeForMatch,
  findSameSongMatch,
  makeMatchKey,
  DURATION_TOLERANCE_MS,
  type MatchableTrack,
} from './same-song.js';

describe('makeMatchKey', () => {
  it('equals for cosmetically-different same songs', () => {
    expect(makeMatchKey('Levels (Radio Edit)', 'AVICII')).toBe(makeMatchKey('Levels', 'avicii'));
  });
  it('does not collide when the title/artist split differs', () => {
    // "a b" / "c" vs "a" / "b c" — would collide under a space separator.
    expect(makeMatchKey('a b', 'c')).not.toBe(makeMatchKey('a', 'b c'));
  });
  it('differs for different songs', () => {
    expect(makeMatchKey('Levels', 'Avicii')).not.toBe(makeMatchKey('Wake Me Up', 'Avicii'));
  });
});

describe('normalizeForMatch', () => {
  it('lowercases, strips punctuation, collapses whitespace', () => {
    expect(normalizeForMatch('  Hello,  World!! ')).toBe('hello world');
  });
  it('strips diacritics', () => {
    expect(normalizeForMatch('Béyoncé')).toBe('beyonce');
  });
  it('drops parenthetical and bracket noise', () => {
    expect(normalizeForMatch('Song (feat. Drake) [Remastered]')).toBe('song');
  });
  it.each([
    'Levels (Remastered) — featuring Guest',
    'Levels (feat.Guest)',
    'Levels (feat. P!nk)',
    'Levels (feat. Guest [2011 Remaster])',
    'Levels [feat. 宇多田ヒカル (ft. Guest [Remastered])]',
    'Levels (feat. U2 [2011 Remaster])',
    'Levels (feat. Clive)',
    'Levels (feat. Olive)',
    'Levels [2011 Remaster Version]',
    'Levels [2011Remastered]',
    'Levels —2011 Remastered',
    'Levels— 2011 Remastered',
    'Levels–2011 Remastered',
    'Levels -2011 Remastered',
    'Levels- 2011 Remastered',
    'Levels —2011 - Remastered',
    'Levels - feat. Guest —2011 Remastered',
    'Levels —2011 Remastered - feat. Guest',
    'Levels [Remastered2011]',
    'Levels [2011DigitalRemasteredVersion]',
    'Levels [DigitallyRemastered2011Version]',
    'Levels - DigitalRemasterVersion2011',
    'Levels [feat. M.I.A.]',

    'Levels (2011 Remaster.)',
    'Levels [Digitally Remastered!]',
    'Levels [2011 – Remaster…]',
    'Levels - Remastered Version 2011.',
    'Levels - feat.Guest - Digitally Remastered Version 2011',
  ])('drops safe featured credits and remasters from %s', (title) => {
    expect(normalizeForMatch(title)).toBe('levels');
  });
  it('drops only a standalone remaster annotation after a dash', () => {
    expect(normalizeForMatch('Dreams - 2004 Remaster')).toBe('dreams');
    expect(normalizeForMatch('A - B - 2004 Remaster')).toBe('a b');
    expect(normalizeForMatch('Dreams — 2004 Remastered')).toBe('dreams');
    expect(normalizeForMatch('Dreams - Live Remastered')).toBe('dreams live remastered');
  });
  it('equates feat. spellings', () => {
    expect(normalizeForMatch('A ft Drake')).toBe(normalizeForMatch('A featuring Drake'));
    expect(normalizeForMatch('曲 (feat. 宇多田ヒカル)')).toBe('曲');
  });
  it('keeps feat and ft inside words', () => {
    expect(normalizeForMatch('Left Behind')).toBe('left behind');
    expect(normalizeForMatch('Defeated')).toBe('defeated');
  });
  it('keeps the characters and marks that distinguish non-Latin names', () => {
    expect(normalizeForMatch('東京 Love')).toBe('東京 love');
    expect(normalizeForMatch('大阪 Love')).toBe('大阪 love');
    expect(normalizeForMatch('パリ')).toBe('パリ');
    expect(normalizeForMatch('हिन्दी')).toBe('हिन्दी');
  });
});

const track = (over: Partial<MatchableTrack> = {}): MatchableTrack => ({
  id: 't1',
  title: 'Levels',
  artist: 'Avicii',
  durationMs: 200000,
  providers: ['spotify'],
  ...over,
});

const candidate = (over: Partial<Parameters<typeof findSameSongMatch>[0]> = {}) => ({
  provider: 'soundcloud' as const,
  title: 'Levels',
  artist: 'Avicii',
  durationMs: 200000,
  ...over,
});

describe('findSameSongMatch', () => {
  it('matches the same song from a different provider', () => {
    expect(findSameSongMatch(candidate(), [track()])).toBe('t1');
  });

  it('matches across cosmetic title/artist differences', () => {
    const t = track({ title: 'Levels (Remastered)', artist: 'AVICII' });
    expect(findSameSongMatch(candidate(), [t])).toBe('t1');
  });

  it('never merges into a track that already has the candidate provider', () => {
    const t = track({ providers: ['spotify', 'soundcloud'] });
    expect(findSameSongMatch(candidate(), [t])).toBeNull();
  });

  it('rejects a duration mismatch beyond tolerance', () => {
    const t = track({ durationMs: 200000 });
    const c = candidate({ durationMs: 200000 + DURATION_TOLERANCE_MS + 1 });
    expect(findSameSongMatch(c, [t])).toBeNull();
  });

  it('accepts a duration within tolerance', () => {
    const t = track({ durationMs: 200000 });
    const c = candidate({ durationMs: 200000 + DURATION_TOLERANCE_MS });
    expect(findSameSongMatch(c, [t])).toBe('t1');
  });

  it('does NOT merge when either duration is unknown (too weak a signal)', () => {
    expect(
      findSameSongMatch(candidate({ durationMs: null }), [track({ durationMs: 200000 })]),
    ).toBeNull();
    expect(
      findSameSongMatch(candidate({ durationMs: 200000 }), [track({ durationMs: null })]),
    ).toBeNull();
    expect(
      findSameSongMatch(candidate({ durationMs: null }), [track({ durationMs: null })]),
    ).toBeNull();
  });

  it('does not match a different song', () => {
    const t = track({ title: 'Wake Me Up' });
    expect(findSameSongMatch(candidate(), [t])).toBeNull();
  });

  it.each([
    'Featuring You',
    'Featuring You (2011 Remaster)',
    '— Featuring You',
    '(Featuring You) (2011 Remaster)',
  ])('preserves a literal title beginning with a feature word in %s', (title) => {
    expect(findSameSongMatch(candidate({ title }), [track({ title: 'Featuring You' })])).toBe('t1');
    expect(findSameSongMatch(candidate({ title }), [track({ title: 'You' })])).toBeNull();
  });

  it('preserves a literal artist name beginning with a feature word', () => {
    const artist = 'Featuring You';
    expect(findSameSongMatch(candidate({ artist }), [track({ artist })])).toBe('t1');
  });

  it('prefers an exact title that consists of a recording label', () => {
    const title = '(Remastered)';
    expect(findSameSongMatch(candidate({ title }), [track({ title })])).toBe('t1');
  });

  it('returns null when title or artist normalizes to empty', () => {
    expect(findSameSongMatch(candidate({ title: '(((' }), [track()])).toBeNull();
  });

  it('prefers unchanged recording text while keeping ties within the best tier ambiguous', () => {
    const credited = track({ id: 'credit', title: 'Levels (feat. P!nk)' });
    const exact = track({ id: 'exact', title: 'LEVELS' });
    expect(findSameSongMatch(candidate(), [credited, exact])).toBe(exact.id);
    expect(findSameSongMatch(candidate(), [credited, exact, { ...exact, id: 'other' }])).toBeNull();
    expect(findSameSongMatch(candidate(), [credited, { ...credited, id: 'other' }])).toBeNull();
  });

  it.each(['Little Mix', 'Festival Mix', 'First Edit', 'Another Version'])(
    'requires an independently credited performer for %s',
    (name) => {
      const title = `Levels (feat. Guest & ${name})`;
      expect(findSameSongMatch(candidate({ title }), [track()])).toBeNull();
      expect(
        findSameSongMatch(candidate({ title, artist: `Avicii (feat. Guest & ${name})` }), [
          track(),
        ]),
      ).toBe('t1');
      expect(findSameSongMatch(candidate({ title }), [track({ title })])).toBe('t1');
      const similarArtist = `Avicii & ${name} Orchestra`;
      expect(
        findSameSongMatch(candidate({ title, artist: similarArtist }), [
          track({ artist: similarArtist }),
        ]),
      ).toBeNull();
      const metadataVersion = `Avicii (${name})`;
      expect(
        findSameSongMatch(candidate({ title, artist: metadataVersion }), [
          track({ artist: metadataVersion }),
        ]),
      ).toBeNull();
    },
  );

  it('does not equate an uncorroborated credit with a recording label after punctuation folding', () => {
    expect(
      findSameSongMatch(candidate({ title: 'Levels (feat. Festival Mix)' }), [
        track({ title: 'Levels [Festival Mix]' }),
      ]),
    ).toBeNull();
  });

  it.each(['Beyoncé', 'Beyonce', 'BEYONCÉ', 'Adele', '宇多田'])(
    'requires the same performer evidence for an unintroduced one-word suffix %s',
    (name) => {
      const title = `Levels (feat. Jay-Z, ${name}) [2011 Remaster]`;
      expect(findSameSongMatch(candidate({ title }), [track()])).toBeNull();
      expect(
        findSameSongMatch(candidate({ title, artist: `Avicii feat. Jay-Z & ${name}` }), [track()]),
      ).toBe('t1');
    },
  );

  it.each([
    ['Levels (feat. Alice)', 'Avicii feat. Alice', 'Levels (feat. Bob)', 'Avicii feat. Bob'],
    ['Levels (feat. Alice)', 'Avicii', 'Levels ft. Bob', 'Avicii'],
    ['Levels', 'Avicii feat. Alice', 'Levels', 'Avicii ft. Bob'],
    ['Levels (feat. Alice)', 'Avicii', 'Levels', 'Avicii feat. Bob'],
    ['Levels [feat. Alice]', 'Avicii feat. Bob', 'Levels [feat. Bob]', 'Avicii feat. Alice'],
    ['Levels (feat. Alice)', 'Avicii ft. Alice', 'Levels (feat. Alice)', 'Avicii ft. Alice & Bob'],
  ])(
    'keeps incompatible credits for %s by %s and %s by %s separate',
    (title, artist, incomingTitle, incomingArtist) => {
      expect(
        findSameSongMatch(candidate({ title: incomingTitle, artist: incomingArtist }), [
          track({ title, artist }),
        ]),
      ).toBeNull();
    },
  );

  it.each(['RadioCut', 'カラオケ', 'Guest', 'P!nk'])(
    'requires artist metadata before dropping the single credit %s from a title',
    (name) => {
      const title = `Levels (feat. ${name})`;
      expect(findSameSongMatch(candidate({ title }), [track()])).toBeNull();
      expect(findSameSongMatch(candidate(), [track({ title })])).toBeNull();
      expect(
        findSameSongMatch(candidate({ title, artist: `Avicii feat. ${name} Orchestra` }), [
          track(),
        ]),
      ).toBeNull();
      expect(findSameSongMatch(candidate({ title, artist: `Avicii ft. ${name}` }), [track()])).toBe(
        't1',
      );
    },
  );

  it.each(['RadioCut', 'カラオケ', 'Lady Gaga'])(
    'keeps an equivalent bracketed credit for %s even without separate artist metadata',
    (name) => {
      expect(
        findSameSongMatch(candidate({ title: `Levels [ft. ${name}]` }), [
          track({ title: `Levels (feat. ${name})` }),
        ]),
      ).toBe('t1');
    },
  );

  it.each([
    ['Levels (feat. RadioCut & Alice)', 'Avicii feat. Alice', 'Avicii'],
    ['Levels [ft. カラオケ, Alice]', 'Avicii feat. Alice', 'Avicii'],
    ['Levels feat. Fire', 'Earth, Wind & Fire', 'Earth, Wind & Fire'],
    ['Levels feat. Fire', 'Avicii feat. Earth, Wind & Fire', 'Avicii feat. Earth, Wind & Fire'],
    [
      'Levels (feat. RadioCut)',
      'Avicii (Club Mix [feat. RadioCut])',
      'Avicii (Club Mix [feat. RadioCut])',
    ],
  ])(
    'requires independent artist evidence for every omitted credit in %s',
    (title, artist, originalArtist) => {
      expect(
        findSameSongMatch(candidate({ title, artist }), [track({ artist: originalArtist })]),
      ).toBeNull();
      expect(
        findSameSongMatch(candidate({ artist: originalArtist }), [track({ title, artist })]),
      ).toBeNull();
    },
  );

  it.each([
    'Levels [ft. Lady Gaga] (2011 Remaster)',
    'Levels[ft. Lady Gaga] (2011 Remaster)',
    'Levels (feat. Lady Gaga [2011 Remaster])',
    'Levels featuring Lady Gaga',
    'Levels - featuring Lady Gaga - 2011 Remastered',
    'Levels （feat. Lady Gaga）',
  ])('retains a credit when the other title spells it as %s', (title) => {
    expect(
      findSameSongMatch(candidate({ title }), [track({ title: 'Levels (feat. Lady Gaga)' })]),
    ).toBe('t1');
  });

  it('preserves literal leading words when retaining a later credit', () => {
    const title = '(Featuring You) (feat. Lady Gaga)';
    expect(
      findSameSongMatch(candidate({ title }), [track({ title: '(Ft. You) (feat. Lady Gaga)' })]),
    ).toBeNull();
  });

  it('preserves all names in an equivalent credit with different joiners', () => {
    expect(
      findSameSongMatch(candidate({ title: 'Levels [ft. Guest, Alice]' }), [
        track({ title: 'Levels (feat. Guest & Alice)' }),
      ]),
    ).toBe('t1');
  });

  it.each(['(Club Mix [feat. カラオケ])', '【Club Mix (feat. カラオケ)】'])(
    'does not erase a nested variant from artist metadata %s',
    (variant) => {
      const artist = `Avicii ${variant}`;
      expect(
        findSameSongMatch(candidate({ artist }), [track({ artist: 'Avicii (Club Mix)' })]),
      ).toBeNull();
      expect(
        findSameSongMatch(candidate({ title: 'Levels (feat. カラオケ)', artist }), [
          track({ artist }),
        ]),
      ).toBeNull();
    },
  );

  it.each([
    ['“', '”'],
    ['‘', '’'],
    ['"', '"'],
    ["'", "'"],
    ['«', '»'],
    ['‹', '›'],
    ['»', '«'],
    ['›', '‹'],
    ['`', '`'],
    ['＂', '＂'],
    ['＇', '＇'],
  ])('preserves a variant with nested feature text inside %s and %s', (open, close) => {
    const artist = `Avicii ${open}Club Mix [feat. カラオケ]${close}`;
    expect(
      findSameSongMatch(candidate({ artist }), [
        track({ artist: `Avicii ${open}Club Mix${close}` }),
      ]),
    ).toBeNull();
    expect(
      findSameSongMatch(candidate({ title: 'Levels (feat. カラオケ)', artist }), [
        track({ artist }),
      ]),
    ).toBeNull();
  });

  it.each([
    '— Karaoke',
    ': Instrumental',
    ' - Club Mix',
    '-Club Mix',
    '- Karaoke',
    '— カラオケ',
    '‑Club Mix',
    '−Club Mix',
    '— Karaoke —',
    '— Karaoke •',
    '-Club Mix:',
    '-Club Mix - 2011 Remaster',
  ])('retains feature wording inside a recording tail introduced by %s', (version) => {
    const artist = `Avicii ${version}`;
    const variant = `${artist} [feat. カラオケ]`;
    expect(findSameSongMatch(candidate({ artist: variant }), [track({ artist })])).toBeNull();
    expect(
      findSameSongMatch(candidate({ title: 'Levels (feat. カラオケ)', artist: variant }), [
        track({ artist: variant }),
      ]),
    ).toBeNull();
  });

  it('accepts a corroborated performer after a subtitle separator', () => {
    expect(
      findSameSongMatch(
        candidate({ title: 'Overture: Finale (feat. Guest)', artist: 'Avicii (feat. Guest)' }),
        [track({ title: 'Overture: Finale' })],
      ),
    ).toBe('t1');
  });

  it.each(['•', '·', '∙', '⋅'])(
    'does not use a credit with a %s variant as artist evidence',
    (separator) => {
      const performer = `Guest ${separator} Instrumental`;
      const title = `Levels (feat. ${performer})`;
      expect(
        findSameSongMatch(candidate({ title, artist: `Avicii (feat. ${performer})` }), [track()]),
      ).toBeNull();
    },
  );

  it.each(["D'Angelo", 'Sinead O’Connor', "'N Sync"])(
    'treats apostrophes in %s as part of the billed performer name',
    (name) => {
      expect(
        findSameSongMatch(
          candidate({ title: `Levels (feat. ${name})`, artist: `Avicii feat. ${name}` }),
          [track()],
        ),
      ).toBe('t1');
    },
  );

  it.each(['Instrumental', 'RadioCut'])(
    'does not accept a feature label %s as its own evidence in the artist field',
    (label) => {
      const artist = `Avicii (feat. ${label})`;
      expect(findSameSongMatch(candidate({ artist }), [track()])).toBeNull();
      expect(findSameSongMatch(candidate(), [track({ artist })])).toBeNull();
    },
  );

  it('matches full artist billing across feature and comma spelling without treating fragments as complete credits', () => {
    expect(
      findSameSongMatch(candidate({ artist: 'Avicii feat. Aloe Blacc' }), [
        track({ artist: 'Avicii, Aloe Blacc' }),
      ]),
    ).toBe('t1');
    expect(
      findSameSongMatch(
        candidate({ title: 'Levels (feat. Fire)', artist: 'Avicii, Earth, Wind & Fire' }),
        [track({ artist: 'Avicii feat. Earth, Wind & Fire' })],
      ),
    ).toBeNull();
  });

  it('ranks a literal title above a remaster after artist accent folding', () => {
    expect(
      findSameSongMatch(candidate({ artist: 'Beyonce' }), [
        track({ id: 'remaster', title: 'Levels [2011 Remaster]', artist: 'Beyoncé' }),
        track({ id: 'original', artist: 'Beyoncé' }),
      ]),
    ).toBe('original');
  });

  it('requires support for each standalone credit before dropping stacked credits', () => {
    const title = 'Levels (feat. Guest) [feat. RadioCut]';
    expect(
      findSameSongMatch(candidate({ title, artist: 'Avicii feat. Guest' }), [track()]),
    ).toBeNull();
    expect(
      findSameSongMatch(candidate({ title, artist: 'Avicii feat. Guest & RadioCut' }), [track()]),
    ).toBe('t1');
  });

  it('matches equivalent performer sets across field placement, case, and featured-credit spelling', () => {
    expect(
      findSameSongMatch(candidate({ title: 'Levels [ft. ALICE]', artist: 'Avicii' }), [
        track({ title: 'Levels', artist: 'Avicii (feat. Alice)' }),
      ]),
    ).toBe('t1');
  });

  it.each(['&', '+', ','])('keeps supplementary opaque clauses separate with %s', (sep) => {
    const title = `Levels (feat. Guest ${sep} FestivalMixHD)`;
    expect(findSameSongMatch(candidate({ title }), [track()])).toBeNull();
    expect(
      findSameSongMatch(candidate({ title, artist: 'Avicii (feat. Guest & FestivalMixHD)' }), [
        track(),
      ]),
    ).toBe('t1');
  });

  it.each([
    'Levels —feat. Festival Mix',
    'Levels—feat. Festival Mix',
    'Levels— feat. Festival Mix',
    'Levels feat. Festival Mix',
  ])('keeps an unresolved credit marker in %s distinct from a version annotation', (title) => {
    expect(
      findSameSongMatch(candidate({ title }), [track({ title: 'Levels (Festival Mix)' })]),
    ).toBeNull();
  });

  it.each([
    ['Levels (feat. Guest, Another Guest) [2004 Remaster]', 'Guest & Another Guest'],
    ['Levels [ft. Guest & Another Guest] (Remastered)', 'Guest & Another Guest'],
    ['Levels (feat. Mixwell & The Editors)', 'Mixwell & The Editors'],
    ['Levels [ft. Mixwell,The Editors]', 'Mixwell & The Editors'],
    ['Levels (featuring M.I.A. + DJ Stereohead)', 'M.I.A. & DJ Stereohead'],
    ['Levels (feat. Guest, Jay-Z)', 'Guest & Jay-Z'],
    ['Levels (feat. Guest, P!nk)', 'Guest & P!nk'],
    ['Levels (feat. will.i.am & P!nk)', 'will.i.am & P!nk'],
    ['Levels (feat. Guest, ft. P!nk)', 'Guest & P!nk'],
    ['Levels [feat. T-Pain & AC/DC (2011 Remaster.)]', 'T-Pain & AC/DC'],
    ['Levels (feat. Clive & Olive)', 'Clive & Olive'],
  ])('corroborates the additional performers in %s through the artist field', (title, names) => {
    expect(findSameSongMatch(candidate({ title }), [track()])).toBeNull();
    expect(
      findSameSongMatch(candidate({ title, artist: `Avicii (feat. ${names})` }), [track()]),
    ).toBe('t1');
  });

  it('keeps unresolved artist metadata literal independently of a matching song title', () => {
    expect(
      findSameSongMatch(candidate({ artist: 'DJ —feat. Festival Mix' }), [
        track({ artist: 'DJ feat. / Festival Mix' }),
      ]),
    ).toBeNull();
  });

  it.each([
    'A$AP Rocky',
    'AC/DC',
    'Edith Piaf',
    '李 小龍',
    'Guest カラオケ',
    'Guest クラブミックス',
    'Guest-カラオケ',
    'Guest_カラオケ',
    'Guest/カラオケ',
    'Guest!カラオケ',
  ])('requires separate metadata to treat %s as one featured performer', (name) => {
    const title = `Levels (feat. ${name})`;
    expect(findSameSongMatch(candidate({ title }), [track()])).toBeNull();
    expect(findSameSongMatch(candidate(), [track({ title })])).toBeNull();
    expect(findSameSongMatch(candidate({ title, artist: `Avicii feat. ${name}` }), [track()])).toBe(
      't1',
    );
  });

  it.each([
    ['Alice', 'Alice & Bob', 'Alice & Bob', 'Alice & Bob', true],
    ['Bob', 'Alice', 'Alice & Bob', 'Alice & Bob', false],
    ['Simon', 'Garfunkel', 'Simon & Garfunkel', 'Simon & Garfunkel', false],
    ['Alice & Bob', 'Alice', 'Alice & Bob', 'Bob & Alice', true],
    ['Alice', 'Alice', 'Alice & Bob', 'Alice & Carol', false],
    ['Charlie', 'Alice & Bob', 'Alice & Bob', 'Alice & Bob', false],
  ] as const)(
    'compares title credit %s with %s using catalog artist lists %s and %s',
    (left, right, firstArtists, secondArtists, expected) => {
      const existing = track({
        title: `Levels (feat. ${left})`,
        artist: `Avicii feat. ${firstArtists}`,
      });
      const incoming = candidate({
        title: `Levels (feat. ${right})`,
        artist: `Avicii feat. ${secondArtists}`,
      });
      expect(findSameSongMatch(incoming, [existing])).toBe(expected ? 't1' : null);
    },
  );

  it('avoids picking a library track when several are equally strong', () => {
    const a = track({ id: 'a' });
    const b = track({ id: 'b' });
    expect(findSameSongMatch(candidate(), [a, b])).toBeNull();
  });

  it.each([
    'Levels (feat. Little Mix)',
    'Levels (feat. Guest & Little Mix)',
    'Levels (feat. Guest, ft. Little Mix)',
    'Levels — feat. Guest & Festival Mix',
    'Levels — feat. Guest & Festival Edit',
    'Levels — feat. Guest & Festival Version',
    'Levels (feat. Guest, 12 Inch)',
    'Levels (feat. Guest 12 Inch)',
    'Levels (feat. Guest, 12Inch)',
    'Levels (feat. Guest 12Inch)',
    "Levels (feat. Guest 7'')",
    'Levels (Instrumental)',
    'Levels (Live)',
    'Levels (Acoustic)',
    'Levels [Karaoke Version]',
    'Levels - Acoustic Version',
    'Levels - Live Edit',
    'Levels - Club Mix',
    'Levels — feat. Guest /12-inch Mix',
    'Levels (feat. Guest/ 12-inch Mix)',
    'Levels [feat. Guest/12-inch Mix]',
    'Levels (feat. Guest /12-inch! Mix)',
    'Levels (feat. Guest -12-inch Mix)',
    'Levels (feat. Guest- 12-inch Mix)',
    'Levels (feat. Guest-12-inch Mix)',
    'Levels (feat. Guest 12 inch Mix)',
    'Levels (feat. Guest Extended Club 12-inch Mix)',
    'Levels (feat. Guest & Extended Club 12-inch Mix)',
    'Levels (feat. Guest, Extended-Only)',
    'Levels (feat. Guest, Radio-Cut)',
    'Levels (feat. Guest; 12-inch Mix)',
    'Levels - 2011 Remaster! Club Mix',
    'Levels [2011RemasteredInstrumental]',
    'Levels —2011 Remastered Club Mix',
    'Levels— Festival Mix',
    'Levels— Remastered20112012',
    'Levels-Remastered',
    'Levels [2011RemasteredVersion2012]',
    'Levels [Remastered20112012]',
    'Levels [11Remaster]',
    'Levels [Remast2011ered]',

    'Levels - feat. Guest (Instrumental)',
    'Levels - feat. Guest (Club Mix)',
    'Levels (feat. Guest / Club Mix)',
    'Levels (feat. Guest, A Cappella)',
    'Levels [ft. Guest; A-Capella]',
    'Levels (featuring Guest: Acappella)',
    'Levels — feat. Guest | A.Cappella',
    'Levels (feat. Guest, Club_Mix)',
    'Levels (feat. Guest, ClubMix)',
    'Levels (feat. Guest,ClubMix)',
    'Levels (feat. Guest+ClubMix)',
    'Levels [ft. Guest:ClubMix]',
    'Levels [ft. Guest—ClubMix]',
    'Levels [ft. Guest,R.a.d.i.o.E.d.i.t]',
    'Levels (feat. Guest, ExtendedClubMix)',
    'Levels (feat. Guest, LiveVersion)',
    'Levels (feat. Guest,ClubMixRadioEdit)',
    'Levels (feat. Guest, ExtendedClubMixRemastered)',
    'Levels (feat. Guest, VIPClubMix)',
    'Levels (feat. Guest, Instrumental2024)',
    'Levels (feat. Guest, InstrumentalOnly)',
    'Levels (feat. Guest, InstrumentalHD)',
    'Levels (feat. Guest & LiveAtWembley)',
    'Levels (feat. Guest + LiveAtWembley)',
    'Levels (feat. Guest, instrumentalonly)',
    'Levels (feat. Guest, i.n.s.t.r.u.m.e.n.t.a.l.Only)',
    'Levels (feat. Guest + BonusInstrumentalOnly)',
    'Levels (feat. Guest, MysteryCut)',
    'Levels (feat. Guest, DJ Test Mix)',
    'Levels (feat. Guest+DJSoloMix)',
    'Levels (feat. Guest, 2024karaoke)',
    'Levels (feat. Guest, 2Acoustic5)',
    'Levels (feat. Guest [Instrumental2024])',
    'Levels (feat. Guest (ft. Other [Live]))',
    'Levels [Instrumental (feat. Guest [Remastered])]',
    'Levels (feat. Guest, 2021ClubMixDemo)',
    'Levels (feat. Guest, extendedclubmix2021)',
    'Levels (feat. Guest, Radio.Edit.Clean)',
    'Levels [ft. Guest, vipclubmix] - 2011 Remaster Version',
    'Levels (feat. Guest, AcousticMix)',
    'Levels (feat. Guest, InstrumentalVersion)',
    'Levels [ft. Guest + RadioEdit]',
    'Levels [ft. Guest+Radio_Edit]',
    'Levels - featuring Guest—Club–Mix',
    'Levels (feat. 宇多田ヒカルLive)',
    'Levels (Radio Edit)',
  ])('distinguishes %s from the original recording', (title) => {
    expect(normalizeForMatch(title)).not.toBe(normalizeForMatch('Levels'));
    expect(findSameSongMatch(candidate({ title }), [track()])).toBeNull();
  });

  it('does not merge mixed-script titles with the same Latin words', () => {
    expect(
      findSameSongMatch(candidate({ title: '大阪 Love' }), [track({ title: '東京 Love' })]),
    ).toBeNull();
  });
});
