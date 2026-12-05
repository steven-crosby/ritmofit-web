// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { APPLE_SIGN_IN_FAILED, Login } from './Login.js';
import * as api from '../lib/api.js';

/** The Apple title's Tailwind class is the source of truth; tests evaluate it at known widths. */
type AppleTitleSize = { rem: number; minPx: number; logoPx: number; divisor: number };

function parseAppleTitleSize(className: string): AppleTitleSize {
  const match =
    /^text-\[length:min\((\d+)rem,max\((\d+)px,calc\(\(100cqi_-_(\d+)px\)_\/_([\d.]+)\)\)\)\]$/.exec(
      className,
    );
  if (!match) {
    throw new Error(`Apple title size class was not a floored min/max cqi length: ${className}`);
  }
  return {
    rem: Number(match[1]),
    minPx: Number(match[2]),
    logoPx: Number(match[3]),
    divisor: Number(match[4]),
  };
}

const authMocks = vi.hoisted(() => ({
  requestPasswordReset: vi.fn(),
  signInEmail: vi.fn(),
  signInSocial: vi.fn(),
  signUpEmail: vi.fn(),
}));

// The component imports the Better Auth client at module load; stub it so the
// render is side-effect free (these tests only assert label associations).
vi.mock('../lib/auth-client.js', () => ({
  authClient: {
    requestPasswordReset: authMocks.requestPasswordReset,
    signIn: { email: authMocks.signInEmail, social: authMocks.signInSocial },
    signUp: { email: authMocks.signUpEmail },
  },
}));
vi.mock('../lib/api.js');

beforeEach(() => {
  vi.mocked(api.getAuthCapabilities).mockResolvedValue({
    access: { mode: 'invite_only' },
    socialProviders: { apple: false },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Login accessible labels', () => {
  it('keeps the form heading first and visually stronger than the quiet brand panel (RF-143)', () => {
    render(<Login />);

    const formHeading = screen.getByRole('heading', { level: 1 });
    const brandHeading = screen.getByRole('heading', { level: 2, name: 'The room starts here.' });

    expect(
      formHeading.compareDocumentPosition(brandHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Token lock: the form heading uses the next size up and the brand heading is not the
    // display-xl used on marketing. Computed sizes at 320, 390 and 1440 px are asserted in
    // e2e/signed-out-accessibility.spec.ts (jsdom has no typography layout).
    expect(formHeading.className.split(/\s+/)).toContain('text-3xl');
    expect(brandHeading.className.split(/\s+/)).toContain('text-2xl');
    expect(brandHeading.className).not.toContain('text-display-xl');
  });

  it('omits class-shape product proof from sign-in while retaining the compact brand copy (RF-143)', () => {
    const { container } = render(<Login />);

    expect(container.querySelector('#auth-product-proof')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Example class' })).toBeNull();
    expect(screen.getByText('The room starts here.')).toBeTruthy();
  });

  it('honors an explicit sign-up acquisition intent', () => {
    render(<Login initialMode="signup" />);

    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Use your invited email' })).toBeTruthy();
  });

  it('associates a label with the email and password inputs in sign-in mode', () => {
    render(<Login />);
    expect(screen.getByLabelText('Email')).toHaveProperty('type', 'email');
    expect(screen.getByLabelText('Password')).toHaveProperty('type', 'password');
  });

  it('exposes a labeled name field after switching to sign-up', () => {
    render(<Login />);
    // No name field while signing in.
    expect(screen.queryByLabelText('Name')).toBeNull();
    fireEvent.click(screen.getByText('Invited? Create your account.'));
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
  });

  it('drops the password field in forgot-password mode but keeps a labeled email', () => {
    render(<Login />);
    fireEvent.click(screen.getByText('Forgot password?'));
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('states when Apple sign-in is unavailable without implying Apple Music state', async () => {
    render(<Login />);
    expect(
      await screen.findByText(
        'Sign in with Apple is not available here. Email sign-in remains available.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue with Apple' })).toBeNull();
    expect(screen.queryByText(/Apple Music/)).toBeNull();
  });

  it('shows Apple sign-in when the backend capability is enabled', async () => {
    vi.mocked(api.getAuthCapabilities).mockResolvedValue({
      access: { mode: 'invite_only' },
      socialProviders: { apple: true },
    });

    render(<Login />);

    expect(await screen.findByRole('button', { name: 'Continue with Apple' })).toBeTruthy();
  });

  it("draws Apple's white button with Apple's logo file at full height (RF-231)", async () => {
    vi.mocked(api.getAuthCapabilities).mockResolvedValue({
      access: { mode: 'invite_only' },
      socialProviders: { apple: true },
    });

    render(<Login />);

    const button = await screen.findByRole('button', { name: 'Continue with Apple' });
    expect(button.className).toContain('bg-white');
    expect(button.className).toContain('text-black');
    expect(button.className).toContain('h-11');
    const logo = button.querySelector('img');
    expect(logo).not.toBeNull();
    // Decorative: the title names the button, so the logo stays out of its accessible name.
    expect(logo?.getAttribute('alt')).toBe('');
    expect(logo?.getAttribute('src')).toMatch(/svg/);
    expect(logo?.className).toContain('h-11');
  });

  it("gives Login's buttons 05's radius: 10 px on phones, a pill from sm (RF-236)", async () => {
    vi.mocked(api.getAuthCapabilities).mockResolvedValue({
      access: { mode: 'invite_only' },
      socialProviders: { apple: true },
    });

    render(<Login />);

    const apple = await screen.findByRole('button', { name: 'Continue with Apple' });
    for (const button of [screen.getByRole('button', { name: 'Sign in' }), apple]) {
      const classes = button.className.split(/\s+/);
      expect(classes).toContain('rounded-control');
      expect(classes).toContain('sm:rounded-pill');
      expect(classes).not.toContain('rounded-input');
    }
  });

  it('keeps the Apple button labelled and busy while Apple sign-in opens', async () => {
    vi.mocked(api.getAuthCapabilities).mockResolvedValue({
      access: { mode: 'invite_only' },
      socialProviders: { apple: true },
    });
    // Once only: vi.clearAllMocks() keeps implementations, so a standing stub would hang later tests.
    authMocks.signInSocial.mockReturnValueOnce(new Promise(() => {}));

    render(<Login />);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue with Apple' }));

    const busy = await screen.findByRole('button', { name: 'Opening Apple sign-in…' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy).toHaveProperty('disabled', true);
    expect(authMocks.signInSocial).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'apple' }),
    );
  });

  it('leaves no Apple sign-in stub behind for later tests (RF-235)', () => {
    expect(authMocks.signInSocial.getMockImplementation()).toBeUndefined();
    expect(authMocks.signInSocial()).toBeUndefined();
  });

  it('scales the Apple title to the button and floors the size at 11px, at rest and busy (RF-235, RF-249)', async () => {
    vi.mocked(api.getAuthCapabilities).mockResolvedValue({
      access: { mode: 'invite_only' },
      socialProviders: { apple: true },
    });
    authMocks.signInSocial.mockReturnValueOnce(new Promise(() => {}));

    render(<Login />);

    const button = await screen.findByRole('button', { name: 'Continue with Apple' });
    const classes = button.className.split(/\s+/);
    // The button is the size container its title's `cqi` font size reads.
    expect(classes).toContain('[container-type:inline-size]');
    expect(classes).toContain('min-w-[140px]');
    // If content ever overflows, the logo's left edge stays in view. The CSS
    // class carries a `center` fallback (see the test below).
    expect(classes).toContain('justify-safe-center');
    expect(classes).not.toContain('[justify-content:safe_center]');

    const restSize = screen.getByText('Continue with Apple').className;
    fireEvent.click(button);
    const busySize = (await screen.findByText('Opening Apple sign-in…')).className;

    const rest = parseAppleTitleSize(restSize);
    const busy = parseAppleTitleSize(busySize);
    // The longer busy title gets its own, larger divisor.
    expect(busy.divisor).toBeGreaterThan(rest.divisor);
    expect(rest.minPx).toBe(11);
    expect(busy.minPx).toBe(11);

    // Evaluate the actual class formula at the button widths measured in #807.
    // Treated as 100cqi (content box). If #807 measured border-box, subtract `pr-4` (1rem).
    // jsdom has no layout, so this is the layout lock: the title is 16px at
    // normal widths, and never drops below the 11px caption floor, including
    // below the supported 320px viewport (200 and 214px in that table).
    const at = (parsed: AppleTitleSize, cqi: number, remPx = 16) =>
      Math.min(parsed.rem * remPx, Math.max(parsed.minPx, (cqi - parsed.logoPx) / parsed.divisor));

    expect(at(rest, 448)).toBe(16);
    expect(at(busy, 448)).toBe(16);
    expect(at(rest, 350)).toBe(16);
    expect(at(rest, 240)).toBe(16);
    expect(at(busy, 240)).toBeCloseTo(15.481, 3);
    expect(at(rest, 200)).toBeCloseTo(14.696, 3);
    expect(at(rest, 174)).toBeCloseTo(12.435, 3);
    expect(at(busy, 174)).toBe(11);
    expect(at(rest, 160)).toBeCloseTo(11.217, 3);
    expect(at(busy, 160)).toBe(11);
    expect(at(rest, 140)).toBe(11);
    expect(at(busy, 140)).toBe(11);

    for (let width = 100; width <= 500; width += 10) {
      expect(at(rest, width)).toBeGreaterThanOrEqual(11);
      expect(at(busy, width)).toBeGreaterThanOrEqual(11);
      expect(at(rest, width)).toBeLessThanOrEqual(16);
      expect(at(busy, width)).toBeLessThanOrEqual(16);
    }
  });

  it('outlines the white Apple button only where the light theme is on (RF-235)', async () => {
    vi.mocked(api.getAuthCapabilities).mockResolvedValue({
      access: { mode: 'invite_only' },
      socialProviders: { apple: true },
    });

    render(<Login />);

    const button = await screen.findByRole('button', { name: 'Continue with Apple' });
    const outline = button.querySelector('[data-apple-outline]');
    expect(outline?.getAttribute('aria-hidden')).toBe('true');
    const classes = outline?.className.split(/\s+/) ?? [];
    // Hidden in the dark default; an overlay (not a border on the button) so the logo keeps
    // the button's full height.
    expect(classes).toContain('hidden');
    expect(classes).toContain('[[data-theme=light]_&]:block');
    expect(classes).toContain('border-black');
    expect(classes).toContain('absolute');
    expect(button.className.split(/\s+/)).not.toContain('border');
  });

  it('states the private-beta boundary and explains invited signup', async () => {
    render(<Login />);

    expect(
      await screen.findByText('Private beta · New accounts require an invitation.'),
    ).toBeTruthy();
    expect(screen.getAllByText(/private beta/i)).toHaveLength(1);
    fireEvent.click(screen.getByText('Invited? Create your account.'));
    expect(screen.getByText('Invitation required')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Use your invited email' })).toBeTruthy();
    expect(screen.getByText('Use the email your invitation was sent to.')).toBeTruthy();
  });

  it('makes no invitation claim where the gate reports signup is open', async () => {
    // `access.mode` is derived from the gate that actually runs, so an
    // environment with no allowlist must not be told it needs an invitation
    // (design audit 2026-07-24, P1-05).
    vi.mocked(api.getAuthCapabilities).mockResolvedValue({
      access: { mode: 'open' },
      socialProviders: { apple: false },
    });

    render(<Login />);

    expect(await screen.findByText('Need an account? Sign up')).toBeTruthy();
    expect(screen.queryByText('Private beta · New accounts require an invitation.')).toBeNull();
    expect(screen.queryByText(/private beta/i)).toBeNull();
    expect(screen.getByText('Your music plays through your music service.')).toBeTruthy();
    fireEvent.click(screen.getByText('Need an account? Sign up'));
    expect(screen.getByText('Create account', { selector: 'p' })).toBeTruthy();
    expect(screen.queryByText('Invitation required')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Use your invited email' })).toBeNull();
    expect(screen.getByText('Create your personal instructor workspace.')).toBeTruthy();
  });

  it('notifies the app after a successful sign-up', async () => {
    const onSignedUp = vi.fn();
    authMocks.signUpEmail.mockResolvedValue({ error: null });

    render(<Login onSignedUp={onSignedUp} />);
    fireEvent.click(screen.getByText('Invited? Create your account.'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New Instructor' } });
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'instructor@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() =>
      expect(authMocks.signUpEmail).toHaveBeenCalledWith({
        email: 'instructor@example.com',
        password: 'password123',
        name: 'New Instructor',
      }),
    );
    expect(onSignedUp).toHaveBeenCalledOnce();
  });

  it('does not notify the app when sign-up fails', async () => {
    const onSignedUp = vi.fn();
    authMocks.signUpEmail.mockResolvedValue({ error: { message: 'Email already exists' } });

    render(<Login onSignedUp={onSignedUp} />);
    fireEvent.click(screen.getByText('Invited? Create your account.'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New Instructor' } });
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'instructor@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText('Email already exists')).toBeTruthy();
    expect(onSignedUp).not.toHaveBeenCalled();
  });

  it('preserves invited-signup intent and focuses the exact invitation failure', async () => {
    authMocks.signUpEmail.mockResolvedValue({
      error: { message: 'Ritmo Studio is currently available by invitation only.' },
    });

    render(<Login initialMode="signup" />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New Instructor' } });
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'instructor@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Ritmo Studio is currently available by invitation only.');
    expect(document.activeElement).toBe(alert);
    expect(screen.getByLabelText('Name')).toHaveProperty('value', 'New Instructor');
    expect(screen.getByLabelText('Email')).toHaveProperty('value', 'instructor@example.com');
  });

  it('keeps email recovery calm and non-enumerating', async () => {
    authMocks.requestPasswordReset.mockResolvedValue({ error: null });

    render(<Login />);
    fireEvent.click(screen.getByText('Forgot password?'));
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'instructor@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));

    expect(
      await screen.findByText('If that email has an account, a reset link is on its way.'),
    ).toBeTruthy();
    expect(screen.getByLabelText('Email')).toHaveProperty('value', 'instructor@example.com');
  });

  it('requires and hints a minimum password length only when signing up', () => {
    render(<Login />);
    expect(screen.getByLabelText('Password')).toHaveProperty('minLength', -1);
    expect(screen.queryByText('At least eight characters.')).toBeNull();

    fireEvent.click(screen.getByText('Invited? Create your account.'));
    expect(screen.getByLabelText('Password')).toHaveProperty('minLength', 8);
    expect(screen.getByText('At least eight characters.')).toBeTruthy();
  });

  it('moves focus to the new heading on an intentional mode switch', () => {
    render(<Login />);
    fireEvent.click(screen.getByText('Invited? Create your account.'));
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Use your invited email' }),
    );

    fireEvent.click(screen.getByText('Have an account? Sign in'));
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Welcome back, instructor.' }),
    );
  });

  it('marks Apple availability unverified when the capability check fails', async () => {
    vi.mocked(api.getAuthCapabilities).mockRejectedValue(new Error('network down'));

    render(<Login />);

    expect(
      await screen.findByText(
        'Couldn’t check Sign in with Apple. Email sign-in remains available.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue with Apple' })).toBeNull();
  });
});

describe('Sign in with Apple failure (RF-195)', () => {
  it('shows the plain-words failure on the form when Apple returned an error code', () => {
    render(<Login appleError="user_cancelled_authorize" />);
    expect(screen.getByText(APPLE_SIGN_IN_FAILED)).toBeTruthy();
  });
});
