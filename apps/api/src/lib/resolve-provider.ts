/**
 * Cross-provider resolution algorithm — the pure core behind
 * `POST /tracks/:id/resolve-provider`. A track added from a provider Ritmo can't
 * play in-app (e.g. Spotify today) is a dead end in Live Mode; this searches the
 * *playable* providers for the same song so the track can gain a playable ref.
 *
 * Kept pure (aside from the injected `search`) so the auto-attach-vs-confirm
 * decision — the part that matters — is unit-testable without the DB or a live
 * provider. The route wires `search` to `getMusicProvider(...).search(...)` and
 * performs the attach; this only decides *what* to attach or offer.
 */
import type { Provider, TrackSearchResult } from '@ritmofit/shared';
import { providerTrackIdAliases } from '@ritmofit/music';
import { bestRecordingMatches, sameRecordingFields, type MatchableTrack } from './same-song.js';

/** Search a provider's catalog. Injected so the algorithm stays testable. */
export type ProviderSearch = (provider: Provider, query: string) => Promise<TrackSearchResult[]>;

/** At most this many candidates per provider are kept for the confirm picker. */
export const MAX_CANDIDATES_PER_PROVIDER = 5;

/**
 * Either a strong same-song match to auto-attach, or the candidates to confirm.
 * `candidates` may be empty (nothing found on any requested provider).
 */
export type ResolveOutcome =
  | { kind: 'match'; provider: Provider; candidate: TrackSearchResult }
  | { kind: 'candidates'; candidates: TrackSearchResult[] };

/**
 * For each requested provider the track does NOT already carry, search its
 * catalog in preference order. Auto-attach a unique strong match (normalized
 * recording title, artist, and duration tolerance). If there are several
 * strong matches on the preferred provider, offer them for confirmation.
 * Return up to `MAX_CANDIDATES_PER_PROVIDER` per provider for the picker. A
 * provider whose search throws (unconfigured / unreachable) is skipped, never
 * fatal — resolution is best-effort across providers.
 */
export async function resolveTrackProvider(
  track: MatchableTrack,
  providers: readonly Provider[],
  search: ProviderSearch,
): Promise<ResolveOutcome> {
  const have = new Set(track.providers);
  const candidates: TrackSearchResult[] = [];
  let needsConfirmation = false;

  for (const provider of new Set(providers)) {
    if (have.has(provider)) continue; // never re-attach a provider the track has
    let results: TrackSearchResult[];
    try {
      results = await search(provider, `${track.title} ${track.artist}`);
    } catch {
      continue;
    }
    const own = results.filter((r) => r.provider === provider);
    const disputed = disputedAliases(own);
    const rankedMatches = bestRecordingMatches(track, own);
    const strong = uniqueRefs(
      rankedMatches.filter(({ providerTrackId }) => !disputed.has(providerTrackId)),
    );
    needsConfirmation ||=
      strong.length > 1 ||
      rankedMatches.some(({ providerTrackId }) => disputed.has(providerTrackId));
    if (!needsConfirmation && strong.length === 1) {
      return { kind: 'match', provider, candidate: strong[0]! };
    }
    const ranked = uniqueRefs([
      ...strong,
      ...own.filter(({ providerTrackId }) => !disputed.has(providerTrackId)),
    ]);
    candidates.push(...ranked.slice(0, MAX_CANDIDATES_PER_PROVIDER));
  }

  return { kind: 'candidates', candidates };
}

/** A picker row attaches the ref itself, so contradictory descriptions cannot
 * safely be previewed as two distinct choices or represented by either row. */
function disputedAliases(results: TrackSearchResult[]): Set<string> {
  const firstByAlias = new Map<string, TrackSearchResult>();
  const disputed = new Set<string>();
  for (const result of results) {
    const aliases = providerTrackIdAliases(result.provider, result.providerTrackId);
    if (aliases.length === 1) continue;
    const previous = firstByAlias.get(result.providerTrackId);
    if (previous && !sameRecordingFields(previous, result)) {
      for (const alias of aliases) disputed.add(alias);
    } else if (!previous) {
      for (const alias of aliases) firstByAlias.set(alias, result);
    }
  }
  return disputed;
}

/** A provider can return the same ref more than once, including either SoundCloud spelling. */
function uniqueRefs(results: TrackSearchResult[]): TrackSearchResult[] {
  const seen = new Set<string>();
  return results.filter(({ provider, providerTrackId }) => {
    const aliases = providerTrackIdAliases(provider, providerTrackId);
    if (aliases.some((id) => seen.has(id))) return false;
    for (const id of aliases) seen.add(id);
    return true;
  });
}
