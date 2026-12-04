import { expect, test, type Page } from '@playwright/test';

const playlistUrl = 'https://music.apple.com/us/playlist/fixture/pl.fixture';
const title = 'Playlist retry fixture';
const firstSong = { providerTrackId: 'am-wakeme', title: 'Wake Me Up', artist: 'Avicii' };
const unavailableSong = { providerTrackId: 'am-unavailable', title: 'Unavailable', artist: 'QA' };
const secondSong = { providerTrackId: 'am-clarity', title: 'Clarity', artist: 'Zedd' };
const trackImportPath = '**/api/v1/providers/track-import-guarded';
const orderedCommitPath = '**/api/v1/classes/*/tracks/import-guarded';
const legacyCommitPath = '**/api/v1/classes/*/tracks/import';
const runPayloadPath = '**/api/v1/classes/*/run-payload';

test.use({ serviceWorkers: 'block' });

async function openEmptyClass(page: Page, email: string) {
  await page.route(/^https:\/\//, (route) => route.abort('blockedbyclient'));
  await page.goto('/');
  await page.locator('#marketing-signin-btn').click();
  await page
    .getByRole('button', { name: /^(Invited\? Create your account\.|Need an account\? Sign up)$/ })
    .click();
  await page.getByLabel('Name').fill('Playlist Retry Tester');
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

async function classTracks(page: Page): Promise<{ id: string; trackId: string }[]> {
  const path = new URL(page.url()).pathname;
  expect(path).toMatch(/^\/classes\/[0-9a-f-]{36}$/);
  const response = await page.request.get(`/api/v1${path}/tracks`);
  await expect(response).toBeOK();
  return response.json();
}

async function mockPreview(page: Page, songs: (typeof firstSong)[], requests: string[]) {
  // The mock provider's URL adapter returns no playlist. Stub only its preview;
  // tracks and ordered receipts still use the local Worker and D1.
  await page.route('**/api/v1/classes/*/import-playlist', async (route) => {
    requests.push(route.request().postDataJSON().url);
    await route.fulfill({
      json: {
        occurrences: songs.map((song, index) => ({
          ...song,
          provider: 'apple_music',
          index,
          durationMs: 180_000,
        })),
      },
    });
  });
}

test('replays a lost ordered-import receipt, then permits a fresh duplicate occurrence', async ({
  page,
}, testInfo) => {
  await openClassPlaylistImport(page, `e2e+${testInfo.project.name}-url-loss@example.test`);
  const previewRequests: string[] = [];
  await mockPreview(page, [firstSong, secondSong, firstSong], previewRequests);

  const commits: (string | null)[] = [];
  await page.route(orderedCommitPath, async (route) => {
    commits.push(route.request().postData());
    // Let the real write land before dropping the first response to the client.
    const response = await route.fetch({ maxRetries: 0 });
    await expect(response).toBeOK();
    if (commits.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });

  const input = page.getByLabel('Playlist URL');
  const submit = page.getByRole('button', { name: 'Import', exact: true });
  await input.fill(playlistUrl);
  await submit.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Check your connection' })).toBeVisible();
  await expect(input).toHaveValue(playlistUrl);
  const initial = await classTracks(page);
  expect(initial).toHaveLength(3);
  expect(initial[0]?.trackId).toBe(initial[2]?.trackId);
  expect(initial[0]?.id).not.toBe(initial[2]?.id);

  // The active picker retains the receipt while Builder reconciles the lost response.
  await expect(
    page.getByRole('button', { name: /^Reorder Wake Me Up, position 1 of/, includeHidden: true }),
  ).toHaveCount(1);

  // Keep the replay's refresh pending while checking a fresh URL submission.
  let releaseRefresh!: () => void;
  const refreshHeld = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  await page.route(
    runPayloadPath,
    async (route) => {
      await refreshHeld;
      await route.continue();
    },
    { times: 1 },
  );
  const refresh = page.waitForRequest((request) => request.url().endsWith('/run-payload'));
  const picker = page.getByRole('dialog', { name: 'Choose songs' });
  try {
    await submit.click();
    await expect(input).toHaveValue('');
    await refresh;
    expect(commits).toHaveLength(2);
    expect(commits[1]).toBe(commits[0]);
    expect(previewRequests).toEqual([playlistUrl]);
    expect(await classTracks(page)).toEqual(initial);

    await input.fill(playlistUrl);
    await submit.click();
    await expect(picker.getByRole('checkbox').first()).not.toBeChecked();
    expect(commits).toHaveLength(2);
  } finally {
    releaseRefresh();
  }
  await picker.getByRole('checkbox').first().check();
  await picker.getByRole('button', { name: 'Import 1 song' }).click();
  await expect(input).toHaveValue('');
  const final = await classTracks(page);
  expect(final).toHaveLength(4);
  expect(final.slice(0, 3)).toEqual(initial);
  expect(final[3]?.trackId).toBe(initial[0]?.trackId);
  expect(final[3]?.id).not.toBe(initial[0]?.id);
  expect(JSON.parse(commits[2]!).operationId).not.toBe(JSON.parse(commits[0]!).operationId);
  expect(previewRequests).toEqual([playlistUrl, playlistUrl]);
});

test('keeps an uncertain guarded receipt across a Worker rollback without a legacy write', async ({
  page,
}, testInfo) => {
  await openClassPlaylistImport(page, `e2e+${testInfo.project.name}-url-rollback@example.test`);
  await mockPreview(page, [firstSong], []);
  const guarded: (string | null)[] = [];
  const legacy: (string | null)[] = [];
  await page.route(legacyCommitPath, (route) => {
    legacy.push(route.request().postData());
    return route.continue();
  });
  await page.route(orderedCommitPath, async (route) => {
    guarded.push(route.request().postData());
    if (guarded.length === 2) {
      // The older Worker has no guarded route. Its legacy route still accepts writes.
      await route.fulfill({
        status: 404,
        json: { error: { code: 'NOT_FOUND', message: 'Not found.' } },
      });
      return;
    }
    const response = await route.fetch({ maxRetries: 0 });
    await expect(response).toBeOK();
    if (guarded.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });

  const input = page.getByLabel('Playlist URL');
  const submit = page.getByRole('button', { name: 'Import', exact: true });
  await input.fill(playlistUrl);
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Check your connection');
  const committed = await classTracks(page);
  expect(committed).toHaveLength(1);
  await expect(await page.request.delete(`/api/v1/class-tracks/${committed[0]!.id}`)).toBeOK();

  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Not found.');
  await expect(input).toHaveValue(playlistUrl);
  expect(legacy).toEqual([]);
  expect(await classTracks(page)).toEqual([]);

  await submit.click();
  await expect(input).toHaveValue('');
  expect(guarded).toEqual([guarded[0], guarded[0], guarded[0]]);
  expect(legacy).toEqual([]);
  expect(await classTracks(page)).toEqual([]);
});

test('shows a partial 429 and retries only the unresolved song', async ({ page }, testInfo) => {
  await openClassPlaylistImport(page, `e2e+${testInfo.project.name}-url-429@example.test`);
  const previewRequests: string[] = [];
  await mockPreview(page, [firstSong, secondSong, firstSong], previewRequests);

  const resolved: string[] = [];
  await page.route(trackImportPath, async (route) => {
    const { providerTrackId } = route.request().postDataJSON() as { providerTrackId: string };
    if (providerTrackId === secondSong.providerTrackId && !resolved.includes(providerTrackId)) {
      resolved.push(providerTrackId);
      await route.fulfill({
        status: 429,
        json: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.' } },
      });
      return;
    }
    resolved.push(providerTrackId);
    await route.continue();
  });

  const input = page.getByLabel('Playlist URL');
  const submit = page.getByRole('button', { name: 'Import', exact: true });
  await input.fill(playlistUrl);
  await submit.click();
  const partial = page.getByRole('alert').filter({ hasText: 'Couldn’t import 1 of 3 songs' });
  await expect(partial).toContainText('Too many requests.');
  await expect(input).toHaveValue(playlistUrl);
  await page.screenshot({
    path: `.state/shots/${testInfo.project.name}-playlist-url-partial.png`,
    fullPage: true,
  });
  const initial = await classTracks(page);
  expect(initial).toHaveLength(2);
  expect(initial[0]?.trackId).toBe(initial[1]?.trackId);
  expect(initial[0]?.id).not.toBe(initial[1]?.id);

  const beforeRetry = resolved.length;
  await submit.click();
  await expect(input).toHaveValue('');
  await expect(partial).toBeHidden();
  expect(resolved.slice(beforeRetry)).toEqual([secondSong.providerTrackId]);
  expect(previewRequests).toEqual([playlistUrl]);
  const final = await classTracks(page);
  expect(final).toHaveLength(3);
  expect(final.slice(0, 2)).toEqual(initial);
  expect(final[2]?.trackId).not.toBe(initial[0]?.trackId);
});

for (const lostFirst of [false, true]) {
  test(`saves the healthy song and preserves 429 feedback across a concurrent placement (${lostFirst ? 'exact replay' : 'fresh write'})`, async ({
    page,
  }, testInfo) => {
    await openClassPlaylistImport(
      page,
      `e2e+${testInfo.project.name}-url-429-race-${lostFirst}@example.test`,
    );
    await mockPreview(page, [firstSong, secondSong], []);
    await page.route(trackImportPath, async (route) => {
      const { providerTrackId } = route.request().postDataJSON() as { providerTrackId: string };
      if (providerTrackId === firstSong.providerTrackId) {
        await route.fulfill({
          status: 429,
          json: { error: { code: 'RATE_LIMITED', message: 'Too many requests.' } },
        });
      } else {
        await route.continue();
      }
    });

    const path = new URL(page.url()).pathname;
    const attempts: { operationId: string; placements: { id: string; trackId: string }[] }[] = [];
    const statuses: number[] = [];
    await page.route(orderedCommitPath, async (route) => {
      attempts.push(route.request().postDataJSON());
      if (lostFirst && attempts.length === 1) {
        await route.abort('failed');
        return;
      }
      if (attempts.length === (lostFirst ? 2 : 1)) {
        const imported = await page.request.post('/api/v1/providers/track-import', {
          data: { provider: 'apple_music', providerTrackId: firstSong.providerTrackId },
        });
        await expect(imported).toBeOK();
        const { id: trackId } = (await imported.json()) as { id: string };
        await expect(
          await page.request.post(`/api/v1${path}/tracks`, { data: { trackId } }),
        ).toBeOK();
      }
      const response = await route.fetch({ maxRetries: 0 });
      statuses.push(response.status());
      await route.fulfill({ response });
    });

    await page.getByLabel('Playlist URL').fill(playlistUrl);
    const submit = page.getByRole('button', { name: 'Import', exact: true });
    await submit.click();
    if (lostFirst) {
      await expect(page.getByRole('alert')).toContainText('Check your connection');
      await submit.click();
    }
    await expect(page.getByRole('alert')).toContainText(
      'Couldn’t import 1 of 2 songs. Too many requests.',
    );
    expect(statuses).toEqual([409, 201]);
    if (lostFirst) expect(attempts[1]).toEqual(attempts[0]);
    expect(attempts.at(-1)?.operationId).not.toBe(attempts[0]?.operationId);
    expect(attempts.at(-1)?.placements).toEqual(attempts[0]?.placements);
    const rows = await classTracks(page);
    expect(rows).toHaveLength(2);
    expect(rows[1]?.id).toBe(attempts[0]?.placements[0]?.id);
    await expect(
      page.getByRole('button', { name: /^Reorder Clarity, position 2 of/, includeHidden: true }),
    ).toHaveCount(1);
  });
}

test('keeps both dismissed writes in current membership and unmarks a deleted placement', async ({
  page,
}, testInfo) => {
  await openClassPlaylistImport(page, `e2e+${testInfo.project.name}-url-dismiss@example.test`);
  const previewRequests: string[] = [];
  await mockPreview(page, [firstSong], previewRequests);
  const input = page.getByLabel('Playlist URL');
  const submit = page.getByRole('button', { name: 'Import', exact: true });
  const picker = page.getByRole('dialog', { name: 'Choose songs' });

  async function commitWhileClosing(submitImport: () => Promise<void>) {
    let dismiss!: () => void;
    const dismissed = new Promise<void>((resolve) => {
      dismiss = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    await page.route(
      orderedCommitPath,
      async (route) => {
        markStarted();
        await dismissed;
        const response = await route.fetch({ maxRetries: 0 });
        await expect(response).toBeOK();
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const response = page.waitForResponse((result) =>
      result.url().endsWith('/tracks/import-guarded'),
    );
    try {
      await submitImport();
      await started;
      await page.getByRole('button', { name: 'Close music' }).click();
      await expect(input).toHaveCount(0);
    } finally {
      dismiss();
    }
    expect((await response).ok()).toBe(true);
    const classId = new URL(page.url()).pathname.split('/').at(-1);
    const account = await page.request.get('/api/v1/auth/me');
    await expect(account).toBeOK();
    const { id: userId } = (await account.json()) as { id: string };
    await page.waitForFunction(
      (key) => {
        const receipt = sessionStorage.getItem(key);
        return receipt && JSON.parse(receipt).completed === true;
      },
      `ritmo-url-import:${encodeURIComponent(userId)}:${classId}:${playlistUrl}`,
    );
  }

  async function reopenAndSubmit() {
    await page.getByRole('button', { name: 'Add a playlist', exact: true }).click();
    await input.fill(playlistUrl);
    await submit.click();
  }

  await input.fill(playlistUrl);
  await commitWhileClosing(() => submit.click());
  expect(await classTracks(page)).toHaveLength(1);
  await expect(
    page.getByRole('button', { name: /^Reorder Wake Me Up, position 1 of/, includeHidden: true }),
  ).toHaveCount(1);
  await page.unroute('**/api/v1/classes/*/import-playlist');
  await mockPreview(page, [firstSong, secondSong], previewRequests);

  await reopenAndSubmit();
  await expect(
    picker.getByRole('checkbox', { name: /Wake Me Up, already in class/ }),
  ).not.toBeChecked();
  await expect(picker.getByRole('checkbox', { name: /Clarity$/ })).toBeChecked();
  await commitWhileClosing(() => picker.getByRole('button', { name: 'Import 1 song' }).click());
  const afterSecond = await classTracks(page);
  expect(afterSecond).toHaveLength(2);

  await reopenAndSubmit();
  await expect(
    picker.getByRole('checkbox', { name: /Wake Me Up, already in class/ }),
  ).not.toBeChecked();
  await expect(
    picker.getByRole('checkbox', { name: /Clarity, already in class/ }),
  ).not.toBeChecked();
  const remove = await page.request.delete(`/api/v1/class-tracks/${afterSecond[1]!.id}`);
  await expect(remove).toBeOK();
  const remaining = await classTracks(page);
  expect(remaining.map((track) => track.id)).toEqual([afterSecond[0]?.id]);
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await submit.click();
  await expect(
    picker.getByRole('checkbox', { name: /Wake Me Up, already in class/ }),
  ).not.toBeChecked();
  await expect(picker.getByRole('checkbox', { name: /Clarity$/ })).toBeChecked();
  expect(await classTracks(page)).toEqual(remaining);
  await page.screenshot({
    path: `.state/shots/${testInfo.project.name}-playlist-url-current-membership.png`,
    fullPage: true,
  });
});

test('refreshes Builder after a partial retry replaces a removed placement', async ({
  page,
}, testInfo) => {
  await openClassPlaylistImport(
    page,
    `e2e+${testInfo.project.name}-url-retry-replacement@example.test`,
  );
  await mockPreview(page, [firstSong, secondSong, unavailableSong], []);
  let retry = false;
  const resolved: string[] = [];
  await page.route(trackImportPath, async (route) => {
    const { providerTrackId } = route.request().postDataJSON();
    resolved.push(providerTrackId);
    if (
      providerTrackId === unavailableSong.providerTrackId ||
      (!retry && providerTrackId === secondSong.providerTrackId)
    ) {
      await route.fulfill({
        status: 429,
        json: { error: { code: 'RATE_LIMITED', message: 'Too many requests.' } },
      });
    } else {
      await route.continue();
    }
  });

  const input = page.getByLabel('Playlist URL');
  const submit = page.getByRole('button', { name: 'Import', exact: true });
  const previousRow = page.getByRole('button', {
    name: /^Reorder Wake Me Up, position 1 of/,
    includeHidden: true,
  });
  const replacementRow = page.getByRole('button', {
    name: /^Reorder Clarity, position 1 of/,
    includeHidden: true,
  });
  await input.fill(playlistUrl);
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Couldn’t import 2 of 3 songs');
  await expect(previousRow).toHaveCount(1);

  const initial = await classTracks(page);
  expect(initial).toHaveLength(1);
  const removal = await page.request.delete(`/api/v1/class-tracks/${initial[0]!.id}`);
  await expect(removal).toBeOK();
  expect(await classTracks(page)).toEqual([]);

  retry = true;
  const requestsBeforeRetry = resolved.length;
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Couldn’t import 1 of 2 songs');
  expect(resolved.slice(requestsBeforeRetry).sort()).toEqual([
    secondSong.providerTrackId,
    unavailableSong.providerTrackId,
  ]);
  await expect(replacementRow).toHaveCount(1);
  await expect(previousRow).toHaveCount(0);
  const saved = await classTracks(page);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.id).not.toBe(initial[0]?.id);
});

for (const acknowledgement of [
  'received',
  'lost',
  'lost-before-commit',
  'lost-restored-write',
] as const) {
  test(`refreshes the reopened class after a URL placement with acknowledgement ${acknowledgement}`, async ({
    page,
  }, testInfo) => {
    await openClassPlaylistImport(
      page,
      `e2e+${testInfo.project.name}-url-reopen-${acknowledgement}@example.test`,
    );
    await mockPreview(page, [firstSong], []);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const restored = acknowledgement === 'lost-restored-write';
    const lostBeforeCommit = restored || acknowledgement === 'lost-before-commit';
    const detachedAttempt = restored ? 2 : 1;
    const requests: (string | null)[] = [];
    await page.route(orderedCommitPath, async (route) => {
      requests.push(route.request().postData());
      if (restored && requests.length === 1) {
        await route.abort('failed');
        return;
      }
      if (requests.length > detachedAttempt) {
        if (lostBeforeCommit) {
          // The client lost the response before the original write reached D1.
          // Let that exact original write commit while its replay is in flight.
          expect(await classTracks(page)).toEqual([]);
          const original = await page.request.post(route.request().url(), {
            data: JSON.parse(requests[0]!),
          });
          await expect(original).toBeOK();
        }
        await route.continue();
        return;
      }
      markStarted();
      await held;
      if (lostBeforeCommit) {
        await route.abort('failed');
        return;
      }
      const response = await route.fetch({ maxRetries: 0 });
      await expect(response).toBeOK();
      if (acknowledgement === 'lost') await route.abort('failed');
      else await route.fulfill({ response });
    });
    const row = page.getByRole('button', {
      name: /^Reorder Wake Me Up, position 1 of/,
      includeHidden: true,
    });
    const input = page.getByLabel('Playlist URL');

    try {
      await input.fill(playlistUrl);
      const submit = page.getByRole('button', { name: 'Import', exact: true });
      await submit.click();
      if (restored) {
        await expect(page.getByRole('alert')).toContainText('Check your connection');
        await submit.click();
      }
      await started;
      await page.getByRole('button', { name: 'Back to Classes' }).click();
      await expect(input).toHaveCount(0);
      await page
        .getByRole('button', { name: new RegExp(title) })
        .first()
        .click();
      await expect(page.getByRole('button', { name: 'Music search' })).toBeVisible();
      await expect(row).toHaveCount(0);
      expect(await classTracks(page)).toEqual([]);
    } finally {
      release();
    }

    await expect(row).toHaveCount(1);
    const saved = await classTracks(page);
    expect(saved).toHaveLength(1);
    if (acknowledgement !== 'received') {
      expect(requests).toEqual(Array(detachedAttempt + 1).fill(requests[0]));
      await page.getByRole('button', { name: 'Add a playlist', exact: true }).click();
      await input.fill(playlistUrl);
      await page.getByRole('button', { name: 'Import', exact: true }).click();
      const chooser = page.getByRole('dialog', { name: 'Choose songs' });
      await expect(chooser.getByRole('checkbox').first()).not.toBeChecked();
      expect(requests).toHaveLength(detachedAttempt + 1);
      expect(await classTracks(page)).toEqual(saved);
    }
  });
}

test('reloads Builder on Back when Music interrupts a dismissed import refresh', async ({
  page,
}, testInfo) => {
  await openClassPlaylistImport(
    page,
    `e2e+${testInfo.project.name}-url-music-history@example.test`,
  );
  await mockPreview(page, [firstSong], []);
  let markWriteStarted!: () => void;
  const writeStarted = new Promise<void>((resolve) => {
    markWriteStarted = resolve;
  });
  let releaseWrite!: () => void;
  const writeHeld = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  await page.route(
    orderedCommitPath,
    async (route) => {
      markWriteStarted();
      await writeHeld;
      await route.continue();
    },
    { times: 1 },
  );

  const input = page.getByLabel('Playlist URL');
  const row = page.getByRole('button', {
    name: /^Reorder Wake Me Up, position 1 of/,
    includeHidden: true,
  });
  let releaseRead!: () => void;
  const readHeld = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  try {
    await input.fill(playlistUrl);
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await writeStarted;
    await page.getByRole('button', { name: 'Close music' }).click();
    await expect(input).toHaveCount(0);
    let markReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      markReadStarted = resolve;
    });
    await page.route(
      runPayloadPath,
      async (route) => {
        markReadStarted();
        await readHeld;
        await route.continue();
      },
      { times: 1 },
    );

    releaseWrite();
    await readStarted;
    await expect(row).toHaveCount(0);
    expect(await classTracks(page)).toHaveLength(1);
    await page.getByRole('navigation').getByRole('button', { name: 'Music', exact: true }).click();
    await expect(page).toHaveURL(/\/music$/);
    await page.goBack();
    await expect(row).toHaveCount(1);
  } finally {
    releaseWrite();
    releaseRead();
  }
});

test('opens the cold Builder music picker when the session storage getter throws', async ({
  page,
}, testInfo) => {
  await openEmptyClass(page, `e2e+${testInfo.project.name}-url-blocked-storage@example.test`);
  await page.evaluate(() => {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('Blocked by browser policy', 'SecurityError');
      },
    });
  });
  const pickerChunk = page.waitForRequest('**/assets/TrackSearch-*.js');
  await page.getByRole('button', { name: 'Music search' }).click();
  await pickerChunk;
  await expect(page.getByRole('button', { name: 'SoundCloud', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Import Playlist URL' }).click();
  await expect(page.getByLabel('Playlist URL')).toBeVisible();
});

test('keyboard opening a playlist from the header scrolls the focused picker into view', async ({
  page,
}, testInfo) => {
  await openClassPlaylistImport(page, `e2e+${testInfo.project.name}-url-focus@example.test`);
  await mockPreview(
    page,
    Array.from({ length: 12 }, () => firstSong),
    [],
  );
  await page.getByLabel('Playlist URL').fill(playlistUrl);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByLabel('Playlist URL')).toHaveValue('');
  await page.reload();
  const header = page.getByRole('button', { name: 'Add a playlist', exact: true });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    '**/assets/TrackSearch-*.js',
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  await header.focus();
  await header.press('Enter');
  const loading = page.getByRole('status').filter({ hasText: 'Loading music search' });
  try {
    await expect(loading).toBeAttached();
    expect(
      await loading.evaluate((element) => element.getBoundingClientRect().top),
    ).toBeGreaterThan(page.viewportSize()!.height);
    // The chunk may arrive after the instructor has already tabbed elsewhere.
    await header.press('Tab');
    const next = page.locator(':focus');
    const active = await next.elementHandle();
    release();
    await expect(loading).toHaveCount(0);
    expect(await active?.evaluate((element) => document.activeElement === element)).toBe(true);
  } finally {
    release();
  }
  await page.getByRole('button', { name: 'Close music' }).click();
  await header.focus();
  await header.press('Enter');
  const provider = page.getByRole('button', { name: 'SoundCloud', exact: true });
  await expect(provider).toBeFocused();
  await expect(provider).toBeInViewport({ ratio: 1 });
});

test('concurrent short URLs for the same song require selection after the guarded write conflicts', async ({
  page,
}, testInfo) => {
  await openClassPlaylistImport(page, `e2e+${testInfo.project.name}-url-race@example.test`);
  await mockPreview(page, [firstSong], []);
  const input = page.getByLabel('Playlist URL');
  const submit = page.getByRole('button', { name: 'Import', exact: true });
  let firstArrived!: () => void;
  const firstHeld = new Promise<void>((resolve) => {
    firstArrived = resolve;
  });
  let releaseFirst!: () => void;
  const secondArrived = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let firstSaved!: () => void;
  const firstDone = new Promise<void>((resolve) => {
    firstSaved = resolve;
  });
  const responses: number[] = [];
  let requests = 0;
  await page.route(orderedCommitPath, async (route) => {
    const first = ++requests === 1;
    if (first) {
      firstArrived();
      await secondArrived;
    } else {
      releaseFirst();
      await firstDone;
    }
    const response = await route.fetch({ maxRetries: 0 });
    responses.push(response.status());
    await route.fulfill({ response });
    if (first) firstSaved();
  });
  try {
    await input.fill(playlistUrl);
    await submit.click();
    await firstHeld;
    await page.getByRole('button', { name: 'Close music' }).click();
    await page.getByRole('button', { name: 'Music search' }).click();
    await page.getByRole('button', { name: 'Import Playlist URL' }).click();
    await input.fill(playlistUrl + '-other');
    await submit.click();
    const picker = page.getByRole('dialog', { name: 'Choose songs' });
    await expect(picker.getByRole('checkbox', { name: /already in class/ })).not.toBeChecked();
    expect(responses[0]).toBeGreaterThanOrEqual(200);
    expect(responses[0]).toBeLessThan(300);
    expect(responses[1]).toBe(409);
    expect(await classTracks(page)).toHaveLength(1);
  } finally {
    releaseFirst();
    firstSaved();
  }
});
