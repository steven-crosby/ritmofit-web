/**
 * Spotify Web Playback SDK (`https://sdk.scdn.co/spotify-player.js`) loader +
 * page-singleton manager, plus the Connect Web API transport calls.
 *
 * Ritmo Studio owns the class timeline; Spotify owns the audio stream, the
 * subscriber authorization (Premium), and catalog availability (music-providers.md,
 * D19). Nothing here downloads, proxies, caches, decodes, or analyses audio, and
 * the access token is used ONLY to authorize the SDK + start/seek/pause a track —
 * never for catalog lookups or BPM.
 *
 * The SDK is loaded on demand (only when Spotify playback starts) so the
 * third-party script never runs for users who don't play Spotify. The SDK builds
 * ONE browser "device" (a `Spotify.Player`); every track's adapter reuses that
 * singleton, mirroring the MusicKit posture. The player's `getOAuthToken` callback
 * pulls a short-lived token from `GET /providers/spotify/playback-token`; the token
 * lives in memory only, never logged or persisted (AGENTS.md).
 *
 * RUNTIME-UNVERIFIED in CI: a real device + Premium subscriber is required, so the
 * live handshake is exercised by live verification, not the headless suite. The
 * adapter drives this behind host seams so its logic is unit-tested with a fake SDK.
 */
import { setSpotifySessionTeardown } from './provider-session.js';
import type { SpotifyPlaybackToken } from '@ritmofit/shared';
import { SpotifyPlaybackTokenError, getSpotifyPlaybackToken } from './api.js';

const SDK_SRC = 'https://sdk.scdn.co/spotify-player.js';
const PLAYER_NAME = 'Ritmo Studio';
const SPOTIFY_API = 'https://api.spotify.com/v1';
// One quiet retry of a retryable token failure inside the SDK's token callback.
const TOKEN_RETRY_DELAY_MS = 1_500;

/**
 * True when a playback-token failure is temporary (RF-216): the API answered 502
 * (Spotify or network outage during the server refresh), 503 or 429, or the token
 * request never reached the API (`getSpotifyPlaybackToken` reports status 0). A dead
 * grant (409 REAUTH_REQUIRED / NOT_CONNECTED / PLAYBACK_REAUTH_REQUIRED) is not, and
 * still asks for a reconnect. Any other error, including a code bug, is not retryable.
 */
export function isRetryableSpotifyTokenError(err: unknown): boolean {
  return (
    err instanceof SpotifyPlaybackTokenError &&
    (err.status === 0 || err.status === 429 || err.status >= 500)
  );
}

// Whether the SDK token callback's latest failure was temporary; null after a success.
let lastTokenFailureRetryable: boolean | null = null;

/** Lets the adapter word an SDK `authentication_error` as retry, not reconnect. */
export function lastSpotifyTokenFailureWasRetryable(): boolean {
  return lastTokenFailureRetryable === true;
}

/** The Web Playback SDK player state slice the adapter reads (SDK ms units). */
export interface SpotifyPlayerState {
  paused: boolean;
  position: number;
  duration: number;
  track_window: { current_track: { id: string | null; uri: string } | null };
}

export type SpotifyPlayerEvent =
  | 'ready'
  | 'not_ready'
  | 'player_state_changed'
  | 'initialization_error'
  | 'authentication_error'
  | 'account_error'
  | 'playback_error'
  | 'autoplay_failed';

/** The slice of `Spotify.Player` Ritmo Studio drives (official SDK shape). */
export interface SpotifyPlayer {
  connect(): Promise<boolean>;
  activateElement(): Promise<void>;
  disconnect(): void;
  getCurrentState(): Promise<SpotifyPlayerState | null>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  addListener(event: 'ready' | 'not_ready', cb: (payload: { device_id: string }) => void): void;
  addListener(event: 'player_state_changed', cb: (state: SpotifyPlayerState | null) => void): void;
  addListener(
    event:
      | 'initialization_error'
      | 'authentication_error'
      | 'account_error'
      | 'playback_error'
      | 'autoplay_failed',
    cb: (payload: { message: string }) => void,
  ): void;
  /**
   * Remove a listener. A `cb` removes only that handler; omitting it removes all
   * for the event. The player is a page singleton shared across every track's
   * adapter, so teardown MUST pass the specific handler or it would silence the
   * other adapters' listeners too.
   */
  removeListener(event: SpotifyPlayerEvent, cb?: (payload?: unknown) => void): void;
}

export interface SpotifyPlayerConstructorOptions {
  name: string;
  getOAuthToken: (cb: (token: string) => void) => void;
  volume?: number;
}

export interface SpotifyNamespace {
  Player: new (options: SpotifyPlayerConstructorOptions) => SpotifyPlayer;
}

declare global {
  interface Window {
    Spotify?: SpotifyNamespace;
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

let sdkPromise: Promise<SpotifyNamespace> | null = null;

/**
 * Inject the Web Playback SDK script once per page and resolve when its global is
 * ready. The SDK signals readiness by invoking `window.onSpotifyWebPlaybackSDKReady`.
 * A load failure resets the cached promise so a flaky network can retry.
 */
export function loadSpotifySdk(): Promise<SpotifyNamespace> {
  if (window.Spotify) return Promise.resolve(window.Spotify);
  sdkPromise ??= new Promise<SpotifyNamespace>((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => {
      if (window.Spotify) resolve(window.Spotify);
      else {
        sdkPromise = null;
        reject(new Error('Spotify player script loaded without the Web Playback SDK.'));
      }
    };
    const script = document.createElement('script');
    script.src = SDK_SRC;
    script.async = true;
    script.onerror = () => {
      sdkPromise = null;
      script.remove();
      reject(new Error('The Spotify player failed to load.'));
    };
    document.head.appendChild(script);
  });
  return sdkPromise;
}

/** A connected Spotify device: the singleton player + the id the Web API targets. */
export interface SpotifyPlayback {
  player: SpotifyPlayer;
  deviceId: string;
}

/** Test seams: SDK loading, token fetch, the connect timeout, and Web API fetch. */
export interface SpotifyPlaybackHost {
  loadSdk?: () => Promise<SpotifyNamespace>;
  getToken?: () => Promise<SpotifyPlaybackToken>;
  fetchImpl?: typeof fetch;
  connectTimeoutMs?: number;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;

let session: AbortController | null = null;
let device: SpotifyPlayer | null = null;
let playbackPromise: Promise<SpotifyPlayback> | null = null;

/**
 * Build + connect the page-singleton Spotify device once, resolving with its
 * `device_id` when the SDK fires `ready`. Reused by every track's adapter. A
 * connect that never readies (bad token, non-Premium, blocked SDK) rejects after a
 * timeout so `prepare()` surfaces it instead of hanging the class. A failure resets
 * the cache so a later attempt (e.g. after a reconnect) can rebuild the device.
 */
export function getSpotifyPlayback(host: SpotifyPlaybackHost = {}): Promise<SpotifyPlayback> {
  if (playbackPromise) return playbackPromise;
  const getToken = host.getToken ?? getSpotifyPlaybackToken;
  session = new AbortController();
  const { signal } = session;
  setSpotifySessionTeardown(resetSpotifyPlayback);
  const pending = (async () => {
    const sdk = await (host.loadSdk ?? loadSpotifySdk)();
    signal.throwIfAborted();
    const player = new sdk.Player({
      name: PLAYER_NAME,
      getOAuthToken: (cb) => {
        // The SDK calls this on connect and again near each token expiry. A
        // temporary failure gets one quiet retry; if it still fails, the SDK's
        // authentication_error reaches the adapter, which words it as retry or
        // reconnect from `lastSpotifyTokenFailureWasRetryable()` (RF-216).
        const attempt = (retriesLeft: number): void => {
          if (signal.aborted) return;
          void getToken()
            .then((t) => {
              if (signal.aborted) return;
              lastTokenFailureRetryable = null;
              cb(t.accessToken);
            })
            .catch((err: unknown) => {
              if (signal.aborted) return;
              const retryable = isRetryableSpotifyTokenError(err);
              lastTokenFailureRetryable = retryable;
              if (retryable && retriesLeft > 0) {
                setTimeout(() => attempt(retriesLeft - 1), TOKEN_RETRY_DELAY_MS);
              }
            });
        };
        attempt(1);
      },
    });

    device = player;
    const deviceId = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('The Spotify player timed out connecting.')),
        host.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      );
      const stopped = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      signal.addEventListener('abort', stopped, { once: true });
      const finish = (action: () => void) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stopped);
        action();
      };
      player.addListener('ready', ({ device_id }) => finish(() => resolve(device_id)));
      player.addListener('initialization_error', ({ message }) =>
        finish(() => reject(new Error(message || 'Spotify player failed to initialize.'))),
      );
      void player.connect().then(
        (ok) => {
          if (!ok)
            finish(() =>
              reject(new Error('The Spotify player could not connect (Premium required).')),
            );
        },
        (error) => finish(() => reject(error)),
      );
    });
    signal.throwIfAborted();

    return { player, deviceId };
  })();

  // Reset the cache on failure so the next prepare can rebuild the device.
  playbackPromise = pending;
  void pending.catch(() => {
    if (playbackPromise === pending) resetSpotifyPlayback();
  });
  return pending;
}

/** Drop the cached singleton device — used by tests and after a hard teardown. */
export function resetSpotifyPlayback(): void {
  const player = device;
  device = null;
  session?.abort();
  session = null;
  setSpotifySessionTeardown();
  playbackPromise = null;
  lastTokenFailureRetryable = null;
  if (player) {
    invalidateSpotifyActivation(player);
    try {
      player.disconnect();
    } catch {
      console.warn('Spotify device disconnect failed.');
    }
  }
}

/**
 * Start a specific catalog track on our device via the Connect Web API — the SDK
 * has no "load a track" method, so selection goes through
 * `PUT /me/player/play?device_id=…` with the track uri + clip position. Transport
 * after start (pause/resume/seek) uses the SDK player methods directly.
 */
export async function startSpotifyTrack(args: {
  deviceId: string;
  uri: string;
  positionMs: number;
  host?: SpotifyPlaybackHost;
}): Promise<void> {
  const getToken = args.host?.getToken ?? getSpotifyPlaybackToken;
  const fetchImpl = args.host?.fetchImpl ?? fetch;
  const { accessToken } = await getToken();
  const res = await fetchImpl(
    `${SPOTIFY_API}/me/player/play?device_id=${encodeURIComponent(args.deviceId)}`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        uris: [args.uri],
        position_ms: Math.max(0, Math.round(args.positionMs)),
      }),
    },
  );
  // 202/204 are the documented success codes; anything else is a real failure.
  if (!res.ok && res.status !== 202 && res.status !== 204) {
    throw new Error(`Spotify could not start the track (${res.status}).`);
  }
}

const activatedPlayers = new WeakSet<SpotifyPlayer>();
/** Called synchronously by a visible browser-activation button. Never starts a song. */
export function activateSpotifyPlayback(player: SpotifyPlayer): Promise<void> {
  invalidateSpotifyActivation(player);
  const activation = player.activateElement();
  return activation.then(() => {
    activatedPlayers.add(player);
  });
}
export function isSpotifyPlaybackActivated(player: SpotifyPlayer): boolean {
  return activatedPlayers.has(player);
}
export function invalidateSpotifyActivation(player: SpotifyPlayer): void {
  activatedPlayers.delete(player);
}
