import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const classTitle = 'Saved choreography ride';
const cueText = 'Release the shoulders';
const moveName = 'Standing climb';

test.use({ serviceWorkers: 'block' });

test('saved cues and moves reopen in Builder and keep their class timing in Live (RF-305)', async ({
  page,
  baseURL,
}) => {
  // Use the real local Worker and D1 for every API request.
  await page.route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  );

  await page.goto('/sign-up');
  await page.getByLabel('Name').fill('Choreography Tester');
  await page.getByLabel('Email').fill(`rf-305-${randomUUID()}@example.test`);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'From a template' }).click();
  await page.getByLabel('Class title').fill(classTitle);
  await page.getByRole('button', { name: 'Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Start empty instead' }).click();
  await page.getByRole('button', { name: 'Create empty class' }).click();
  await expect(page.getByRole('heading', { name: classTitle })).toBeVisible();
  const classPath = new URL(page.url()).pathname;
  expect(classPath).toMatch(/^\/classes\/[0-9a-f-]{36}$/);

  await page.getByRole('button', { name: 'Music search' }).click();
  const search = page.getByPlaceholder('Search SoundCloud…');
  for (const [title, artist, position] of [
    ['Instinct', 'Lane 8', 1],
    ['Baianá', 'Bakermat', 2],
  ] as const) {
    await search.fill(title);
    await search.press('Enter');
    await page.getByRole('button', { name: `Add ${title} by ${artist}`, exact: true }).click();
    await expect(
      page.getByRole('button', { name: new RegExp(`^Reorder ${title}, position ${position} of`) }),
    ).toBeVisible();
  }
  await page.getByRole('button', { name: 'Close music' }).click();

  const secondTrack = page
    .getByRole('button', { name: /Baianá/ })
    .and(page.locator('[data-track-select-id]'));
  await expect(secondTrack).toHaveAttribute('aria-pressed', 'true');
  const classTrackId = await secondTrack.getAttribute('data-track-select-id');
  expect(classTrackId).toMatch(/^[0-9a-f-]{36}$/);

  const cueRow = page.getByRole('listitem').filter({
    has: page.getByRole('button', { name: `Edit cue ${cueText}`, exact: true }),
  });
  const moveRow = page.getByRole('listitem').filter({
    has: page.getByRole('button', { name: `Edit move ${moveName}`, exact: true }),
  });

  // Add the later event first so creation order (or cues-first grouping) fails Live chronology.
  await page.getByRole('textbox', { name: 'Move name', exact: true }).fill(cueText);
  await page.getByLabel('Cue time (m:ss)').fill('0:41');
  const cueSaved = page.waitForResponse(
    (response) =>
      response.url() === `${baseURL}/api/v1/class-tracks/${classTrackId}/cues` &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Add cue', exact: true }).click();
  const cueResponse = await cueSaved;
  expect(cueResponse.status()).toBe(201);
  const { id: cueId } = (await cueResponse.json()) as { id: string };
  expect(cueId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(cueRow).toBeVisible();

  await page.getByLabel('Custom move name', { exact: true }).fill(moveName);
  await page.getByLabel('Move time (m:ss)').fill('0:17');
  const moveSaved = page.waitForResponse(
    (response) =>
      response.url() === `${baseURL}/api/v1/class-tracks/${classTrackId}/moves` &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Add move', exact: true }).click();
  const moveResponse = await moveSaved;
  expect(moveResponse.status()).toBe(201);
  const { id: moveId } = (await moveResponse.json()) as { id: string };
  expect(moveId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(moveRow).toBeVisible();

  const classesHeading = page.getByRole('heading', { name: 'Your classes' });
  await page.getByRole('button', { name: 'Classes', exact: true }).click();
  await expect(classesHeading).toBeVisible();
  await page.reload();
  await expect(classesHeading).toBeVisible();
  await page.getByRole('button', { name: new RegExp(`^${classTitle}`) }).click();
  await expect(page).toHaveURL(`${baseURL}${classPath}`);
  await secondTrack.click();
  await expect(cueRow.getByText('0:41', { exact: true })).toBeVisible();
  await expect(moveRow.getByText('0:17', { exact: true })).toBeVisible();

  const runPayloadReady = page.waitForResponse(
    (response) =>
      response.url() === `${baseURL}/api/v1${classPath}/run-payload` &&
      response.request().method() === 'GET',
  );
  await page.getByRole('button', { name: /Run live/ }).click();
  const runPayload = await runPayloadReady;
  expect(runPayload.status()).toBe(200);
  expect(await runPayload.json()).toMatchObject({
    tracks: [
      { startOffsetMs: 0, track: { title: 'Instinct', durationMs: 240_000 } },
      {
        classTrackId,
        startOffsetMs: 240_000,
        track: { title: 'Baianá' },
        cues: [{ id: cueId, text: cueText, anchorMs: 41_000 }],
        moves: [{ id: moveId, name: moveName, anchorMs: 17_000 }],
      },
    ],
  });

  await page.getByRole('button', { name: 'Run without music', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  const queue = page.getByRole('list', { name: 'Choreography queue' });
  // Live is paused at class time zero, so the countdowns are class-relative.
  await expect(queue.getByRole('listitem')).toHaveText([
    /Standing climb\s*move · Track 2\s*in 4:17/i,
    /Release the shoulders\s*cue · Track 2\s*in 4:41/i,
  ]);
});
