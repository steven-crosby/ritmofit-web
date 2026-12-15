// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DIALOG_FOCUS_FALLBACK_ATTR, Dialog } from './Dialog.js';

afterEach(cleanup);

/** A dialog with three buttons, mounted under a real `#root` so the inert
 *  background behavior (which targets `#root`) is exercised. */
function renderDialog(onClose = vi.fn()) {
  const root = document.createElement('div');
  root.id = 'root';
  const trigger = document.createElement('button');
  trigger.textContent = 'trigger';
  root.appendChild(trigger);
  document.body.appendChild(root);
  trigger.focus();

  const utils = render(
    <Dialog onClose={onClose} label="Test dialog" panelClassName="panel">
      <button>one</button>
      <button>two</button>
      <button>three</button>
    </Dialog>,
  );
  return { onClose, trigger, root, ...utils };
}

afterEach(() => {
  document.getElementById('root')?.remove();
});

describe('Dialog', () => {
  it('moves focus to the first focusable on open', () => {
    renderDialog();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'one' }));
  });

  it('marks the app root inert and aria-hidden while open, and restores on close', () => {
    const { root, unmount } = renderDialog();
    expect(root.hasAttribute('inert')).toBe(true);
    expect(root.getAttribute('aria-hidden')).toBe('true');
    unmount();
    expect(root.hasAttribute('inert')).toBe(false);
    expect(root.hasAttribute('aria-hidden')).toBe(false);
  });

  it('traps Tab from the last element back to the first', () => {
    renderDialog();
    const dialog = screen.getByRole('dialog');
    screen.getByRole('button', { name: 'three' }).focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'one' }));
  });

  it('traps Shift+Tab from the first element back to the last', () => {
    renderDialog();
    const dialog = screen.getByRole('dialog');
    screen.getByRole('button', { name: 'one' }).focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'three' }));
  });

  it('closes on Escape', () => {
    const { onClose } = renderDialog();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on backdrop mousedown but not on panel mousedown', () => {
    const { onClose } = renderDialog();
    const dialog = screen.getByRole('dialog');
    fireEvent.mouseDown(screen.getByRole('button', { name: 'one' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(dialog); // the overlay itself
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('pulls focus back into the dialog when its focused control is removed', () => {
    vi.useFakeTimers();
    try {
      renderDialog();
      const one = screen.getByRole('button', { name: 'one' });
      one.focus();
      // Simulate the focused control being removed by an in-dialog action,
      // which drops focus to <body> (outside the dialog).
      one.remove();
      fireEvent.focusOut(screen.getByRole('dialog'));
      vi.runAllTimers();
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns focus to the triggering element on close', () => {
    const { trigger, unmount } = renderDialog();
    unmount();
    expect(document.activeElement).toBe(trigger);
  });

  it('returns focus to the marked fallback when the trigger was removed while open (RF-136)', () => {
    const { trigger, root, unmount } = renderDialog();
    const fallback = document.createElement('button');
    fallback.setAttribute(DIALOG_FOCUS_FALLBACK_ATTR, '');
    root.appendChild(fallback);
    trigger.remove();
    unmount();
    expect(document.activeElement).toBe(fallback);
  });

  it('does not redirect to another surface when the trigger scope unmounts', () => {
    const other = document.createElement('button');
    other.setAttribute(DIALOG_FOCUS_FALLBACK_ATTR, '');
    const view = render(
      <div data-dialog-focus-scope="">
        <button data-dialog-focus-fallback="">Manage</button>
      </div>,
    );
    view.container.prepend(other);
    screen.getByRole('button', { name: 'Manage' }).focus();
    const dialog = render(
      <Dialog label="Connections" panelClassName="panel" onClose={vi.fn()}>
        Connect
      </Dialog>,
    );
    view.rerender(<></>);
    dialog.unmount();
    expect(document.activeElement).not.toBe(other);
  });

  it('preserves focus deliberately moved to a surviving control during close', () => {
    const { unmount } = renderDialog();
    const destination = document.createElement('button');
    document.body.appendChild(destination);
    destination.focus();
    unmount();
    expect(document.activeElement).toBe(destination);
    destination.remove();
  });

  it('prefers a trigger that still exists over the marked fallback', () => {
    const { trigger, root, unmount } = renderDialog();
    const fallback = document.createElement('button');
    fallback.setAttribute(DIALOG_FOCUS_FALLBACK_ATTR, '');
    root.appendChild(fallback);
    unmount();
    expect(document.activeElement).toBe(trigger);
  });
});
