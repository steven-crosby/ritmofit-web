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
  /^(?:\d{4}\s*)?(?:digital(?:ly)?\s*)?remaster(?:ed)?(?:\s*\d{4})?(?:\s*version)?(?:\s*\d{4})?$/;
const FEATURE_PREFIX = /^(?:featuring|feat|ft)(?:\.\s*|\s+)/iu;
const ANNOTATION_GROUP = /\(([^()[\]]*)\)|\[([^()[\]]*)\]/g;
// These terms describe the recording even when a provider joins a year or other
// text to the word. A name that also describes a recording needs separate
// artist metadata before it can be treated as a cosmetic credit.
const RECORDING_TERM =
  /instrumental|karaoke|acoustic|a ?capp?ella|remaster|remix|bootleg|\b(?:live|mono|stereo|demo|cover|session|rework|reprise|edit|version|cut|extended|dub)\b|sped ?up|slowed(?: ?down| ?reverb)?/;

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
  const performers = new Set<string>();
  const standalonePerformers = new Set<string>();
  const cosmetic = (label: string) =>
    isMatchAnnotation(label, performers, standalonePerformers, creditedArtists);
  // Work from the innermost balanced pair out. A retained variant keeps its
  // delimiters and prevents an enclosing feature credit from swallowing it.
  let withoutCredits = folded;
  let before: string;
  do {
    before = withoutCredits;
    withoutCredits = before.replace(
      ANNOTATION_GROUP,
      (group, parens?: string, brackets?: string) => {
        const label = (parens ?? brackets ?? '').trim();
        return !label || cosmetic(label) ? ' ' : group;
      },
    );
  } while (withoutCredits !== before);
  // A remaster is a closed vocabulary, so an asymmetric dash (or an em/en
  // dash with no spaces) still identifies its suffix. Keep hyphenated words
  // inside titles intact. Try the longest valid suffix, including an internal
  // dash such as "2011 - Remastered", before considering a shorter one.
  let remaining = withoutCredits.trim();
  for (;;) {
    const suffix = [...remaining.matchAll(/[-–—]/gu)].find((dash) => {
      const gapBefore = /\s/u.test(remaining[dash.index - 1] ?? '');
      const gapAfter = /\s/u.test(remaining[dash.index + 1] ?? '');
      const label = remaining.slice(dash.index + 1).trim();
      if (gapBefore && gapAfter) return cosmetic(label);
      return (dash[0] !== '-' || gapBefore || gapAfter) && isRemasterAnnotation(label);
    });
    if (!suffix) break;
    remaining = remaining.slice(0, suffix.index).trimEnd();
  }
  // A provider may omit either space around a dash, or place a feature credit
  // directly after the title. Only remove a feature marker with its parsed
  // credit; an unrecognized clause cannot match a version label by punctuation.
  const marker = /(?<![\p{L}\p{M}\p{N}])(?:featuring|feat|ft)(?:\.\s*|\s+)/u.exec(remaining);
  const unresolvedCredit = marker !== null && !cosmetic(remaining.slice(marker.index));
  if (marker && !unresolvedCredit) remaining = remaining.slice(0, marker.index);
  const key = remaining.replace(MATCH_PUNCTUATION, ' ').trim().replace(/\s+/g, ' ');
  return { key, performers, standalonePerformers, unresolvedCredit };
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
  let before: string;
  do {
    before = names;
    names = names.replace(ANNOTATION_GROUP, (_, parens?: string, brackets?: string) => {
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

function normalizedArtist(artistField: string, credits: Set<string>) {
  // Bare "A feat. B" and "A (feat. B)" both explicitly credit B. Preserve
  // joint artist billing such as "A & B" for the artist-identity comparison.
  const grouped = artistField.replace(
    /\s+((?:featuring|feat|ft)(?:\.\s*|\s+)[^()[\]]+)$/iu,
    ' ($1)',
  );
  return normalizedParts(grouped, credits);
}

function isRemasterAnnotation(text: string): boolean {
  const words = text.replace(MATCH_PUNCTUATION, ' ').trim();
  return REMASTER_ANNOTATION.test(words) && (words.match(/\d{4}/g)?.length ?? 0) <= 1;
}

function isMatchAnnotation(
  text: string,
  performers: Set<string>,
  standalonePerformers: Set<string>,
  creditedArtists?: ReadonlySet<string>,
): boolean {
  if (isRemasterAnnotation(text)) return true;
  const prefix = FEATURE_PREFIX.exec(text);
  if (!prefix) return false;
  const credit = text.slice(prefix[0].length);
  // These delimiters introduce another clause even if only one side has
  // whitespace. Handle tight hyphenated and abbreviated names below.
  if (/[()[\];:|–—\\]|\s[-/]|[-/]\s/.test(credit)) return false;
  const names = credit
    .split(/[,+&]/)
    .map((clause) => clause.trim().replace(FEATURE_PREFIX, '').replace(/\s+/g, ' '));
  // Any supplementary clause can be a production label. Do not infer an
  // artist from punctuation, word count, casing, script, or choice of joiner.
  const safe = names.every((name, index) => isArtistName(name, index > 0, creditedArtists));
  if (safe) {
    for (const name of names) performers.add(name);
    if (names.length === 1) standalonePerformers.add(names[0]!);
  }
  return safe;
}

function isArtistName(
  artist: string,
  extra: boolean,
  creditedArtists?: ReadonlySet<string>,
): boolean {
  if (!artist) return false;
  if (creditedArtists?.has(artist)) return true;
  if (extra) return false;
  // Recognize a plausible standalone name so two titles carrying it can
  // match. Removing it when the other title omits it needs artist evidence.
  // Word separators can introduce arbitrary localized version words.
  const singleToken = /^[\p{L}][\p{L}\p{M}\p{N}]*$/u;
  const joinedInitial =
    /^(?:\p{L}[-'’!$]\p{L}[\p{L}\p{M}\p{N}]*|\p{L}[\p{L}\p{M}\p{N}]*[-'’!$]\p{L}|(?:\p{L}\.){2,}\p{L}\.?)$/u;
  if (!singleToken.test(artist) && !joinedInitial.test(artist)) return false;
  const words = artist.replace(/[^\p{L}\p{M}]+/gu, ' ').trim();
  const compact = words.replace(/ /g, '');
  return (
    words.length > 0 &&
    !/(?<![\p{L}\p{M}\p{N}])\p{N}/u.test(artist) &&
    !/mix|edit|version/.test(compact) &&
    !RECORDING_TERM.test(words) &&
    !RECORDING_TERM.test(compact)
  );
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

function knownPerformersAgree(a: Set<string>, b: Set<string>): boolean {
  return !a.size || !b.size || (a.size === b.size && [...a].every((name) => b.has(name)));
}

/** Preserve the full credit while folding equivalent bracket and marker spellings. */
function bracketedFeatureSpelling(title: string): string {
  return title.replace(ANNOTATION_GROUP, (group, parens?: string, brackets?: string) => {
    const label = (parens ?? brackets ?? '').trim();
    return FEATURE_PREFIX.test(label) ? `(feat. ${label.replace(FEATURE_PREFIX, '')})` : group;
  });
}

function identity(recording: Recording) {
  const credits = artistNames(recording.artist);
  const titleSpelling = bracketedFeatureSpelling(recording.title);
  const title = normalizedParts(titleSpelling, credits);
  const artist = normalizedArtist(recording.artist, credits);
  return {
    title,
    titleSpelling,
    artist,
    credits,
    performers: new Set([...title.performers, ...artist.performers]),
  };
}

/** An identical artist lineup can appear only partly in either title. It
 * reconciles those title lists only when every named performer is in it. */
function matchingPerformerCredits(a: ReturnType<typeof identity>, b: ReturnType<typeof identity>) {
  if (!knownPerformersAgree(a.artist.performers, b.artist.performers)) return false;
  // A bare artist name can be the lead credit. Require a catalog lineup
  // that independently names the feature if we would remove it from a title.
  for (const [credited, other] of [
    [a, b],
    [b, a],
  ] as const) {
    if (other.title.performers.size > 0) continue;
    for (const name of credited.title.standalonePerformers) {
      const supported = [credited, other].some(
        ({ credits }) => credits.size > 1 && credits.has(name),
      );
      if (!supported) return false;
    }
  }
  const sharedLineup =
    a.credits.size > 1 &&
    a.credits.size === b.credits.size &&
    [...a.credits].every((name) => b.credits.has(name));
  if (
    sharedLineup &&
    [...a.title.performers, ...b.title.performers].every((name) => a.credits.has(name))
  )
    return true;
  return (
    knownPerformersAgree(a.title.performers, b.title.performers) &&
    knownPerformersAgree(a.performers, b.performers)
  );
}

/** Prefer unchanged recording text over a cosmetic credit or remaster. Within
 * either tier every duration-compatible candidate is equally strong. */
export function bestRecordingMatches<T extends Recording>(
  recording: Recording,
  candidates: T[],
): T[] {
  const source = identity(recording);
  if (!source.title.key || !source.artist.key) return [];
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
    const other = identity(c);
    if (
      (source.title.unresolvedCredit || other.title.unresolvedCredit) &&
      literal(other.titleSpelling) !== literal(source.titleSpelling)
    )
      return false;
    if (
      (source.artist.unresolvedCredit || other.artist.unresolvedCredit) &&
      literal(c.artist) !== exactArtist
    )
      return false;
    return (
      other.title.key === source.title.key &&
      other.artist.key === source.artist.key &&
      matchingPerformerCredits(source, other)
    );
  });
}
