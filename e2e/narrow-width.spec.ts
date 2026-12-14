import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';

const classTitle = 'Narrow Width Smoke';
const instructor = 'Responsive Tester';
const anthem = 'Smoke Anthem';
const reprise = 'Smoke Reprise';
const artist = 'The Testers';

const viewports = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  // CSS layout equivalent of 200% zoom on a 1280×800 viewport.
  { width: 640, height: 400 },
  { width: 680, height: 800 },
  { width: 953, height: 800 },
  { width: 1280, height: 800 },
];

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });
const trackRow = (page: Page, title: string) =>
  page
    .getByRole('button', { name: new RegExp(`${title}.*${artist}`) })
    .and(page.locator('[data-track-select-id]'));

async function expectNoOverflow(
  page: Page,
  surface: string,
  scrollContainer = page.locator('html'),
) {
  await expect
    .poll(() => scrollContainer.evaluate((element) => element.scrollWidth - element.clientWidth), {
      message: `${surface} horizontal overflow in CSS pixels`,
    })
    .toBeLessThanOrEqual(1);
}

async function createClass(page: Page) {
  const signUp = page.getByRole('button', {
    name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/,
  });
  await page.goto('/');
  const signIn = page.locator('#marketing-signin-btn');
  await expect(signIn).toBeVisible();
  await expectNoOverflow(page, 'Marketing');
  await signIn.click();
  await expect(signUp).toBeVisible();
  await expectNoOverflow(page, 'Sign in');
  await signUp.click();
  await page.getByLabel('Name', { exact: true }).fill(instructor);
  await page.getByLabel('Email', { exact: true }).fill(`rf-303-${randomUUID()}@example.test`);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await button(page, 'Create account').click();
  await button(page, 'Skip tutorial').click();
  await expect(page.getByText('There are no classes yet.', { exact: true })).toBeVisible();
  await expectNoOverflow(page, 'Empty Classes');

  await button(page, 'Create').click();
  await button(page, 'From a template').click();
  await page.getByLabel('Class title').fill(classTitle);
  await button(page, 'Cycle').click();
  await button(page, 'Start empty instead').click();
  await button(page, 'Create empty class').click();
  await expect(page).toHaveURL(/\/classes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: classTitle, exact: true })).toBeVisible();
}

async function addManualTrack(page: Page, title: string) {
  const formTitle = page.getByLabel('Track title', { exact: true });
  if (title === anthem) {
    await button(page, 'Manual track').click();
  } else if (!(await formTitle.isVisible())) {
    const addMusic = button(page, 'Add music');
    if (await addMusic.isVisible()) await addMusic.click();
    await page.locator('summary').getByText('Add manually', { exact: true }).click();
  }
  await formTitle.fill(title);
  await page.getByLabel('Track artist', { exact: true }).fill(artist);
  await page.getByLabel('Track duration in minutes and seconds', { exact: true }).fill('3:00');
  await button(page, 'Add track').click();
  await expect(trackRow(page, title)).toBeVisible();
}

async function checkBuilderCover(page: Page, width: number) {
  const cover = page.locator('span[aria-hidden][style*="linear-gradient"]').filter({
    hasText: classTitle,
  });
  const heading = page.getByRole('heading', { name: classTitle, exact: true });
  await expect(cover).toBeVisible();
  const art = (await cover.boundingBox())!;
  const title = (await heading.boundingBox())!;
  expect(art.width).toBeCloseTo(120, 0);
  expect(art.height).toBeCloseTo(120, 0);
  if (width < 640) expect(title.y).toBeGreaterThanOrEqual(art.y + art.height);
  else expect(title.x).toBeGreaterThanOrEqual(art.x + art.width);
}

async function checkIntensity(page: Page, inspector: Locator) {
  await expect(
    page.locator('section[aria-label^="Track inspector for"]:visible .rf-zone-control'),
    'Intensity picker count across visible track inspectors',
  ).toHaveCount(1);
  const control = inspector.locator('.rf-zone-control');
  await expect(control).toHaveCount(1);
  const zones = control.getByRole('button');
  await expect(zones).toHaveCount(5);
  const sizes = await control.evaluate((element) => ({
    control: element.getBoundingClientRect().width,
    parent: element.parentElement!.getBoundingClientRect().width,
    group: element.querySelector('[role="group"]')!.getBoundingClientRect().width,
    summary: element.querySelector('p')!.getBoundingClientRect().width,
  }));
  expect(sizes.control).toBeGreaterThan(0);
  expect(Math.abs(sizes.control - sizes.parent)).toBeLessThanOrEqual(1);
  expect(sizes.group).toBeGreaterThan(2);
  expect(sizes.summary).toBeGreaterThan(0);

  const words = control.locator('.rf-zone-word');
  await expect(words).toHaveCount(5);
  for (const word of await words.all()) {
    await expect(word).toBeVisible();
    expect(
      await word.evaluate((element) => {
        const text = element.getBoundingClientRect();
        const zone = element.closest('button')!.getBoundingClientRect();
        return text.left >= zone.left && text.right <= zone.right;
      }),
    ).toBe(true);
  }
  const [first, second, third] = await Promise.all(
    [0, 1, 2].map((index) => zones.nth(index).boundingBox()),
  );
  expect(second!.x).toBeGreaterThan(first!.x);
  expect(second!.y).toBe(first!.y);
  expect(third!.y).toBeGreaterThan(first!.y);
}

async function checkRunAction(page: Page) {
  const run = page.getByRole('button', { name: /Run live/ });
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  // Probe the visible slice at scroll-top before Playwright can scroll the action clear.
  const hit = await run.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = Math.max(rect.top, 0);
    const bottom = Math.min(rect.bottom, window.innerHeight);
    if (top >= bottom) return true;
    return element.contains(
      document.elementFromPoint(rect.left + rect.width / 2, (top + bottom) / 2),
    );
  });
  expect(hit, 'Run live is unobstructed where visible at scroll-top').toBe(true);
  await run.click({ trial: true });
}

async function checkConnectionsDialog(page: Page) {
  const trigger = button(page, 'Manage connections');
  const root = page.locator('#root');
  const dialog = page.getByRole('dialog', { name: 'Music connections' });
  const close = button(dialog, 'Close connections dialog');
  await trigger.focus();
  await trigger.click();
  await expect(close).toBeFocused();
  await expect(root).toHaveAttribute('inert', '');
  await expect(root).toHaveAttribute('aria-hidden', 'true');
  // Wait for the local provider rows before exercising the multi-control tab order.
  await expect(button(dialog, 'Connect Spotify')).toBeEnabled();
  await expectNoOverflow(page, 'Document with Music connections open');
  await expectNoOverflow(
    page,
    'Music connections scroll container',
    dialog.locator('.overflow-y-auto'),
  );

  const last = dialog.getByRole('button').last();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    await expect(dialog.locator(':focus')).toHaveCount(1);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(root).not.toHaveAttribute('inert', /.*/);
  await expect(root).not.toHaveAttribute('aria-hidden', /.*/);
  await expect(trigger).toBeFocused();
}

for (const viewport of viewports) {
  test(`narrow-width smoke at ${viewport.width}×${viewport.height} CSS px (RF-303)`, async ({
    page,
    baseURL,
  }, info) => {
    const mobile = viewport.width < 640;
    test.skip(mobile !== (info.project.name === 'phone-390'), 'Uses its matching device project');
    await page.setViewportSize(viewport);
    const origin = new URL(baseURL!).origin;
    await page.route(/^https?:\/\//, (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );

    await test.step('Marketing, sign-in, empty Classes and direct Builder entry', async () => {
      await createClass(page);
      expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(viewport.width);
    });

    await test.step('Manual tracks, cover, missing BPM and provisional class shape', async () => {
      await addManualTrack(page, anthem);
      await addManualTrack(page, reprise);
      // Adding a track selects it. Clear that selection before measuring Builder at rest.
      await expect(trackRow(page, reprise)).toHaveAttribute('aria-pressed', 'true');
      await trackRow(page, reprise).click();
      await expect(page.getByRole('region', { name: /^Track inspector for/ })).toHaveCount(0);
      await checkBuilderCover(page, viewport.width);
      await expectNoOverflow(page, 'Builder with tracks');
      const pulse = page.getByRole('region', { name: 'Class Pulse' });
      await expect(pulse.getByText('◇ auto-shaped', { exact: true })).toBeVisible();
      await expect(trackRow(page, anthem).getByText('No BPM set', { exact: true })).toBeVisible();
      await expect(trackRow(page, reprise).getByText('No BPM set', { exact: true })).toBeVisible();
      await expect(page.getByText(/^no BPM set$/)).toBeVisible();
      await button(page, 'Show timeline').click();
      await expect(page.getByRole('img', { name: /^Auto-banded segments:/ })).toBeVisible();
      await expect(page.getByText('auto', { exact: true })).toBeVisible();
      await expect(page.getByText('No segments yet.', { exact: true })).toBeHidden();
      await expectNoOverflow(page, 'Builder with timeline');
      await button(page, 'Hide timeline').click();
    });

    await test.step('Inspector layout, Advanced disclosure and reachable Run live', async () => {
      await trackRow(page, anthem).click();
      const inspector = page.getByRole('region', { name: `Track inspector for ${anthem}` });
      await expect(button(inspector, 'Add cue')).toBeVisible();
      await checkIntensity(page, inspector);
      await expectNoOverflow(page, 'Builder with inspector');
      await checkRunAction(page);
      const advanced = inspector.locator('summary').getByText('Advanced timing and placement');
      const downbeat = inspector.getByLabel(/^Downbeat/);
      await expect(advanced).toBeVisible();
      await expect(downbeat).toBeHidden();
      await advanced.click();
      await expect(downbeat).toBeVisible();
      await expectNoOverflow(page, 'Builder with Advanced open');
      await page.screenshot({ path: `.state/shots/rf-303-${viewport.width}-advanced.png` });
    });

    await test.step('Music navigation and Account dialog keyboard behavior', async () => {
      await button(page, 'Music').click();
      await expect(page).toHaveURL(/\/music$/);
      await expect(page.getByRole('heading', { name: 'Your library', exact: true })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Music services' })).toBeVisible();
      await expectNoOverflow(page, 'Music');
      await button(page, 'Account').click();
      await expect(page.getByRole('heading', { name: instructor, exact: true })).toBeVisible();
      await expectNoOverflow(page, 'Account');
      await checkConnectionsDialog(page);
    });

    await test.step('Reopen Builder from Classes and run Live at rest without music', async () => {
      await button(page, 'Classes').click();
      await expect(page.getByRole('heading', { name: 'Your classes' })).toBeVisible();
      await page.getByRole('button', { name: new RegExp(`^${classTitle}`) }).click();
      const heading = page.getByRole('heading', { name: classTitle, exact: true });
      await expect(heading).toBeVisible();
      await page.getByRole('button', { name: /Run live/ }).click();
      await button(page, 'Run without music').click();
      await expect(page.getByText('Press play to start', { exact: true })).toBeVisible();
      await expect(page.getByText('No cue set', { exact: true })).toBeHidden();
      const liveScrollContainer = page.locator('.overflow-y-auto').filter({
        has: page.locator('[data-live-region="teaching"]'),
      });
      await expectNoOverflow(page, 'Document with Live at rest');
      await expectNoOverflow(page, 'Live at rest scroll container', liveScrollContainer);
      await button(page, 'End Class').click();
      await expect(heading).toBeVisible();
    });
  });
}
