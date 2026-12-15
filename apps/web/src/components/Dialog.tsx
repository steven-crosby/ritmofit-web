/**
 * Accessible modal dialog primitive. Centralizes the focus and keyboard behavior
 * every Ritmo Studio dialog needs (design-system `09` accessibility rules + the
 * pre-launch review's "complete modal focus management" finding):
 *
 * - Renders into a portal on `document.body` so the rest of the app (`#root`) can
 *   be marked `inert` + `aria-hidden` while the dialog is open — background
 *   controls become unfocusable and invisible to assistive tech.
 * - Moves focus into the dialog on open (an explicit `initialFocusRef`, else the
 *   first focusable, else the panel) and returns it to the previously-focused
 *   trigger on close.
 * - Traps Tab / Shift+Tab inside the panel and closes on Escape.
 * - Backdrop click (mousedown on the overlay itself, not a child) closes.
 * - Locks body scroll while open.
 *
 * It owns only chrome + behavior; callers supply the header (title + close
 * button) and body as `children`, so each dialog keeps its bespoke content.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

/**
 * Mark a control with this attribute to receive focus when a dialog closes and
 * the element that opened it no longer exists. Outside a focus scope, the first marked element in
 * document order wins.
 */
export const DIALOG_FOCUS_FALLBACK_ATTR = 'data-dialog-focus-fallback';

const fallbackSelector = `[${DIALOG_FOCUS_FALLBACK_ATTR}]`;

function captureFallback(trigger: HTMLElement | null) {
  const scope = trigger?.closest('[data-dialog-focus-scope]');
  if (!scope || !trigger?.matches(fallbackSelector)) {
    return () => document.querySelector<HTMLElement>(fallbackSelector);
  }

  // Capture the order before connecting a provider removes one or more rows.
  const actions = Array.from(scope.querySelectorAll<HTMLElement>(fallbackSelector));
  const index = actions.indexOf(trigger);
  return () => {
    if (!scope.isConnected) return null;
    for (let distance = 1; distance < actions.length; distance++) {
      // Prefer the following action for equally close neighbors.
      for (const neighbor of [actions[index + distance], actions[index - distance]]) {
        if (neighbor && scope.contains(neighbor)) return neighbor;
      }
    }
    // All original actions were replaced, e.g. by the standalone control.
    return scope.querySelector<HTMLElement>(fallbackSelector);
  };
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

let foregroundDialogs = 0;
const foregroundListeners = new Set<() => void>();

function subscribeForeground(listener: () => void) {
  foregroundListeners.add(listener);
  return () => foregroundListeners.delete(listener);
}

export function useForegroundDialogOpen() {
  return useSyncExternalStore(subscribeForeground, () => foregroundDialogs > 0);
}

let backgroundLocks = 0;
let bodyOverflow = '';

function lockBackground() {
  const root = document.getElementById('root');
  if (backgroundLocks++ === 0) {
    root?.setAttribute('inert', '');
    root?.setAttribute('aria-hidden', 'true');
    bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  return () => {
    if (--backgroundLocks !== 0) return;
    root?.removeAttribute('inert');
    root?.removeAttribute('aria-hidden');
    document.body.style.overflow = bodyOverflow;
  };
}

export function Dialog({
  onClose,
  label,
  panelClassName,
  initialFocusRef,
  automatic = false,
  children,
}: {
  onClose: () => void;
  /** Accessible name for the dialog (`aria-label`). */
  label: string;
  /** Tailwind classes for the panel surface (width, padding, radius, shadow). */
  panelClassName: string;
  /** Element to focus on open; defaults to the first focusable in the panel. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Automatic overlays yield to a dialog the instructor opened. */
  automatic?: boolean;
  children: ReactNode;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Keep the latest onClose without re-running the open/close effect (which must
  // run exactly once per mount so focus is captured and restored cleanly).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const focusablesIn = useCallback(
    () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []),
    [],
  );

  useLayoutEffect(() => {
    if (automatic) return;
    foregroundDialogs++;
    for (const listener of foregroundListeners) listener();
    return () => {
      foregroundDialogs--;
      for (const listener of foregroundListeners) listener();
    };
  }, [automatic]);

  // On open: remember the trigger, make the background inert, lock scroll, and
  // move focus into the dialog. On close: undo each and restore focus.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const fallback = captureFallback(previouslyFocused);
    const unlockBackground = lockBackground();

    const target = initialFocusRef?.current ?? focusablesIn()[0] ?? panelRef.current;
    target?.focus();

    // Focus guard: if focus leaves the dialog while it's open — e.g. the focused
    // control is removed by an in-dialog action (Connect → Disconnect), dropping
    // focus to <body> — pull it back so Tab/Escape keep working. The Tab handler
    // covers keyboard cycling; this covers programmatic focus loss. Background is
    // already `inert`, so the only escape route is element removal.
    const onFocusOut = () => {
      setTimeout(() => {
        const overlay = overlayRef.current;
        if (overlay && !overlay.contains(document.activeElement)) {
          (focusablesIn()[0] ?? panelRef.current)?.focus();
        }
      }, 0);
    };
    const overlay = overlayRef.current;
    overlay?.addEventListener('focusout', onFocusOut);

    return () => {
      overlay?.removeEventListener('focusout', onFocusOut);
      unlockBackground();
      // The trigger can be gone by now: a fix made inside the dialog may remove
      // the very row that offered it (RF-136). Land on a control the surface
      // marked as its fallback rather than dropping focus to <body>.
      const active = document.activeElement;
      if (active && active !== document.body && !overlay?.contains(active)) return;
      // A stable DOM id identifies the same opener after a row moves between shelves.
      const opener = previouslyFocused?.isConnected
        ? previouslyFocused
        : previouslyFocused?.id && document.getElementById(previouslyFocused.id);
      const returnTo = opener || fallback();
      returnTo?.focus?.();
    };
  }, [focusablesIn, initialFocusRef]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onCloseRef.current();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = focusablesIn();
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) {
      // Nothing to land on — keep focus on the panel rather than escaping it.
      e.preventDefault();
      panelRef.current?.focus();
      return;
    }
    const active = document.activeElement;
    const insidePanel = panelRef.current?.contains(active) ?? false;
    if (e.shiftKey && (active === first || !insidePanel)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !insidePanel)) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onMouseDown={(e) => e.target === e.currentTarget && onCloseRef.current()}
      onKeyDown={onKeyDown}
    >
      <div ref={panelRef} tabIndex={-1} className={panelClassName}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
