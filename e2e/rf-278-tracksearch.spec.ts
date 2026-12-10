import { expect, test } from '@playwright/test';

const kept = {
  provider: 'soundcloud',
  providerTrackId: 'rf-278-kept',
  providerUri: null,
  title: 'Kept fixture song',
  artist: 'Fixture artist',
  albumArtUrl: null,
  durationMs: 180_000,
};

function holdResponse() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('TrackSearch keyboard paging recovers from a current 409 after an in-place refresh', async ({
  page,
}, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL!).origin;
  await page.route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  let expiresAt: number | null = null;
  await page.route('**/api/v1/providers/connections', (route) =>
    route.fulfill({
      json: [
        {
          id: 'rf-278-connection',
          userId: 'fixture',
          provider: 'soundcloud',
          providerUserId: null,
          scope: null,
          expiresAt,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }),
  );
  await page.route('**/api/v1/providers/soundcloud/connect', (route) => {
    expiresAt = null;
    return route.continue(); // The local Worker runs the mock in-place connection flow.
  });
  const cursorRequests: string[] = [];
  const firstPage = holdResponse();
  const expiredPage = holdResponse();
  await page.route('**/api/v1/providers/soundcloud/likes*', async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    if (cursor === null) {
      await firstPage.promise;
      await route.fulfill({ json: [kept], headers: { 'X-RitmoFit-Next-Cursor': 'cursor-2' } });
      return;
    }
    cursorRequests.push(cursor);
    if (cursorRequests.length === 1) {
      await expiredPage.promise;
      expiresAt = 1;
      await route.fulfill({
        status: 409,
        json: {
          error: { code: 'REAUTH_REQUIRED', message: 'Reconnect your SoundCloud account.' },
        },
      });
      return;
    }
    await route.fulfill({
      json: [kept, { ...kept, providerTrackId: 'rf-278-new', title: 'Recovered fixture song' }],
    });
  });

  const shot = async (name: string) => {
    const width = page.viewportSize()!.width;
    expect(await page.evaluate(() => window.innerWidth)).toBe(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: testInfo.outputPath(name + '.png'), scale: 'css' });
  };

  await page.goto('/');
  await page.locator('#marketing-signin-btn').click();
  await page
    .getByRole('button', { name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/ })
    .click();
  await page.getByLabel('Name').fill('TrackSearch Fixture');
  await page.getByLabel('Email').fill(`rf278-${testInfo.project.name}@example.test`);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'From a template' }).click();
  await page.getByLabel('Class title').fill('TrackSearch Fixture Ride');
  await page.getByRole('button', { name: 'Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Start empty instead' }).click();
  await page.getByRole('button', { name: 'Create empty class' }).click();
  await page.getByRole('button', { name: 'Music search' }).click();

  const likes = page.getByRole('button', { name: 'My likes' });
  await likes.focus();
  await page.keyboard.press('Enter');
  const loading = page.getByText('Loading your SoundCloud likes…', { exact: true }).filter({
    visible: true,
  });
  await expect(loading.last()).toBeVisible();
  await shot('first-page-loading');
  firstPage.resolve();

  const more = page.getByRole('button', { name: 'Load more songs' });
  await expect(more).toBeEnabled();
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Loading more songs…' })).toBeDisabled();
  await shot('load-more-loading');
  expiredPage.resolve();

  const manage = page.getByRole('button', { name: 'Manage connections (session expired)' });
  await expect(manage).toBeFocused();
  await shot('current-expiry');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Music connections' });
  await dialog.getByRole('button', { name: 'Reconnect SoundCloud' }).click();
  await expect(dialog.getByText('Music connection refreshed.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close connections dialog' }).click();

  await expect(more).toBeEnabled();
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Recovered fixture song', { exact: true })).toBeVisible();
  await expect(page.getByText('Kept fixture song', { exact: true })).toHaveCount(1);
  await expect(manage).toHaveCount(0);
  await expect(likes).toBeFocused();
  expect(cursorRequests).toEqual(['cursor-2', 'cursor-2']);
  await shot('recovered');
});
