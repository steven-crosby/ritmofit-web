/**
 * WCAG 2.5.3 Label in Name: an interactive element's accessible name must contain the text it
 * visibly shows, so a voice-control user can say what they see. jsdom cannot run axe's
 * `label-content-name-mismatch`, so this reads the DOM directly: it lists every control whose
 * explicit name (`aria-label`, or `aria-labelledby`) leaves out its visible text.
 */
const CONTROLS =
  'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="switch"], [role="radio"], [role="searchbox"]';

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function visibleText(el: Element): string {
  if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return '';
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) return '';
  if (el.tagName === 'svg' || el.tagName === 'SVG') return '';
  let text = '';
  for (const node of Array.from(el.childNodes)) {
    text +=
      node.nodeType === Node.TEXT_NODE
        ? (node.textContent ?? '')
        : ` ${visibleText(node as Element)} `;
  }
  return text;
}

function explicitName(el: Element): string | null {
  const labelledby = el.getAttribute('aria-labelledby');
  if (labelledby) {
    return labelledby
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ');
  }
  return el.getAttribute('aria-label');
}

export function labelInNameMismatches(root: ParentNode): string[] {
  const out: string[] = [];
  for (const el of Array.from(root.querySelectorAll(CONTROLS))) {
    const name = explicitName(el);
    if (name == null) continue; // named from its content, which is its visible text
    const visible = normalize(visibleText(el));
    if (visible === '' || normalize(name).includes(visible)) continue;
    out.push(
      `${el.tagName.toLowerCase()} "${name}" does not contain its visible text "${visible}"`,
    );
  }
  return out;
}
