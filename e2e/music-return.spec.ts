import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('Music keeps an expired account and opens the reconnected service', async ({ page }, info) => {
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: {
      name: 'Music return',
      email: `e2e+${info.project.name}-${randomUUID()}@example.test`,
      password: 'e2e-pass-1234',
    },
  });
  await expect(signup).toBeOK();
  for (const provider of ['soundcloud', 'spotify']) {
    await expect(await page.request.post(`/api/v1/providers/${provider}/connect`)).toBeOK();
  }

  // Keep the real local accounts. Only their expiry and the external OAuth round-trip are faked.
  let expired = true;
  await page.route('**/api/v1/providers/connections', async (route) => {
    const response = await route.fetch();
    const rows: { provider: string }[] = await response.json();
    await route.fulfill({
      response,
      json: rows.map((row) =>
        row.provider === 'soundcloud' && expired ? { ...row, expiresAt: 1 } : row,
      ),
    });
  });
  await page.route('**/api/v1/providers/soundcloud/connect', async (route) => {
    expired = false;
    await route.fulfill({ json: { authorizeUrl: '/?connected=soundcloud', connected: false } });
  });

  await page.goto('/music');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  await expect(button(/^Spotify,/)).toHaveAttribute('aria-pressed', 'true');
  await button('SoundCloud').click();
  await button('Classes').click();
  await button('Music').click();
  await expect(button('Reconnect SoundCloud')).toBeVisible();
  await expect(button('SoundCloud')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: `.state/shots/${info.project.name}-rf-164-expired.png` });

  await button(/^Spotify,/).click();
  await button('Manage connections').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reconnect SoundCloud' }).click();
  await expect(page.getByRole('dialog')).toContainText('Connected to SoundCloud.');
  await button('Close connections dialog').click();
  await expect(button(/^SoundCloud,/)).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: `.state/shots/${info.project.name}-rf-164-return.png` });
});
