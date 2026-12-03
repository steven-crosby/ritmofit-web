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
// A feature credit may contain several names, including names like Mixwell and
// The Editors. A recording term on its own or at the END of a compact word
// (VIPClubMix, ClubMixRadioEdit, ClubMixRemastered) is ambiguous: keep it.
const RECORDING_QUALIFIER =
  /\b(?:a ?capp?ella|instrumental|karaoke|acoustic|demo|live|mono|stereo|cover|session|bootleg|rework|reprise|sped up|slowed(?: down)?)\b|(?:mix|edit|version|remaster(?:ed)?)\b/;
// A station, year or other suffix can follow the label ("ClubMix2021").
// Two adjacent production terms are a stronger signal than an artist-name prefix.
const COMPACT_VARIANT =
  /(?:album|club|dance|dub|extended|original|radio|studio|vip|vocal)(?:edit|mix|version)|(?:edit|mix)(?:acoustic|clean|dub|edit|extended|instrumental|live|mix|radio|remaster|version)|spedup|slowedreverb/;
const REMASTER_ANNOTATION =
  /^(?:\d{4}\s+)?(?:digital(?:ly)?\s+)?remaster(?:ed)?(?:\s+version)?(?:\s+\d{4})?$/;
const FEATURE_CREDIT =
  /^(?:featuring|feat|ft)(?:\.\s*|\s+)([\p{L}\p{N}][\p{L}\p{M}\p{N}\s.,&+’'_-]*)$/u;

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
  const folded = raw
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .toLowerCase()
    .normalize('NFC');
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
        return !label || isMatchAnnotation(label) ? ' ' : group;
      },
    );
  } while (withoutCredits !== before);
  // Strip only consecutive cosmetic suffixes; preserve title segments and
  // variant labels to the left (e.g. "A - B - Live - 2004 Remaster").
  const segments = withoutCredits.trim().split(/\s[-–—]\s/);
  while (segments.length > 1 && isMatchAnnotation(segments[segments.length - 1]!.trim())) {
    segments.pop();
  }
  return segments
    .join(' - ')
    .replace(/(?<![\p{L}\p{M}\p{N}])(?:featuring|feat|ft)\.?(?=\s+[\p{L}\p{N}])/gu, ' ')
    .replace(MATCH_PUNCTUATION, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function isMatchAnnotation(text: string): boolean {
  if (REMASTER_ANNOTATION.test(text)) return true;
  const credit = FEATURE_CREDIT.exec(text)?.[1];
  if (!credit || /\s[-–—]\s/.test(credit)) return false;
  // A catalog year or take number does not belong to the qualifier word.
  // Fold numbers to separators here only; "Song 2" and "Song 3" stay distinct.
  const labelWords = credit.replace(/\p{N}+/gu, ' ');
  const words = labelWords.replace(MATCH_PUNCTUATION, ' ');
  const compactWords = labelWords.replace(/[._-]+/g, '').replace(MATCH_PUNCTUATION, ' ');
  return (
    !RECORDING_QUALIFIER.test(words) &&
    !RECORDING_QUALIFIER.test(compactWords) &&
    !COMPACT_VARIANT.test(compactWords)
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
  const title = normalizeForMatch(candidate.title);
  const artist = normalizeForMatch(candidate.artist);
  if (!title || !artist) return null; // too little signal to risk a merge

  let match: string | null = null;
  for (const t of tracks) {
    if (t.providers.includes(candidate.provider)) continue; // never double-attach a provider
    if (normalizeForMatch(t.title) !== title) continue;
    if (normalizeForMatch(t.artist) !== artist) continue;
    if (!durationsCompatible(t.durationMs, candidate.durationMs)) continue;
    if (match !== null) return null;
    match = t.id;
  }
  return match;
}
