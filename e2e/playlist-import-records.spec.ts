import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// RF-330: saved-playlist imports never add a song the class already has. Each test uses the
// real local Worker and D1; only the provider's playlist reads and named failures are stubbed.
test.use({ serviceWorkers: 'block' });

const titanium = { id: 'sp-titanium', title: 'Titanium' };
const levels = { id: 'sp-levels', title: 'Levels' };
const name = 'Morning ride';

const song = ({ id, title }: { id: string; title: string }) => ({
  provider: 'spotify',
  providerTrackId: id,
  title,
  artist: 'Fixture',
  durationMs: 180_000,
});

const button = (page: Page, label: string | RegExp) =>
  page.getByRole('button', { name: label, exact: true });

async function signUp(page: Page, count: number) {
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: {
      name: 'Playlist records',
      email: `e2e+${randomUUID()}@example.test`,
      password: 'e2e-pass-1234',
    },
  });
  await expect(signup).toBeOK();
  await expect(await page.request.post('/api/v1/providers/spotify/connect')).toBeOK();
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));
  // The mock catalog can import these two recordings, so longer playlists repeat them.
  const songs = Array.from({ length: count }, (_, i) => song([titanium, levels][i % 2]!));
  await page.route('**/providers/spotify/playlists', (route) =>
    route.fulfill({
      json: [{ provider: 'spotify', playlistId: 'ride', name, ownerName: 'QA', trackCount: count }],
    }),
  );
  await page.route('**/playlists/ride/tracks', (route) => route.fulfill({ json: songs }));
}

/** Start a class from the playlist in Music, choosing its first two songs when it is long. */
async function startClass(page: Page, count: number) {
  await page.goto('/music');
  await button(page, /^Spotify,/).click();
  await button(page, /^Open Morning ride,/).click();
  await button(page, `Start class from ${name}`).click();
  if (count > 15) {
    const picker = page.getByRole('dialog', { name: 'Choose songs' });
    const boxes = picker.getByRole('checkbox');
    for (let i = 2; i < 15; i++) await boxes.nth(i).uncheck();
    await button(page, 'Create class from 2 songs').click();
  }
  await expect(page.locator('[data-track-select-id]').first()).toBeVisible();
  await expect(page).toHaveURL(/\/classes\//);
}

async function placements(page: Page): Promise<{ id: string; trackId: string }[]> {
  const path = new URL(page.url()).pathname;
  expect(path).toMatch(/^\/classes\/[0-9a-f-]{36}$/);
  const response = await page.request.get(`/api/v1${path}/tracks`);
  await expect(response).toBeOK();
  return response.json();
}

async function openPlaylist(page: Page) {
  await button(page, 'Add a playlist').click();
  await button(page, 'Spotify').click();
  await button(page, 'Saved playlists').click();
  await button(page, 'Open').click();
}

async function capture(page: Page, info: TestInfo, state: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: `.state/shots/${info.project.name}-rf-330-${state}.png`,
    scale: 'css',
  });
}

test('path 1: a failed song added from Search is not added again (RF-330)', async ({
  page,
}, info) => {
  await signUp(page, 2);
  let failures = 0;
  await page.route('**/api/v1/providers/track-import', async (route) => {
    const { providerTrackId } = route.request().postDataJSON() as { providerTrackId: string };
    if (providerTrackId === titanium.id && failures === 0) {
      failures += 1;
      await route.fulfill({
        status: 503,
        json: { error: { code: 'UNAVAILABLE', message: 'Temporary failure' } },
      });
    } else await route.continue();
  });
  await startClass(page, 2);
  await expect(button(page, 'Retry 1 failed')).toBeVisible();
  expect(await placements(page)).toHaveLength(1);

  // Saved playlists shows the same unfinished song as the message.
  await openPlaylist(page);
  const unfinished = page.getByRole('region', { name: `Unfinished import from ${name}` });
  await expect(unfinished.getByText('Titanium · Fixture')).toBeVisible();
  await unfinished.scrollIntoViewIfNeeded();
  await capture(page, info, 'unfinished');

  await button(page, 'Search').click();
  await page
    .getByRole('searchbox')
    .or(page.getByPlaceholder(/search/i))
    .first()
    .fill('Titanium');
  await page.keyboard.press('Enter');
  await button(page, /^Add Titanium by/)
    .first()
    .click();
  await expect.poll(async () => (await placements(page)).length).toBe(2);
  await expect(button(page, 'Retry 1 failed')).toHaveCount(0);
  await expect(unfinished).toHaveCount(0);
  const saved = await placements(page);
  expect(new Set(saved.map((row) => row.trackId)).size).toBe(2);
});

for (const count of [5, 17])
  test(`path 2: ${count} songs stay single while class details are missing (RF-330)`, async ({
    page,
  }, info) => {
    await signUp(page, count);
    await startClass(page, count);
    const before = await placements(page);
    expect(before).toHaveLength(count > 15 ? 2 : count);

    let mode: 'refused' | 'slow' | 'loaded' = 'refused';
    let release = () => {};
    await page.route('**/api/v1/classes/*/run-payload', async (route) => {
      if (mode === 'refused')
        await route.fulfill({
          status: 503,
          json: { error: { code: 'UNAVAILABLE', message: 'Temporary failure' } },
        });
      else {
        if (mode === 'slow') await new Promise<void>((resolve) => (release = resolve));
        await route.continue();
      }
    });
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/tracks\/import/.test(request.url()))
        writes.push(request.url());
    });
    // A new tab holds no import records.
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await openPlaylist(page);
    await expect(page.getByText(/Couldn’t check what’s in this class/)).toBeVisible();
    await expect(button(page, `Import all ${count} tracks from ${name}`)).toBeDisabled();
    await expect(button(page, 'Add Titanium by Fixture').first()).toBeDisabled();
    await capture(page, info, `paused-${count}`);

    mode = 'slow';
    const again = page
      .getByText(/Couldn’t check what’s in this class/)
      .locator('..')
      .getByRole('button', { name: 'Try again' });
    await again.click();
    await expect(button(page, 'Add Titanium by Fixture').first()).toBeDisabled();
    mode = 'loaded';
    release();

    await expect(button(page, 'Titanium — In class').first()).toBeVisible();
    await expect(button(page, `Choose songs from ${name}`)).toBeEnabled();
    await capture(page, info, `in-class-${count}`);
    expect(writes).toEqual([]);
    expect(await placements(page)).toEqual(before);
  });

test('path 3: chosen songs of a long playlist say In class after it changes (RF-330)', async ({
  page,
}) => {
  await signUp(page, 17);
  await startClass(page, 17);
  await openPlaylist(page);
  await expect(button(page, 'Titanium — In class')).toBeVisible();
  await expect(button(page, 'Levels — In class')).toBeVisible();

  await page.route('**/playlists/ride/tracks', (route) =>
    route.fulfill({
      json: [levels, { id: 'sp-new', title: 'New song' }, titanium].map(song),
    }),
  );
  await button(page, 'Back to playlists').click();
  await button(page, 'Open').click();
  await expect(button(page, 'Add New song by Fixture')).toBeEnabled();
  await expect(button(page, 'Titanium — In class')).toBeVisible();
  await expect(button(page, 'Levels — In class')).toBeVisible();
  expect(await placements(page)).toHaveLength(2);
});
