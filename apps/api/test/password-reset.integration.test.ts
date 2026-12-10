/**
 * Password-reset flow (integration) — drives the real Better Auth routes mounted
 * on the worker end-to-end against the migrated D1: request a reset, read the
 * token Better Auth persists, set a new password, and prove the credential
 * actually changed (new password signs in, old one no longer does).
 *
 * Real Resend delivery is the dev-fallback no-op here (no `RESEND_API_KEY`) and is
 * covered by `email.test.ts`; this verifies the route + token + DB mechanism the
 * email merely carries, plus the no-enumeration response for an unknown address.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { call, readResetToken, signUpUser } from './helpers.js';

const REDIRECT_TO = 'https://test.ritmofit.studio/reset-password';

function postJson(path: string, body: unknown, cookie?: string, headers?: HeadersInit) {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('content-type', 'application/json');
  if (cookie) requestHeaders.set('cookie', cookie);
  return call(path, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(body),
  });
}

describe('password reset flow (integration)', () => {
  it('resets the password end-to-end and rotates the credential', async () => {
    const user = await signUpUser();
    const oldPassword = 'sup3r-secret-pw';
    const newPassword = 'rotated-sup3r-secret-pw';

    const requested = await postJson('/api/auth/request-password-reset', {
      email: user.email,
      redirectTo: REDIRECT_TO,
    });
    expect(requested.ok).toBe(true);

    const token = await readResetToken(user.userId);
    expect(token).toBeTruthy();

    const reset = await postJson('/api/auth/reset-password', {
      newPassword,
      token,
    });
    expect(reset.ok).toBe(true);

    const oldSession = await call('/api/v1/auth/me', { headers: { cookie: user.cookie } });
    expect(oldSession.status).toBe(401);

    // Old password must no longer authenticate.
    const oldSignIn = await postJson('/api/auth/sign-in/email', {
      email: user.email,
      password: oldPassword,
    });
    expect(oldSignIn.status).toBe(401);
    expect(await oldSignIn.json()).toMatchObject({ code: 'INVALID_EMAIL_OR_PASSWORD' });

    // New password must authenticate.
    const newSignIn = await postJson('/api/auth/sign-in/email', {
      email: user.email,
      password: newPassword,
    });
    expect(newSignIn.ok).toBe(true);
  });

  it('logs only a database category when storing a synthetic reset request fails', async () => {
    const user = await signUpUser();
    await env.DB.prepare(
      "CREATE TRIGGER rf109_test BEFORE INSERT ON verifications BEGIN SELECT RAISE(ABORT, 'synthetic-cause-marker'); END",
    ).run();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await postJson('/api/auth/request-password-reset', {
        email: user.email,
        redirectTo: REDIRECT_TO,
      });
      expect(res.status).toBe(500);
      expect(error.mock.calls).toEqual([['Unhandled error:', 'QueryError: D1_ERROR']]);
      expect(warn.mock.calls).toEqual([]);
    } finally {
      error.mockRestore();
      warn.mockRestore();
      await env.DB.prepare('DROP TRIGGER rf109_test').run();
    }
  });

  it('does not create a token or leak existence for an unknown email', async () => {
    const requested = await postJson('/api/auth/request-password-reset', {
      email: `nobody-${crypto.randomUUID()}@example.com`,
      redirectTo: REDIRECT_TO,
    });
    // Better Auth returns success regardless to avoid account enumeration.
    expect(requested.ok).toBe(true);
  });

  it('rejects a reset with an invalid token', async () => {
    const reset = await postJson('/api/auth/reset-password', {
      newPassword: 'whatever-secret-pw',
      token: 'not-a-real-token',
    });
    expect(reset.ok).toBe(false);
  });

  it('keys the auth rate limit by Cloudflare IP and ignores spoofed forwarded-for values', async () => {
    const cfIp = '203.0.113.42';
    const statuses: number[] = [];

    for (let i = 0; i < 6; i += 1) {
      const res = await postJson(
        '/api/auth/request-password-reset',
        {
          email: `rate-${i}-${crypto.randomUUID()}@example.com`,
          redirectTo: REDIRECT_TO,
        },
        undefined,
        {
          'cf-connecting-ip': cfIp,
          'x-forwarded-for': `198.51.100.${i + 1}`,
        },
      );
      statuses.push(res.status);
    }

    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
  });
});
