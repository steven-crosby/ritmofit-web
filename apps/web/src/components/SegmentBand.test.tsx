// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ClassSection, SegmentType } from '@ritmofit/shared';
import { SegmentBand } from './SegmentBand.js';
import * as api from '../lib/api.js';

vi.mock('../lib/api.js');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CLASS_ID = '00000000-0000-4000-8000-0000000000c1';
const TOTAL = 240000;
const WARM_ID = '00000000-0000-4000-8000-000000000001';
const SPRINT_ID = '00000000-0000-4000-8000-000000000002';

function section(id: string, type: SegmentType, startOffsetMs: number): ClassSection {
  return { id, classId: CLASS_ID, type, startOffsetMs, createdAt: 1, updatedAt: 1 };
}

/** A 200px-wide band box so pointer x maps to a real fraction under jsdom. */
function stubRect(width = 200, left = 0) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width,
    left,
    right: left + width,
    top: 0,
    bottom: 24,
    height: 24,
    x: left,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
}

const twoSections = () => [section(WARM_ID, 'warm_up', 0), section(SPRINT_ID, 'sprint', 120000)];

async function renderBand(canEdit: boolean) {
  vi.mocked(api.listSections).mockResolvedValue(twoSections());
  vi.mocked(api.updateSection).mockResolvedValue(section(SPRINT_ID, 'sprint', 120000));
  render(<SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit={canEdit} />);
  // Sections load asynchronously on mount.
  if (canEdit) await screen.findByRole('slider', { name: 'Sprint start' });
}

describe('SegmentBand drag-resize handles', () => {
  it('renders an accessible boundary slider per section with edit access', async () => {
    await renderBand(true);
    const warm = screen.getByRole('slider', { name: 'Warm-up start' });
    const sprint = screen.getByRole('slider', { name: 'Sprint start' });
    expect(warm.getAttribute('aria-valuenow')).toBe('0');
    expect(sprint.getAttribute('aria-valuenow')).toBe('120000');
    expect(sprint.getAttribute('aria-valuetext')).toBe('2:00');
    // Bounded by its neighbors: warm-up has no previous (min 0), sprint follows it.
    expect(warm.getAttribute('aria-valuemax')).toBe('120000');
    expect(sprint.getAttribute('aria-valuemin')).toBe('0');
  });

  it('shows no handles without edit access (stays a read-only image)', async () => {
    vi.mocked(api.listSections).mockResolvedValue(twoSections());
    render(<SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit={false} />);
    await waitFor(() => expect(screen.getByRole('img', { name: /Segments:/ })).toBeTruthy());
    expect(screen.queryAllByRole('slider')).toHaveLength(0);
  });

  it('commits the dragged start (pointer up) via updateSection', async () => {
    stubRect();
    await renderBand(true);
    const sprint = screen.getByRole('slider', { name: 'Sprint start' });
    // Drag to x=50 of 200 → 25% of 240000 = 60000ms (within [1000, 240000]).
    fireEvent.pointerDown(sprint, { clientX: 120, pointerId: 1 });
    fireEvent.pointerUp(sprint, { clientX: 50, pointerId: 1 });
    await waitFor(() =>
      expect(api.updateSection).toHaveBeenCalledWith(SPRINT_ID, { startOffsetMs: 60000 }),
    );
  });

  it('clamps a drag so a boundary cannot cross its neighbor', async () => {
    stubRect();
    await renderBand(true);
    const warm = screen.getByRole('slider', { name: 'Warm-up start' });
    // Drag warm-up fully right (x=200 → 240000), but it must stay 1s before sprint@120000.
    fireEvent.pointerDown(warm, { clientX: 0, pointerId: 1 });
    fireEvent.pointerUp(warm, { clientX: 200, pointerId: 1 });
    await waitFor(() =>
      expect(api.updateSection).toHaveBeenCalledWith(WARM_ID, { startOffsetMs: 119000 }),
    );
  });

  it('nudges with the keyboard and commits on blur', async () => {
    await renderBand(true);
    const sprint = screen.getByRole('slider', { name: 'Sprint start' });
    fireEvent.keyDown(sprint, { key: 'ArrowRight' }); // +1s draft → 121000
    expect(sprint.getAttribute('aria-valuenow')).toBe('121000');
    expect(api.updateSection).not.toHaveBeenCalled(); // not committed mid-edit
    fireEvent.blur(sprint);
    await waitFor(() =>
      expect(api.updateSection).toHaveBeenCalledWith(SPRINT_ID, { startOffsetMs: 121000 }),
    );
  });
});

describe('SegmentBand track-range snapping', () => {
  // Track 2 starts at 90000 → snap targets are [0, 90000, 240000].
  async function renderWithTracks() {
    vi.mocked(api.listSections).mockResolvedValue(twoSections());
    vi.mocked(api.updateSection).mockResolvedValue(section(SPRINT_ID, 'sprint', 90000));
    render(
      <SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit trackStartsMs={[0, 90000]} />,
    );
    await screen.findByRole('slider', { name: 'Sprint start' });
  }

  it('offers a "Snap to tracks" toggle when interior track starts exist', async () => {
    await renderWithTracks();
    const toggle = screen.getByRole('checkbox', { name: 'Snap to tracks' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true); // default on
  });

  it('hides the toggle when there are no interior track starts', async () => {
    vi.mocked(api.listSections).mockResolvedValue(twoSections());
    render(<SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit trackStartsMs={[0]} />);
    await screen.findByRole('slider', { name: 'Sprint start' });
    expect(screen.queryByRole('checkbox', { name: 'Snap to tracks' })).toBeNull();
  });

  it('snaps a dragged boundary to the nearest track start', async () => {
    stubRect();
    await renderWithTracks();
    const sprint = screen.getByRole('slider', { name: 'Sprint start' });
    // Drag to x=83/200 → ~99600ms raw; nearest track edge is 90000.
    fireEvent.pointerDown(sprint, { clientX: 120, pointerId: 1 });
    fireEvent.pointerUp(sprint, { clientX: 83, pointerId: 1 });
    await waitFor(() =>
      expect(api.updateSection).toHaveBeenCalledWith(SPRINT_ID, { startOffsetMs: 90000 }),
    );
  });

  it('arrow keys jump to the adjacent track boundary under snap', async () => {
    await renderWithTracks();
    const sprint = screen.getByRole('slider', { name: 'Sprint start' });
    fireEvent.keyDown(sprint, { key: 'ArrowLeft' }); // 120000 → previous edge 90000
    expect(sprint.getAttribute('aria-valuenow')).toBe('90000');
    fireEvent.blur(sprint);
    await waitFor(() =>
      expect(api.updateSection).toHaveBeenCalledWith(SPRINT_ID, { startOffsetMs: 90000 }),
    );
  });
});

describe('SegmentBand provisional auto-banding (alive at rest)', () => {
  it('shows a provisional auto-banded arc (not "No segments yet.") with edit access and no sections', async () => {
    vi.mocked(api.listSections).mockResolvedValue([]);
    render(<SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit />);
    // The empty state is replaced by a derived, auto-marked warm-up → cool-down arc.
    const strip = await screen.findByRole('img', { name: /Auto-banded segments:/ });
    expect(strip.getAttribute('aria-label')).toContain('Warm-up');
    expect(strip.getAttribute('aria-label')).toContain('Cool-down');
    expect(screen.queryByText('No segments yet.')).toBeNull();
    // Provisional bands are not real sections, so they carry no draggable handles.
    expect(screen.queryAllByRole('slider')).toHaveLength(0);
    // The editor stays available so the instructor can author real sections.
    expect(screen.getByRole('button', { name: 'Add segment' })).toBeTruthy();
  });

  it('stays clean for a view-only class with no sections (no auto bands leaked to viewers)', async () => {
    vi.mocked(api.listSections).mockResolvedValue([]);
    const { container } = render(
      <SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit={false} />,
    );
    await waitFor(() => expect(vi.mocked(api.listSections)).toHaveBeenCalled());
    expect(container.querySelector('figure')).toBeNull();
  });
});

describe('SegmentBand m:ss start-time entry', () => {
  it('parses the m:ss field to startOffsetMs when adding a segment', async () => {
    vi.mocked(api.listSections).mockResolvedValue([]);
    vi.mocked(api.createSection).mockResolvedValue(section(WARM_ID, 'warm_up', 60000));
    render(<SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit />);

    const start = await screen.findByRole('textbox', { name: 'New segment start (m:ss)' });
    fireEvent.change(start, { target: { value: '1:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add segment' }));

    await waitFor(() =>
      expect(vi.mocked(api.createSection)).toHaveBeenCalledWith(
        CLASS_ID,
        expect.objectContaining({ startOffsetMs: 60000 }),
      ),
    );
  });

  it('disables Add segment on a malformed or out-of-range start', async () => {
    vi.mocked(api.listSections).mockResolvedValue([]);
    render(<SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit />);

    const start = await screen.findByRole('textbox', { name: 'New segment start (m:ss)' });

    fireEvent.change(start, { target: { value: '60' } }); // raw seconds — no longer accepted
    expect(
      (screen.getByRole('button', { name: 'Add segment' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText('Use m:ss (e.g. 1:30).')).toBeTruthy();

    fireEvent.change(start, { target: { value: '5:00' } }); // past the 4:00 class
    expect(
      (screen.getByRole('button', { name: 'Add segment' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText('Past the end (max 4:00).')).toBeTruthy();

    fireEvent.change(start, { target: { value: '0:00' } }); // the start is valid
    expect(
      (screen.getByRole('button', { name: 'Add segment' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});

describe('SegmentBand failure copy', () => {
  // A thrown string is kept by errMessage. A non-Error object is the blank case.
  const nonError = { code: 1 };

  async function expectDanger(text: string) {
    const line = await screen.findByText(text);
    expect(line.tagName).toBe('P');
    expect(line.className).toContain('text-state-danger');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add segment' })).toBeTruthy();
    return line;
  }

  async function renderEditor() {
    vi.mocked(api.listSections).mockResolvedValue(twoSections());
    render(<SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit />);
    await screen.findByRole('button', { name: 'Edit Warm-up segment' });
  }

  it('shows the load fallback for an empty Error and a non-Error', async () => {
    for (const thrown of [new Error(''), nonError]) {
      vi.mocked(api.listSections).mockRejectedValue(thrown);
      const { unmount } = render(
        <SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit />,
      );
      await expectDanger('Could not load segments.');
      unmount();
    }
  });

  it('keeps a normal load message and the editor', async () => {
    vi.mocked(api.listSections).mockRejectedValue(new Error('segment offline'));
    render(<SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit />);
    await expectDanger('segment offline');
    expect(screen.queryByText('Could not load segments.')).toBeNull();
  });

  it('shows the boundary fallback for an empty Error and a non-Error', async () => {
    for (const thrown of [new Error(''), nonError]) {
      await renderBand(true);
      vi.mocked(api.updateSection).mockRejectedValueOnce(thrown);
      const sprint = screen.getByRole('slider', { name: 'Sprint start' });
      fireEvent.keyDown(sprint, { key: 'ArrowRight' });
      fireEvent.blur(sprint);
      await expectDanger('Could not save the segment boundary.');
      expect(screen.getByRole('slider', { name: 'Sprint start' })).toBeTruthy();
      cleanup();
    }
  });

  it('shows the add fallback for an empty Error and a non-Error', async () => {
    for (const thrown of [new Error(''), nonError]) {
      vi.mocked(api.listSections).mockResolvedValue([]);
      vi.mocked(api.createSection).mockRejectedValueOnce(thrown);
      const { unmount } = render(
        <SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Add segment' }));
      await expectDanger('Could not add the segment.');
      unmount();
    }
  });

  it('shows the save fallback for an empty Error and a non-Error', async () => {
    for (const thrown of [new Error(''), nonError]) {
      await renderEditor();
      vi.mocked(api.updateSection).mockRejectedValueOnce(thrown);
      fireEvent.click(screen.getByRole('button', { name: 'Edit Warm-up segment' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await expectDanger('Could not save the segment.');
      expect(screen.queryByText('Could not save the segment boundary.')).toBeNull();
      cleanup();
    }
  });

  it('shows the delete fallback for an empty Error and a non-Error', async () => {
    for (const thrown of [new Error(''), nonError]) {
      await renderEditor();
      vi.mocked(api.deleteSection).mockRejectedValueOnce(thrown);
      fireEvent.click(screen.getByRole('button', { name: 'Delete Warm-up segment' }));
      await expectDanger('Could not delete the segment.');
      cleanup();
    }
  });

  it('returns nothing for a view-only load failure, including a normal message', async () => {
    vi.mocked(api.listSections).mockRejectedValue(new Error('segment offline'));
    const { container } = render(
      <SegmentBand classId={CLASS_ID} totalDurationMs={TOTAL} canEdit={false} />,
    );
    await waitFor(() => expect(vi.mocked(api.listSections)).toHaveBeenCalled());
    await vi.mocked(api.listSections).mock.results[0]?.value.catch(() => undefined);
    expect(container.querySelector('figure')).toBeNull();
    expect(screen.queryByText('segment offline')).toBeNull();
    expect(screen.queryByText('Could not load segments.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add segment' })).toBeNull();
  });
});

// RF-90 / Codex B-3 (audit 4e0b150, repro b-anchor-precision). A section save
// sends the start only when the instructor edited the start field.
describe('SegmentBand — untouched section starts survive an edit', () => {
  async function editOnlySection(edit: () => void, totalDurationMs = 1800000) {
    vi.mocked(api.listSections).mockResolvedValue([section(SPRINT_ID, 'climb', 241500)]);
    vi.mocked(api.updateSection).mockResolvedValue(section(SPRINT_ID, 'sprint', 241500));
    render(
      <SegmentBand
        classId={CLASS_ID}
        totalDurationMs={totalDurationMs}
        canEdit
        trackStartsMs={[0, 241500]}
        onChanged={() => {}}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /^Edit .* segment$/ }));
    edit();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(api.updateSection).toHaveBeenCalledTimes(1));
    return vi.mocked(api.updateSection).mock.calls[0]![1];
  }

  it('keeps a sub-second 241500 ms start on a type-only edit', async () => {
    const body = await editOnlySection(() =>
      fireEvent.change(screen.getByLabelText('Segment type'), { target: { value: 'sprint' } }),
    );
    expect(body.type).toBe('sprint');
    expect(body.startOffsetMs ?? 241500).toBe(241500);
  });

  it('accepts a type-only edit when the rounded start exceeds the class end', async () => {
    const body = await editOnlySection(
      () =>
        fireEvent.change(screen.getByLabelText('Segment type'), { target: { value: 'sprint' } }),
      241800,
    );
    expect(body).toEqual({ type: 'sprint' });
  });

  it('sends a deliberately edited section start', async () => {
    const body = await editOnlySection(() =>
      fireEvent.change(screen.getByLabelText('Segment start (m:ss)'), {
        target: { value: '4:05' },
      }),
    );
    expect(body.startOffsetMs).toBe(245000);
  });
});
