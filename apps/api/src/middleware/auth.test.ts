import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { AppEnv } from '../lib/types.js';

const getSession = vi.fn();
vi.mock('../lib/auth.js', () => ({ createAuth: () => ({ api: { getSession } }) }));

const { refreshSession, requireSession, stripSessionCookies } = await import('./auth.js');

const ROUTE_COOKIE = 'route_cookie=1; Path=/';
const user = {
  id: 'u1',
  email: 'u@example.com',
  name: 'U',
  image: null,
  emailVerified: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};
const bindings = {} as AppEnv['Bindings'];

/** Three routers mounted at '/', each with a blanket requireSession, like index.ts. */
function stackedApp() {
  const root = new Hono<AppEnv>();
  for (let i = 0; i < 3; i += 1) {
    const r = new Hono<AppEnv>();
    r.use('*', requireSession);
    if (i === 2) {
      r.get('/thing', (c) => {
        c.header('Set-Cookie', ROUTE_COOKIE, { append: true });
        return c.json({ userId: c.get('userId') });
      });
    }
    root.route('/', r);
  }
  return root;
}

function refreshApp() {
  const app = new Hono<AppEnv>();
  app.post('/session', refreshSession, (c) => c.json(c.get('user')));
  return app;
}

/** Workers types predate Headers.getSetCookie; the Node test runtime has it. */
function setCookiesOf(res: Response): string[] {
  return (res.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
}

describe('requireSession (RF-177, RF-178)', () => {
  beforeEach(() => getSession.mockReset());

  it('resolves once with refresh disabled across stacked routers and keeps the route cookie', async () => {
    getSession.mockResolvedValue({ user, session: {} });
    const res = await stackedApp().request('/thing', {}, bindings);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userId: 'u1' });
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(getSession.mock.calls[0]![0]).toMatchObject({ query: { disableRefresh: true } });
    expect(setCookiesOf(res)).toEqual([ROUTE_COOKIE]);
  });

  it('a 401 carries no Set-Cookie', async () => {
    getSession.mockResolvedValue(null);
    const res = await stackedApp().request('/thing', {}, bindings);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    expect(setCookiesOf(res)).toEqual([]);
  });
});

describe('refreshSession (RF-178, option C)', () => {
  beforeEach(() => getSession.mockReset());

  it('resolves again with refresh enabled after a read-only session lookup', async () => {
    getSession.mockResolvedValue({ user, session: {} });
    const app = new Hono<AppEnv>();
    app.post('/session', requireSession, refreshSession, (c) => c.json(c.get('user')));
    const res = await app.request('/session', { method: 'POST' }, bindings);
    expect(res.status).toBe(200);
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(getSession.mock.calls[0]![0]).toHaveProperty('query.disableRefresh', true);
    expect(getSession.mock.calls[1]![0]).not.toHaveProperty('query');
  });

  it("lets Better Auth refresh and never asks for (or forwards) Better Auth's cookies", async () => {
    getSession.mockResolvedValue({ user, session: {} });
    const res = await refreshApp().request('/session', { method: 'POST' }, bindings);
    expect(res.status).toBe(200);
    const args = getSession.mock.calls[0]![0] as Record<string, unknown>;
    expect(args).not.toHaveProperty('query');
    expect(args).not.toHaveProperty('returnHeaders');
    expect(setCookiesOf(res)).toEqual([]);
  });

  it('a 401 carries no Set-Cookie', async () => {
    getSession.mockResolvedValue(null);
    const res = await refreshApp().request('/session', { method: 'POST' }, bindings);
    expect(res.status).toBe(401);
    expect(setCookiesOf(res)).toEqual([]);
  });
});

describe('versioned REST session-cookie boundary', () => {
  it.each([200, 401])(
    'strips session tokens and keeps unrelated cookies on a %s response',
    async (status) => {
      const keep = [
        'rf_oauth_state=abc; Expires=Wed, 09 Jun 2027 10:18:14 GMT; Path=/',
        'better-auth.session_token_hint=keep; Path=/',
      ];
      const app = new Hono<AppEnv>();
      app.use('/api/v1/*', stripSessionCookies);
      app.get('/api/v1/example', () => {
        const headers = new Headers({ 'X-Test': 'kept' });
        for (const cookie of [
          keep[0]!,
          '__Secure-better-auth.session_token=renewed; Path=/; Secure',
          'better-auth.session_token=; Max-Age=0; Path=/',
          '__Host-better-auth.session_token=renewed; Path=/; Secure',
          keep[1]!,
        ])
          headers.append('Set-Cookie', cookie);
        return new Response('same body', { status, headers });
      });

      const res = await app.request('/api/v1/example', {}, bindings);
      expect(setCookiesOf(res)).toEqual(keep);
      expect(res.status).toBe(status);
      expect(res.headers.get('X-Test')).toBe('kept');
      expect(await res.text()).toBe('same body');
    },
  );
});
