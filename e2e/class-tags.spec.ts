import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('slow tag saves preserve the next draft and retry persists exactly once (RF-322)', async ({
  page,
  baseURL,
}) => {
  await page.route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  );
  await page.goto('/sign-up');
  await page.getByLabel('Name').fill('Tag Tester');
  await page.getByLabel('Email').fill('rf-322-' + randomUUID() + '@example.test');
  await page.locator('#login-password').fill('e2e-pass-1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'From a template' }).click();
  await page.getByLabel('Class title').fill('Tagging ride');
  await page.getByRole('button', { name: 'Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Start empty instead' }).click();
  await page.getByRole('button', { name: 'Create empty class' }).click();
  const heading = page.getByRole('heading', { name: 'Tagging ride' });
  await expect(heading).toBeVisible();
  const classPath = new URL(page.url()).pathname;
  expect(classPath).toMatch(/^\/classes\/[0-9a-f-]{36}$/);
  const classApi = baseURL + '/api/v1' + classPath;
  const details = page.getByText('Class details', { exact: true });
  await details.click();

  // Hold only the first response. The Worker writes to the isolated test database.
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes: string[] = [];
  await page.route(classApi + '/tags', async (route) => {
    writes.push((route.request().postDataJSON() as { tag: string }).tag);
    if (writes.length === 1) {
      const response = await route.fetch();
      await hold;
      await route.fulfill({ response });
    } else if (writes.length === 2) {
      await route.fulfill({
        status: 503,
        json: { error: { code: 'UNAVAILABLE', message: 'Tag service unavailable.' } },
      });
    } else {
      await route.continue();
    }
  });
  const input = page.getByRole('textbox', { name: 'Add tag' });
  await input.fill(' Sprint ');
  await input.press('Enter');
  try {
    await expect.poll(() => writes).toEqual(['sprint']);
    await input.fill(' Climb ');
    await input.press('Enter');
    await expect(input).toHaveValue(' Climb ');
    await expect(page.getByText(/Draft only/)).toBeVisible();
  } finally {
    release();
  }
  const tag = (name: string) => page.getByRole('button', { name: 'Remove tag ' + name });
  await expect(tag('sprint')).toBeVisible();
  await expect(input).toHaveValue(' Climb ');
  await expect(page.getByText(/Press Enter to save/)).toBeVisible();
  await input.press('Enter');
  await expect(page.getByText('Tag service unavailable.')).toBeVisible();
  await expect(input).toHaveValue(' Climb ');
  await input.press('Enter');
  await expect(tag('climb')).toBeVisible();
  await input.fill(' SPRINT ');
  await input.press('Enter');
  await expect(input).toHaveValue('');
  expect(writes).toEqual(['sprint', 'climb', 'climb']);

  const persisted = await page.request.get(classApi);
  expect(persisted.ok()).toBe(true);
  const { tags } = (await persisted.json()) as { tags: string[] };
  expect(tags.sort()).toEqual(['climb', 'sprint']);
  async function checkTags() {
    await expect(page.getByRole('button', { name: /^Remove tag / })).toHaveCount(tags.length);
    for (const name of tags) await expect(tag(name)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await checkTags();
  await page.reload();
  await expect(heading).toBeVisible();
  await details.click();
  await checkTags();
});
