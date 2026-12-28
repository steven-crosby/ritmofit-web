/**
 * Live's own keys (RF-232), the same as the Mac's Live window: Space plays or pauses, ← and →
 * change track, Esc exits. The menu keys (⌘N, ⌘R, ⌘1, ⌘2) stay Mac only, because browsers use them.
 */
import { useEffect, useRef } from 'react';

export type LiveKeyAction = 'toggle' | 'previous' | 'next' | 'exit';

const ACTIONS: Record<string, LiveKeyAction> = {
  ' ': 'toggle',
  ArrowLeft: 'previous',
  ArrowRight: 'next',
  Escape: 'exit',
};

const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
/** Controls that Space already activates. */
const PRESSABLE = 'button, summary, [role="button"], [role="tab"]';

/** What a key press means to Live, or null when it belongs to something else. */
export function liveKeyAction(event: KeyboardEvent): LiveKeyAction | null {
  const action = ACTIONS[event.key];
  if (!action || event.isComposing) return null;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  // The seek strip and the view toggle act on their own keys and mark them handled.
  if (event.defaultPrevented) return null;
  // Nothing behind an open dialog reacts, even if focus has fallen out of it.
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return null;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(TYPING)) return null;
  if (action === 'toggle' && target?.closest(PRESSABLE)) return null;
  return action;
}

/**
 * Listen for Live's keys while it is on screen. The bubble phase matters: a focused control and an
 * open dialog both see the key first.
 */
export function useLiveKeys(actions: Partial<Record<LiveKeyAction, () => void>>) {
  const latest = useRef(actions);
  latest.current = actions;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = liveKeyAction(event);
      const run = action && latest.current[action];
      if (!run) return;
      // A held key acts once. Its repeats would skip tracks, and a held Space would scroll away.
      event.preventDefault();
      if (!event.repeat) run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
