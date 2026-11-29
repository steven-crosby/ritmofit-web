import { expect, test, type Page } from '@playwright/test';

const SONG_ROW_CHUNK = /\/assets\/SongRowPreview-[^/]+\.js(?:\?.*)?$/;

async function signInWithLocalFixture(page: Page, email: string) {
  await page.goto('/');
  await page.locator('#marketing-signin-btn').click();
  await page.getByRole('button', { name: /Need an (invited )?account\? Sign up/ }).click();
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

  let failedChunkFetches = 0;
  await page.route(SONG_ROW_CHUNK, async (route) => {
    failedChunkFetches += 1;
    await route.abort('failed');
  });

  await signInWithLocalFixture(
    page,
    `e2e+${testInfo.project.name}-preview-recovery-${testInfo.retry}@example.test`,
  );
  await page.clock.install();
  await openSpotifySongs(page);

  await expect.poll(() => failedChunkFetches).toBe(1);
  await page.clock.fastForward(4_000);
  await expect.poll(() => failedChunkFetches).toBe(1);

  // A fresh Songs visit gets a fresh retry budget, but Chromium's rejected module-map
  // entry prevents another fetch. Exhaust both delayed retries without wall-clock sleeps.
  await page.getByRole('button', { name: 'Catalog', exact: true }).click();
  await page.getByRole('button', { name: 'Songs', exact: true }).click();
  await page.clock.fastForward(4_000);
  await expect.poll(() => failedChunkFetches).toBe(1);
  expect(documentRequests).toHaveLength(1);

  await page.unroute(SONG_ROW_CHUNK);
  const freshChunk = page.waitForResponse(
    (response) => SONG_ROW_CHUNK.test(response.url()) && response.ok(),
  );
  await page.getByRole('button', { name: 'Preview Titanium' }).click();
  await freshChunk;

  await expect.poll(() => documentRequests.length).toBe(2);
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
  expect(documentRequests).toHaveLength(2);
});
