// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const liveChunk = vi.hoisted(() => ({
  load: (() => new Promise<never>(() => {})) as () => Promise<Record<string, unknown>>,
}));

vi.mock('./LiveWorkspace.js', () => liveChunk.load());
vi.mock('../lib/api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api.js')>();
  return { ...actual, listClasses: vi.fn() };
});
vi.mock('../lib/auth-client.js', () => ({ authClient: { signOut: vi.fn() } }));
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, vi.fn()],
    offlineReady: [false, vi.fn()],
    updateServiceWorker: vi.fn(),
  }),
}));

beforeEach(() => {
  vi.resetModules();
  window.history.replaceState(null, '', '/live');
  window.sessionStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderLiveDashboard() {
  const api = await import('../lib/api.js');
  vi.mocked(api.listClasses).mockResolvedValue({ items: [], nextCursor: null });
  const { Dashboard } = await import('./Dashboard.js');
  return render(<Dashboard userId="me" userName="Tester" />);
}

it('keeps the responsive Live header, ordering row, and queue grid while the module is pending', async () => {
  liveChunk.load = () => new Promise<never>(() => {});

  await renderLiveDashboard();

  expect(screen.getByRole('heading', { name: 'Teach a class' })).toBeTruthy();
  const pendingQueue = screen.getByRole('status', { name: 'Loading Live' }).parentElement;
  expect(pendingQueue?.className).toContain('grid gap-2 lg:grid-cols-2');
  expect(pendingQueue?.previousElementSibling?.className).toContain(
    'flex flex-col gap-3 sm:flex-row',
  );
  // One loading status; Dashboard's empty Class created region (RF-111) has no name.
  expect(screen.getAllByRole('status', { name: /^Loading/ })).toHaveLength(1);
});

it('shows focused Live-scoped recovery when the module rejects after the reload guard', async () => {
  window.sessionStorage.setItem('ritmofit:chunk-reloaded', '1');
  liveChunk.load = () => Promise.reject(new Error('repeat Live chunk failure'));

  await renderLiveDashboard();

  const recovery = await screen.findByRole('alert');
  expect(recovery.textContent).toContain("Live didn't load.");
  expect(screen.getByRole('heading', { name: 'Teach a class' })).toBeTruthy();
  expect(recovery.parentElement?.className).toContain('grid gap-2 lg:grid-cols-2');
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reload Live' })),
  );
});
