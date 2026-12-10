/**
 * Better Auth wiring (decision D2a) — email/password now, Apple/Google when keys exist.
 *
 * Built per request via `createAuth(env)` because the D1 binding and secrets live on
 * `env`, not at module load (the Workers constraint). Better Auth's own routes are
 * mounted at `/api/auth/*` in `index.ts`; this module only constructs the instance.
 *
 * Field mapping keeps the shared contract intact: Better Auth's `name` / `image`
 * fields are stored in our `display_name` / `image_url` columns, so `userSchema`
 * (displayName / imageUrl) never changes. Apple **Sign-in** here is entirely separate
 * from Apple **Music** (M2) — different credentials, different milestone.
 */
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { createDb } from './db.js';
import { users, sessions, accounts, verifications, rateLimits } from '../db/schema.js';
import type { Env } from './types.js';
import { sendEmail, actionEmail } from './email.js';
import { signAppleJwt } from './apple-jwt.js';

export function betaAllowedEmails(value: string | undefined): Set<string> {
  return new Set(
    (value ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Account creation is open only for local HTTP development or an explicitly
 * allowlisted private-beta email. HTTPS environments fail closed when the secret is
 * absent so a configuration mistake cannot silently turn the beta into public signup.
 */
export function canCreateBetaAccount(
  env: Pick<Env, 'BETTER_AUTH_URL' | 'BETA_ALLOWED_EMAILS' | 'MOCK_PROVIDERS'>,
  email: string,
): boolean {
  // Local browser smoke can create throwaway users without weakening the invite
  // boundary on any remotely reachable origin. MOCK_PROVIDERS controls music seams;
  // it must never act as an account-creation override.
  if (betaAccessMode(env) === 'open') return true;
  return betaAllowedEmails(env.BETA_ALLOWED_EMAILS).has(email.trim().toLowerCase());
}

/**
 * What the account-creation gate is *actually* doing right now, so the sign-in
 * surface can stop asserting "New accounts require an invitation" in an
 * environment where nothing requires one (design audit 2026-07-24, P1-05).
 *
 * This reports the same condition `canCreateBetaAccount` enforces — it does not
 * introduce a second rule. `open` is only ever reachable on a localhost origin
 * with no allowlist configured; every HTTPS environment reports `invite_only`,
 * and one with an empty allowlist fails closed, exactly as before.
 */
export function betaAccessMode(
  env: Pick<Env, 'BETTER_AUTH_URL' | 'BETA_ALLOWED_EMAILS'>,
): 'open' | 'invite_only' {
  const authUrl = new URL(env.BETTER_AUTH_URL);
  const isLocalhost = ['localhost', '127.0.0.1', '::1'].includes(authUrl.hostname);
  return isLocalhost && !env.BETA_ALLOWED_EMAILS ? 'open' : 'invite_only';
}

export function hasAppleSignInConfig(env: Env): boolean {
  return Boolean(
    env.APPLE_CLIENT_ID &&
    (env.APPLE_CLIENT_SECRET || (env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY)),
  );
}

async function appleClientSecret(env: Env): Promise<string> {
  if (env.APPLE_CLIENT_SECRET) return env.APPLE_CLIENT_SECRET;
  if (!env.APPLE_CLIENT_ID || !env.APPLE_TEAM_ID || !env.APPLE_KEY_ID || !env.APPLE_PRIVATE_KEY) {
    throw new Error('Sign in with Apple is not fully configured.');
  }
  return signAppleJwt({
    teamId: env.APPLE_TEAM_ID,
    keyId: env.APPLE_KEY_ID,
    privateKey: env.APPLE_PRIVATE_KEY,
    audience: 'https://appleid.apple.com',
    subject: env.APPLE_CLIENT_ID,
  });
}

/** Better Auth's sign-out route as mounted in `index.ts`. */
export const SIGN_OUT_PATH = '/api/auth/sign-out';

/**
 * Let a native client's sign-out pass Better Auth's origin check (audit AUD-009,
 * RF-177).
 *
 * Better Auth refuses any cookie-bearing POST whose `Origin` (or `Referer`) is
 * missing or untrusted (`MISSING_OR_NULL_ORIGIN`, 403). That check is CSRF defence:
 * it stops a page on another site from making the user's *browser* send its ambient
 * cookie. The iOS app's URLSession sends no `Origin`, so its sign-out was refused,
 * the error was swallowed, and the server session stayed valid until expiry.
 *
 * Trust boundary. The origin check only means something for browsers, which attach
 * cookies the page author never sees. A non-browser client holds its cookie itself
 * and can put any `Origin` it likes on a request, so the check neither protects nor
 * restricts it. This helper therefore stamps the server's own origin onto a request
 * only when it cannot be a browser-made cross-site request, and only for sign-out:
 *
 * - `POST` to exactly `/api/auth/sign-out`: no other auth route changes, so sign-in,
 *   password, account-linking and every other cookie-bearing POST keep the check;
 * - no `Origin` and no `Referer`: every current browser sends `Origin` on a
 *   cross-origin POST (as `null` when privacy settings hide it, which is refused);
 * - no `Sec-Fetch-Site`, `Sec-Fetch-Mode` or `Sec-Fetch-Dest`: browsers send fetch
 *   metadata on every request, native URLSession does not;
 * - `Content-Type: application/json`: a cross-site page can only send that through
 *   `fetch`, which forces a CORS preflight that carries `Origin` (and this Worker's
 *   CORS allows only our own web origins). HTML forms cannot send it.
 *
 * Even if all four were somehow forged by a browser, the worst outcome is logging a
 * user out (sign-out has no other effect). Requests that already carry an `Origin`
 * are passed through untouched and validated by Better Auth as before.
 */
export function withNativeSignOutOrigin(
  request: Request,
  env: Pick<Env, 'BETTER_AUTH_URL'>,
): Request {
  if (request.method !== 'POST') return request;
  if (new URL(request.url).pathname !== SIGN_OUT_PATH) return request;
  const headers = request.headers;
  const browserMarkers = [
    'origin',
    'referer',
    'sec-fetch-site',
    'sec-fetch-mode',
    'sec-fetch-dest',
  ];
  if (browserMarkers.some((name) => headers.has(name))) return request;
  const contentType = headers.get('content-type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(contentType)) return request;

  const stamped = new Headers(headers);
  stamped.set('origin', new URL(env.BETTER_AUTH_URL).origin);
  return new Request(request, { headers: stamped });
}

export function createAuth(env: Env) {
  const db = createDb(env);

  // A provider is enabled only when both halves of its credential pair are set,
  // so local dev boots with email/password and zero external secrets.
  const socialProviders = {
    ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
      : {}),
    ...(hasAppleSignInConfig(env)
      ? {
          apple: async () => ({
            clientId: env.APPLE_CLIENT_ID!,
            clientSecret: await appleClientSecret(env),
            // Native iOS Sign in with Apple issues ID tokens whose audience is the
            // app bundle id (not the web Services ID). Declaring it lets Better Auth
            // accept tokens posted from the iOS client to /sign-in/social.
            appBundleIdentifier: 'studio.ritmofit.RitmoFit',
          }),
        }
      : {}),
  };

  return betterAuth({
    // Typed API errors retain their Better Call responses; unexpected failures reach Hono.
    onAPIError: { throw: true },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.WEB_ORIGIN ?? 'http://localhost:5173', 'https://ritmofit.studio'],
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      // Map Better Auth's singular model names onto our plural Drizzle tables.
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        rateLimit: rateLimits,
      },
    }),
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!canCreateBetaAccount(env, user.email)) {
              throw APIError.from('FORBIDDEN', {
                code: 'BETA_INVITE_REQUIRED',
                message: 'Ritmo Studio is currently available by invitation only.',
              });
            }
            return { data: user };
          },
        },
      },
    },
    // Map Better Auth's `name` / `image` fields onto our existing columns.
    user: { fields: { name: 'displayName', image: 'imageUrl' } },
    emailAndPassword: {
      enabled: true,
      revokeSessionsOnPasswordReset: true,
      // B1 — password reset. Better Auth builds `url` (routes through its own
      // handler, then redirects to the SPA's /reset-password with the token).
      sendResetPassword: async ({ user, url }) => {
        const { html, text } = actionEmail({
          heading: 'Reset your Ritmo Studio password',
          intro: `Someone (hopefully you) asked to reset the password for ${user.email}. This link expires in 1 hour.`,
          buttonLabel: 'Reset password',
          url,
          footer: "If you didn't request this, you can safely ignore this email.",
        });
        await sendEmail(env, {
          to: user.email,
          subject: 'Reset your Ritmo Studio password',
          html,
          text,
        });
      },
    },
    // B2 — email verification. Sent on sign-up but NOT required to sign in
    // (send-don't-block posture); tighten with requireEmailVerification later.
    emailVerification: {
      sendOnSignUp: true,
      sendVerificationEmail: async ({ user, url }) => {
        const { html, text } = actionEmail({
          heading: 'Confirm your email',
          intro: `Welcome to Ritmo Studio! Confirm ${user.email} to secure your account.`,
          buttonLabel: 'Verify email',
          url,
          footer: 'You can keep using Ritmo Studio while this is pending.',
        });
        await sendEmail(env, {
          to: user.email,
          subject: 'Confirm your Ritmo Studio email',
          html,
          text,
        });
      },
    },
    socialProviders,
    // B4 — brute-force / signup-spam protection, state in our D1 `rate_limit`
    // table. Better Auth's auto prod-detection (process.env.NODE_ENV) doesn't fire
    // on Workers, so enable explicitly on the https origin and leave http://localhost
    // dev unthrottled. Defaults are generous; per-endpoint rules tighten auth.
    rateLimit: {
      enabled: env.BETTER_AUTH_URL?.startsWith('https://') ?? false,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-up/email': { window: 3600, max: 10 },
        '/request-password-reset': { window: 3600, max: 5 },
        '/forget-password': { window: 3600, max: 5 },
        '/reset-password': { window: 3600, max: 10 },
      },
    },
    // Key rate limits only by Cloudflare's single trusted visitor-IP header.
    // `X-Forwarded-For` can include client-supplied values before Cloudflare
    // appends to it, so it must not be a fallback for auth throttling.
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
  });
}

export type Auth = ReturnType<typeof createAuth>;
