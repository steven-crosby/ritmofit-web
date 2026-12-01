// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { RunPayload } from '@ritmofit/shared';
import { ClassPulse, ClassPulseView } from './ClassPulse.js';
import { classPulseFromPayload } from '../lib/class-pulse.js';

afterEach(cleanup);

function payload(): RunPayload {
  return {
    class: { totalDurationMs: 180_000 },
    tracks: [
      {
        classTrackId: 'one',
        position: 0,
        intensity: 'easy',
        track: { durationMs: 60_000 },
      },
      {
        classTrackId: 'two',
        position: 1,
        intensity: 'none',
        track: { durationMs: 120_000 },
      },
    ],
  } as unknown as RunPayload;
}

/** Every track on one effort and no scored moves — the auto-shaped case. */
function unshapedPayload(): RunPayload {
  return {
    class: { totalDurationMs: 360_000 },
    tracks: Array.from({ length: 6 }, (_, index) => ({
      classTrackId: `t${index}`,
      position: index,
      intensity: 'hard',
      track: { durationMs: 60_000 },
    })),
  } as unknown as RunPayload;
}

describe('ClassPulse', () => {
  it('names its derivation and describes sparse effort without color', () => {
    render(<ClassPulse payload={payload()} />);
    expect(screen.getByText(/from track efforts/i)).toBeTruthy();
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('unscored');
    expect(screen.getByText(/1 unscored effort/i)).toBeTruthy();
  });

  it('summarizes duration and contiguous All Out peaks without reciting each track', () => {
    const base = payload();
    const efforts = ['easy', 'mod', 'hard', 'all_out', 'all_out', 'mod', 'all_out'] as const;
    const tracks = efforts.map((intensity, position) => ({
      ...base.tracks[0]!,
      classTrackId: String(position),
      intensity,
      position,
    }));
    render(
      <ClassPulse
        payload={{ ...base, class: { ...base.class, totalDurationMs: 420_000 }, tracks }}
      />,
    );
    const label = screen.getByRole('img').getAttribute('aria-label')!;
    expect(label).toContain('Duration 7:00');
    expect(label).toContain('Z1 Build, Z2 Push, Z3 Attack, Z4 All Out');
    expect(label).toContain('2 All Out peaks');
    expect(label.match(/Z4 All Out/g)).toHaveLength(1);
  });

  it('explains the picture: axes in words, a time axis, and a colour key', () => {
    render(<ClassPulse payload={payload()} />);
    expect(
      screen.getByText(/each bar is a track — wider is longer, taller is harder/i),
    ).toBeTruthy();
    expect(screen.getByText(/0:00 start/i)).toBeTruthy();
    expect(screen.getByText(/3:00 finish/i)).toBeTruthy();
    expect(screen.getByText(/z1 build/i)).toBeTruthy();
    expect(screen.getByText(/hatched = effort not set yet/i)).toBeTruthy();
  });

  it('drops the time axis when the caller cannot supply a runtime', () => {
    // `ClassPulseView` also renders on the marketing page from a bare model, and
    // an axis whose end is the word "finish" labels nothing.
    render(<ClassPulseView model={classPulseFromPayload(payload())} />);
    expect(screen.queryByText(/0:00 start/i)).toBeNull();
    expect(screen.queryByText('finish', { exact: true })).toBeNull();
    expect(screen.getByText(/z1 build/i)).toBeTruthy();
  });

  it('states where the shape came from, and offers no control that does nothing', () => {
    // The old "derived · confirm" pill only relabelled itself for the session —
    // no persistence, no effect. A guessed shape is a state, not a decision.
    const { rerender } = render(<ClassPulse payload={unshapedPayload()} />);
    expect(screen.getByText('◇ auto-shaped')).toBeTruthy();
    expect(screen.getByText(/set a track’s intensity to refine/i)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();

    rerender(<ClassPulse payload={payload()} />);
    expect(screen.getByText(/from track efforts/i)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('visibly marks a provisional sparkline without duplicating its accessible name', () => {
    const { rerender } = render(<ClassPulse payload={unshapedPayload()} variant="sparkline" />);

    const chart = screen.getByRole('img');
    expect(chart.getAttribute('aria-label')).toContain('Auto-shaped from track order and length');
    expect(screen.getByText('◇ auto').getAttribute('aria-hidden')).not.toBeNull();
    expect(screen.queryByRole('button')).toBeNull();

    rerender(<ClassPulse payload={payload()} variant="sparkline" />);
    expect(screen.queryByText('◇ auto')).toBeNull();
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('1 unscored effort');
  });

  it('renders a truthful empty state without an image-shaped fake', () => {
    const empty = { ...payload(), tracks: [] } as RunPayload;
    render(<ClassPulse payload={empty} />);
    expect(screen.queryByRole('img')).toBeNull();
    // Regression (P0-08): the invitation was rendered from two call sites, so an
    // empty pulse said the same sentence twice on CLS-01, CLS-03 and CLS-04.
    // "At least one" is what let that ship — assert the exact count.
    expect(screen.getAllByText(/Add tracks to derive/i)).toHaveLength(1);
  });

  it('does not draw uniform bars when every track shares one effort (P0-07)', () => {
    // Six equal-length tracks, all "hard" — the Tuesday 6AM case. Canon
    // (10-rhythm-system §4) forbids the flat slab this used to draw.
    render(<ClassPulse payload={unshapedPayload()} />);
    const heights = Array.from(document.querySelectorAll('rect')).map((r) =>
      Number(r.getAttribute('height')),
    );
    expect(heights.length).toBe(6);
    expect(new Set(heights).size).toBeGreaterThan(1);
    // ...and the shape says it is an assumption, not stored data.
    expect(screen.getByText(/auto-shaped from track order and length/i)).toBeTruthy();
  });

  it('puts authored sections on a quiet track under the graph without painting effort', () => {
    const { rerender } = render(<ClassPulse payload={payload()} />);
    const chart = () => screen.getByRole('img', { name: /class pulse/i });
    const effort = () =>
      Array.from(chart().querySelectorAll('rect')).map((rect) => ({
        x: rect.getAttribute('x'),
        y: rect.getAttribute('y'),
        width: rect.getAttribute('width'),
        height: rect.getAttribute('height'),
        fill: rect.getAttribute('fill'),
      }));
    const before = effort();
    expect(before.length).toBeGreaterThan(0);
    expect(screen.queryByRole('img', { name: /sections:/i })).toBeNull();

    rerender(
      <ClassPulse
        sectionTrack
        payload={
          {
            ...payload(),
            class: { totalDurationMs: 180_000, timelineMode: 'sequential' },
            sections: [
              { id: 'sec-warm', type: 'warm_up', startOffsetMs: 0 },
              { id: 'sec-climb', type: 'climb', startOffsetMs: 60_000 },
            ],
          } as unknown as RunPayload
        }
      />,
    );

    expect(effort()).toEqual(before);
    expect(chart().getAttribute('aria-label')).not.toMatch(/warm-up|climb/i);
    const track = screen.getByRole('img', { name: 'Sections: Warm-up → Climb' });
    expect(track.tagName).toBe('DIV');
    expect(chart().contains(track)).toBe(false);
    expect(chart().compareDocumentPosition(track) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(track.textContent).toContain('Warm-up');
    expect(track.textContent).toContain('Climb');
    expect(track.querySelectorAll('svg')).toHaveLength(2);
    // Back-to-back: the packed bars and the class duration are one axis.
    expect(screen.getByText(/0:00 start/i)).toBeTruthy();
    expect(screen.getByText(/3:00 finish/i)).toBeTruthy();
  });

  it('keeps a short section visible as a quiet tint when the icon and label cannot fit', () => {
    // A 30s sprint in a 60-minute class is narrower than the padding plus the
    // icon, so those clip. The tint still fills the band. The accessible name
    // keeps the full label.
    const totalDurationMs = 60 * 60 * 1000;
    render(
      <ClassPulse
        sectionTrack
        payload={
          {
            class: { totalDurationMs, timelineMode: 'sequential' },
            tracks: [
              {
                classTrackId: 'hour',
                position: 0,
                intensity: 'mod',
                track: { durationMs: totalDurationMs },
              },
            ],
            sections: [
              { id: 'sec-warm', type: 'warm_up', startOffsetMs: 0 },
              { id: 'sec-sprint', type: 'sprint', startOffsetMs: totalDurationMs - 30_000 },
            ],
          } as unknown as RunPayload
        }
      />,
    );

    const track = screen.getByRole('img', { name: 'Sections: Warm-up → Sprint' });
    const sprint = track.querySelectorAll(':scope > [aria-hidden="true"]')[1] as HTMLElement;
    const marker = sprint.querySelector('span') as HTMLElement;
    expect(Number.parseFloat(sprint.style.width)).toBeLessThan(1);
    expect(marker.style.backgroundColor).toBe('var(--rf-color-segment-sprint)');
    expect(marker.style.opacity).toBe('0.28');
    expect(track.getAttribute('aria-label')).toContain('Sprint');
  });

  it('omits the section rail in free timeline, where the chart ignores start offsets', () => {
    // PulseChart packs bars by summing durations and never reads startOffsetMs.
    // Section percentages use totalDurationMs. A gap makes those two scales
    // disagree, so free mode draws no rail rather than claiming one axis.
    const free = {
      ...payload(),
      class: { totalDurationMs: 180_000, timelineMode: 'free' },
      tracks: [
        {
          classTrackId: 'one',
          position: 0,
          startOffsetMs: 0,
          intensity: 'easy',
          track: { durationMs: 60_000 },
        },
        {
          classTrackId: 'two',
          position: 1,
          startOffsetMs: 120_000,
          intensity: 'hard',
          track: { durationMs: 60_000 },
        },
      ],
      sections: [
        { id: 'sec-warm', type: 'warm_up', startOffsetMs: 0 },
        { id: 'sec-climb', type: 'climb', startOffsetMs: 120_000 },
      ],
    } as unknown as RunPayload;

    render(<ClassPulse payload={free} sectionTrack />);

    expect(screen.queryByRole('img', { name: /sections:/i })).toBeNull();
    const chart = screen.getByRole('img', { name: /class pulse/i });
    const widths = Array.from(chart.querySelectorAll('rect')).map((rect) =>
      rect.getAttribute('width'),
    );
    expect(widths).toEqual(['500', '500']);
  });

  it('omits the section track from compact and sparkline pulses and from a class with no sections', () => {
    const withSections = {
      ...payload(),
      sections: [
        { id: 'sec-warm', type: 'warm_up', startOffsetMs: 0 },
        { id: 'sec-climb', type: 'climb', startOffsetMs: 60_000 },
      ],
    } as unknown as RunPayload;

    const { rerender } = render(<ClassPulse payload={withSections} sectionTrack compact />);
    expect(screen.queryByRole('img', { name: /sections:/i })).toBeNull();

    rerender(<ClassPulse payload={withSections} sectionTrack variant="sparkline" />);
    expect(screen.queryByRole('img', { name: /sections:/i })).toBeNull();

    rerender(<ClassPulse payload={withSections} />);
    expect(screen.queryByRole('img', { name: /sections:/i })).toBeNull();

    rerender(<ClassPulse payload={payload()} sectionTrack />);
    expect(screen.queryByRole('img', { name: /sections:/i })).toBeNull();
  });

  it('keeps unscored tracks hatched even while deriving their height', () => {
    // An entirely unscored class still gets a shape, but nothing may imply the
    // instructor scored it: fill stays the hatch pattern, height comes from order.
    const unscored = {
      ...payload(),
      tracks: Array.from({ length: 5 }, (_, index) => ({
        classTrackId: `u${index}`,
        position: index,
        intensity: 'none',
        track: { durationMs: 60_000 },
      })),
    } as unknown as RunPayload;

    render(<ClassPulse payload={unscored} />);
    const rects = Array.from(document.querySelectorAll('rect'));
    expect(rects.every((r) => r.getAttribute('fill')?.startsWith('url(#'))).toBe(true);
    expect(new Set(rects.map((r) => r.getAttribute('height'))).size).toBeGreaterThan(1);
  });
});
