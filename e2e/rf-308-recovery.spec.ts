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
  ['edit', 'Edit rechecks new duplicates and keeps the last of fifteen slots after conflict'],
  ['direct-edit', 'Edit without Retry requires opting into a newly placed duplicate'],
  ['reopen', 'Reopening during resolution waits for confirmation of a lost fifteen-song receipt'],
  ['receipt', 'Confirm a lost receipt before retrying without restoring a removed song'],
] as const) {
  test(title, async ({ page }, info) => {
    const partial = scenario !== 'reorder' && scenario !== 'reopen';
    const editing = scenario === 'edit' || scenario === 'direct-edit';
    await openEmptyClass(page, `rf308-${scenario}-${info.project.name}@example.test`);
    const songs = Array.from({ length: 18 }, (_, i) => ({
      ...((editing ? i === 14 : i % 2) ? secondSong : firstSong),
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
    if (scenario === 'receipt' || scenario === 'reopen') {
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
    if (scenario === 'reopen') {
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/providers/track-import', async (route) => {
        await hold;
        await route.continue();
      });
      const resolving = page.waitForRequest('**/providers/track-import');
      await button('Import 15 songs').click();
      await resolving;
      try {
        await button('Back to playlists').click();
        await button('Open').click();
        await expect(button('Add Wake Me Up by Avicii').first()).toBeDisabled();
        await expect(button(/Retry .* remaining|Edit selection|Import all/)).toHaveCount(0);
      } finally {
        release();
      }
      const confirm = button('Confirm previous import');
      await expect(confirm).toBeEnabled();
      await expect(button(/Retry .* remaining|Edit selection/)).toHaveCount(0);
      const committed = await classTracks(page);
      expect(committed).toHaveLength(15);
      await confirm.click();
      await expect(confirm).toHaveCount(0);
      await expect(button('All 15 tracks from Alpha added')).toBeDisabled();
      await expect(button('Edit selection')).toHaveCount(0);
      expect(writes).toHaveLength(2);
      expect(writes[1]).toEqual(writes[0]);
      expect(await classTracks(page)).toEqual(committed);
      return;
    }
    if (editing) {
      await button('Import 15 songs').click();
      await expect(button('Retry 1 remaining track from Alpha')).toBeEnabled();
      const original = await classTracks(page);
      expect(original).toHaveLength(14);
      await page.unroute('**/providers/track-import');
      const edit = button('Edit selection');
      if (scenario === 'edit') {
        await edit.click();
        await expect(boxes.nth(14)).toBeChecked();
      }
      // A different editor adds the failed song either before or during review.
      const song = await page.request.post('/api/v1/providers/track-import', {
        data: { provider: 'apple_music', providerTrackId: secondSong.providerTrackId },
      });
      expect(song.ok()).toBe(true);
      const path = new URL(page.url()).pathname;
      const addition = await page.request.post(`/api/v1${path}/tracks`, {
        data: { trackId: (await song.json()).id },
      });
      expect(addition.ok()).toBe(true);
      if (scenario === 'edit') {
        await button('Import 1 songs').click();
        await expect(
          page.getByText('Review your selection before adding more songs.', { exact: true }),
        ).toBeVisible();
        expect(writes).toHaveLength(1);
        await page.reload();
        await open();
      }
      await edit.click();
      await expect(boxes.nth(14)).toHaveAccessibleName(/Clarity, already in class/);
      await expect(boxes.nth(14)).not.toBeChecked();
      await boxes.nth(14).check();
      await boxes.nth(15).click();
      await expect(boxes.nth(15)).not.toBeChecked();
      await expect(page.getByText('Choose at most 1 song.')).toBeVisible();
      await button('Import 1 songs').click();
      await expect(button('All 15 tracks from Alpha added')).toBeDisabled();
      const final = await classTracks(page);
      expect(final).toHaveLength(16);
      expect(final.slice(0, 14).map((r) => r.id)).toEqual(original.map((r) => r.id));
      expect(final[14]!.trackId).toBe(final[15]!.trackId);
      expect(writes).toHaveLength(2);
      expect(writes[1]).toMatchObject({ songBlocks: true, placements: [{ id: final[15]!.id }] });
      return;
    }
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

    if (scenario === 'reorder') {
      // The first two picks remain untouched. The first available repeat is occurrence 3.
      await button('Add Wake Me Up by Avicii').first().click();
      await expect
        .poll(async () => (await classTracks(page)).map((r) => r.id))
        .toEqual([ids[1], ids[0], ids[2]]);
      expect(writes).toHaveLength(2);
      expect(writes[1]?.placements.map((p) => p.id)).toEqual([ids[2]]);
    }
  });
}
