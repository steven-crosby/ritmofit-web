import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const classTitle = 'Saved choreography ride';
const cueText = 'Release the shoulders';
const moveName = 'Standing climb';

test.use({ serviceWorkers: 'block' });

test('cue and move edits and deletions persist in Builder, Rehearsal and Live (RF-305, RF-310)', async ({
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

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const row = (kind: 'cue' | 'move', text: string) =>
    page.getByRole('listitem').filter({ has: button(`Edit ${kind} ${text}`) });
  async function add(kind: 'cue' | 'move', text: string, time: string) {
    const cue = kind === 'cue';
    await page
      .getByRole('textbox', { name: cue ? 'Move name' : 'Custom move name', exact: true })
      .fill(text);
    await page.getByLabel(cue ? 'Cue time (m:ss)' : 'Move time (m:ss)').fill(time);
    const saved = page.waitForResponse(
      (response) =>
        response.url() === `${baseURL}/api/v1/class-tracks/${classTrackId}/${kind}s` &&
        response.request().method() === 'POST',
    );
    await button(`Add ${kind}`).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(row(kind, text).getByText(time, { exact: true })).toBeVisible();
    return id;
  }

  // Create the cue first, then edit it past the move so Live must use the new times.
  const cueId = await add('cue', 'Relax your grip', '0:11');
  const moveId = await add('move', 'Seated climb', '0:32');
  await add('cue', 'Breathe deeply', '0:23');
  await add('move', 'Easy spin', '0:08');

  const save = button('Save');
  const editor = page.getByRole('listitem').filter({ has: save });
  await button('Edit cue Relax your grip').click();
  await editor.getByRole('textbox', { name: 'Move name', exact: true }).fill(cueText);
  await editor.getByLabel('Cue time (m:ss)').fill('0:41');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row('cue', cueText).getByText('0:41', { exact: true })).toBeVisible();

  await button('Edit move Seated climb').click();
  await editor.getByLabel('Custom move name', { exact: true }).fill(moveName);
  await editor.getByLabel('Move time (m:ss)').fill('0:17');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row('move', moveName).getByText('0:17', { exact: true })).toBeVisible();

  await button('Delete cue Breathe deeply').click();
  await expect(row('cue', 'Breathe deeply')).toHaveCount(0);
  await button('Delete move Easy spin').click();
  await expect(row('move', 'Easy spin')).toHaveCount(0);

  const classesHeading = page.getByRole('heading', { name: 'Your classes' });
  await page.getByRole('button', { name: 'Classes', exact: true }).click();
  await expect(classesHeading).toBeVisible();
  await page.reload();
  await expect(classesHeading).toBeVisible();
  await page.getByRole('button', { name: new RegExp(`^${classTitle}`) }).click();
  await expect(page).toHaveURL(`${baseURL}${classPath}`);
  await secondTrack.click();
  await expect(row('cue', cueText).getByText('0:41', { exact: true })).toBeVisible();
  await expect(row('move', moveName).getByText('0:17', { exact: true })).toBeVisible();

  const stale = /Relax your grip|Seated climb|Breathe deeply|Easy spin/;
  await expect(page.getByText(stale)).toHaveCount(0);

  await button('Classes').click();
  await button(`More actions — ${classTitle}`).click();
  await button(`Rehearsal view — ${classTitle}`).click();
  const summary = page.getByRole('dialog', { name: 'Class Summary' });
  const score = summary.getByRole('region', { name: 'Track score' });
  const song = score
    .getByRole('listitem')
    .filter({ has: page.getByText('Baianá', { exact: true }) });
  // Rehearsal groups moves before cues, both relative to the song.
  await expect(song.getByRole('listitem')).toHaveText([
    /^Standing climb\s*0:17$/,
    /^Release the shoulders\s*0:41$/,
  ]);
  await expect(summary.getByText(stale)).toHaveCount(0);
  await button('Close summary dialog').click();
  await page.getByRole('button', { name: new RegExp(`^${classTitle}`) }).click();
  await expect(page).toHaveURL(`${baseURL}${classPath}`);

  // Builder fetches the same URL on reopen. Wait for readiness, then follow the new
  // request from Run live so a late Builder response cannot satisfy the ID checks.
  const runLive = page.getByRole('button', { name: /Run live/ });
  await expect(runLive).toBeEnabled();
  const [liveRequest] = await Promise.all([
    page.waitForRequest(
      (request) =>
        request.url() === `${baseURL}/api/v1${classPath}/run-payload` && request.method() === 'GET',
    ),
    runLive.click(),
  ]);
  const runPayload = await liveRequest.response();
  if (!runPayload) throw new Error('Run live request failed before receiving a response');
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
  await expect(page.getByText(stale)).toHaveCount(0);
});
