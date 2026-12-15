// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import type { RunPayload } from '@ritmofit/shared';
import { ClassSummaryView } from './ClassSummaryView.js';
import * as api from '../lib/api.js';

vi.mock('../lib/api.js');

/** A run-payload with one section and one track carrying a move + a cue. */
function payload(): RunPayload {
  return {
    class: { title: 'Climb Night', totalDurationMs: 180000 },
    sections: [{ type: 'warm_up', startOffsetMs: 0 }],
    tracks: [
      {
        classTrackId: '00000000-0000-4000-8000-0000000000d1',
        displayBpm: 128,
        track: {
          title: 'Opener',
          artist: 'DJ Test',
          albumArtUrl: null,
          durationMs: 180000,
        },
        moves: [{ id: 'm1', name: 'Standing Climb', anchorMs: 30000, intensity: 'hard' }],
        cues: [{ id: 'c1', text: 'Lift the pace', anchorMs: 45000, color: '#ff0000' }],
      },
    ],
  } as unknown as RunPayload;
}

const classesTitle = 'Classes - Ritmo Studio';
const previewTitle = 'Preview: Climb Night - Ritmo Studio';
const musicTitle = 'Music - Ritmo Studio';

function holdPayload(classTitle = 'Climb Night') {
  let resolve!: (value: RunPayload) => void;
  const response = new Promise<RunPayload>((complete) => {
    resolve = complete;
  });
  vi.mocked(api.getRunPayload).mockReturnValueOnce(response);
  return () =>
    act(async () => {
      const responsePayload = payload();
      responsePayload.class.title = classTitle;
      resolve(responsePayload);
    });
}

function renderPreview(onOpenInBuilder?: () => void) {
  document.title = classesTitle;
  function Preview() {
    const [open, setOpen] = useState(true);
    return open ? (
      <ClassSummaryView
        classId="c1"
        onClose={() => setOpen(false)}
        onOpenInBuilder={
          onOpenInBuilder &&
          (() => {
            onOpenInBuilder();
            setOpen(false);
          })
        }
      />
    ) : null;
  }
  render(<Preview />);
}

function closePreview() {
  fireEvent.click(screen.getByRole('button', { name: 'Close summary dialog' }));
}

afterEach(() => {
  cleanup();
  document.title = '';
  vi.clearAllMocks();
});

describe('ClassSummaryView', () => {
  it.each<[string, () => void]>([
    ['Close', closePreview],
    ['Escape', () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })],
  ])(
    'restores the Classes title on %s after a delayed response with repeated spaces',
    async (_action: string, dismiss: () => void) => {
      const deliver = holdPayload('Climb  Night');
      renderPreview();
      expect(document.title).toBe(classesTitle);

      await deliver();
      expect(document.title).toBe(previewTitle);
      dismiss();

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.title).toBe(classesTitle);
    },
  );

  it('leaves the Classes title in place when the response arrives after Close', async () => {
    const deliver = holdPayload();
    renderPreview();
    closePreview();
    await deliver();

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.title).toBe(classesTitle);
  });

  it('leaves the destination title in place when navigation precedes the response', async () => {
    const deliver = holdPayload();
    renderPreview();
    document.title = musicTitle;

    await deliver();
    expect(screen.getByRole('heading', { name: 'Climb Night' })).toBeTruthy();
    expect(document.title).toBe(musicTitle);
    closePreview();
    expect(document.title).toBe(musicTitle);
  });

  it('leaves the Classes title in place after Back to Music and Forward to Classes during load', async () => {
    const deliver = holdPayload();
    renderPreview();
    fireEvent.popState(window);
    document.title = musicTitle;
    fireEvent.popState(window);
    document.title = classesTitle;

    await deliver();
    expect(screen.getByRole('heading', { name: 'Climb Night' })).toBeTruthy();
    expect(document.title).toBe(classesTitle);
  });

  it('leaves an identically titled Builder in place after Forward during load', async () => {
    const deliver = holdPayload();
    renderPreview();
    fireEvent.popState(window);

    await deliver();
    expect(screen.getByRole('heading', { name: 'Climb Night' })).toBeTruthy();
    expect(document.title).toBe(classesTitle);
  });

  it('leaves a newer title with the same text as the opening title in place during load', async () => {
    const deliver = holdPayload();
    renderPreview();
    document.title = classesTitle;

    await deliver();
    expect(screen.getByRole('heading', { name: 'Climb Night' })).toBeTruthy();
    expect(document.title).toBe(classesTitle);
  });

  it('leaves the destination title in place on Close after navigation takes ownership', async () => {
    const deliver = holdPayload();
    renderPreview();
    await deliver();
    expect(document.title).toBe(previewTitle);

    document.title = musicTitle;
    closePreview();
    expect(document.title).toBe(musicTitle);
  });

  it('preserves a newer title with the same text as the preview on Close', async () => {
    const deliver = holdPayload();
    renderPreview();
    await deliver();
    expect(document.title).toBe(previewTitle);

    document.title = previewTitle;
    closePreview();
    expect(document.title).toBe(previewTitle);
  });

  it('updates the title if the mounted preview receives a different class', async () => {
    document.title = classesTitle;
    const initialResponse = holdPayload();
    const onClose = vi.fn();
    const { rerender, unmount } = render(<ClassSummaryView classId="c1" onClose={onClose} />);
    await initialResponse();
    expect(document.title).toBe(previewTitle);

    const nextResponse = holdPayload('Tempo Ride');
    rerender(<ClassSummaryView classId="c2" onClose={onClose} />);
    await nextResponse();
    expect(document.title).toBe('Preview: Tempo Ride - Ritmo Studio');
    unmount();
    expect(document.title).toBe(classesTitle);
  });

  it('keeps load failure distinct and recovers through an actual retry', async () => {
    vi.mocked(api.getRunPayload)
      .mockRejectedValueOnce(new Error('summary offline'))
      .mockResolvedValueOnce(payload());

    render(<ClassSummaryView classId="c1" onClose={() => {}} onCopied={() => {}} />);

    expect(await screen.findByText('The class summary could not load.')).toBeTruthy();
    expect(screen.getByText('summary offline')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Loading class…' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try rehearsal again' }));
    expect(await screen.findByText('Opener')).toBeTruthy();
    expect(api.getRunPayload).toHaveBeenCalledTimes(2);
  });

  it.each<[string, unknown]>([
    ['an empty Error message', new Error('')],
    ['a non-Error rejection', { code: 1 }],
  ])('shows the summary recovery panel for %s', async (_label: string, rejection: unknown) => {
    vi.mocked(api.getRunPayload).mockImplementationOnce(() => Promise.reject(rejection));

    render(<ClassSummaryView classId="c1" onClose={() => {}} onCopied={() => {}} />);

    expect(
      await screen.findByRole('heading', { name: 'The class summary could not load.' }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Loading class…' })).toBeNull();
    expect(screen.queryByText('Loading class…')).toBeNull();
    expect(screen.getByText('Something went wrong.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try rehearsal again' })).toBeTruthy();
  });

  it('names an auto-shaped pulse as a state, with nothing to confirm', async () => {
    // A read-only rehearsal view never had anything to confirm; it reports where
    // the shape came from. Fixture is a derived shape: uniform effort, no scored
    // placement.
    const autoShaped = {
      ...payload(),
      tracks: [0, 1].map((index) => ({
        classTrackId: `00000000-0000-4000-8000-00000000000${index}`,
        position: index,
        displayBpm: 128,
        intensity: 'mod',
        track: { title: `Track ${index}`, artist: 'DJ Test', albumArtUrl: null, durationMs: 90000 },
        moves: [],
        cues: [],
      })),
    } as unknown as RunPayload;
    vi.mocked(api.getRunPayload).mockResolvedValue(autoShaped);

    render(<ClassSummaryView classId="c1" onClose={() => {}} onCopied={() => {}} />);

    const pulse = await screen.findByRole('region', { name: 'Class Pulse' });
    expect(within(pulse).getByText('◇ auto-shaped')).toBeTruthy();
    expect(within(pulse).queryByRole('button')).toBeNull();
  });

  it('renders songs, placed moves, cues, and section bands from the run-payload', async () => {
    vi.mocked(api.getRunPayload).mockResolvedValue(payload());

    render(<ClassSummaryView classId="c1" onClose={() => {}} onCopied={() => {}} />);

    expect(await screen.findByText('Opener')).toBeTruthy();
    expect(screen.getByText('Standing Climb')).toBeTruthy(); // a placed move
    expect(screen.getByText('Lift the pace')).toBeTruthy(); // a cue
    expect(screen.getByText('Warm-up')).toBeTruthy(); // a section band label
  });

  it('public preview offers "Save a copy" and copies on click', async () => {
    vi.mocked(api.getRunPayload).mockResolvedValue(payload());
    vi.mocked(api.copyClass).mockResolvedValue({ id: 'copy1' } as never);
    const onCopied = vi.fn();

    render(<ClassSummaryView classId="c1" onClose={() => {}} onCopied={onCopied} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save a copy' }));

    await waitFor(() => expect(api.copyClass).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(onCopied).toHaveBeenCalled());
  });

  it('hands off the title to Open in Builder and omits the copy action', async () => {
    vi.mocked(api.getRunPayload).mockResolvedValue(payload());
    const builderTitle = 'Climb Night - Ritmo Studio';
    const onOpenInBuilder = vi.fn(() => {
      document.title = builderTitle;
    });

    renderPreview(onOpenInBuilder);

    const openInBuilder = await screen.findByRole('button', { name: 'Open in Builder' });
    expect(document.title).toBe(previewTitle);
    expect(screen.queryByRole('button', { name: 'Save a copy' })).toBeNull();
    fireEvent.click(openInBuilder);
    expect(onOpenInBuilder).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.title).toBe(builderTitle);
  });
});
