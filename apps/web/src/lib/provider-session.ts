import type { Provider } from '@ritmofit/shared';
import type { MusicKitInstance } from './musickit.js';

// Register only while a Spotify device is being created or held. Signing out
// must never load the SDK or create a device just to disconnect it.
let stopSpotify: (() => void) | undefined;

export function setSpotifySessionTeardown(stop?: () => void) {
  stopSpotify = stop;
}

const APPLE_SIGN_OUT = 'ritmo.apple-music.sign-out';
let appleSession = 0;
let needsAppleSignOut = false;
let signingOut: Promise<void> | undefined;
let pendingConsents = 0;
let cancelledConsents = 0;

// The MusicKit consent sheet cannot be cancelled from JS. A reload discards
// its page-level singleton; keep the sign-out marker for the replacement page.
export class AppleConsentReloadRequired extends Error {
  constructor() {
    super(
      'Close the previous Apple Music sign-in window and reload this page before connecting again.',
    );
  }
}

function rememberAppleSignOut(needed: boolean) {
  needsAppleSignOut = needed;
  try {
    if (needed) localStorage.setItem(APPLE_SIGN_OUT, '1');
    else localStorage.removeItem(APPLE_SIGN_OUT);
  } catch {
    // The page-local flag still protects this session when storage is blocked.
  }
}

/** MusicKit can restore an old grant after a reload. Finish a pending sign-out
 * before any caller trusts isAuthorized, without fetching the SDK on Sign out. */
export function finishAppleSignOut(
  instance: Pick<MusicKitInstance, 'unauthorize' | 'isAuthorized'>,
) {
  if (cancelledConsents > 0) throw new AppleConsentReloadRequired();
  return clearAppleGrant(instance);
}

function clearAppleGrant(instance: Pick<MusicKitInstance, 'unauthorize' | 'isAuthorized'>) {
  if (signingOut) return signingOut;
  if (!needsAppleSignOut) {
    try {
      if (localStorage.getItem(APPLE_SIGN_OUT) !== '1') return;
    } catch {
      return;
    }
  }
  if (!instance.isAuthorized) {
    if (cancelledConsents === 0) rememberAppleSignOut(false);
    return;
  }
  signingOut = Promise.resolve()
    .then(() => instance.unauthorize())
    .then(() => {
      if (cancelledConsents === 0) rememberAppleSignOut(false);
    })
    .finally(() => {
      signingOut = undefined;
    });
  return signingOut;
}

export async function authorizeAppleSession(
  instance: Pick<MusicKitInstance, 'authorize' | 'unauthorize' | 'isAuthorized'>,
) {
  const session = appleSession;
  const cleanup = finishAppleSignOut(instance);
  if (cleanup) {
    await cleanup;
    throw new Error('Browser sign-out finished. Tap again to authorize Apple Music.');
  }
  pendingConsents++;
  try {
    const token = await instance.authorize();
    if (session !== appleSession) {
      // Consent can complete after the sign-out. Discard that token as well.
      rememberAppleSignOut(true);
      await instance.unauthorize();
      throw new Error('Apple Music authorization was cancelled.');
    }
    return token;
  } finally {
    pendingConsents--;
    if (session !== appleSession) cancelledConsents--;
  }
}

/** The local half of an explicit Disconnect, or both services on Sign out. */
export function endProviderSession(provider?: Provider) {
  if (!provider || provider === 'spotify') stopSpotify?.();
  if (!provider || provider === 'apple_music') {
    appleSession++;
    cancelledConsents = pendingConsents;
    rememberAppleSignOut(true);
    try {
      const instance = window.MusicKit?.getInstance();
      if (instance) return clearAppleGrant(instance);
    } catch {
      // Retry when MusicKit is next configured, including after a reload.
    }
  }
}
