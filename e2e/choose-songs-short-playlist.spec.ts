import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

// The mock catalog holds two Spotify songs, so these playlists repeat them. In "Five songs"
// positions 2 and 3 give Levels then Titanium; mixing up the Titanium copies would flip them.
const catalog = {
  T: { providerTrackId: 'sp-titanium', title: 'Titanium', artist: 'David Guetta' },
  L: { providerTrackId: 'sp-levels', title: 'Levels', artist: 'Avicii' },
  // Not in the mock catalog, so the real Worker refuses to import it.
  X: { providerTrackId: 'sp-missing', title: 'Missing', artist: 'Fixture' },
} as const;
const playlists = {
  five: { name: 'Five songs', order: 'TLTLL' },
  fifteen: { name: 'Fifteen songs', order: 'LLTLTTLTLLTTTLT' },
  sixteen: { name: 'Sixteen songs', order: 'TLTLTLTLTLTLTLTL' },
  partial: { name: 'Partial songs', order: 'TLX' },
  // Position 5 is the refused song, so three songs here are never chosen.
  recovery: { name: 'Recovery songs', order: 'TLTLX' },
} as const;
const songsOf = (order: string) => [...order].map((key) => catalog[key as keyof typeof catalog]);

async function read<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api/v1${path}`);
  await expect(response).toBeOK();
  return response.json() as Promise<T>;
}
const savedClasses = (page: Page) => read<{ id: string; title: string }[]>(page, '/classes');
const savedTitles = async (page: Page, classId: string) =>
  (
    await read<{ tracks: { track: { title: string } }[] }>(page, `/classes/${classId}/run-payload`)
  ).tracks.map(({ track }) => track.title);

/** Sign up, connect Spotify and stub its playlist listings. */
async function setUp(page: Page) {
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: {
      name: 'Choose Songs Tester',
      email: `rf-326-${randomUUID()}@example.test`,
      password: 'e2e-pass-1234',
    },
  });
  await expect(signup).toBeOK();
  await expect(await page.request.post('/api/v1/providers/spotify/connect')).toBeOK();
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));

  // The mock provider has no saved playlists. Only the listing is stubbed; song imports,
  // the class and its rows go through the real local Worker and D1.
  await page.route('**/providers/spotify/playlists', (route) =>
    route.fulfill({
      json: Object.entries(playlists).map(([playlistId, { name, order }]) => ({
        provider: 'spotify',
        playlistId,
        name,
        ownerName: 'QA',
        trackCount: order.length,
      })),
    }),
  );
  for (const [playlistId, { order }] of Object.entries(playlists)) {
    await page.route(`**/playlists/${playlistId}/tracks`, (route) =>
      route.fulfill({
        json: songsOf(order).map((song) => ({ ...song, provider: 'spotify', durationMs: 200_000 })),
      }),
    );
  }
}

test('Choose songs starts a class from part of a short playlist, by keyboard (RF-326)', async ({
  page,
}, info) => {
  await setUp(page);
  const shot = (name: string) =>
    page.screenshot({
      path: `.state/shots/${info.project.name}-choose-songs-${name}.png`,
      scale: 'css',
    });
  const browser = page.getByRole('dialog', { name: 'Browse Spotify playlists' });
  const picker = page.getByRole('dialog', { name: 'Choose songs' });
  const boxes = picker.getByRole('checkbox');
  const row = (name: string) => page.getByRole('button', { name: new RegExp(`^Open ${name},`) });
  const start = (name: string) =>
    browser.getByRole('button', { name: `Start class from ${name}`, exact: true });
  const choose = (name: string) =>
    browser.getByRole('button', { name: `Choose songs from ${name}`, exact: true });
  const openFromMusic = async (name: string) => {
    await page.getByRole('button', { name: /^Spotify,/ }).click();
    await row(name).press('Enter');
    await expect(start(name)).toBeEnabled();
  };

  await page.goto('/music');
  const five = playlists.five.name;
  await openFromMusic(five);
  await expect(browser.getByText('QA · 5 tracks')).toBeVisible();
  const limit = browser.getByText(/^Start a class with up to 15 songs\./);
  await expect(limit).toBeInViewport({ ratio: 1 });
  await shot('detail');

  // The two actions sit side by side, below the limit, and fit the dialog.
  const chooseBox = (await choose(five).boundingBox())!;
  const startBox = (await start(five).boundingBox())!;
  const limitBox = (await limit.boundingBox())!;
  expect(Math.abs(chooseBox.y - startBox.y)).toBeLessThanOrEqual(1);
  expect(chooseBox.x + chooseBox.width).toBeLessThan(startBox.x);
  expect(chooseBox.height).toBeGreaterThanOrEqual(44);
  expect(limitBox.y + limitBox.height).toBeLessThanOrEqual(chooseBox.y);
  expect(await browser.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

  // Keyboard order, then focus return from Escape and from Cancel.
  await browser.getByRole('button', { name: 'Back to playlists' }).focus();
  await page.keyboard.press('Tab');
  await expect(choose(five)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(start(five)).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(picker.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(5);
  await shot('picker');
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(choose(five)).toBeFocused();
  await page.keyboard.press('Enter');
  await picker.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(choose(five)).toBeFocused();
  await expect(picker).toBeHidden();

  // Keep songs 2 and 3, ticking 2 last. The first create is refused and keeps the choice.
  let creates = 0;
  await page.route('**/api/v1/classes', (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    creates += 1;
    if (creates > 1) return route.continue();
    return route.fulfill({
      status: 503,
      json: { error: { code: 'UNAVAILABLE', message: 'Create is unavailable.' } },
    });
  });
  await page.keyboard.press('Enter');
  for (const index of [0, 1, 3, 4]) await boxes.nth(index).press('Space');
  await boxes.nth(1).press('Space');
  await expect(boxes.nth(1)).toHaveAccessibleName('2. Levels');
  await expect(boxes.nth(2)).toHaveAccessibleName('3. Titanium');
  await picker.getByRole('button', { name: 'Create class from 2 songs' }).press('Enter');
  await expect(browser.getByRole('alert')).toHaveText('Create is unavailable.');
  await shot('rejected');
  expect(await savedClasses(page)).toEqual([]);

  await choose(five).press('Enter');
  for (const [index, checked] of [false, true, true, false, false].entries()) {
    await expect(boxes.nth(index)).toBeChecked({ checked });
  }
  await shot('restored');
  await picker.getByRole('button', { name: 'Create class from 2 songs' }).press('Enter');
  await expect(page).toHaveURL(/\/classes\/[0-9a-f-]{36}$/);
  await expect(page.locator('[data-track-select-id]')).toHaveCount(2);
  const [chosen, ...extra] = await savedClasses(page);
  expect(extra).toEqual([]);
  expect(chosen!.title).toBe(five);
  expect(await savedTitles(page, chosen!.id)).toEqual(['Levels', 'Titanium']);
  expect(creates).toBe(2);

  // Above 15 songs Start class is the only way in, and Cancel returns to it.
  const sixteen = playlists.sixteen.name;
  await page.getByRole('button', { name: 'Music', exact: true }).click();
  await openFromMusic(sixteen);
  await expect(limit).toBeVisible();
  await expect(choose(sixteen)).toHaveCount(0);
  await shot('sixteen');
  await start(sixteen).press('Enter');
  await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(15);
  await page.keyboard.press('Escape');
  await expect(start(sixteen)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(browser).toBeHidden();
  await expect(row(sixteen)).toBeFocused();

  // Start class on 15 songs still imports all of them, in playlist order.
  const fifteen = playlists.fifteen;
  await row(fifteen.name).press('Enter');
  await expect(choose(fifteen.name)).toBeEnabled();
  await start(fifteen.name).press('Enter');
  await expect(page).toHaveURL(/\/classes\/[0-9a-f-]{36}$/);
  await expect(page.locator('[data-track-select-id]')).toHaveCount(15);
  const whole = (await savedClasses(page)).filter(({ id }) => id !== chosen!.id);
  expect(whole.map(({ title }) => title)).toEqual([fifteen.name]);
  expect(await savedTitles(page, whole[0]!.id)).toEqual(
    songsOf(fifteen.order).map(({ title }) => title),
  );
});

test('A partly failed choice leaves every song reachable in Saved playlists (RF-326)', async ({
  page,
}, info) => {
  await setUp(page);
  const { name } = playlists.partial;
  const button = (label: string | RegExp) => page.getByRole('button', { name: label, exact: true });
  await page.goto('/music');
  await button(/^Spotify,/).click();
  await button(new RegExp(`^Open ${name},`)).click();
  await button(`Choose songs from ${name}`).click();
  await page.getByRole('checkbox', { name: '1. Titanium' }).uncheck();
  await button('Create class from 2 songs').click();
  await expect(
    page.getByText(`1 of 2 tracks imported into ${name}. 1 still needs attention.`),
  ).toBeVisible();
  const [created] = await savedClasses(page);
  expect(await savedTitles(page, created!.id)).toEqual(['Levels']);

  // The class's own Saved playlists lists all three songs and makes no false claim.
  await button('Add a playlist').click();
  await button('Spotify').click();
  await button('Saved playlists').click();
  await page
    .getByRole('listitem')
    .filter({ hasText: name })
    .getByRole('button', { name: 'Open' })
    .click();
  await expect(button('Levels — Added')).toBeVisible();
  await expect(button('Add Missing by Fixture')).toBeEnabled();
  await expect(page.getByText(/This playlist changed/)).toHaveCount(0);
  await button('Add Titanium by David Guetta').click();
  await expect(button('Titanium — Added')).toBeVisible();
  await button('Titanium — Added').scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `.state/shots/${info.project.name}-choose-songs-partial.png`,
    scale: 'css',
  });
  expect(await savedTitles(page, created!.id)).toEqual(['Levels', 'Titanium']);
});

test('Saved playlists only opens the picker after a partly failed choice (RF-326)', async ({
  page,
}, info) => {
  await setUp(page);
  // The class payload never loads, so the picker cannot tell which songs are in the class.
  await page.route('**/run-payload', (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: 'UNAVAILABLE', message: 'Payload is unavailable.' } },
    }),
  );
  const { name } = playlists.recovery;
  const button = (label: string | RegExp) => page.getByRole('button', { name: label, exact: true });
  await page.goto('/music');
  await button(/^Spotify,/).click();
  await button(new RegExp(`^Open ${name},`)).click();
  await button(`Choose songs from ${name}`).click();
  for (const box of ['1. Titanium', '3. Titanium', '4. Levels'])
    await page.getByRole('checkbox', { name: box }).uncheck();
  await button('Create class from 2 songs').click();
  await expect(
    page.getByText(`1 of 2 tracks imported into ${name}. 1 still needs attention.`),
  ).toBeVisible();
  const [created] = await savedClasses(page);
  const rows = async () =>
    (await read<{ trackId: string }[]>(page, `/classes/${created!.id}/tracks`)).map(
      ({ trackId }) => trackId,
    );
  const chosen = await rows();
  expect(chosen).toHaveLength(1);

  await button('Add a playlist').click();
  await button('Spotify').click();
  await button('Saved playlists').click();
  await page
    .getByRole('listitem')
    .filter({ hasText: name })
    .getByRole('button', { name: 'Open' })
    .click();
  // One tap only opens the picker: nothing is ticked and nothing is sent.
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') sent.push(`${request.method()} ${request.url()}`);
  });
  const picker = page.getByRole('dialog', { name: 'Choose songs' });
  const choose = button(`Choose songs from ${name}`);
  await choose.click();
  await expect(picker.getByRole('checkbox')).toHaveCount(4);
  await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await page.screenshot({
    path: `.state/shots/${info.project.name}-choose-songs-recovery-picker.png`,
    scale: 'css',
  });
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await expect(picker).toBeHidden();
  expect(sent).toEqual([]);
  expect(await rows()).toEqual(chosen);

  // Ticking the refused song asks for that song only, and the result says it failed.
  await choose.click();
  await picker.getByRole('checkbox', { name: '5. Missing' }).check();
  await picker.getByRole('button', { name: 'Import 1 song' }).click();
  const failed = page.getByText(
    'Added 0 of 1 track. 1 couldn’t be added. Choose songs to try again.',
  );
  await expect(failed).toBeVisible();
  await page.screenshot({
    path: `.state/shots/${info.project.name}-choose-songs-recovery.png`,
    scale: 'css',
  });
  expect(sent).toHaveLength(1);
  expect(await rows()).toEqual(chosen);
  await expect(choose).toBeEnabled();

  // An explicit Add places exactly that song, after the songs in blocks.
  await button('Add Titanium by David Guetta').first().click();
  await expect(button('Titanium — Added')).toHaveCount(1);
  await expect(page.getByText('Added all 1 track.')).toBeVisible();
  await expect(failed).toHaveCount(0);
  expect(await rows()).toHaveLength(2);
  expect((await rows())[0]).toBe(chosen[0]);
});
