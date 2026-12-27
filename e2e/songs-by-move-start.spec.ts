import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const homeTitle = 'Movement source ride';
const cueText = 'Release the shoulders';
const songTitle = 'Instinct';

interface SavedClass {
  id: string;
  title: string;
}
interface SavedEntry {
  classTrackId: string;
  track: { title: string };
  cues: { text: string; anchorMs: number }[];
  moves: { name: string; anchorMs: number }[];
}

/** Read or write through the real Worker with the page's own session. */
async function call<T>(page: Page, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([url, json]) => {
      const response = await fetch(`/api/v1${url}`, {
        method: json === undefined ? 'GET' : 'POST',
        headers: json === undefined ? undefined : { 'content-type': 'application/json' },
        body: json,
      });
      if (!response.ok) throw new Error(`${url} returned ${response.status}`);
      return response.json();
    },
    [path, body === undefined ? undefined : JSON.stringify(body)] as const,
  ) as Promise<T>;
}

const savedClasses = (page: Page) => call<SavedClass[]>(page, '/classes');
const savedRows = async (page: Page, classId: string) =>
  (await call<{ tracks: SavedEntry[] }>(page, `/classes/${classId}/run-payload`)).tracks;

test('Songs by Move starts one class through a failed copy, a lost response and a retry (RF-325)', async ({
  page,
  baseURL,
}, testInfo) => {
  await page.route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  );
  await page.goto('/sign-up');
  await page.getByLabel('Name').fill('Songs By Move Tester');
  await page.getByLabel('Email').fill(`rf-325-${randomUUID()}@example.test`);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'From a template' }).click();
  await page.getByLabel('Class title').fill(homeTitle);
  await page.getByRole('button', { name: 'Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Start empty instead' }).click();
  await page.getByRole('button', { name: 'Create empty class' }).click();
  await expect(page.getByRole('heading', { name: homeTitle })).toBeVisible();
  const homePath = new URL(page.url()).pathname;
  const homeId = homePath.split('/')[2]!;

  await page.getByRole('button', { name: 'Music search' }).click();
  const search = page.getByPlaceholder('Search SoundCloud…');
  await search.fill(songTitle);
  await search.press('Enter');
  await page.getByRole('button', { name: `Add ${songTitle} by Lane 8`, exact: true }).click();
  await expect(
    page.getByRole('button', { name: new RegExp(`^Reorder ${songTitle}, position 1 of`) }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close music' }).click();

  // Choreograph the source song with a custom move and a cue.
  const [source] = await savedRows(page, homeId);
  const move = await call<{ id: string; name: string }>(page, '/user-moves', {
    name: 'Standing climb',
  });
  await call(page, `/class-tracks/${source!.classTrackId}/moves`, {
    userMoveId: move.id,
    anchorMs: 17_000,
  });
  await call(page, `/class-tracks/${source!.classTrackId}/cues`, {
    text: cueText,
    anchorMs: 41_000,
  });

  const dialog = page.getByRole('dialog', { name: 'Songs by move' });
  const start = dialog.getByRole('button', {
    name: `Start a new class from ${songTitle} in ${homeTitle}`,
  });
  async function openSongsByMove() {
    await page.getByRole('button', { name: 'Songs by move…' }).click();
    await dialog.getByRole('combobox').selectOption(`u:${move.id}`);
    await expect(start).toBeEnabled();
  }
  const started = async () => (await savedClasses(page)).filter(({ id }) => id !== homeId);
  const shot = (name: string) =>
    page.screenshot({ path: `.state/shots/${testInfo.project.name}-songs-by-move-${name}.png` });

  // The first copy fails before the Worker, the second saves but loses its response.
  const copyPath = '**/api/v1/class-tracks/*/copy';
  let copies = 0;
  await page.route(copyPath, async (route) => {
    copies += 1;
    if (copies === 1) {
      return route.fulfill({
        status: 503,
        json: { error: { code: 'UNAVAILABLE', message: 'Copy is unavailable.' } },
      });
    }
    if (copies === 2) {
      expect((await route.fetch()).ok()).toBe(true);
      return route.abort('connectionreset');
    }
    return route.continue();
  });

  await openSongsByMove();
  await start.click();
  await expect(dialog.getByRole('alert')).toHaveText('Copy is unavailable.');
  await shot('failed-copy');
  const [kept, ...others] = await started();
  expect(others).toEqual([]);
  expect(await savedRows(page, kept!.id)).toEqual([]);
  await expect(page).toHaveURL(`${baseURL}${homePath}`);

  await start.click();
  await expect(dialog.getByRole('alert')).toContainText("Can't reach Ritmo");
  expect((await started()).map(({ id }) => id)).toEqual([kept!.id]);
  expect(await savedRows(page, kept!.id)).toHaveLength(1);

  // One retry opens the class that already holds the song, without a third copy.
  await start.click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(`${baseURL}/classes/${kept!.id}`);
  await expect(page.getByRole('heading', { name: songTitle }).first()).toBeVisible();
  expect(copies).toBe(2);
  expect((await started()).map(({ id }) => id)).toEqual([kept!.id]);
  const rows = await savedRows(page, kept!.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.track.title).toBe(songTitle);
  expect(rows[0]!.classTrackId).not.toBe(source!.classTrackId);
  expect(rows[0]!.moves).toMatchObject([{ name: move.name, anchorMs: 17_000 }]);
  expect(rows[0]!.cues).toMatchObject([{ text: cueText, anchorMs: 41_000 }]);
  await shot('retried');

  // Closing the dialog mid-start finishes quietly in the class already open.
  await page.unroute(copyPath);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(copyPath, async (route) => {
    await held;
    await route.continue();
  });
  await page.locator('[data-track-select-id]').first().click();
  await openSongsByMove();
  const copying = page.waitForRequest(copyPath);
  await start.click();
  await copying;
  await expect(start).toHaveText('Starting…');
  await dialog.getByRole('button', { name: 'Close songs by move dialog' }).click();
  release();
  await expect(page.getByText(`Class created: ${songTitle}`)).toBeVisible();
  await shot('closed-mid-start');
  await expect(page).toHaveURL(`${baseURL}/classes/${kept!.id}`);
  const finished = (await started()).filter(({ id }) => id !== kept!.id);
  expect(finished).toHaveLength(1);
  expect(await savedRows(page, finished[0]!.id)).toHaveLength(1);

  // Both classes are in Classes without a reload.
  await page.getByRole('button', { name: 'Classes', exact: true }).click();
  await expect(page.locator(`#class-open-${kept!.id}`)).toBeVisible();
  await expect(page.locator(`#class-open-${finished[0]!.id}`)).toBeVisible();
});
