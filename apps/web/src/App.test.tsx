// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { endProviderSession } from './lib/provider-session.js';
import { getMe } from './lib/api.js';
import { App } from './App.js';
import { redirectLegacyAuthIntent } from './lib/app-route.js';
import { resetSessionGuardForTests, setLiveActive, signOutByUser } from './lib/session-guard.js';

// Signed-out session so the root path resolves to MarketingPage (D15), not Dashboard.
// The components import the client at module load.
vi.mock('./lib/provider-session.js');
const sessionState = vi.hoisted(() => ({
  data: null as null | { user: { id: string; name: string; email: string } },
  isPending: false,
}));

vi.mock('./lib/auth-client.js', () => ({
  API_BASE_URL: '',
  authClient: { useSession: () => sessionState, signOut: vi.fn(async () => undefined) },
}));

// The real Dashboard needs the whole API; the gate only cares that it stays mounted.
const dashboardMounts = vi.hoisted(() => ({ count: 0 }));
vi.mock('./components/Dashboard.js', async () => {
  const { useEffect } = await import('react');
  return {
    Dashboard: ({ sessionLost }: { sessionLost?: boolean }) => {
      useEffect(() => {
        dashboardMounts.count += 1;
      }, []);
      return (
        <div data-testid="dashboard">
          Live running{sessionLost ? ' · Signed out. Finish the class, then sign in.' : ''}
        </div>
      );
    },
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  cleanup();
  sessionState.data = null;
  sessionState.isPending = false;
  dashboardMounts.count = 0;
  resetSessionGuardForTests();
  window.history.pushState({}, '', '/');
});

const signedIn = { user: { id: 'u1', name: 'Steven', email: 's@example.test' } };

describe('App path routing', () => {
  it('renders a 404 view for an unknown path', () => {
    window.history.pushState({}, '', '/totally-unknown');
    render(<App />);
    expect(screen.getByText(/404 · safe return/i)).toBeTruthy();
    expect(screen.getByText(/does not exist/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: /back to ritmo studio/i }).getAttribute('href')).toBe(
      '/',
    );
  });

  it('renders the app (MarketingPage when signed out) at the root path', () => {
    window.history.pushState({}, '', '/');
    render(<App />);
    expect(screen.queryByText(/404 · safe return/i)).toBeNull();
  });

  it('preserves workspace shape while the session is loading', () => {
    sessionState.isPending = true;
    render(<App />);

    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Restoring your workspace…' })).toBeTruthy();
    expect(screen.getByText(/Classes, music connections/)).toBeTruthy();
  });

  it('renders the private-beta privacy notice without a session', () => {
    window.history.pushState({}, '', '/privacy');
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Privacy without mystery.' })).toBeTruthy();
    expect(screen.getByText(/invite-only, non-commercial beta/i)).toBeTruthy();
  });
});

describe('App acquisition intent', () => {
  it('opens returning instructors in sign-in mode and returns to marketing', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(window.location.pathname).toBe('/sign-in');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByLabelText('Name')).toBeNull();

    // Back to home is the browser's own Back, so Forward returns to sign-in.
    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }));
    expect(
      await screen.findByRole('heading', { name: /find the class inside the music/i }),
    ).toBeTruthy();
    expect(window.location.pathname).toBe('/');
  });

  it('opens prospective instructors in sign-up mode from Start building', () => {
    render(<App />);

    fireEvent.click(screen.getAllByRole('button', { name: 'Start building' })[0]!);
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(screen.getByLabelText('Name')).toBeTruthy();
  });

  it('opens prospective instructors in sign-up mode from Enter private beta', () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Enter the private beta' }));
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
  });

  it('redirects an old "/?auth=signin" link to /sign-in', () => {
    window.history.pushState({}, '', '/?auth=signin');
    // main.tsx runs this once before the first render (RF-195).
    redirectLegacyAuthIntent();
    render(<App />);

    expect(window.location.pathname).toBe('/sign-in');
    expect(screen.getByRole('heading', { name: 'Welcome back, instructor.' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('opens sign-in and sign-up at their own paths, and keeps the path on the shown mode', () => {
    window.history.pushState({}, '', '/sign-up');
    render(<App />);
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Have an account? Sign in' }));
    expect(window.location.pathname).toBe('/sign-in');
    expect(screen.queryByLabelText('Name')).toBeNull();
  });
});

describe('App deep links', () => {
  const classPath = '/classes/3f2b8c1e-5d4a-4b7f-9a1c-0e2d3c4b5a69/live';

  it('signs in first on a signed-in path, then returns to it', () => {
    window.history.pushState({}, '', classPath);
    const view = render(<App />);
    expect(window.location.pathname).toBe('/sign-in');
    expect(screen.queryByTestId('dashboard')).toBeNull();

    sessionState.data = signedIn;
    view.rerender(<App />);
    expect(window.location.pathname).toBe(classPath);
    expect(screen.getByTestId('dashboard')).toBeTruthy();
  });

  it('forgets the deep link when the visitor goes back to the landing page', async () => {
    window.history.pushState({}, '', classPath);
    const view = render(<App />);
    expect(window.location.pathname).toBe('/sign-in');

    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }));
    expect(
      await screen.findByRole('heading', { name: /find the class inside the music/i }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    sessionState.data = signedIn;
    view.rerender(<App />);
    expect(window.location.pathname).toBe('/');
  });

  it('forgets the deep link once sign-in completes away from /sign-in (RF-195)', () => {
    window.history.pushState({}, '', classPath);
    const view = render(<App />);
    expect(window.location.pathname).toBe('/sign-in');

    // The sign-in completes while this tab shows the Classes home.
    window.history.pushState({}, '', '/');
    sessionState.data = signedIn;
    view.rerender(<App />);
    expect(window.location.pathname).toBe('/');

    // A later /sign-in visit in this tab goes to the Classes home, not the old class.
    window.history.pushState({}, '', '/sign-in');
    view.rerender(<App />);
    expect(window.location.pathname).toBe('/');
  });

  it('says in plain words that Sign in with Apple did not finish, then drops the code (RF-195)', () => {
    window.history.pushState({}, '', '/sign-in?error=invalid_code');
    render(<App />);
    expect(
      screen.getByText('Apple sign-in didn’t finish. Try again, or use your email.'),
    ).toBeTruthy();
    expect(window.location.pathname).toBe('/sign-in');
    expect(window.location.search).toBe('');
  });

  it('keeps the Apple error until the session check settles, then shows it (RF-195)', () => {
    // A failed Apple sign-in is a fresh page load, so the session check starts pending.
    sessionState.isPending = true;
    window.history.pushState({}, '', '/sign-in?error=invalid_code');
    const view = render(<App />);
    expect(window.location.search).toBe('?error=invalid_code');

    sessionState.isPending = false;
    view.rerender(<App />);
    expect(
      screen.getByText('Apple sign-in didn’t finish. Try again, or use your email.'),
    ).toBeTruthy();
    expect(window.location.search).toBe('');
  });

  it('retains an Apple callback error through a form remount only on the same sign-in visit (RF-207)', async () => {
    const message = 'Apple sign-in didn’t finish. Try again, or use your email.';
    window.history.pushState({}, '', '/sign-in?error=invalid_code');
    const view = render(<App />);
    expect(screen.getByText(message)).toBeTruthy();
    expect(window.location.search).toBe('');

    sessionState.isPending = true;
    view.rerender(<App />);
    expect(screen.queryByText(message)).toBeNull();
    sessionState.isPending = false;
    view.rerender(<App />);
    expect(screen.getByText(message)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }));
    await screen.findByRole('heading', { name: /find the class inside the music/i });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.queryByText(message)).toBeNull();
  });

  it('waits for the session check before deciding where a deep link goes', () => {
    sessionState.isPending = true;
    window.history.pushState({}, '', '/music');
    const view = render(<App />);
    expect(window.location.pathname).toBe('/music');

    sessionState.isPending = false;
    sessionState.data = signedIn;
    view.rerender(<App />);
    expect(window.location.pathname).toBe('/music');
    expect(screen.getByTestId('dashboard')).toBeTruthy();
  });

  it('sends a signed-in visit to /sign-in on to the Classes home', () => {
    sessionState.data = signedIn;
    window.history.pushState({}, '', '/sign-in');
    render(<App />);
    expect(window.location.pathname).toBe('/');
    expect(screen.getByTestId('dashboard')).toBeTruthy();
  });

  it('lands an explicit Sign out on a signed-in path at the front door', async () => {
    sessionState.data = signedIn;
    window.history.pushState({}, '', '/account');
    const view = render(<App />);
    await signOutByUser();
    expect(endProviderSession).toHaveBeenCalledExactlyOnceWith();
    sessionState.data = null;
    view.rerender(<App />);
    expect(window.location.pathname).toBe('/');
    expect(screen.getByRole('heading', { name: /find the class inside the music/i })).toBeTruthy();
  });
});

describe('App session loss', () => {
  it('remounts Dashboard on a direct signed-in account change', () => {
    sessionState.data = signedIn;
    const view = render(<App />);
    window.history.pushState({}, '', '/music');
    sessionState.data = { user: { id: 'u2', name: 'Editor', email: 'editor@example.test' } };
    view.rerender(<App />);
    expect(dashboardMounts.count).toBe(2);
  });

  it('keeps Live mounted when the session ends mid-class, then opens Sign in after End Class', async () => {
    sessionState.data = signedIn;
    const view = render(<App />);
    act(() => setLiveActive(true));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    await expect(getMe()).rejects.toMatchObject({ status: 401 });

    sessionState.data = null;
    view.rerender(<App />);
    expect(screen.getByTestId('dashboard').textContent).toContain(
      'Signed out. Finish the class, then sign in.',
    );
    expect(dashboardMounts.count).toBe(1);
    expect(endProviderSession).not.toHaveBeenCalled();

    act(() => setLiveActive(false));
    expect(screen.queryByTestId('dashboard')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Your session ended. Sign in to continue.');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /find the class inside the music/i })).toBeNull();
  });

  it('opens Sign in with the ended message when the session is lost outside Live', () => {
    sessionState.data = signedIn;
    const view = render(<App />);

    sessionState.data = null;
    view.rerender(<App />);
    expect(screen.getByText('Your session ended. Sign in to continue.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }));
    expect(screen.getByRole('heading', { name: /find the class inside the music/i })).toBeTruthy();
  });

  it('lands an explicit Sign out on marketing even while Live is running', async () => {
    sessionState.data = signedIn;
    const view = render(<App />);
    act(() => setLiveActive(true));

    await signOutByUser();
    sessionState.data = null;
    view.rerender(<App />);

    expect(screen.queryByTestId('dashboard')).toBeNull();
    expect(screen.queryByText('Your session ended. Sign in to continue.')).toBeNull();
    expect(screen.getByRole('heading', { name: /find the class inside the music/i })).toBeTruthy();
  });

  it('lands an explicit Sign out on the marketing page', async () => {
    sessionState.data = signedIn;
    const view = render(<App />);

    await signOutByUser();
    sessionState.data = null;
    view.rerender(<App />);
    expect(screen.getByRole('heading', { name: /find the class inside the music/i })).toBeTruthy();
    expect(screen.queryByText('Your session ended. Sign in to continue.')).toBeNull();
  });

  it('keeps Live mounted while a focus refetch is pending', () => {
    sessionState.data = signedIn;
    const view = render(<App />);
    act(() => setLiveActive(true));

    sessionState.data = null;
    sessionState.isPending = true;
    view.rerender(<App />);
    expect(screen.getByTestId('dashboard')).toBeTruthy();
    expect(dashboardMounts.count).toBe(1);
  });
});
