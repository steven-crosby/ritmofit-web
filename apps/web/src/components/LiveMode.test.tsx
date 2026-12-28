import { getSpotifyPlayback } from '../lib/spotify-playback.js';
// @vitest-environment jsdom
import { StrictMode } from 'react';
import liveModeSource from './LiveMode.tsx?raw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MusicConnectionView, RunPayload, RunPayloadTrackEntry } from '@ritmofit/shared';
import {
  connectAppleMusic,
  disconnectProvider,
  getAppleMusicConfig,
  listConnections,
} from '../lib/api.js';
import { prepareAppleMusic } from '../lib/musickit.js';
import {
  appleMusicAuthorizationLostMessage,
  appleMusicPlayRejectedMessage,
} from '../lib/playback/apple-music-adapter.js';
import { soundcloudAdapterFactory } from '../lib/playback/soundcloud-adapter.js';
import type { AdapterEvents, PlaybackAdapter } from '../lib/playback/types.js';
import { PLAYBACK_TIMING_KEY, resetPlaybackTimingForTests } from '../lib/playback/start-timing.js';
import { classReadiness } from '../lib/readiness.js';
import {
  choreographyQueueAt,
  followingTrackEvents,
  eventCount,
  LiveMode,
  lastAtOrBefore,
  liveSectionAt,
  nextSongTitle,
  TEACHING_PHONE_WIDTH_PX,
  teachingCountdownContentPx,
  teachingHoldAt,
  teachingUpcomingColumnPx,
  upcomingTeachingCues,
  trackIndexAt,
  type TimelineEvent,
} from './LiveMode.js';

vi.mock('../lib/api.js', () => ({
  listConnections: vi.fn(),
  connectProvider: vi.fn(),
  disconnectProvider: vi.fn(),
  getAppleMusicConfig: vi.fn(),
  connectAppleMusic: vi.fn(),
}));
vi.mock('../lib/musickit.js', () => ({
  prepareAppleMusic: vi.fn(),
}));
vi.mock('../lib/spotify-playback.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/spotify-playback.js')>()),
  getSpotifyPlayback: vi.fn(),
}));
vi.mock('../lib/playback/soundcloud-adapter.js', () => ({
  soundcloudAdapterFactory: vi.fn(),
}));

afterEach(cleanup);

const activeTrack = {
  classTrackId: '00000000-0000-4000-8000-000000000001',
  position: 0,
  displayBpm: 124,
  displayRpm: null,
  holdCount: null,
  intensity: 'hard',
  startOffsetMs: 0,
  clipStartMs: 0,
  beatAnchorMs: 0,
  notes: null,
  track: {
    id: '00000000-0000-4000-8000-000000000002',
    title: 'Active Track',
    artist: 'Instructor',
    durationMs: 180000,
    baseDurationMs: 180000,
    albumArtUrl: null,
  },
  providerRefs: [
    {
      provider: 'spotify',
      providerTrackId: 'spotify-id',
      providerUri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    },
    {
      provider: 'apple_music',
      providerTrackId: 'apple-id',
      providerUri: 'https://music.apple.com/us/song/active-track/123',
    },
    {
      provider: 'soundcloud',
      providerTrackId: 'soundcloud-id',
      providerUri: 'javascript:alert(1)',
    },
  ],
  cues: [],
  moves: [],
} satisfies RunPayloadTrackEntry;

const payload = {
  schemaVersion: 1,
  class: {
    id: '00000000-0000-4000-8000-000000000003',
    title: 'Handoff Ride',
    template: 'cycle',
    targetDurationMs: null,
    timelineMode: 'sequential',
    totalDurationMs: 180000,
  },
  tracks: [activeTrack],
  sections: [],
} satisfies RunPayload;

const soundcloudConnection: MusicConnectionView = {
  id: '00000000-0000-4000-8000-00000000000c',
  userId: 'user-1',
  provider: 'soundcloud',
  providerUserId: null,
  scope: null,
  expiresAt: null,
  createdAt: 1,
  updatedAt: 1,
};

const appleMusicConnection: MusicConnectionView = {
  ...soundcloudConnection,
  id: '00000000-0000-4000-8000-00000000000d',
  provider: 'apple_music',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A playback adapter whose prepare resolves immediately (widget stubbed out). */
function workingAdapter(): PlaybackAdapter {
  let positionMs = 0;
  return {
    provider: 'soundcloud',
    prepare: (entry, window) => {
      positionMs = window.startMs;
      return Promise.resolve({ provider: 'soundcloud' as const, classTrackId: entry.classTrackId });
    },
    getTransport: async () => ({ positionMs: ++positionMs, state: 'playing' }),
    play: () => Promise.resolve(),
    pause: () => Promise.resolve(),
    seek: async (ms) => {
      positionMs = ms;
    },
    stop: () => Promise.resolve(),
    destroy: () => {},
  };
}

beforeEach(() => {
  vi.mocked(listConnections).mockReset().mockResolvedValue([]);
  vi.mocked(getAppleMusicConfig)
    .mockReset()
    .mockResolvedValue({ developerToken: 'developer-token', storefront: null });
  vi.mocked(prepareAppleMusic)
    .mockReset()
    .mockResolvedValue({
      isAuthorized: true,
      unauthorize: vi.fn(async () => {}),
      authorize: vi.fn().mockResolvedValue('music-user-token'),
    } as unknown as Awaited<ReturnType<typeof prepareAppleMusic>>);
  vi.mocked(connectAppleMusic).mockReset().mockResolvedValue(undefined);
  vi.mocked(disconnectProvider).mockReset().mockResolvedValue(undefined);
  vi.mocked(soundcloudAdapterFactory)
    .mockReset()
    .mockImplementation(() => workingAdapter());
});

/**
 * Render Live Mode and pass the preflight gate into the prompter without
 * music — the path every pre-playback behavior lives behind now.
 */
async function renderLive(p: RunPayload = payload) {
  render(<LiveMode payload={p} onExit={() => {}} />);
  if (p.tracks.length > 0) {
    // Wait for connections to land so the async state update stays inside RTL.
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Run without music' }));
  }
}

describe('LiveMode keys (RF-232)', () => {
  const second = {
    ...activeTrack,
    classTrackId: '00000000-0000-4000-8000-0000000000b2',
    position: 1,
    startOffsetMs: 180000,
    track: { ...activeTrack.track, title: 'Second Track' },
  };
  const two: RunPayload = {
    ...payload,
    class: { ...payload.class, totalDurationMs: 360000 },
    tracks: [activeTrack, second],
  };
  /** Press a key where focus is. False means Live, or the focused control, handled it. */
  const press = (key: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
  const status = (text: RegExp) => screen.getAllByText(text).length > 0;
  const seekStrip = () => screen.getByRole('slider');

  async function live(onExit = vi.fn()) {
    render(<LiveMode payload={two} onExit={onExit} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Run without music' }));
    (document.activeElement as HTMLElement).blur();
    return onExit;
  }

  it('plays and pauses with Space, and changes track with the arrows', async () => {
    await live();
    expect(press(' ')).toBe(false);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    press(' ');
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();

    expect(status(/Track 1 of 2/)).toBe(true);
    press('ArrowLeft');
    expect(status(/Track 1 of 2/)).toBe(true);
    press('ArrowRight');
    expect(status(/Track 2 of 2/)).toBe(true);
    press('ArrowRight');
    expect(status(/Track 2 of 2/)).toBe(true);
    press('ArrowLeft');
    expect(status(/Track 1 of 2/)).toBe(true);
  });

  it('exits at once with Esc, before and during the class', async () => {
    const early = vi.fn();
    render(<LiveMode payload={two} onExit={early} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    press(' ');
    press('ArrowRight');
    expect(early).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Run without music' })).toBeTruthy();
    press('Escape');
    expect(early).toHaveBeenCalledTimes(1);
    cleanup();
    press('Escape');
    expect(early).toHaveBeenCalledTimes(1);

    const onExit = await live();
    press(' ');
    press('Escape');
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('ignores held keys and browser shortcuts', async () => {
    const onExit = await live();
    // Repeats are taken, so a held Space can't scroll the cue away, but they do nothing.
    expect(press(' ', { repeat: true })).toBe(false);
    expect(press('ArrowRight', { repeat: true })).toBe(false);
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'])
      for (const key of [' ', 'ArrowRight', 'Escape'])
        expect(press(key, { [modifier]: true })).toBe(true);
    for (const key of ['n', 'r', '1', '2']) expect(press(key, { metaKey: true })).toBe(true);
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    expect(status(/Track 1 of 2/)).toBe(true);
    expect(onExit).not.toHaveBeenCalled();
  });

  it.each(['input', 'textarea', 'select', 'div'])(
    'leaves every key alone while typing in a field: %s',
    async (tag: string) => {
      const onExit = await live();
      const field = document.createElement(tag);
      if (tag === 'div') {
        field.setAttribute('contenteditable', 'true');
        field.tabIndex = 0;
      }
      document.body.append(field);
      field.focus();
      expect(document.activeElement).toBe(field);
      for (const key of [' ', 'ArrowLeft', 'ArrowRight', 'Escape']) expect(press(key)).toBe(true);
      expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
      expect(status(/Track 1 of 2/)).toBe(true);
      expect(onExit).not.toHaveBeenCalled();
      field.remove();
    },
  );

  it('keeps the arrows on a focused seek strip, where Space still plays', async () => {
    await live();
    seekStrip().focus();
    press('ArrowRight');
    expect(seekStrip().getAttribute('aria-valuenow')).toBe('5000');
    expect(status(/Track 1 of 2/)).toBe(true);
    press('ArrowLeft');
    expect(seekStrip().getAttribute('aria-valuenow')).toBe('0');
    press(' ');
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  });

  it.each([' ', 'Enter'])(
    'keeps the arrows and %j on a focused view toggle',
    async (select: string) => {
      await live();
      const cue = screen.getByRole('tab', { name: 'Cue-by-Cue' });
      const list = screen.getByRole('tab', { name: 'Full List' });
      cue.focus();
      press('ArrowRight');
      expect(document.activeElement).toBe(list);
      expect(status(/Track 1 of 2/)).toBe(true);
      press(select);
      expect(list.getAttribute('aria-selected')).toBe('true');
      expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    },
  );

  it('leaves Space to a focused button, while the arrows and Esc still work', async () => {
    const onExit = await live();
    screen.getByRole('button', { name: 'Reset' }).focus();
    // Not handled here, so the browser presses the button itself.
    expect(press(' ')).toBe(true);
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    press('ArrowRight');
    expect(status(/Track 2 of 2/)).toBe(true);
    press('Escape');
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('gives Esc to an open dialog, and nothing behind it reacts', async () => {
    const onExit = vi.fn();
    render(
      <LiveMode payload={two} onExit={onExit} connectionResult={{ error: 'access_denied' }} />,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Music connections' });
    // Even when focus has fallen out of the dialog.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onExit).not.toHaveBeenCalled();
    within(dialog).getByRole('button', { name: 'Close connections dialog' }).focus();
    press('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onExit).not.toHaveBeenCalled();
    press('Escape');
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

describe('LiveMode preflight', () => {
  it('shows a returned connection failure at preflight without starting playback', async () => {
    const dismissed = vi.fn();
    render(
      <LiveMode
        payload={payload}
        onExit={() => {}}
        connectionResult={{ error: 'access_denied' }}
        onConnectionResultDismissed={dismissed}
      />,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Music connections' });
    expect(await within(dialog).findByText('Connection failed: access denied.')).toBeTruthy();
    expect(soundcloudAdapterFactory).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close connections dialog' }));
    expect(dismissed).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Run without music' })).toBeTruthy();
  });
  it('lists per-track verdicts and blocks hands-free start when a track cannot play', async () => {
    // Apple Music needs an authorized user; with no connection this track can't
    // play (unlike SoundCloud, whose public Widget needs no connection).
    const appleOnly = {
      ...activeTrack,
      providerRefs: [
        {
          provider: 'apple_music',
          providerTrackId: 'apple-id',
          providerUri: 'https://music.apple.com/us/song/active-track/123',
        },
      ],
    } satisfies RunPayloadTrackEntry;
    render(<LiveMode payload={{ ...payload, tracks: [appleOnly] }} onExit={() => {}} />);
    const list = await screen.findByRole('list', { name: 'Track playback check' });
    expect(within(list).getByText('Active Track')).toBeTruthy();
    // No Apple Music connection → nothing can play it.
    expect(within(list).getByText('Apple Music is not connected')).toBeTruthy();
    expect(screen.getByText('Blocked')).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: '1 track needs a fix before starting with music.' }),
    ).toBeTruthy();
    expect(screen.getByText('1 track checked · 0 passed · 1 needs attention')).toBeTruthy();
    expect(screen.getByText('1 track needs a fix before starting with music.')).toBeTruthy();
    expect(
      screen.getByText(
        'Run without music keeps your cues and timer. Music can be fixed before the run or left off deliberately.',
      ),
    ).toBeTruthy();
    const exceptionRow = within(list).getByText('Active Track').closest('li');
    expect(exceptionRow?.className).toContain('py-1');
    expect(exceptionRow?.className).not.toContain('shadow-card');
    const start = screen.getByRole('button', { name: 'Start class' });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(start.className).toContain('disabled:opacity-40');
    expect(start.className).toContain('disabled:pointer-events-none');
    expect(start.className).not.toContain('text-text-tertiary');
    // The prompter path stays available.
    expect(screen.getByRole('button', { name: 'Run without music' })).toBeTruthy();
  });

  it('starts a SoundCloud track with no connection (public Widget needs no auth)', async () => {
    // The exact production bug: an all-SoundCloud class with no live connection
    // used to read as unplayable. The Widget needs no token, so it must play.
    const soundcloudOnly = {
      ...activeTrack,
      providerRefs: [
        { provider: 'soundcloud', providerTrackId: 'soundcloud-id', providerUri: null },
      ],
    } satisfies RunPayloadTrackEntry;
    render(<LiveMode payload={{ ...payload, tracks: [soundcloudOnly] }} onExit={() => {}} />);
    const list = await screen.findByRole('list', { name: 'Track playback check' });
    expect(within(list).getByText('Selected: SoundCloud')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '1 of 1 track ready' })).toBeTruthy();
    expect(
      screen.getByText(
        'Provider links and durations checked for 1 track. Playback availability and audible output are unverified.',
      ),
    ).toBeTruthy();
    const passingRow = within(list).getByText('Active Track').closest('li');
    expect(passingRow?.className).toContain('py-3');
    expect(passingRow?.className).not.toContain('shadow-card');
    const start = screen.getByRole('button', { name: 'Start class' });
    expect((start as HTMLButtonElement).disabled).toBe(false);
  });

  it('passes preflight with a connected provider and starts hands-free playback', async () => {
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    render(<LiveMode payload={payload} onExit={() => {}} />);
    const list = await screen.findByRole('list', { name: 'Track playback check' });
    expect(within(list).getByText('Selected: SoundCloud')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    // Start = begin the class: the clock runs (Pause offered) and the player
    // rail names the provider once playback is live.
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(await screen.findByText('SoundCloud')).toBeTruthy();
  });

  it('skips the preflight screen entirely for an empty class', () => {
    const empty = { ...payload, tracks: [] } satisfies RunPayload;
    render(<LiveMode payload={empty} onExit={() => {}} />);
    expect(screen.getByText('This class has no tracks yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start class' })).toBeNull();
  });

  it('states prompter-only mode explicitly in the player rail', async () => {
    await renderLive();
    expect(screen.getByText('Music off')).toBeTruthy();
  });

  it('still surfaces a connections failure when the rejection carries no message', async () => {
    vi.mocked(listConnections).mockRejectedValueOnce(new Error(''));
    render(<LiveMode payload={payload} onExit={() => {}} />);
    expect(
      await screen.findByText('Could not check your provider connections: the request failed.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Run without music' })).toBeTruthy();
  });

  it('surfaces a connections failure with a retry, keeping the prompter available', async () => {
    vi.mocked(listConnections)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([soundcloudConnection]);
    render(<LiveMode payload={payload} onExit={() => {}} />);
    expect(
      await screen.findByText(/Could not check your provider connections: network down/),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Retry the connection check' })).toBeTruthy();
    expect(screen.getByText('Runnable with warnings')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Run without music' })).toBeTruthy();

    expect(screen.getByText(/has not marked any provider disconnected/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry check' }));
    const list = await screen.findByRole('list', { name: 'Track playback check' });
    expect(within(list).getByText('Selected: SoundCloud')).toBeTruthy();
  });

  it('opens connection recovery in place and refreshes preflight after Apple Music connects', async () => {
    const appleOnly = {
      ...activeTrack,
      providerRefs: [
        {
          provider: 'apple_music',
          providerTrackId: 'apple-id',
          providerUri: 'https://music.apple.com/us/song/active-track/123',
        },
      ],
    } satisfies RunPayloadTrackEntry;
    vi.mocked(listConnections)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([appleMusicConnection])
      .mockResolvedValueOnce([appleMusicConnection]);

    render(<LiveMode payload={{ ...payload, tracks: [appleOnly] }} onExit={() => {}} />);
    expect(await screen.findByText('Apple Music is not connected')).toBeTruthy();
    expect(
      screen.getByText(/Spotify and SoundCloud authorization open a provider page/),
    ).toBeTruthy();

    const manage = screen.getByRole('button', { name: 'Manage connections' });
    manage.focus();
    fireEvent.click(manage);
    const dialog = await screen.findByRole('dialog', { name: 'Music connections' });
    const appleRow = within(dialog).getByText('Apple Music').closest('li');
    expect(appleRow).not.toBeNull();
    fireEvent.click(within(appleRow!).getByRole('button', { name: 'Connect Apple Music' }));
    fireEvent.click(
      await within(appleRow!).findByRole('button', { name: 'Authorize Apple Music' }),
    );

    expect(await screen.findByText('Selected: Apple Music')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check Apple Music authorization' }));
    await screen.findByText(
      'Apple Music authorized in this browser. Playback availability is still unverified.',
    );
    expect(
      (screen.getByRole('button', { name: 'Start class' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(listConnections).toHaveBeenCalledTimes(4);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close connections dialog' }));
    expect(screen.queryByRole('dialog', { name: 'Music connections' })).toBeNull();
    // The group that offered the fix is gone, so focus lands on the standing button (RF-136).
    expect(manage.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Manage connections' }));
  });

  it('fails closed while refreshing after an in-dialog disconnect', async () => {
    const appleOnly = {
      ...activeTrack,
      providerRefs: [
        {
          provider: 'apple_music',
          providerTrackId: 'apple-id',
          providerUri: 'https://music.apple.com/us/song/active-track/123',
        },
      ],
    } satisfies RunPayloadTrackEntry;
    const parentDisconnectRefresh = deferred<MusicConnectionView[]>();
    vi.mocked(listConnections)
      .mockResolvedValueOnce([]) // Live entry
      .mockResolvedValueOnce([]) // first dialog open
      .mockResolvedValueOnce([appleMusicConnection]) // dialog refresh after connect
      .mockResolvedValueOnce([appleMusicConnection]) // Live refresh after connect
      .mockResolvedValueOnce([appleMusicConnection]) // second dialog open
      .mockResolvedValueOnce([]) // dialog refresh after disconnect
      .mockReturnValueOnce(parentDisconnectRefresh.promise); // Live refresh after disconnect
    vi.mocked(disconnectProvider).mockResolvedValue(undefined);

    render(<LiveMode payload={{ ...payload, tracks: [appleOnly] }} onExit={() => {}} />);
    expect(await screen.findByText('Apple Music is not connected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Manage connections' }));
    let dialog = await screen.findByRole('dialog', { name: 'Music connections' });
    let appleRow = within(dialog).getByText('Apple Music').closest('li');
    fireEvent.click(within(appleRow!).getByRole('button', { name: 'Connect Apple Music' }));
    fireEvent.click(
      await within(appleRow!).findByRole('button', { name: 'Authorize Apple Music' }),
    );
    expect(await screen.findByText('Selected: Apple Music')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close connections dialog' }));

    // Connecting removed the blocked group; the standing button replaces its action (RF-136).
    const manage = screen.getByRole('button', { name: 'Manage connections' });
    manage.focus();
    fireEvent.click(manage);
    dialog = await screen.findByRole('dialog', { name: 'Music connections' });
    appleRow = within(dialog).getByText('Apple Music').closest('li');
    fireEvent.click(within(appleRow!).getByRole('button', { name: 'Disconnect Apple Music' }));
    fireEvent.click(
      within(appleRow!).getByRole('button', { name: 'Confirm disconnect Apple Music' }),
    );
    await waitFor(() => expect(disconnectProvider).toHaveBeenCalledWith('apple_music'));
    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(7));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close connections dialog' }));
    expect(await screen.findByText('Checking provider connections…')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Start class' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Run without music' })).toBeTruthy();
    expect(document.activeElement).toBe(manage);

    parentDisconnectRefresh.resolve([]);
    expect(await screen.findByText('Apple Music is not connected')).toBeTruthy();
  });

  it('ignores a late success from an invalidated connection request', async () => {
    const stale = deferred<MusicConnectionView[]>();
    const current = deferred<MusicConnectionView[]>();
    vi.mocked(listConnections)
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(current.promise);

    render(
      <StrictMode>
        <LiveMode payload={payload} onExit={() => {}} />
      </StrictMode>,
    );
    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
    current.resolve([]);
    expect(await screen.findByRole('list', { name: 'Track playback check' })).toBeTruthy();

    stale.resolve([appleMusicConnection]);
    await waitFor(() => expect(screen.queryByText('Selected: Apple Music')).toBeNull());
  });

  it('ignores a late failure from an invalidated connection request', async () => {
    const stale = deferred<MusicConnectionView[]>();
    const current = deferred<MusicConnectionView[]>();
    vi.mocked(listConnections)
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(current.promise);

    render(
      <StrictMode>
        <LiveMode payload={payload} onExit={() => {}} />
      </StrictMode>,
    );
    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
    current.resolve([]);
    expect(await screen.findByRole('list', { name: 'Track playback check' })).toBeTruthy();

    stale.reject(new Error('stale failure'));
    await waitFor(() => expect(screen.queryByText(/stale failure/)).toBeNull());
  });

  it('retains music management alongside builder-only preflight failures', async () => {
    const noProvider = { ...activeTrack, providerRefs: [] } satisfies RunPayloadTrackEntry;
    render(<LiveMode payload={{ ...payload, tracks: [noProvider] }} onExit={() => {}} />);

    expect(await screen.findByText('No provider link')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Manage connections' })).toBeTruthy();
  });
});

describe('LiveMode focus management', () => {
  // LiveMode is a full-screen takeover (Dashboard unmounts behind it), so the control
  // that opened it — and the preflight Start/Run button — are gone on transition. Without
  // explicit placement, focus falls to <body>: a keyboard/SR instructor is stranded at
  // the top of the document exactly as the class goes hands-free. These pin the fix; the
  // real behavior is also driven live (jsdom focus is fragile).

  it('focuses the class-title heading on entry (preflight)', async () => {
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    const heading = screen.getByRole('heading', { name: 'Handoff Ride' });
    expect(document.activeElement).toBe(heading);
  });

  it('moves focus to the Play control after Run without music', async () => {
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Run without music' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Play' }));
  });

  it('moves focus to the Pause control after Start class', async () => {
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    const pause = await screen.findByRole('button', { name: 'Pause' });
    expect(document.activeElement).toBe(pause);
  });

  it('focuses the transport for an empty class that skips preflight straight to live', () => {
    // phase starts 'live' when tracks.length === 0; the heading-on-mount effect is gated
    // on the preflight phase, so it never races the transport-focus effect here.
    render(<LiveMode payload={{ ...payload, tracks: [] }} onExit={() => {}} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Play' }));
  });

  it('reveals teaching on entry and recovery on a new failure without stealing focus on updates', async () => {
    const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    const revealed: HTMLElement[] = [];
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: function (this: HTMLElement) {
        revealed.push(this);
      },
    });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    let fail: NonNullable<AdapterEvents['onError']> = () => {};
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation((events: AdapterEvents) => {
      fail = (error) => events.onError?.(error);
      return workingAdapter();
    });
    try {
      render(<LiveMode payload={payload} onExit={() => {}} />);
      await screen.findByRole('list', { name: 'Track playback check' });
      fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
      await screen.findByRole('button', { name: 'Pause' });
      const teaching = document.querySelector('[data-live-region="teaching"]');
      expect(revealed.at(-1)).toBe(teaching);
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pause' }));

      const fullList = screen.getByRole('tab', { name: 'Full List' });
      fullList.focus();
      fireEvent.click(fullList);
      expect(revealed.at(-1)).toBe(teaching);
      expect(document.activeElement).toBe(fullList);
      const cueView = screen.getByRole('tab', { name: 'Cue-by-Cue' });
      cueView.focus();
      fireEvent.click(cueView);
      expect(revealed.at(-1)).toBe(teaching);
      expect(document.activeElement).toBe(cueView);
      fullList.focus();
      fireEvent.click(fullList);
      fireEvent.click(screen.getByRole('button', { name: 'More controls' }));
      const revealsInFullList = revealed.length;
      act(() => fail({ message: 'Lost playback during teaching' }));
      const recovery = await screen.findByRole('alert', { name: 'Playback recovery' });
      // Full List pins the panel under the header instead of scrolling to it (RF-211).
      expect(revealed).toHaveLength(revealsInFullList);
      expect(recovery.className).toContain('sticky');
      expect(document.activeElement).toBe(recovery);
      expect(
        screen.getByRole('button', { name: 'More controls' }).getAttribute('aria-expanded'),
      ).toBe('false');
      const manage = within(recovery).getByRole('button', { name: 'Manage music connection' });
      manage.focus();
      const revealCount = revealed.length;
      act(() => fail({ message: 'A second provider status update' }));
      expect(document.activeElement).toBe(manage);
      expect(revealed).toHaveLength(revealCount);

      fireEvent.click(within(recovery).getByRole('button', { name: 'Continue without music' }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(revealed).toHaveLength(revealCount); // the list stays where it was
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pause' }));
    } finally {
      focus.mockRestore();
      if (originalScroll) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      }
    }
  });

  it('moves view-tab focus with arrows and selects on Enter or Space', async () => {
    await renderLive();
    const cue = screen.getByRole('tab', { name: 'Cue-by-Cue' });
    const list = screen.getByRole('tab', { name: 'Full List' });
    expect(cue.getAttribute('aria-selected')).toBe('true');
    expect(cue.tabIndex).toBe(0);
    expect(list.getAttribute('aria-selected')).toBe('false');
    expect(list.tabIndex).toBe(-1);

    cue.focus();
    fireEvent.keyDown(cue, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(list);
    expect(cue.getAttribute('aria-selected')).toBe('true');
    expect(list.getAttribute('aria-selected')).toBe('false');

    fireEvent.keyDown(list, { key: 'Enter' });
    expect(list.getAttribute('aria-selected')).toBe('true');
    expect(list.tabIndex).toBe(0);
    expect(cue.tabIndex).toBe(-1);

    fireEvent.keyDown(list, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(cue);
    expect(list.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(cue, { key: ' ' });
    expect(cue.getAttribute('aria-selected')).toBe('true');
    expect(list.getAttribute('aria-selected')).toBe('false');

    fireEvent.keyDown(cue, { key: 'End' });
    expect(document.activeElement).toBe(list);
    expect(cue.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(list, { key: 'Home' });
    expect(document.activeElement).toBe(cue);

    fireEvent.keyDown(cue, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(list);
    expect(list.getAttribute('aria-selected')).toBe('false');

    fireEvent.keyDown(list, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cue);
    expect(cue.getAttribute('aria-selected')).toBe('true');
  });

  it('keeps secondary transport controls operable after switching to Full List', async () => {
    await renderLive();
    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));
    const more = screen.getByRole('button', { name: 'More controls' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    const less = screen.getByRole('button', { name: 'Less controls' });
    expect(less.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    expect(screen.getByText('0:00 / 3:00')).toBeTruthy();
    fireEvent.click(less);
    expect(
      screen.getByRole('button', { name: 'More controls' }).getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('focuses waiting recovery and restores the music-dialog trigger while preparation is pending', async () => {
    const pending = deferred<{ provider: 'soundcloud'; classTrackId: string }>();
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => ({
      ...workingAdapter(),
      prepare: () => pending.promise,
    }));
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    const recovery = screen.getByRole('status', { name: 'Playback recovery' });
    expect(document.activeElement).toBe(recovery);
    expect(within(recovery).getByRole('button', { name: 'Continue without music' })).toBeTruthy();
    const manage = within(recovery).getByRole('button', { name: 'Manage music connection' });
    manage.focus();
    fireEvent.click(manage);
    const dialog = await screen.findByRole('dialog', { name: 'Music connections' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close connections dialog' }));
    expect(document.activeElement).toBe(manage);
    expect(screen.getByRole('status', { name: 'Playback recovery' })).toBe(recovery);
  });

  it.each(['Full List', 'Pause start, pause preparation'])(
    'retains focus on %s when asynchronous preparation becomes ready',
    async (controlName: string) => {
      const pending = deferred<{ provider: 'soundcloud'; classTrackId: string }>();
      vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
      vi.mocked(soundcloudAdapterFactory).mockImplementation(() => ({
        ...workingAdapter(),
        prepare: () => pending.promise,
      }));
      render(<LiveMode payload={payload} onExit={() => {}} />);
      await screen.findByRole('list', { name: 'Track playback check' });
      fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
      const control = screen.getByRole(controlName === 'Full List' ? 'tab' : 'button', {
        name: controlName,
      });
      control.focus();
      if (controlName === 'Full List') fireEvent.click(control);
      await act(async () => {
        pending.resolve({ provider: 'soundcloud', classTrackId: activeTrack.classTrackId });
      });
      await screen.findByRole('button', { name: /^Pause$/ });
      expect(document.activeElement).toBe(control);
      if (controlName === 'Full List') expect(control.getAttribute('aria-selected')).toBe('true');
    },
  );

  it('keeps focus in the music dialog when playback confirms and falls back if its trigger disappears', async () => {
    const pending = deferred<{ provider: 'soundcloud'; classTrackId: string }>();
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => ({
      ...workingAdapter(),
      prepare: () => pending.promise,
    }));
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    const manage = screen.getByRole('button', { name: 'Manage music connection' });
    manage.focus();
    fireEvent.click(manage);
    const dialog = await screen.findByRole('dialog', { name: 'Music connections' });
    await act(async () => {
      pending.resolve({ provider: 'soundcloud', classTrackId: activeTrack.classTrackId });
    });
    await screen.findByRole('button', { name: /^Pause$/ });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(manage.isConnected).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close connections dialog' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Pause$/ }));
  });

  it('retains the music-dialog trigger after closing failure recovery from Full List', async () => {
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => ({
      ...workingAdapter(),
      prepare: () => Promise.reject(new Error('widget failed')),
    }));
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));
    const manage = screen.getByRole('button', { name: 'Manage music connection' });
    manage.focus();
    fireEvent.click(manage);
    const dialog = await screen.findByRole('dialog', { name: 'Music connections' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close connections dialog' }));
    expect(document.activeElement).toBe(manage);
  });
});

describe('LiveMode playback failure', () => {
  it('holds silent music in both views and advances only after explicitly continuing without music', async () => {
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => ({
      ...workingAdapter(),
      getTransport: async () => ({ positionMs: null, state: 'unknown' }),
    }));
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(screen.getByText('0:00 / 3:00')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Pause start, pause preparation' })).toBeTruthy();
      fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));
      expect(screen.getByRole('heading', { name: 'Waiting for music' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Continue without music' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
      });
      expect(screen.getByText('0:01 / 3:00')).toBeTruthy();
      expect(screen.getByText('Music off')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
  it('manual Pause during preparation prevents late playback from restarting the run', async () => {
    const pending = deferred<{ provider: 'soundcloud'; classTrackId: string }>();
    const play = vi.fn().mockResolvedValue(undefined);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => ({
      ...workingAdapter(),
      prepare: () => pending.promise,
      play,
    }));
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause start, pause preparation' }));
    await act(async () => {
      pending.resolve({ provider: 'soundcloud', classTrackId: activeTrack.classTrackId });
    });
    expect(play).not.toHaveBeenCalled();
    expect(screen.getByText('0:00 / 3:00')).toBeTruthy();
    expect(screen.getByText(/Paused · Track 1 of 1/)).toBeTruthy();
  });
  it('halts into a recoverable alert with retry, handoff, and prompter-only options', async () => {
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(
      (): PlaybackAdapter => ({
        ...workingAdapter(),
        prepare: () => Promise.reject(new Error('widget failed')),
      }),
    );
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: 'Playback stopped' })).toBeTruthy();
    expect(within(alert).getByText('widget failed')).toBeTruthy();
    expect(within(alert).getByText('Teaching position is held.')).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Retry playback' })).toBeTruthy();

    // Handoff links live ONLY here (recovery surface), and only trusted URIs:
    // the track's soundcloud ref is a javascript: URI and must not render.
    fireEvent.click(within(alert).getByText('Open in music app'));
    for (const [label, href] of [
      ['Open in Spotify', 'spotify:track:4cOdK2wGLETKBW3PvgPWqT'],
      ['Open in Apple Music', 'https://music.apple.com/us/song/active-track/123'],
    ] as const) {
      const visibleLink = within(alert).getByText(label, { selector: 'a', exact: true });
      const accessibleLink = within(alert).getByRole('link', { name: `${label} — Active Track` });
      expect(accessibleLink).toBe(visibleLink);
      expect(accessibleLink.getAttribute('href')).toBe(href);
      expect(accessibleLink.getAttribute('target')).toBe('_blank');
      expect(accessibleLink.getAttribute('rel')).toBe('noreferrer');
    }
    expect(within(alert).queryByRole('link', { name: /SoundCloud/ })).toBeNull();

    // Bailing out keeps the class running, prompter-only.
    fireEvent.click(within(alert).getByRole('button', { name: 'Continue without music' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Music off')).toBeTruthy();
  });

  it('retries with a fresh adapter and holds teaching until fresh provider progress', async () => {
    const failedDestroy = vi.fn();
    const recovered = workingAdapter();
    const prepare = vi.fn(recovered.prepare);
    let positionMs = 0;
    const getTransport = vi.fn(async () => ({ positionMs, state: 'playing' as const }));
    vi.mocked(soundcloudAdapterFactory)
      .mockImplementationOnce(() => ({
        ...workingAdapter(),
        prepare: async () => {
          throw new Error('first preparation failed');
        },
        destroy: failedDestroy,
      }))
      .mockImplementationOnce(() => ({ ...recovered, prepare, getTransport }));
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole('alert').textContent).toContain('first preparation failed');
      expect(failedDestroy).toHaveBeenCalledOnce();

      fireEvent.click(screen.getByRole('button', { name: 'Retry playback' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(soundcloudAdapterFactory).toHaveBeenCalledTimes(2);
      expect(prepare).toHaveBeenCalledExactlyOnceWith(activeTrack, {
        startMs: 0,
        endMs: 180000,
      });
      expect(getTransport.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(screen.getByText('0:00 / 3:00')).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Waiting for music' })).toBeTruthy();

      positionMs = 2000;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(screen.getByText('0:02 / 3:00')).toBeTruthy();
      expect(screen.getByText(/Now teaching · Track/)).toBeTruthy();
      expect(screen.queryByLabelText('Playback recovery')).toBeNull();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('skips a failed track and holds at the next boundary until fresh provider progress', async () => {
    const nextTrack = {
      ...activeTrack,
      classTrackId: '00000000-0000-4000-8000-0000000000b2',
      position: 1,
      startOffsetMs: 180000,
      clipStartMs: 30000,
      track: { ...activeTrack.track, id: 'tr-skip', title: 'Second Track', durationMs: 120000 },
    } satisfies RunPayloadTrackEntry;
    const twoTracks = {
      ...payload,
      class: { ...payload.class, totalDurationMs: 300000 },
      tracks: [activeTrack, nextTrack],
    } satisfies RunPayload;
    const failedDestroy = vi.fn();
    const recovered = workingAdapter();
    const prepare = vi.fn(recovered.prepare);
    let positionMs = 30000;
    const getTransport = vi.fn(async () => ({ positionMs, state: 'playing' as const }));
    vi.mocked(soundcloudAdapterFactory)
      .mockImplementationOnce(() => ({
        ...workingAdapter(),
        prepare: async () => {
          throw new Error('first preparation failed');
        },
        destroy: failedDestroy,
      }))
      .mockImplementationOnce(() => ({ ...recovered, prepare, getTransport }));
    render(<LiveMode payload={twoTracks} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole('alert').textContent).toContain('first preparation failed');
      expect(failedDestroy).toHaveBeenCalledOnce();

      fireEvent.click(screen.getByRole('button', { name: 'Skip track' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(soundcloudAdapterFactory).toHaveBeenCalledTimes(2);
      expect(prepare).toHaveBeenCalledExactlyOnceWith(nextTrack, {
        startMs: 30000,
        endMs: 150000,
      });
      expect(getTransport.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(screen.getByText('3:00 / 5:00')).toBeTruthy();
      expect(screen.getByText(/Teaching paused · waiting for music/)).toBeTruthy();

      positionMs = 32000;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(screen.getByText('3:02 / 5:00')).toBeTruthy();
      expect(screen.getByText(/Now teaching · Track/)).toBeTruthy();
      expect(screen.queryByLabelText('Playback recovery')).toBeNull();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('keeps the current cue, count, clock, and recovery visible when a failure is paused', async () => {
    const countedCue = {
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            {
              id: '00000000-0000-4000-8000-0000000000f1',
              anchorMs: 0,
              beat: 4,
              bar: 12,
              text: 'Hands light. Hips lead.',
              color: null,
              durationMs: null,
              bpm: null,
              intensity: null,
              position: 0,
            },
          ],
        },
      ],
    } satisfies RunPayload;
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(
      (): PlaybackAdapter => ({
        ...workingAdapter(),
        prepare: () => Promise.reject(new Error('widget failed')),
      }),
    );

    render(<LiveMode payload={countedCue} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    const focal = screen
      .getByLabelText('Bar and count 12.4')
      .closest('[data-live-region="focal"]') as HTMLElement;
    expect(within(focal).getByText('Hands light. Hips lead.')).toBeTruthy();
    expect(screen.getByText('0:00 / 3:00')).toBeTruthy();

    expect(screen.getByRole('button', { name: 'Retry music' })).toBeTruthy();
    expect(screen.getByText(/Teaching paused · waiting for music/)).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(within(focal).getByText('Hands light. Hips lead.')).toBeTruthy();
    expect(screen.getByText('0:00 / 3:00')).toBeTruthy();
  });

  it('keeps recovery actions in the scrolling shell when another track can be skipped', async () => {
    const twoTracks = {
      ...payload,
      class: { ...payload.class, totalDurationMs: 300000 },
      tracks: [
        activeTrack,
        {
          ...activeTrack,
          classTrackId: '00000000-0000-4000-8000-0000000000b2',
          position: 1,
          startOffsetMs: 180000,
          track: { ...activeTrack.track, id: 'tr-skip', title: 'Second Track', durationMs: 120000 },
        },
      ],
    } satisfies RunPayload;
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(
      (): PlaybackAdapter => ({
        ...workingAdapter(),
        prepare: () => Promise.reject(new Error('widget failed')),
      }),
    );
    render(<LiveMode payload={twoTracks} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));

    const alert = await screen.findByRole('alert');
    const shell = document.querySelector('div.fixed.inset-0') as HTMLElement;
    expect(shell.className).toContain('overflow-y-auto');
    expect(shell.contains(alert)).toBe(true);
    expect(within(alert).getByRole('button', { name: 'Retry playback' })).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Continue without music' })).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Skip track' })).toBeTruthy();
    expect(shell.contains(screen.getByRole('region', { name: 'Live transport' }))).toBe(true);
  });
});

describe('LiveMode waiting panel grace', () => {
  function playingTransportAdapter(stalled: { current: boolean }) {
    let positionMs = 0;
    return {
      provider: 'soundcloud' as const,
      prepare: (entry: RunPayloadTrackEntry, window: { startMs: number }) => {
        positionMs = window.startMs;
        return Promise.resolve({
          provider: 'soundcloud' as const,
          classTrackId: entry.classTrackId,
        });
      },
      getTransport: async () =>
        stalled.current
          ? { positionMs, state: 'paused' as const }
          : { positionMs: ++positionMs, state: 'playing' as const },
      play: () => Promise.resolve(),
      pause: () => Promise.resolve(),
      seek: async (ms: number) => {
        positionMs = ms;
      },
      stop: () => Promise.resolve(),
      destroy: () => {},
    };
  }

  async function startTeaching(factory: (events: AdapterEvents) => PlaybackAdapter) {
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(factory);
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(/Now teaching · Track/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the recovery reveal while a finger is on the strip, then reveals once (RF-188 round 3)', async () => {
    const stalled = { current: false };
    let transport: NonNullable<AdapterEvents['onTransportState']> = () => {};
    await startTeaching((events) => {
      transport = (state) => events.onTransportState?.(state);
      return playingTransportAdapter(stalled);
    });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      fireEvent.pointerDown(slider, { clientX: 60_000, pointerId: 1 });
      // Music stalls under the finger and the 2 s grace runs out mid-press.
      stalled.current = true;
      act(() => transport('buffering'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      const panel = screen.getByRole('heading', { name: 'Waiting for music' }).closest('section')!;
      expect(panel.className).toContain('invisible');
      expect(scrolled).not.toHaveBeenCalled(); // nothing moves under the finger
      expect(document.activeElement).not.toBe(panel);
      // The press ends without a seek: the deferred reveal runs once.
      fireEvent.pointerCancel(slider, { pointerId: 1 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(panel.className).not.toContain('invisible');
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(panel);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('keeps the panel quiet and the reveal deferred past the 10 s watchdog, until the lift (RF-188 round 4)', async () => {
    const stalled = { current: false };
    let transport: NonNullable<AdapterEvents['onTransportState']> = () => {};
    await startTeaching((events) => {
      transport = (state) => events.onTransportState?.(state);
      return playingTransportAdapter(stalled);
    });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      // t=0 press; t=3 s music stalls; t=5.1 s the panel is due (deferred);
      // t=10 s the watchdog releases the clock; t=11 s the press ends. The
      // stall would only become a real failure later (it then shows at once).
      fireEvent.pointerDown(slider, { clientX: 60_000, pointerId: 1 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      stalled.current = true;
      act(() => transport('buffering'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      const panel = screen.getByRole('heading', { name: 'Waiting for music' }).closest('section')!;
      expect(panel.className).toContain('invisible');
      // A still finger past the watchdog: the clock runs again, the UI stays quiet.
      for (let ms = 0; ms < 6_000; ms += 500) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
        });
        expect(panel.className).toContain('invisible'); // no flicker
        expect(scrolled).not.toHaveBeenCalled();
        expect(document.activeElement).not.toBe(panel);
      }
      expect(screen.getByText('Seeking…')).toBeTruthy();
      fireEvent.pointerCancel(slider, { pointerId: 1 }); // the real end
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(panel.className).not.toContain('invisible');
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(panel);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('drops a deferred reveal when music recovers under the finger (RF-188 round 3)', async () => {
    const stalled = { current: false };
    let transport: NonNullable<AdapterEvents['onTransportState']> = () => {};
    await startTeaching((events) => {
      transport = (state) => events.onTransportState?.(state);
      return playingTransportAdapter(stalled);
    });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    slider.focus();
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      fireEvent.pointerDown(slider, { clientX: 60_000, pointerId: 1 });
      stalled.current = true;
      act(() => transport('buffering'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100); // the panel is due, deferred
      });
      expect(screen.getByRole('heading', { name: 'Waiting for music' })).toBeTruthy();
      stalled.current = false; // music recovers while the finger is still down
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
      fireEvent.pointerCancel(slider, { pointerId: 1 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(scrolled).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(slider);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('keeps a scrolled Full List in place when Waiting for music appears and goes (RF-211)', async () => {
    const stalled = { current: false };
    let transport: NonNullable<AdapterEvents['onTransportState']> = () => {};
    await startTeaching((events) => {
      transport = (state) => events.onTransportState?.(state);
      return playingTransportAdapter(stalled);
    });
    // jsdom has no layout. Stand in for the browser: the shell is the one
    // scrollport, so scrolling the panel or the teaching region to its start
    // puts the shell back at the top.
    const teaching = document.querySelector<HTMLElement>('[data-live-region="teaching"]')!;
    const shell = teaching.closest<HTMLElement>('.overflow-y-auto')!;
    Element.prototype.scrollIntoView = function (this: Element) {
      if (shell.contains(this)) shell.scrollTop = 0;
    };
    try {
      fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));
      shell.scrollTop = 600; // the instructor scrolls down to a later track
      stalled.current = true;
      act(() => transport('buffering'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      const panel = screen.getByRole('status', { name: 'Playback recovery' });
      expect(within(panel).getByRole('heading', { name: 'Waiting for music' })).toBeTruthy();
      expect(shell.scrollTop).toBe(600);
      // Still reachable without scrolling: pinned under the header and focused.
      expect(panel.className).toContain('sticky');
      expect(document.activeElement).toBe(panel);

      stalled.current = false; // music starts
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
      expect(shell.scrollTop).toBe(600);

      // Cue-by-Cue keeps the reveal: one card, nothing to lose by scrolling to it.
      fireEvent.click(screen.getByRole('tab', { name: 'Cue-by-Cue' }));
      shell.scrollTop = 600;
      stalled.current = true;
      act(() => transport('buffering'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100);
      });
      expect(screen.getByRole('status', { name: 'Playback recovery' }).className).not.toContain(
        'sticky',
      );
      expect(shell.scrollTop).toBe(0);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('reserves a pinned recovery panel above focused and revealed Full List rows (RF-222)', async () => {
    const stalled = { current: false };
    let transport: NonNullable<AdapterEvents['onTransportState']> = () => {};
    await startTeaching((events) => {
      transport = (state) => events.onTransportState?.(state);
      return playingTransportAdapter(stalled);
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));

    const shell = document.querySelector<HTMLElement>('.overflow-y-auto')!;
    const header = shell.querySelector<HTMLElement>('.sticky.top-0')!;
    const dock = screen.getByRole('region', { name: 'Live transport' });
    Object.defineProperty(header, 'offsetHeight', { configurable: true, value: 52 });
    Object.defineProperty(dock, 'offsetHeight', { configurable: true, value: 96 });

    stalled.current = true;
    act(() => transport('buffering'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100);
    });
    const recovery = screen.getByRole('status', { name: 'Playback recovery' });
    Object.defineProperty(recovery, 'offsetHeight', { configurable: true, value: 148 });

    // ResizeObserver is absent in jsdom, so remount the measured layout effect by
    // changing views after the panel has a representative browser height.
    fireEvent.click(screen.getByRole('tab', { name: 'Cue-by-Cue' }));
    expect(shell.style.getPropertyValue('--live-recovery-height')).toBe('0px');
    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));

    expect(shell.style.getPropertyValue('--live-top-height')).toBe('52px');
    expect(shell.style.getPropertyValue('--live-recovery-height')).toBe('148px');
    expect(shell.style.getPropertyValue('--live-bottom-height')).toBe('96px');
    expect(shell.className).toContain(
      'scroll-pt-[calc(var(--live-top-height,0px)+var(--live-recovery-height,0px))]',
    );

    const row = screen.getByRole('button', { name: /^Jump to track 1:/ });
    row.focus();
    expect(document.activeElement).toBe(row);
  });

  it('keeps a sub-2s buffering gap off the recovery panel and leaves focus put', async () => {
    const stalled = { current: false };
    let transport: NonNullable<AdapterEvents['onTransportState']> = () => {};
    await startTeaching((events) => {
      transport = (state) => events.onTransportState?.(state);
      return playingTransportAdapter(stalled);
    });
    const pause = screen.getByRole('button', { name: 'Pause' });
    pause.focus();

    stalled.current = true;
    act(() => transport('buffering'));
    expect(screen.getByText(/Teaching paused · waiting for music/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
    expect(screen.queryByRole('status', { name: 'Playback recovery' })).toBeNull();
    expect(document.activeElement).toBe(pause);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
    expect(document.activeElement).toBe(pause);

    stalled.current = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(screen.getByText(/Now teaching · Track/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
    expect(document.activeElement).toBe(pause);
  });

  it('mounts the waiting section once a buffering gap lasts 2 seconds', async () => {
    const stalled = { current: false };
    let transport: NonNullable<AdapterEvents['onTransportState']> = () => {};
    await startTeaching((events) => {
      transport = (state) => events.onTransportState?.(state);
      return playingTransportAdapter(stalled);
    });

    stalled.current = true;
    act(() => transport('buffering'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    const recovery = screen.getByRole('status', { name: 'Playback recovery' });
    expect(within(recovery).getByRole('heading', { name: 'Waiting for music' })).toBeTruthy();
    expect(
      within(recovery).getByText('Provider playback has not confirmed progress.'),
    ).toBeTruthy();
    expect(within(recovery).getByText('Teaching position is held.')).toBeTruthy();
    expect(within(recovery).getByRole('button', { name: 'Continue without music' })).toBeTruthy();
    expect(within(recovery).getByRole('button', { name: 'Manage music connection' })).toBeTruthy();
    expect(within(recovery).queryByRole('button', { name: 'Retry playback' })).toBeNull();
    expect(document.activeElement).toBe(recovery);
  });

  it('shows Playback stopped immediately when confirmed playback errors', async () => {
    let fail: NonNullable<AdapterEvents['onError']> = () => {};
    await startTeaching((events) => {
      fail = (error) => events.onError?.(error);
      return playingTransportAdapter({ current: false });
    });

    act(() => fail({ message: 'Apple Music stopped' }));
    const alert = screen.getByRole('alert', { name: 'Playback recovery' });
    expect(within(alert).getByRole('heading', { name: 'Playback stopped' })).toBeTruthy();
    expect(within(alert).getByText('Apple Music stopped')).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Retry playback' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
    expect(document.activeElement).toBe(alert);
  });

  it('fills a blank confirmed playback error with the fallback sentence', async () => {
    let fail: NonNullable<AdapterEvents['onError']> = () => {};
    await startTeaching((events) => {
      fail = (error) => events.onError?.(error);
      return playingTransportAdapter({ current: false });
    });

    act(() => fail({ message: '' }));
    const alert = screen.getByRole('alert', { name: 'Playback recovery' });
    expect(within(alert).getByRole('heading', { name: 'Playback stopped' })).toBeTruthy();
    const body = within(alert).getByText('Something went wrong.');
    expect(body.textContent).toBe('Something went wrong.');
    expect(within(alert).getByRole('button', { name: 'Retry playback' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
    expect(screen.queryByRole('status', { name: 'Playback recovery' })).toBeNull();
  });

  it('fills a whitespace confirmed playback error with the fallback sentence', async () => {
    let fail: NonNullable<AdapterEvents['onError']> = () => {};
    await startTeaching((events) => {
      fail = (error) => events.onError?.(error);
      return playingTransportAdapter({ current: false });
    });

    act(() => fail({ message: '   ' }));
    const alert = screen.getByRole('alert', { name: 'Playback recovery' });
    expect(within(alert).getByRole('heading', { name: 'Playback stopped' })).toBeTruthy();
    const body = within(alert).getByText('Something went wrong.');
    expect(body.textContent).toBe('Something went wrong.');
    expect(within(alert).getByRole('button', { name: 'Retry playback' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
  });

  it('shows the waiting section immediately for authorization after playback', async () => {
    let awaitAuthorization: NonNullable<AdapterEvents['onAwaitingAuthorization']> = () => {};
    await startTeaching((events) => {
      awaitAuthorization = () => events.onAwaitingAuthorization?.();
      return playingTransportAdapter({ current: false });
    });

    act(() => awaitAuthorization());
    const recovery = screen.getByRole('status', { name: 'Playback recovery' });
    expect(within(recovery).getByRole('heading', { name: 'Waiting for music' })).toBeTruthy();
    expect(
      within(recovery).getByText('Complete the provider authorization to continue.'),
    ).toBeTruthy();
  });

  it('holds a next-track prepare off the recovery panel until the grace elapses', async () => {
    const nextTrack = {
      ...activeTrack,
      classTrackId: '00000000-0000-4000-8000-0000000000c2',
      position: 1,
      startOffsetMs: 180000,
      track: { ...activeTrack.track, id: 'tr-grace', title: 'Second Track', durationMs: 120000 },
    } satisfies RunPayloadTrackEntry;
    const twoTracks = {
      ...payload,
      class: { ...payload.class, totalDurationMs: 300000 },
      tracks: [activeTrack, nextTrack],
    } satisfies RunPayload;
    let prepares = 0;
    const pending = deferred<{ provider: 'soundcloud'; classTrackId: string }>();
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation((): PlaybackAdapter => {
      let positionMs = 0;
      return {
        provider: 'soundcloud',
        prepare: (entry, window) => {
          prepares += 1;
          positionMs = window.startMs;
          if (prepares > 1) return pending.promise;
          return Promise.resolve({
            provider: 'soundcloud',
            classTrackId: entry.classTrackId,
          });
        },
        getTransport: async () => ({ positionMs: ++positionMs, state: 'playing' as const }),
        play: () => Promise.resolve(),
        pause: () => Promise.resolve(),
        seek: async (ms: number) => {
          positionMs = ms;
        },
        stop: () => Promise.resolve(),
        destroy: () => {},
      };
    });

    render(<LiveMode payload={twoTracks} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(/Now teaching · Track 1 of 2/)).toBeTruthy();

    const next = screen.getByRole('button', { name: 'Next track, Second Track' });
    next.focus();
    fireEvent.click(next);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText(/Teaching paused · waiting for music · Track 2 of 2/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();
    expect(document.activeElement).toBe(next);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(screen.queryByRole('heading', { name: 'Waiting for music' })).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    const recovery = screen.getByRole('status', { name: 'Playback recovery' });
    expect(within(recovery).getByRole('heading', { name: 'Waiting for music' })).toBeTruthy();
    expect(within(recovery).getByRole('button', { name: 'Continue without music' })).toBeTruthy();
    expect(within(recovery).getByRole('button', { name: 'Manage music connection' })).toBeTruthy();
  });
});

describe('LiveMode music failure mid-class', () => {
  // The SoundCloud factory is mocked, so each case replays the exact sentence the
  // real adapter or runtime produces; the adapter suites prove they produce it.
  afterEach(() => {
    vi.useRealTimers();
  });

  async function teach(factory: (events: AdapterEvents) => PlaybackAdapter) {
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(factory);
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }

  const clock = () => screen.getByText(/^\d+:\d{2} \/ 3:00$/).textContent;

  async function expectSentenceAndRecovery(sentence: string) {
    const alert = screen.getByRole('alert', { name: 'Playback recovery' });
    expect(within(alert).getByRole('heading', { name: 'Playback stopped' })).toBeTruthy();
    // A sentence for the instructor: not blank, not a raw code, ends in a full stop.
    expect(within(alert).getByText(sentence).textContent).toMatch(/^[A-Z"].{8,}\.$/);
    expect(within(alert).queryByText(/^[A-Z_]+$/)).toBeNull();
    expect(within(alert).getByRole('button', { name: 'Retry playback' })).toBeTruthy();
    // One tap keeps the class going: the clock advances without music.
    const held = clock();
    fireEvent.click(within(alert).getByRole('button', { name: 'Continue without music' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200);
    });
    expect(clock()).not.toBe(held);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Music off')).toBeTruthy();
  }

  it('SoundCloud widget error', async () => {
    let fail: NonNullable<AdapterEvents['onError']> = () => {};
    await teach((events) => {
      fail = (error) => events.onError?.(error);
      return workingAdapter();
    });
    expect(screen.getByText(/Now teaching · Track/)).toBeTruthy();
    act(() => fail({ message: 'SoundCloud playback failed for "Active Track".' }));
    await expectSentenceAndRecovery('SoundCloud playback failed for "Active Track".');
  });

  it('SoundCloud ready timeout', async () => {
    await teach(() => ({
      ...workingAdapter(),
      prepare: () =>
        Promise.reject(new Error('The SoundCloud player timed out loading "Active Track".')),
    }));
    await expectSentenceAndRecovery('The SoundCloud player timed out loading "Active Track".');
  });

  it('a stalled transport', async () => {
    const stalled = { current: false };
    let positionMs = 0;
    await teach(() => ({
      ...workingAdapter(),
      getTransport: () =>
        stalled.current
          ? new Promise(() => {})
          : Promise.resolve({ positionMs: ++positionMs, state: 'playing' as const }),
    }));
    expect(screen.getByText(/Now teaching · Track/)).toBeTruthy();
    stalled.current = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    await expectSentenceAndRecovery('Music stopped reporting progress.');
  });

  it('Apple Music authorization revoked', async () => {
    let fail: NonNullable<AdapterEvents['onError']> = () => {};
    await teach((events) => {
      fail = (error) => events.onError?.(error);
      return workingAdapter();
    });
    act(() => fail({ message: appleMusicAuthorizationLostMessage() }));
    await expectSentenceAndRecovery(appleMusicAuthorizationLostMessage());
  });

  it('Apple Music play rejected', async () => {
    await teach(() => ({
      ...workingAdapter(),
      play: () => Promise.reject(new Error(appleMusicPlayRejectedMessage('Active Track'))),
    }));
    await expectSentenceAndRecovery(appleMusicPlayRejectedMessage('Active Track'));
  });
});

describe('LiveMode offline mark', () => {
  it('adds Offline to the status line while the browser has no network', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    try {
      render(<LiveMode payload={payload} onExit={() => {}} />);
      await screen.findByRole('list', { name: 'Track playback check' });
      fireEvent.click(screen.getByRole('button', { name: 'Run without music' }));
      const transport = screen.getByRole('region', { name: 'Live transport' });
      expect(within(transport).queryByText('Offline')).toBeNull();

      onLine.mockReturnValue(false);
      act(() => {
        window.dispatchEvent(new Event('offline'));
      });
      const mark = within(transport).getByText('Offline').closest('[role="status"]');
      expect(mark?.textContent).toBe('⊘Network: Offline');
      expect(within(transport).getByText('Music off')).toBeTruthy();

      onLine.mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      expect(within(transport).queryByText('Offline')).toBeNull();
    } finally {
      onLine.mockRestore();
    }
  });
});

describe('LiveMode runtime composition', () => {
  const threeTrack = {
    ...payload,
    class: { ...payload.class, totalDurationMs: 390000 },
    tracks: [
      {
        ...activeTrack,
        cues: [
          { id: 'c1', anchorMs: 0, beat: 1, bar: 1, text: 'Settle in', color: null },
          { id: 'c2', anchorMs: 60000, beat: 1, bar: 1, text: 'Climb now', color: null },
        ],
      },
      {
        ...activeTrack,
        classTrackId: '00000000-0000-4000-8000-0000000000a2',
        position: 1,
        startOffsetMs: 180000,
        track: { ...activeTrack.track, id: 'tr-2', title: 'Second Track', durationMs: 120000 },
      },
      {
        ...activeTrack,
        classTrackId: '00000000-0000-4000-8000-0000000000a3',
        position: 2,
        startOffsetMs: 300000,
        track: { ...activeTrack.track, id: 'tr-3', title: 'Third Track', durationMs: 90000 },
      },
    ],
  } as unknown as RunPayload;

  it('puts the next cue in the focal card with the current cue, not across the room', async () => {
    await renderLive(threeTrack);
    // The focal card carries the current cue AND what is coming, so the two are
    // read in one glance. The current cue keeps its own type scale.
    const focal = screen
      .getByLabelText('Bar and count 1.1')
      .closest('[data-live-region="focal"]') as HTMLElement;
    expect(within(focal).getByText('Settle in')).toBeTruthy();
    expect(within(focal).getByText('Next')).toBeTruthy();
    expect(within(focal).getByText('Climb now')).toBeTruthy();
    const nextClock = within(focal).getByLabelText('Time to next cue');
    expect(nextClock.classList.contains('text-text-secondary')).toBe(true);
    expect(nextClock.classList.contains('text-interactive')).toBe(false);
  });

  it("shows the next track's first cue after this track's last cue", async () => {
    await renderLive({
      ...threeTrack,
      tracks: [
        threeTrack.tracks[0]!,
        {
          ...threeTrack.tracks[1]!,
          cues: [
            teachingCue('c3', 'Seated climb', 15000, { position: 0 }),
            teachingCue('c4', 'Stand and push', 45000, { position: 1 }),
          ],
        },
        threeTrack.tracks[2]!,
      ],
    });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    // 60s: track 1's last cue. Track 2 starts at 180s; its first cue is at 195s.
    fireEvent.keyDown(slider, { key: 'PageUp' });
    fireEvent.keyDown(slider, { key: 'PageUp' });
    const focal = screen
      .getByText('Climb now', { selector: '[data-teaching="hero-name"]' })
      .closest('[data-live-region="focal"]') as HTMLElement;
    expect(within(focal).queryByText('End of track')).toBeNull();
    expect(within(focal).getByText('Seated climb')).toBeTruthy();
    expect(within(focal).getByLabelText('Time to next cue').textContent).toBe('2:15');
    // The next cue is on a new song, and the focal card says which (RF-130).
    expect(focal.querySelector('[data-teaching="next-song"]')?.textContent).toBe(
      'Next song: Second Track',
    );

    const queue = screen.getByRole('list', { name: 'Choreography queue' });
    const rows = within(queue).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^NowClimb now/),
      expect.stringMatching(/^NextSeated climbcue · Track 2/),
      expect.stringMatching(/^\+2Stand and pushcue · Track 2/),
    ]);
    // One clock for the next cue: the Now row counts into the next track's first cue
    // exactly like the hero, and upcoming rows count down to their own start.
    expect(within(rows[0]!).getByLabelText('Time until the next cue').textContent).toBe(
      '2:15 until next',
    );
    expect(
      within(queue)
        .getAllByLabelText('Time until this starts')
        .map((node) => node.textContent),
    ).toEqual(['in 2:15', 'in 2:45']);
  });

  it("names the cue's song when the next song has no choreography", async () => {
    await renderLive({
      ...threeTrack,
      tracks: [
        threeTrack.tracks[0]!,
        threeTrack.tracks[1]!,
        { ...threeTrack.tracks[2]!, cues: [teachingCue('third-cue', 'Sprint', 15000)] },
      ],
    });
    const focal = document.querySelector<HTMLElement>('[data-live-region="focal"]')!;
    // A cue still ahead in this track keeps its original label.
    expect(within(focal).getByText('Climb now')).toBeTruthy();
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    fireEvent.keyDown(slider, { key: 'PageUp' });
    fireEvent.keyDown(slider, { key: 'PageUp' });

    // At 1:00 the next song starts at 3:00, but the next cue is at 5:15 in song 3.
    expect(focal.querySelector('[data-teaching="next-song"]')?.textContent).toBe(
      'Next song: Second Track',
    );
    expect(within(focal).getByText('Sprint · Third Track')).toBeTruthy();
    expect(
      within(focal).getByRole('timer', { name: 'Time to next cue in Third Track' }).textContent,
    ).toBe('4:15');
    const queue = screen.getByRole('list', { name: 'Choreography queue' });
    const upcoming = within(queue).getAllByRole('listitem')[1]!;
    expect(upcoming.textContent).toContain('Sprintcue · Track 3');
    expect(within(upcoming).getByLabelText('Time until this starts').textContent).toBe('in 4:15');
  });

  it('still ends at the last cue of the class', async () => {
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [teachingCue('c1', 'Final push', 0)],
        },
      ],
    });
    const focal = screen
      .getByText('Final push', { selector: '[data-teaching="hero-name"]' })
      .closest('[data-live-region="focal"]') as HTMLElement;
    expect(within(focal).getByText('End of track')).toBeTruthy();
    // The class's last song has no next song to name (RF-130).
    expect(focal.querySelector('[data-teaching="next-song"]')).toBeNull();
    expect(within(focal).queryByText(/Next song/)).toBeNull();
    const queue = screen.getByRole('list', { name: 'Choreography queue' });
    expect(within(queue).getAllByRole('listitem')).toHaveLength(1);
    expect(within(queue).getByLabelText('Time left in this track').textContent).toMatch(
      /^\d+:\d{2} left$/,
    );
  });

  it("names the next song when this song's last cue is next (RF-130)", async () => {
    const rollin = {
      ...threeTrack,
      tracks: [
        threeTrack.tracks[0]!,
        {
          ...threeTrack.tracks[1]!,
          track: { ...threeTrack.tracks[1]!.track, title: "Rollin'" },
        },
        threeTrack.tracks[2]!,
      ],
    } as RunPayload;
    await renderLive(rollin);
    const focalFor = (cue: string) =>
      screen
        .getByText(cue, { selector: '[data-teaching="hero-name"]' })
        .closest('[data-live-region="focal"]') as HTMLElement;
    const nextSongIn = (focal: HTMLElement) =>
      focal.querySelector<HTMLElement>('[data-teaching="next-song"]');

    // 0s: Settle in is current and Climb now, this song's last cue, is next.
    let focal = focalFor('Settle in');
    expect(within(focal).getByText('Climb now')).toBeTruthy();
    expect(nextSongIn(focal)?.textContent).toBe("Next song: Rollin'");
    // A visible label carries the meaning, not colour.
    expect(within(nextSongIn(focal)!).getByText('Next song')).toBeTruthy();

    // 60s: the last cue is current. Songs 2 and 3 have no cues, so the Next row says
    // End of track; the next song's title stays with it, so that is not the only hint.
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    fireEvent.keyDown(slider, { key: 'PageUp' });
    fireEvent.keyDown(slider, { key: 'PageUp' });
    focal = focalFor('Climb now');
    expect(within(focal).getByText('End of track')).toBeTruthy();
    expect(nextSongIn(focal)?.textContent).toBe("Next song: Rollin'");
  });

  it('keeps the focal card to the next cue mid-song (RF-130)', async () => {
    await renderLive({
      ...threeTrack,
      tracks: [
        {
          ...threeTrack.tracks[0]!,
          cues: [...threeTrack.tracks[0]!.cues, teachingCue('c3', 'Sprint', 120000)],
        },
        threeTrack.tracks[1]!,
        threeTrack.tracks[2]!,
      ],
    } as RunPayload);
    // 0s: two cues are still ahead on this song, so nothing names the next one yet.
    const focal = screen
      .getByText('Settle in', { selector: '[data-teaching="hero-name"]' })
      .closest('[data-live-region="focal"]') as HTMLElement;
    expect(within(focal).getByText('Climb now')).toBeTruthy();
    expect(focal.querySelector('[data-teaching="next-song"]')).toBeNull();
    expect(within(focal).queryByText(/Next song/)).toBeNull();
    expect(within(focal).queryByText('Second Track')).toBeNull();
  });

  it('wraps an unbroken class title and notes so the phone shell cannot scroll sideways', async () => {
    const title = 'Unbreakable_Supercalifragilisticexpialidocious_Class_Title_Without_Spaces';
    const notes = 'https://open.spotify.com/playlist/37i9dQZF1DX76Wlfdnj7AP?si=abcdefghijklmnop';
    await renderLive({
      ...threeTrack,
      class: { ...threeTrack.class, title },
      tracks: [{ ...threeTrack.tracks[0]!, notes }, ...threeTrack.tracks.slice(1)],
    });
    // A long word that does not break widens the fixed Live shell's scroll area, so
    // a sideways swipe moves End Class and the Next countdown off the screen edge.
    expect(screen.getByRole('heading', { level: 1, name: title }).className).toContain(
      'break-words',
    );
    expect(screen.getByText(notes).className).toContain('break-words');
  });

  it('leads the rail with timers and keeps notes ahead of the supporting class shape', async () => {
    await renderLive({
      ...threeTrack,
      tracks: [
        { ...threeTrack.tracks[0]!, notes: 'Watch the new rider\nOffer a seated option' },
        ...threeTrack.tracks.slice(1),
      ],
    });
    const trackTimer = screen.getByText('Track left').closest('div')!;
    const classTimer = screen.getByText('Class left').closest('div')!;
    const guidance = screen.getByText('Full guidance').closest('details')!;
    const notes = screen.getByText(/Watch the new rider/);
    const pulse = screen.getByRole('region', { name: 'Class Pulse' });
    const queue = screen.getByRole('list', { name: 'Choreography queue' });
    const upcoming = screen.getByText('Up next');
    const precedes = (a: Element, b: Element) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(trackTimer).getByText('3:00')).toBeTruthy();
    expect(within(classTimer).getByText('6:30')).toBeTruthy();
    expect(precedes(trackTimer, guidance)).toBe(true);
    expect(precedes(classTimer, guidance)).toBe(true);
    expect(precedes(guidance, notes)).toBe(true);
    expect(precedes(notes, pulse)).toBe(true);
    expect(precedes(pulse, queue)).toBe(true);
    expect(precedes(queue, upcoming)).toBe(true);
    expect(notes.closest('details')).toBeNull();
  });

  it('reveals full current and next guidance without changing music transport or position', async () => {
    const current = 'Hold the climb\nBreathe through the resistance.'.repeat(8);
    const next = 'Stand and reach\nKeep the shoulders relaxed.'.repeat(8);
    const adapter = workingAdapter();
    const play = vi.spyOn(adapter, 'play');
    const pause = vi.spyOn(adapter, 'pause');
    const seek = vi.spyOn(adapter, 'seek');
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockReturnValue(adapter);
    render(
      <LiveMode
        payload={{
          ...payload,
          tracks: [
            {
              ...activeTrack,
              cues: [
                {
                  id: 'long',
                  anchorMs: 0,
                  beat: 1,
                  bar: 1,
                  text: current,
                  color: null,
                  durationMs: null,
                  bpm: null,
                  intensity: null,
                  position: 0,
                },
              ],
              moves: [
                { id: 'next', anchorMs: 60000, beat: 1, bar: 2, name: next, intensity: 'hard' },
              ],
            },
          ],
        }}
        onExit={() => {}}
      />,
    );
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    const summary = screen.getByText('Full guidance');
    const details = summary.closest('details')!;
    expect(details.open).toBe(false);
    const before = [play.mock.calls.length, pause.mock.calls.length, seek.mock.calls.length];
    const position = screen.getByRole('slider', { name: 'Seek class timeline' });
    const beforePosition = position.getAttribute('aria-valuenow');
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(within(details).getByText('Current cue')).toBeTruthy();
    expect(within(details).getByText('Next move')).toBeTruthy();
    for (const text of [current, next]) {
      const full = within(details).getByText(
        (_, node) => node?.tagName === 'P' && node.textContent === text,
      );
      expect(full.textContent).toBe(text);
      expect(full.className).toContain('whitespace-pre-wrap');
      expect(full.className).not.toMatch(/truncate|line-clamp/);
    }
    fireEvent.click(summary);
    expect(details.open).toBe(false);
    expect([play.mock.calls.length, pause.mock.calls.length, seek.mock.calls.length]).toEqual(
      before,
    );
    expect(position.getAttribute('aria-valuenow')).toBe(beforePosition);
    expect(within(details).queryByRole('button')).toBeNull();
  });

  it('updates open guidance across cue and track progression and resets on view switching', async () => {
    await renderLive({
      ...threeTrack,
      tracks: [
        threeTrack.tracks[0]!,
        {
          ...threeTrack.tracks[1]!,
          moves: [
            { id: 'm2', anchorMs: 0, beat: null, bar: null, name: 'Reach long', intensity: 'easy' },
          ],
        },
        threeTrack.tracks[2]!,
      ],
    });
    const summary = screen.getByText('Full guidance');
    const details = summary.closest('details')!;
    fireEvent.click(summary);
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    fireEvent.keyDown(slider, { key: 'PageUp' });
    fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(details.open).toBe(true);
    expect(within(details).getByText('Climb now')).toBeTruthy();
    expect(within(details).queryByText('Settle in')).toBeNull();
    expect(within(details).getByText('Next move')).toBeTruthy();
    expect(within(details).getByText('Reach long')).toBeTruthy();
    for (let i = 0; i < 4; i++) fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(screen.getByText('Full guidance').closest('details')).toBe(details);
    expect(details.open).toBe(true);
    expect(within(details).getByText('Current move')).toBeTruthy();
    expect(within(details).getByText('Reach long')).toBeTruthy();
    const fullList = screen.getByRole('tab', { name: 'Full List' });
    fullList.focus();
    fireEvent.click(fullList);
    expect(document.activeElement).toBe(fullList);
    expect(screen.queryByText('Full guidance')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Cue-by-Cue' }));
    expect(screen.getByText('Full guidance').closest('details')!.open).toBe(false);
  });

  it('keeps the unknown-duration fallback and omits guidance for a sparse track', async () => {
    await renderLive({
      ...payload,
      tracks: [{ ...activeTrack, track: { ...activeTrack.track, durationMs: null } }],
    });
    const timer = screen.getByText('Track left').closest('div')!;
    expect(within(timer).getByText('—')).toBeTruthy();
    expect(within(timer).getByText('No duration set')).toBeTruthy();
    expect(screen.queryByText('Full guidance')).toBeNull();
  });

  it.each(['sparse track', 'intentional gap'] as const)(
    'restores transport focus only when focused guidance disappears into a %s',
    async (destination: 'sparse track' | 'intentional gap') => {
      const shortRun: RunPayload = {
        ...threeTrack,
        class: { ...threeTrack.class, timelineMode: 'free', totalDurationMs: 4000 },
        tracks: [
          {
            ...threeTrack.tracks[0]!,
            track: { ...activeTrack.track, durationMs: 1000 },
            cues: [
              {
                id: 'short',
                anchorMs: 0,
                beat: null,
                bar: null,
                text: 'Stay tall',
                color: null,
                durationMs: null,
                bpm: null,
                intensity: null,
                position: 0,
              },
            ],
          },
          {
            ...threeTrack.tracks[1]!,
            startOffsetMs: destination === 'intentional gap' ? 3000 : 1000,
            track: { ...threeTrack.tracks[1]!.track, durationMs: 1000 },
          },
        ],
      };
      await renderLive(shortRun);
      vi.useFakeTimers();
      try {
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        const summary = screen.getByText('Full guidance');
        fireEvent.click(summary);
        summary.focus();
        expect(document.activeElement).toBe(summary);
        act(() => vi.advanceTimersByTime(1200));
        expect(screen.queryByText('Full guidance')).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pause' }));
      } finally {
        cleanup();
        vi.useRealTimers();
      }
    },
  );

  it('does not steal unrelated focus when sparse-track progression removes guidance', async () => {
    await renderLive(threeTrack);
    const endClass = screen.getByRole('button', { name: 'End Class' });
    endClass.focus();
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    for (let i = 0; i < 6; i++) fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(screen.queryByText('Full guidance')).toBeNull();
    expect(document.activeElement).toBe(endClass);
  });

  it('keeps urgent playback recovery focus ahead of a focused guidance disclosure', async () => {
    let fail: NonNullable<AdapterEvents['onError']> = () => {};
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation((events: AdapterEvents) => {
      fail = (error) => events.onError?.(error);
      return workingAdapter();
    });
    render(<LiveMode payload={threeTrack} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    const summary = screen.getByText('Full guidance');
    summary.focus();
    act(() => fail({ message: 'Playback stopped during guidance' }));
    expect(document.activeElement).toBe(
      await screen.findByRole('alert', { name: 'Playback recovery' }),
    );
  });

  it('retains long authored guidance and next-cue context in both teaching views', async () => {
    const long = 'Hold the climb and breathe through the resistance.'.repeat(8);
    const scripted = {
      ...threeTrack,
      tracks: [
        {
          ...threeTrack.tracks[0],
          cues: [
            { id: 'c-long', anchorMs: 0, beat: 1, bar: 1, text: long, color: null },
            { id: 'c-next', anchorMs: 60000, beat: 1, bar: 2, text: 'Recover now', color: null },
          ],
        },
        ...threeTrack.tracks.slice(1),
      ],
    } as unknown as RunPayload;
    await renderLive(scripted);

    const focal = document.querySelector('[data-live-region="focal"]') as HTMLElement;
    expect(within(focal).getByText(long)).toBeTruthy();
    expect(within(focal).getByText('Next')).toBeTruthy();
    expect(within(focal).getByText('Recover now')).toBeTruthy();
    expect(within(focal).getByLabelText('Time to next cue')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Live transport' })).toBeTruthy();

    await waitFor(() => {
      expect(
        Array.from(document.querySelectorAll('[aria-live="assertive"]')).some((node) =>
          node.textContent?.includes(long),
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));
    const listed = screen.getByText(long);
    expect(listed.textContent).toBe(long);
  });

  it('spends the rail tail on the rest of the run of show, read-only', async () => {
    await renderLive(threeTrack);
    const upNext = screen.getByText('Up next').closest('div[class*="rounded-card"]') as HTMLElement;
    expect(within(upNext).getByText('Second Track')).toBeTruthy();
    expect(within(upNext).getByText('Third Track')).toBeTruthy();
    // Orientation only — nothing here can change the class mid-run.
    expect(within(upNext).queryByRole('button')).toBeNull();
  });

  it('shows a rolling current-and-upcoming choreography queue with derived intervals', async () => {
    const choreographed = {
      ...threeTrack,
      tracks: [
        {
          ...threeTrack.tracks[0],
          moves: [
            {
              id: 'm1',
              anchorMs: 30000,
              beat: 1,
              bar: 9,
              name: 'Stand and climb',
              intensity: 'hard',
            },
          ],
        },
        ...threeTrack.tracks.slice(1),
      ],
    } as unknown as RunPayload;

    await renderLive(choreographed);
    const queue = screen.getByRole('list', { name: 'Choreography queue' });
    const current = within(queue).getByText('Settle in').closest('li');
    expect(current?.getAttribute('aria-current')).toBe('step');
    const untilNext = within(current as HTMLElement).getByLabelText('Time until the next cue');
    expect(untilNext.textContent).toBe('0:30 until next');
    expect(within(queue).getByText('Stand and climb')).toBeTruthy();
    expect(within(queue).getByText('Climb now')).toBeTruthy();
    expect(
      within(queue)
        .getAllByLabelText('Time until this starts')
        .map((node) => node.textContent),
    ).toEqual(['in 0:30', 'in 1:00']);
    expect(within(queue).queryByLabelText('Duration')).toBeNull();
  });

  it('moves to the previous and next track from the primary transport', async () => {
    await renderLive(threeTrack);
    const previous = screen.getByRole('button', { name: 'Previous track' });
    const next = screen.getByRole('button', { name: 'Next track, Second Track' });
    expect((previous as HTMLButtonElement).disabled).toBe(true);
    expect((next as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(next);
    expect(screen.getByText(/Ready · Track 2 of 3/)).toBeTruthy();
    expect((previous as HTMLButtonElement).disabled).toBe(false);
    expect(previous.getAttribute('aria-label')).toBe('Previous track, Active Track');
    expect(next.getAttribute('aria-label')).toBe('Next track, Third Track');

    fireEvent.click(next);
    expect(screen.getByText(/Ready · Track 3 of 3/)).toBeTruthy();
    expect((next as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(previous);
    expect(screen.getByText(/Ready · Track 2 of 3/)).toBeTruthy();
  });

  it('moves to the next track while provider playback is running', async () => {
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    render(<LiveMode payload={threeTrack} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next track, Second Track' }));
    expect(screen.getByText(/Teaching paused · waiting for music · Track 2 of 3/)).toBeTruthy();
    expect(await screen.findByText(/Now teaching · Track 2 of 3/)).toBeTruthy();
  });

  it('prints no up-next shelf on the last track rather than an empty one', async () => {
    await renderLive();
    expect(screen.queryByText('Up next')).toBeNull();
  });
});

describe('LiveMode provider handoff', () => {
  it('keeps handoff links off the prompter surfaces (recovery alert only)', async () => {
    await renderLive();
    expect(screen.queryByRole('link', { name: /^Open / })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));
    expect(screen.queryByRole('link', { name: /^Open / })).toBeNull();
  });
});

function trackAt(startOffsetMs: number): RunPayloadTrackEntry {
  return { ...activeTrack, startOffsetMs };
}

describe('LiveMode track notes', () => {
  const notedPayload = {
    ...payload,
    tracks: [{ ...activeTrack, notes: 'Watch the new rider in row 2' }],
  } satisfies RunPayload;

  it('surfaces the active track notes in Cue-by-Cue without making them the focal cue', async () => {
    await renderLive(notedPayload);

    expect(screen.getByText('Watch the new rider in row 2')).toBeTruthy();
    // The notes are a subordinate block, not the focal cue: at rest the focal card
    // leads with the "Ready" eyebrow, and the "Notes" label renders distinctly.
    expect(screen.getByText('First action')).toBeTruthy();
    expect(screen.getByText('Notes')).toBeTruthy();
  });

  it('shows the notes in Full List too', async () => {
    await renderLive(notedPayload);

    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));

    expect(screen.getByText('Watch the new rider in row 2')).toBeTruthy();
  });

  it('renders no notes block when the track has none', async () => {
    await renderLive();

    expect(screen.queryByText(/Notes/)).toBeNull();
  });

  it('keeps current position, notes, and rehearsal marks in the compact full list', async () => {
    const scored = {
      ...payload,
      tracks: [
        {
          ...activeTrack,
          notes: 'Respira con calma — hold the room through the long transition.',
          cues: [
            {
              id: '00000000-0000-4000-8000-0000000000a1',
              anchorMs: 0,
              beat: 1,
              bar: 1,
              text: 'Hands light. Hips lead.',
              color: null,
              durationMs: null,
              bpm: null,
              intensity: null,
              position: 0,
            },
          ],
          moves: [
            {
              id: '00000000-0000-4000-8000-0000000000a2',
              anchorMs: 30000,
              beat: 1,
              bar: 9,
              name: 'Stand and climb',
              intensity: 'hard',
            },
          ],
        },
      ],
    } satisfies RunPayload;
    await renderLive(scored);
    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));

    expect(screen.getByRole('heading', { name: 'Track 1 of 1' })).toBeTruthy();
    expect(screen.getByText('▶ Current')).toBeTruthy();
    expect(screen.getByText(/Respira con calma/)).toBeTruthy();
    const marks = screen.getByRole('list', { name: 'Rehearsal marks for Active Track' });
    expect(within(marks).getByText('Hands light. Hips lead.')).toBeTruthy();
    expect(within(marks).getByText('Stand and climb')).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: /^Jump to track 1:/ })
        .closest('li')
        ?.getAttribute('aria-current'),
    ).toBe('step');
  });

  it('keeps a twelve-track run compact and preserves every seek target', async () => {
    const tracks = Array.from({ length: 12 }, (_, index) => ({
      ...activeTrack,
      classTrackId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      position: index,
      startOffsetMs: index * 60000,
      providerRefs: [],
      track: {
        ...activeTrack.track,
        id: `00000000-0000-4000-8001-${String(index + 1).padStart(12, '0')}`,
        title: `Bloque ${index + 1} — transición larga / 長い移行`,
        durationMs: 60000,
      },
    })) satisfies RunPayloadTrackEntry[];
    const longRun = {
      ...payload,
      class: { ...payload.class, totalDurationMs: 12 * 60000 },
      tracks,
    } satisfies RunPayload;

    await renderLive(longRun);
    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));

    expect(screen.getByRole('heading', { name: 'Track 1 of 12' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Jump to track/ })).toHaveLength(12);
    expect(screen.getByText('Bloque 12 — transición larga / 長い移行')).toBeTruthy();
  });
});

describe('LiveMode sparse-data fallbacks', () => {
  it('leads with the affirmative ready state (never a bare dash) at rest before playback', async () => {
    // activeTrack has no cues and the clock is frozen at 0:00 (not playing), so Live
    // is at rest → the focal hero leads with "Press play to start", not "No cue set".
    await renderLive();
    expect(screen.getByText('Press play to start')).toBeTruthy();
    // The focal card still names what's playing (also shown in the Track rail → 2+
    // matches), and never a naked "—".
    expect(screen.getAllByText('Active Track').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('—')).toBeNull();
  });

  it('states a missing BPM on the small caution channel, not as the focal point', async () => {
    const noBpm = {
      ...payload,
      tracks: [{ ...activeTrack, displayBpm: null }],
    } satisfies RunPayload;
    await renderLive(noBpm);
    const caution = screen.getByText('No BPM set');
    expect(caution.className).toContain('text-state-caution');
    expect(caution.className).toContain('text-xs');
    expect(caution.className).not.toMatch(/text-(2xl|3xl)/);
    expect(caution.querySelector('[aria-hidden]')?.textContent).toBe('⊘');
    expect(screen.queryByText('Pulse off')).toBeNull();
    expect(screen.queryByText('Tempo missing')).toBeNull();
  });

  it('uses an affirmative teaching state instead of making missing cue data the hero', async () => {
    await renderLive();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByText('Lead this track')).toBeTruthy();
    expect(screen.queryByText('No cue set')).toBeNull();
  });

  it('does not invent a countdown for final choreography without a track duration', async () => {
    const durationless = {
      ...payload,
      tracks: [
        {
          ...activeTrack,
          track: { ...activeTrack.track, durationMs: null },
          cues: [
            {
              id: 'c-durationless',
              anchorMs: 0,
              beat: 1,
              bar: 1,
              text: 'Hold steady',
              color: null,
              durationMs: null,
              bpm: null,
              intensity: null,
              position: 0,
            },
          ],
        },
      ],
    } satisfies RunPayload;
    await renderLive(durationless);

    const remaining = screen.getByLabelText('Time left in this track');
    expect(remaining.textContent).toBe('—');
  });
});

describe('LiveMode type tokens', () => {
  it('sets labels on the eyebrow and caption tokens, never below the 11px caption floor', () => {
    expect(liveModeSource).not.toMatch(/text-\[1[01]px\]/);
    expect(liveModeSource).not.toMatch(/tracking-\[0\.(18|22)em\]/);
    expect(liveModeSource).toContain('rf-eyebrow');
    expect(liveModeSource).toContain('text-caption');
  });

  it('matches the Full List focus target scroll inset to its row padding (RF-222)', () => {
    expect(liveModeSource).toContain(
      'className="scroll-mt-3 grid min-h-11 min-w-0 grid-cols-[auto_auto_minmax(0,1fr)]',
    );
  });
});

describe('eventCount', () => {
  const base: TimelineEvent = {
    atMs: 0,
    kind: 'cue',
    text: 'Push',
    color: null,
    intensity: null,
    beat: null,
    bar: null,
  };

  it('uses existing authored bar and beat truth without inventing missing counts', () => {
    expect(eventCount({ ...base, beat: 4, bar: 12 })).toBe('12.4');
    expect(eventCount({ ...base, beat: 8 })).toBe('8');
    expect(eventCount(base)).toBeNull();
  });
});

describe('choreographyQueueAt', () => {
  const events: TimelineEvent[] = [
    {
      atMs: 10000,
      kind: 'cue',
      text: 'Prepare',
      color: null,
      intensity: null,
      beat: 1,
      bar: 1,
    },
    {
      atMs: 30000,
      kind: 'move',
      text: 'Climb',
      color: null,
      intensity: 'hard',
      beat: 1,
      bar: 9,
    },
    {
      atMs: 60000,
      kind: 'cue',
      text: 'Recover',
      color: null,
      intensity: null,
      beat: 1,
      bar: 17,
    },
  ];

  it('counts upcoming choreography down to each start before the first anchor', () => {
    expect(choreographyQueueAt(events, 0, 90000, 2)).toEqual([
      { event: events[0], state: 'upcoming', untilMs: 10000, laterTrackIndex: null },
      { event: events[1], state: 'upcoming', untilMs: 30000, laterTrackIndex: null },
    ]);
  });

  it('counts the current row down to the next row and limits the forward window', () => {
    expect(choreographyQueueAt(events, 45000, 90000, 2)).toEqual([
      { event: events[1], state: 'current', untilMs: 15000, laterTrackIndex: null },
      { event: events[2], state: 'upcoming', untilMs: 15000, laterTrackIndex: null },
    ]);
  });

  it('counts the final row to the track end, and invents nothing without a duration', () => {
    expect(choreographyQueueAt(events, 70000, 90000)).toEqual([
      { event: events[2], state: 'current', untilMs: 20000, laterTrackIndex: null },
    ]);
    expect(choreographyQueueAt(events, 70000, null)).toEqual([
      { event: events[2], state: 'current', untilMs: null, laterTrackIndex: null },
    ]);
  });

  it("counts the last cue through the lead-in to the next track's first cue", () => {
    const nextTrack: TimelineEvent[] = [
      { ...events[0]!, atMs: 120000, text: 'Seated climb' },
      { ...events[0]!, atMs: 150000, text: 'Stand' },
    ];
    // This track ends at 90s, but the next cue is at 120s: the Now row and the Next
    // row both read 50s, the same value as the hero's Next countdown.
    expect(
      choreographyQueueAt(events, 70000, 90000, 3, {
        index: 1,
        events: nextTrack,
        trackEndMs: 200000,
      }),
    ).toEqual([
      { event: events[2], state: 'current', untilMs: 50000, laterTrackIndex: null },
      { event: nextTrack[0], state: 'upcoming', untilMs: 50000, laterTrackIndex: 1 },
      { event: nextTrack[1], state: 'upcoming', untilMs: 80000, laterTrackIndex: 1 },
    ]);
  });

  it('shows the next track when this track has no choreography', () => {
    const nextTrack: TimelineEvent[] = [{ ...events[0]!, atMs: 120000, text: 'Seated climb' }];
    expect(
      choreographyQueueAt([], 10000, 90000, 4, { index: 2, events: nextTrack, trackEndMs: null }),
    ).toEqual([{ event: nextTrack[0], state: 'upcoming', untilMs: 110000, laterTrackIndex: 2 }]);
  });
});

describe('followingTrackEvents', () => {
  const cue = (atMs: number, text: string): TimelineEvent => ({
    atMs,
    kind: 'cue',
    text,
    color: null,
    intensity: null,
    beat: null,
    bar: null,
  });
  const tracks = {
    ...payload,
    tracks: [
      activeTrack,
      { ...activeTrack, startOffsetMs: 180000 },
      { ...activeTrack, startOffsetMs: 360000, track: { ...activeTrack.track, durationMs: null } },
    ],
  } satisfies RunPayload;

  it('skips later tracks without choreography and reports the track end', () => {
    expect(followingTrackEvents(tracks, [[], [cue(200000, 'Climb')], []], 0)).toEqual({
      index: 1,
      events: [cue(200000, 'Climb')],
      trackEndMs: 360000,
    });
    expect(followingTrackEvents(tracks, [[], [], [cue(400000, 'Sprint')]], 0)).toEqual({
      index: 2,
      events: [cue(400000, 'Sprint')],
      trackEndMs: null,
    });
  });

  it('returns null on the last track or an empty class', () => {
    expect(followingTrackEvents(tracks, [[], [], [cue(400000, 'Sprint')]], 2)).toBeNull();
    expect(followingTrackEvents({ ...payload, tracks: [] }, [], -1)).toBeNull();
  });

  it('ignores earlier tracks and uses duration alone when the next track has no offset', () => {
    expect(
      followingTrackEvents(
        tracks,
        [[cue(0, 'Past')], [cue(200000, 'Now')], [cue(400000, 'Sprint')]],
        1,
      )?.index,
    ).toBe(2);

    const unplaced = {
      ...tracks,
      tracks: [
        activeTrack,
        {
          ...activeTrack,
          startOffsetMs: null,
          track: { ...activeTrack.track, durationMs: 180000 },
        },
      ],
    } satisfies RunPayload;
    expect(followingTrackEvents(unplaced, [[], [cue(0, 'First')]], 0)).toEqual({
      index: 1,
      events: [cue(0, 'First')],
      trackEndMs: 180000,
    });
  });
});

describe('nextSongTitle', () => {
  const at = (atMs: number): TimelineEvent => ({
    atMs,
    kind: 'cue',
    text: `cue ${atMs}`,
    color: null,
    intensity: null,
    beat: null,
    bar: null,
  });
  const songs = {
    ...payload,
    tracks: [
      activeTrack,
      {
        ...activeTrack,
        startOffsetMs: 180000,
        track: { ...activeTrack.track, title: "Rollin'" },
      },
    ],
  } satisfies RunPayload;
  const song1 = [at(0), at(60000), at(120000)];

  it('is null mid-song, with more than one cue or move ahead', () => {
    expect(nextSongTitle(songs, song1, 0, 0)).toBeNull();
    expect(nextSongTitle(songs, song1, 0, 30000)).toBeNull();
  });

  it("names the next song when this song's last cue or move is next", () => {
    expect(nextSongTitle(songs, song1, 0, 60000)).toBe("Rollin'");
    expect(nextSongTitle(songs, song1, 0, 90000)).toBe("Rollin'");
  });

  it('keeps naming the next song after the last action', () => {
    expect(nextSongTitle(songs, song1, 0, 120000)).toBe("Rollin'");
    expect(nextSongTitle(songs, song1, 0, 170000)).toBe("Rollin'");
  });

  it('counts a cue and move at the final anchor as one upcoming time', () => {
    const tied: TimelineEvent[] = [...song1, { ...at(120000), kind: 'move' }];
    expect(nextSongTitle(songs, tied, 0, 59999)).toBeNull();
    expect(nextSongTitle(songs, tied, 0, 60000)).toBe("Rollin'");
    expect(nextSongTitle(songs, tied, 0, 120000)).toBe("Rollin'");
  });

  it.each([{ actions: [] }, { actions: [at(50001)] }])(
    'uses the final fifth of a sparse song’s own duration',
    ({ actions }: { actions: TimelineEvent[] }) => {
      const short = {
        ...activeTrack,
        startOffsetMs: 50000,
        track: { ...activeTrack.track, durationMs: 1001 },
      };
      const testSongs = { ...songs, tracks: [short, songs.tracks[1]!] };
      expect(nextSongTitle(testSongs, actions, 0, 50000)).toBeNull();
      expect(nextSongTitle(testSongs, actions, 0, 50800)).toBeNull();
      expect(nextSongTitle(testSongs, actions, 0, 50801)).toBe("Rollin'");
      const unknown = { ...short, track: { ...short.track, durationMs: null } };
      expect(
        nextSongTitle({ ...testSongs, tracks: [unknown, songs.tracks[1]!] }, actions, 0, 90000),
      ).toBeNull();
    },
  );

  it('is null on the last song and for an empty class', () => {
    expect(nextSongTitle(songs, [], 1, 200000)).toBeNull();
    expect(nextSongTitle({ ...payload, tracks: [] }, [], -1, 0)).toBeNull();
  });
});

describe('LiveMode tempo-forward HUD', () => {
  it('pairs the tempo with the cue as one focal object (no duplicate side-rail vitals)', async () => {
    await renderLive();
    // Tempo is prominent but subordinate to the cue (OD-02 / SPC-17), paired in
    // the focal footer with effort. getByText enforces a single occurrence, so it
    // also locks the old standalone rail "Vitals" card as removed (folded into
    // the focal footer), not rendered twice.
    expect(screen.getByText('124')).toBeTruthy();
    expect(screen.getByText('BPM')).toBeTruthy();
    expect(screen.getByText('Effort')).toBeTruthy();
  });
});

describe('LiveMode compact completion state', () => {
  it.each(['Cue-by-Cue', 'Full List'])(
    'retains completion in the compact status slot in %s',
    async (view: string) => {
      await renderLive();
      if (view === 'Full List') fireEvent.click(screen.getByRole('tab', { name: view }));
      const compactStatus = document.querySelector('header p[aria-hidden="true"]') as HTMLElement;
      expect(within(compactStatus).queryByText('Complete')).toBeNull();
      expect(screen.getByRole('button', { name: 'End Class' })).toBeTruthy();
      expect(screen.queryByText("That's the class — great ride.")).toBeNull();
      expect(screen.queryByText(/Class complete · Track/)).toBeNull();
      fireEvent.keyDown(screen.getByRole('slider', { name: 'Seek class timeline' }), {
        key: 'End',
      });
      expect(within(compactStatus).getByText('Complete')).toBeTruthy();
      expect(screen.getByText("That's the class — great ride.")).toBeTruthy();
      expect(screen.getByText(/Class complete · Track 1 of 1/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'End Class' })).toBeTruthy();
    },
  );

  it('says the last song is done when playback reaches the class end', async () => {
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    expect(screen.getByRole('button', { name: 'Exit' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    expect(await screen.findByRole('button', { name: 'End Class' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Exit' })).toBeNull();
    expect(await screen.findByText('SoundCloud')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Seek class timeline' }), { key: 'End' });
    expect(await screen.findByText('Last song done')).toBeTruthy();
    expect(screen.getByText("That's the class — great ride.")).toBeTruthy();
    expect(screen.getByText(/Class complete · Track 1 of 1/)).toBeTruthy();
    const compactStatus = document.querySelector('header p[aria-hidden="true"]') as HTMLElement;
    expect(within(compactStatus).getByText('Complete')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'End Class' })).toBeTruthy();
  });
});

describe('LiveMode screen-reader announcements', () => {
  it('announces the live track when no cue is active', async () => {
    await renderLive();
    expect(screen.getByText('Track 1: Active Track.')).toBeTruthy();
  });

  it('announces the current cue once one is reached', async () => {
    const withCue: RunPayload = {
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            {
              id: '00000000-0000-4000-8000-0000000000aa',
              anchorMs: 0,
              beat: null,
              bar: null,
              text: 'Stand and sprint',
              color: null,
              durationMs: null,
              bpm: null,
              intensity: null,
              position: 0,
            },
          ],
        },
      ],
    };
    await renderLive(withCue);
    expect(screen.getByText('Cue: Stand and sprint.')).toBeTruthy();
  });

  it('re-announces a verbatim-repeated cue by ping-ponging the assertive regions', async () => {
    // Two cues with identical text at different times. The string never changes, so a
    // single assertive region would never mutate and a screen reader would stay silent
    // on the second "Push". The fix writes the cue to the alternate assertive region on
    // each advance (an '' → text mutation), which is what re-announces it.
    const repeatedCue: RunPayload = {
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            {
              id: '00000000-0000-4000-8000-0000000000c1',
              anchorMs: 0,
              beat: null,
              bar: null,
              text: 'Push',
              color: null,
              durationMs: null,
              bpm: null,
              intensity: null,
              position: 0,
            },
            {
              id: '00000000-0000-4000-8000-0000000000c2',
              anchorMs: 90000,
              beat: null,
              bar: null,
              text: 'Push',
              color: null,
              durationMs: null,
              bpm: null,
              intensity: null,
              position: 1,
            },
          ],
        },
      ],
    };
    await renderLive(repeatedCue);

    // The <p> currently holding the (identical) cue text. With ping-pong this node
    // changes on each advance; with a single region it would be the same node both times.
    const cueRegion = () =>
      Array.from(document.querySelectorAll('p[aria-live="assertive"]')).find(
        (el) => el.textContent === 'Cue: Push.',
      );

    const first = cueRegion();
    expect(first).toBeTruthy();

    // Seek across the second cue at 90s (PageUp jumps +30s), reaching the identical cue.
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    fireEvent.keyDown(slider, { key: 'PageUp' }); // 30s — still the first "Push"
    fireEvent.keyDown(slider, { key: 'PageUp' }); // 60s — still the first "Push"
    fireEvent.keyDown(slider, { key: 'PageUp' }); // 90s — the second, identical "Push"

    const second = cueRegion();
    expect(second).toBeTruthy();
    // The text moved to the *other* assertive region — the empty → text transition that
    // makes a screen reader re-announce an identical cue. A single region fails here.
    expect(second).not.toBe(first);
  });

  it('announces the current section in a polite region, apart from the assertive cue', async () => {
    const sectioned = {
      ...payload,
      sections: [
        { id: '11111111-1111-4111-8111-111111111111', type: 'warm_up', startOffsetMs: 0 },
        { id: '22222222-2222-4222-8222-222222222222', type: 'sprint', startOffsetMs: 60000 },
      ],
    } satisfies RunPayload;
    await renderLive(sectioned);
    const region = screen.getByText('Warm-up section.');
    // Section context must not interrupt the cue: it lives in aria-live="polite",
    // not the assertive cue region.
    expect(region.getAttribute('aria-live')).toBe('polite');
  });

  it('announces the new section when a boundary is crossed', async () => {
    const sectioned = {
      ...payload,
      sections: [
        { id: '11111111-1111-4111-8111-111111111111', type: 'warm_up', startOffsetMs: 0 },
        { id: '22222222-2222-4222-8222-222222222222', type: 'sprint', startOffsetMs: 60000 },
      ],
    } satisfies RunPayload;
    await renderLive(sectioned);
    expect(screen.getByText('Warm-up section.')).toBeTruthy();
    // Seek across the 60s boundary (PageUp jumps +30s) — the polite text updates,
    // which is what re-announces. On-change only: it tracks section.type, not frames.
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    fireEvent.keyDown(slider, { key: 'PageUp' }); // 30s — still warm-up
    expect(screen.getByText('Warm-up section.')).toBeTruthy();
    fireEvent.keyDown(slider, { key: 'PageUp' }); // 60s — sprint begins
    expect(screen.getByText('Sprint section.')).toBeTruthy();
  });

  it('makes no section announcement when the class has no sections', async () => {
    await renderLive();
    expect(screen.queryByText(/ section\.$/)).toBeNull();
  });
});

describe('LiveMode timeline scrubber', () => {
  it('starts exactly one provider adapter for one timeline tap (RF-108)', async () => {
    const prepared: number[] = [];
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => {
      const adapter = workingAdapter();
      const prepare = adapter.prepare.bind(adapter);
      adapter.prepare = (entry, window) => {
        prepared.push(window.startMs);
        return prepare(entry, window);
      };
      return adapter;
    });
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    await waitFor(() => expect(soundcloudAdapterFactory).toHaveBeenCalledTimes(1));

    // One tap: pointer down previews the target, pointer up ~60 ms later sends
    // the one seek. On iPhone a tap used to start two adapters ~60 ms apart,
    // the first cancelled mid-setQueue (RF-108).
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.pointerDown(slider, { clientX: 90_000, pointerId: 1 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(soundcloudAdapterFactory).toHaveBeenCalledTimes(1); // nothing while the finger is down
    fireEvent.pointerUp(slider, { clientX: 90_000, pointerId: 1 });
    await waitFor(() => expect(soundcloudAdapterFactory).toHaveBeenCalledTimes(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(soundcloudAdapterFactory).toHaveBeenCalledTimes(2);
    expect(prepared).toHaveLength(2);
  });

  /** A provider whose playhead runs on the wall clock from play(). */
  function realtimeAdapter() {
    let base = 0;
    let playAt: number | null = null;
    const positionNow = () => base + (playAt == null ? 0 : Date.now() - playAt);
    const adapter: PlaybackAdapter = {
      provider: 'soundcloud',
      prepare: (entry, window) => {
        base = window.startMs;
        playAt = null;
        return Promise.resolve({
          provider: 'soundcloud' as const,
          classTrackId: entry.classTrackId,
        });
      },
      getTransport: async () => ({ positionMs: positionNow(), state: 'playing' }),
      play: async () => {
        playAt = Date.now();
      },
      pause: async () => {
        base = positionNow();
        playAt = null;
      },
      seek: async (ms) => {
        base = ms;
      },
      stop: async () => {},
      destroy: () => {},
    };
    return { adapter, positionNow };
  }

  async function startWithRealtimeProvider() {
    const adapters: Array<ReturnType<typeof realtimeAdapter>> = [];
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => {
      const made = realtimeAdapter();
      adapters.push(made);
      return made.adapter;
    });
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    await waitFor(() => expect(adapters).toHaveLength(1));
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    return { adapters, slider };
  }

  const wait = (ms: number) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });

  /** After release the clock follows the provider: both read the same playhead. */
  async function expectClockMatchesProvider(
    slider: HTMLElement,
    provider: ReturnType<typeof realtimeAdapter>,
    atLeast: number,
  ) {
    // Right at release: the clock must not jump back behind the audio.
    expect(Number(slider.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(atLeast);
    await wait(400); // a few transport samples
    const clock = Number(slider.getAttribute('aria-valuenow'));
    expect(clock).toBeGreaterThanOrEqual(atLeast);
    expect(Math.abs(clock - provider.positionNow())).toBeLessThan(500);
  }

  it('a held tap leaves the provider alone until release, then jumps to the track start once (RF-188)', async () => {
    const { adapters, slider } = await startWithRealtimeProvider();
    fireEvent.pointerDown(slider, { clientX: 90_000, pointerId: 1 });
    await wait(2_000); // the finger rests; the provider keeps playing where it was
    expect(adapters).toHaveLength(1);
    expect(slider.getAttribute('aria-valuenow')).toBe('0'); // the tap target, not pulled to the audio
    fireEvent.pointerUp(slider, { clientX: 90_000, pointerId: 1 });
    await waitFor(() => expect(adapters).toHaveLength(2)); // Start + the one tap
    await expectClockMatchesProvider(slider, adapters.at(-1)!, 0);
    await wait(300);
    expect(adapters).toHaveLength(2);
  }, 10_000);

  it('a drag sends nothing until release, the clock stays under the finger, then one seek (RF-188)', async () => {
    const { adapters, slider } = await startWithRealtimeProvider();
    fireEvent.pointerDown(slider, { clientX: 30_000, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 90_000, buttons: 1, pointerId: 1 });
    await wait(2_000); // the finger rests while the old audio reports its own position
    expect(adapters).toHaveLength(1);
    expect(slider.getAttribute('aria-valuenow')).toBe('90000');
    fireEvent.pointerUp(slider, { clientX: 90_000, pointerId: 1 });
    await waitFor(() => expect(adapters).toHaveLength(2)); // Start + the release
    await expectClockMatchesProvider(slider, adapters.at(-1)!, 90_000);
    await wait(300);
    expect(adapters).toHaveLength(2);
  }, 10_000);

  it('a finger on the strip quiets "Waiting for music" without reflow, scroll, focus or dock moves (RF-188 round 2)', async () => {
    // Music never confirms progress, so the waiting panel is up before the drag.
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => ({
      ...workingAdapter(),
      getTransport: async () => ({ positionMs: null, state: 'unknown' }),
    }));
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    const heading = await screen.findByRole(
      'heading',
      { name: 'Waiting for music' },
      { timeout: 5_000 },
    );
    const panel = heading.closest('section')!;
    // The instructor reopened the short-screen dock while music is blocked.
    const more = screen.getByRole('button', { name: 'More controls' });
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const focused = document.activeElement;
    const built = vi.mocked(soundcloudAdapterFactory).mock.calls.length;
    try {
      fireEvent.pointerDown(slider, { clientX: 30_000, pointerId: 1 });
      fireEvent.pointerMove(slider, { clientX: 90_000, buttons: 1, pointerId: 1 });
      // Quieted in place: the same panel stays mounted and keeps its space.
      expect(heading.closest('section')).toBe(panel);
      expect(panel.isConnected).toBe(true);
      expect(panel.className).toContain('invisible');
      expect(screen.getByText('Seeking…')).toBeTruthy();
      expect(screen.getByTestId('live-timeline-callout').textContent).toBe('Track 1 · 1:30');
      await wait(400);
      expect(vi.mocked(soundcloudAdapterFactory).mock.calls.length).toBe(built); // nothing sent
      fireEvent.pointerUp(slider, { clientX: 90_000, pointerId: 1 });
      await waitFor(() =>
        expect(vi.mocked(soundcloudAdapterFactory).mock.calls.length).toBe(built + 1),
      );
      await wait(400);
      expect(screen.queryByText('Seeking…')).toBeNull();
      expect(panel.isConnected).toBe(true);
      expect(panel.className).not.toContain('invisible');
      expect(scrolled).not.toHaveBeenCalled(); // no reveal after the gesture
      expect(document.activeElement).toBe(focused);
      expect(more.getAttribute('aria-expanded')).toBe('true'); // the dock stays open
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  }, 15_000);

  it('says Seeking… only when a music run can seek, not with music off (RF-188 round 2)', async () => {
    await renderLive(); // Run without music: no coordinator
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    fireEvent.pointerDown(slider, { clientX: 10, pointerId: 1 });
    expect(screen.queryByText('Seeking…')).toBeNull();
    expect(screen.getByText('Music off')).toBeTruthy();
    fireEvent.pointerUp(slider, { clientX: 10, pointerId: 1 });
  });

  it('a lost release cannot freeze the class clock; a still finger lifted later still seeks once (RF-188 round 3)', async () => {
    await renderLive(); // prompter-only: the frame loop drives the clock
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }));
      const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
      vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
        width: 180_000,
        left: 0,
        right: 180_000,
        top: 0,
        bottom: 40,
        height: 40,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      fireEvent.pointerDown(slider, { clientX: 90_000, pointerId: 1 }); // previews 0:00
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(slider.getAttribute('aria-valuenow')).toBe('0'); // held under the finger
      // No pointer event for 10 s: the watchdog lets the clock run again.
      act(() => {
        vi.advanceTimersByTime(8_000);
      });
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      // The watchdog fired 10 s into the press; the clock runs on from where
      // the finger held it (0:00) for the 3 s since, not 0:00 plus the hold.
      expect(slider.getAttribute('aria-valuenow')).toBe('3000');
      // The finger was only resting: lifting it still commits the tap target.
      fireEvent.pointerUp(slider, { clientX: 90_000, pointerId: 1 });
      expect(slider.getAttribute('aria-valuenow')).toBe('0');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a cancelled press while paused shows the pre-press time everywhere, not the tap target (RF-188 round 4)', async () => {
    await renderLive(); // not playing: no frame loop and no provider to fix the display later
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.keyDown(slider, { key: 'PageUp' }); // 0:30
    expect(screen.getByText('0:30 / 3:00')).toBeTruthy();
    fireEvent.pointerDown(slider, { clientX: 90_000, pointerId: 1 }); // previews 0:00
    expect(slider.getAttribute('aria-valuenow')).toBe('0');
    fireEvent.pointerCancel(slider, { pointerId: 1 });
    expect(slider.getAttribute('aria-valuenow')).toBe('30000');
    expect(screen.getByText('0:30 / 3:00')).toBeTruthy(); // the display tier agrees
  });

  it('a release the strip never saw, seen by the window, ends the scrub (RF-188 round 3)', async () => {
    await renderLive();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }));
      const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
      fireEvent.pointerDown(slider, { clientX: 10, pointerId: 1 });
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      const held = Number(slider.getAttribute('aria-valuenow'));
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(Number(slider.getAttribute('aria-valuenow'))).toBe(held);
      fireEvent.blur(window); // the page lost focus mid-press
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(Number(slider.getAttribute('aria-valuenow'))).toBeGreaterThan(held);
    } finally {
      vi.useRealTimers();
    }
  });

  it('All tracks opens the Full List, where every track is a jump row (RF-188)', async () => {
    await renderLive();
    expect(screen.getByText('Drag to move · tap to jump')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Full List' }).getAttribute('aria-selected')).toBe(
      'false',
    );
    fireEvent.click(screen.getByRole('button', { name: 'All tracks' }));
    expect(screen.getByRole('tab', { name: 'Full List' }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('a quick drag commits its release position once', async () => {
    const { adapters, slider } = await startWithRealtimeProvider();
    fireEvent.pointerDown(slider, { clientX: 30_000, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 120_000, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(slider, { clientX: 120_000, pointerId: 1 });
    await wait(400);
    expect(Number(slider.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(120_000);
    expect(adapters).toHaveLength(2);
    await expectClockMatchesProvider(slider, adapters.at(-1)!, 120_000);
  }, 10_000);

  it('a tap with a still-finger move at the same ms sends one provider seek (RF-185)', async () => {
    const { adapters, slider } = await startWithRealtimeProvider();
    fireEvent.pointerDown(slider, { clientX: 90_000, pointerId: 1 });
    await wait(16);
    fireEvent.pointerMove(slider, { clientX: 90_000, buttons: 1, pointerId: 1 }); // same ms
    await wait(60);
    fireEvent.pointerUp(slider, { clientX: 90_000, pointerId: 1 });
    await wait(400);
    expect(adapters).toHaveLength(2); // Start + the one tap
    await expectClockMatchesProvider(slider, adapters.at(-1)!, 0);
  }, 10_000);

  it('a drag that rests and lifts with sub-pixel jitter sends exactly one seek (RF-185)', async () => {
    const { adapters, slider } = await startWithRealtimeProvider();
    fireEvent.pointerDown(slider, { clientX: 30_000, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 90_000, buttons: 1, pointerId: 1 });
    await wait(400);
    expect(adapters).toHaveLength(1);
    fireEvent.pointerUp(slider, { clientX: 90_000.6, pointerId: 1 }); // maps to 90001 ms
    await wait(400);
    expect(adapters).toHaveLength(2);
  }, 10_000);

  /** Two 90 s tracks; the factory fails the starts whose build numbers are listed. */
  async function startTwoTracksWithFailures(failBuilds: number[], failAfterMs = 0) {
    const twoTracks = {
      ...payload,
      tracks: [
        { ...activeTrack, track: { ...activeTrack.track, durationMs: 90_000 } },
        {
          ...activeTrack,
          classTrackId: '00000000-0000-4000-8000-0000000000b2',
          position: 1,
          startOffsetMs: 90_000,
          track: { ...activeTrack.track, id: 'tr-2', title: 'Second Track', durationMs: 90_000 },
        },
      ],
    } satisfies RunPayload;
    const prepared: number[] = [];
    let built = 0;
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => {
      built++;
      const adapter = workingAdapter();
      const prepare = adapter.prepare.bind(adapter);
      const fail = failBuilds.includes(built);
      adapter.prepare = (entry, window) => {
        prepared.push(entry.position);
        if (!fail) return prepare(entry, window);
        return new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error('widget failed')), failAfterMs),
        );
      };
      return adapter;
    });
    render(<LiveMode payload={twoTracks} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    return { slider, prepared, built: () => built };
  }

  it('after a playback error, Next resumes music on the next track, once (round 5)', async () => {
    const { prepared, built } = await startTwoTracksWithFailures([1]);
    await screen.findByRole('button', { name: 'Retry music' });
    fireEvent.click(screen.getByRole('button', { name: /^Next track/ }));
    await waitFor(() => expect(built()).toBe(2));
    await wait(400);
    expect(built()).toBe(2); // one resume, no stale throttled seek afterwards
    expect(prepared).toEqual([0, 1]);
    expect(screen.queryByRole('button', { name: 'Retry music' })).toBeNull();
  }, 10_000);

  it('after a playback error, Previous resumes music on the previous track, once (round 5)', async () => {
    const { slider, prepared, built } = await startTwoTracksWithFailures([2]);
    await screen.findByRole('button', { name: 'Pause' });
    fireEvent.keyDown(slider, { key: 'End' }); // into track 2, whose start fails
    fireEvent.keyDown(slider, { key: 'PageDown' }); // 2:30, still track 2
    await screen.findByRole('button', { name: 'Retry music' });
    expect(built()).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: /^Previous track/ }));
    await waitFor(() => expect(built()).toBe(3));
    await wait(400);
    expect(built()).toBe(3);
    expect(prepared).toEqual([0, 1, 0]);
    expect(screen.queryByRole('button', { name: 'Retry music' })).toBeNull();
  }, 10_000);

  it('after a playback error, Skip track resumes music on the next track, once (round 5)', async () => {
    const { prepared, built } = await startTwoTracksWithFailures([1]);
    fireEvent.click(await screen.findByRole('button', { name: 'Skip track' }));
    await waitFor(() => expect(built()).toBe(2));
    await wait(400);
    expect(built()).toBe(2);
    expect(prepared).toEqual([0, 1]);
  }, 10_000);

  it('a failure that lands mid-drag still shows, and only Retry resumes, once (RF-188, round 6)', async () => {
    // Start's own provider start fails 300 ms in, while a finger is dragging.
    const { slider, prepared, built } = await startTwoTracksWithFailures([1], 300);
    fireEvent.pointerDown(slider, { clientX: 20_000, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 60_000, buttons: 1, pointerId: 1 });
    await screen.findByRole('heading', { name: 'Playback stopped' }); // shows under the finger
    fireEvent.pointerMove(slider, { clientX: 70_000, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(slider, { clientX: 70_000, pointerId: 1 });
    await wait(300);
    expect(built()).toBe(1); // the release moved the clock only
    expect(slider.getAttribute('aria-valuenow')).toBe('70000');
    fireEvent.click(screen.getByRole('button', { name: 'Retry playback' }));
    await waitFor(() => expect(built()).toBe(2));
    await wait(400);
    expect(built()).toBe(2); // one resume, nothing pending behind it
    expect(prepared).toEqual([0, 0]);
  }, 10_000);

  it('a tap held in a silence gap starts nothing until release, then one adapter (RF-188)', async () => {
    // Track 1 0:00-1:30, a gap, track 2 from 2:00; the class runs to 3:00.
    const gapped = {
      ...payload,
      class: { ...payload.class, timelineMode: 'free' as const, totalDurationMs: 180_000 },
      tracks: [
        { ...activeTrack, track: { ...activeTrack.track, durationMs: 90_000 } },
        {
          ...activeTrack,
          classTrackId: '00000000-0000-4000-8000-0000000000b2',
          position: 1,
          startOffsetMs: 120_000,
          track: { ...activeTrack.track, id: 'tr-2', title: 'Second Track', durationMs: 60_000 },
        },
      ],
    } satisfies RunPayload;
    let built = 0;
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => {
      built++;
      return workingAdapter();
    });
    render(<LiveMode payload={gapped} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    for (let i = 0; i < 3; i++) fireEvent.keyDown(slider, { key: 'PageUp' }); // 1:30
    for (let i = 0; i < 3; i++) fireEvent.keyDown(slider, { key: 'ArrowRight' }); // 1:45, in the gap
    await waitFor(() => expect(screen.getAllByText('Silence').length).toBeGreaterThan(0));
    const before = built;
    fireEvent.pointerDown(slider, { clientX: 150_000, pointerId: 1 }); // inside track 2
    await wait(300); // several frames while the finger is down
    expect(built).toBe(before);
    expect(slider.getAttribute('aria-valuenow')).toBe('120000'); // not clamped to the gap
    fireEvent.pointerUp(slider, { clientX: 150_000, pointerId: 1 });
    await waitFor(() => expect(built).toBe(before + 1));
    await wait(300);
    expect(built).toBe(before + 1);
  }, 10_000);

  it('a still tap held in a gap past the 10 s watchdog still starts one adapter, on release (RF-188 round 4)', async () => {
    // Track 1 0:00-1:30, a gap, track 2 from 2:00; the class runs to 3:00.
    const gapped = {
      ...payload,
      class: { ...payload.class, timelineMode: 'free' as const, totalDurationMs: 180_000 },
      tracks: [
        { ...activeTrack, track: { ...activeTrack.track, durationMs: 90_000 } },
        {
          ...activeTrack,
          classTrackId: '00000000-0000-4000-8000-0000000000b2',
          position: 1,
          startOffsetMs: 120_000,
          track: { ...activeTrack.track, id: 'tr-2', title: 'Second Track', durationMs: 60_000 },
        },
      ],
    } satisfies RunPayload;
    let built = 0;
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => {
      built++;
      return workingAdapter();
    });
    render(<LiveMode payload={gapped} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    for (let i = 0; i < 3; i++) fireEvent.keyDown(slider, { key: 'PageUp' }); // 1:30
    for (let i = 0; i < 3; i++) fireEvent.keyDown(slider, { key: 'ArrowRight' }); // 1:45, in the gap
    await waitFor(() => expect(screen.getAllByText('Silence').length).toBeGreaterThan(0));
    const before = built;
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(slider, { clientX: 150_000, pointerId: 1 }); // inside track 2
      // The watchdog lets the clock run at 10 s; the coordinator still waits.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(11_000);
      });
      expect(built).toBe(before);
    } finally {
      vi.useRealTimers();
    }
    fireEvent.pointerUp(slider, { clientX: 150_000, pointerId: 1 });
    await waitFor(() => expect(built).toBe(before + 1));
    await wait(300);
    expect(built).toBe(before + 1);
  }, 10_000);

  it('after a playback error, Retry still resumes music, once (round 5)', async () => {
    const { prepared, built } = await startTwoTracksWithFailures([1]);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry music' }));
    await waitFor(() => expect(built()).toBe(2));
    await wait(400);
    expect(built()).toBe(2);
    expect(prepared).toEqual([0, 0]);
  }, 10_000);

  it('after a playback error, strip taps, drags and arrow keys move only the clock (round 5)', async () => {
    const { slider, built } = await startTwoTracksWithFailures([1]);
    await screen.findByRole('button', { name: 'Retry music' });
    fireEvent.pointerDown(slider, { clientX: 100_000, pointerId: 1 });
    fireEvent.pointerUp(slider, { clientX: 100_000, pointerId: 1 });
    expect(slider.getAttribute('aria-valuenow')).toBe('90000'); // the tap jumps to track 2
    fireEvent.pointerDown(slider, { clientX: 20_000, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 40_000, buttons: 1, pointerId: 1 });
    await wait(250);
    fireEvent.pointerMove(slider, { clientX: 60_000, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(slider, { clientX: 60_000, pointerId: 1 });
    expect(slider.getAttribute('aria-valuenow')).toBe('60000');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuenow')).toBe('65000');
    await wait(400);
    expect(built()).toBe(1); // no resume and no provider start
    expect(screen.getByRole('button', { name: 'Retry music' })).toBeTruthy();
  }, 10_000);

  it('in a playback error, a keyboard seek on the timeline moves only the clock (round 3 item 4)', async () => {
    let built = 0;
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => {
      built++;
      const adapter = workingAdapter();
      if (built === 2) adapter.prepare = () => Promise.reject(new Error('widget failed'));
      return adapter;
    });
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    fireEvent.keyDown(slider, { key: 'Home' }); // this start fails
    await screen.findByRole('button', { name: 'Retry music' });
    expect(built).toBe(2);
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    await wait(400);
    expect(built).toBe(2); // no resume: only Retry resumes from an error
    expect(screen.getByRole('button', { name: 'Retry music' })).toBeTruthy();
    expect(slider.getAttribute('aria-valuenow')).toBe('5000');
  }, 10_000);

  it('after the class end, a release is sent again, as one logged seek (round 3 item 3)', async () => {
    sessionStorage.setItem(PLAYBACK_TIMING_KEY, '1');
    resetPlaybackTimingForTests();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const { slider } = await startWithRealtimeProvider();
      // Keyboard End sends the class end; the run ends.
      fireEvent.keyDown(slider, { key: 'End' });
      await screen.findByRole('button', { name: 'Play' });
      fireEvent.pointerDown(slider, { clientX: 170_000, pointerId: 1 });
      fireEvent.pointerMove(slider, { clientX: 180_000, buttons: 1, pointerId: 1 });
      fireEvent.pointerUp(slider, { clientX: 180_000, pointerId: 1 });
      const lines: string[] = info.mock.calls.map((call: unknown[]) => String(call[0]));
      expect(lines.filter((line) => / seek-sent @\d+ms ms=180000$/.test(line))).toHaveLength(2);
    } finally {
      info.mockRestore();
      sessionStorage.removeItem(PLAYBACK_TIMING_KEY);
      resetPlaybackTimingForTests();
    }
  }, 10_000);

  it('an error during a tap never turns the release into an automatic resume (RF-185)', async () => {
    // Start's provider start fails 300 ms in, while a tap is held.
    const { slider, built } = await startTwoTracksWithFailures([1], 300);
    fireEvent.pointerDown(slider, { clientX: 100_000, pointerId: 1 }); // track 2 starts at 1:30
    await screen.findByRole('button', { name: 'Retry music' });
    expect(built()).toBe(1);
    fireEvent.pointerUp(slider, { clientX: 100_000, pointerId: 1 });
    await wait(400);
    expect(built()).toBe(1); // no automatic resume
    expect(screen.getByRole('button', { name: 'Retry music' })).toBeTruthy();
    expect(slider.getAttribute('aria-valuenow')).toBe('90000'); // the clock still moved
  }, 10_000);

  it('a tap with sub-pixel or small jitter inside the window sends one provider seek (RF-185)', async () => {
    const { adapters, slider } = await startWithRealtimeProvider();
    fireEvent.pointerDown(slider, { clientX: 90_000, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 90_000.4, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(slider, { clientX: 90_002, buttons: 1, pointerId: 1 }); // another ms, inside the slop
    await wait(60);
    fireEvent.pointerUp(slider, { clientX: 90_002, pointerId: 1 });
    await wait(400);
    expect(adapters).toHaveLength(2);
  }, 10_000);

  it('after Retry, a same-position tap reaches the replacement coordinator (RF-185)', async () => {
    let built = 0;
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => {
      built++;
      const adapter = workingAdapter();
      // The keyboard seek's start fails; Start, Retry and later starts work.
      if (built === 2) adapter.prepare = () => Promise.reject(new Error('widget failed'));
      return adapter;
    });
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    // A discrete seek (keyboard Home) fires 0:00 to the first coordinator and
    // its start fails at once: Live offers Retry, which builds a new one.
    fireEvent.keyDown(slider, { key: 'Home' });
    for (let i = 0; i < 20 && !screen.queryByRole('button', { name: 'Retry music' }); i++)
      await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Retry music' }));
    expect(built).toBe(3);
    // A tap at the pixel the old coordinator was sent: the new one must get it.
    fireEvent.pointerDown(slider, { clientX: 0, pointerId: 1 });
    fireEvent.pointerUp(slider, { clientX: 0, pointerId: 1 });
    await waitFor(() => expect(built).toBe(4));
  }, 10_000);

  it('a pointercancel after the release starts nothing more (RF-185)', async () => {
    const { adapters, slider } = await startWithRealtimeProvider();
    fireEvent.pointerDown(slider, { clientX: 90_000, pointerId: 1 });
    await wait(60);
    fireEvent.pointerUp(slider, { clientX: 90_000, pointerId: 1 });
    fireEvent.pointerCancel(slider, { pointerId: 1 });
    await wait(400);
    expect(adapters).toHaveLength(2);
  }, 10_000);

  it('quick timeline taps over slow starts never show Paused or the Play button (RF-186)', async () => {
    const made: PlaybackAdapter[] = [];
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection]);
    vi.mocked(soundcloudAdapterFactory).mockImplementation(() => {
      const adapter = workingAdapter();
      const prepare = adapter.prepare.bind(adapter);
      // A slow queue load, so later taps cancel starts still in flight.
      adapter.prepare = (entry, window) =>
        new Promise((resolve) => setTimeout(resolve, 150)).then(() => prepare(entry, window));
      made.push(adapter);
      return adapter;
    });
    render(<LiveMode payload={payload} onExit={() => {}} />);
    await screen.findByRole('list', { name: 'Track playback check' });
    fireEvent.click(screen.getByRole('button', { name: 'Start class' }));
    await screen.findByRole('button', { name: 'Pause' });
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180_000,
      left: 0,
      right: 180_000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const expectNotPaused = () => {
      expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
      expect(screen.queryByText('Paused')).toBeNull();
    };
    for (const x of [30_000, 70_000, 120_000, 150_000]) {
      fireEvent.pointerDown(slider, { clientX: x, pointerId: 1 });
      await wait(40);
      fireEvent.pointerUp(slider, { clientX: x, pointerId: 1 });
      expectNotPaused();
      await wait(80);
      expectNotPaused();
    }
    await waitFor(() => expect(screen.getByText(/^Now teaching/)).toBeTruthy(), {
      timeout: 3_000,
    });
    expectNotPaused();
    // Start + one start per tap, the in-flight ones cancelled by the next tap.
    expect(made).toHaveLength(5);
  }, 10_000);

  it('logs each Pause/Play activation and the status sequence under ?playback-timing=1 (RF-186)', async () => {
    sessionStorage.setItem(PLAYBACK_TIMING_KEY, '1');
    resetPlaybackTimingForTests();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const { slider } = await startWithRealtimeProvider();
      fireEvent.pointerDown(slider, { clientX: 90_000, pointerId: 1 });
      fireEvent.pointerUp(slider, { clientX: 90_000, pointerId: 1 });
      // The tap's start is still in flight, so the button reads "Pause start".
      fireEvent.click(screen.getByRole('button', { name: /^Pause/ }));
      const lines: string[] = info.mock.calls.map((call: unknown[]) => String(call[0]));
      const live = lines.filter((line) => line.startsWith('[ritmo live] timing '));
      expect(live.some((line) => / status @\d+ms idle$/.test(line))).toBe(true);
      expect(live.filter((line) => / seek-sent @\d+ms ms=0$/.test(line))).toHaveLength(1);
      expect(
        live.some((line) =>
          / toggle-pause @\d+ms click pointer=\S+ \S+ x=\d+ y=\d+ status=/.test(line),
        ),
      ).toBe(true);
      expect(live.at(-1)).toMatch(/ status @\d+ms paused$/);
      expect(
        lines.some((line) => line.startsWith('[ritmo live-timeline] timing pointer-down')),
      ).toBe(true);
    } finally {
      info.mockRestore();
      sessionStorage.removeItem(PLAYBACK_TIMING_KEY);
      resetPlaybackTimingForTests();
    }
  }, 10_000);

  it('seeks the virtual clock from the timeline (keyboard)', async () => {
    await renderLive();
    // The transport scrubber replaces the old plain range input.
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    const transport = screen.getByRole('region', { name: 'Live transport' });
    expect(transport.contains(slider)).toBe(true);
    const strip = slider.closest('.col-span-full');
    expect(strip?.className).toContain('min-w-0');
    expect(slider.parentElement?.className).toContain('min-w-0');
    // Clock starts at 0:00 / 3:00; a right-arrow nudges +5s.
    expect(screen.getByText('0:00 / 3:00')).toBeTruthy();
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(screen.getByText('0:05 / 3:00')).toBeTruthy();
    expect(slider.getAttribute('aria-valuenow')).toBe('5000');
  });

  it('drags the playhead through every move and only settles on release (SPC-16)', async () => {
    await renderLive();
    const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      width: 180000,
      left: 0,
      right: 180000,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerDown(slider, { clientX: 30000, pointerId: 1 });
    expect(slider.getAttribute('aria-valuenow')).toBe('0'); // a tap here would jump to track 1
    fireEvent.pointerMove(slider, { clientX: 60000, buttons: 1, pointerId: 1 });
    expect(slider.getAttribute('aria-valuenow')).toBe('60000');
    fireEvent.pointerMove(slider, { clientX: 90000, buttons: 1, pointerId: 1 });
    expect(slider.getAttribute('aria-valuenow')).toBe('90000');
    // The header readout mirrors the same position once released.
    fireEvent.pointerUp(slider, { clientX: 90000, pointerId: 1 });
    expect(screen.getByText('1:30 / 3:00')).toBeTruthy();
  });

  it('keeps the timeline ticking every frame during playback (SPC-18)', async () => {
    await renderLive();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }));
      const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
      act(() => {
        vi.advanceTimersByTime(16);
      });
      const afterOneFrame = Number(slider.getAttribute('aria-valuenow'));
      expect(afterOneFrame).toBeGreaterThan(0);
      act(() => {
        vi.advanceTimersByTime(300);
      });
      const afterMoreFrames = Number(slider.getAttribute('aria-valuenow'));
      expect(afterMoreFrames).toBeGreaterThan(afterOneFrame);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resumes from the exact pause position, not a stale throttled one (SPC-18 endSegment flush)', async () => {
    await renderLive();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }));
      // Advance well under the ~200ms display-throttle window, then pause —
      // without the endSegment flush, the throttled readout (and a resume)
      // would be stuck at the last flush instead of this exact position.
      act(() => {
        vi.advanceTimersByTime(80);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
      expect(screen.getByText('0:00 / 3:00')).toBeTruthy(); // fmt() rounds to whole seconds
      const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
      const pausedAt = Number(slider.getAttribute('aria-valuenow'));
      expect(pausedAt).toBeGreaterThanOrEqual(79);
      expect(pausedAt).toBeLessThanOrEqual(81);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('trackIndexAt', () => {
  const threeTracks = {
    ...payload,
    tracks: [trackAt(0), trackAt(60000), trackAt(120000)],
  } satisfies RunPayload;

  it('returns -1 for an empty class', () => {
    expect(trackIndexAt({ ...payload, tracks: [] }, 0)).toBe(-1);
  });

  it('selects the last track whose start offset has been reached', () => {
    expect(trackIndexAt(threeTracks, 0)).toBe(0);
    expect(trackIndexAt(threeTracks, 59999)).toBe(0);
    expect(trackIndexAt(threeTracks, 60000)).toBe(1);
    expect(trackIndexAt(threeTracks, 130000)).toBe(2);
  });

  it('clamps to the first track before its start offset', () => {
    const delayed = { ...payload, tracks: [trackAt(5000), trackAt(60000)] } satisfies RunPayload;
    expect(trackIndexAt(delayed, 0)).toBe(0);
  });
});

describe('liveSectionAt', () => {
  const sections = [
    { id: '11111111-1111-4111-8111-111111111111', type: 'warm_up', startOffsetMs: 0 },
    { id: '22222222-2222-4222-8222-222222222222', type: 'sprint', startOffsetMs: 60000 },
    { id: '33333333-3333-4333-8333-333333333333', type: 'cool_down', startOffsetMs: 150000 },
  ] satisfies RunPayload['sections'];

  it('returns null when the class has no sections', () => {
    expect(liveSectionAt([], 0)).toBeNull();
  });

  it('returns null before the first section starts', () => {
    const delayed = [
      { id: '44444444-4444-4444-8444-444444444444', type: 'sprint', startOffsetMs: 5000 },
    ] satisfies RunPayload['sections'];
    expect(liveSectionAt(delayed, 0)).toBeNull();
  });

  it('selects the last section whose start has been reached, with the next ahead', () => {
    expect(liveSectionAt(sections, 0)).toEqual({
      type: 'warm_up',
      next: { type: 'sprint', inMs: 60000 },
    });
    expect(liveSectionAt(sections, 59999)).toEqual({
      type: 'warm_up',
      next: { type: 'sprint', inMs: 1 },
    });
    expect(liveSectionAt(sections, 60000)).toEqual({
      type: 'sprint',
      next: { type: 'cool_down', inMs: 90000 },
    });
  });

  it('leaves no next section once the final band is active', () => {
    expect(liveSectionAt(sections, 150000)).toEqual({ type: 'cool_down', next: null });
  });

  it('resolves correctly even when sections arrive unsorted', () => {
    const unsorted = [
      { id: '22222222-2222-4222-8222-222222222222', type: 'sprint', startOffsetMs: 60000 },
      { id: '11111111-1111-4111-8111-111111111111', type: 'warm_up', startOffsetMs: 0 },
    ] satisfies RunPayload['sections'];
    expect(liveSectionAt(unsorted, 30000)).toEqual({
      type: 'warm_up',
      next: { type: 'sprint', inMs: 30000 },
    });
  });
});

describe('LiveMode section indicator', () => {
  const sectionedPayload = {
    ...payload,
    sections: [
      { id: '11111111-1111-4111-8111-111111111111', type: 'warm_up', startOffsetMs: 0 },
      { id: '22222222-2222-4222-8222-222222222222', type: 'sprint', startOffsetMs: 60000 },
    ],
  } satisfies RunPayload;

  it('shows the current section and a countdown to the next, in both views', async () => {
    await renderLive(sectionedPayload);

    // The accessible content is real text in reading order (sr-only framing + the
    // visible label/countdown), so AT gets the current section AND what's next.
    expect(screen.getByText('Current section:')).toBeTruthy();
    expect(screen.getByText('Warm-up')).toBeTruthy();
    expect(screen.getByText(/Sprint in 1:00/)).toBeTruthy();

    // View-independent: it persists in Full List.
    fireEvent.click(screen.getByRole('tab', { name: 'Full List' }));
    expect(screen.getByText('Current section:')).toBeTruthy();
    expect(screen.getByText('Warm-up')).toBeTruthy();
  });

  it('renders no section indicator when the class has no sections', async () => {
    await renderLive();
    expect(screen.queryByText('Current section:')).toBeNull();
  });
});

describe('LiveMode wake-lock status chip', () => {
  function setWakeLock(value: unknown) {
    Object.defineProperty(navigator, 'wakeLock', { value, configurable: true });
  }
  /** A wake lock whose request resolves a sentinel — enough for the held state. */
  function fakeWakeLock() {
    const sentinel = { release: vi.fn(async () => {}), addEventListener: () => {} };
    return { request: vi.fn(async () => sentinel) };
  }
  afterEach(() => setWakeLock(undefined));

  it('hides the chip at rest — the wake lock is only promised while running', async () => {
    setWakeLock(fakeWakeLock());
    // renderLive enters prompter-only (not yet playing), so nothing is held.
    await renderLive();
    expect(screen.queryByText('Screen awake')).toBeNull();
    expect(screen.queryByText('Screen may dim')).toBeNull();
  });

  it('states the screen is awake while playing when the lock is held', async () => {
    setWakeLock(fakeWakeLock());
    await renderLive();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(await screen.findByText('Screen awake')).toBeTruthy();
  });

  it('warns the screen may dim while playing when wake lock is unavailable', async () => {
    // No wake-lock API (older Safari) or a denied request both land here — the
    // instructor-facing consequence is the same, so the chip states it plainly.
    setWakeLock(undefined);
    await renderLive();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(await screen.findByText('Screen may dim')).toBeTruthy();
  });
});

describe('lastAtOrBefore', () => {
  const ev = (atMs: number): TimelineEvent => ({
    atMs,
    kind: 'cue',
    text: `@${atMs}`,
    color: null,
    intensity: null,
    beat: null,
    bar: null,
  });
  // Includes a tie at 1000 to confirm the last-of-equals behavior current/next rely on.
  const events = [ev(1000), ev(1000), ev(2000), ev(5000)];

  it('returns -1 before the first event', () => {
    expect(lastAtOrBefore(events, 999)).toBe(-1);
  });

  it('returns the last index of an equal run on a tie', () => {
    expect(lastAtOrBefore(events, 1000)).toBe(1);
  });

  it('returns the last event at or before the time between events', () => {
    expect(lastAtOrBefore(events, 1500)).toBe(1);
    expect(lastAtOrBefore(events, 2000)).toBe(2);
  });

  it('returns the final index past the last event, leaving no next', () => {
    const i = lastAtOrBefore(events, 10000);
    expect(i).toBe(3);
    expect(i + 1 < events.length).toBe(false);
  });

  it('handles an empty event list', () => {
    expect(lastAtOrBefore([], 0)).toBe(-1);
  });
});

describe('Live browser authorization gate', () => {
  it('checks Apple consent before even a later mixed-provider track, and rejects expiry on Start', async () => {
    const apple = {
      ...activeTrack,
      classTrackId: 'later-apple',
      position: 1,
      startOffsetMs: 180000,
      providerRefs: [
        { provider: 'apple_music' as const, providerTrackId: 'apple-id', providerUri: null },
      ],
    };
    vi.mocked(listConnections).mockResolvedValue([soundcloudConnection, appleMusicConnection]);
    const instance = {
      isAuthorized: false,
      unauthorize: vi.fn(async () => {}),
      authorize: vi.fn(async () => {
        instance.isAuthorized = true;
        return 'music-user-token';
      }),
    };
    vi.mocked(prepareAppleMusic).mockResolvedValue(
      instance as unknown as Awaited<ReturnType<typeof prepareAppleMusic>>,
    );
    render(
      <LiveMode
        payload={{
          ...payload,
          tracks: [activeTrack, apple],
          class: { ...payload.class, totalDurationMs: 360000 },
        }}
        onExit={() => {}}
      />,
    );
    await screen.findByText('Selected: Apple Music');
    expect(screen.getByRole('heading', { name: 'Check Apple Music to start' })).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Start class' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check Apple Music authorization' }));
    const consent = await screen.findByRole('button', { name: 'Authorize Apple Music' });
    expect(instance.authorize).not.toHaveBeenCalled();
    expect(soundcloudAdapterFactory).not.toHaveBeenCalled();
    fireEvent.click(consent);
    expect(instance.authorize).toHaveBeenCalledOnce();
    await waitFor(() => expect(start.disabled).toBe(false));
    instance.isAuthorized = false;
    fireEvent.click(start);
    expect(soundcloudAdapterFactory).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('button', { name: 'Start class' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Run without music' }));
    expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
  });
});

it('requires an explicit Spotify activation tap before starting a mixed-provider class', async () => {
  const spotify = {
    ...activeTrack,
    classTrackId: 'later-spotify',
    position: 1,
    startOffsetMs: 180000,
    providerRefs: [
      { provider: 'spotify' as const, providerTrackId: 'spotify-id', providerUri: null },
    ],
  };
  vi.mocked(listConnections).mockResolvedValue([
    { ...soundcloudConnection, provider: 'spotify', scope: 'streaming' },
  ]);
  const activateElement = vi.fn().mockResolvedValue(undefined);
  const player = {
    activateElement,
  } as unknown as import('../lib/spotify-playback.js').SpotifyPlayer;
  vi.mocked(getSpotifyPlayback).mockResolvedValue({ player, deviceId: 'qa' });
  render(
    <LiveMode
      payload={{
        ...payload,
        tracks: [activeTrack, spotify],
        class: { ...payload.class, totalDurationMs: 360000 },
      }}
      onExit={() => {}}
    />,
  );
  await screen.findByText('Selected: Spotify');
  expect(screen.getByRole('heading', { name: 'Check Spotify to start' })).toBeTruthy();
  const start = screen.getByRole('button', { name: 'Start class' }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare Spotify playback' }));
  const enable = await screen.findByRole('button', { name: 'Enable Spotify playback' });
  expect(activateElement).not.toHaveBeenCalled();
  expect(soundcloudAdapterFactory).not.toHaveBeenCalled();
  fireEvent.click(enable);
  expect(activateElement).toHaveBeenCalledOnce();
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.click(start);
  await waitFor(() => expect(soundcloudAdapterFactory).toHaveBeenCalledOnce());
});

function teachingCue(
  id: string,
  text: string,
  anchorMs: number,
  overrides: Partial<RunPayloadTrackEntry['cues'][number]> = {},
): RunPayloadTrackEntry['cues'][number] {
  return {
    id,
    anchorMs,
    beat: 4,
    bar: 2,
    text,
    color: null,
    durationMs: 15_000,
    bpm: 96,
    intensity: 'easy',
    position: 0,
    ...overrides,
  };
}

function seekTo(ms: number, totalMs: number) {
  const slider = screen.getByRole('slider', { name: 'Seek class timeline' });
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
    width: totalMs,
    left: 0,
    right: totalMs,
    top: 0,
    bottom: 40,
    height: 40,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
  // A drag commits the exact time; a tap would jump to the track start (RF-188).
  const from = ms >= 10_000 ? ms - 10_000 : ms + 10_000;
  fireEvent.pointerDown(slider, { clientX: from, pointerId: 1 });
  fireEvent.pointerMove(slider, { clientX: ms, buttons: 1, pointerId: 1 });
  fireEvent.pointerUp(slider, { clientX: ms, pointerId: 1 });
}

/** Used font size from the inline clamp or rem the element actually ships. */
function usedFontPx(node: HTMLElement, viewportPx: number): number {
  const raw = node.getAttribute('style') ?? '';
  // jsdom drops `cqi` from the CSSOM, so the element also carries the formula.
  const fontSize =
    node.dataset.countdownSize ||
    /font-size:\s*([^;]+)/i.exec(raw)?.[1]?.trim() ||
    node.style.fontSize;
  const cqi = /^clamp\(([0-9.]+)rem,\s*([0-9.]+)cqi,\s*([0-9.]+)rem\)$/.exec(fontSize);
  if (cqi) {
    const min = Number(cqi[1]) * 16;
    const max = Number(cqi[3]) * 16;
    const preferred = (Number(cqi[2]) / 100) * teachingCountdownContentPx(viewportPx);
    return Math.min(max, Math.max(min, preferred));
  }
  const clamp = /^clamp\(([0-9.]+)rem,\s*([0-9.]+)vw,\s*([0-9.]+)rem\)$/.exec(fontSize);
  if (clamp) {
    const min = Number(clamp[1]) * 16;
    const max = Number(clamp[3]) * 16;
    const preferred = (Number(clamp[2]) / 100) * viewportPx;
    return Math.min(max, Math.max(min, preferred));
  }
  const rem = /^([0-9.]+)rem$/.exec(fontSize);
  if (rem) return Number(rem[1]) * 16;
  throw new Error(`unmeasured font-size "${fontSize}"`);
}

describe('Cue-by-Cue teaching reading', () => {
  const totalMs = 180_000;
  const trackNote = 'Stay heavy through the corner and breathe.';
  const cueNote = 'Keep the shoulders soft and long.';
  const leftLeg: RunPayload = {
    ...payload,
    class: { ...payload.class, totalDurationMs: totalMs },
    tracks: [
      {
        ...activeTrack,
        displayBpm: 128,
        intensity: 'mod',
        notes: trackNote,
        cues: [
          {
            ...teachingCue('00000000-0000-4000-8000-0000000000c1', 'Left Leg Lead', 0, {
              position: 1,
              intensity: 'easy',
              bpm: 96,
              durationMs: 15_000,
            }),
            note: cueNote,
          },
          teachingCue('00000000-0000-4000-8000-0000000000c2', 'Right Leg Lead', 48_000, {
            position: 0,
            intensity: 'open',
            bpm: 110,
            durationMs: 48_000,
          }),
        ],
      },
    ],
  } as RunPayload;

  function heroName() {
    return document.querySelector('[data-teaching="hero-name"]') as HTMLElement | null;
  }
  function countdown() {
    return document.querySelector('[data-teaching="countdown"]') as HTMLElement | null;
  }
  function scale() {
    return document.querySelector('[data-teaching="hold-scale"]') as HTMLElement | null;
  }
  function playhead() {
    return document.querySelector('[data-teaching="hold-playhead"]') as HTMLElement | null;
  }

  it('counts the stored hold, including the gap after it, and keeps that countdown the largest clock', async () => {
    await renderLive(leftLeg);
    const focal = document.querySelector('[data-live-region="focal"]') as HTMLElement;
    expect(heroName()?.textContent).toBe('Left Leg Lead');
    expect(countdown()?.textContent).toBe('15s');
    expect(countdown()?.textContent?.endsWith('s')).toBe(true);
    expect(countdown()?.dataset.countdownSize).toBe('clamp(2.75rem, 18cqi, 6.5rem)');
    expect(countdown()?.className).toContain('whitespace-nowrap');
    const nextCue = within(focal).getByText('Right Leg Lead');
    expect(nextCue.className).toContain('break-words');
    expect(nextCue.className).not.toContain('truncate');
    for (const viewport of [320, 390]) {
      const fontPx = usedFontPx(countdown()!, viewport);
      const fitted = fontPx * '14.8s'.length * 0.62;
      expect(fitted).toBeLessThanOrEqual(teachingCountdownContentPx(viewport));
    }
    expect(scale()?.dataset.scaleMs).toBe('15000');
    expect(playhead()?.dataset.filledMs).toBe('0');
    expect(playhead()?.style.width).toBe('0%');

    seekTo(20_000, totalMs);
    expect(heroName()?.textContent).toBe('Left Leg Lead');
    expect(countdown()?.textContent).toBe('0s');
    expect(countdown()?.textContent).not.toMatch(/0:28|0:00|—|28s|0:48/);
    expect(scale()?.dataset.scaleMs).toBe('15000');
    expect(playhead()?.dataset.filledMs).toBe('15000');
    expect(playhead()?.style.width).toBe('100%');
    expect(within(focal).getByLabelText('Time to next cue').textContent).toBe('0:28');
    expect(countdown()).not.toBe(within(focal).getByLabelText('Time to next cue'));

    seekTo(10_000, totalMs);
    expect(countdown()?.textContent).toBe('5s');
    expect(Number(playhead()?.dataset.filledMs) / Number(scale()?.dataset.scaleMs)).toBeCloseTo(
      10 / 15,
    );
    expect(scale()?.dataset.scaleMs).toBe('15000');

    const beat = document.querySelector('[data-teaching="beat-count"]') as HTMLElement;
    const trackLeft = document.querySelector('[data-teaching="track-left"]') as HTMLElement;
    const nextGap = within(focal).getByLabelText('Time to next cue') as HTMLElement;
    for (const viewport of [390, 1024, 1280, 1440]) {
      const size = usedFontPx(countdown()!, viewport);
      expect(size).toBeGreaterThan(usedFontPx(trackLeft, viewport));
      expect(size).toBeGreaterThan(usedFontPx(nextGap, viewport));
      expect(size).toBeGreaterThan(usedFontPx(beat, viewport));
    }
  });

  it('shows 1.5s and a 400ms remainder as cue seconds, not the track clock', async () => {
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000e1', 'Half', 0, {
              durationMs: 1_500,
            }),
          ],
        },
      ],
    });
    expect(countdown()?.textContent).toBe('1.5s');

    cleanup();
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000e2', 'Short', 0, {
              durationMs: 15_000,
            }),
          ],
        },
      ],
    });
    seekTo(14_600, payload.class.totalDurationMs);
    expect(countdown()?.textContent).toBe('0.4s');
    expect(countdown()?.textContent).not.toBe('0:00');
  });

  it('rounds a mid-hold remainder to one decimal instead of the raw clock', async () => {
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000e3', 'Hold', 0, {
              durationMs: 15_000,
            }),
          ],
        },
      ],
    });
    seekTo(213, payload.class.totalDurationMs);
    expect(countdown()?.textContent).toBe('14.8s');
    expect(countdown()?.textContent).not.toMatch(/14\.787/);
  });

  it('shifts the same hold by the second track startOffsetMs', async () => {
    const total = 240_000;
    const second: RunPayload = {
      ...payload,
      class: { ...payload.class, totalDurationMs: total },
      tracks: [
        {
          ...activeTrack,
          track: { ...activeTrack.track, durationMs: 60_000 },
          cues: [],
        },
        {
          ...activeTrack,
          classTrackId: '00000000-0000-4000-8000-0000000000f2',
          position: 1,
          startOffsetMs: 60_000,
          displayBpm: 128,
          track: {
            ...activeTrack.track,
            id: '00000000-0000-4000-8000-0000000000f3',
            title: 'Second Track',
            durationMs: 180_000,
          },
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000f4', 'Left Leg Lead', 0, {
              durationMs: 15_000,
              bpm: 96,
            }),
          ],
        },
      ],
    };
    await renderLive(second);
    seekTo(10_000, total);
    expect(heroName()?.textContent ?? '').not.toBe('Left Leg Lead');
    // Track 1 has no cues, so track 2's cue is only previewed as Next.
    for (const node of screen.getAllByText('Left Leg Lead')) {
      expect(node.getAttribute('data-teaching')).not.toBe('hero-name');
    }

    seekTo(70_000, total);
    expect(heroName()?.textContent).toBe('Left Leg Lead');
    expect(countdown()?.textContent).toBe('5s');
  });

  it('drops every empty readout from the focal card instead of printing a dash', async () => {
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000a6', 'Climb now', 0, {
              durationMs: null,
              bpm: null,
              intensity: null,
            }),
            teachingCue('00000000-0000-4000-8000-0000000000a7', 'Recover', 48_000, {
              durationMs: null,
              bpm: null,
              intensity: null,
              position: 1,
            }),
          ],
        },
      ],
    });
    const focal = document.querySelector('[data-live-region="focal"]') as HTMLElement;
    expect(heroName()?.textContent).toBe('Climb now');
    expect(focal.textContent).not.toContain('—');
    expect(countdown()).toBeNull();
    expect(focal.querySelector('[data-teaching="hero-effort"]')).toBeNull();
    expect(focal.querySelector('[data-teaching="hero-bpm"]')).toBeNull();
    expect(within(focal).getByText('Recover')).toBeTruthy();

    const comingUp = screen.getByRole('list', { name: 'Coming up' });
    expect(screen.getByText('Coming up', { selector: 'p' })).toBeTruthy();
    expect(comingUp.textContent).toBe('Recover');
  });

  it('keeps the hero and drops the countdown and scale when durationMs is unset', async () => {
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          displayBpm: 128,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000a8', 'Left Leg Lead', 0, {
              durationMs: null,
            }),
            teachingCue('00000000-0000-4000-8000-0000000000a9', 'Later', 48_000, {
              durationMs: 10_000,
              position: 1,
            }),
          ],
        },
      ],
    });
    seekTo(10_000, totalMs);
    expect(heroName()?.textContent).toBe('Left Leg Lead');
    expect(countdown()).toBeNull();
    expect(playhead()).toBeNull();
    expect(scale()).toBeNull();
  });

  it('gives the hero to the next anchor when a hold runs past it', async () => {
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000b1', 'First', 0, {
              durationMs: 60_000,
              position: 0,
            }),
            teachingCue('00000000-0000-4000-8000-0000000000b2', 'Second', 20_000, {
              durationMs: 15_000,
              position: 1,
            }),
          ],
        },
      ],
    });
    seekTo(10_000, totalMs);
    expect(heroName()?.textContent).toBe('First');
    seekTo(20_000, totalMs);
    expect(heroName()?.textContent).toBe('Second');
    expect(heroName()?.textContent).not.toBe('First');
  });

  it('heroes the reached cue, never a placed move or a later position', async () => {
    const identity: RunPayload = {
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000d1', 'Now', 0, {
              position: 1,
              durationMs: 15_000,
              bpm: 96,
            }),
            teachingCue('00000000-0000-4000-8000-0000000000d2', 'Later', 48_000, {
              position: 0,
              durationMs: 12_000,
              bpm: 80,
            }),
          ],
          moves: [
            {
              id: '00000000-0000-4000-8000-0000000000d3',
              anchorMs: 5_000,
              beat: 1,
              bar: 2,
              name: 'Squat',
              intensity: 'hard',
            },
          ],
        },
      ],
    };
    await renderLive(identity);
    expect(heroName()?.textContent).toBe('Now');
    const upcoming = screen.getByRole('list', { name: 'Coming up' });
    expect(within(upcoming).getByText('Later')).toBeTruthy();
    expect(within(upcoming).queryByText('Squat')).toBeNull();
    expect(within(upcoming).queryByText('Now')).toBeNull();
    expect(within(upcoming).getByText('80')).toBeTruthy();
    expect(within(upcoming).getByText('12s')).toBeTruthy();

    seekTo(5_000, totalMs);
    expect(heroName()?.textContent).toBe('Now');
    expect(within(screen.getByRole('list', { name: 'Coming up' })).queryByText('Squat')).toBeNull();

    seekTo(15_000, totalMs);
    expect(heroName()?.textContent).toBe('Now');
    expect(heroName()?.textContent).not.toBe('Later');

    seekTo(20_000, totalMs);
    expect(heroName()?.textContent).toBe('Now');

    seekTo(48_000, totalMs);
    expect(heroName()?.textContent).toBe('Later');
  });

  it('does not hero a cue before its anchor', async () => {
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000d4', 'Not yet', 30_000, {
              position: 0,
            }),
          ],
        },
      ],
    });
    expect(heroName()).toBeNull();
    expect(countdown()).toBeNull();
    expect(screen.getByRole('list', { name: 'Coming up' }).textContent).toContain('Not yet');
  });

  it('lists later cues by position with the stored duration and cue BPM', async () => {
    await renderLive(leftLeg);
    seekTo(10_000, totalMs);
    const upcoming = screen.getByRole('list', { name: 'Coming up' });
    const row = within(upcoming).getByText('Right Leg Lead').closest('li') as HTMLElement;
    expect(row.querySelector('[data-teaching="upcoming-bpm"]')?.textContent).toBe('110');
    expect(row.querySelector('[data-teaching="upcoming-duration"]')?.textContent).toBe('48s');
    expect(row.textContent).not.toContain('5s');
    expect(row.textContent).not.toMatch(/\d:\d{2}/);
    expect(within(upcoming).queryByText('Left Leg Lead')).toBeNull();
    upcoming.focus();
    expect(document.activeElement).toBe(upcoming);
    expect(upcoming.className).toContain('rf-focus-ring');
    expect(upcoming.tabIndex).toBe(0);

    cleanup();
    const five: RunPayload = {
      ...payload,
      tracks: [
        {
          ...activeTrack,
          displayBpm: 128,
          cues: [
            teachingCue('00000000-0000-4000-8000-000000000101', 'A', 10_000, {
              position: 1,
              bpm: 90,
              durationMs: 4_000,
            }),
            teachingCue('00000000-0000-4000-8000-000000000102', 'B', 20_000, {
              position: 2,
              bpm: null,
              durationMs: 8_000,
            }),
            teachingCue('00000000-0000-4000-8000-000000000103', 'C', 30_000, {
              position: 3,
              bpm: 100,
              durationMs: 3_000,
            }),
            teachingCue('00000000-0000-4000-8000-000000000104', 'D', 40_000, {
              position: 4,
              bpm: 104,
              durationMs: 6_000,
            }),
            teachingCue('00000000-0000-4000-8000-000000000100', 'Next position', 50_000, {
              position: 0,
              bpm: 70,
              durationMs: 9_000,
            }),
          ],
        },
      ],
    };
    await renderLive(five);
    const rows = screen
      .getAllByRole('listitem')
      .filter((item) => item.closest('[data-teaching="upcoming"]'));
    expect(rows.map((row) => row.querySelector('p')?.textContent)).toEqual([
      'Next position',
      'A',
      'B',
      'C',
      'D',
    ]);
    const nullBpm = rows[2]!;
    expect(nullBpm.querySelector('[data-teaching="upcoming-bpm"]')).toBeNull();
    expect(nullBpm.textContent).not.toContain('—');
    expect(nullBpm.textContent).not.toContain('128');
    expect(nullBpm.querySelector('[data-teaching="upcoming-duration"]')?.textContent).toBe('8s');
  });

  it('uses the cue BPM for the hero numeral and the beat pulse', async () => {
    await renderLive(leftLeg);
    const bpm = document.querySelector('[data-teaching="hero-bpm"]') as HTMLElement;
    expect(bpm.textContent).toContain('96');
    expect(bpm.textContent).not.toContain('128');
    expect(bpm.style.getPropertyValue('--rf-bpm')).toBe('96');
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(bpm.className).toContain('rf-beat-pulse');
    expect(bpm.style.getPropertyValue('--rf-bpm')).toBe('96');

    cleanup();
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          displayBpm: 128,
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000c9', 'Left Leg Lead', 0, {
              bpm: null,
            }),
          ],
        },
      ],
    });
    expect(document.querySelector('[data-teaching="hero-bpm"]')).toBeNull();
    expect(document.querySelector('.rf-beat-pulse')).toBeNull();
    const focal = document.querySelector('[data-live-region="focal"]') as HTMLElement;
    expect(focal.textContent).not.toContain('128');
  });

  it('places the hero beside upcoming from 1024px and stacks under that', async () => {
    await renderLive(leftLeg);
    const layout = document.querySelector('[data-teaching-layout="cue"]') as HTMLElement;
    const focal = document.querySelector('[data-live-region="focal"]') as HTMLElement;
    const upcoming = document.querySelector('[data-teaching="upcoming"]') as HTMLElement;
    expect(layout.className).toContain('flex-col');
    expect(layout.className).toContain('min-[1024px]:grid-cols-2');
    expect(layout.className).not.toContain('grid-cols-5');
    expect(upcoming.className).toContain('min-[1024px]:min-w-[431px]');
    expect(upcoming.className).not.toMatch(/max-w-/);
    expect(focal.contains(upcoming)).toBe(false);
    expect(focal.compareDocumentPosition(upcoming) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const viewport of [1024, 1280, 1440]) {
      expect(teachingUpcomingColumnPx(viewport)).toBeGreaterThan(TEACHING_PHONE_WIDTH_PX);
    }
    expect(teachingUpcomingColumnPx(390)).toBeNull();
    expect(TEACHING_PHONE_WIDTH_PX).toBe(430);
  });

  it('leads the 390px first screen with the hero name, countdown, and hold bar together', async () => {
    const longCue =
      'Stand up, add two full turns of resistance, and drive through the heels until the chorus drops';
    await renderLive({
      ...leftLeg,
      tracks: [
        {
          ...leftLeg.tracks[0]!,
          cues: [{ ...leftLeg.tracks[0]!.cues[0]!, text: longCue }, leftLeg.tracks[0]!.cues[1]!],
        },
      ],
    } as RunPayload);
    const focal = document.querySelector('[data-live-region="focal"]') as HTMLElement;
    const layout = document.querySelector('[data-teaching-layout="cue"]') as HTMLElement;
    // Phone stacks the regions: hero card, then upcoming, then the timers and rail.
    expect(layout.className).toMatch(/(^| )flex-col( |$)/);
    expect(layout.firstElementChild).toBe(focal);
    // Nothing sits between the name, the countdown, and the bar, and a long cue
    // clamps to two lines so it cannot push the countdown or bar off the first screen.
    const name = heroName()!;
    expect(name.textContent).toBe(longCue);
    expect(name.className).toContain('line-clamp-2');
    expect(name.className).toContain('text-[clamp(2.75rem,7vw,5.5rem)]');
    expect(name.nextElementSibling).toBe(countdown());
    expect(countdown()!.nextElementSibling).toBe(scale());
    expect(name.previousElementSibling?.textContent).toBe('Current cue');
    expect(scale()!.className).toContain('w-full');
  });

  it('keeps cue effort words and leaves coaching sentences off the hero', async () => {
    await renderLive(leftLeg);
    const focal = document.querySelector('[data-live-region="focal"]') as HTMLElement;
    expect(within(focal).getByText('Easy')).toBeTruthy();
    expect(within(focal).queryByText('Build')).toBeNull();
    expect(within(focal).queryByText('Push')).toBeNull();
    expect(focal.textContent).not.toContain(trackNote);
    expect(focal.textContent).not.toContain(cueNote);
    expect(screen.getByText(trackNote)).toBeTruthy();
    expect(screen.queryByText(cueNote)).toBeNull();

    cleanup();
    await renderLive({
      ...payload,
      tracks: [
        {
          ...activeTrack,
          intensity: 'mod',
          cues: [
            teachingCue('00000000-0000-4000-8000-0000000000ca', 'Open hold', 0, {
              intensity: 'open',
            }),
          ],
        },
      ],
    });
    const openFocal = document.querySelector('[data-live-region="focal"]') as HTMLElement;
    expect(within(openFocal).getByText('Open')).toBeTruthy();
    expect(within(openFocal).queryByText('Build')).toBeNull();
    expect(within(openFocal).queryByText('Push')).toBeNull();
  });

  it('adds no hero, upcoming row, or ghost line when the track has no cues', async () => {
    const before = classReadiness(payload).dimensions.find((d) => d.key === 'choreography')!.detail;
    await renderLive();
    expect(heroName()).toBeNull();
    expect(countdown()).toBeNull();
    expect(screen.queryByRole('list', { name: 'Coming up' })).toBeNull();
    expect(document.querySelector('[data-teaching="upcoming-row"]')).toBeNull();
    expect(classReadiness(payload).dimensions.find((d) => d.key === 'choreography')!.detail).toBe(
      before,
    );
    expect(before).not.toMatch(/1 cue/);
  });
});

describe('teachingHoldAt', () => {
  it('keeps the higher teaching position when two cues share an anchor, in either row order', () => {
    // The run payload orders cues by anchorMs only, so a shared anchor keeps
    // whatever row order the query returned. Position is the tie-break.
    const earlier = teachingCue('00000000-0000-4000-8000-000000000201', 'Settle', 20_000, {
      position: 0,
      durationMs: 15_000,
    });
    const later = teachingCue('00000000-0000-4000-8000-000000000202', 'Climb', 20_000, {
      position: 4,
      durationMs: 30_000,
    });

    for (const cues of [
      [later, earlier],
      [earlier, later],
    ]) {
      const atAnchor = teachingHoldAt(cues, 20_000);
      expect(atAnchor?.cue.text).toBe('Climb');
      expect(atAnchor).toMatchObject({ intoMs: 0, remainingMs: 30_000, fill: 0 });

      const mid = teachingHoldAt(cues, 27_500);
      expect(mid?.cue.text).toBe('Climb');
      expect(mid?.intoMs).toBe(7_500);
      expect(mid?.remainingMs).toBe(22_500);
      expect(mid?.fill).toBeCloseTo(0.25);

      const past = teachingHoldAt(cues, 65_000);
      expect(past?.cue.text).toBe('Climb');
      expect(past).toMatchObject({ intoMs: 45_000, remainingMs: 0, fill: 1 });
    }
  });

  it('keeps the later row when the anchor and the teaching position both tie', () => {
    const first = teachingCue('00000000-0000-4000-8000-000000000203', 'First row', 0, {
      position: 2,
      durationMs: 10_000,
    });
    const second = teachingCue('00000000-0000-4000-8000-000000000204', 'Second row', 0, {
      position: 2,
      durationMs: 10_000,
    });
    expect(teachingHoldAt([first, second], 0)?.cue.id).toBe(second.id);
    expect(teachingHoldAt([second, first], 0)?.cue.id).toBe(first.id);
  });

  it('lets a later anchor replace a longer hold even when that cue is listed first', () => {
    const held = teachingCue('00000000-0000-4000-8000-000000000205', 'Long hold', 0, {
      position: 5,
      durationMs: 60_000,
    });
    const next = teachingCue('00000000-0000-4000-8000-000000000206', 'Next move', 20_000, {
      position: 0,
      durationMs: 10_000,
    });
    expect(teachingHoldAt([], 0)).toBeNull();
    expect(teachingHoldAt([next, held], -1)).toBeNull();
    expect(teachingHoldAt([next, held], 19_999)?.cue.text).toBe('Long hold');
    const replaced = teachingHoldAt([next, held], 20_000);
    expect(replaced?.cue.text).toBe('Next move');
    expect(replaced).toMatchObject({ intoMs: 0, remainingMs: 10_000, fill: 0 });
  });

  it('leaves the scale unset when the reached cue has no duration', () => {
    const open = teachingCue('00000000-0000-4000-8000-000000000207', 'Open', 1_000, {
      durationMs: null,
      position: 0,
    });
    expect(teachingHoldAt([open], 4_000)).toEqual({
      cue: open,
      intoMs: 3_000,
      remainingMs: null,
      fill: null,
    });
  });
});

describe('upcomingTeachingCues', () => {
  it('lists only strictly future anchors, by position then anchor, and does not reorder the source', () => {
    const now = teachingCue('00000000-0000-4000-8000-000000000211', 'Now', 10_000, {
      position: 1,
    });
    const sameAnchor = teachingCue('00000000-0000-4000-8000-000000000212', 'Also now', 10_000, {
      position: 0,
    });
    const laterSlot = teachingCue('00000000-0000-4000-8000-000000000213', 'Later slot', 40_000, {
      position: 3,
    });
    const sameSlotSooner = teachingCue(
      '00000000-0000-4000-8000-000000000214',
      'Same slot, sooner',
      25_000,
      { position: 3 },
    );
    const firstSlot = teachingCue('00000000-0000-4000-8000-000000000215', 'First slot', 50_000, {
      position: 0,
    });
    const cues = [laterSlot, now, sameSlotSooner, firstSlot, sameAnchor];
    const sourceOrder = cues.map((cue) => cue.id);

    expect(teachingHoldAt(cues, 10_000)?.cue.text).toBe('Now');
    expect(upcomingTeachingCues(cues, 10_000).map((cue) => cue.text)).toEqual([
      'First slot',
      'Same slot, sooner',
      'Later slot',
    ]);
    expect(upcomingTeachingCues(cues, 9_999).map((cue) => cue.text)).toEqual([
      'Also now',
      'First slot',
      'Now',
      'Same slot, sooner',
      'Later slot',
    ]);
    expect(cues.map((cue) => cue.id)).toEqual(sourceOrder);
  });
});
