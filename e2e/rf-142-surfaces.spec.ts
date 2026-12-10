import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

async function signUp(page: Page, name: string) {
  const response = await page.request.post('/api/auth/sign-up/email', {
    data: { name, email: `e2e+rf142-${randomUUID()}@example.test`, password: 'e2e-pass-1234' },
  });
  await expect(response).toBeOK();
}

async function createClass(page: Page, title: string, withTrack = false) {
  const response = await page.request.post('/api/v1/classes', {
    data: { title, mode: 'empty', template: 'cycle' },
  });
  await expect(response).toBeOK();
  const { id }: { id: string } = await response.json();
  if (withTrack) {
    const added = await page.request.post(`/api/v1/classes/${id}/tracks`, {
      data: { track: { title: 'Warm-up song', artist: 'Test artist', durationMs: 240_000 } },
    });
    await expect(added).toBeOK();
  }
  return id;
}

/**
 * What the keyboard reaches: the focused control's accessible name (from the browser's own
 * accessibility tree) beside the text a sighted person reads on it (text under aria-hidden
 * or hidden by CSS does not count).
 */
async function walkWithKeyboard(page: Page, maxStops: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Accessibility.enable');
  const stops: { name: string; visibleText: string; tag: string }[] = [];
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const first = await page.evaluate(() => {
    document.body.setAttribute('tabindex', '-1');
    document.body.focus();
    document.body.removeAttribute('tabindex');
    return true;
  });
  expect(first).toBe(true);
  for (let step = 0; step < maxStops; step++) {
    await page.keyboard.press('Tab');
    const visibleText = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body) return null;
      const parts: string[] = [];
      const walk = (node: Node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          parts.push(node.textContent ?? '');
          return;
        }
        if (!(node instanceof HTMLElement)) return;
        if (node.getAttribute('aria-hidden') === 'true') return;
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return;
        if (node.classList.contains('sr-only')) return;
        node.childNodes.forEach(walk);
      };
      walk(active);
      return parts.join('').replace(/\s+/g, ' ').trim();
    });
    if (visibleText === null) break;
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'document.activeElement' });
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', {
      objectId: result.objectId,
      fetchRelatives: false,
    });
    const tag = await page.evaluate(() => document.activeElement!.tagName.toLowerCase());
    stops.push({ name: String(nodes[0]?.name?.value ?? ''), visibleText, tag });
  }
  return stops;
}

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

test('every control the keyboard reaches on Classes has an accessible name containing its visible text (RF-142, WCAG 2.5.3)', async ({
  page,
}, info) => {
  await signUp(page, 'Keyboard Name Tester');
  const titles = ['Alpha ride', 'Bravo ride', 'Charlie ride'];
  for (const title of titles) await createClass(page, title);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Your Classes' })).toBeVisible();
  await expect(page.getByText('Alpha ride').first()).toBeVisible();

  const stops = await walkWithKeyboard(page, 90);
  await page.screenshot({
    path: `.state/shots/${info.project.name}-rf-142-classes-keyboard.png`,
    fullPage: true,
  });

  // The walk is real: it reached the destination tabs, Create, the templates and class rows.
  const names = stops.map((stop) => stop.name);
  expect(stops.length).toBeGreaterThanOrEqual(12);
  for (const expected of ['Classes', 'Music', 'Live', 'Account', 'Create']) {
    expect(names, `${expected} is reachable by keyboard`).toContain(expected);
  }
  expect(names.some((name) => name.startsWith('Alpha ride'))).toBe(true);
  // The signed-in name is an identity marker, never a tab stop.
  expect(names.join('|')).not.toContain('Signed in as');

  const mismatches = stops
    .filter((stop) => stop.visibleText !== '')
    .filter((stop) => !normalize(stop.name).includes(normalize(stop.visibleText)))
    .map((stop) => `<${stop.tag}> visible "${stop.visibleText}" but named "${stop.name}"`);
  expect(mismatches).toEqual([]);
});

test('the Music service chips keep their names whole at tablet width, with status text of at least 11px (RF-142)', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'desktop-1440', 'Sets its own tablet and desktop widths');
  await signUp(page, 'Steven');
  await createClass(page, 'Tablet ride');

  for (const width of [713, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    // The signed-in name is a marker with its own initial, beside the tabs, not one of them.
    const nav = page.locator('nav.rf-destination-nav');
    const identity = nav.locator('p', { hasText: 'Signed in as' });
    await expect(identity).toBeVisible();
    await expect(identity.getByText('Steven', { exact: true })).toBeVisible();
    await expect(identity.getByTestId('nav-identity-chip')).toHaveText('S');
    expect(await identity.evaluate((node) => node.querySelectorAll('a, button').length)).toBe(0);

    await nav.getByRole('button', { name: 'Music', exact: true }).click();
    const services = page.getByRole('group', { name: 'Music services' });
    await expect(services.getByRole('button')).toHaveCount(3);
    const chips = await services.getByRole('button').all();
    for (const chip of chips) {
      const name = chip.locator('span.truncate');
      const [clipped, statusSize] = await Promise.all([
        name.evaluate((node) => node.scrollWidth - node.clientWidth),
        chip.locator('.font-data').evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
      ]);
      expect(
        clipped,
        `${await name.textContent()} is not clipped at ${width}px`,
      ).toBeLessThanOrEqual(0);
      expect(statusSize).toBeGreaterThanOrEqual(11);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: `.state/shots/rf-142-music-${width}.png`, fullPage: true });

    // Account names the person itself, so the marker steps aside there.
    await nav.getByRole('button', { name: 'Account', exact: true }).click();
    await expect(identity).toHaveCount(0);
  }
});

test('the Live queue says that its two buttons set the order (RF-142)', async ({ page }, info) => {
  await signUp(page, 'Live Order Tester');
  await createClass(page, 'A long class title that must stay on one line at phone width', true);
  await page.goto('/');
  await page.getByRole('button', { name: 'Live', exact: true }).click();

  const order = page.getByRole('group', { name: 'Order by' });
  await expect(order.getByText('Order by', { exact: true })).toBeVisible();
  const buttons = order.getByRole('button');
  await expect(buttons).toHaveText(['Ready to teach', 'Needs work']);
  for (const button of await buttons.all()) {
    const box = await button.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await expect(button).toBeInViewport();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  await page.screenshot({
    path: `.state/shots/${info.project.name}-rf-142-live-order.png`,
    fullPage: true,
  });
});
