/**
 * Provider-authorized playback contracts (provider-playback-implementation.md).
 *
 * Ritmo Studio owns the class timeline, playback windows, and provider choice;
 * official provider SDKs/widgets own the actual audio stream, authorization,
 * subscription checks, and availability (music-providers.md, D13/D19). Nothing
 * in this layer may download, proxy, cache, re-host, remix, mix, crossfade,
 * beatmatch, decode, or analyze provider audio — adapters are remote controls
 * for provider-owned players, and "shortening" a track is only ever a saved
 * playback window over the untouched provider stream.
 */
import type { Provider, RunPayloadTrackEntry } from '@ritmofit/shared';

/** One track's provider ref as projected into the run-payload. */
export type RunPayloadProviderRef = RunPayloadTrackEntry['providerRefs'][number];

/**
 * The provider-time window a track plays inside: `startMs` is the clip start
 * and `endMs` is the clip start plus the effective (already clip-adjusted)
 * duration. Provider-relative milliseconds, not class-timeline milliseconds.
 */
export interface PlaybackWindow {
  startMs: number;
  endMs: number;
}

/** Resolution of `prepare()`: the adapter is cued at the window start. */
export interface PlaybackReady {
  provider: Provider;
  classTrackId: string;
}

/**
 * One provider-specific playback job. The coordinator drives adapters; adapters
 * wrap exactly one official SDK/widget (SoundCloud Widget API, MusicKit JS,
 * Spotify Web Playback SDK) and never touch audio bytes. `seek` takes
 * provider-relative milliseconds (see `providerMsAt`).
 */
export interface PlaybackAdapter {
  provider: Provider;
  prepare(entry: RunPayloadTrackEntry, window: PlaybackWindow): Promise<PlaybackReady>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(providerMs: number): Promise<void>;
  stop(): Promise<void>;
  destroy(): void;
  /**
   * Settle signal for a singleton SDK (RF-108): resolves once the SDK calls
   * this adapter issued no longer hold up the shared player (settled, or a
   * bounded time after the adapter was destroyed), so the runtime can let a
   * cancelled start finish before the next one. Never rejects. Null, or not
   * implemented, when nothing is pending.
   */
  whenIdle?(): Promise<void> | null;
  /**
   * What the provider says its own transport is doing right now. Read through
   * the official SDK on the same channel as play/pause/seek — a remote-control
   * status read, not stream inspection: nothing here caches, proxies, decodes,
   * or analyzes audio (D13/D19).
   *
   * Optional on purpose. Three outcomes, and the difference between them is the
   * whole point:
   *   - a reading      — the provider answered
   *   - `null`         — this adapter cannot answer (no SDK member for it), so
   *                      it is exempt from liveness observation rather than
   *                      failing it
   *   - a rejection    — the provider stopped answering, which is itself the
   *                      strongest silent-death signal we get
   */
  getLiveness?(): Promise<LivenessReading | null>;
  /** Operational transport truth; unknown never permits teaching-time advance. */
  getTransport?(): Promise<TransportReading>;
}

/**
 * One provider-reported transport reading. `positionMs` is provider-relative
 * (same frame as `seek`), and `playing` is the provider's own belief about
 * whether audio is running — not ours.
 */
export type TransportState = 'playing' | 'paused' | 'buffering' | 'ended' | 'unknown';
export interface TransportReading {
  positionMs: number | null;
  state: TransportState;
  /** A provider finish event backed by the provider-reported recording duration. */
  confirmedEnd?: true;
}

export interface LivenessReading {
  positionMs: number;
  playing: boolean;
}

/**
 * Provider events are scoped to one adapter job. State events hold teaching
 * immediately; FINISH requires provider endpoint evidence before advancing.
 */
export interface AdapterEvents {
  onFinish?(): void;
  onError?(error: { message: string }): void;
  /**
   * Provider authorization is pending on human consent — Apple Music's consent
   * sheet is open and `prepare()` is blocked on it. Advisory and provider-
   * agnostic: it lets the coordinator surface a distinct, cancellable
   * "waiting for authorization" state instead of a frozen `preparing`. Not an
   * error — the terminal outcome is still the adapter reaching `play()`
   * (→ playing) or rejecting (→ recoverable error, incl. the consent timeout).
   */
  onAwaitingAuthorization?(): void;
  onTransportState?(state: TransportState): void;
}

/**
 * Builds a fresh adapter wired to the coordinator's event handlers. A factory
 * per provider (not a singleton adapter) so every prepared track gets a clean
 * SDK/widget lifecycle and `destroy()` can be unconditional.
 */
export type AdapterFactory = (events: AdapterEvents) => PlaybackAdapter;

/**
 * The providers the runtime can actually drive. Partial on purpose: adapters
 * land one slice at a time (SoundCloud first), and a selected-but-unregistered
 * provider must fail loudly at runtime rather than silently skip a track.
 */
export type AdapterRegistry = Partial<Record<Provider, AdapterFactory>>;

/**
 * Why a track failed static preflight. Each maps to distinct instructor-facing
 * copy and recovery (add a provider ref / connect or reconnect a provider /
 * enter a duration), so they are separate reasons — never collapsed into one
 * generic failure.
 */
export type UnplayableReason =
  /** The track has no provider refs at all — nothing could ever play it. */
  | 'no_provider_ref'
  /** An in-app-playable provider is ref'd, but it needs a live connection and
   *  has none (e.g. Apple Music without an authorized user). Fixable by connecting. */
  | 'no_connected_provider'
  /** Spotify is connected, but the grant predates playback scopes. Fixable by
   *  reconnecting Spotify so the Web Playback SDK can receive `streaming`. */
  | 'playback_reauth_required'
  /** Refs exist, but ONLY for providers Ritmo can't play in-app yet (e.g. a
   *  Spotify-only track — no adapter). Fixable by cross-provider resolution
   *  (find the same song on a playable provider), not by connecting. */
  | 'provider_not_playable'
  /** No effective duration, so the playback window is empty and auto-advance
   *  has no end to stop at. Live Mode tolerates these as zero-width timeline
   *  entries; hands-free playback cannot. */
  | 'missing_duration';

/** The provider decision for one track: a concrete playable job, or why not. */
export type ProviderSelection =
  | { status: 'playable'; provider: Provider; ref: RunPayloadProviderRef }
  | {
      status: 'unplayable';
      reason: UnplayableReason;
      /**
       * The provider(s) the fix applies to, in `PROVIDER_ORDER`: for
       * `no_connected_provider`, the playable providers this track is linked
       * to that have no live connection; for `playback_reauth_required`, the
       * connected providers whose grant lacks playback scope. Absent for the
       * other reasons. Display only (RF-136) — selection never reads it.
       */
      providers?: Provider[];
    };

/**
 * Static preflight verdict for one track — connection/ref/duration checks only.
 * Runtime checks that need a live SDK (subscription level, region availability,
 * SDK load) come later in the adapter slices and layer on top of this.
 */
export interface PreflightTrackResult {
  classTrackId: string;
  /** 0-based class position + title so preflight UI can say exactly which track. */
  position: number;
  title: string;
  selection: ProviderSelection;
  window: PlaybackWindow;
}

/** Whole-class static preflight: playable only when every track is. */
export interface PreflightResult {
  ok: boolean;
  tracks: PreflightTrackResult[];
  /** The failing subset, in class order — what the preflight screen lists. */
  unplayable: PreflightTrackResult[];
}
