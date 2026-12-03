/**
 * Same-song matching (M2 slice 5) — provider-ID resolution.
 *
 * The provider-agnostic track model (`tracks` + many `track_provider_ids`) exists
 * so ONE song can hand off to whichever provider app the instructor opens live.
 * That only works if importing the same song from a second provider attaches its
 * ID to the *existing* track instead of forging a duplicate. The exact
 * `(provider, providerTrackId)` ref is handled by the DB unique constraint; this
 * module owns the fuzzy case — "is the SoundCloud result I'm importing the same
 * song as a Spotify track already in my library?" — by normalized title+artist and
 * a duration tolerance.
 *
 * Pure and conservative: a wrong merge is worse than a duplicate (it silently
 * rewrites a user's library), so we only match on a strong signal and never merge
 * into a track that already carries the candidate's provider.
 */
import type { Provider } from '@ritmofit/shared';

/** A library track reduced to what matching needs. */
export interface MatchableTrack {
  id: string;
  title: string;
  artist: string;
  durationMs: number | null;
  /** Providers already attached to this track. */
  providers: Provider[];
}

/** The candidate being imported. */
export interface MatchCandidate {
  provider: Provider;
  title: string;
  artist: string;
  durationMs: number | null;
}

/** Durations within this gap count as the same recording (encodes/edits drift a little). */
export const DURATION_TOLERANCE_MS = 4000;

const MATCH_PUNCTUATION = /[^\p{L}\p{M}\p{N}]+/gu;
const REMASTER_ANNOTATION =
  /^(?:\d{4}\s+)?(?:digital(?:ly)?\s+)?remaster(?:ed)?(?:\s+version)?(?:\s+\d{4})?$/;
const FEATURE_PREFIX = /^(?:featuring|feat|ft)(?:\.\s*|\s+)/u;
// These terms describe the recording even when a provider joins a year or other
// text to the word. A name that also describes a recording needs separate
// artist metadata before it can be treated as a cosmetic credit.
const RECORDING_TERM =
  /instrumental|karaoke|acoustic|a ?capp?ella|remaster|remix|bootleg|\b(?:live|mono|stereo|demo|cover|session|rework|reprise|edit|version|cut|extended|dub)\b|sped ?up|slowed(?: ?down| ?reverb)?/;
const MIX_LABEL =
  /(?:album|club|dance|dub|extended|original|radio|studio|vip|vocal)(?:edit|mix|version)|(?:mix|edit)(?:clean|dub|edit|extended|live|mix|radio|version)/;

/**
 * The existing song key groups cosmetic and version labels into the same
 * bucket for playlist deduplication and indexed `tracks.match_key` lookups.
 * Recheck the source title and artist with the recording matcher before
 * attaching a provider ID. The NUL separator can't appear in either key part.
 */
export function makeMatchKey(title: string, artist: string): string {
  return `${normalizeSongKeyPart(title)}\u0000${normalizeSongKeyPart(artist)}`;
}

/**
 * Fold presentation differences while keeping recording labels (Live, Radio Edit,
 * Club Mix, etc.) and letters and marks from scripts other than Latin.
 */
export function normalizeForMatch(raw: string): string {
  return normalizedParts(raw).key;
}

function normalizedParts(raw: string, creditedArtists?: ReadonlySet<string>) {
  const folded = foldText(raw);
  // Work from the innermost balanced pair out. A retained variant keeps its
  // delimiters and prevents an enclosing feature credit from swallowing it.
  let withoutCredits = folded;
  let before: string;
  do {
    before = withoutCredits;
    withoutCredits = before.replace(
      /\(([^()[\]]*)\)|\[([^()[\]]*)\]/g,
      (group, parens?: string, brackets?: string) => {
        const label = (parens ?? brackets ?? '').trim();
        return !label || isMatchAnnotation(label, creditedArtists) ? ' ' : group;
      },
    );
  } while (withoutCredits !== before);
  // Strip only consecutive cosmetic suffixes; preserve title segments and
  // variant labels to the left (e.g. "A - B - Live - 2004 Remaster").
  const segments = withoutCredits.trim().split(/\s[-–—]\s/);
  while (
    segments.length > 1 &&
    isMatchAnnotation(segments[segments.length - 1]!.trim(), creditedArtists)
  ) {
    segments.pop();
  }
  const remaining = segments.join(' - ');
  const key = remaining
    .replace(/(?<![\p{L}\p{M}\p{N}])(?:featuring|feat|ft)\.?(?=\s+[\p{L}\p{N}])/gu, ' ')
    .replace(MATCH_PUNCTUATION, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  // An unresolved feature clause cannot gain confidence just because its
  // punctuation and "feat." disappear from the presentation key.
  const unresolvedCredit = /(?:^|[([]|\s[-–—]\s)\s*(?:featuring|feat|ft)(?:\.\s*|\s+)/u.test(
    remaining,
  );
  return { key, unresolvedCredit };
}

function foldText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .toLowerCase()
    .normalize('NFC');
}

/** Only complete performer names in the separate artist field can corroborate
 * an ambiguous title credit. A version annotation or a substring of a longer
 * artist name is not independent evidence of that performer. */
function artistNames(artistField: string): Set<string> {
  let names = foldText(artistField);
  const parenthetical = /\(([^()[\]]*)\)|\[([^()[\]]*)\]/g;
  let before: string;
  do {
    before = names;
    names = names.replace(parenthetical, (_, parens?: string, brackets?: string) => {
      const label = (parens ?? brackets ?? '').trim();
      return FEATURE_PREFIX.test(label) ? `,${label.replace(FEATURE_PREFIX, '')},` : ' ';
    });
  } while (names !== before);
  if (/[()[\]]/.test(names)) return new Set();
  return new Set(
    names
      .split(/[,;&+]|\s+(?:featuring|feat|ft)(?:\.\s*|\s+)/u)
      .map((name) => name.trim().replace(/\s+/g, ' '))
      .filter(Boolean),
  );
}

function normalizedArtist(artistField: string, credits: Set<string>): string {
  // Bare "A feat. B" and "A (feat. B)" both explicitly credit B. Preserve
  // joint artist billing such as "A & B" for the artist-identity comparison.
  const grouped = artistField.replace(
    /\s+((?:featuring|feat|ft)(?:\.\s*|\s+)[^()[\]]+)$/iu,
    ' ($1)',
  );
  return normalizedParts(grouped, credits).key;
}

function isMatchAnnotation(text: string, creditedArtists?: ReadonlySet<string>): boolean {
  // Match the full sequence of words: terminal punctuation or a separator in
  // "2011 – Remaster." is cosmetic, but "2011 Remaster – Club Mix" is not.
  const annotationWords = text.replace(MATCH_PUNCTUATION, ' ').trim();
  if (REMASTER_ANNOTATION.test(annotationWords)) return true;
  const prefix = FEATURE_PREFIX.exec(text);
  if (!prefix) return false;
  const credit = text.slice(prefix[0].length);
  // These delimiters introduce another clause even if only one side has
  // whitespace. Handle tight hyphenated and abbreviated names below.
  if (/[()[\];:|–—\\]|\s[-/]|[-/]\s/.test(credit)) return false;
  return credit.split(/[,+]/).every((clause, index) => {
    const introduced = FEATURE_PREFIX.test(clause.trim());
    const named = clause.trim().replace(FEATURE_PREFIX, '');
    // Comma or plus may introduce a compact, unsegmented version label.
    // A delimited name (Jay-Z, M.I.A., P!nk) has separate word evidence.
    if (
      index > 0 &&
      !introduced &&
      !creditedArtists?.has(named) &&
      !/[\s&]/u.test(named) &&
      !/^\p{L}+(?:[-'’!.]\p{L}+)+\.?$/u.test(named)
    )
      return false;
    return named
      .split('&')
      .every((artist, n) => isArtistName(artist.trim(), index > 0 || n > 0, creditedArtists));
  });
}

function isArtistName(
  artist: string,
  extra: boolean,
  creditedArtists?: ReadonlySet<string>,
): boolean {
  // A tight slash can be part of an abbreviated name like AC/DC. An
  // unintroduced phrase on the other side of a slash is not a reliable credit.
  if (artist.includes('/') && !/^[\p{L}]{1,3}\/[\p{L}]{1,3}$/u.test(artist)) return false;
  if (!/^[\p{L}\p{M}\p{N}\s.!?$*'’_/@-]+$/u.test(artist)) return false;
  const words = artist.replace(/[^\p{L}\p{M}]+/gu, ' ').trim();
  const compact = words.replace(/ /g, '');
  if (!words) return false;
  // "Festival Mix" and "Little Mix" have the same shape. Position, casing
  // and an explicit "feat." do not establish which meaning a catalog uses.
  const numberLedWord = /(?<![\p{L}\p{M}\p{N}])\p{N}/u.test(artist);
  const couldDescribeRecording =
    numberLedWord ||
    /\bmix\b/.test(words) ||
    (extra && /^(?:live|demo|mono|stereo)/.test(words)) ||
    /\p{L}(?:mix|edit|version)\b/u.test(words) ||
    RECORDING_TERM.test(words) ||
    RECORDING_TERM.test(compact) ||
    MIX_LABEL.test(compact);
  return !couldDescribeRecording || creditedArtists?.has(artist.replace(/\s+/g, ' ')) === true;
}

function normalizeSongKeyPart(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s-\s[^-]*\b(?:remaster|remix|version|edit|mix|mono|stereo)\b[^-]*$/i, ' ')
    .replace(/featuring|feat\.?|ft\.?/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Do two durations agree within tolerance? A missing duration on EITHER side is
 * not a match: title+artist alone is too weak to safely merge a provider ref into
 * an existing track (a wrong merge silently rewrites the user's library), so an
 * unknown duration means "create a separate track" rather than risk it.
 */
function durationsCompatible(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return false;
  return Math.abs(a - b) <= DURATION_TOLERANCE_MS;
}

/**
 * Find an existing track that is the same song as `candidate` and does NOT already
 * carry the candidate's provider (so we can safely attach the new provider ID).
 * Returns the matched track's id if unique, or null to create a fresh track.
 *
 * `tracks` should be the importing user's own library (matching is owner-scoped).
 */
export function findSameSongMatch(
  candidate: MatchCandidate,
  tracks: MatchableTrack[],
): string | null {
  const eligible = tracks.filter((t) => !t.providers.includes(candidate.provider));
  const matches = bestRecordingMatches(candidate, eligible);
  return matches.length === 1 ? matches[0]!.id : null;
}

type Recording = Pick<MatchCandidate, 'title' | 'artist' | 'durationMs'>;

/** Prefer unchanged recording text over a cosmetic credit or remaster. Within
 * either tier every duration-compatible candidate is equally strong. */
export function bestRecordingMatches<T extends Recording>(
  recording: Recording,
  candidates: T[],
): T[] {
  const credits = artistNames(recording.artist);
  const title = normalizedParts(recording.title, credits);
  const artist = normalizedArtist(recording.artist, credits);
  if (!title.key || !artist) return [];
  const compatible = candidates.filter((c) =>
    durationsCompatible(c.durationMs, recording.durationMs),
  );
  const literal = (value: string) =>
    value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  const exactTitle = literal(recording.title);
  const exactArtist = literal(recording.artist);
  const exact = compatible.filter(
    (c) => literal(c.title) === exactTitle && literal(c.artist) === exactArtist,
  );
  if (exact.length) return exact;
  return compatible.filter((c) => {
    const otherCredits = artistNames(c.artist);
    const otherTitle = normalizedParts(c.title, otherCredits);
    if ((title.unresolvedCredit || otherTitle.unresolvedCredit) && literal(c.title) !== exactTitle)
      return false;
    return otherTitle.key === title.key && normalizedArtist(c.artist, otherCredits) === artist;
  });
}
