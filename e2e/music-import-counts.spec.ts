import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const titanium = { id: 'sp-titanium', title: /Titanium/ };
const levels = { id: 'sp-levels', title: /Levels/ };

// Each new song-block commit appends without moving existing placements.
for (const [failed, kept] of [
  [titanium, levels],
  [levels, titanium],
] as const) {
  test(`Music retries only ${failed.id} and reopens one class in song-block order (RF-316)`, async ({
    page,
  }, info) => {
    const title = 'Spotify likes';
    const signup = await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Music counts',
        email: `e2e+${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    });
    await expect(signup).toBeOK();
    await expect(await page.request.post('/api/v1/providers/spotify/connect')).toBeOK();
    await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));

    // Only the first resolution of the chosen song fails. All writes go to local D1.
    const attempts: string[] = [];
    const trackIds = new Map<string, string>();
    await page.route('**/api/v1/providers/track-import', async (route) => {
      const { providerTrackId } = route.request().postDataJSON() as { providerTrackId: string };
      if (providerTrackId === failed.id && !attempts.includes(providerTrackId)) {
        attempts.push(providerTrackId);
        await route.fulfill({
          status: 503,
          json: { code: 'UNAVAILABLE', message: 'Temporary failure' },
        });
        return;
      }
      attempts.push(providerTrackId);
      const response = await route.fetch();
      await expect(response).toBeOK();
      trackIds.set(providerTrackId, (await response.json()).id);
      await route.fulfill({ response });
    });

    await page.goto('/music');
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
    await button(/^Spotify,/).click();
    await button('Songs').click();
    const likes = page.getByRole('list', { name: 'Liked songs' });
    for (const name of [/Titanium/, /Levels/]) await likes.getByRole('checkbox', { name }).check();
    await button('Create a class').click();
    const dialog = page.getByRole('dialog', { name: 'Create a class' });
    await dialog.getByRole('button', { name: 'Create class', exact: true }).click();
    await expect(
      page.getByText(`1 of 2 tracks imported into ${title}. 1 still needs attention.`, {
        exact: true,
      }),
    ).toBeVisible();

    async function onlyClass() {
      const response = await page.request.get('/api/v1/classes?limit=20');
      await expect(response).toBeOK();
      const classes: { id: string; title: string }[] = await response.json();
      expect(classes).toHaveLength(1);
      expect(classes[0]?.title).toBe(title);
      return classes[0]!.id;
    }
    const classId = await onlyClass();
    async function placements(): Promise<{ id: string; trackId: string; position: number }[]> {
      const response = await page.request.get(`/api/v1/classes/${classId}/tracks`);
      await expect(response).toBeOK();
      return response.json();
    }
    const rows = page.locator('[data-track-select-id]');
    const initial = await placements();
    expect(initial).toHaveLength(1);
    expect(initial[0]?.trackId).toBe(trackIds.get(kept.id));
    await expect(rows).toHaveText([kept.title]);
    await expect(rows).toHaveAttribute('data-track-select-id', initial[0]!.id);
    await page.screenshot({
      path: `.state/shots/${info.project.name}-rf-316-${failed.id}-partial.png`,
    });
    expect([...attempts].sort()).toEqual(['sp-levels', 'sp-titanium']);
    const beforeRetry = attempts.length;
    await button('Retry 1 failed').click();
    await expect(
      page.getByText(`All 2 tracks imported into ${title}.`, { exact: true }),
    ).toBeVisible();
    expect(attempts.slice(beforeRetry)).toEqual([failed.id]);
    const saved = await placements();
    expect(saved.map((row) => row.trackId)).toEqual([
      trackIds.get(kept.id),
      trackIds.get(failed.id),
    ]);
    expect(saved.map((row) => row.position)).toEqual([0, 1]);
    expect(saved[0]?.id).toBe(initial[0]!.id);
    expect(saved[0]?.id).not.toBe(saved[1]?.id);
    async function checkBuilder() {
      await expect(rows).toHaveText([kept.title, failed.title]);
      for (const [index, row] of saved.entries())
        await expect(rows.nth(index)).toHaveAttribute('data-track-select-id', row.id);
    }
    await checkBuilder();
    await page.screenshot({
      path: `.state/shots/${info.project.name}-rf-316-${failed.id}-success.png`,
    });
    await page.goto('/');
    await button(/^Spotify likes /).click();
    await expect(page).toHaveURL(`/classes/${classId}`);
    await checkBuilder();
    expect(await onlyClass()).toBe(classId);
    expect(await placements()).toEqual(saved);
  });
}
