import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// RF-308: Retry sends only the songs still unresolved, or the instructor chooses different
// ones. Real local Worker and D1; only the playlist reads and the named failures are stubbed.
test.use({ serviceWorkers: 'block' });

const name = 'Morning ride';
const song = (provider: string, providerTrackId: string, title: string) => ({
  provider,
  providerTrackId,
  title,
  artist: 'Fixture',
  durationMs: 180_000,
});
// The mock catalog can import these recordings. Longer playlists repeat them.
const titanium = song('spotify', 'sp-titanium', 'Titanium');
const levels = song('spotify', 'sp-levels', 'Levels');
const catalog = [
  titanium,
  levels,
  song('soundcloud', 'sc-baiana', 'Baianá'),
  song('apple_music', 'am-wakeme', 'Wake Me Up'),
  song('apple_music', 'am-clarity', 'Clarity'),
];
const added = song('soundcloud', 'sc-instinct', 'Instinct');

const button = (page: Page, label: string | RegExp) =>
  page.getByRole('button', { name: label, exact: true });

async function signUp(page: Page) {
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: {
      name: 'Different songs',
      email: `e2e+${randomUUID()}@example.test`,
      password: 'e2e-pass-1234',
    },
  });
  await expect(signup).toBeOK();
  await expect(await page.request.post('/api/v1/providers/spotify/connect')).toBeOK();
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));
}

async function setPlaylist(page: Page, songs: ReturnType<typeof song>[]) {
  await page.route('**/providers/spotify/playlists', (route) =>
    route.fulfill({
      json: [
        {
          provider: 'spotify',
          playlistId: 'ride',
          name,
          ownerName: 'QA',
          trackCount: songs.length,
        },
      ],
    }),
  );
  await page.route('**/playlists/ride/tracks', (route) => route.fulfill({ json: songs }));
}

/** Levels can't be found in the library until `restore` is called. */
async function failLevels(page: Page) {
  let failing = true;
  await page.route('**/api/v1/providers/track-import', async (route) => {
    const { providerTrackId } = route.request().postDataJSON() as { providerTrackId: string };
    if (failing && providerTrackId === levels.providerTrackId)
      await route.fulfill({
        status: 503,
        json: { error: { code: 'UNAVAILABLE', message: 'Temporary failure' } },
      });
    else await route.continue();
  });
  return () => {
    failing = false;
  };
}

function importWrites(page: Page) {
  const writes: { placements: { id: string }[]; songBlocks?: boolean }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/tracks\/import/.test(request.url()))
      writes.push(request.postDataJSON());
  });
  return writes;
}

/** Start a class from the playlist's first songs, choosing them when it is long. */
async function startClass(page: Page, chosen: number, count: number) {
  await page.goto('/music');
  await button(page, /^Spotify,/).click();
  await button(page, /^Open Morning ride,/).click();
  await button(page, `Start class from ${name}`).click();
  if (count > 15) {
    const boxes = page.getByRole('dialog', { name: 'Choose songs' }).getByRole('checkbox');
    for (let i = chosen; i < 15; i++) await boxes.nth(i).uncheck();
    await button(page, `Create class from ${chosen} songs`).click();
  }
  await expect(page.locator('[data-track-select-id]').first()).toBeVisible();
  await expect(page).toHaveURL(/\/classes\//);
}

async function titles(page: Page): Promise<string[]> {
  const path = new URL(page.url()).pathname;
  expect(path).toMatch(/^\/classes\/[0-9a-f-]{36}$/);
  const response = await page.request.get(`/api/v1${path}/run-payload`);
  await expect(response).toBeOK();
  const { tracks } = (await response.json()) as { tracks: { track: { title: string } }[] };
  return tracks.map(({ track }) => track.title);
}

async function openPlaylists(page: Page) {
  await button(page, 'Add a playlist').click();
  await button(page, 'Spotify').click();
  await button(page, 'Saved playlists').click();
}

async function capture(page: Page, info: TestInfo, state: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: `.state/shots/${info.project.name}-rf-308-${state}.png`,
    scale: 'css',
  });
}

for (const [count, from] of [
  [5, 'Saved playlists'],
  [18, 'the import message'],
] as const)
  test(`chooses different songs from ${from} for a playlist of ${count} (RF-308)`, async ({
    page,
  }, info) => {
    const songs = Array.from({ length: count }, (_, i) => catalog[i % catalog.length]!);
    await signUp(page);
    await setPlaylist(page, songs);
    const restore = await failLevels(page);
    const writes = importWrites(page);
    await startClass(page, 5, count);
    await expect(button(page, 'Retry 1 failed')).toBeVisible();
    const placed = ['Titanium', 'Baianá', 'Wake Me Up', 'Clarity'];
    expect(await titles(page)).toEqual(placed);

    // Levels leaves the playlist and another song joins it.
    await setPlaylist(page, [added, ...songs.filter((entry) => entry !== levels)]);
    restore();
    if (count === 5) {
      await openPlaylists(page);
      const choose = button(page, `Choose different songs from ${name}`);
      await choose.scrollIntoViewIfNeeded();
      await capture(page, info, 'unfinished');
      await choose.click();
    } else {
      await capture(page, info, 'message');
      await button(page, 'Choose different songs').click();
    }
    const picker = page.getByRole('dialog', { name: 'Choose songs' });
    await expect(
      picker.getByRole('checkbox', { name: 'Levels, no longer in this playlist' }),
    ).toBeChecked();
    await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(1);
    await expect(
      picker.getByRole('checkbox', { name: '2. Titanium, already in class' }),
    ).not.toBeChecked();
    await picker.getByRole('checkbox', { name: '1. Instinct' }).check();
    await capture(page, info, `picker-${count}`);
    await picker.getByRole('button', { name: 'Import 2 songs' }).dblclick();

    const done = page.getByText(`2 tracks imported into ${name}.`);
    await expect(done).toBeVisible();
    if (count === 18) await expect(done).toBeFocused();
    await expect.poll(() => titles(page)).toEqual([...placed, 'Levels', 'Instinct']);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ songBlocks: true });
    await page.reload();
    await expect(page.locator('[data-track-select-id]').first()).toBeVisible();
    await openPlaylists(page);
    await button(page, 'Open').click();
    await expect(button(page, 'Instinct — In class')).toBeVisible();
    await expect(page.getByRole('region', { name: /Unfinished import/ })).toHaveCount(0);
    expect(writes).toHaveLength(2);
  });

test('a Retry whose answer is lost is confirmed before choosing again (RF-308)', async ({
  page,
}) => {
  await signUp(page);
  await setPlaylist(page, [titanium, levels]);
  const restore = await failLevels(page);
  await startClass(page, 2, 2);
  await expect(button(page, 'Retry 1 failed')).toBeVisible();
  restore();
  const writes = importWrites(page);
  let lose = true;
  await page.route('**/tracks/import*', async (route) => {
    if (!lose) return route.continue();
    lose = false;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await openPlaylists(page);
  await button(page, `Retry 1 song from ${name}`).dblclick();
  await expect(page.getByText(/We couldn’t confirm whether 1 song/)).toBeVisible();
  await button(page, `Choose different songs from ${name}`).click();
  await expect(page.getByText('Added all 2 tracks.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]!.placements).toHaveLength(1);
  expect(await titles(page)).toEqual(['Titanium', 'Levels']);
});

test('two of 18 stay finished once placed, reordered and reopened (RF-308)', async ({ page }) => {
  await signUp(page);
  await setPlaylist(
    page,
    Array.from({ length: 18 }, (_, i) => catalog[i % catalog.length]!),
  );
  const writes = importWrites(page);
  await startClass(page, 2, 18);
  expect(await titles(page)).toEqual(['Titanium', 'Levels']);

  const blocks = `/api/v1${new URL(page.url()).pathname}/plan-blocks`;
  const ids = ((await (await page.request.get(blocks)).json()) as { id: string }[]).map(
    ({ id }) => id,
  );
  await expect(
    await page.request.post(`${blocks}/reorder`, { data: { planBlockIds: ids.reverse() } }),
  ).toBeOK();
  await page.reload();
  await expect(page.locator('[data-track-select-id]').first()).toBeVisible();
  await openPlaylists(page);
  await button(page, 'Open').click();
  await expect(button(page, 'Titanium — In class').first()).toBeVisible();
  await expect(button(page, 'Levels — In class').first()).toBeVisible();
  await expect(page.getByRole('region', { name: /Unfinished import/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Retry|^Choose different/ })).toHaveCount(0);
  expect(await titles(page)).toEqual(['Levels', 'Titanium']);
  expect(writes).toHaveLength(1);
});

test('Retry after a reload sends only the failed song, as a song block (RF-308)', async ({
  page,
}) => {
  await signUp(page);
  await setPlaylist(page, catalog);
  const restore = await failLevels(page);
  await startClass(page, 5, 5);
  await expect(button(page, 'Retry 1 failed')).toBeVisible();
  const placed = await titles(page);
  restore();
  await page.reload();
  const writes = importWrites(page);
  await openPlaylists(page);
  await button(page, `Retry 1 song from ${name}`).click();
  await expect.poll(() => titles(page)).toEqual([...placed, 'Levels']);
  await expect(page.getByRole('region', { name: /Unfinished import/ })).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ songBlocks: true });
  expect(writes[0]!.placements).toHaveLength(1);
});
