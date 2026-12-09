import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const title = 'Live layout fixture with a title that wraps on a short phone';

test.use({ serviceWorkers: 'block' });

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  return path;
}

async function expectCentered(region: Locator) {
  const gaps = await region.evaluate((body) => {
    const outer = body.getBoundingClientRect();
    return {
      before: body.firstElementChild!.getBoundingClientRect().top - outer.top,
      after: outer.bottom - body.lastElementChild!.getBoundingClientRect().bottom,
    };
  });
  expect(gaps.before).toBeGreaterThan(0);
  expect(gaps.before).toBeCloseTo(gaps.after, 0);
}

for (const ignoreSafeCenter of [false, true]) {
  const mode = ignoreSafeCenter ? 'without safe center' : 'with safe center support';
  test(`Live preflight and playback recovery keep controls reachable ${mode} (RF-276)`, async ({
    page,
  }, testInfo) => {
    await checkLiveLayout(page, testInfo, ignoreSafeCenter);
  });
}

async function checkLiveLayout(page: Page, testInfo: TestInfo, ignoreSafeCenter: boolean) {
  // The local Worker serves mock search results. Blocking the SoundCloud widget
  // script gives us a deterministic playback failure without provider traffic.
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));
  let strippedSafeCenter = false;
  if (ignoreSafeCenter) {
    // Drop only the unsupported declaration, leaving any preceding fallback in place.
    await page.route('**/assets/*.css', async (route) => {
      const response = await route.fetch();
      const css = await response.text();
      const fallbackCss = css.replace(/justify-content:\s*safe center\s*;?/g, '');
      strippedSafeCenter ||= css !== fallbackCss;
      await route.fulfill({ response, body: fallbackCss });
    });
  }
  await page.goto('/');
  if (ignoreSafeCenter) expect(strippedSafeCenter).toBe(true);
  await page.locator('#marketing-signin-btn').click();
  await page
    .getByRole('button', { name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/ })
    .click();
  await page.getByLabel('Name').fill('Live Layout Tester');
  await page.getByLabel('Email').fill(`rf-276-${randomUUID()}@example.test`);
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
  if (!shortViewport) await expectCentered(preflightBody);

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
  const cue = page.locator('[data-live-region="focal"] > div').first();
  const cueBounds = await cue.evaluate((body, enlargeCue) => {
    const cueText = body.children[1] as HTMLElement;
    // Model enlarged text on the short screen without changing the fixture's
    // playback state. The card can grow into the outer Live scrollport.
    if (enlargeCue) cueText.style.minHeight = '500px';
    const bounds = body.getBoundingClientRect();
    const first = body.firstElementChild!.getBoundingClientRect();
    const last = body.lastElementChild!.getBoundingClientRect();
    cueText.style.removeProperty('min-height');
    return {
      before: first.top - bounds.top,
      after: bounds.bottom - last.bottom,
      height: bounds.height,
    };
  }, shortViewport && ignoreSafeCenter);
  expect(cueBounds.before).toBeGreaterThanOrEqual(0);
  expect(cueBounds.after).toBeGreaterThanOrEqual(0);
  if (!shortViewport) expect(cueBounds.before).toBeCloseTo(cueBounds.after, 0);
  if (shortViewport && ignoreSafeCenter) expect(cueBounds.height).toBeGreaterThan(480);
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
  await expect(link).toHaveText('Open in SoundCloud');
  await expect(link).toHaveAccessibleName('Open in SoundCloud — Instinct');
  await expect(link).toHaveAttribute('href', 'https://soundcloud.com/x/instinct');
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport({ ratio: 0.99 });
  if (shortViewport) {
    expect(await recovery.evaluate((panel) => panel.scrollTop)).toBeGreaterThan(0);
  }
  await testInfo.attach('recovery-keyboard', {
    path: await capture(page, testInfo, 'recovery-keyboard'),
  });

  if (shortViewport) {
    // At the scroll origin the whole heading and the start of the error must
    // still be reachable after opening the handoff in the capped panel.
    const origin = await recovery.evaluate((panel) => {
      panel.scrollTop = 0;
      const bounds = panel.getBoundingClientRect();
      return {
        overflow: panel.scrollHeight - panel.clientHeight,
        headingOffset: panel.querySelector('h2')!.getBoundingClientRect().top - bounds.top,
      };
    });
    expect(origin.overflow).toBeGreaterThan(0);
    expect(origin.headingOffset).toBeGreaterThanOrEqual(0);
    await expect(recovery.getByRole('heading', { name: 'Playback stopped' })).toBeInViewport({
      ratio: 0.99,
    });
    await expect(recovery.getByText('The SoundCloud player failed to load.')).toBeInViewport({
      ratio: 0.99,
    });
  }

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
  const pause = page.getByRole('button', { name: 'Pause', exact: true });
  await expect(pause).toBeVisible();
  await expect(pause).toBeFocused();
}
