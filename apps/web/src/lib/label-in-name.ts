/**
 * WCAG 2.5.3 Label in Name: an interactive element's accessible name must contain the text it
 * visibly shows, so a voice-control user can say what they see. jsdom cannot run axe's
 * `label-content-name-mismatch`, so this reads the DOM directly: it lists every control whose
 * explicit name (`aria-label`, or `aria-labelledby`) leaves out its visible text.
 *
 * How it compares: both strings are lowercased and split into words (letters and digits, so
 * punctuation and case never matter), and the visible words must appear in the name as a whole
 * run of words. "Art" is not contained in "Start class", but "Start" is.
 *
 * Form fields (`input`, `select`, `textarea`) are matched by the selector but never flagged: their
 * visible text is a value or a separate `<label>`, not content inside the control, so this
 * checker reads none and skips them. It does not check a field's visible `<label>` against its
 * name (an `input type="button"` with a `value` is not checked either). Use
 * `labelInNameReport` and assert its counts so a test cannot pass while checking nothing.
 */
const CONTROLS =
  'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="switch"], [role="radio"], [role="searchbox"]';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export type LabelInNameReport = {
  /** Controls the selector matched, whether or not they were compared. */
  controls: number;
  /** Controls that have an explicit name and visible text, so their name was actually compared. */
  compared: number;
  mismatches: string[];
};

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function isFormField(el: Element): boolean {
  return el.matches('input, select, textarea');
}

function visibleText(el: Element): string {
  if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return '';
  if (isFormField(el)) return '';
  if (el.tagName === 'svg' || el.tagName === 'SVG') return '';
  let text = '';
  for (const node of Array.from(el.childNodes)) {
    // Only text and elements carry visible text; a comment (or a processing instruction) has
    // neither children nor attributes, so it is skipped rather than read as an Element.
    if (node.nodeType === TEXT_NODE) text += node.textContent ?? '';
    else if (node.nodeType === ELEMENT_NODE) text += ` ${visibleText(node as Element)} `;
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

/** True when the visible words appear in the name as a whole run of words. */
function containsWords(name: string, visible: string): boolean {
  return ` ${normalize(name)} `.includes(` ${visible} `);
}

export function labelInNameReport(root: ParentNode): LabelInNameReport {
  const report: LabelInNameReport = { controls: 0, compared: 0, mismatches: [] };
  for (const el of Array.from(root.querySelectorAll(CONTROLS))) {
    report.controls += 1;
    const name = explicitName(el);
    if (name == null) continue; // named from its content, which is its visible text
    const visible = normalize(visibleText(el));
    if (visible === '') continue;
    report.compared += 1;
    if (containsWords(name, visible)) continue;
    report.mismatches.push(
      `${el.tagName.toLowerCase()} "${name}" does not contain its visible text "${visible}"`,
    );
  }
  return report;
}

export function labelInNameMismatches(root: ParentNode): string[] {
  return labelInNameReport(root).mismatches;
}
