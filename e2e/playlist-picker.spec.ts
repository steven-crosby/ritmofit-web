import { expect, test, type Page } from '@playwright/test';

const playlistUrl = 'https://music.apple.com/us/playlist/fixture/pl.fixture';
const title = 'Saved playlist fixture';
const firstSong = { providerTrackId: 'am-wakeme', title: 'Wake Me Up', artist: 'Avicii' };
test.use({ serviceWorkers: 'block' });

async function openEmptyClass(page: Page, email: string) {
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));
  await page.goto('/');
  await page.locator('#marketing-signin-btn').click();
  await page
    .getByRole('button', { name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/ })
    .click();
  await page.getByLabel('Name').fill('Playlist Picker Tester');
  await page.getByLabel('Email').fill(email);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'From a template' }).click();
  await page.getByLabel('Class title').fill(title);
  await page.getByRole('button', { name: 'Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Start empty instead' }).click();
  await page.getByRole('button', { name: 'Create empty class' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

async function openClassPlaylistImport(page: Page, email: string) {
  await openEmptyClass(page, email);
  await page.getByRole('button', { name: 'Music search' }).click();
  await expect(page.getByRole('button', { name: 'SoundCloud', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Import Playlist URL' }).click();
}

async function mockPreview(page: Page) {
  // The mock provider's URL adapter returns no playlist. Stub only its preview;
  // tracks and ordered receipts still use the local Worker and D1.
  await page.route('**/api/v1/classes/*/import-playlist', async (route) => {
    await route.fulfill({
      json: {
        occurrences: [
          {
            ...firstSong,
            provider: 'apple_music',
            index: 0,
            durationMs: 180_000,
          },
        ],
      },
    });
  });
}

async function classTracks(page: Page): Promise<{ id: string; trackId: string }[]> {
  const path = new URL(page.url()).pathname;
  expect(path).toMatch(/^\/classes\/[0-9a-f-]{36}$/);
  const response = await page.request.get(`/api/v1${path}/tracks`);
  await expect(response).toBeOK();
  return response.json();
}

for (const width of [320, 390, 1440])
  test('saved playlist keyboard selection and layout at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 740 });
    await openClassPlaylistImport(page, `e2e+picker-${width}-${info.project.name}@example.test`);
    await mockPreview(page);
    await page.getByLabel('Playlist URL').fill(playlistUrl);
    const click = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: true }).click({ timeout: 8000 });
    // Seed one real placement so both occurrences of that recording carry a badge.
    await click('Import');
    await click('Music search');
    // Import closes before Builder refreshes the class membership used by the picker.
    await expect(
      page.getByRole('button', { name: /^Reorder Wake Me Up, position 1 of/, includeHidden: true }),
    ).toBeVisible();
    const playlist = {
      provider: 'apple_music',
      playlistId: 'fixture',
      name: 'Long list',
      trackCount: 30,
    };
    const songs = Array.from({ length: 30 }, (_, i) => ({
      ...firstSong,
      provider: playlist.provider,
      providerTrackId: i < 2 ? 'am-wakeme' : 'am-clarity',
      title:
        i < 2
          ? 'Wake Me Up — Extended Festival Recording With A Very Long Title'
          : 'Clarity' + 'Extended'.repeat(6),
      durationMs: 180000,
    }));
    await page.route('**/providers/*/playlists', (route) => route.fulfill({ json: [playlist] }));
    await page.route('**/playlists/fixture/tracks', (route) => route.fulfill({ json: songs }));
    await click('Apple Music');
    await click('Saved playlists');
    await click('Open');
    // Two rows are already in the class, so the button opens the picker by name.
    await click('Choose songs from Long list');
    const dialog = page.getByRole('dialog', { name: 'Choose songs' });
    const boxes = dialog.getByRole('checkbox');
    await expect(boxes).toHaveCount(30);
    await expect(dialog.getByText(/15 of 15 selected/)).toBeVisible();
    const key = (key: string) => page.keyboard.press(key);
    await dialog.getByRole('button', { name: 'Cancel' }).focus();
    for (let i = 0; i < 30; i++) {
      await key('Tab');
      const box = boxes.nth(i);
      await expect(box).toBeFocused();
      await expect(box).toBeInViewport({ ratio: 1 });
      expect(
        await box.evaluate((input) => {
          const list = input.closest('[role="group"]')!.getBoundingClientRect();
          const rect = input.getBoundingClientRect();
          const style = getComputedStyle(input);
          const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
          return (
            input.matches(':focus-visible') &&
            ring > 0 &&
            Math.min(
              rect.left - list.left,
              list.right - rect.right,
              rect.top - list.top,
              list.bottom - rect.bottom,
            ) >= ring
          );
        }),
        'visible focus ring on song ' + (i + 1),
      ).toBe(true);
      await expect(box).toHaveAccessibleName(
        `${i + 1}. ${songs[i]!.title}${i < 2 ? ', already in class' : ''}`,
      );
      await expect(box).toBeChecked({ checked: i >= 2 && i < 17 });
      if (i === 0) {
        await key('Space');
        await expect(dialog.getByRole('alert')).toHaveText('Choose at most 15 songs.');
        await expect(box).not.toBeChecked();
      }
      if (i >= 3 && i < 17) await key('Space');
    }
    await key('Tab');
    await expect(dialog.getByRole('button', { name: /^Import 1 song$/ })).toBeFocused();
    await boxes.nth(1).focus();
    await key('Space');
    await expect(boxes.nth(1)).toBeChecked();
    await page.screenshot({
      path: `.state/shots/${info.project.name}-picker-${width}.png`,
      scale: 'css',
    });
    await expect(boxes.first()).not.toBeChecked();
    await expect(dialog.getByText(/2 of 15 selected/)).toBeVisible();
    const list = dialog.getByRole('group', { name: 'Playlist songs' });
    await expect(list.getByText('Already in class')).toHaveCount(2);
    for (const i of [0, 1, 2]) {
      const row = boxes.nth(i).locator('..');
      const titleNode = row.getByText(songs[i]!.title, { exact: true });
      await row.scrollIntoViewIfNeeded();
      await expect(titleNode).toBeInViewport({ ratio: 1 });
      if (i < 2) await expect(row.getByText('Already in class')).toBeInViewport({ ratio: 1 });
      for (const element of [dialog, list, row, titleNode, dialog.getByRole('status')]) {
        expect(await element.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
          1,
        );
      }
    }
    // Song 2 was selected after song 3. The class must still contain them in source order.
    await click('Import 2 songs');
    await expect.poll(async () => (await classTracks(page)).length).toBe(3);
    const rows = await classTracks(page);
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
    expect(rows[1]!.trackId).toBe(rows[0]!.trackId);
    expect(rows[2]!.trackId).not.toBe(rows[0]!.trackId);
  });
