import { expect, test, type Page, type TestInfo } from '@playwright/test';

const title = 'Live layout fixture with a title that wraps on a short phone';

test.use({ serviceWorkers: 'block' });

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  return path;
}

test('Live preflight and playback recovery keep controls reachable (RF-276)', async ({
  page,
}, testInfo) => {
  // The local Worker serves mock search results. Blocking the SoundCloud widget
  // script gives us a deterministic playback failure without provider traffic.
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));
  await page.goto('/');
  await page.locator('#marketing-signin-btn').click();
  await page
    .getByRole('button', { name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/ })
    .click();
  await page.getByLabel('Name').fill('Live Layout Tester');
  await page.getByLabel('Email').fill(`rf-276-${testInfo.project.name}-${Date.now()}@example.test`);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'From a template' }).click();
  await page.getByLabel('Class title').fill(title);
  await page.getByRole('button', { name: 'Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Start empty instead' }).click();
  await page.getByRole('button', { name: 'Create empty class' }).click();
  await page.getByRole('button', { name: 'Music search' }).click();
  await page.getByPlaceholder('Search SoundCloud…').fill('Instinct');
  await page.getByPlaceholder('Search SoundCloud…').press('Enter');
  await page.getByRole('button', { name: 'Add Instinct by Lane 8', exact: true }).click();
  await expect(
    page.getByRole('button', { name: /^Reorder Instinct, position 1 of/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close music' }).click();

  const shortViewport = testInfo.project.name === 'phone-390';
  await page.getByRole('button', { name: /Run live/ }).click();
  if (shortViewport) await page.setViewportSize({ width: 390, height: 480 });

  const heading = page.getByRole('heading', { name: title, level: 1 });
  const start = page.getByRole('button', { name: 'Start class' });
  const withoutMusic = page.getByRole('button', { name: 'Run without music' });
  const checks = page.getByText('What playback checks cover', { exact: true });
  const trackDetails = page.getByText('Track details', { exact: true });
  const manage = page.getByRole('button', { name: 'Manage connections' });
  const preflightBody = heading.locator('xpath=ancestor::header/following-sibling::div');
  await expect(start).toBeEnabled();
  await expect(heading).toBeFocused();
  await expect.soft(preflightBody).toHaveCSS('justify-content', 'safe center', { timeout: 1000 });
  if (!shortViewport) {
    const gaps = await preflightBody.evaluate((body) => {
      const outer = body.getBoundingClientRect();
      const inner = body.firstElementChild!.getBoundingClientRect();
      return { before: inner.top - outer.top, after: outer.bottom - inner.bottom };
    });
    expect.soft(gaps.before).toBeGreaterThan(0);
    expect.soft(gaps.before).toBeCloseTo(gaps.after, 0);
  }

  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Exit', exact: true })).toBeFocused();
  for (const action of [start, withoutMusic, checks]) {
    await page.keyboard.press('Tab');
    await expect(action).toBeFocused();
    await expect(action).toBeInViewport({ ratio: 0.99 });
  }
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(trackDetails).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(manage).toBeFocused();
  await expect(manage).toBeInViewport({ ratio: 0.99 });
  if (shortViewport) {
    expect(
      await heading.evaluate((node) => node.closest('.overflow-y-auto')!.scrollTop),
    ).toBeGreaterThan(0);
  }
  await testInfo.attach('preflight-keyboard', {
    path: await capture(page, testInfo, 'preflight-keyboard'),
  });

  for (const action of [trackDetails, checks, withoutMusic, start]) {
    await page.keyboard.press('Shift+Tab');
    await expect(action).toBeFocused();
    await expect(action).toBeInViewport({ ratio: 0.99 });
  }
  await page.keyboard.press('Enter');

  const recovery = page.getByRole('alert', { name: 'Playback recovery' });
  await expect(recovery.getByRole('heading', { name: 'Playback stopped' })).toBeVisible();
  await expect(recovery).toBeFocused();
  await expect.soft(recovery).toHaveCSS('justify-content', 'safe center', { timeout: 1000 });
  await expect
    .soft(page.locator('[data-live-region="focal"] > div').first())
    .toHaveCSS('justify-content', 'safe center', { timeout: 1000 });
  if (shortViewport) {
    // Full List caps the pinned panel on short screens. Open the handoff below
    // that fold using the keyboard so the panel itself has to scroll.
    await page.getByRole('tab', { name: 'Full List' }).click();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'End Class' })).toBeFocused();
  }

  const continueWithoutMusic = recovery.getByRole('button', { name: 'Continue without music' });
  const handoff = recovery.getByText('Open in music app', { exact: true });
  for (const action of [
    recovery.getByRole('button', { name: 'Retry playback' }),
    continueWithoutMusic,
    recovery.getByRole('button', { name: 'Manage music connection' }),
    handoff,
  ]) {
    await page.keyboard.press('Tab');
    await expect(action).toBeFocused();
    await expect(action).toBeInViewport({ ratio: 0.99 });
  }
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const link = recovery.getByRole('link', { name: /SoundCloud/ });
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport({ ratio: 0.99 });
  if (shortViewport) {
    expect(await recovery.evaluate((panel) => panel.scrollTop)).toBeGreaterThan(0);
  }
  await testInfo.attach('recovery-keyboard', {
    path: await capture(page, testInfo, 'recovery-keyboard'),
  });

  for (const action of [
    handoff,
    recovery.getByRole('button', { name: 'Manage music connection' }),
    continueWithoutMusic,
  ]) {
    await page.keyboard.press('Shift+Tab');
    await expect(action).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await expect(recovery).toBeHidden();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
});
