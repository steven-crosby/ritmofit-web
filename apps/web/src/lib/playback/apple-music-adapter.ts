import { authorizeAppleSession, finishAppleSignOut } from '../provider-session.js';
import type { TransportReading, TransportState } from './types.js';
/**
 * Apple Music playback adapter — wraps MusicKit on the Web (v3) behind the
 * `PlaybackAdapter` contract. MusicKit is a page-level singleton that owns the
 * audio stream, the subscriber authorization, and catalog availability; this
 * adapter only remote-controls it (configure/authorize, setQueue, play, pause,
 * seek, stop) and never touches audio bytes (music-providers.md, D19). Apple's
 * terms are strict: no download, proxy, cache, decode, or analysis — "shortening"
 * a track is only ever a saved playback window over the untouched provider stream.
 *
 * Two things differ from the SoundCloud adapter and shape this file:
 *   1. MusicKit speaks SECONDS; the playback contract speaks milliseconds, so
 *      every boundary converts (`msToSeconds`).
 *   2. `seekToTime` needs a now-playing item, which exists only once playback has
 *      started. The runtime can `seek()` a mid-track entry BEFORE `play()`
 *      (runtime.ts), so a pre-play seek re-cues via `setQueue.startTime` and only
 *      a live seek uses `seekToTime`.
 *
 * Unlike SoundCloud (one hidden iframe per track, removed on destroy), every
 * track's adapter shares the one MusicKit instance, so `destroy()` drops only
 * this adapter's listeners and halts audio — it never tears the singleton down.
 * The developer token comes from the same `GET /providers/apple_music/config`
 * endpoint the connect flow uses; tokens live in memory only, never logged or
 * persisted (CLAUDE.md), and are never used for catalog/BPM shortcuts.
 */
import type { AppleMusicClientConfig, RunPayloadTrackEntry } from '@ritmofit/shared';
import { getAppleMusicConfig } from '../api.js';
import { errMessage } from '../errors.js';
import {
  configureMusicKit,
  loadMusicKit,
  probeSafariModernFairPlayAccess,
  safariModernAccessInFlight,
  safariModernAccessWord,
  clearSafariModernFairPlay,
  type MusicKitGlobal,
  type MusicKitInstance,
  type MusicKitPlaybackEvent,
  type MusicKitSetQueueOptions,
} from '../musickit.js';
import {
  NO_START_TIMER,
  startTimer,
  timingLine,
  timingNow,
  type StartTimer,
} from './start-timing.js';
import type {
  AdapterEvents,
  AdapterFactory,
  LivenessReading,
  PlaybackAdapter,
  PlaybackReady,
  PlaybackWindow,
} from './types.js';

const DEFAULT_PREPARE_TIMEOUT_MS = 20_000;
/**
 * Consent waits on a human, so it gets a far more generous budget than the
 * queue-load timeout — but a blocked/abandoned Apple sheet must not wedge
 * `prepare()` forever, so it is still bounded and fails to the recoverable-
 * error path (which also lets the coordinator tear the orphaned adapter down).
 */
const DEFAULT_AUTHORIZE_TIMEOUT_MS = 60_000;
/**
 * The single bound on a cancelled adapter's setQueue (RF-108), measured from
 * the cancel. Measured on iPhone Safari on 2026-10-31: a cancelled setQueue
 * took 129 ms and 1,125 ms. `whenIdle()` resolves at the settle or at this
 * bound, and the runtime waits on it before the next prepare; the adapter
 * itself never waits. A request that still finds the queue busy past the
 * bound fails with the Retry error and the old request stops blocking, so
 * Retry can queue again.
 */
const DEFAULT_SETTLE_WAIT_MS = 2_000;
/**
 * Hard cap on MusicKit play() before the track counts as started (RF-108).
 * The first playing state counts as started (0.5-1.2 s on iPhone Wi-Fi), since
 * the play() promise resolves 1.1-1.4 s after the audio is already playing.
 * Owner ruling 2026-10-31: 5 s, so a slow but successful start on cellular
 * (~3.5 s) is not killed.
 */
const DEFAULT_PLAY_START_CAP_MS = 5_000;
const CONSOLE_PREFIX = '[ritmo apple-music]';
/** Numbers each adapter in the debug timing lines (RF-128); no behaviour depends on it. */
let adapterSequence = 0;

/** MusicKit's wording when play() is asked to start a queue it is already starting. */
const MUSICKIT_ALREADY_PLAYING =
  'The play() method was called without a previous stop() or pause() call';

/**
 * Whether a rejection is MusicKit's "play() without a previous stop() or
 * pause()" (RF-187). iPhone Safari raised it twice in one timeline drag, each
 * right after a mid-track re-cue (set-queue-start (again)).
 */
export function isMusicKitAlreadyPlayingRejection(reason: unknown): boolean {
  // MusicKit can reject with an MKError-like object rather than an Error.
  const objectMessage = (reason as { message?: unknown } | null)?.message;
  const message = errMessage(typeof objectMessage === 'string' ? objectMessage : reason, '');
  return message.includes(MUSICKIT_ALREADY_PLAYING);
}

/**
 * The owner's 2026-11-03 iPhone run logged this rejection as unhandled, yet
 * every play() promise this adapter receives has a handler, so the rejecting
 * promise is one MusicKit creates and drops itself (RF-187). This page-level
 * listener handles only that exact MusicKit message: it marks the rejection
 * handled (no "Unhandled Promise Rejection" in the console) and records it in
 * the opt-in timing log. Every other rejection is left untouched.
 *
 * Scope: the listener is on the page (MusicKit is a page singleton) only
 * while some Apple adapter that has called play() is alive, and for
 * MUSICKIT_GUARD_LINGER_MS after the last one is destroyed, because MusicKit's
 * dropped promise can reject after the start that caused it has ended (the
 * rejections came at both ends of one drag). Then it is removed. Matching by
 * text is the only handle there is: the promise is not ours. The text is
 * MusicKit's own and names its play()/stop()/pause(), so no other code on
 * this page produces it. Changing nothing but the console report, it cannot
 * hide a failure the adapter would act on: the adapter's own play() result
 * is handled in play(), never here.
 */
export function handleMusicKitUnhandledRejection(event: PromiseRejectionEvent): void {
  if (!isMusicKitAlreadyPlayingRejection(event.reason)) return;
  event.preventDefault();
  timingLine(CONSOLE_PREFIX, 'musickit-play-rejection', 'unhandled by MusicKit, handled here');
}

/** How long the RF-187 listener outlives the last Apple adapter that played. */
export const MUSICKIT_GUARD_LINGER_MS = 30_000;
let guardHolders = 0;
let guardInstalled = false;
let guardRemoval: ReturnType<typeof setTimeout> | null = null;

function removeRejectionGuard(): void {
  if (guardRemoval !== null) clearTimeout(guardRemoval);
  guardRemoval = null;
  if (guardInstalled && typeof window !== 'undefined')
    window.removeEventListener('unhandledrejection', handleMusicKitUnhandledRejection);
  guardInstalled = false;
}

/**
 * Hold the RF-187 listener; the returned function releases this hold (once).
 * The listener is removed MUSICKIT_GUARD_LINGER_MS after the last release.
 */
export function retainMusicKitRejectionGuard(): () => void {
  if (typeof window === 'undefined') return () => {};
  if (guardRemoval !== null) clearTimeout(guardRemoval);
  guardRemoval = null;
  if (!guardInstalled) {
    window.addEventListener('unhandledrejection', handleMusicKitUnhandledRejection);
    guardInstalled = true;
  }
  guardHolders++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    guardHolders--;
    if (guardHolders === 0)
      guardRemoval = setTimeout(removeRejectionGuard, MUSICKIT_GUARD_LINGER_MS);
  };
}

/** Test-only: remove the listener and forget every hold. */
export function resetMusicKitRejectionGuardForTests(): void {
  guardHolders = 0;
  removeRejectionGuard();
}

/** The parts of MusicKit's now-playing item this adapter reads (RF-187). */
type NowPlayingItem = { id?: unknown; playParams?: { id?: unknown; catalogId?: unknown } } | null;

/** This browser lost its Apple Music authorization (signed out, revoked, or expired). */
export const appleMusicAuthorizationLostMessage = (): string =>
  'Apple Music is no longer authorized in this browser. Open Manage music connection to reconnect, then retry.';

/** MusicKit refused to play an authorized, cued song (often a lapsed subscription or region). */
export const appleMusicPlayRejectedMessage = (title: string): string =>
  `Apple Music would not play "${title}". Check that your Apple Music subscription is active, then retry.`;

/**
 * Authorized media-element failure. The banner no longer carries the FairPlay
 * probe word (RF-147): MusicKit plays on legacy FairPlay, so the unprefixed
 * key-system result describes a path it does not use. When a probe ran, its
 * word goes to the console instead.
 */
export function appleMusicPlaybackFailedMessage(title: string): string {
  return `Apple Music playback failed for "${title}".`;
}

/** MusicKit neither reported playing nor resolved play() within the cap (RF-108). */
export const appleMusicPlayNotStartedMessage = (title: string, capMs: number): string =>
  `Apple Music did not start "${title}" within ${Math.round(capMs / 1000)} s. Retry playback.`;

/** A previous queue request was still pending past the settle bound (unchanged wording). */
export const appleMusicQueueStillFinishingMessage = (title: string): string =>
  `The Apple Music player is still finishing a previous queue request for "${title}".`;

const msToSeconds = (ms: number): number => ms / 1000;

/**
 * Which adapter currently owns each shared MusicKit instance's transport. Every
 * track's adapter remote-controls the same singleton, so a superseded adapter
 * (its epoch abandoned mid-prepare/-play by a rapid seek) must NOT stop audio a
 * newer adapter has since claimed and started. Ownership is claimed in play() and
 * only the owner may stop on teardown. Keyed by instance via a WeakMap — never a
 * module global — so it stays correct if a page ever holds more than one instance
 * and never leaks across teardown.
 */
const transportOwners = new WeakMap<MusicKitInstance, AppleMusicAdapter>();

/**
 * One MusicKit setQueue or play() that has not settled yet (RF-108). Neither
 * call can be cancelled, so a cancelled adapter's call keeps running.
 */
interface PendingCall {
  /** Resolves once MusicKit settles the call (play: after any re-asserted pause/stop). Never rejects. */
  readonly settled: Promise<void>;
  /** When its adapter was destroyed with the call still pending; null while live. */
  abandonedAt: number | null;
  /** A cancelled queue request passed the settle bound and no longer blocks. */
  expired: boolean;
}

/**
 * The pending setQueue on each shared instance. A new queue request never
 * overlaps it: the runtime waits (bounded) via `whenIdle()`, and a request
 * that still finds it fails with the Retry error.
 */
const pendingQueues = new WeakMap<MusicKitInstance, PendingCall>();
/**
 * The pending play() on each shared instance. Never waited for: a new play()
 * must reach MusicKit in the same tick to keep the iOS user gesture, so it
 * supersedes the old one (RF-108). Kept for timing lines only.
 */
const pendingPlays = new WeakMap<MusicKitInstance, PendingCall>();
/**
 * Counts setQueue requests per instance. A pending play() whose queue was
 * replaced since must not re-assert pause/stop over the newer queue.
 */
const queueRequests = new WeakMap<MusicKitInstance, number>();

/**
 * Generation guard for the shared MusicKit queue. `setQueue()` is not
 * cancellable: if one adapter is abandoned while MusicKit is still loading, its
 * promise can resolve after a newer adapter has cued the singleton. The newest
 * generation is the only one allowed to finish as a valid cue.
 */
const queueGenerations = new WeakMap<MusicKitInstance, number>();

function claimQueueGeneration(instance: MusicKitInstance): number {
  const generation = (queueGenerations.get(instance) ?? 0) + 1;
  queueGenerations.set(instance, generation);
  return generation;
}

function currentQueueGeneration(instance: MusicKitInstance): number {
  return queueGenerations.get(instance) ?? 0;
}

/** Test seams: MusicKit loading, developer-token fetch, and the queue timeout. */
export interface AppleMusicAdapterHost {
  loadMusicKit?: () => Promise<MusicKitGlobal>;
  loadConfig?: () => Promise<AppleMusicClientConfig>;
  prepareTimeoutMs?: number;
  authorizeTimeoutMs?: number;
  /** Bound, from the cancel, on a cancelled setQueue holding the next start (RF-108). */
  settleWaitMs?: number;
  /** Cap on play() before the first playing state or its resolution (RF-108). */
  playStartCapMs?: number;
  /** Live requires visible preflight consent; preview retains its explicit play consent. */
  requirePreauthorization?: boolean;
}

export class AppleMusicAdapter implements PlaybackAdapter {
  readonly provider = 'apple_music' as const;
  private music: MusicKitGlobal | null = null;
  private instance: MusicKitInstance | null = null;
  private songId: string | null = null;
  private windowStartSeconds = 0;
  /** Pending cue position (seconds) applied by the next play(); see seek(). */
  private cueSeconds = 0;
  private cueDirty = false;
  private started = false;
  private starting = false;
  private destroyed = false;
  private trackTitle = '';
  private queueGeneration: number | null = null;
  private lastPositionMs: number | null = null;
  private finishedReading: TransportReading | null = null;
  /** This adapter's setQueue requests that have not settled; see `whenIdle`. */
  private readonly queueCalls = new Set<PendingCall>();
  /** This adapter's own play() while MusicKit has not settled it. */
  private pendingPlay: PendingCall | null = null;
  /** The last transport command, re-asserted when a pending play() settles. */
  private intent: 'play' | 'pause' | 'stop' = 'stop';
  /**
   * Bumped by prepare, stop and destroy (RF-108, from RF-121 criterion 0). A
   * held playback error is delivered only while this still matches the value
   * captured when MusicKit raised it.
   */
  private attempt = 0;
  /** Resolves the current play()'s start wait when MusicKit first reports playing. */
  private onFirstPlaying: (() => void) | null = null;
  /** Ends the current play()'s start wait as cancelled; destroy() calls it. */
  private onStartCancelled: (() => void) | null = null;
  /** Armed from the start of play(), before any re-cue (RF-187). */
  private startArmed = false;
  /** MusicKit reported playing this start's queue while armed; see onPlayingState. */
  private playingSeenForStart = false;
  /** This start's own queue request has resolved (or it needed none). */
  private cueResolvedForStart = false;
  /** Releases this adapter's hold on the RF-187 rejection listener. */
  private releaseRejectionGuard: (() => void) | null = null;
  /**
   * Debug-only timing (RF-128), numbered per adapter. A no-op unless timing is
   * on (`?playback-timing=1` for the tab, or the `ritmo-playback-timing`
   * localStorage opt-in; see start-timing.ts). None of these fields change
   * playback.
   */
  private readonly timingPrefix = `[ritmo apple-music #${++adapterSequence}]`;
  private timer: StartTimer = NO_START_TIMER;
  /** Bumped by prepare and destroy, so a late call end keeps its own attempt. */
  private timingAttempt = 0;
  /** MusicKit setQueue/play calls this adapter issued that have not settled (timing on only). */
  private timingInFlight = 0;
  /** play() was issued in this attempt and no 'playing' state has been seen yet. */
  private awaitingFirstPlaying = false;

  // One bound handler pair for this adapter's life, so removeEventListener in
  // destroy() matches the addEventListener in prepare().
  private readonly onStateChange = (event: MusicKitPlaybackEvent): void => {
    if (!this.started || !this.instance || transportOwners.get(this.instance) !== this) return;
    const state = this.transportState(event.state);
    // Capture before notifying the runtime: MusicKit clears time and duration
    // during single-song teardown (paused -> seeking -> ended -> completed).
    this.captureTransport(state);
    this.events.onTransportState?.(state);
    // stop()/destroy() clear started before their own teardown events.
    if (state === 'ended') this.events.onFinish?.();
  };
  private readonly onPlaybackError = (): void => {
    if (this.instance && !this.instance.isAuthorized) {
      this.events.onError?.({ message: appleMusicAuthorizationLostMessage() });
      return;
    }
    // The probe now starts after MusicKit's play(), so a fast media error can
    // arrive first. Wait for its word (bounded by the probe's own timeout)
    // rather than report the bare sentence RF-29 cannot use. The attempt
    // token drops the held error if prepare, stop or destroy started a new
    // attempt meanwhile.
    const attempt = this.attempt;
    const title = this.trackTitle;
    const pending = safariModernAccessInFlight();
    if (!pending) {
      this.reportPlaybackFailed(title);
      return;
    }
    void pending.then(() => {
      if (attempt === this.attempt && !this.destroyed) this.reportPlaybackFailed(title);
    });
  };

  /**
   * Marks the first 'playing' state after play() is issued. On iPhone MusicKit
   * emits it 1.1-1.4 s before its play() promise resolves, and it is what
   * counts as started (RF-108).
   */
  private readonly onPlayingState = (event: MusicKitPlaybackEvent): void => {
    if (this.destroyed || !this.instance) return;
    // Armed before the re-cue (RF-187): a re-cue can start the new queue by
    // itself before play() is issued. A playing state counts for this start
    // only while this adapter's queue request is the newest on the instance,
    // the now-playing item is not another song, and either this start's queue
    // request has resolved or MusicKit is already at this start's cue. While
    // the re-cue is still loading, the previous queue (often the same song on
    // a timeline re-cue) can still report playing at its old position.
    if (
      this.startArmed &&
      this.transportState(event.state) === 'playing' &&
      this.queueGeneration !== null &&
      currentQueueGeneration(this.instance) === this.queueGeneration &&
      this.nowPlayingSong() !== 'other' &&
      (this.cueResolvedForStart || this.atThisCue())
    )
      this.playingSeenForStart = true;
    if (!this.awaitingFirstPlaying) return;
    if (transportOwners.get(this.instance) !== this) return;
    if (this.transportState(event.state) !== 'playing') return;
    this.awaitingFirstPlaying = false;
    this.timer.mark('first-playing-state');
    this.onFirstPlaying?.();
  };

  /**
   * Whether MusicKit's now-playing item is this adapter's song: 'this',
   * 'other', or 'unknown' when MusicKit does not expose it (RF-187).
   */
  private nowPlayingSong(): 'this' | 'other' | 'unknown' {
    const item = (this.instance as (MusicKitInstance & { nowPlayingItem?: NowPlayingItem }) | null)
      ?.nowPlayingItem;
    if (!item || !this.songId) return 'unknown';
    const ids = [item.id, item.playParams?.catalogId, item.playParams?.id].filter(
      (id) => typeof id === 'string',
    );
    if (ids.length === 0) return 'unknown';
    return ids.includes(this.songId) ? 'this' : 'other';
  }

  /**
   * Proof that this start's queue plays, for an "already playing" play()
   * rejection (RF-187): a playing state seen for this start since play() was
   * armed, or MusicKit now playing this song at this start's cue position.
   * The shared instance's state alone never counts: it may describe the
   * previous queue.
   */
  private thisStartIsPlaying(): boolean {
    if (this.playingSeenForStart) return true;
    if (this.transportState() !== 'playing' || this.nowPlayingSong() !== 'this') return false;
    return this.atThisCue();
  }

  /** MusicKit's playhead is at this start's cue (within the start cap). */
  private atThisCue(): boolean {
    const seconds = this.instance?.currentPlaybackTime;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return false;
    const capSeconds = (this.host.playStartCapMs ?? DEFAULT_PLAY_START_CAP_MS) / 1000;
    return seconds >= this.cueSeconds - 1 && seconds <= this.cueSeconds + capSeconds + 1;
  }

  private reportPlaybackFailed(title: string): void {
    const word = safariModernAccessWord();
    if (word) console.info(`${CONSOLE_PREFIX} playback-error modern-access ${word}`);
    this.events.onError?.({ message: appleMusicPlaybackFailedMessage(title) });
  }

  constructor(
    private readonly events: AdapterEvents = {},
    private readonly host: AppleMusicAdapterHost = {},
  ) {}

  /**
   * Configure + authorize MusicKit and cue this track at its window start, so a
   * later play() begins inside the clip with no audible seek from zero. Resolves
   * once the queue is loaded; a load failure (bad/unavailable track, timeout)
   * rejects so preflight/start can surface it instead of hanging the class.
   */
  async prepare(entry: RunPayloadTrackEntry, window: PlaybackWindow): Promise<PlaybackReady> {
    if (this.starting) {
      this.timer.mark('error', 'still-finishing-previous-play (same adapter)');
      throw new Error('Apple Music is still finishing a previous play request.');
    }
    const ref = entry.providerRefs.find((candidate) => candidate.provider === 'apple_music');
    if (!ref) {
      throw new Error(`"${entry.track.title}" has no Apple Music reference.`);
    }
    this.timer = startTimer(this.timingPrefix);
    this.timingAttempt++;
    this.attempt++;
    this.awaitingFirstPlaying = false;
    this.timer.mark('prepare');
    this.destroyed = false;
    this.started = false;
    this.clearEndpoint();
    this.trackTitle = entry.track.title;
    this.songId = ref.providerTrackId;
    this.windowStartSeconds = msToSeconds(window.startMs);
    this.cueSeconds = this.windowStartSeconds;
    this.cueDirty = false;

    await this.configureAndCue(ref.providerTrackId);
    if (this.destroyed) throw new Error('Apple Music player was torn down while loading.');
    return { provider: 'apple_music', classTrackId: entry.classTrackId };
  }

  private async configureAndCue(songId: string): Promise<void> {
    // Before setQueue. MusicKit builds the FairPlay session on the first play
    // of this page, and a cached player keeps whichever session it attached.
    clearSafariModernFairPlay();
    const music = await (this.host.loadMusicKit ?? loadMusicKit)();
    this.timer.mark('musickit-ready');
    if (this.destroyed) return;
    // Reuse the page singleton when it exists (e.g. connected earlier this
    // session) so we skip a redundant configure + token fetch.
    const instance = music.getInstance() ?? (await this.configure(music));
    const signOut = finishAppleSignOut(instance);
    if (signOut) await signOut;
    if (this.destroyed) return;
    // A previous play() (often the last track's, still settling after its
    // first playing state) is not waited for: this start supersedes it, and
    // its late settle cannot act on the newer queue (RF-108).
    if (pendingPlays.has(instance)) this.timer.mark('previous-play-pending');

    // Lazy authorize (the chosen posture): the first prepared track's play
    // gesture also covers Apple's consent surface, and an already-authorized
    // browser resolves immediately. The stored Music-User-Token is server-only
    // and never returned to the client, so the SDK re-establishes it here.
    if (!instance.isAuthorized) {
      if (this.host.requirePreauthorization) {
        throw new Error(
          'Apple Music needs browser authorization. Open Manage music connection and authorize Apple Music before retrying.',
        );
      }
      // Signal the waiting state so the coordinator surfaces a cancellable
      // "waiting for authorization" instead of a frozen `preparing`, and bound
      // the un-cancellable consent with a generous timeout: a blocked/abandoned
      // sheet then rejects to the recoverable-error path rather than hanging.
      this.events.onAwaitingAuthorization?.();
      await this.withTimeout(
        authorizeAppleSession(instance),
        this.host.authorizeTimeoutMs ?? DEFAULT_AUTHORIZE_TIMEOUT_MS,
        `Apple Music authorization didn't complete for "${this.trackTitle}". Try again or reconnect Apple Music.`,
      );
    }
    if (this.destroyed) return;
    this.timer.mark('authorized');

    await this.setQueue(instance, { songs: [songId], startTime: this.cueSeconds }, this.trackTitle);
    if (this.destroyed) return;

    // Bind runtime listeners only once cued: a load failure surfaces as the
    // setQueue rejection above (a 'prepare' error), never a runtime error.
    instance.addEventListener(music.Events.playbackStateDidChange, this.onStateChange);
    instance.addEventListener(music.Events.mediaPlaybackError, this.onPlaybackError);
    instance.addEventListener(music.Events.playbackStateDidChange, this.onPlayingState);
    this.music = music;
    this.instance = instance;
  }

  private async configure(music: MusicKitGlobal): Promise<MusicKitInstance> {
    const config = await (this.host.loadConfig ?? getAppleMusicConfig)();
    this.timer.mark('config-fetched');
    const instance = await configureMusicKit(music, config);
    this.timer.mark('configured');
    return instance;
  }

  async play(): Promise<void> {
    clearSafariModernFairPlay();
    const instance = this.requireInstance();
    // Held only once play() can proceed, so a throw above leaves no hold.
    this.releaseRejectionGuard ??= retainMusicKitRejectionGuard();
    // Armed before the re-cue below, which can start the new queue by itself.
    this.startArmed = true;
    this.playingSeenForStart = false;
    this.cueResolvedForStart = !this.cueDirty;
    // A pre-play seek (mid-track entry) re-cues here, since seekToTime has no
    // now-playing item to seek until playback has started. Bounded like the
    // prepare-time cue so a hung queue-load can't wedge the transition.
    if (this.cueDirty && this.songId) {
      await this.setQueue(
        instance,
        { songs: [this.songId], startTime: this.cueSeconds },
        this.trackTitle,
      );
      this.cueDirty = false;
      this.cueResolvedForStart = true;
    }
    if (this.destroyed) {
      this.startArmed = false;
      throw new Error('Apple Music play was cancelled.');
    }
    // Nothing below yields before MusicKit's play(), so it keeps the iOS user
    // gesture (Next, a timeline tap, Retry). A previous play() still pending
    // (the last track's, settling 1.1-1.4 s after its first playing state) is
    // superseded, not waited for: this play claims the transport, and the old
    // play's late settle re-asserts nothing because its queue was replaced
    // (RF-108).
    if (pendingPlays.has(instance)) this.timer.mark('superseded-previous-play');
    this.starting = true;
    this.clearEndpoint();
    transportOwners.set(instance, this);
    this.intent = 'play';
    const capMs = this.host.playStartCapMs ?? DEFAULT_PLAY_START_CAP_MS;
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    let played: Promise<void> | undefined;
    let cancelledEarly = false;
    // `starting` (which prepare() checks) holds until MusicKit settles this
    // play() or the cap ends, even when destroy() lets the caller go early, so
    // nothing re-cues over a play MusicKit has not settled (RF-187).
    let guardEnded = false;
    const endStartingGuard = () => {
      if (guardEnded) return;
      guardEnded = true;
      clearTimeout(capTimer);
      this.starting = false;
    };
    try {
      let outcome: 'resolved' | 'playing' | 'cap' | 'cancelled';
      try {
        // MusicKit's play() first, with no yield before it: a caller that
        // destroys during play() has to find MusicKit's play still pending,
        // and on iOS the call must keep the user gesture.
        this.timer.mark('play-start');
        this.awaitingFirstPlaying = true;
        const firstPlaying = new Promise<'playing'>((resolve) => {
          this.onFirstPlaying = () => resolve('playing');
        });
        // destroy() ends the wait at once as cancelled rather than at the cap.
        const cancelled = new Promise<'cancelled'>((resolve) => {
          this.onStartCancelled = () => resolve('cancelled');
        });
        const playEnd = this.timedCall('play-end');
        played = instance.play();
        // MusicKit may settle this play well after the track counts as
        // started; pause/stop/seek meanwhile are made safe against it.
        this.trackPlay(instance, played);
        // Debug timing only: logs when MusicKit settles this play, including
        // after this adapter was cancelled. The handlers never change outcome.
        if (playEnd)
          played.then(
            () => playEnd('ok'),
            () => playEnd('rejected'),
          );
        // Then the FairPlay probe, never awaited here. It resolves to a word,
        // never rejects, and returns null on iOS Safari (RF-147) and on
        // browsers without legacy WebKitMediaKeys. The word goes to the console.
        void probeSafariModernFairPlayAccess();
        // Started is the first of: MusicKit's first playing state, or play()
        // resolving. Neither within the cap is a Retry error (RF-108).
        const cap = new Promise<'cap'>((resolve) => {
          capTimer = setTimeout(() => {
            resolve('cap');
            if (cancelledEarly) endStartingGuard();
          }, capMs);
        });
        // After a mid-track re-cue (set-queue-start (again)) MusicKit can reject
        // play() with "called without a previous stop() or pause() call" when
        // it is already starting the new queue itself (RF-187). The rejection is
        // no proof either way, and the shared instance's current state could
        // still describe the previous queue. So it counts as started only on
        // this start's own evidence: the first playing state MusicKit reports
        // after this play() (issued once this adapter's queue request settled
        // and it owns the transport). Without it the start ends at the cap with
        // the Retry error, or at once as cancelled on destroy(). The evidence
        // is armed before any re-cue, since a re-cue can start the queue by
        // itself before play() (thisStartIsPlaying).
        const playedOutcome = played.then(
          () => 'resolved' as const,
          (cause: unknown) => {
            if (!isMusicKitAlreadyPlayingRejection(cause)) throw cause;
            const playing = this.thisStartIsPlaying();
            this.timer.mark(
              'play-rejected-already-playing',
              playing ? 'handled, this queue playing' : 'handled, waiting for playing',
            );
            return playing ? ('playing' as const) : firstPlaying;
          },
        );
        outcome = await Promise.race([playedOutcome, firstPlaying, cap, cancelled]);
      } catch (cause) {
        if (this.destroyed) throw cause;
        // MusicKit rejects with codes such as UNAUTHORIZED or CONTENT_RESTRICTED;
        // the instructor gets a sentence and an action instead of the raw code.
        throw new Error(
          instance.isAuthorized
            ? appleMusicPlayRejectedMessage(this.trackTitle)
            : appleMusicAuthorizationLostMessage(),
          { cause },
        );
      }
      if (this.destroyed || outcome === 'cancelled') {
        cancelledEarly = outcome === 'cancelled';
        throw new Error('Apple Music play was cancelled.');
      }
      if (outcome === 'cap') {
        this.timer.mark('error', `play-not-started-within ${capMs}ms`);
        throw new Error(appleMusicPlayNotStartedMessage(this.trackTitle, capMs));
      }
      this.timer.mark('started', outcome === 'playing' ? 'first-playing-state' : 'play-resolved');
      this.started = true;
    } finally {
      this.awaitingFirstPlaying = false;
      this.startArmed = false;
      this.onFirstPlaying = null;
      this.onStartCancelled = null;
      if (cancelledEarly && played) {
        played.then(endStartingGuard, endStartingGuard);
      } else {
        endStartingGuard();
      }
    }
  }

  /** Register this adapter's play() until MusicKit settles it. */
  private trackPlay(instance: MusicKitInstance, raw: Promise<void>): void {
    const queueRequest = queueRequests.get(instance) ?? 0;
    const call: PendingCall = {
      settled: raw
        .then(
          () => undefined,
          () => undefined,
        )
        .then(() => this.afterPlaySettled(instance, queueRequest))
        .catch(() => undefined)
        .finally(() => {
          if (pendingPlays.get(instance) === call) pendingPlays.delete(instance);
          if (this.pendingPlay === call) this.pendingPlay = null;
        }),
      abandonedAt: null,
      expired: false,
    };
    pendingPlays.set(instance, call);
    this.pendingPlay = call;
  }

  /**
   * Runs once MusicKit settles this adapter's play(). A play that resolves
   * after a pause, stop or destroy may leave audio running, so the last
   * command is applied again (RF-108). Nothing is re-asserted once a newer
   * setQueue replaced this play's queue, or another adapter owns the transport.
   */
  private async afterPlaySettled(instance: MusicKitInstance, queueRequest: number): Promise<void> {
    const owner = transportOwners.get(instance);
    const replaced = (queueRequests.get(instance) ?? 0) !== queueRequest;
    if (replaced || (owner && owner !== this)) {
      if (owner === this) transportOwners.delete(instance);
      return;
    }
    try {
      if (this.destroyed || this.intent === 'stop') {
        this.timer.mark('re-stop-after-play-settled');
        await instance.stop();
      } else if (this.intent === 'pause') {
        this.timer.mark('re-pause-after-play-settled');
        await instance.pause();
      }
    } catch {
      /* Provider teardown is best-effort. */
    }
    if (this.destroyed && transportOwners.get(instance) === this) transportOwners.delete(instance);
  }

  /** Register one setQueue request on the shared instance and on this adapter. */
  private trackQueue(instance: MusicKitInstance, raw: Promise<unknown>): PendingCall {
    const call: PendingCall = {
      settled: raw
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => {
          if (pendingQueues.get(instance) === call) pendingQueues.delete(instance);
          this.queueCalls.delete(call);
        }),
      abandonedAt: null,
      expired: false,
    };
    pendingQueues.set(instance, call);
    this.queueCalls.add(call);
    return call;
  }

  private settleWaitMs(): number {
    return this.host.settleWaitMs ?? DEFAULT_SETTLE_WAIT_MS;
  }

  /** Resolves `true` when `work` settles, `false` after `ms`. */
  private settledOrBound(work: Promise<void>, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, ms));
    });
    return Promise.race([work.then(() => true), bound]).finally(() => clearTimeout(timer));
  }

  /**
   * Settle signal for the runtime (RF-108): resolves once every setQueue this
   * adapter issued has settled, or the settle bound has passed since its
   * cancel. That is the single bounded wait before the next start; a queue
   * request past the bound is marked expired so the next one supersedes it.
   * Pending play() calls are not included: the next start never waits for
   * them (it supersedes them to keep the iOS gesture). Null when nothing is
   * pending.
   */
  whenIdle(): Promise<void> | null {
    if (this.queueCalls.size === 0) return null;
    const timer = this.timer;
    const waits = [...this.queueCalls].map(async (call) => {
      const from = call.abandonedAt ?? Date.now();
      const settled = await this.settledOrBound(
        call.settled,
        from + this.settleWaitMs() - Date.now(),
      );
      if (!settled) call.expired = true;
      timer.mark(
        'next-start-released',
        `${Math.round(Date.now() - from)}ms after cancel (${settled ? 'settled' : 'bound'})`,
      );
    });
    return Promise.all(waits).then(() => undefined);
  }

  /**
   * Debug timing only: when timing is on, returns the end logger for one
   * MusicKit call, capturing its clock and attempt as the call is issued, so a
   * late end stays on its original clock and keeps "(cancelled adapter)" even
   * if this adapter is re-prepared. Returns null when timing is off.
   */
  private timedCall(step: string): ((outcome: string) => void) | null {
    const timer = this.timer;
    if (timer === NO_START_TIMER) return null;
    const attempt = this.timingAttempt;
    const startedAt = timingNow();
    this.timingInFlight++;
    return (outcome) => {
      this.timingInFlight--;
      const cancelled = this.destroyed || this.timingAttempt !== attempt;
      const tookMs = Math.round(timingNow() - startedAt);
      timer.mark(step, `${outcome} took ${tookMs}ms${cancelled ? ' (cancelled adapter)' : ''}`);
    };
  }

  /**
   * Pause now, never behind a pending play() (Pause is a gesture). If MusicKit
   * settles that play() later, the pause is applied again (RF-108).
   */
  async pause(): Promise<void> {
    const instance = this.requireInstance();
    this.intent = 'pause';
    await instance.pause();
  }

  /**
   * Read MusicKit's own transport status. This is the provider whose silent
   * death this project has actually observed: on 2026-07-06 MusicKit authorized,
   * loaded the track, set `nowPlayingItem` with the full duration, logged zero
   * errors, and then stalled at `readyState 0` under background throttling
   * (`ritmofit_dev_plan/HISTORY.md`). `playbackState` distinguishes that from
   * playing; the adapter had simply never read it.
   *
   * `playing` is asserted only against a state we can positively identify.
   * Anything else — `stalled`, `waiting`, a code we have no name for — is
   * reported as not playing, which is a claim the observer records rather than
   * acts on. Where the state cannot be resolved at all, this returns null and
   * the instance is exempt, since inventing a verdict is the failure mode the
   * F-05 "0 tracks" bug was made of.
   */
  private transportState(state = this.instance?.playbackState): TransportState {
    const states = this.music?.PlaybackStates;
    if (!states || state == null) return 'unknown';
    if (state === states.playing) return 'playing';
    if (state === states.completed || state === states.ended) return 'ended';
    if (state === states.paused || state === states.stopped) return 'paused';
    if (
      state === states.stalled ||
      state === states.waiting ||
      state === states.loading ||
      state === states.seeking
    )
      return 'buffering';
    return 'unknown';
  }
  async getTransport(): Promise<TransportReading> {
    // Read state and position together, without yielding between SDK reads.
    return this.captureTransport(this.transportState());
  }

  private captureTransport(state: TransportState): TransportReading {
    const instance = this.instance;
    if (!instance || this.destroyed || !this.started || transportOwners.get(instance) !== this)
      return { state: 'unknown', positionMs: null };
    if (this.finishedReading) return this.finishedReading;

    const seconds = instance.currentPlaybackTime;
    const positionMs =
      typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0
        ? Math.round(seconds * 1000)
        : null;
    if (state === 'ended') {
      // Duration is not proof of reaching the endpoint. Retain the latest
      // observed playhead through MusicKit's reset; never invent a full-song end.
      this.finishedReading = {
        state,
        positionMs: positionMs != null && positionMs > 0 ? positionMs : this.lastPositionMs,
      };
      return this.finishedReading;
    }
    // MusicKit can reset the playhead to 0 and emit paused again before ended.
    // That zero is not an endpoint. Keep the latest positive playhead so ended
    // can fall back to it; an explicit seek/stop/replay still clears the cache.
    if ((state === 'playing' || state === 'paused') && positionMs != null && positionMs > 0)
      this.lastPositionMs = positionMs;
    return { state, positionMs };
  }

  private clearEndpoint(): void {
    this.lastPositionMs = null;
    this.finishedReading = null;
  }

  async getLiveness(): Promise<LivenessReading | null> {
    const instance = this.instance;
    const states = this.music?.PlaybackStates;
    if (!instance || !states || this.destroyed || !this.started) return null;
    if (transportOwners.get(instance) !== this) return null;

    const seconds = instance.currentPlaybackTime;
    const state = instance.playbackState;
    if (typeof seconds !== 'number' || typeof state !== 'number') return null;
    if (typeof states.playing !== 'number') return null;

    return { positionMs: Math.round(seconds * 1000), playing: state === states.playing };
  }

  async seek(providerMs: number): Promise<void> {
    const instance = this.requireInstance();
    this.clearEndpoint();
    const seconds = msToSeconds(providerMs);
    if (this.started) {
      // A live seek during a pending play() runs once MusicKit settles it, so
      // the play cannot land on top of it (RF-108). seekToTime needs no gesture.
      const pending = this.pendingPlay;
      if (pending) await this.settledOrBound(pending.settled, this.settleWaitMs());
      if (this.destroyed || this.instance !== instance) return;
      await instance.seekToTime(seconds);
    } else {
      // Defer to play()'s re-cue: a pre-play seekToTime has no now-playing item.
      this.cueSeconds = seconds;
      this.cueDirty = true;
    }
  }

  /** Halt audio and re-cue the window start (stop ≠ destroy: re-playable). */
  async stop(): Promise<void> {
    const instance = this.requireInstance();
    // Clear started (so a stop-induced completed/ended is not read as a finish)
    // and release transport ownership before halting.
    this.started = false;
    this.attempt++;
    this.intent = 'stop';
    this.clearEndpoint();
    if (transportOwners.get(instance) === this) transportOwners.delete(instance);
    await instance.stop();
    this.cueSeconds = this.windowStartSeconds;
    this.cueDirty = true;
  }

  destroy(): void {
    // Debug timing only: a cancel interrupts a MusicKit call; a normal teardown
    // (after a track finished, or between tracks) does not.
    this.timer.mark(this.timingInFlight > 0 ? 'cancelled' : 'destroyed');
    // A start still waiting on MusicKit ends now as cancelled (RF-187).
    this.onStartCancelled?.();
    this.releaseRejectionGuard?.();
    this.releaseRejectionGuard = null;
    this.timingAttempt++;
    this.attempt++;
    this.awaitingFirstPlaying = false;
    this.destroyed = true;
    this.started = false;
    this.intent = 'stop';
    this.clearEndpoint();
    // Calls MusicKit is still running are now cancelled: the settle bound for
    // the next start runs from this moment (RF-108).
    const now = Date.now();
    for (const call of this.queueCalls) call.abandonedAt ??= now;
    if (this.pendingPlay) this.pendingPlay.abandonedAt ??= now;
    const instance = this.instance;
    const music = this.music;
    if (instance && music) {
      try {
        instance.removeEventListener(music.Events.playbackStateDidChange, this.onStateChange);
        instance.removeEventListener(music.Events.mediaPlaybackError, this.onPlaybackError);
        instance.removeEventListener(music.Events.playbackStateDidChange, this.onPlayingState);
        // Only halt audio if this adapter still owns the shared transport. A
        // superseded adapter (abandoned mid-prepare/-play by a rapid seek) must
        // never stop the newer adapter that has since claimed and started the
        // singleton — but an owner abandoned into a silence gap must stop, so
        // the ownership check keeps both cases correct without tearing the
        // singleton down. An owner whose play() is still pending keeps
        // ownership until it settles, so `afterPlaySettled` stops it again.
        if (transportOwners.get(instance) === this) {
          if (!this.pendingPlay) transportOwners.delete(instance);
          void instance.stop().catch(() => {});
        }
      } catch {
        // Best-effort teardown — the next setQueue/play supersedes any audio.
      }
    }
    if (
      instance &&
      this.queueGeneration !== null &&
      currentQueueGeneration(instance) === this.queueGeneration
    ) {
      claimQueueGeneration(instance);
    }
    this.queueGeneration = null;
    this.instance = null;
    this.music = null;
  }

  private requireInstance(): MusicKitInstance {
    if (!this.instance || this.destroyed) {
      throw new Error('Apple Music player is not prepared.');
    }
    return this.instance;
  }

  /**
   * Bound the queue-load step so a hung SDK rejects instead of wedging class
   * start, under the tight `prepareTimeoutMs`. Human consent (`authorize()`) is
   * bounded separately by the far more generous `authorizeTimeoutMs`. It never
   * overlaps a previous queue request: the runtime has already waited for a
   * cancelled one (bounded, via `whenIdle`), so one still pending here is
   * either past its bound (superseded, then the Retry error) or a live
   * owner's (the Retry error, as before) (RF-108).
   */
  private async setQueue(
    instance: MusicKitInstance,
    options: MusicKitSetQueueOptions,
    title: string,
  ): Promise<void> {
    const previous = pendingQueues.get(instance);
    if (previous) {
      const pastBound =
        previous.expired ||
        (previous.abandonedAt !== null && Date.now() >= previous.abandonedAt + this.settleWaitMs());
      // Past the bound the old request stops blocking, so Retry can queue; a
      // late result is still rejected by the generation guard.
      if (pastBound) pendingQueues.delete(instance);
      this.timer.mark(
        'error',
        `still-finishing-previous-queue${pastBound ? ' (past bound, released)' : ''}`,
      );
      throw new Error(appleMusicQueueStillFinishingMessage(title));
    }

    const generation = claimQueueGeneration(instance);
    this.queueGeneration = generation;
    queueRequests.set(instance, (queueRequests.get(instance) ?? 0) + 1);
    this.timer.mark('set-queue-start');
    const queueEnd = this.timedCall('set-queue-end');
    const raw = instance.setQueue(options);
    const call = this.trackQueue(instance, raw);
    // Debug timing only: logs when MusicKit settles this request, including
    // after a timeout or after this adapter was cancelled.
    if (queueEnd)
      raw.then(
        () => queueEnd('ok'),
        () => queueEnd('rejected'),
      );
    const queued = raw.then((result) => {
      if (this.destroyed || currentQueueGeneration(instance) !== generation) {
        throw new Error(`The Apple Music queue request for "${title}" was superseded.`);
      }
      return result;
    });

    try {
      await this.withTimeout(
        queued,
        this.host.prepareTimeoutMs ?? DEFAULT_PREPARE_TIMEOUT_MS,
        `The Apple Music player timed out loading "${title}".`,
      );
    } catch (cause) {
      // MusicKit's setQueue can hang without ever settling (iPhone Safari,
      // RF-123). After the timeout, release this request's lock so Retry
      // playback can queue again. If the hung request settles later, the
      // generation guard rejects its result.
      if (pendingQueues.get(instance) === call) pendingQueues.delete(instance);
      this.queueCalls.delete(call);
      throw cause;
    }
  }

  private async withTimeout<T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Registry entry for the runtime coordinator. */
export const appleMusicAdapterFactory: AdapterFactory = (events) => new AppleMusicAdapter(events);

/** Live never opens provider consent from an unattended track transition. */
export const preauthorizedAppleMusicAdapterFactory: AdapterFactory = (events) =>
  new AppleMusicAdapter(events, { requirePreauthorization: true });
