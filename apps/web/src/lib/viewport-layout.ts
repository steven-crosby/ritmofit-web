/** Run layout measurements on mount and whenever the viewport or a measured element resizes. */
export function observeViewportLayout(update: () => void, ...elements: HTMLElement[]) {
  update();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
  for (const element of elements) observer?.observe(element, { box: 'border-box' });
  window.addEventListener('resize', update);
  return () => {
    observer?.disconnect();
    window.removeEventListener('resize', update);
  };
}

/** Put an explicit Builder destination in the available viewport after focus. */
export function focusBuilderTarget(target: HTMLElement | null | undefined) {
  if (!target) return;
  target.setAttribute('data-builder-entry', '');
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'center' });
}
