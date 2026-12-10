// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  MusicConnectionView,
  RunPayloadTrackEntry,
  TrackSearchResult,
} from '@ritmofit/shared';
import { TrackPreview } from './TrackPreview.js';
import * as api from '../lib/api.js';
import { consumeConnectionReturn } from '../lib/connection-return.js';

vi.mock('../lib/api.js');

/** Node's process (vitest runs on Node; the web tsconfig does not type it). */
const nodeProcess = (
  globalThis as unknown as {
    process: {
      on(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
      off(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
    };
  }
).process;
const playbackMock = vi.hoisted(() => {
  const state: {
    callbacks: null | { onFinish: () => void; onError: (error: { message: string }) => void };
    adapter: {
      prepare: ReturnType<typeof vi.fn>;
      play: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    };
    factory: ReturnType<typeof vi.fn>;
  } = {
    callbacks: null,
    adapter: {
      prepare: vi.fn().mockResolvedValue(undefined),
      play: vi.fn().mockResolvedValue(undefined),
      pause: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn(),
    },
    factory: vi.fn(),
  };
  state.factory.mockImplementation((callbacks: NonNullable<typeof state.callbacks>) => {
    state.callbacks = callbacks;
    return state.adapter;
  });
  return state;
});

vi.mock('../lib/playback/registry.js', () => ({
  PLAYBACK_ADAPTERS: { spotify: playbackMock.factory },
  PLAYBACK_ADAPTER_PROVIDERS: ['spotify'],
}));

function spotifyConnection(scope: string): MusicConnectionView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    userId: 'user-1',
    provider: 'spotify',
    providerUserId: 'spotify-user',
    scope,
    expiresAt: Date.now() + 3_600_000,
    createdAt: 1,
    updatedAt: 1,
  };
}

const baseTrack = {
  id: '00000000-0000-4000-8000-000000000102',
  title: 'Legacy Grant',
  artist: 'The Scopes',
  durationMs: 180_000,
  baseDurationMs: 180_000,
  albumArtUrl: null,
};

const spotifyEntry: RunPayloadTrackEntry = {
  classTrackId: '00000000-0000-4000-8000-000000000101',
  position: 0,
  displayBpm: null,
  displayRpm: null,
  holdCount: null,
  intensity: 'mod',
  startOffsetMs: 0,
  clipStartMs: 0,
  beatAnchorMs: 0,
  notes: null,
  track: baseTrack,
  providerRefs: [
    {
      provider: 'spotify',
      providerTrackId: 'spotify-id',
      providerUri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    },
  ],
  cues: [],
  moves: [],
};

/** Manual-add / no-link track — selectProvider returns no_provider_ref. */
const noRefEntry: RunPayloadTrackEntry = {
  ...spotifyEntry,
  track: { ...baseTrack, title: 'Manual Climb', artist: 'Studio Notes' },
  providerRefs: [],
};

/** Spotify-only ref with no other playable adapter — provider_not_playable when
 * Spotify is the only registered adapter… wait: if Spotify is registered and
 * connected, it's playable. For provider_not_playable we need a ref whose
 * provider is NOT in PLAYBACK_ADAPTER_PROVIDERS. */
const unplayableProviderEntry: RunPayloadTrackEntry = {
  ...spotifyEntry,
  track: { ...baseTrack, title: 'Apple Only', artist: 'Catalog' },
  providerRefs: [
    {
      provider: 'apple_music',
      providerTrackId: 'apple-id',
      providerUri: null,
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  playbackMock.callbacks = null;
  playbackMock.adapter.prepare.mockResolvedValue(undefined);
  playbackMock.adapter.play.mockResolvedValue(undefined);
  playbackMock.adapter.pause.mockResolvedValue(undefined);
  playbackMock.adapter.stop.mockResolvedValue(undefined);
});

describe('TrackPreview lifecycle presentation', () => {
  it('distinguishes ready, playing, paused, and complete without losing track context', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);

    render(<TrackPreview entry={spotifyEntry} />);

    expect(await screen.findByText('Preview ready')).toBeTruthy();
    // Preview ready is derived from `connections`, but the controller is created
    // in a later effect. A single click before that effect runs is a silent no-op
    // (`controllerRef.current?.play()`). Retry the click only while Play is still
    // showing; once playback starts the control becomes Pause.
    await waitFor(() => {
      const play = screen.queryByRole('button', { name: 'Play preview on Spotify' });
      if (play) fireEvent.click(play);
      expect(screen.getByText(/Now playing · Spotify/)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(await screen.findByText(/Preview paused · Spotify/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByText(/Now playing · Spotify/)).toBeTruthy();

    await act(async () => playbackMock.callbacks?.onFinish());
    expect(await screen.findByText('Preview complete')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replay clip on Spotify' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Track preview for Legacy Grant' })).toBeTruthy();
  });

  it('presents a resume failure as bounded recovery with the edit declared safe', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);
    playbackMock.adapter.play
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Provider remained paused'));

    render(<TrackPreview entry={spotifyEntry} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Play preview on Spotify' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));

    expect(await screen.findByText('Resume failed')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(
      'Your class edit, selected track, and scoring changes are unchanged.',
    );
    expect(screen.getByRole('button', { name: 'Start clip again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop auditioning' })).toBeTruthy();
  });
});

describe('TrackPreview Spotify reconnect', () => {
  it('offers a playback reconnect when Spotify is connected with the old library-only scope', async () => {
    vi.mocked(api.listConnections)
      .mockResolvedValueOnce([spotifyConnection('user-library-read')])
      .mockResolvedValueOnce([spotifyConnection('user-library-read streaming')]);
    vi.mocked(api.connectProvider).mockResolvedValue({ authorizeUrl: null, connected: true });

    render(<TrackPreview entry={spotifyEntry} />);

    expect(await screen.findByText(/Spotify is connected for library access/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Reconnect Spotify for playback/i }));

    await waitFor(() => expect(api.connectProvider).toHaveBeenCalledWith('spotify'));
    expect(await screen.findByRole('button', { name: 'Play preview on Spotify' })).toBeTruthy();
  });
});

describe('TrackPreview reconnect returns to the builder (RF-111)', () => {
  const classId = '00000000-0000-4000-8000-0000000000c9';
  const returnTo = { userId: 'me', classId };
  // jsdom performs a same-document hash navigation; any other URL is "not implemented".
  const authorizeUrl = () => `${window.location.origin}${window.location.pathname}#authorize`;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeEach(() => {
    unhandled.length = 0;
    nodeProcess.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    nodeProcess.off('unhandledRejection', onUnhandled);
    sessionStorage.clear();
    window.history.replaceState(null, '', window.location.pathname);
  });

  it('writes a destination:builder return record before the playback-scope redirect', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection('user-library-read')]);
    vi.mocked(api.connectProvider).mockResolvedValue({
      authorizeUrl: authorizeUrl(),
      connected: false,
    });

    render(<TrackPreview entry={spotifyEntry} returnTo={returnTo} />);
    fireEvent.click(await screen.findByRole('button', { name: /Reconnect Spotify for playback/i }));

    await waitFor(() => expect(window.location.hash).toBe('#authorize'));
    expect(consumeConnectionReturn('me', 'spotify')).toMatchObject({
      userId: 'me',
      destination: 'builder',
      classId,
      provider: 'spotify',
    });
  });

  it('catches a failed start from the interrupted-preview Reconnect, then returns on retry', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);
    playbackMock.adapter.play.mockRejectedValueOnce(new Error('Spotify session expired'));
    vi.mocked(api.connectProvider)
      .mockRejectedValueOnce(new Error('connect failed'))
      .mockResolvedValueOnce({ authorizeUrl: authorizeUrl(), connected: false });

    render(<TrackPreview entry={spotifyEntry} returnTo={returnTo} />);
    await waitFor(() => {
      const play = screen.queryByRole('button', { name: 'Play preview on Spotify' });
      if (play) fireEvent.click(play);
      expect(screen.getByRole('alert').textContent).toContain('Spotify session expired');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect Spotify' }));
    await waitFor(() => expect(api.connectProvider).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(unhandled).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect Spotify' }));
    await waitFor(() => expect(window.location.hash).toBe('#authorize'));
    expect(consumeConnectionReturn('me', 'spotify')).toMatchObject({
      destination: 'builder',
      classId,
    });
  });
});

describe('TrackPreview no_provider_ref resolve', () => {
  it('offers a Find CTA with no-link lead-in (not the provider_not_playable copy)', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);

    render(<TrackPreview entry={noRefEntry} />);

    expect(await screen.findByText('Preview unavailable')).toBeTruthy();
    expect(await screen.findByText(/No provider link yet/i)).toBeTruthy();
    expect(screen.queryByText(/Not on a provider Ritmo can play yet/i)).toBeNull();
    expect(screen.getByRole('button', { name: /Find on Spotify/i })).toBeTruthy();
  });

  it('flips to playable preview controls after a strong resolve match', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);
    vi.mocked(api.resolveTrackProvider).mockResolvedValue({
      resolved: true,
      provider: 'spotify',
      track: {
        ...baseTrack,
        title: 'Manual Climb',
        artist: 'Studio Notes',
        createdAt: 1,
        updatedAt: 1,
        displayBpm: null,
        providerIds: [
          {
            id: '00000000-0000-4000-8000-000000000201',
            trackId: baseTrack.id,
            provider: 'spotify',
            providerTrackId: 'resolved-spotify-id',
            providerUri: 'spotify:track:resolved',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    });

    const clippedEntry = {
      ...noRefEntry,
      clipStartMs: 30_000,
      track: {
        ...noRefEntry.track,
        durationMs: 150_000,
      },
    };
    render(<TrackPreview entry={clippedEntry} />);

    fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));

    await waitFor(() =>
      expect(api.resolveTrackProvider).toHaveBeenCalledWith(noRefEntry.track.id, {
        providers: ['spotify'],
        recording: {
          title: noRefEntry.track.title,
          artist: noRefEntry.track.artist,
        },
      }),
    );
    expect(await screen.findByRole('button', { name: 'Play preview on Spotify' })).toBeTruthy();
    // Resolve CTA gone once the overlay makes the track playable.
    expect(screen.queryByRole('button', { name: /Find on Spotify/i })).toBeNull();
    expect(screen.queryByText(/No provider link yet/i)).toBeNull();
  });

  it('surfaces a resolve error without dead-ending the retry', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);
    vi.mocked(api.resolveTrackProvider).mockRejectedValue(new Error('catalog unreachable'));

    render(<TrackPreview entry={noRefEntry} />);

    fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));

    expect((await screen.findByRole('alert')).textContent).toContain('catalog unreachable');
    // CTA remains so the instructor can try again.
    expect(screen.getByRole('button', { name: /Find on Spotify/i })).toBeTruthy();
    expect(screen.getByText(/No provider link yet/i)).toBeTruthy();
  });
});

describe('TrackPreview provider_not_playable resolve (unchanged lead-in)', () => {
  it('keeps the not-playable lead-in and Find CTA for non-adapter refs', async () => {
    // No live Spotify connection needed — apple_music is not in the mocked
    // PLAYBACK_ADAPTER_PROVIDERS, so selection is provider_not_playable.
    vi.mocked(api.listConnections).mockResolvedValue([]);

    render(<TrackPreview entry={unplayableProviderEntry} />);

    expect(await screen.findByText(/Not on a provider Ritmo can play yet/i)).toBeTruthy();
    expect(screen.queryByText(/No provider link yet/i)).toBeNull();
    expect(screen.getByRole('button', { name: /Find on Spotify/i })).toBeTruthy();
  });
});

/**
 * The preview line used to read "Clip 0:00–3:00" on a track nobody had trimmed,
 * presenting a derived default as an authored one (principle 8: derive, never
 * invent). `track.durationMs` in the run payload is already the CLIPPED length
 * and the payload carries no `clipEndMs`, so an end-only trim cannot be told
 * apart from an untrimmed track here — which is why the line states what will
 * play rather than claiming authorship. A start trim IS knowable, so it is named.
 */
describe('TrackPreview playback-window honesty', () => {
  it('states what will play, without claiming a clip the instructor never set', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([]);
    render(<TrackPreview entry={spotifyEntry} />);

    expect(await screen.findByText(/Plays 0:00–3:00/)).toBeTruthy();
    expect(screen.queryByText(/Clip 0:00/)).toBeNull();
    expect(screen.queryByText(/Trimmed/)).toBeNull();
  });

  it('names a start trim, which the run payload can actually prove', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([]);
    render(<TrackPreview entry={{ ...spotifyEntry, clipStartMs: 25_000 }} />);

    expect(await screen.findByText(/Trimmed · plays 0:25–3:25/)).toBeTruthy();
  });

  it('says the length is missing rather than printing a 0:00–0:00 window', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([]);
    render(<TrackPreview entry={{ ...spotifyEntry, track: { ...baseTrack, durationMs: null } }} />);

    expect(await screen.findByText(/Length not set/)).toBeTruthy();
    expect(screen.queryByText(/0:00–0:00/)).toBeNull();
  });
});

const resolveCandidate: TrackSearchResult = {
  provider: 'spotify',
  providerTrackId: 'cand-1',
  providerUri: 'spotify:track:cand',
  title: 'Manual Climb',
  artist: 'Studio Notes',
  albumArtUrl: null,
  durationMs: 180_000,
};

const searchedRecording = {
  title: 'Manual Climb',
  artist: 'Studio Notes',
  durationMs: null,
};

describe('TrackPreview candidate confirmation', () => {
  const secondEntry = {
    ...noRefEntry,
    classTrackId: '00000000-0000-4000-8000-000000000303',
    track: { ...noRefEntry.track, id: '00000000-0000-4000-8000-000000000304' },
  };

  it('distinguishes same-name choices by duration and uses the stored provider identifier for ties', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection('streaming')]);
    vi.mocked(api.resolveTrackProvider).mockResolvedValue({
      resolved: false,
      recording: searchedRecording,
      candidates: [
        resolveCandidate,
        { ...resolveCandidate, providerTrackId: 'cand-2' },
        { ...resolveCandidate, providerTrackId: 'cand-3', durationMs: 200000 },
      ],
    });
    render(<TrackPreview entry={noRefEntry} />);
    fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));
    expect(await screen.findByRole('button', { name: /Spotify · 3:00 · cand-1$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Spotify · 3:00 · cand-2$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Spotify · 3:20$/ })).toBeTruthy();
  });

  it('discards candidates when an identically named track replaces the searched track', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection('streaming')]);
    vi.mocked(api.resolveTrackProvider).mockResolvedValue({
      resolved: false,
      candidates: [resolveCandidate],
      recording: searchedRecording,
    });
    const { rerender } = render(<TrackPreview entry={noRefEntry} />);
    fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));
    const choice = await screen.findByRole('button', { name: /Manual Climb — Studio Notes/ });

    rerender(<TrackPreview entry={secondEntry} />);
    expect(choice.isConnected).toBe(false);
    expect(screen.queryByRole('button', { name: /Manual Climb — Studio Notes/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Find on Spotify/i }));
    expect(api.resolveTrackProvider).toHaveBeenLastCalledWith(secondEntry.track.id, {
      providers: ['spotify'],
      recording: { title: secondEntry.track.title, artist: secondEntry.track.artist },
    });
    expect(api.attachTrackProviderId).not.toHaveBeenCalled();
    await screen.findByRole('button', { name: /Manual Climb — Studio Notes/ });
  });

  it('ignores a late resolved ref after a different track takes the same placement', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([spotifyConnection('streaming')]);
    let finish!: (result: Awaited<ReturnType<typeof api.resolveTrackProvider>>) => void;
    vi.mocked(api.resolveTrackProvider).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<TrackPreview entry={noRefEntry} />);
    fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));
    rerender(<TrackPreview entry={{ ...secondEntry, classTrackId: noRefEntry.classTrackId }} />);
    await act(async () =>
      finish({
        resolved: true,
        provider: 'spotify',
        track: {
          ...baseTrack,
          ownerUserId: 'user-1',
          isrc: null,
          displayBpm: null,
          createdAt: 1,
          updatedAt: 1,
          providerIds: [
            {
              id: 'stored-ref',
              trackId: noRefEntry.track.id,
              provider: 'spotify',
              providerTrackId: 'spotify-ref',
              providerUri: 'spotify:track:stored',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      }),
    );
    expect(screen.getByRole('button', { name: /Find on Spotify/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play preview on Spotify' })).toBeNull();
    expect(api.attachTrackProviderId).not.toHaveBeenCalled();
  });

  it('offers another search if the recording changed during the catalog request', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);
    vi.mocked(api.resolveTrackProvider).mockResolvedValue({
      resolved: false,
      candidates: [],
      recordingChanged: true,
    });

    render(<TrackPreview entry={noRefEntry} />);
    fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'The track changed. Refresh the class to search again.',
    );
    expect(screen.getByRole('button', { name: /Find on Spotify/i })).toBeTruthy();
    expect(api.attachTrackProviderId).not.toHaveBeenCalled();
  });

  it('confirms with the recording returned by the search and uses the stored provider ID', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);
    vi.mocked(api.resolveTrackProvider).mockResolvedValue({
      resolved: false,
      candidates: [resolveCandidate],
      recording: searchedRecording,
    });
    vi.mocked(api.attachTrackProviderId).mockResolvedValue({
      id: 'stored-ref',
      trackId: noRefEntry.track.id,
      provider: 'spotify',
      providerTrackId: 'stored-id',
      providerUri: 'spotify:track:stored',
      createdAt: 1,
      updatedAt: 1,
    });

    render(<TrackPreview entry={noRefEntry} />);

    fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));
    const choice = await screen.findByRole('button', { name: /Manual Climb — Studio Notes/ });
    expect(api.attachTrackProviderId).not.toHaveBeenCalled();
    fireEvent.click(choice);

    expect(api.attachTrackProviderId).toHaveBeenCalledWith(noRefEntry.track.id, {
      provider: resolveCandidate.provider,
      providerTrackId: resolveCandidate.providerTrackId,
      providerUri: resolveCandidate.providerUri,
      recording: searchedRecording,
    });
    await waitFor(() => {
      const play = screen.queryByRole('button', { name: 'Play preview on Spotify' });
      if (play) fireEvent.click(play);
      expect(playbackMock.adapter.prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          providerRefs: [
            {
              provider: 'spotify',
              providerTrackId: 'stored-id',
              providerUri: 'spotify:track:stored',
            },
          ],
        }),
        expect.anything(),
      );
    });
  });

  it('offers another search when the response has candidates but no recording', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);
    vi.mocked(api.resolveTrackProvider).mockResolvedValue({
      resolved: false,
      candidates: [resolveCandidate],
    });

    render(<TrackPreview entry={noRefEntry} />);
    fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));

    expect((await screen.findByRole('alert')).textContent).toContain('Search again.');
    expect(screen.getByRole('button', { name: /Find on Spotify/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Manual Climb — Studio Notes/ })).toBeNull();
  });
});

describe('TrackPreview blank failure copy', () => {
  it.each<[string, unknown]>([
    ['an empty Error message', new Error('')],
    ['a non-Error rejection', { code: 1 }],
  ])('shows the connections fallback for %s', async (_label: string, rejection: unknown) => {
    vi.mocked(api.listConnections).mockRejectedValue(rejection);

    render(<TrackPreview entry={spotifyEntry} />);

    const status = await screen.findByRole('status');
    expect(status.textContent).toContain(
      'Couldn’t check provider connections (Something went wrong.). Your class edit is unchanged.',
    );
    expect(screen.getByText('Playback unverified')).toBeTruthy();
    expect(status.textContent).not.toContain('connections ().');
  });

  it('keeps a normal connections error message', async () => {
    vi.mocked(api.listConnections).mockRejectedValue(new Error('connections down'));

    render(<TrackPreview entry={spotifyEntry} />);

    expect(await screen.findByText(/connections down/)).toBeTruthy();
    expect(screen.getByText('Playback unverified')).toBeTruthy();
    expect(screen.queryByText('Something went wrong.')).toBeNull();
  });

  it('does not mark playback unverified when connections load', async () => {
    vi.mocked(api.listConnections).mockResolvedValue([
      spotifyConnection('user-library-read streaming'),
    ]);

    render(<TrackPreview entry={spotifyEntry} />);

    expect(await screen.findByText('Preview ready')).toBeTruthy();
    expect(screen.queryByText('Playback unverified')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each<[string, unknown, string]>([
    ['an empty Error message', new Error(''), 'Something went wrong.'],
    ['a non-Error rejection', { code: 1 }, 'Could not start "Legacy Grant".'],
    ['a normal Error message', new Error('deck dropped'), 'deck dropped'],
  ])(
    'shows preview recovery for %s',
    async (_label: string, rejection: unknown, expected: string) => {
      vi.mocked(api.listConnections).mockResolvedValue([
        spotifyConnection('user-library-read streaming'),
      ]);
      playbackMock.adapter.play.mockRejectedValue(rejection);

      render(<TrackPreview entry={spotifyEntry} />);

      const alert = await waitFor(() => {
        const play = screen.queryByRole('button', { name: 'Play preview on Spotify' });
        if (play) fireEvent.click(play);
        const node = screen.getByRole('alert');
        expect(node.textContent).toContain(expected);
        expect(node.textContent).toContain('Preview interrupted');
        return node;
      });
      expect(alert.textContent?.trim()).not.toBe('');
      if (expected !== 'Something went wrong.') {
        expect(alert.textContent).not.toContain('Something went wrong.');
      }
    },
  );

  it.each<[string, unknown]>([
    ['an empty Error message', new Error('')],
    ['a non-Error rejection', { code: 1 }],
  ])(
    'shows the search fallback in the alert for %s',
    async (_label: string, rejection: unknown) => {
      vi.mocked(api.listConnections).mockResolvedValue([
        spotifyConnection('user-library-read streaming'),
      ]);
      vi.mocked(api.resolveTrackProvider).mockRejectedValue(rejection);

      render(<TrackPreview entry={noRefEntry} />);

      fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Search failed.');
      expect(alert.textContent?.trim()).not.toBe('');
      expect(screen.getByRole('button', { name: /Find on Spotify/i })).toBeTruthy();
    },
  );

  it.each<[string, unknown, string]>([
    ['an empty Error message', new Error(''), 'Could not attach.'],
    ['a non-Error rejection', { code: 1 }, 'Could not attach.'],
    ['a normal Error message', new Error('attach refused'), 'attach refused'],
    [
      'a stale recording',
      new Error('The track changed. Search again to find a match.'),
      'The track changed. Search again to find a match.',
    ],
  ])(
    'shows attach failure copy for %s',
    async (_label: string, rejection: unknown, expected: string) => {
      vi.mocked(api.listConnections).mockResolvedValue([
        spotifyConnection('user-library-read streaming'),
      ]);
      vi.mocked(api.resolveTrackProvider).mockResolvedValue({
        resolved: false,
        candidates: [resolveCandidate],
        recording: searchedRecording,
      });
      vi.mocked(api.attachTrackProviderId).mockRejectedValue(rejection);

      render(<TrackPreview entry={noRefEntry} />);

      fireEvent.click(await screen.findByRole('button', { name: /Find on Spotify/i }));
      fireEvent.click(await screen.findByRole('button', { name: /Manual Climb — Studio Notes/ }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(expected);
      expect(alert.textContent?.trim()).not.toBe('');
      expect(screen.getByRole('button', { name: /Find on Spotify/i })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Manual Climb — Studio Notes/ })).toBeNull();
      if (expected !== 'Could not attach.') {
        expect(alert.textContent).not.toContain('Could not attach.');
      }
    },
  );
});
