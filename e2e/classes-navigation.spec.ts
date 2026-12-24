import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';

const QA_TITLE = '[QA] Test ride';
const TITLES = ['First ride', 'Second ride', 'Third ride', 'Fourth ride', 'Fifth ride', QA_TITLE];
const OLDER_TITLES = Array.from({ length: 18 }, (_, index) => `Older ride ${index + 1}`);
const CYCLE_METADATA = 'Cycle · 0 tracks · 0:00';

function classButton(region: Locator, title: string) {
  return region.getByRole('button', { name: `${title} ${CYCLE_METADATA}`, exact: true });
}

async function tabTo(page: Page, target: Locator, key = 'Tab') {
  for (let step = 0; step < 20; step++) {
    await page.keyboard.press(key);
    if (await target.evaluate((node) => node === document.activeElement)) return;
  }
  await expect(target).toBeFocused();
}

function appToolbar(page: Page) {
  return page.locator('header').filter({
    has: page.getByRole('button', { name: 'Classes', exact: true }),
  });
}

function classesToolbar(page: Page) {
  return page.locator('header').filter({
    has: page.getByRole('heading', { name: 'Your Classes' }),
  });
}

async function expectBelowToolbars(control: Locator, ...toolbars: Locator[]) {
  await expect
    .poll(async () => {
      const top = await control.evaluate((element) => element.getBoundingClientRect().top);
      const bottoms = await Promise.all(
        toolbars.map((toolbar) =>
          toolbar.evaluate((element) => element.getBoundingClientRect().bottom),
        ),
      );
      return top - Math.max(...bottoms);
    })
    .toBeGreaterThanOrEqual(0);
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    )
    .toBe(true);
}

async function expectRecentsJumpAndTraversal(page: Page, stickyCreate: boolean) {
  const recents = page.getByRole('region', { name: 'Recents' });
  const recentsHeading = recents.getByRole('heading', { name: 'Recents' });
  const app = appToolbar(page);
  const classes = classesToolbar(page);
  const lastRow = page.getByRole('region', { name: 'Jump back in' }).getByRole('listitem').last();
  const lastMenu = lastRow.getByRole('button', { name: /^More actions — / });
  const lastClass = lastRow.getByRole('button', { name: /Cycle · 0 tracks · 0:00$/ });

  await tabTo(page, page.getByRole('button', { name: 'Go to Recents' }));
  await page.keyboard.press('Enter');
  await expect(recentsHeading).toBeFocused();
  await expectBelowToolbars(recentsHeading, app, classes);

  const create = page.getByRole('button', { name: 'Create', exact: true });
  if (stickyCreate) await expectBelowToolbars(create, app);

  await page.keyboard.press('Shift+Tab');
  await expect(lastMenu).toBeFocused();
  await expectBelowToolbars(lastMenu, app, classes);
  await page.keyboard.press('Shift+Tab');
  await expect(lastClass).toBeFocused();
  await expectBelowToolbars(lastClass, app, classes);
  await page.keyboard.press('Tab');
  await expect(lastMenu).toBeFocused();
  await expectBelowToolbars(lastMenu, app, classes);
  await page.keyboard.press('Tab');
  const all = recents.getByRole('button', { name: 'All', exact: true });
  await expect(all).toBeFocused();
  await expectBelowToolbars(all, app, classes);
}

async function expectRehearsalReturn(page: Page, menu: Locator, title: string) {
  await tabTo(page, menu);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const rehearsal = page.getByRole('button', { name: `Rehearsal view — ${title}` });
  await expect(rehearsal).toBeFocused();
  await expect(rehearsal).toBeEnabled();
  await expect(rehearsal).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Class Summary' });
  await expect(dialog.getByRole('heading', { name: title })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(menu).toBeFocused();
  await expectBelowToolbars(menu, appToolbar(page), classesToolbar(page));
}

async function expectCreateMenuTraversal(page: Page, create: Locator, cycle: Locator) {
  await tabTo(page, create);
  await expectBelowToolbars(create, appToolbar(page));
  // Leaving backwards should keep the natural destination, even with the menu open.
  await page.keyboard.press('Shift+Tab');
  const previous = await page.evaluateHandle(() => document.activeElement);
  await page.keyboard.press('Tab');
  await expect(create).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+Tab');
  expect(await previous.evaluate((node) => node === document.activeElement)).toBe(true);
  await expect(create).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'New class', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();
  await expect(create).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Create a class' });
  await expect(dialog.getByRole('heading', { name: 'Start with an empty class' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();
  await page.keyboard.press('Enter');
  for (const action of ['New class', 'From a template', 'Import a playlist']) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: action, exact: true })).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(cycle).toBeFocused();
  await expect(create).toHaveAttribute('aria-expanded', 'false');
  // The desktop Classes toolbar sits beside the template grid. Check the card's
  // actual hit target at every width as well as the app header above it.
  await expectBelowToolbars(cycle, appToolbar(page));
  await page.screenshot({
    path: `.state/shots/${page.viewportSize()!.width}-rf-259-create-exit.png`,
  });
}

async function expectTabOutOfRowMenu(page: Page, firstMenu: Locator, shelf: Locator) {
  await expect(firstMenu).toBeFocused();
  await page.keyboard.press('Enter');
  for (const action of ['Rehearsal view', 'Duplicate', 'Delete']) {
    await page.keyboard.press('Tab');
    await expect(shelf.getByRole('button', { name: `${action} — First ride` })).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(classButton(shelf, 'Second ride')).toBeFocused();
  await expect(firstMenu).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Tab');
  const nextMenu = shelf.getByRole('button', { name: 'More actions — Second ride' });
  await expect(nextMenu).toBeFocused();
  await expectBelowToolbars(nextMenu, appToolbar(page), classesToolbar(page));
  await nextMenu.click();
  await expect(nextMenu).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(nextMenu).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(firstMenu).toBeFocused();
}

for (const surface of ['Music connections', 'Class Summary', 'Delete confirmation']) {
  test(`the delayed signup tutorial waits for ${surface} to close`, async ({ page }) => {
    const signup = await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Tutorial focus tester',
        email: `e2e+tutorial-${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    });
    await expect(signup).toBeOK();
    const title = 'Rehearsal tutorial ride';
    await expect(
      await page.request.post('/api/v1/classes', {
        data: { title, mode: 'empty', template: 'cycle' },
      }),
    ).toBeOK();
    await page.addInitScript(() => {
      localStorage.setItem('ritmofit:onboarding-video:pending-signup:v1', '1');
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asset = '**/assets/OnboardingVideoDialog-*.js';
    await page.route(asset, async (route) => {
      await held;
      await route.continue();
    });
    const requested = page.waitForRequest(asset);
    const delivered = page.waitForResponse(asset);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await requested;
    try {
      if (surface === 'Music connections') {
        await page.getByRole('button', { name: 'Music', exact: true }).click();
        await page.getByRole('button', { name: 'Manage connections' }).click();
      } else {
        await page.getByRole('button', { name: `More actions — ${title}` }).click();
        await page
          .getByRole('button', {
            name: surface === 'Class Summary' ? `Rehearsal view — ${title}` : `Delete — ${title}`,
          })
          .click();
      }
      const foreground = page.getByRole('dialog', {
        name: surface === 'Delete confirmation' ? /^Delete '/ : surface,
      });
      await expect(foreground).toBeVisible();
      await expect
        .poll(() => foreground.evaluate((dialog) => dialog.contains(document.activeElement)))
        .toBe(true);

      release();
      const response = await delivered;
      expect(response.ok()).toBe(true);
      await page.evaluate(async (url) => {
        await import(url);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      }, response.url());
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect
        .poll(() => foreground.evaluate((dialog) => dialog.contains(document.activeElement)))
        .toBe(true);

      await page.keyboard.press('Escape');
      await expect(foreground).toHaveCount(0);
      const tutorial = page.getByRole('dialog', { name: 'New instructor four-count tutorial' });
      await expect(tutorial.getByRole('button', { name: 'Skip tutorial' })).toBeFocused();
      await tutorial.getByRole('button', { name: 'Skip tutorial' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    } finally {
      release();
    }
  });
}

test('Classes shows each class once and opens classes and templates by keyboard', async ({
  page,
}, info) => {
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: {
      name: 'Alexandria Marie Catherine Parker Robinson, Rhythm Fitness Lead Instructor',
      email: `e2e+classes-${randomUUID()}@example.test`,
      password: 'e2e-pass-1234',
    },
  });
  await expect(signup).toBeOK();

  const ids = new Map<string, string>();
  // Open in reverse shelf order, then open the QA class last.
  for (const title of [...OLDER_TITLES, ...TITLES.slice(0, -1).reverse(), QA_TITLE]) {
    const response = await page.request.post('/api/v1/classes', {
      data: { title, mode: 'empty', template: 'cycle' },
    });
    await expect(response).toBeOK();
    const { id }: { id: string } = await response.json();
    ids.set(title, id);
    if (TITLES.includes(title)) {
      await expect(await page.request.post(`/api/v1/classes/${id}/opened`)).toBeOK();
    }
  }

  await page.goto('/');
  const jump = page.getByRole('region', { name: 'Jump back in' });
  const recents = page.getByRole('region', { name: 'Recents' });
  const templates = page.getByRole('group', { name: 'Class templates' });
  const cycle = templates.getByRole('button', { name: 'Cycle Blocks for a ride.', exact: true });
  const next = jump.getByRole('button', { name: 'Go to Recents' });
  const first = classButton(jump, 'First ride');
  const firstMenu = jump.getByRole('button', { name: 'More actions — First ride' });

  await expect(jump.getByRole('listitem')).toHaveCount(4);
  await expect(recents.getByRole('listitem')).toHaveCount(2 + OLDER_TITLES.length);
  for (const [index, title] of TITLES.entries()) {
    const section = index < 4 ? jump : recents;
    await expect(classButton(section, title)).toBeVisible();
    await expect(classButton(page.locator('main'), title)).toHaveCount(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  await expect(page.getByText('Checking', { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: `.state/shots/${info.project.name}-rf-259-classes.png`,
    fullPage: true,
  });

  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expectCreateMenuTraversal(page, create, cycle);
  await page.keyboard.press('Enter');
  const creator = page.getByRole('dialog', { name: 'Create a class' });
  await expect(creator.getByRole('heading', { name: 'Start from a teaching plan' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cycle).toBeFocused();

  await tabTo(page, next);
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await expectRehearsalReturn(page, firstMenu, 'First ride');
  await expectTabOutOfRowMenu(page, firstMenu, jump);
  await page.keyboard.press('Shift+Tab');
  await expect(first).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/classes/${ids.get('First ride')}$`));
  await expect(page.getByRole('heading', { name: 'First ride', exact: true })).toBeVisible();

  await page.goto('/');
  await expectRecentsJumpAndTraversal(page, info.project.name === 'phone-390');
  const search = recents.getByRole('searchbox', { name: 'Search classes' });
  await tabTo(page, search);
  await page.keyboard.type('Fifth');
  await expect(jump).toHaveCount(0);
  await expect(recents.getByRole('listitem')).toHaveCount(1);
  const result = classButton(recents, 'Fifth ride');
  await page.keyboard.press('Tab');
  await expect(result).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/classes/${ids.get('Fifth ride')}$`));

  if (info.project.name === 'phone-390') {
    await page.goto('/');
    await firstMenu.click();
    const duplicate = jump.getByRole('button', { name: 'Duplicate — First ride' });
    const toolbar = classesToolbar(page);
    // Leave part of Duplicate behind the sticky header. Its exposed strip is
    // clickable and should stay under the pointer from press through release.
    await duplicate.evaluate((button) => window.scrollBy(0, button.getBoundingClientRect().top));
    const headerBottom = await toolbar.evaluate((el) => el.getBoundingClientRect().bottom);
    await duplicate.evaluate(
      (button, top) => window.scrollBy(0, button.getBoundingClientRect().top - top),
      headerBottom - 12,
    );
    const point = await duplicate.evaluate((button, y) => {
      const { x, width } = button.getBoundingClientRect();
      return { x: x + width / 2, y };
    }, headerBottom + 4);
    const isUnderPointer = () =>
      duplicate.evaluate(
        (button, { x, y }) => button.contains(document.elementFromPoint(x, y)),
        point,
      );
    expect(await isUnderPointer()).toBe(true);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(await isUnderPointer()).toBe(true);
    await page.mouse.up();
    await expect(
      page.getByRole('heading', { name: 'Copy of First ride', exact: true }),
    ).toBeVisible();
  }

  if (info.project.name === 'desktop-1440') {
    await test.step('640px with a wrapped app toolbar', async () => {
      await page.goto('/');
      await expect(recents.getByRole('listitem')).toHaveCount(2 + OLDER_TITLES.length);
      await page.setViewportSize({ width: 640, height: 844 });
      // Establish the wrapped layout that exceeded the previous 76px offset.
      await expect
        .poll(() => appToolbar(page).evaluate((toolbar) => toolbar.getBoundingClientRect().height))
        .toBeGreaterThan(76);
      await expectCreateMenuTraversal(page, create, cycle);
      await expectRecentsJumpAndTraversal(page, true);
      await page.screenshot({ path: '.state/shots/640-rf-259-recents-focus.png' });
      await page.goto('/');
      await expectRehearsalReturn(page, firstMenu, 'First ride');
      await expectTabOutOfRowMenu(page, firstMenu, jump);
    });
  }
  await page.goto('/');
  await page.setViewportSize({ width: 390, height: 180 });
  const middle = recents.getByRole('button', { name: 'More actions — Older ride 10' });
  await middle.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(middle).toBeFocused();
  await middle.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 60));
  await page.setViewportSize({ width: 390, height: 844 });
  await expectBelowToolbars(middle, appToolbar(page), classesToolbar(page));
  await page.keyboard.press('Enter');
  await expect(middle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 180 });
  await middle.click();
  await middle.click();
  await middle.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 60));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => middle.evaluate((el) => Math.round(el.getBoundingClientRect().top)))
    .toBe(60);
});

test('short Classes viewports keep Create actions reachable with keyboard and pointer', async ({
  page,
  browserName,
}, info) => {
  const originalViewport = page.viewportSize()!;
  const height = info.project.name === 'phone-390' ? 180 : 256;
  await page.setViewportSize({ width: 390, height });
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: {
      name: 'Alexandria Marie Catherine Parker Robinson, Rhythm Fitness Lead Instructor',
      email: `e2e+short-classes-${randomUUID()}@example.test`,
      password: 'e2e-pass-1234',
    },
  });
  await expect(signup).toBeOK();
  const response = await page.request.post('/api/v1/classes', {
    data: { title: 'Short viewport ride', mode: 'empty', template: 'cycle' },
  });
  await expect(response).toBeOK();
  const { id }: { id: string } = await response.json();
  await expect(await page.request.post(`/api/v1/classes/${id}/opened`)).toBeOK();
  const detailsURL = `**/api/v1/classes/${id}/run-payload`;
  await page.route(detailsURL, (route) => route.fulfill({ status: 503 }));
  await page.goto('/');
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await create.focus();
  await page.keyboard.press('Enter');
  await create.evaluate((button) => button.blur());
  await expect(create).toHaveAttribute('aria-expanded', 'false');
  await create.focus();
  await page.evaluate(() => window.scrollBy(0, 240));
  await page.keyboard.press('Enter');
  const importer = page.getByRole('button', { name: 'Import a playlist' });
  // macOS WebKit uses Option-Tab to include every control in keyboard navigation.
  const tabKey = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  for (const name of ['New class', 'From a template', 'Import a playlist']) {
    await page.keyboard.press(tabKey);
    await expect(page.getByRole('button', { name, exact: true })).toBeFocused();
  }
  await expectBelowToolbars(importer, appToolbar(page));
  await expect
    .poll(() => importer.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(height);
  await page.screenshot({ path: `.state/shots/${info.project.name}-rf-259-short-create.png` });
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'New class', exact: true }).click();
  const creator = page.getByRole('dialog', { name: 'Create a class' });
  await expect(creator.getByRole('heading', { name: 'Start with an empty class' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();

  const actions = page
    .getByRole('region', { name: 'Jump back in' })
    .getByRole('button', { name: 'More actions — Short viewport ride' });
  await expect(page.getByText('Unavailable', { exact: true })).toBeVisible();
  await page.unroute(detailsURL);
  await actions.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press(tabKey);
  await expect(
    page.getByRole('button', { name: 'Retry details — Short viewport ride' }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Unavailable', { exact: true })).toHaveCount(0);
  await expect(actions).toBeFocused();

  await actions.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Rehearsal view — Short viewport ride' }).click();
  await expect(page.getByRole('dialog', { name: 'Class Summary' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();

  const nav = page.getByRole('navigation');
  const music = nav.getByRole('button', { name: 'Music', exact: true });
  const heading = page.getByRole('heading', { name: 'Your library' });
  const verifyHeading = async (height: number) => {
    await expect(heading).toBeFocused();
    await expectBelowToolbars(heading, appToolbar(page));
    await expect
      .poll(() => heading.evaluate((el) => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(height);
  };
  for (const viewport of [
    { width: 390, height: 128 },
    { width: 390, height: 180 },
    { width: 640, height: 128 },
    originalViewport,
  ]) {
    await page.setViewportSize(viewport);
    await create.focus();
    await page.keyboard.press('Enter');
    await tabTo(page, importer, tabKey);
    if (viewport.height === 180) {
      await page.evaluate(() => window.scrollTo(0, 155));
      await expectBelowToolbars(importer, appToolbar(page));
      await expect
        .poll(() => importer.evaluate((el) => el.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(180);
    }
    await page.keyboard.press('Enter');
    await verifyHeading(viewport.height);
    if (viewport.width === 640) {
      await expect(appToolbar(page)).toHaveCSS('position', 'static');
      await page.setViewportSize({ width: 640, height: 640 });
      await verifyHeading(640);
      await expect(appToolbar(page)).toHaveCSS('position', 'sticky');
      await page.setViewportSize(viewport);
      await verifyHeading(viewport.height);
    }
    await nav.getByRole('button', { name: 'Classes', exact: true }).focus();
    await page.keyboard.press('Enter');
  }
  await music.focus();
  await page.keyboard.press('Enter');
  await expect(music).toBeFocused();
});

test('deleting a class keeps keyboard focus in the current filtered list', async ({ page }) => {
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: {
      name: 'Classes Tester',
      email: `e2e+delete-focus-${randomUUID()}@example.test`,
      password: 'e2e-pass-1234',
    },
  });
  await expect(signup).toBeOK();
  const titles = ['Alpha', 'Beta', 'Gamma', 'Delta'];
  for (const title of titles.slice().reverse()) {
    const response = await page.request.post('/api/v1/classes', {
      data: { title, mode: 'empty', template: 'cycle' },
    });
    await expect(response).toBeOK();
    const { id }: { id: string } = await response.json();
    await expect(await page.request.post(`/api/v1/classes/${id}/opened`)).toBeOK();
  }
  const deletePath = '**/api/v1/classes/*';
  await page.route(deletePath, (route) =>
    route.request().method() === 'DELETE'
      ? route.fulfill({ status: 503, json: { error: { message: 'Try deleting again' } } })
      : route.continue(),
  );
  await page.goto('/');
  const recents = page.getByRole('region', { name: 'Recents' });
  const jump = page.getByRole('region', { name: 'Jump back in' });
  await expect(jump.getByRole('listitem')).toHaveCount(4);
  const search = recents.getByRole('searchbox', { name: 'Search classes' });
  await search.fill('No such class');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Show all classes' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  const beginDelete = async (title: string) => {
    const trigger = page.getByRole('button', { name: `More actions — ${title}` });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await tabTo(page, page.getByRole('button', { name: `Delete — ${title}` }));
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: 'Delete class' })).toBeFocused();
  };
  const confirmDelete = async (title: string) => {
    await beginDelete(title);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: `More actions — ${title}` })).toHaveCount(0);
  };
  await beginDelete('Beta');
  await page.keyboard.press('Enter');
  const failedDialog = page.getByRole('dialog');
  await expect(failedDialog.getByRole('alert')).toHaveText('Try deleting again');
  await expect
    .poll(() => failedDialog.evaluate((dialog) => dialog.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(jump.getByRole('button', { name: 'More actions — Beta' })).toBeFocused();
  await page.unroute(deletePath);
  await confirmDelete('Beta');
  await expect(classButton(jump, 'Gamma')).toBeFocused();
  await confirmDelete('Delta');
  await expect(classButton(jump, 'Gamma')).toBeFocused();

  await search.fill('Gamma');
  await confirmDelete('Gamma');
  await expect(recents.getByRole('heading', { name: 'Recents' })).toBeFocused();
  await expect(recents.getByText('No classes match this filter.')).toBeVisible();
  await search.fill('');
  await confirmDelete('Alpha');
  await expect(recents.getByRole('heading', { name: 'Recents' })).toBeFocused();
});

test('removing a later-page row keeps a focus target through the list refresh', async ({
  page,
  browserName,
}, info) => {
  await expect(
    await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Paginated library tester',
        email: `e2e+pages-${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    }),
  ).toBeOK();
  for (const title of [
    'Archive one',
    'Archive two',
    ...Array.from({ length: 31 }, (_, i) => `Current ${i}`),
  ]) {
    await expect(
      await page.request.post('/api/v1/classes', {
        data: { title, mode: 'empty', template: 'cycle' },
      }),
    ).toBeOK();
  }

  let holdRefresh = false;
  let releaseRefresh!: () => void;
  const released = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  await page.route('**/api/v1/classes?*', async (route) => {
    if (holdRefresh) await released;
    await route.continue();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Load more classes' }).click();
  const recents = page.getByRole('region', { name: 'Recents' });
  const search = recents.getByRole('searchbox', { name: 'Search classes' });
  await search.fill('Archive');
  await expect(recents.getByRole('listitem')).toHaveCount(2);
  await recents.getByRole('button', { name: 'More actions — Archive one' }).focus();
  await page.keyboard.press('Enter');
  await tabTo(
    page,
    recents.getByRole('button', { name: 'Delete — Archive one' }),
    browserName === 'webkit' ? 'Alt+Tab' : 'Tab',
  );
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press(browserName === 'webkit' ? 'Shift+Alt+Tab' : 'Shift+Tab');
  holdRefresh = true;
  await page.keyboard.press('Enter');
  await expect(classButton(recents, 'Archive two')).toBeFocused();
  const moveBeforeRefresh = info.project.name === 'phone-390';
  if (moveBeforeRefresh) {
    await page.keyboard.press('Shift+Tab');
    await expect(search).toBeFocused();
  } else {
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    await expect(recents.getByRole('button', { name: 'More actions — Archive two' })).toBeFocused();
  }
  releaseRefresh();
  await expect(recents.getByText('No classes match this filter.')).toBeVisible();
  await expect(
    moveBeforeRefresh ? search : recents.getByRole('heading', { name: 'Recents' }),
  ).toBeFocused();
});

test('a failed refresh after deleting the last class focuses library recovery', async ({
  page,
  browserName,
}) => {
  await expect(
    await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Recovery Tester',
        email: `e2e+class-recovery-${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    }),
  ).toBeOK();
  await expect(
    await page.request.post('/api/v1/classes', {
      data: { title: 'Only class', mode: 'empty', template: 'cycle' },
    }),
  ).toBeOK();
  let failRefresh = false;
  await page.route('**/api/v1/classes?*', (route) =>
    failRefresh ? route.fulfill({ status: 503 }) : route.continue(),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'More actions — Only class' }).focus();
  await page.keyboard.press('Enter');
  await tabTo(
    page,
    page.getByRole('button', { name: 'Delete — Only class' }),
    browserName === 'webkit' ? 'Alt+Tab' : 'Tab',
  );
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press(browserName === 'webkit' ? 'Shift+Alt+Tab' : 'Shift+Tab');
  failRefresh = true;
  await page.keyboard.press('Enter');
  const retry = page.getByRole('button', { name: 'Try the library again' });
  await expect(retry).toBeFocused();
  failRefresh = false;
  await page.keyboard.press('Enter');
  await expect(page.getByText('There are no classes yet.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recents' })).toBeFocused();
});

test('a focused row detail action survives Load more and a failed or successful refresh', async ({
  page,
  browserName,
}, info) => {
  await expect(
    await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Page tester',
        email: `e2e+class-page-menu-${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    }),
  ).toBeOK();
  for (let i = 0; i < 30; i++) {
    await expect(
      await page.request.post('/api/v1/classes', {
        data: { title: `Older ${i}`, mode: 'empty', template: 'cycle' },
      }),
    ).toBeOK();
  }
  const ride = await page.request.post('/api/v1/classes', {
    data: { title: 'Featured ride', mode: 'empty', template: 'cycle' },
  });
  await expect(ride).toBeOK();
  const { id }: { id: string } = await ride.json();
  await expect(await page.request.post(`/api/v1/classes/${id}/opened`)).toBeOK();
  let releasePage!: () => void;
  const nextPage = new Promise<void>((resolve) => {
    releasePage = resolve;
  });
  await page.route('**/api/v1/classes?*cursor=*', async (route) => {
    await nextPage;
    await route.continue();
  });
  let reload = false;
  let releaseDetails!: () => void;
  const refreshedDetails = new Promise<void>((resolve) => {
    releaseDetails = resolve;
  });
  const failDetails = info.project.name === 'phone-390';
  await page.route(`**/api/v1/classes/${id}/run-payload`, async (route) => {
    if (reload) {
      reload = false;
      await refreshedDetails;
      if (failDetails) {
        await route.fulfill({ status: 503 });
        return;
      }
    }
    await route.continue();
  });

  await page.goto('/');
  const row = page
    .getByRole('region', { name: 'Jump back in' })
    .getByRole('listitem')
    .filter({ hasText: 'Featured ride' });
  await expect(row.getByText('No tracks', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Load more classes' }).click();
  const menu = row.getByRole('button', { name: 'More actions — Featured ride' });
  await menu.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  const rehearsal = row.getByRole('button', { name: 'Rehearsal view — Featured ride' });
  await expect(rehearsal).toBeFocused();
  reload = true;
  releasePage();
  await expect(row.getByText('Checking', { exact: true })).toBeVisible();
  await expect(rehearsal).toBeFocused();
  await expect(rehearsal).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  releaseDetails();
  if (failDetails) {
    const retry = row.getByRole('button', { name: 'Retry details — Featured ride' });
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toBeFocused();
    await expect(row.getByText('No tracks', { exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  }
  await expect(rehearsal).toBeEnabled();
  await expect(rehearsal).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('dialog').getByRole('heading', { name: 'Featured ride' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
});

async function loadPageThatMovesARow(page: Page) {
  await expect(
    await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Shelf tester',
        email: `e2e+shelf-${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    }),
  ).toBeOK();
  for (const title of [
    'A',
    ...Array.from({ length: 30 }, (_, i) => `Ride ${String(i).padStart(2, '0')}`),
  ]) {
    await expect(
      await page.request.post('/api/v1/classes', {
        data: { title, mode: 'empty', template: 'cycle' },
      }),
    ).toBeOK();
  }
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/v1/classes?*cursor=*', async (route) => {
    await delayed;
    await route.continue();
  });
  await page.goto('/');
  return release;
}

for (const action of ['Delete', 'Rehearsal view']) {
  test(`closing ${action} restores its class menu after Load more moves it to Recents`, async ({
    page,
    browserName,
  }) => {
    const release = await loadPageThatMovesARow(page);
    const row = page
      .getByRole('region', { name: 'Jump back in' })
      .getByRole('listitem')
      .filter({ hasText: 'Ride 03' });
    await expect(row.getByText('No tracks', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Load more classes' }).click();
    const name = 'More actions — Ride 03';
    await row.getByRole('button', { name }).focus();
    await page.keyboard.press('Enter');
    await tabTo(
      page,
      row.getByRole('button', { name: `${action} — Ride 03` }),
      browserName === 'webkit' ? 'Alt+Tab' : 'Tab',
    );
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    release();
    const moved = page
      .locator('[aria-labelledby="class-recents-heading"]')
      .getByRole('button', { name, includeHidden: true });
    await expect(moved).toBeAttached();
    await page.keyboard.press('Escape');
    await expect(moved).toBeFocused();
  });
}

test('keyboard pagination preserves focus during failure, retry and final page', async ({
  page,
}, info) => {
  await expect(
    await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Pagination tester',
        email: `e2e+keyboard-page-${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    }),
  ).toBeOK();
  for (let i = 0; i < 31; i++) {
    await expect(
      await page.request.post('/api/v1/classes', {
        data: { title: `Page ride ${i}`, mode: 'empty', template: 'cycle' },
      }),
    ).toBeOK();
  }
  let requests = 0;
  let release!: () => void;
  await page.route('**/api/v1/classes?*cursor=*', async (route) => {
    const attempt = ++requests;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    if (attempt === 1) await route.fulfill({ status: 503 });
    else await route.continue();
  });
  await page.goto('/');
  const more = page.getByRole('button', { name: 'Load more classes' });
  const pending = page.getByRole('button', { name: 'Loading…', exact: true });
  await more.focus();
  for (const attempt of [1, 2]) {
    await page.keyboard.press('Enter');
    await expect.poll(() => requests).toBe(attempt);
    await expect(pending).toBeFocused();
    await expect(pending).toBeDisabled();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    if (attempt === 2 && info.project.name === 'phone-390') {
      await page.getByRole('searchbox', { name: 'Search classes' }).focus();
    }
    release();
    if (attempt === 1) await expect(more).toBeFocused();
  }
  await expect(page.getByRole('button', { name: /^Page ride 0 Cycle/ })).toBeVisible();
  await expect(pending).toHaveCount(0);
  const target =
    info.project.name === 'phone-390'
      ? page.getByRole('searchbox', { name: 'Search classes' })
      : page.getByRole('heading', { name: 'Recents' });
  await expect(target).toBeFocused();
  expect(requests).toBe(2);
});

test('focus follows an open action across shelves without reopening a dismissed menu', async ({
  page,
  browserName,
}) => {
  const release = await loadPageThatMovesARow(page);
  const jump = page.getByRole('region', { name: 'Jump back in' });
  const recents = page.getByRole('region', { name: 'Recents' });
  const button = { name: 'More actions — Ride 03' };
  const action = { name: 'Rehearsal view — Ride 03' };
  await page.getByRole('button', { name: 'Load more classes' }).click();
  await jump.getByRole('button', button).focus();
  await page.keyboard.press('Enter');
  await tabTo(page, jump.getByRole('button', action), browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  release();
  await expect(recents.getByRole('button', action)).toBeFocused();
  await expect(recents.getByRole('button', action)).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(recents.getByRole('button', button)).toBeFocused();
  await page.keyboard.press('Enter');
  const search = recents.getByRole('searchbox');
  await search.focus();
  await expect(recents.getByRole('button', button)).toHaveAttribute('aria-expanded', 'false');
  await search.fill('Ride 03');
  await search.fill('');
  await expect(search).toBeFocused();
  await expect(recents.getByRole('button', button)).toHaveAttribute('aria-expanded', 'false');
});

async function seedActionLibrary(page: Page) {
  await expect(
    await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Library actions tester',
        email: `e2e+row-actions-${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    }),
  ).toBeOK();
  const ids = new Map<string, string>();
  for (const title of ['Alpha', 'Beta', 'Delta', 'Gamma', 'Zebra']) {
    const response = await page.request.post('/api/v1/classes', {
      data: { title, template: 'cycle', mode: 'empty' },
    });
    await expect(response).toBeOK();
    ids.set(title, (await response.json()).id);
  }
  await page.goto('/');
  return ids;
}

for (const traversal of ['Back', 'Back and Forward', 'Back to the same title']) {
  test(`${traversal} dismisses rehearsal while its module is loading (RF-306)`, async ({
    page,
  }) => {
    await seedActionLibrary(page);
    const classesTitle = 'Classes - Ritmo Studio';
    const musicTitle = 'Music - Ritmo Studio';
    if (traversal === 'Back to the same title') {
      await page.evaluate(() => history.pushState(null, '', '/?same-title'));
    } else {
      await page.goto('/music');
      await expect(page).toHaveTitle(musicTitle);
      await page.getByRole('button', { name: 'Classes', exact: true }).click();
    }
    await expect(page).toHaveTitle(classesTitle);

    const chunk = '**/assets/ClassSummaryView-*.js';
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(chunk, async (route) => {
      await held;
      await route.continue();
    });
    const requested = page.waitForRequest(chunk);
    const delivered = page.waitForResponse(chunk);
    try {
      await page.getByRole('button', { name: 'More actions — Alpha' }).click();
      await page.getByRole('button', { name: 'Rehearsal view — Alpha' }).click();
      await requested;
      await page.goBack();
      const returnsToClasses = traversal === 'Back to the same title';
      await expect(page).toHaveURL(returnsToClasses ? '/' : '/music');
      const backTitle = returnsToClasses ? classesTitle : musicTitle;
      await expect(page).toHaveTitle(backTitle);
      if (traversal === 'Back and Forward') await page.goForward();

      release();
      const response = await delivered;
      expect(response.ok()).toBe(true);
      // Let the lazy import and any rehearsal payload request finish before checking.
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('dialog', { name: 'Class Summary' })).toHaveCount(0);
      await expect(page).toHaveTitle(traversal === 'Back and Forward' ? classesTitle : backTitle);
    } finally {
      release();
    }
  });
}

test('opening classes from either shelf owns Builder focus through loading and retry', async ({
  page,
  browserName,
}) => {
  const ids = await seedActionLibrary(page);
  const title = 'Alpha';
  const tracks = `**/api/v1/classes/${ids.get(title)}/tracks`;
  let release!: () => void;
  let reads = 0;
  await page.route(tracks, async (route) => {
    const attempt = ++reads;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    if (attempt === 1) await route.fulfill({ status: 503 });
    else await route.continue();
  });
  const open = page
    .getByRole('region', { name: 'Jump back in' })
    .getByRole('button', { name: /^Alpha Cycle/ });
  await open.focus();
  await page.keyboard.press('Enter');
  const back = page.getByRole('button', { name: 'Back to Classes', exact: true });
  await expect.poll(() => reads).toBe(1);
  await expect(back).toBeFocused();
  release();
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => reads).toBe(2);
  await expect(back).toBeFocused();
  release();
  const heading = page.getByRole('heading', { name: title, exact: true });
  await expect(heading).toBeFocused();
  await expectBelowToolbars(heading, appToolbar(page));
  await back.click();

  const zebra = page
    .getByRole('region', { name: 'Recents' })
    .getByRole('button', { name: /^Zebra Cycle/ });
  await zebra.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Zebra', exact: true })).toBeFocused();
  await back.click();

  const rehearsalTrigger = page.getByRole('button', { name: 'More actions — Zebra' });
  await rehearsalTrigger.focus();
  await page.keyboard.press('Enter');
  const rehearsal = page.getByRole('button', { name: 'Rehearsal view — Zebra' });
  await tabTo(page, rehearsal, browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(rehearsal).toBeEnabled();
  await page.keyboard.press('Enter');
  const summary = page.getByRole('dialog', { name: 'Class Summary' });
  await expect(summary.getByRole('button', { name: 'Open in Builder' })).toBeVisible();
  await tabTo(
    page,
    summary.getByRole('button', { name: 'Open in Builder' }),
    browserName === 'webkit' ? 'Alt+Tab' : 'Tab',
  );
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Zebra', exact: true })).toBeFocused();
  await back.click();

  await open.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => reads).toBe(3);
  await expect(back).toBeFocused();
  const music = page.getByRole('navigation').getByRole('button', { name: 'Music' });
  await music.focus();
  release();
  await expect(heading).toBeVisible();
  await expect(music).toBeFocused();
  await back.click();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => reads).toBe(4);
  await music.focus();
  await page.keyboard.press('Enter');
  release();
  await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible();
  await expect(music).toBeFocused();
});

test('Back to Classes returns keyboard focus while Builder is still loading', async ({ page }) => {
  const ids = await seedActionLibrary(page);
  let release!: () => void;
  await page.route('**/api/v1/classes/' + ids.get('Alpha') + '/tracks', async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  const alpha = page.getByRole('button', { name: /^Alpha Cycle/ });
  await alpha.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => typeof release).toBe('function');
  const back = page.getByRole('button', { name: 'Back to Classes', exact: true });
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(alpha).toBeFocused();
  await expectBelowToolbars(alpha, appToolbar(page), classesToolbar(page));
  release();
  await expect(page).toHaveURL(/\/$/);
  await expect(alpha).toBeFocused();
});

test('Duplicate reports failure on either shelf and leaves later navigation alone', async ({
  page,
  browserName,
}) => {
  const ids = await seedActionLibrary(page);
  const tabKey = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  const pageErrors: string[] = [];
  const recordCopyError = (e: Error) => pageErrors.push(e.message);
  page.on('pageerror', recordCopyError);
  let count = 0;
  let release!: () => void;
  for (const [title, shelf] of [
    ['Alpha', 'Jump back in'],
    ['Zebra', 'Recents'],
  ] as const) {
    const scope = page.getByRole('region', { name: shelf });
    const trigger = scope.getByRole('button', { name: `More actions — ${title}` });
    const duplicate = scope.getByRole('button', { name: `Duplicate — ${title}` });
    const path = `**/api/v1/classes/${ids.get(title)}/copy`;
    await page.route(path, async (route) => {
      count++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await route.fulfill({
        status: 503,
        json: { error: { message: 'Could not save this copy' } },
      });
    });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await tabTo(page, duplicate, tabKey);
    await page.keyboard.press('Enter');
    await expect(trigger).toBeFocused();
    await expect.poll(() => count).toBe(title === 'Alpha' ? 1 : 2);
    await page.keyboard.press('Enter');
    await tabTo(page, duplicate, tabKey);
    await expect(duplicate).toBeDisabled();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    release();
    await expect(scope.getByRole('alert')).toContainText(`Could not duplicate ${title}`);
    await expect(scope.getByRole('alert')).toContainText('Could not save this copy');
    await expect(trigger).toBeFocused();
    await page.unroute(path);
  }
  expect(pageErrors).toEqual([]);
  page.off('pageerror', recordCopyError);
  const path = `**/api/v1/classes/${ids.get('Zebra')}/copy`;
  await page.route(path, async (route) => {
    count++;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  const trigger = page.getByRole('button', { name: 'More actions — Zebra' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await tabTo(page, page.getByRole('button', { name: 'Duplicate — Zebra' }), tabKey);
  await page.keyboard.press('Enter');
  await expect.poll(() => count).toBe(3);
  const nav = page.getByRole('navigation');
  const music = nav.getByRole('button', { name: 'Music' });
  await music.focus();
  await page.keyboard.press('Enter');
  const response = page.waitForResponse((res) => res.url().endsWith('/copy'));
  release();
  expect((await response).ok()).toBe(true);
  await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible();
  await expect(music).toBeFocused();
  await nav.getByRole('button', { name: 'Classes', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Copy of Zebra Cycle/ })).toBeVisible();

  await page.unroute(path);
  await expect(
    await page.request.post(`/api/v1/classes/${ids.get('Zebra')}/tags`, {
      data: { tag: 'warmup' },
    }),
  ).toBeOK();
  await page.reload();
  await page.getByRole('button', { name: '#warmup', exact: true }).click();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await tabTo(page, page.getByRole('button', { name: 'Duplicate — Zebra' }), tabKey);
  const copied = page.waitForResponse((res) => res.url().endsWith('/copy'));
  await page.keyboard.press('Enter');
  const id = (await (await copied).json()).id;
  await expect(page).toHaveURL(new RegExp(`/classes/${id}$`));
  await expect(page.getByRole('heading', { name: 'Copy of Zebra', exact: true })).toBeFocused();
});

test('New class works when the browser blocks session storage', async ({ page }) => {
  await seedActionLibrary(page);
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).toBeVisible();
  await page.evaluate(() =>
    Object.defineProperty(window, 'sessionStorage', {
      get() {
        throw new DOMException('Storage blocked', 'SecurityError');
      },
    }),
  );
  await create.click();
  await page.getByRole('button', { name: 'New class', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a class' });
  await dialog.getByPlaceholder('Saturday ride').fill('Storage-free ride');
  await dialog.getByRole('button', { name: 'Cycle', exact: true }).click();
  const created = page.waitForResponse(
    (res) => res.url().endsWith('/api/v1/classes') && res.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Create empty class' }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const { id } = await response.json();
  const saved = await page.request.get('/api/v1/classes/' + id);
  expect(await saved.json()).toMatchObject({ title: 'Storage-free ride' });
});

test('leaving a loading Create form ignores a late failed download', async ({ page }) => {
  await seedActionLibrary(page);
  const originalPage = await page.evaluate(() => performance.timeOrigin);
  let release!: () => void;
  await page.route('**/assets/CreateClassDialog-*.js', async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.fulfill({ status: 503, body: 'Unavailable' });
  });
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await create.click();
  await page.getByRole('button', { name: 'New class', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a class' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();
  const music = page.getByRole('navigation').getByRole('button', { name: 'Music' });
  await music.focus();
  await page.keyboard.press('Enter');
  const fetched = page.waitForResponse(/\/assets\/CreateClassDialog-/);
  release();
  await fetched;
  await page.waitForLoadState('networkidle');
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(originalPage);
  await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(music).toBeFocused();
});

test('a stale filtered page cannot erase a copy saved while changing tags', async ({ page }) => {
  const ids = await seedActionLibrary(page);
  const id = ids.get('Alpha');
  await expect(
    await page.request.post('/api/v1/classes/' + id + '/tags', { data: { tag: 'warmup' } }),
  ).toBeOK();
  await page.reload();
  const tag = page.getByRole('button', { name: '#warmup' });
  await expect(tag).toBeVisible();

  let releaseCopy!: () => void;
  let releasePage!: () => void;
  let snapshotHeld = false;
  let reads = 0;
  await page.route('**/api/v1/classes/' + id + '/copy', async (route) => {
    await new Promise<void>((resolve) => {
      releaseCopy = resolve;
    });
    await route.continue();
  });
  await page.route('**/api/v1/classes?*tag=warmup*', async (route) => {
    reads++;
    if (reads > 1) return route.continue();
    const response = await route.fetch();
    snapshotHeld = true;
    await new Promise<void>((resolve) => {
      releasePage = resolve;
    });
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'More actions — Alpha' }).click();
  await page.getByRole('button', { name: 'Duplicate — Alpha' }).click();
  await expect.poll(() => typeof releaseCopy).toBe('function');
  await tag.click();
  await expect.poll(() => snapshotHeld).toBe(true);
  const saved = page.waitForResponse((res) => res.url().endsWith('/copy'));
  releaseCopy();
  expect((await saved).ok()).toBe(true);
  const copy = page.getByRole('button', { name: /^Copy of Alpha Cycle/ });
  await expect(copy).toBeVisible();
  releasePage();
  await expect.poll(() => reads).toBe(2);
  await expect(copy).toBeVisible();
  await expect(tag).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/\/$/);
});

test('a failed Create download stays local and supports an explicit reload', async ({ page }) => {
  await seedActionLibrary(page);
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).toBeVisible();
  await page.evaluate(() =>
    Object.defineProperty(window, 'sessionStorage', {
      get() {
        throw new DOMException('Storage blocked', 'SecurityError');
      },
    }),
  );
  const path = '**/assets/CreateClassDialog-*.js';
  await page.route(path, (route) => route.fulfill({ status: 503, body: 'Unavailable' }));
  const originalPage = await page.evaluate(() => performance.timeOrigin);
  const newClass = page.getByRole('button', { name: 'New class', exact: true });
  await create.click();
  await newClass.click();
  const dialog = page.getByRole('dialog', { name: 'Create a class' });
  await expect(dialog.getByRole('alert')).toHaveText('The class form could not load.');
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(originalPage);
  await create.click();
  await newClass.click();
  await page.unroute(path);
  await dialog.getByRole('button', { name: 'Reload app' }).click();
  await expect.poll(() => page.evaluate(() => performance.timeOrigin)).not.toBe(originalPage);
  await create.click();
  await newClass.click();
  await expect(dialog.getByPlaceholder('Saturday ride')).toBeVisible();
});

test('a delayed Duplicate refresh cannot restore a subsequently deleted class', async ({
  page,
}) => {
  const ids = await seedActionLibrary(page);
  for (const title of ['Alpha', 'Beta']) {
    await expect(
      await page.request.post('/api/v1/classes/' + ids.get(title) + '/tags', {
        data: { tag: 'warmup' },
      }),
    ).toBeOK();
  }
  await page.reload();
  await page.getByRole('button', { name: '#warmup' }).click();
  await expect(page.getByRole('button', { name: /^Zebra Cycle/ })).toHaveCount(0);
  const path = '**/api/v1/classes?limit=*';
  let release!: () => void;
  let count = 0;
  await page.route(path, async (route) => {
    if (++count > 1) return route.continue();
    const response = await route.fetch();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'More actions — Alpha' }).click();
  await page.getByRole('button', { name: 'Duplicate — Alpha' }).click();
  await expect.poll(() => typeof release).toBe('function');
  await expect(page.getByRole('heading', { name: 'Copy of Alpha', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Back to Classes', exact: true }).click();
  await page.getByRole('button', { name: 'More actions — Beta' }).click();
  await page.getByRole('button', { name: 'Delete — Beta' }).click();
  const confirmed = page.waitForResponse(
    (res) => res.request().method() === 'DELETE' && res.url().endsWith('/' + ids.get('Beta')),
  );
  await page.getByRole('button', { name: 'Delete class', exact: true }).click();
  expect((await confirmed).ok()).toBe(true);
  const beta = page.getByRole('button', { name: /^Beta Cycle/ });
  await expect(beta).toHaveCount(0);
  await expect.poll(() => count).toBe(2);
  const latePage = page.waitForResponse((res) => res.url().includes('/api/v1/classes?limit='));
  release();
  await latePage;
  await page.waitForLoadState('networkidle');
  await expect(beta).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Copy of Alpha Cycle/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Zebra Cycle/ })).toBeVisible();
});

test('a replacement first page owns its cursor through tag clearing, failure and retry', async ({
  page,
}) => {
  await expect(
    await page.request.post('/api/auth/sign-up/email', {
      data: {
        name: 'Cursor tester',
        email: `e2e+cursor-${randomUUID()}@example.test`,
        password: 'e2e-pass-1234',
      },
    }),
  ).toBeOK();
  const titles: string[] = [];
  async function add(title: string, tagged: boolean) {
    titles.push(title);
    const created = await page.request.post('/api/v1/classes', {
      data: { title, mode: 'empty', template: 'cycle' },
    });
    await expect(created).toBeOK();
    if (tagged) {
      const { id } = await created.json();
      await expect(
        await page.request.post('/api/v1/classes/' + id + '/tags', { data: { tag: 'warmup' } }),
      ).toBeOK();
    }
  }
  for (let i = 0; i < 31; i++) await add('Tagged ride ' + i, true);
  await page.goto('/');
  await page.getByRole('button', { name: '#warmup' }).click();
  for (let i = 0; i < 30; i++) await add('Newer ride ' + i, false);

  let releaseOld!: () => void;
  let releaseFirst!: () => void;
  let firstPages = 0;
  let nextPages = 0;
  await page.route('**/api/v1/classes?limit=*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('tag') && params.has('cursor')) {
      const snapshot = await route.fetch();
      await new Promise<void>((resolve) => {
        releaseOld = resolve;
      });
      return route.fulfill({ response: snapshot });
    }
    if (params.has('cursor')) {
      nextPages++;
      return route.continue();
    }
    const attempt = ++firstPages;
    await new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    if (attempt === 1)
      return route.fulfill({ status: 503, json: { error: { message: 'First page unavailable' } } });
    return route.continue();
  });
  const more = page.getByRole('button', { name: 'Load more classes' });
  await more.click();
  await expect.poll(() => typeof releaseOld).toBe('function');
  await page.getByRole('button', { name: 'More actions — Tagged ride 30', exact: true }).click();
  await page.getByRole('button', { name: 'Duplicate — Tagged ride 30', exact: true }).click();
  titles.push('Copy of Tagged ride 30');
  await expect(
    page.getByRole('heading', { name: 'Copy of Tagged ride 30', exact: true }),
  ).toBeFocused();
  await page.getByRole('button', { name: 'Back to Classes', exact: true }).click();
  await expect(more).toHaveCount(0);
  const stale = page.waitForResponse(
    (res) => res.url().includes('cursor=') && res.url().includes('tag=warmup'),
  );
  releaseOld();
  await stale;
  await expect(more).toHaveCount(0);
  expect(nextPages).toBe(0);
  releaseFirst();
  const retry = page.getByRole('button', { name: 'Retry library' });
  await expect(retry).toBeVisible();
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => firstPages).toBe(2);
  await expect(more).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Recents', exact: true })).toBeFocused();
  releaseFirst();
  const rows = page.locator('[data-class-open]');
  await expect(rows).toHaveCount(30);
  await more.click();
  await expect(rows).toHaveCount(60);
  await more.click();
  await expect(rows).toHaveCount(62);
  await expect(more).toHaveCount(0);
  expect(nextPages).toBe(2);
  for (const title of titles)
    await expect(
      page.getByRole('button', { name: title + ' ' + CYCLE_METADATA, exact: true }),
    ).toHaveCount(1);
});

test('Duplicate can run again after leaving a saved copy whose Builder is still loading', async ({
  page,
}) => {
  const ids = await seedActionLibrary(page);
  let firstCopyId = '';
  let release!: () => void;
  await page.route('**/api/v1/classes/' + ids.get('Alpha') + '/copy', async (route) => {
    const response = await route.fetch();
    firstCopyId = (await response.json()).id;
    await route.fulfill({ response });
  });
  await page.route('**/api/v1/classes/*/tracks', async (route) => {
    if (
      !firstCopyId ||
      !route
        .request()
        .url()
        .endsWith('/' + firstCopyId + '/tracks')
    )
      return route.continue();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  let betaWrites = 0;
  await page.route('**/api/v1/classes/' + ids.get('Beta') + '/copy', async (route) => {
    if (++betaWrites === 1)
      return route.fulfill({ status: 503, json: { error: { message: 'Please retry' } } });
    await route.continue();
  });
  async function duplicate(title: string) {
    await page.getByRole('button', { name: 'More actions — ' + title, exact: true }).click();
    const copy = page.getByRole('button', { name: 'Duplicate — ' + title, exact: true });
    await expect(copy).toBeEnabled();
    await copy.click();
  }
  await duplicate('Alpha');
  await expect.poll(() => typeof release).toBe('function');
  await page.getByRole('button', { name: 'Back to Classes', exact: true }).click();
  await duplicate('Beta');
  await expect(page.getByRole('alert')).toContainText('Please retry');
  await duplicate('Beta');
  const next = page.getByRole('heading', { name: 'Copy of Beta', exact: true });
  await expect(next).toBeFocused();
  const stale = page.waitForResponse((res) => res.url().endsWith('/' + firstCopyId + '/tracks'));
  release();
  await stale;
  await expect(next).toBeFocused();
  expect(betaWrites).toBe(2);
});

for (const scenario of ['copy', 'open', 'failed open'] as const) {
  test(`a delayed list respects the confirmed opened time after ${scenario}`, async ({ page }) => {
    const ids = await seedActionLibrary(page);
    const copy = scenario === 'copy';
    for (const [title, id] of ids) {
      if (title !== 'Zebra')
        await expect(await page.request.post('/api/v1/classes/' + id + '/opened')).toBeOK();
      if (title === 'Zebra')
        await expect(
          await page.request.post('/api/v1/classes/' + id + '/tags', { data: { tag: 'warmup' } }),
        ).toBeOK();
    }
    await expect(
      await page.request.post('/api/v1/classes', {
        data: { title: 'Untagged marker', mode: 'empty', template: 'cycle' },
      }),
    ).toBeOK();
    await page.reload();
    const tag = page.getByRole('button', { name: '#warmup', exact: true });
    const marker = page.getByRole('button', { name: /^Untagged marker Cycle/ });
    await tag.click();
    await expect(marker).toHaveCount(0);
    let release: (() => void) | undefined;
    let captured!: () => void;
    const oldPage = new Promise<void>((resolve) => {
      captured = resolve;
    });
    await page.route('**/api/v1/classes?limit=*', async (route) => {
      if (release) return route.continue();
      const response = await route.fetch();
      await new Promise<void>((resume) => {
        release = resume;
        captured();
      });
      await route.fulfill({ response });
    });
    let confirmedAt: number | null = null;
    await page.route('**/api/v1/classes/*/opened', async (route) => {
      await oldPage;
      if (scenario === 'failed open')
        return route.fulfill({
          status: 503,
          json: { error: { message: 'Open time unavailable' } },
        });
      const response = await route.fetch();
      confirmedAt = (await response.json()).lastOpenedAt;
      await route.fulfill({ response });
    });
    const write = page.waitForResponse((res) => res.url().endsWith('/opened'));
    if (copy) {
      await page.getByRole('button', { name: 'More actions — Zebra' }).click();
      await page.getByRole('button', { name: 'Duplicate — Zebra' }).click();
    } else {
      await page.getByRole('button', { name: 'All', exact: true }).click();
      await oldPage;
      await page.getByRole('button', { name: /^Zebra Cycle/ }).click();
    }
    const title = copy ? 'Copy of Zebra' : 'Zebra';
    const result = await write;
    await result.finished();
    expect(result.ok()).toBe(scenario !== 'failed open');
    if (result.ok()) expect(confirmedAt).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Back to Classes', exact: true }).click();
    const response = page.waitForResponse((res) => res.url().includes('/api/v1/classes?limit='));
    release!();
    await response;
    await expect(marker).toBeVisible();
    const jump = page.getByRole('region', { name: 'Jump back in' });
    const zebra = classButton(jump, title);
    if (scenario === 'failed open') {
      await expect(zebra).toHaveCount(0);
      await expect(classButton(page.getByRole('region', { name: 'Recents' }), title)).toBeVisible();
    } else {
      await expect(
        jump.getByRole('listitem').first().getByRole('button').first(),
      ).toHaveAccessibleName(title + ' ' + CYCLE_METADATA);
      await expect(zebra).toHaveCount(1);
    }
  });
}

for (const edit of ['rename', 'track addition'] as const) {
  test(`an older library page cannot replace a saved Builder ${edit}`, async ({ page }) => {
    await seedActionLibrary(page);
    const duplicate = page.getByRole('button', { name: 'More actions — Zebra', exact: true });
    await expect(duplicate).toBeVisible();
    const original = 'Copy of Zebra';
    const renamed = 'Renamed ride';
    let releaseFirst!: () => void;
    let releaseStale!: () => void;
    let reads = 0;
    await page.route('**/api/v1/classes?limit=*', async (route) => {
      const read = ++reads;
      if (read > 2) return route.continue();
      const snapshot = await route.fetch();
      expect(await snapshot.json()).toEqual(
        expect.arrayContaining([expect.objectContaining({ title: original, trackCount: 0 })]),
      );
      await new Promise<void>((resolve) => {
        if (read === 1) releaseFirst = resolve;
        else releaseStale = resolve;
      });
      await route.fulfill({ response: snapshot });
    });
    const opened = page.waitForResponse((response) => response.url().endsWith('/opened'));
    await duplicate.click();
    await page.getByRole('button', { name: 'Duplicate — Zebra', exact: true }).click();
    expect((await opened).ok()).toBe(true);
    await expect(page.getByRole('heading', { name: original, exact: true })).toBeVisible();
    await expect.poll(() => typeof releaseFirst).toBe('function');
    releaseFirst();
    // The retry starts once the page loader has observed the confirmed open write.
    // This second page crosses the subsequent Builder edit.
    await expect.poll(() => typeof releaseStale).toBe('function');
    if (edit === 'rename') {
      await page.getByText('Class details', { exact: true }).click();
      await page.getByRole('button', { name: 'Rename class', exact: true }).click();
      await page.getByRole('textbox', { name: 'Class name' }).fill(renamed);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
    } else {
      await page.getByRole('button', { name: 'Manual track' }).click();
      await page.getByLabel('Track title').fill('Late track');
      await page.getByLabel('Track artist').fill('Instructor');
      await page.getByLabel('Track duration in minutes and seconds').fill('3:00');
      await page.getByRole('button', { name: 'Add track', exact: true }).click();
      await expect(page.getByText('3:00 total', { exact: true })).toBeVisible();
    }
    const stale = page.waitForResponse((response) =>
      response.url().includes('/api/v1/classes?limit='),
    );
    releaseStale();
    await (await stale).finished();
    await page.getByRole('button', { name: 'Back to Classes', exact: true }).click();
    const metadata =
      edit === 'rename' ? renamed + ' ' + CYCLE_METADATA : original + ' Cycle · 1 track · 3:00';
    await expect(page.getByRole('button', { name: metadata, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: original + ' ' + CYCLE_METADATA })).toHaveCount(
      0,
    );
    if (edit === 'rename')
      await page.screenshot({
        path: `.state/shots/${test.info().project.name}-rf-259-renamed.png`,
      });
  });
}

test('choosing Music focus while a new empty class loads keeps it on Music', async ({ page }) => {
  await seedActionLibrary(page);
  let release!: () => void;
  await page.route('**/api/v1/classes/*/tracks', async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'New class', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a class' });
  await dialog.getByPlaceholder('Saturday ride').fill('Empty ride');
  await dialog.getByRole('button', { name: 'Cycle', exact: true }).click();
  await dialog.getByRole('button', { name: 'Create empty class', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => typeof release).toBe('function');
  await expect(page.getByRole('button', { name: 'Back to Classes', exact: true })).toBeFocused();
  const music = page.getByRole('navigation').getByRole('button', { name: 'Music', exact: true });
  await tabTo(page, music, 'Shift+Tab');
  await page.screenshot({ path: `.state/shots/${test.info().project.name}-rf-259-loading.png` });
  release();
  await expect(page.getByRole('button', { name: 'Add a playlist', exact: true })).toBeVisible();
  await expect(music).toBeFocused();
  await page.screenshot({ path: `.state/shots/${test.info().project.name}-rf-259-ready.png` });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible();
  await expect(music).toBeFocused();
});

test('a delayed template plan keeps focus on Music once the instructor moves it', async ({
  page,
}) => {
  await seedActionLibrary(page);
  let release!: () => void;
  await page.route('**/api/v1/classes/*/plan-blocks', async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  const template = page.getByRole('button', { name: 'Cycle Blocks for a ride.', exact: true });
  await template.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Create a class' });
  await dialog.getByPlaceholder('Saturday ride').fill('Delayed plan');
  await dialog.getByRole('button', { name: 'Create class', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => typeof release).toBe('function');
  await expect(page.getByRole('heading', { name: 'Delayed plan', exact: true })).toBeFocused();
  const music = page.getByRole('navigation').getByRole('button', { name: 'Music', exact: true });
  await tabTo(page, music, 'Shift+Tab');
  release();
  await expect(page.getByRole('button', { name: /^Choose music for Block 1/ })).toBeVisible();
  await expect(music).toBeFocused();
});

test('saving a class by keyboard focuses its Builder destination', async ({ page }) => {
  await seedActionLibrary(page);
  const create = page.getByRole('button', { name: 'Create', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Create a class' });
  for (const mode of ['template', 'empty'] as const) {
    if (mode === 'template') {
      const cycle = page.getByRole('button', { name: 'Cycle Blocks for a ride.', exact: true });
      await cycle.focus();
      await page.keyboard.press('Enter');
    } else {
      await create.focus();
      await page.keyboard.press('Enter');
      const empty = page.getByRole('button', { name: 'New class', exact: true });
      await empty.focus();
      await page.keyboard.press('Enter');
    }
    const title = 'Keyboard ' + mode;
    await dialog.getByPlaceholder('Saturday ride').fill(title);
    if (mode === 'empty') {
      const cycle = dialog.getByRole('button', { name: 'Cycle', exact: true });
      await cycle.focus();
      await page.keyboard.press('Enter');
    }
    await dialog
      .getByRole('button', {
        name: mode === 'empty' ? 'Create empty class' : 'Create class',
        exact: true,
      })
      .focus();
    await page.keyboard.press('Enter');
    const target =
      mode === 'template'
        ? page.getByRole('button', { name: /^Choose music for Block 1/ })
        : page.getByRole('button', { name: 'Add a playlist', exact: true });
    await expect(target).toBeFocused();
    await expectBelowToolbars(target, appToolbar(page));
    await page.getByRole('button', { name: 'Back to Classes', exact: true }).click();
  }
});

test('a dismissed pending template save leaves the chosen destination focused', async ({
  page,
}) => {
  await seedActionLibrary(page);
  let release!: () => void;
  await page.route('**/api/v1/classes', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  await page.getByRole('button', { name: 'Cycle Blocks for a ride.', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a class' });
  await dialog.getByPlaceholder('Saturday ride').fill('Background template');
  await dialog.getByRole('button', { name: 'Create class', exact: true }).click();
  await expect.poll(() => typeof release).toBe('function');
  await dialog.getByRole('button', { name: 'Close create class dialog' }).click();
  const music = page.getByRole('navigation').getByRole('button', { name: 'Music' });
  await music.focus();
  await page.keyboard.press('Enter');
  const saved = page.waitForResponse(
    (res) => res.url().endsWith('/api/v1/classes') && res.request().method() === 'POST',
  );
  release();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible();
  await expect(music).toBeFocused();
  await page.getByRole('navigation').getByRole('button', { name: 'Classes', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Background template Cycle/ })).toBeVisible();
});

test('an untagged duplicate reflects tracks added after the source card loaded', async ({
  page,
}) => {
  const ids = await seedActionLibrary(page);
  await expect(page.getByRole('button', { name: 'Zebra ' + CYCLE_METADATA })).toBeVisible();
  const source = '/api/v1/classes/' + ids.get('Zebra');
  await expect(
    await page.request.post(source + '/tracks', {
      data: {
        track: { title: 'Late track', artist: 'Instructor', durationMs: 180000 },
        intensity: 'mod',
      },
    }),
  ).toBeOK();
  let release!: () => void;
  await page.route('**' + source + '/copy', async (route) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  await page.getByRole('button', { name: 'More actions — Zebra' }).click();
  await page.getByRole('button', { name: 'Duplicate — Zebra' }).click();
  await expect.poll(() => typeof release).toBe('function');
  const search = page.getByRole('searchbox', { name: 'Search classes' });
  await search.focus();
  release();
  const copy = page.getByRole('button', { name: /^Copy of Zebra Cycle/ });
  await expect(copy).toHaveAccessibleName('Copy of Zebra Cycle · 1 track · 3:00');
  await expect(search).toBeFocused();
});

test('keyboard retry from a partial Builder read transfers focus through recovery', async ({
  page,
  browserName,
}) => {
  const ids = await seedActionLibrary(page);
  const source = '/api/v1/classes/' + ids.get('Zebra');
  await expect(
    await page.request.post(source + '/tracks', {
      data: {
        track: { title: 'First track', artist: 'Instructor', durationMs: 180000 },
        intensity: 'mod',
      },
    }),
  ).toBeOK();
  let release!: () => void;
  await page.waitForLoadState('networkidle');
  let reads = 0;
  await page.route('**' + source + '/run-payload', async (route) => {
    if (++reads === 1) return route.fulfill({ status: 503 });
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  const row = page.getByRole('button', { name: /^Zebra Cycle/ });
  await row.focus();
  await page.keyboard.press('Enter');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await tabTo(page, retry, browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await page.keyboard.press('Enter');
  await expect.poll(() => typeof release).toBe('function');
  await expect(page.getByRole('button', { name: 'Back to Classes', exact: true })).toBeFocused();
  release();
  await expect(page.getByRole('heading', { name: 'Zebra', exact: true })).toBeFocused();
  await expect(retry).toHaveCount(0);
});

for (const mode of ['scaffold', 'empty'] as const) {
  test(`New class retains a rejected ${mode} and accepts one keyboard retry`, async ({ page }) => {
    await seedActionLibrary(page);
    const requests: unknown[] = [];
    let reject!: () => void;
    await page.route('**/api/v1/classes', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      requests.push(route.request().postDataJSON());
      if (requests.length > 1) return route.continue();
      await new Promise<void>((resolve) => {
        reject = resolve;
      });
      await route.fulfill({ status: 503, json: { error: { message: 'Creation unavailable' } } });
    });
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByRole('button', { name: 'New class', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Create a class' });
    const title = dialog.getByLabel('Class title', { exact: true });
    await expect(title).toBeFocused();
    const name = 'Retry ' + mode;
    await title.fill(name);
    await dialog.getByRole('button', { name: 'Cycle', exact: true }).click();
    await dialog.getByRole('button', { name: '30 min' }).click();
    if (mode === 'scaffold')
      await dialog.getByRole('button', { name: 'Use a teaching plan instead' }).click();
    const submit = dialog.getByRole('button', {
      name: mode === 'empty' ? 'Create empty class' : 'Create class',
      exact: true,
    });
    await submit.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => typeof reject).toBe('function');
    const pending = dialog.getByRole('button', { name: 'Creating…' });
    await expect(pending).toBeDisabled();
    await expect(pending).toBeFocused();
    await page.keyboard.press('Enter');
    await page.screenshot({
      path: `.state/shots/${test.info().project.name}-rf-320-${mode}-pending.png`,
    });
    expect(requests).toHaveLength(1);
    reject();
    const alert = dialog.getByRole('alert');
    await expect(alert).toHaveText('Creation unavailable');
    await expect(alert).toBeFocused();
    await expect(alert).toBeInViewport({ ratio: 1 });
    await expect(title).toHaveValue(name);
    for (const choice of ['Cycle', '30 min']) {
      await expect(dialog.getByRole('button', { name: choice, pressed: true })).toBeVisible();
    }
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({
      path: `.state/shots/${test.info().project.name}-rf-320-${mode}-failure.png`,
    });
    await page.keyboard.press('Tab');
    await expect(submit).toBeFocused();
    await page.keyboard.press('Enter');
    const target =
      mode === 'empty'
        ? page.getByRole('button', { name: 'Add a playlist', exact: true })
        : page.getByRole('button', { name: /^Choose music for Block 1/ });
    await expect(target).toBeFocused();
    await expect(dialog).toHaveCount(0);
    expect(requests).toEqual([expect.objectContaining({ mode, title: name }), requests[0]]);
    const classes = await page.request.get('/api/v1/classes');
    await expect(classes).toBeOK();
    expect(
      (await classes.json()).filter((cls: { title: string }) => cls.title === name),
    ).toHaveLength(1);
  });
}
