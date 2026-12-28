import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test(
  'Music confirms a lost receipt by keyboard without duplicating the song (RF-318)',
  confirmReceipt,
);

test.describe('320 px', () => {
  test.use({ viewport: { width: 320, height: 740 } });
  test('Music confirms a lost receipt by keyboard at 320 px (RF-318)', confirmReceipt);
});

async function confirmReceipt({ page }: { page: Page }, info: TestInfo) {
  const { width } = page.viewportSize()!;
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: {
      name: 'Music confirmation',
      email: `e2e+${randomUUID()}@example.test`,
      password: 'e2e-pass-1234',
    },
  });
  await expect(signup).toBeOK();
  await expect(await page.request.post('/api/v1/providers/spotify/connect')).toBeOK();
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));

  const playlist = {
    provider: 'spotify',
    playlistId: 'ride',
    name: 'Morning ride',
    ownerName: 'QA',
    trackCount: 16,
  };
  await page.route('**/providers/spotify/playlists', (route) =>
    route.fulfill({ json: [playlist] }),
  );
  await page.route('**/playlists/ride/tracks', (route) =>
    route.fulfill({
      json: Array.from({ length: 16 }, () => ({
        provider: 'spotify',
        providerTrackId: 'sp-titanium',
        title: 'Titanium',
        artist: 'Fixture',
        durationMs: 180000,
      })),
    }),
  );

  // Lose the response only after the real local Worker has saved the placement.
  const commits: (string | null)[] = [];
  await page.route('**/api/v1/classes/*/tracks/import-guarded', async (route) => {
    commits.push(route.request().postData());
    const response = await route.fetch();
    await expect(response).toBeOK();
    if (commits.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });

  await page.goto('/music');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
  await button(/^Spotify,/).click();
  await button(/^Open Morning ride,/).click();
  await button('Start class from Morning ride').click();
  const picker = page.getByRole('dialog', { name: 'Choose songs' });
  const boxes = picker.getByRole('checkbox');
  await expect(button('Create class from 15 songs')).toBeEnabled();
  await boxes.last().press('Space');
  await expect(picker.getByRole('alert')).toHaveText('Choose at most 15 songs.');
  for (let i = 0; i < 15; i++) await boxes.nth(i).press('Space');
  await expect(button('Create class from 0 songs')).toBeDisabled();
  await boxes.last().press('Space');
  await page.keyboard.press('Tab');
  await expect(button('Create class from 1 song')).toBeFocused();
  await page.keyboard.press('Enter');

  const alert = page
    .getByRole('alert')
    .filter({ hasText: 'The import into Morning ride is unconfirmed.' });
  const confirm = alert.getByRole('button', { name: 'Confirm previous import' });
  const dismiss = alert.getByRole('button', { name: 'Dismiss' });
  await dismiss.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(confirm).toBeFocused();
  await expect(confirm).toBeInViewport({ ratio: 1 });
  const message = alert.locator('p');
  for (const item of [alert, message, confirm, dismiss]) {
    expect(await item.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  const text = (await message.boundingBox())!;
  const action = (await confirm.boundingBox())!;
  expect(text.width).toBeGreaterThan(150);
  expect(text.y + text.height < action.y || text.x + text.width < action.x).toBe(true);
  await page.screenshot({
    path: `.state/shots/${info.project.name}-confirmation-${width}.png`,
    scale: 'css',
  });
  await page.keyboard.press('Enter');
  await expect(
    page.getByText('1 track imported into Morning ride.', { exact: true }),
  ).toBeVisible();
  expect(commits).toHaveLength(2);
  expect(commits[1]).toBe(commits[0]);
  await expect(page.locator('[data-track-select-id]')).toHaveCount(1);
}
