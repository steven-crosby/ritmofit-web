import { expect, test, type Page } from '@playwright/test';

const navLinks = [
  ['Product', '#product'],
  ['Method', '#method'],
  ['Live mode', '#studios'],
  ['See class shape', '#class-shape'],
] as const;

async function expectPasswordReveal(page: Page, label: string) {
  const field = page.getByLabel(label, { exact: true });
  const show = page.getByRole('button', { name: `Show ${label.toLowerCase()}`, exact: true });
  await expect(field).toHaveAttribute('type', 'password');
  await expect(show).toBeVisible();
  const bounds = await show.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(44);
  expect(bounds?.height).toBeGreaterThanOrEqual(44);

  await field.focus();
  await page.keyboard.press('Tab');
  await expect(show).toBeFocused();
  await page.keyboard.press('Space');
  await expect(field).toHaveAttribute('type', 'text');

  const hide = page.getByRole('button', { name: `Hide ${label.toLowerCase()}`, exact: true });
  await expect(hide).toBeFocused();
  await page.keyboard.press('Space');
  await expect(field).toHaveAttribute('type', 'password');
}

for (const width of [320, 390, 1440]) {
  test(`landing links and password reveal controls at ${width}px`, async ({ page }, testInfo) => {
    const viewport = page.viewportSize()!;
    test.skip((width === 1440) !== (viewport.width === 1440), 'Uses its matching device project');
    await page.setViewportSize({ width, height: viewport.height });

    await page.goto('/');
    const header = page.getByRole('banner');
    const nav = header.getByRole('navigation', { name: 'Marketing navigation' });
    await header.getByRole('link', { name: 'Ritmo Studio home' }).focus();
    for (const [name, href] of navLinks) {
      const link = nav.getByRole('link', { name, exact: true });
      await expect(link).toHaveAttribute('href', href);
      await page.keyboard.press('Tab');
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport();
    }
    await expect(header.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Start building' })).toBeVisible();
    await expect
      .poll(() => header.evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeLessThanOrEqual(1);
    await page.screenshot({
      path: `.state/shots/${testInfo.project.name}-rf-256-landing-${width}.png`,
    });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#class-shape$/);
    await expect(page.locator('#class-shape')).toBeInViewport();

    await page.goto('/sign-in');
    // Session bootstrap can briefly show WorkspaceLoadingState's h1,
    // "Restoring your workspace…". Wait for the Login heading by name
    // so evaluate cannot hit a detached node.
    const formHeading = page.getByRole('heading', {
      level: 1,
      name: 'Welcome back, instructor.',
    });
    const brandHeading = page.getByRole('heading', { level: 2, name: 'The room starts here.' });
    await expect(formHeading).toBeVisible();
    await expect(brandHeading).toBeVisible();
    const [formSize, brandSize] = await Promise.all([
      formHeading.evaluate((element) => parseFloat(getComputedStyle(element).fontSize)),
      brandHeading.evaluate((element) => parseFloat(getComputedStyle(element).fontSize)),
    ]);
    expect(formSize).toBeGreaterThan(brandSize);
    expect(formSize).toBeGreaterThanOrEqual(24);
    await expectPasswordReveal(page, 'Password');
    await page.screenshot({
      path: `.state/shots/${testInfo.project.name}-rf-256-sign-in-${width}.png`,
    });

    await page.goto('/reset-password?token=layout-fixture');
    await expectPasswordReveal(page, 'New password');
    await expectPasswordReveal(page, 'Confirm password');
    await page.screenshot({
      path: `.state/shots/${testInfo.project.name}-rf-256-reset-${width}.png`,
    });
  });
}
