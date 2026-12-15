import { expect, test, type Page } from '@playwright/test';
const title = 'Playlist retry fixture';
const firstSong = { providerTrackId: 'am-wakeme', title: 'Wake Me Up', artist: 'Avicii' };
const secondSong = { providerTrackId: 'am-clarity', title: 'Clarity', artist: 'Zedd' };
test.use({ serviceWorkers: 'block' });

async function openEmptyClass(page: Page, email: string) {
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
}

async function classTracks(
  page: Page,
): Promise<{ id: string; trackId: string; planBlockId: string }[]> {
  const path = new URL(page.url()).pathname;
  expect(path).toMatch(/^\/classes\/[0-9a-f-]{36}$/);
  const response = await page.request.get(`/api/v1${path}/tracks`);
  await expect(response).toBeOK();
  return response.json();
}

for (const [scenario, title] of [
  ['reorder', 'Reordering two successful picks never adds the other sixteen'],
  ['retry', 'Retry after reload places only the failed occurrence in a song block'],
  ['receipt', 'Confirm a lost receipt before retrying without restoring a removed song'],
] as const) {
  test(title, async ({ page }, info) => {
    const partial = scenario !== 'reorder';
    await openEmptyClass(page, `rf308-${scenario}-${info.project.name}@example.test`);
    const songs = Array.from({ length: 18 }, (_, i) => ({
      ...(i % 2 ? secondSong : firstSong),
      provider: 'apple_music',
      providerUri: null,
      albumArtUrl: null,
      durationMs: 180000,
    }));
    await page.route('**/providers/apple_music/playlists', (route) =>
      route.fulfill({
        json: [
          {
            provider: 'apple_music',
            playlistId: 'alpha',
            name: 'Alpha',
            trackCount: 18,
            ownerName: 'QA',
            coverImageUrl: null,
            providerUri: null,
          },
        ],
      }),
    );
    await page.route('**/providers/apple_music/playlists/alpha/tracks', (route) =>
      route.fulfill({ json: songs }),
    );
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
    const open = async () => {
      await button('Add a playlist').click();
      await button('Apple Music').click();
      await button('Saved playlists').click();
      await button('Open').click();
    };
    // Only the provider list and one resolution failure are fixtures. Writes and
    // receipt lookups run against the local Worker and D1.
    const writes: { placements: { id: string }[]; songBlocks?: boolean }[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/tracks/import')) writes.push(r.postDataJSON());
    });
    if (partial)
      await page.route('**/providers/track-import', (route) =>
        route.request().postDataJSON().providerTrackId === 'am-clarity'
          ? route.fulfill({
              status: 503,
              json: { error: { code: 'UNAVAILABLE', message: 'Try again' } },
            })
          : route.continue(),
      );
    if (scenario === 'receipt') {
      // Drop the response only after D1 has committed the selected placement.
      await page.route(
        '**/classes/*/tracks/import',
        async (route) => {
          const response = await route.fetch({ maxRetries: 0 });
          expect(response.ok()).toBe(true);
          await route.abort('failed');
        },
        { times: 1 },
      );
    }
    await open();
    await button(/Import all 18/).click();
    const boxes = page.getByRole('checkbox');
    for (let i = 2; i < 15; i++) await boxes.nth(i).uncheck();
    await button('Import 2 songs').click();
    await expect.poll(async () => (await classTracks(page)).length).toBe(partial ? 1 : 2);

    const key =
      'ritmo-import:' + new URL(page.url()).pathname.split('/').pop() + ':class:apple_music:alpha';
    const ids = await page.evaluate(
      (key) =>
        JSON.parse(sessionStorage.getItem(key)!).entries.map(
          (e: { id: string }) => e.id,
        ) as string[],
      key,
    );
    const rows = await classTracks(page);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.songBlocks).toBe(true);
    expect(rows.map((r) => r.id)).toEqual(ids.slice(0, partial ? 1 : 2));
    if (scenario === 'receipt') {
      await expect(button('Confirm previous import')).toBeEnabled();
      const removal = await page.request.delete('/api/v1/class-tracks/' + rows[0]!.id);
      expect(removal.ok()).toBe(true);
    }
    if (partial) {
      await page.unroute('**/providers/track-import');
    } else {
      const path = '/api/v1' + new URL(page.url()).pathname;
      const reorder = await page.request.post(path + '/plan-blocks/reorder', {
        data: { planBlockIds: rows.map((r) => r.planBlockId).reverse() },
      });
      expect(reorder.ok()).toBe(true);
      expect((await classTracks(page)).map((r) => r.id)).toEqual(ids.slice(0, 2).reverse());
    }
    await page.reload();
    await open();
    const edit = button('Edit selection');
    if (scenario === 'receipt') {
      const confirm = button('Confirm previous import');
      await expect(confirm).toBeEnabled();
      await expect(button(/Retry .* remaining|Edit selection/)).toHaveCount(0);
      await confirm.click();
      const retry = button('Retry 1 remaining track from Alpha');
      await expect(retry).toBeEnabled();
      expect(writes[1]).toEqual(writes[0]);
      expect(await classTracks(page)).toHaveLength(0);
      await retry.click();
      await expect.poll(async () => (await classTracks(page)).map((r) => r.id)).toEqual([ids[1]]);
      expect(writes).toHaveLength(3);
      expect(writes[2]).toMatchObject({ songBlocks: true, placements: [{ id: ids[1] }] });
      return;
    }
    await expect(edit).toBeEnabled();
    const shot = async (name: string) => {
      await edit.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `.state/shots/${info.project.name}-rf-308-${name}.png`,
        scale: 'css',
      });
    };
    if (partial) {
      const retry = button('Retry 1 remaining track from Alpha');
      await expect(retry).toBeEnabled();
      await shot('retry');
      await edit.click();
      await expect(boxes.nth(0)).toBeDisabled();
      await expect(boxes.nth(1)).toBeChecked();
      await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1);
      await page.screenshot({
        path: `.state/shots/${info.project.name}-rf-308-edit.png`,
        scale: 'css',
      });
      await button('Cancel').click();
      await retry.click();
      await expect(button('All 2 tracks from Alpha added')).toBeDisabled();
      expect(writes).toHaveLength(2);
      expect(writes[1]?.placements.map((p) => p.id)).toEqual([ids[1]]);
      expect(writes[1]?.songBlocks).toBe(true);
    } else {
      await expect(button(/Retry|Add remaining songs/)).toHaveCount(0);
      await expect(button('All 2 tracks from Alpha added')).toBeDisabled();
      await shot('reordered');
      expect(writes).toHaveLength(1);
    }
    const final = await classTracks(page);
    expect(final.map((r) => r.id)).toEqual(partial ? ids.slice(0, 2) : ids.slice(0, 2).reverse());
    expect(final.every((r) => r.planBlockId)).toBe(true);
    expect(new Set(final.map((r) => r.planBlockId)).size).toBe(2);
  });
}
