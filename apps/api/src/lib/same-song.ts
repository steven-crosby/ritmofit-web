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
const RECORDING_QUALIFIER =
  /\b(?:a ?capp?ella|instrumental|karaoke|live|acoustic|mix|remix|edit|version|demo|mono|stereo)\b/;
// Preserve compact labels, including stacked modifiers such as ExtendedClubMix,
// without treating substrings in names such as Mixwell as recording qualifiers.
const COMPOUND_RECORDING_QUALIFIER =
  /\b(?:(?:acoustic|album|club|dance|demo|dub|extended|instrumental|karaoke|live|mono|original|radio|stereo|studio|vocal)+(?:mix|remix|edit|version)|acapp?ella)\b/;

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
  return (
    raw
      .normalize('NFKD')
      .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
      .toLowerCase()
      .normalize('NFC')
      .replace(/\(([^()]*)\)|\[([^\][]*)\]/g, (group, parens?: string, brackets?: string) =>
        isMatchAnnotation((parens ?? brackets ?? '').trim()) ? ' ' : group,
      )
      // Only the final segment can be an annotation. Earlier dashes can be
      // part of the title (e.g. "A - B - 2004 Remaster").
      .replace(/\s[-–—]\s((?:(?!\s[-–—]\s).)*)$/, (tail, annotation: string) =>
        isMatchAnnotation(annotation.trim()) ? ' ' : tail,
      )
      .replace(/(?<![\p{L}\p{M}\p{N}])(?:featuring|feat|ft)\.?(?=\s+[\p{L}\p{N}])/gu, ' ')
      .replace(MATCH_PUNCTUATION, ' ')
      .trim()
      .replace(/\s+/g, ' ')
  );
}

function isMatchAnnotation(text: string): boolean {
  const words = text.replace(MATCH_PUNCTUATION, ' ');
  const compactWords = text.replace(/[._-]+/g, '').replace(MATCH_PUNCTUATION, ' ');
  return (
    (/^(?:featuring|feat|ft)\.?\s+[\p{L}\p{N}]/u.test(text) &&
      !/[()[\]/]|\s[-–—]\s/.test(text) &&
      !RECORDING_QUALIFIER.test(words) &&
      !COMPOUND_RECORDING_QUALIFIER.test(words) &&
      !COMPOUND_RECORDING_QUALIFIER.test(compactWords)) ||
    /^(?:\d{4}\s+)?(?:digital(?:ly)?\s+)?remaster(?:ed)?(?:\s+\d{4})?$/.test(text)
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
