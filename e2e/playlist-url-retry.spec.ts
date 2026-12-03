import { expect, test, type Page } from '@playwright/test';

const playlistUrl = 'https://music.apple.com/us/playlist/fixture/pl.fixture';
const title = 'Playlist retry fixture';
const firstSong = { providerTrackId: 'am-wakeme', title: 'Wake Me Up', artist: 'Avicii' };
const secondSong = { providerTrackId: 'am-clarity', title: 'Clarity', artist: 'Zedd' };
const trackImportPath = '**/api/v1/providers/track-import';
const orderedCommitPath = '**/api/v1/classes/*/tracks/import';

test.use({ serviceWorkers: 'block' });

async function openClassPlaylistImport(page: Page, email: string) {
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));
  await page.goto('/');
  await page.locator('#marketing-signin-btn').click();
  await page
    .getByRole('button', { name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/ })
    .click();
  await page.getByLabel('Name').fill('Playlist Retry Tester');
  await page.getByLabel('Email').fill(email);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'From a template' }).click();
  await page.getByLabel('Class title').fill(title);
  await page.getByRole('button', { name: 'Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Start empty instead' }).click();
  await page.getByRole('button', { name: 'Create empty class' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await page.getByRole('button', { name: 'Music search' }).click();
  await page.getByRole('button', { name: 'Import Playlist URL' }).click();
}

async function classTracks(page: Page): Promise<{ id: string; trackId: string }[]> {
  const path = new URL(page.url()).pathname;
  expect(path).toMatch(/^\/classes\/[0-9a-f-]{36}$/);
  const response = await page.request.get(`/api/v1${path}/tracks`);
  await expect(response).toBeOK();
  return response.json();
}

async function mockPreview(page: Page, songs: (typeof firstSong)[], requests: string[]) {
  // The mock provider's URL adapter returns no playlist. Stub only its preview;
  // tracks and ordered receipts still use the local Worker and D1.
  await page.route('**/api/v1/classes/*/import-playlist', async (route) => {
    requests.push(route.request().postDataJSON().url);
    await route.fulfill({
      json: {
        occurrences: songs.map((song, index) => ({
          ...song,
          provider: 'apple_music',
          index,
          durationMs: 180_000,
        })),
      },
    });
  });
}

test('replays a lost ordered-import receipt, then permits a fresh duplicate occurrence', async ({
  page,
}, testInfo) => {
  await openClassPlaylistImport(page, `e2e+${testInfo.project.name}-url-loss@example.test`);
  const previewRequests: string[] = [];
  await mockPreview(page, [firstSong, secondSong, firstSong], previewRequests);

  const commits: (string | null)[] = [];
  await page.route(orderedCommitPath, async (route) => {
    commits.push(route.request().postData());
    // Let the real write land before dropping the first response to the client.
    const response = await route.fetch({ maxRetries: 0 });
    await expect(response).toBeOK();
    if (commits.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });

  const input = page.getByLabel('Playlist URL');
  const submit = page.getByRole('button', { name: 'Import', exact: true });
  await input.fill(playlistUrl);
  await submit.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Check your connection' })).toBeVisible();
  await expect(input).toHaveValue(playlistUrl);
  const initial = await classTracks(page);
  expect(initial).toHaveLength(3);
  expect(initial[0]?.trackId).toBe(initial[2]?.trackId);
  expect(initial[0]?.id).not.toBe(initial[2]?.id);

  await submit.click();
  await expect(input).toHaveValue('');
  expect(commits).toHaveLength(2);
  expect(commits[1]).toBe(commits[0]);
  expect(previewRequests).toEqual([playlistUrl]);
  expect(await classTracks(page)).toEqual(initial);

  await expect(
    page.getByRole('button', { name: /^Reorder Wake Me Up, position 1 of/ }),
  ).toBeVisible();
  await input.fill(playlistUrl);
  await submit.click();
  const picker = page.getByRole('dialog', { name: 'Choose songs' });
  await expect(picker.getByRole('checkbox').first()).not.toBeChecked();
  await picker.getByRole('checkbox').first().check();
  await picker.getByRole('button', { name: 'Import 1 song' }).click();
  await expect(input).toHaveValue('');
  const final = await classTracks(page);
  expect(final).toHaveLength(4);
  expect(final.slice(0, 3)).toEqual(initial);
  expect(final[3]?.trackId).toBe(initial[0]?.trackId);
  expect(final[3]?.id).not.toBe(initial[0]?.id);
  expect(JSON.parse(commits[2]!).operationId).not.toBe(JSON.parse(commits[0]!).operationId);
  expect(previewRequests).toEqual([playlistUrl, playlistUrl]);
});

test('shows a partial 429 and retries only the unresolved song', async ({ page }, testInfo) => {
  await openClassPlaylistImport(page, `e2e+${testInfo.project.name}-url-429@example.test`);
  const previewRequests: string[] = [];
  await mockPreview(page, [firstSong, secondSong, firstSong], previewRequests);

  const resolved: string[] = [];
  await page.route(trackImportPath, async (route) => {
    const { providerTrackId } = route.request().postDataJSON() as { providerTrackId: string };
    if (providerTrackId === secondSong.providerTrackId && !resolved.includes(providerTrackId)) {
      resolved.push(providerTrackId);
      await route.fulfill({
        status: 429,
        json: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.' } },
      });
      return;
    }
    resolved.push(providerTrackId);
    await route.continue();
  });

  const input = page.getByLabel('Playlist URL');
  const submit = page.getByRole('button', { name: 'Import', exact: true });
  await input.fill(playlistUrl);
  await submit.click();
  const partial = page.getByRole('alert').filter({ hasText: 'Couldn’t import 1 of 3 songs' });
  await expect(partial).toContainText('Too many requests.');
  await expect(input).toHaveValue(playlistUrl);
  await page.screenshot({
    path: `.state/shots/${testInfo.project.name}-playlist-url-partial.png`,
    fullPage: true,
  });
  const initial = await classTracks(page);
  expect(initial).toHaveLength(2);
  expect(initial[0]?.trackId).toBe(initial[1]?.trackId);
  expect(initial[0]?.id).not.toBe(initial[1]?.id);

  const beforeRetry = resolved.length;
  await submit.click();
  await expect(input).toHaveValue('');
  await expect(partial).toBeHidden();
  expect(resolved.slice(beforeRetry)).toEqual([secondSong.providerTrackId]);
  expect(previewRequests).toEqual([playlistUrl]);
  const final = await classTracks(page);
  expect(final).toHaveLength(3);
  expect(final.slice(0, 2)).toEqual(initial);
  expect(final[2]?.trackId).not.toBe(initial[0]?.trackId);
});
