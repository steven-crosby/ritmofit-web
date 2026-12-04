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
const RECORDING_TEXT = /[\p{L}\p{N}]/u;
const REMASTER_ANNOTATION =
  /^(?:\d{4}\s*)?(?:digital(?:ly)?\s*)?remaster(?:ed)?(?:\s*\d{4})?(?:\s*version)?(?:\s*\d{4})?$/;
const FEATURE_PREFIX = /^(?:featuring|feat|ft)(?:\.\s*|\s+)/iu;
const BRACKETS = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['<', '>'],
]);
const QUOTES = new Map([
  ['“', '”'],
  ['”', '”'],
  ['„', '“'],
  ['‘', '’'],
  ['‚', '‘'],
  ['«', '»'],
  ['»', '«'],
  ['‹', '›'],
  ['›', '‹'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
]);
const QUOTE_ENDS = new Set(QUOTES.values());
const SINGLE_QUOTES = new Set(["'", '‘', '’', '‚']);
const ENCLOSURE = /[\p{Ps}\p{Pe}<>“”„‘’‚«»‹›"'`]/gu;
const WORD_START = /^[\p{L}\p{M}\p{N}]/u;
const WORD_END = /[\p{L}\p{M}\p{N}]$/u;
const RECORDING_DELIMITER = /[;:|–—•·∙⋅‧\\]|(?<=\s)[-/]|[-/](?=\s)/u;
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

type Enclosure = { start: number; end: number; label: string; annotation: boolean };

/** Track all enclosing punctuation so a credit inside a variant never becomes
 * a top-level annotation. Only the existing round and square brackets (after
 * Unicode folding) identify removable annotations. */
function enclosures(text: string): Enclosure[] {
  const groups: Enclosure[] = [];
  const stack: string[] = [];
  let start = 0;
  for (const { 0: character, index } of text.matchAll(ENCLOSURE)) {
    const current = stack.at(-1);
    const expected = current && (BRACKETS.get(current) ?? QUOTES.get(current));
    const quoteEnd = QUOTES.get(character);
    if (quoteEnd || QUOTE_ENDS.has(character)) {
      const single = SINGLE_QUOTES.has(character);
      const after = text.slice(index + 1);
      // Internal apostrophes, possessives and leading spellings like 'N Sync
      // do not open a quote. Look for a real closing mark at a word boundary.
      if (single && WORD_START.test(after) && WORD_END.test(text.slice(0, index))) continue;
      if (expected !== character) {
        if (single && WORD_END.test(text.slice(0, index))) continue;
        if (!quoteEnd || !hasClosingQuote(after, quoteEnd, single)) continue;
      }
    }
    if (expected !== character && (quoteEnd || /[\p{Ps}<]/u.test(character))) {
      if (stack.length === 0) start = index;
      stack.push(character);
      continue;
    }
    if (!current) continue;
    if (expected ? character !== expected : /^[)\]}>]$/u.test(character)) break;
    stack.pop();
    if (stack.length === 0) {
      groups.push({
        start,
        end: index + 1,
        label: text.slice(start + 1, index).trim(),
        annotation: current === '(' || current === '[',
      });
    }
  }
  if (stack.length) groups.push({ start, end: text.length, label: '', annotation: false });
  return groups;
}

function hasClosingQuote(text: string, mark: string, single: boolean) {
  for (let end = text.indexOf(mark); end !== -1; end = text.indexOf(mark, end + 1)) {
    if (!single || !WORD_START.test(text.slice(end + 1))) return true;
  }
  return false;
}

function replaceAnnotations(
  text: string,
  replace: (label: string, prefix: string) => string | null,
) {
  let changed = '';
  let offset = 0;
  for (const { start, end, label, annotation } of enclosures(text)) {
    changed += text.slice(offset, start);
    changed += (annotation ? replace(label, changed) : null) ?? text.slice(start, end);
    offset = end;
  }
  return changed + text.slice(offset);
}

function hasEnclosure(text: string) {
  return /[\p{Ps}\p{Pe}<>]/u.test(text) || enclosures(text).length > 0;
}

function hasRecordingText(text: string) {
  return RECORDING_TEXT.test(text);
}

function canCreditPerformer(prefix: string): boolean {
  if (!hasRecordingText(prefix)) return false;
  // A delimiter can introduce a version in any catalog language. Treat text
  // inside that trailing clause as literal, with the existing remaster exception.
  const clauses = prefix.split(RECORDING_DELIMITER);
  const tail = clauses.length > 1 ? clauses.at(-1)?.trim() : undefined;
  return !tail || isRemasterAnnotation(tail);
}

function normalizedParts(
  raw: string,
  creditedArtists?: ReadonlySet<string>,
  canCredit = hasRecordingText,
) {
  const performers = new Set<string>();
  const cosmetic = (label: string, prefix: string) => {
    if (isRemasterAnnotation(label)) return true;
    if (!canCredit(prefix)) return false;
    const names = featureAnnotation(label, creditedArtists);
    if (!names) return false;
    for (const name of names) performers.add(name);
    return true;
  };
  let remaining = stripAnnotations(foldText(raw), cosmetic);
  // A leading feature word belongs to the title. An unresolved feature inside
  // an enclosure stays literal and cannot become a loose trailing credit.
  const markers = remaining.matchAll(/(?<![\p{L}\p{M}\p{N}])(?:featuring|feat|ft)(?:\.\s*|\s+)/gu);
  const marker = [...markers].find(({ index }) => RECORDING_TEXT.test(remaining.slice(0, index)));
  const start = marker?.index;
  const unresolvedCredit =
    start !== undefined &&
    (enclosures(remaining).some((group) => group.start < start && start < group.end) ||
      !cosmetic(remaining.slice(start), remaining.slice(0, start)));
  if (start !== undefined && !unresolvedCredit) remaining = remaining.slice(0, start);
  const key = remaining.replace(MATCH_PUNCTUATION, ' ').trim().replace(/\s+/g, ' ');
  return { key, performers, unresolvedCredit };
}

function stripAnnotations(
  text: string,
  cosmetic: (label: string, prefix: string) => boolean,
): string {
  const withoutCredits = replaceAnnotations(text, (label, prefix) =>
    !label || cosmetic(label, prefix) ? ' ' : null,
  );
  // A remaster is a closed vocabulary, so an asymmetric dash (or an em/en
  // dash with no spaces) still identifies its suffix. Keep hyphenated words
  // inside titles intact. Try the longest valid suffix, including an internal
  // dash such as "2011 - Remastered", before considering a shorter one.
  let remaining = withoutCredits.trim();
  for (;;) {
    const retained = enclosures(remaining);
    const suffix = [...remaining.matchAll(/[-–—]/gu)].find((dash) => {
      if (retained.some(({ start, end }) => start < dash.index && dash.index < end)) return false;
      const gapBefore = /\s/u.test(remaining[dash.index - 1] ?? '');
      const gapAfter = /\s/u.test(remaining[dash.index + 1] ?? '');
      const label = remaining.slice(dash.index + 1).trim();
      if (gapBefore && gapAfter) return cosmetic(label, remaining.slice(0, dash.index));
      return (dash[0] !== '-' || gapBefore || gapAfter) && isRemasterAnnotation(label);
    });
    if (!suffix) break;
    remaining = remaining.slice(0, suffix.index).trimEnd();
  }
  return remaining;
}

function foldText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .toLowerCase()
    .normalize('NFC');
}

function groupTrailingFeature(text: string, canCredit = hasRecordingText): string {
  return text.replace(
    /(?:\s*[-–—]\s*|\s+)((?:featuring|feat|ft)(?:\.\s*|\s+)[^\p{Ps}\p{Pe}<>]+)$/iu,
    (group, credit: string, offset: number) =>
      canCredit(text.slice(0, offset)) &&
      !enclosures(text).some(({ start, end }) => start < offset && offset < end)
        ? ` (${credit})`
        : group,
  );
}

function isRemasterAnnotation(text: string): boolean {
  const words = text.replace(MATCH_PUNCTUATION, ' ').trim();
  return REMASTER_ANNOTATION.test(words) && (words.match(/\d{4}/g)?.length ?? 0) <= 1;
}

function featureNames(text: string): string[] | null {
  const prefix = FEATURE_PREFIX.exec(text);
  if (!prefix) return null;
  const credit = text.slice(prefix[0].length);
  // These delimiters introduce another clause even if only one side has
  // whitespace. Handle tight hyphenated and abbreviated names below.
  if (hasEnclosure(credit) || RECORDING_DELIMITER.test(credit)) return null;
  return credit
    .split(/[,+&]/)
    .map((clause) => clause.trim().replace(FEATURE_PREFIX, '').replace(/\s+/g, ' '));
}

function featureAnnotation(text: string, creditedArtists?: ReadonlySet<string>): string[] | null {
  if (!FEATURE_PREFIX.test(text)) return null;
  const nestedNames: string[] = [];
  const unwrapped = replaceAnnotations(text, (label) => {
    if (isRemasterAnnotation(label)) return ' ';
    const names = featureAnnotation(label, creditedArtists);
    if (!names) return null;
    nestedNames.push(...names);
    return ' ';
  });
  const names = featureNames(unwrapped.trim());
  // If any inner annotation survives, keep the whole original group, including
  // names encountered along the way. A retained variant stays literal.
  if (!names?.every((name, index) => isArtistName(name, index > 0, creditedArtists))) return null;
  return [...names, ...nestedNames];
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

export function sameRecordingFields(a: Recording, b: Recording): boolean {
  return a.title === b.title && a.artist === b.artist && a.durationMs === b.durationMs;
}

function knownPerformersAgree(a: Set<string>, b: Set<string>): boolean {
  return !a.size || !b.size || (a.size === b.size && [...a].every((name) => b.has(name)));
}

function literal(value: string): string {
  return value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Keep ambiguous credits verbatim while accepting equivalent feature syntax and safe remasters. */
function titleWithCredits(title: string): string {
  const grouped = groupTrailingFeature(
    stripAnnotations(literal(title.normalize('NFKC')), isRemasterAnnotation),
  );
  return literal(
    replaceAnnotations(grouped, (label, prefix) => {
      if (!hasRecordingText(prefix) || !FEATURE_PREFIX.test(label)) return null;
      const withoutRemasters = replaceAnnotations(label, (nested) =>
        isRemasterAnnotation(nested) ? ' ' : null,
      );
      const names = featureNames(withoutRemasters);
      return names?.every(Boolean) ? ` (feat. ${names.join(' & ')})` : null;
    }),
  );
}

/** Only complete, top-level feature groups supply evidence. A comma-billed
 * name can match the whole lineup without proving the identity of a fragment. */
function artistBilling(groupedArtist: string) {
  const featureGroups: string[][] = [];
  const billed = replaceAnnotations(groupedArtist, (label, prefix) => {
    const names = featureNames(label);
    if (!canCreditPerformer(prefix) || !names?.every(Boolean)) return null;
    featureGroups.push(names);
    return `, ${names.join(', ')}`;
  });
  const names = hasEnclosure(billed)
    ? []
    : billed
        .split(/[,;&+]/u)
        .map((name) => name.trim().replace(/\s+/g, ' '))
        .filter(Boolean);
  // Preserve the lead credit and the order of the complete billing.
  return { names, featureGroups, key: names.length > 1 ? JSON.stringify(names) : null };
}

function identity(recording: Recording) {
  const groupedArtist = groupTrailingFeature(foldText(recording.artist), canCreditPerformer);
  const { names, featureGroups, key: billing } = artistBilling(groupedArtist);
  const credits = new Set(names);
  const title = normalizedParts(recording.title, credits, canCreditPerformer);
  const artist = normalizedParts(groupedArtist, credits, canCreditPerformer);
  return {
    title,
    artist,
    billing,
    credits,
    artistCredits: featureGroups,
    performers: new Set([...title.performers, ...artist.performers]),
  };
}

/** An identical artist lineup can appear only partly in either title. It
 * reconciles those title lists only when every named performer is in it. */
function matchingPerformerCredits(a: ReturnType<typeof identity>, b: ReturnType<typeof identity>) {
  if (!knownPerformersAgree(a.artist.performers, b.artist.performers)) return false;
  // Punctuation in a billed act name cannot prove that one part of the name
  // is a separate performer. Corroborate the whole billing when dropping
  // names, even when another name in the title is independently supported.
  for (const [credited, other] of [
    [a, b],
    [b, a],
  ] as const) {
    const corroborated = [...credited.artistCredits, ...other.artistCredits]
      .filter((group) => group.every((name) => credited.title.performers.has(name)))
      .flat();
    const sharedBilling = credited.billing !== null && credited.billing === other.billing;
    // A feature-looking suffix in an artist field cannot establish its own
    // identity. Either the complete artist billing agrees, or the title names
    // the performer independently of the artist field.
    if (
      !sharedBilling &&
      [...credited.artist.performers].some(
        (name) =>
          !other.artist.performers.has(name) &&
          !credited.title.performers.has(name) &&
          !other.title.performers.has(name),
      )
    )
      return false;
    if (
      [...credited.title.performers].some(
        (name) => !other.title.performers.has(name) && !corroborated.includes(name),
      )
    )
      return false;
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

/** Prefer an unchanged title and artist, then a literal title with a
 * compatible artist, then a cosmetic title match. Keep ties within each tier. */
export function bestRecordingMatches<T extends Recording>(
  recording: Recording,
  candidates: T[],
): T[] {
  if (!RECORDING_TEXT.test(recording.title) || !RECORDING_TEXT.test(recording.artist)) return [];
  const compatible = candidates.filter((c) =>
    durationsCompatible(c.durationMs, recording.durationMs),
  );
  const exactTitle = literal(recording.title);
  const exactArtist = literal(recording.artist);
  const exact = compatible.filter(
    (c) => literal(c.title) === exactTitle && literal(c.artist) === exactArtist,
  );
  if (exact.length) return exact;
  const source = identity(recording);
  if (!source.title.key || !source.artist.key) return [];
  const matches = compatible.filter((c) => {
    const other = identity(c);
    const sameTitle =
      source.title.unresolvedCredit || other.title.unresolvedCredit
        ? titleWithCredits(c.title) === titleWithCredits(recording.title)
        : other.title.key === source.title.key;
    if (
      (source.artist.unresolvedCredit || other.artist.unresolvedCredit) &&
      literal(c.artist) !== exactArtist
    )
      return false;
    return (
      sameTitle &&
      (other.artist.key === source.artist.key ||
        (source.billing !== null && other.billing === source.billing)) &&
      matchingPerformerCredits(source, other)
    );
  });
  const literalTitles = matches.filter((c) => literal(c.title) === exactTitle);
  return literalTitles.length ? literalTitles : matches;
}
