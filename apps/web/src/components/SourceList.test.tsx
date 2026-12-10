// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { TrackSearchResult } from '@ritmofit/shared';
import { SourceList, sourceCandidateKey } from './SourceList.js';

const track: TrackSearchResult = {
  provider: 'soundcloud',
  providerTrackId: 'source-1',
  providerUri: 'https://soundcloud.com/ritmo/source-1',
  title: 'Long multilingual climb · Subida mañana',
  artist: 'Marisol Vega',
  durationMs: 243000,
  albumArtUrl: 'https://art.example/source-1.jpg',
};

afterEach(cleanup);

describe('SourceList shared consumer grammar', () => {
  it('keeps source identity, artwork, duration, and provider handoff identical for Builder and Music', () => {
    const { rerender } = render(
      <SourceList
        tracks={[track]}
        action={{
          kind: 'import',
          addedKeys: new Set(),
          busyKey: null,
          bulkBusy: false,
          onAdd: vi.fn(),
        }}
      />,
    );

    const builderIdentity = {
      title: screen.getByText(track.title).textContent,
      artist: screen.getByText(track.artist).textContent,
      duration: screen.getByText('4:03').textContent,
      art: screen.getByRole('presentation').getAttribute('src'),
      href: screen.getByRole('link').getAttribute('href'),
    };

    rerender(
      <SourceList
        tracks={[track]}
        action={{
          kind: 'selection',
          selectedKeys: new Set(),
          selectedTracks: [],
          onToggle: vi.fn(),
          tray: {
            title: 'New music class',
            template: 'cycle',
            templateControl: <span>Cycle</span>,
            primaryLabel: 'Start class',
            primaryBusyLabel: 'Starting…',
            primaryBusy: false,
            onPrimary: vi.fn(),
          },
        }}
      />,
    );

    expect(screen.getByText(track.title).textContent).toBe(builderIdentity.title);
    expect(screen.getByText(track.artist).textContent).toBe(builderIdentity.artist);
    expect(screen.getByText('4:03').textContent).toBe(builderIdentity.duration);
    expect(screen.getByRole('presentation').getAttribute('src')).toBe(builderIdentity.art);
    expect(screen.getByRole('link').getAttribute('href')).toBe(builderIdentity.href);
  });

  it('lets the checkbox and row control the same selection and announces the tray count', () => {
    const onToggle = vi.fn();
    render(
      <SourceList
        tracks={[track]}
        action={{
          kind: 'selection',
          selectedKeys: new Set([sourceCandidateKey(track)]),
          selectedTracks: [track],
          onToggle,
          tray: {
            title: 'Climb set',
            template: 'cycle',
            templateControl: <span>Cycle</span>,
            primaryLabel: 'Start class',
            primaryBusyLabel: 'Starting…',
            primaryBusy: false,
            onPrimary: vi.fn(),
          },
        }}
      />,
    );

    const removeName = `Remove ${track.title} by ${track.artist} from selection`;
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: `${track.title} by ${track.artist} selected; toggle selection`,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: removeName }));

    expect(onToggle).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toContain('1 selected');
    expect(screen.getByRole('status').textContent).toContain('4:03 total');
  });

  it('shows the tray error as an alert row above Start class, and wraps only then (RF-249 lines 34, 53)', () => {
    const action = (error?: string | null) =>
      ({
        kind: 'selection',
        selectedKeys: new Set([sourceCandidateKey(track)]),
        selectedTracks: [track],
        onToggle: vi.fn(),
        tray: {
          title: 'Climb set',
          template: 'cycle',
          templateControl: <span>Cycle</span>,
          primaryLabel: 'Start class',
          primaryBusyLabel: 'Starting…',
          primaryBusy: false,
          onPrimary: vi.fn(),
          error,
        },
      }) as const;
    const { rerender } = render(<SourceList tracks={[track]} action={action(null)} />);
    expect(screen.queryByRole('alert')).toBeNull();
    // Without an error the tray keeps its two rows (count, then template and Start class) and
    // never wraps them from the sm breakpoint up (RF-249 line 53).
    let tray = screen.getByRole('complementary', { name: 'Music selection' });
    expect(tray.children).toHaveLength(2);
    expect(tray.className.split(/\s+/)).toContain('sm:flex-row');
    expect(tray.className.split(/\s+/)).not.toContain('sm:flex-wrap');
    const [countRow, actionRow] = Array.from(tray.children);
    expect(within(countRow as HTMLElement).getByRole('status').textContent).toContain('1 selected');
    expect(
      within(actionRow as HTMLElement).getByRole('button', { name: 'Start class' }),
    ).toBeTruthy();

    rerender(<SourceList tracks={[track]} action={action('Could not create the class.')} />);
    tray = screen.getByRole('complementary', { name: 'Music selection' });
    const alert = within(tray).getByRole('alert');
    expect(alert.textContent).toBe('Could not create the class.');
    // The error takes a full-width first row above the count and Start class, and the
    // tray's other two rows are the same elements as before (RF-249 lines 53 and 55).
    expect(tray.children).toHaveLength(3);
    expect(tray.firstElementChild).toBe(alert);
    expect(alert.className.split(/\s+/)).toContain('sm:basis-full');
    expect(tray.className.split(/\s+/)).toContain('sm:flex-wrap');
    expect(tray.children[1]).toBe(countRow);
    expect(tray.children[2]).toBe(actionRow);
    expect(within(tray).getByRole('button', { name: 'Start class' })).toBeTruthy();
  });

  it('keeps a 20px checkbox in a 44px hit area and a neutral selected row', () => {
    render(
      <SourceList
        tracks={[track]}
        action={{
          kind: 'selection',
          selectedKeys: new Set([sourceCandidateKey(track)]),
          selectedTracks: [track],
          onToggle: vi.fn(),
          tray: {
            title: 'Climb set',
            template: 'cycle',
            templateControl: <span>Cycle</span>,
            primaryLabel: 'Start class',
            primaryBusyLabel: 'Starting…',
            primaryBusy: false,
            onPrimary: vi.fn(),
          },
        }}
      />,
    );

    const checkbox = screen.getByRole('checkbox', {
      name: `${track.title} by ${track.artist} selected; toggle selection`,
    });
    expect(checkbox.className).toContain('h-5');
    expect(checkbox.className).toContain('w-5');
    expect(checkbox.className).toContain('accent-interactive');
    expect(checkbox.className).not.toContain('min-h-11');
    const hit = checkbox.closest('label');
    expect(hit?.className).toContain('h-11');
    expect(hit?.className).toContain('w-11');
    expect(hit?.className).toContain('rf-focus-ring');

    const row = checkbox.closest('li');
    expect(row?.className).toContain('bg-bg-raised');
    expect(row?.className).toContain('border-border-strong');
    expect(row?.className).not.toContain('bg-interactive');
    expect(row?.className).not.toContain('border-interactive');
    expect(screen.getByText(track.title).className).toContain('font-semibold');
  });
});
