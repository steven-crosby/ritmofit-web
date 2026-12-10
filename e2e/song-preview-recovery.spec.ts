import { expect, test, type Page } from '@playwright/test';

const SONG_ROW_CHUNK = /\/assets\/SongRowPreview-[^/]+\.js(?:\?.*)?$/;
const FAILED_MODULE_EVALUATIONS = '__songRowPreviewFailedModuleEvaluations';

test.use({ serviceWorkers: 'block' });

async function signInWithLocalFixture(page: Page, email: string) {
  await page.goto('/');
  await page.locator('#marketing-signin-btn').click();
  await page
    .getByRole('button', { name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/ })
    .click();
  await page.getByLabel('Name').fill('Preview Recovery Tester');
  await page.getByLabel('Email').fill(email);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  const tutorial = page.getByRole('dialog', { name: 'New instructor four-count tutorial' });
  await tutorial.waitFor();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();
  await expect(tutorial).toBeHidden();
}

async function openSpotifySongs(page: Page) {
  await page.getByRole('button', { name: 'Music', exact: true }).click();
  await page.getByRole('button', { name: /^Spotify,/ }).click();
  await page.getByRole('button', { name: 'Songs', exact: true }).click();
  await page.getByRole('button', { name: 'Connect Spotify' }).first().click();
  await expect(page.getByRole('list', { name: 'Liked songs' })).toContainText('Titanium');
}

test('Songs preview recovers from Chromium cached module-map failure with one guarded reload', async ({
  page,
}, testInfo) => {
  // No provider SDK, widget, image, or audio request may leave this local fixture.
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));

  const documentRequests: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      documentRequests.push(request.url());
    }
  });

  const matchedChunkRequests: string[] = [];
  await page.route(SONG_ROW_CHUNK, async (route) => {
    matchedChunkRequests.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'text/javascript',
      headers: { 'Cache-Control': 'no-store' },
      body: `window.${FAILED_MODULE_EVALUATIONS} = (window.${FAILED_MODULE_EVALUATIONS} ?? 0) + 1; throw new Error('test-only cached module evaluation failure');`,
    });
  });

  await signInWithLocalFixture(
    page,
    `e2e+${testInfo.project.name}-preview-recovery-${testInfo.retry}@example.test`,
  );
  await page.clock.install();
  await openSpotifySongs(page);

  if (testInfo.project.name === 'phone-390') {
    expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
  } else {
    expect(testInfo.project.name).toBe('desktop-1440');
    expect(page.viewportSize()).toEqual({ width: 1440, height: 900 });
  }
  await expect.poll(() => matchedChunkRequests.length).toBeGreaterThan(0);
  expect(matchedChunkRequests.every((url) => SONG_ROW_CHUNK.test(url))).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(
        (marker) => (window as unknown as Record<string, number | undefined>)[marker] ?? 0,
        FAILED_MODULE_EVALUATIONS,
      ),
    )
    .toBe(1);
  await page.clock.runFor(2_000);
  await page.clock.runFor(2_000);
  await expect
    .poll(() =>
      page.evaluate(
        (marker) => (window as unknown as Record<string, number | undefined>)[marker] ?? 0,
        FAILED_MODULE_EVALUATIONS,
      ),
    )
    .toBe(1);

  const documentRequestBaseline = documentRequests.length;
  expect(documentRequestBaseline).toBeGreaterThan(0);

  // A fresh Songs visit gets a fresh retry budget, but Chromium's rejected module-map
  // entry prevents another evaluation. Exhaust both delayed retries without wall-clock sleeps.
  await page.getByRole('button', { name: 'Search music', exact: true }).click();
  await page.getByRole('button', { name: 'Songs', exact: true }).click();
  await page.clock.runFor(2_000);
  await page.clock.runFor(2_000);
  await expect
    .poll(() =>
      page.evaluate(
        (marker) => (window as unknown as Record<string, number | undefined>)[marker] ?? 0,
        FAILED_MODULE_EVALUATIONS,
      ),
    )
    .toBe(1);
  expect(documentRequests.length - documentRequestBaseline).toBe(0);

  await page.unroute(SONG_ROW_CHUNK);
  const freshChunk = page.waitForResponse(
    (response) => SONG_ROW_CHUNK.test(response.url()) && response.ok(),
  );
  await page.getByRole('button', { name: 'Preview Titanium' }).click();
  await freshChunk;

  await expect.poll(() => documentRequests.length - documentRequestBaseline).toBe(1);
  await expect(page.getByRole('button', { name: 'Music', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('button', { name: 'Songs', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const likedSongs = page.getByRole('list', { name: 'Liked songs' });
  await expect(likedSongs).toContainText('Titanium');

  // The recovery tap initiates the guarded reload. A fresh tap on the restored view
  // now reaches the row player; asserting the player mount intentionally proves no audio.
  await page.getByRole('button', { name: 'Preview Titanium' }).click();
  await expect(page.getByRole('group', { name: 'Preview of Titanium' })).toBeVisible();
  expect(documentRequests.length - documentRequestBaseline).toBe(1);
});
