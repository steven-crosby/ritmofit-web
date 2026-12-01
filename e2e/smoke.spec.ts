import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

// The signed-in core loop on a fresh local D1 with mock providers: sign up, create an empty
// Cycle class, add three tracks, write cues, run it live without music, play, End Class.
// Music › Songs pick mode also creates a class from two ticked liked songs (RF-151), and a
// second test runs the same pick mode on Spotify likes (RF-157).
// Every destination is checked for sideways overflow (jsdom has no layout) and for WCAG 2.2
// AA violations. Each test, in each viewport project, signs up its own instructor.

// A long title is what widened the phone Classes page before #615.
const CLASS_TITLE = 'Sunrise Climb Intervals With A Deliberately Long Title For Phones';
const PICKED_TITLE = 'Picked Songs Ride';
const SPOTIFY_PICKED_TITLE = 'Spotify Picks Ride';
const EMPTY_PICKS = 'Tick up to 15 songs to create a class.';
const NAME = 'E2E Tester';
const WCAG_22_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const SOUNDCLOUD_WIDGET_FIXTURE = `
(() => {
  const events = { READY: 'ready', PLAY: 'play', PAUSE: 'pause', FINISH: 'finish', ERROR: 'error' };
  const fixture = {
    playCount: 0,
    triggerError: null,
  };
  const Widget = () => {
    const listeners = new Map();
    const emit = (name) => listeners.get(name)?.();
    fixture.triggerError = () => {
      if (fixture.playCount === 0) throw new Error('Cannot fail SoundCloud before play().');
      emit(events.ERROR);
    };
    return {
      bind(name, listener) {
        listeners.set(name, listener);
        if (name === events.READY) emit(events.READY);
      },
      unbind(name) {
        listeners.delete(name);
      },
      play() {
        fixture.playCount += 1;
      },
      pause() {
        emit(events.PAUSE);
      },
      seekTo() {},
      getDuration(callback) {
        callback(420000);
      },
      getPosition(callback) {
        callback(0);
      },
      isPaused(callback) {
        callback(false);
      },
    };
  };
  Widget.Events = events;
  window.SC = { Widget };
  window.__soundCloudFixture = fixture;
})();`;

async function installOfflineSoundCloudWidget(page: Page) {
  const unexpectedNetwork: string[] = [];
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
      await route.continue();
    } else if (url.href === 'https://w.soundcloud.com/player/api.js') {
      await route.fulfill({
        contentType: 'application/javascript',
        body: SOUNDCLOUD_WIDGET_FIXTURE,
      });
    } else if (url.origin === 'https://w.soundcloud.com' && url.pathname === '/player/') {
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Widget fixture</title>',
      });
    } else {
      unexpectedNetwork.push(url.href);
      await route.abort('blockedbyclient');
    }
  });
  return () => expect(unexpectedNetwork, 'smoke made no real network requests').toEqual([]);
}

async function expectRowClearOfPinnedChrome(rowButton: Locator) {
  const rects = await rowButton.evaluate((button) => {
    const row = button.closest('li');
    const recovery = document.querySelector<HTMLElement>('[aria-label="Playback recovery"]');
    if (!row || !recovery) throw new Error('Missing Full List layout landmarks.');
    const rowRect = row.getBoundingClientRect();
    return {
      rowTop: rowRect.top,
      rowBottom: rowRect.bottom,
      recoveryBottom: recovery.getBoundingClientRect().bottom,
    };
  });
  expect
    .soft(rects.rowTop, 'entire Full List row is below pinned recovery')
    .toBeGreaterThanOrEqual(rects.recoveryBottom - 1);
}

async function obscureRowUnderPinnedRecovery(rowButton: Locator) {
  return rowButton.evaluate((button) => {
    const row = button.closest('li');
    const recovery = document.querySelector<HTMLElement>('[aria-label="Playback recovery"]');
    const scrollport = button.closest<HTMLElement>('.overflow-y-auto');
    if (!row || !recovery || !scrollport) throw new Error('Missing Full List layout landmarks.');
    const rowRect = row.getBoundingClientRect();
    const recoveryBottom = recovery.getBoundingClientRect().bottom;
    scrollport.scrollTop += rowRect.top - recoveryBottom + rowRect.height / 2;
    const obscured = row.getBoundingClientRect();
    return {
      rowTop: obscured.top,
      rowBottom: obscured.bottom,
      recoveryBottom,
    };
  });
}

async function checkMiddleRowReveal(page: Page) {
  const middleRow = page.getByRole('button', { name: /^Jump to track 2:/ });
  const nextRow = page.getByRole('button', { name: /^Jump to track 3:/ });
  await nextRow.focus();
  const keyboardStart = await obscureRowUnderPinnedRecovery(middleRow);
  expect.soft(keyboardStart.rowTop).toBeLessThan(keyboardStart.recoveryBottom);
  expect.soft(keyboardStart.rowBottom).toBeGreaterThan(keyboardStart.recoveryBottom);
  await page.keyboard.press('Shift+Tab');
  await expect(middleRow).toBeFocused();
  await expectRowClearOfPinnedChrome(middleRow);

  const revealStart = await obscureRowUnderPinnedRecovery(middleRow);
  expect.soft(revealStart.rowTop).toBeLessThan(revealStart.recoveryBottom);
  expect.soft(revealStart.rowBottom).toBeGreaterThan(revealStart.recoveryBottom);
  await middleRow.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await expectRowClearOfPinnedChrome(middleRow);
}

async function expectAnyWholeRowBetweenPanelAndDock(page: Page) {
  // The keyboard case deliberately targets a middle row with authored cues. A
  // short stopped viewport must fit a whole row when revealed, which may be a
  // different row. Measure after an ordinary reveal of each candidate.
  const rows = page.getByRole('button', { name: /^Jump to track \d+:/ });
  await expect(rows).toHaveCount(3);
  const candidates = [];
  for (const rowButton of await rows.all()) {
    const geometry = await rowButton.evaluate((button) => {
      button.scrollIntoView({ block: 'start' });
      const row = button.closest('li');
      const recovery = document.querySelector<HTMLElement>('[aria-label="Playback recovery"]');
      const dock = document.querySelector<HTMLElement>('[aria-label="Live transport"]');
      if (!row || !recovery || !dock) throw new Error('Missing Full List layout landmarks.');
      const rect = row.getBoundingClientRect();
      return {
        rowTop: rect.top,
        rowBottom: rect.bottom,
        recoveryBottom: recovery.getBoundingClientRect().bottom,
        dockTop: dock.getBoundingClientRect().top,
      };
    });
    const fits =
      geometry.rowTop >= geometry.recoveryBottom - 1 && geometry.rowBottom <= geometry.dockTop + 1;
    candidates.push({ ...geometry, fits });
    if (fits) break;
  }
  expect
    .soft(
      candidates.some(({ fits }) => fits),
      `whole-row bounds: ${JSON.stringify(candidates)}`,
    )
    .toBeTruthy();
}

async function triggerOfflineSoundCloudError(page: Page) {
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __soundCloudFixture?: { playCount: number; triggerError: (() => void) | null };
      }
    ).__soundCloudFixture;
    if (!fixture?.triggerError) throw new Error('SoundCloud fixture is not ready.');
    fixture.triggerError();
  });
}

async function expectNoSidewaysOverflow(page: Page, where: string) {
  const { scrollWidth, clientWidth, offenders } = await page.evaluate(() => {
    const root = document.documentElement;
    const viewport = root.clientWidth;
    return {
      scrollWidth: root.scrollWidth,
      clientWidth: viewport,
      offenders: [...document.querySelectorAll('body *')]
        .filter((el) => el.getBoundingClientRect().right > viewport + 1)
        .slice(0, 5)
        .map((el) => {
          const label = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40);
          return `${el.tagName.toLowerCase()} "${label}" right=${Math.round(el.getBoundingClientRect().right)}`;
        }),
    };
  });
  expect(
    scrollWidth,
    `${where}: document is ${scrollWidth}px wide in a ${clientWidth}px viewport. ` +
      `Widest: ${offenders.join('; ')}`,
  ).toBeLessThanOrEqual(clientWidth);
}

// Read the media condition attached to the actual text-entry rule. Checking a named
// phone surface must fail if that condition stops matching the supported phone viewport.
const indexCss = readFileSync(new URL('../apps/web/src/index.css', import.meta.url), 'utf8');
const phoneFieldsQuery = indexCss.match(/@media\s+([^{}]+)\{\s*input:not\(/)?.[1]?.trim() ?? '';
if (!phoneFieldsQuery) throw new Error('Missing text-entry media rule in index.css');

async function expectNoZoomingFields(page: Page, where: string) {
  const matches = await page.evaluate(
    (query) => window.matchMedia(query).matches,
    phoneFieldsQuery,
  );
  if (test.info().project.use.hasTouch) {
    expect(matches, `${where}: the phone field rule must apply`).toBe(true);
  }
  if (!matches) return;
  const small = await page.evaluate(() => {
    const skip = [
      'checkbox',
      'radio',
      'range',
      'file',
      'color',
      'button',
      'submit',
      'reset',
      'image',
      'hidden',
    ];
    return [...document.querySelectorAll<HTMLElement>('input, select, textarea')]
      .filter((el) => !(el instanceof HTMLInputElement && skip.includes(el.type)))
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => ({ el, size: parseFloat(getComputedStyle(el).fontSize) }))
      .filter(({ size }) => size < 16)
      .map(({ el, size }) => {
        // `||`: a missing id is "", so `??` would never reach the name (RF-196).
        const label = el.getAttribute('aria-label') || el.id || el.getAttribute('name') || '';
        return `${el.tagName.toLowerCase()} "${label}" ${size}px`;
      });
  });
  expect(small, `${where}: form fields under 16px zoom iOS Safari`).toEqual([]);
}

async function checkPhoneField(page: Page, field: Locator, surface: string) {
  await expect(field).toBeVisible();
  await expectNoZoomingFields(page, surface);
  if (!test.info().project.use.hasTouch) return;

  const original = page.viewportSize();
  if (!original) throw new Error('The phone project needs a viewport');
  const portrait = original.width < original.height;
  if (portrait) await page.setViewportSize({ width: original.height, height: original.width });
  try {
    await expect(field).toBeVisible();
    await expectNoZoomingFields(page, `${surface} (landscape)`);
    await page.screenshot({
      path: `.state/shots/${test.info().testId}-${surface}-landscape.png`,
    });
  } finally {
    if (portrait) await page.setViewportSize(original);
  }
}

// Violations that are tracked but not fixed yet, by page. An entry that stops firing fails the
// smoke too, so the list can only shrink.
const KNOWN_AXE: Record<string, string[]> = {
  // WCAG 2.5.3 Label in Name: the class row, Jump back in card, and template tile buttons set an
  // aria-label that leaves out part of their visible text. axe 4.14 enables this rule by default.
  Classes: ['label-content-name-mismatch'],
};

async function expectNoAxeViolations(page: Page, where: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_22_AA).analyze();
  const known = KNOWN_AXE[where] ?? [];
  const summary = violations
    .filter((v) => !known.includes(v.id))
    .map(
      (v) =>
        `${v.id} (${v.impact}): ${v.help} — ` +
        v.nodes.map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`).join(', '),
    );
  expect(summary, `${where}: axe WCAG 2.2 AA violations`).toEqual([]);
  const fixed = known.filter((id) => !violations.some((v) => v.id === id));
  expect(fixed, `${where}: fixed, so remove from KNOWN_AXE`).toEqual([]);
}

async function checkPage(page: Page, where: string) {
  const project = test.info().project.name;
  const slug = where.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await page.screenshot({ path: `.state/shots/${project}-${slug}.png`, fullPage: true });
  await expectNoSidewaysOverflow(page, where);
  await expectNoZoomingFields(page, where);
  await expectNoAxeViolations(page, where);
}

async function signUp(page: Page, email: string) {
  await page.goto('/');
  await page.locator('#marketing-signin-btn').click();
  await page
    .getByRole('button', { name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/ })
    .click();
  // RF-129: sign-in and sign-up have their own paths.
  await expect(page).toHaveURL(/\/sign-up$/);
  await page.getByLabel('Name').fill(NAME);
  await page.getByLabel('Email').fill(email);
  await page.locator('#login-password').fill('e2e-pass-1234');
  await checkPhoneField(page, page.getByLabel('Email'), 'sign-up');
  await page.getByRole('button', { name: 'Create account' }).click();
  const tutorial = page.getByRole('dialog', { name: 'New instructor four-count tutorial' });
  await tutorial.waitFor();
  await page.getByRole('button', { name: 'Skip tutorial' }).click();
  await expect(tutorial).toBeHidden();
}

async function createEmptyCycleClass(page: Page) {
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'From a template' }).click();
  await page.getByLabel('Class title').fill(CLASS_TITLE);
  await page.getByRole('button', { name: 'Cycle', exact: true }).click();
  await page.getByRole('button', { name: 'Start empty instead' }).click();
  await page.getByRole('button', { name: 'Create empty class' }).click();
  await expect(page.getByRole('heading', { name: CLASS_TITLE })).toBeVisible();
}

async function addMockTrack(page: Page, title: string, artist: string, position: number) {
  const search = page.getByPlaceholder('Search SoundCloud…');
  await search.fill(title);
  await search.press('Enter');
  await page.getByRole('button', { name: `Add ${title} by ${artist}`, exact: true }).click();
  await expect(
    page.getByRole('button', { name: new RegExp(`^Reorder ${title}, position ${position} of`) }),
  ).toBeVisible();
}

async function appendProviderBackedTrack(page: Page) {
  const classPath = new URL(page.url()).pathname;
  expect(classPath).toMatch(/^\/classes\/[0-9a-f-]{36}$/);
  const path = `/api/v1${classPath}/tracks`;
  const response = await page.request.get(path);
  await expect(response).toBeOK();
  const tracks = (await response.json()) as { trackId: string }[];
  const trackId = tracks[1]?.trackId;
  expect(trackId).toBeTruthy();
  const append = await page.request.post(path, { data: { trackId } });
  await expect(append).toBeOK();
}

async function addCue(page: Page, move: string, at: string) {
  await page.getByRole('textbox', { name: 'Move name', exact: true }).fill(move);
  await page.getByLabel('Cue time (m:ss)').last().fill(at);
  await page.getByRole('button', { name: 'Add cue', exact: true }).click();
  await expect(page.getByRole('button', { name: `Edit cue ${move}` })).toBeVisible();
}

async function openDestination(page: Page, name: 'Classes' | 'Account' | 'Music') {
  await page.getByRole('button', { name, exact: true }).click();
}

async function openSongs(page: Page, service: 'Spotify' | 'SoundCloud') {
  await page.getByRole('button', { name: new RegExp(`^${service},`) }).click();
  await page.getByRole('button', { name: 'Songs', exact: true }).click();
}

// RF-151: tick liked songs on Music › Songs, then name the class in the sheet.
async function createClassFromPickedSongs(page: Page) {
  await openDestination(page, 'Music');
  await openSongs(page, 'SoundCloud');
  await page.getByRole('button', { name: 'Connect SoundCloud' }).first().click();
  const list = page.getByRole('list', { name: 'Liked songs' });
  await checkPhoneField(page, page.getByRole('searchbox', { name: 'Search songs' }), 'music-songs');
  await list.getByText('Instinct').click();
  await list.getByText('Baianá').click();
  await expect(page.getByText('2 of 15 selected')).toBeVisible();
  await checkPage(page, 'Music songs');
  await page.getByRole('button', { name: 'Create a class' }).click();
  const sheet = page.getByRole('dialog', { name: 'Create a class' });
  await sheet.getByLabel('Class name').fill(PICKED_TITLE);
  await checkPhoneField(page, sheet.getByLabel('Class name'), 'create-class');
  await sheet.getByRole('button', { name: 'Create class' }).click();
  await expect(page.getByRole('heading', { name: PICKED_TITLE })).toBeVisible();
}

test('signed-in core loop: build a class, run it live, End Class', async ({ page }, testInfo) => {
  const expectOfflinePlayback = await installOfflineSoundCloudWidget(page);
  await page.clock.install();
  await signUp(page, `e2e+${testInfo.project.name}-${Date.now()}@example.test`);

  await createEmptyCycleClass(page);
  await page.getByRole('button', { name: 'Music search' }).click();
  await addMockTrack(page, 'Instinct', 'Lane 8', 1);
  await addMockTrack(page, 'Baianá', 'Bakermat', 2);
  await expectNoZoomingFields(page, 'Music search');
  await page.getByRole('button', { name: 'Close music' }).click();

  // Adding the first track opens its inspector.
  await addCue(page, 'Seated climb', '0:30');
  await addCue(page, 'Standing sprint', '1:30');
  await checkPage(page, 'builder');
  // Reuse an imported SoundCloud song for a third playable placement without moving the cue editor.
  await appendProviderBackedTrack(page);

  await openDestination(page, 'Classes');
  await expect(page.getByRole('heading', { name: 'Your classes' })).toBeVisible();
  await expect(page.getByText(CLASS_TITLE).first()).toBeVisible();
  await checkPage(page, 'Classes');

  await openDestination(page, 'Account');
  await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
  await checkPage(page, 'Account');

  await createClassFromPickedSongs(page);

  await openDestination(page, 'Classes');
  await page
    .getByRole('button', { name: new RegExp(CLASS_TITLE) })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: CLASS_TITLE })).toBeVisible();

  await page.getByRole('button', { name: /Run live/ }).click();
  // A local Widget API fixture readies deterministically, then withholds PLAY. The test
  // raises ERROR explicitly after capturing waiting, without contacting a CDN.
  await page.getByRole('button', { name: 'Start class' }).click();
  await page.getByRole('tab', { name: 'Full List' }).click();
  if (testInfo.project.name === 'phone-390') {
    await page.setViewportSize({ width: 390, height: 480 });
  }
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __soundCloudFixture?: { playCount: number } }).__soundCloudFixture
            ?.playCount ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  await page.clock.fastForward(2_100);
  await expect(page.getByRole('heading', { name: 'Waiting for music' })).toBeVisible();
  await checkPage(page, 'Live Full List waiting for music');
  if (testInfo.project.name === 'phone-390') {
    await checkMiddleRowReveal(page);
  }

  await triggerOfflineSoundCloudError(page);
  await expect(page.getByRole('heading', { name: 'Playback stopped' })).toBeVisible();
  await checkPage(page, 'Live Full List playback stopped');
  if (testInfo.project.name === 'phone-390') {
    await expectAnyWholeRowBetweenPanelAndDock(page);
    await checkMiddleRowReveal(page);
  }
  expectOfflinePlayback();
  await page.getByRole('button', { name: 'Continue without music' }).click();
  await page.getByRole('tab', { name: 'Cue-by-Cue' }).click();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await checkPage(page, 'Live at rest');

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.clock.fastForward('00:45');
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await expect(page.getByText(/^0:4\d \/ 10:00$/).first()).toBeVisible();
  await expect(page.getByText('Seated climb').first()).toBeVisible();
  await checkPage(page, 'Live running');

  await page.getByRole('button', { name: 'End Class', exact: true }).click();
  await expect(page.getByRole('heading', { name: CLASS_TITLE })).toBeVisible();
  await expect(page.getByRole('button', { name: /Run live/ })).toBeVisible();
  await expectNoSidewaysOverflow(page, 'builder after End Class');

  // RF-129: the class has a real URL, so a refresh returns to it, not the Classes home.
  await expect(page).toHaveURL(/\/classes\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: CLASS_TITLE })).toBeVisible();
  await expect(page.getByRole('button', { name: /Run live/ })).toBeVisible();
});

// RF-157: Spotify likes get the same pick mode, at 1440 and on the emulated 390 phone. A
// selection never follows a provider switch, so coming back to Spotify starts empty.
test('Music › Songs pick mode works for Spotify likes (RF-157)', async ({ page }, testInfo) => {
  await signUp(page, `e2e+${testInfo.project.name}-spotify-${Date.now()}@example.test`);
  await openDestination(page, 'Music');
  await openSongs(page, 'Spotify');
  await page.getByRole('button', { name: 'Connect Spotify' }).first().click();
  const list = page.getByRole('list', { name: 'Liked songs' });
  const titanium = list.getByRole('checkbox', { name: /Titanium/ });
  const levels = list.getByRole('checkbox', { name: /Levels/ });
  await list.getByText('Titanium').click();
  await list.getByText('Levels').click();
  await expect(page.getByText('2 of 15 selected')).toBeVisible();
  await expect(titanium).toBeChecked();
  await expect(levels).toBeChecked();
  await checkPage(page, 'Music songs Spotify');

  await page.getByRole('button', { name: 'Create a class' }).click();
  const sheet = page.getByRole('dialog', { name: 'Create a class' });
  await expect(sheet.getByLabel('Class name')).toHaveValue('Spotify likes');
  await expect(sheet.getByText('2 songs become the class blocks, in list order.')).toBeVisible();
  await checkPage(page, 'Create a class sheet Spotify');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();
  // Cancel keeps the picks; only the provider switch below clears them.
  await expect(page.getByText('2 of 15 selected')).toBeVisible();
  await expect(titanium).toBeChecked();
  await expect(levels).toBeChecked();

  await openSongs(page, 'SoundCloud');
  await page.getByRole('button', { name: 'Connect SoundCloud' }).first().click();
  await expect(list.getByText('Instinct')).toBeVisible();
  await expect(page.getByText(EMPTY_PICKS)).toBeVisible();
  await openSongs(page, 'Spotify');
  await expect(list.getByText('Titanium')).toBeVisible();
  await expect(titanium).not.toBeChecked();
  await expect(levels).not.toBeChecked();
  await expect(page.getByText(EMPTY_PICKS)).toBeVisible();

  await list.getByText('Titanium').click();
  await list.getByText('Levels').click();
  await page.getByRole('button', { name: 'Create a class' }).click();
  await sheet.getByLabel('Class name').fill(SPOTIFY_PICKED_TITLE);
  await sheet.getByRole('button', { name: 'Create class' }).click();
  await expect(page.getByRole('heading', { name: SPOTIFY_PICKED_TITLE })).toBeVisible();
});
