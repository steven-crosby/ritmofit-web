// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Class } from '@ritmofit/shared';
import { CreateClassDialog } from './CreateClassDialog.js';
import * as api from '../lib/api.js';

vi.mock('../lib/api.js');

function renderDialog(onCreated = vi.fn(), onClose = vi.fn(), onError = vi.fn()) {
  if (!document.getElementById('root')) {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
  }
  const utils = render(
    <CreateClassDialog onClose={onClose} onCreated={onCreated} onError={onError} />,
  );
  return { onCreated, onClose, onError, ...utils };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.getElementById('root')?.remove();
});

describe('CreateClassDialog', () => {
  it('preselects 45 minutes and focuses the title', () => {
    renderDialog();
    expect(document.activeElement).toBe(screen.getByLabelText('Class title'));
    expect(screen.getByRole('button', { name: '45 min' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    // The submit stays operable so a click always answers, and so it stays in
    // the keyboard tab order — a disabled button is skipped entirely.
    expect(screen.getByRole('button', { name: 'Create class' })).toHaveProperty('disabled', false);
  });

  it('names the missing title instead of dead-ending, and recovers on typing', async () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cycle' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create class' }));

    expect(await screen.findByText(/Name the class so you can find it again\./)).toBeTruthy();
    const title = screen.getByLabelText('Class title');
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(title);
    expect(api.createClass).not.toHaveBeenCalled();

    fireEvent.change(title, { target: { value: 'Saturday ride' } });
    expect(screen.queryByText(/Name the class so you can find it again\./)).toBeNull();
    expect(title.getAttribute('aria-invalid')).toBe('false');
  });

  it('names the missing discipline instead of dead-ending', async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText('Class title'), { target: { value: 'Saturday ride' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create class' }));

    expect(await screen.findByText(/Choose a discipline to create your class\./)).toBeTruthy();
    expect(api.createClass).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cycle' }));
    expect(screen.queryByText(/Choose a discipline to create your class\./)).toBeNull();
  });

  it('creates a scaffold from discipline and duration', async () => {
    const created = { id: 'class-1', title: 'Saturday ride' } as Class;
    vi.mocked(api.createClass).mockResolvedValue(created);
    const { onCreated, onClose } = renderDialog();

    fireEvent.change(screen.getByLabelText('Class title'), {
      target: { value: 'Saturday ride' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pilates' }));
    fireEvent.click(screen.getByRole('button', { name: '30 min' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create class' }));

    await waitFor(() =>
      expect(api.createClass).toHaveBeenCalledWith({
        mode: 'scaffold',
        title: 'Saturday ride',
        recipeId: 'pilates_30_v1',
      }),
    );
    expect(onCreated).toHaveBeenCalledWith(created);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('previews the exact blocks the chosen recipe will create', () => {
    renderDialog();
    expect(screen.queryByRole('list', { name: 'Teaching plan preview' })).toBeNull();
    expect(screen.getByText('Choose a discipline to see the plan.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cycle' }));
    const preview = screen.getByRole('list', { name: 'Teaching plan preview' });
    const rows = within(preview).getAllByRole('listitem');
    expect(rows).toHaveLength(8);
    expect(rows[5]!.textContent).toContain('Recover before the peak');
    expect(within(rows[5]!).getByLabelText('Intensity Build')).toBeTruthy();
    expect(rows[6]!.textContent).toContain('Peak effort');
    expect(rows[6]!.textContent).toContain('5 min');
    expect(within(rows[6]!).getByLabelText('Intensity Attack')).toBeTruthy();
    expect(screen.getByText('Creates 8 editable blocks totaling 45 minutes.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '30 min' }));
    const shorter = within(screen.getByRole('list', { name: 'Teaching plan preview' }));
    expect(shorter.getAllByRole('listitem')[6]!.textContent).toContain('3 min');
  });

  it('previews a four-minute HIIT finisher at 60 minutes', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'HIIT' }));
    fireEvent.click(screen.getByRole('button', { name: '60 min' }));
    const rows = within(screen.getByRole('list', { name: 'Teaching plan preview' })).getAllByRole(
      'listitem',
    );
    expect(rows).toHaveLength(7);
    expect(rows[5]!.textContent).toContain('Finisher');
    expect(rows[5]!.textContent).toContain('4 min');
  });

  it('shows no plan preview on the empty path', () => {
    render(
      <CreateClassDialog mode="empty" onClose={vi.fn()} onCreated={vi.fn()} onError={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'HIIT' }));
    expect(screen.queryByRole('list', { name: 'Teaching plan preview' })).toBeNull();
  });

  it('keeps the empty path quiet and explicit', async () => {
    vi.mocked(api.createClass).mockResolvedValue({ id: 'empty-1' } as Class);
    renderDialog();

    fireEvent.change(screen.getByLabelText('Class title'), { target: { value: 'Blank HIIT' } });
    fireEvent.click(screen.getByRole('button', { name: 'HIIT' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start empty instead' }));

    expect(api.createClass).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Start with an empty class' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create empty class' }));

    await waitFor(() =>
      expect(api.createClass).toHaveBeenCalledWith({
        mode: 'empty',
        title: 'Blank HIIT',
        template: 'hiit',
        targetDurationMs: 45 * 60_000,
      }),
    );
  });

  it.each(['scaffold', 'empty'])(
    'retains a rejected %s and retries exactly once',
    async (mode: string) => {
      let succeed!: (cls: Class) => void;
      vi.mocked(api.createClass)
        .mockRejectedValueOnce(new Error('Creation unavailable'))
        .mockReturnValueOnce(
          new Promise((resolve) => {
            succeed = resolve;
          }),
        );
      const { onCreated, onError, onClose } = renderDialog();
      const dialog = within(screen.getByRole('dialog'));
      const title = dialog.getByLabelText('Class title');
      fireEvent.change(title, { target: { value: 'Friday ride' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Cycle' }));
      fireEvent.click(dialog.getByRole('button', { name: '30 min' }));
      if (mode === 'empty')
        fireEvent.click(dialog.getByRole('button', { name: 'Start empty instead' }));
      const submit = () =>
        dialog.getByRole('button', {
          name: mode === 'empty' ? 'Create empty class' : 'Create class',
        });
      fireEvent.click(submit());
      const alert = await dialog.findByRole('alert');
      expect(alert.textContent).toContain('Creation unavailable');
      expect(document.activeElement).toBe(alert);
      expect(onError).not.toHaveBeenCalledWith('Creation unavailable');
      expect(onCreated).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(title).toHaveProperty('value', 'Friday ride');
      for (const name of ['Cycle', '30 min']) {
        expect(dialog.getByRole('button', { name, pressed: true })).toBeTruthy();
      }
      const retry = submit();
      fireEvent.click(retry);
      expect(dialog.queryByRole('alert')).toBeNull();
      fireEvent.submit(retry.closest('form')!);
      expect(api.createClass).toHaveBeenCalledTimes(2);
      expect(vi.mocked(api.createClass).mock.calls[1]).toEqual(
        vi.mocked(api.createClass).mock.calls[0],
      );
      const created = { id: 'retry' } as Class;
      await act(async () => succeed(created));
      expect(onCreated).toHaveBeenCalledExactlyOnceWith(created);
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['success', 'failure'])(
    'keeps a late %s out of a reopened form',
    async (result: string) => {
      let succeed!: (cls: Class) => void;
      let fail!: (error: Error) => void;
      vi.mocked(api.createClass).mockReturnValueOnce(
        new Promise((resolve, reject) => {
          succeed = resolve;
          fail = reject;
        }),
      );
      const original = renderDialog();
      fireEvent.change(screen.getByLabelText('Class title'), { target: { value: 'Original' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cycle' }));
      fireEvent.click(screen.getByRole('button', { name: 'Create class' }));
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      original.unmount();
      const reopened = renderDialog(original.onCreated, original.onClose, original.onError);
      const title = screen.getByLabelText('Class title');
      fireEvent.change(title, { target: { value: 'New draft' } });
      const saved = { id: 'original' } as Class;
      await act(async () => {
        if (result === 'success') succeed(saved);
        else fail(new Error('Old request failed'));
      });
      if (result === 'success') {
        expect(reopened.onCreated).toHaveBeenCalledExactlyOnceWith(saved, true);
      } else {
        expect(reopened.onCreated).not.toHaveBeenCalled();
        expect(reopened.onError).toHaveBeenLastCalledWith('Old request failed');
      }
      expect(reopened.onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(title).toHaveProperty('value', 'New draft');
      expect(document.activeElement).toBe(title);
    },
  );

  it('closes on Escape without creating', () => {
    const { onClose } = renderDialog();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.createClass).not.toHaveBeenCalled();
  });

  it('leads with the empty path when that is what was asked for', async () => {
    vi.mocked(api.createClass).mockResolvedValue({ id: 'empty-2' } as Class);
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
    render(
      <CreateClassDialog mode="empty" onClose={vi.fn()} onCreated={vi.fn()} onError={vi.fn()} />,
    );

    // The panel answers the question the instructor actually asked.
    expect(screen.getByRole('heading', { name: 'Start with an empty class' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create empty class' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use a teaching plan instead' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Class title'), { target: { value: 'Blank Cycle' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cycle' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create empty class' }));

    await waitFor(() =>
      expect(api.createClass).toHaveBeenCalledWith({
        mode: 'empty',
        title: 'Blank Cycle',
        template: 'cycle',
        targetDurationMs: 45 * 60_000,
      }),
    );
  });

  it('still offers the scaffold from the empty panel', async () => {
    vi.mocked(api.createClass).mockResolvedValue({ id: 'scaffold-2' } as Class);
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
    render(
      <CreateClassDialog mode="empty" onClose={vi.fn()} onCreated={vi.fn()} onError={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText('Class title'), { target: { value: 'Planned Cycle' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cycle' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use a teaching plan instead' }));

    expect(api.createClass).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Start from a teaching plan' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create class' }));

    await waitFor(() =>
      expect(api.createClass).toHaveBeenCalledWith({
        mode: 'scaffold',
        title: 'Planned Cycle',
        recipeId: 'cycle_45_v2',
      }),
    );
  });
});
