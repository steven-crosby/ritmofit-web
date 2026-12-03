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
