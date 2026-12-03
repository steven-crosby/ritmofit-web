import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('Account names its sections and keeps profile saving separate from sign-out', async ({
  page,
}, info) => {
  const name = 'Account Test Instructor';
  const email = `e2e+${randomUUID()}@example.test`;
  const signup = await page.request.post('/api/auth/sign-up/email', {
    data: { name, email, password: 'e2e-pass-1234' },
  });
  await expect(signup).toBeOK();
  await page.goto('/account');

  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  await expect(page.getByText(name, { exact: true })).toHaveCount(1);
  await expect(page.getByText(email, { exact: true })).toHaveCount(1);
  const identity = page.getByRole('region', { name: 'Identity' });
  await expect(identity.getByRole('heading', { name: 'Identity', level: 3 })).toBeVisible();
  const providers = page.getByRole('region', { name: 'Provider accounts' });
  await expect(
    providers.getByRole('heading', { name: 'Provider accounts', level: 3 }),
  ).toBeVisible();
  const security = page.getByRole('region', { name: 'Security' });
  await expect(security.getByRole('heading', { name: 'Security', level: 3 })).toBeVisible();
  const signOut = security.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toHaveJSProperty('form', null);
  await page.screenshot({
    path: `.state/shots/${info.project.name}-rf-260-account.png`,
    fullPage: true,
  });

  const displayName = identity.getByRole('textbox', { name: 'Display name' });
  const updatedName = 'Updated Account Test Instructor';
  await displayName.fill(updatedName);
  await displayName.press('Enter');
  await expect(identity.getByRole('status')).toHaveText('Profile updated.');
  await expect(page.getByRole('heading', { name: updatedName, level: 2 })).toBeVisible();

  await expect(await page.request.get('/api/v1/auth/me')).toBeOK();
  // An unsaved edit must not be submitted by Sign out.
  await displayName.fill('Unsaved Instructor');
  const signOutResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/auth/sign-out' &&
      response.request().method() === 'POST',
  );
  await signOut.click();
  expect((await signOutResponse).ok()).toBe(true);
  await expect(identity).toBeHidden();
  await expect(
    page.locator('#marketing-signin-btn').or(page.getByRole('heading', { name: /welcome back/i })),
  ).toBeVisible();
  expect((await page.request.get('/api/v1/auth/me')).status()).toBe(401);

  await expect(
    await page.request.post('/api/auth/sign-in/email', {
      data: { email, password: 'e2e-pass-1234' },
    }),
  ).toBeOK();
  await page.goto('/account');
  await expect(displayName).toHaveValue(updatedName);
  await expect(page.getByText(updatedName, { exact: true })).toHaveCount(1);
});
