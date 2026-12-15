// RF-237: 05 › Buttons draws every button `rounded-control sm:rounded-pill` (10 px below the sm
// breakpoint, a pill from 640 px) unless a row of its "Radius exceptions" table names it. This
// audit reads each component's source with the TypeScript parser, resolves its `className`
// (string, template, ternary and same-file or shared constants), and fails on a `<button>` or a
// button-styled `<a>` that is neither conforming nor in one of the exception classes below. It
// reads class strings, so it cannot see a radius that is set in a stylesheet or computed at run
// time; the `index.css` button classes and the mockup `.button` are checked separately. It reads
// `src/components/*.tsx` and the app shell beside it (`src/*.tsx`, such as App.tsx's skip link).
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import components from '../../../ritmofit_design_system/05-components.md?raw';

// Vitest hands a stylesheet imported with `?raw` back empty, so the CSS files are read directly.
const readText = (relative: string): string =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');
const indexCss = readText('./index.css');
const themeCss = readText('../../../ritmofit_design_system/mockups/theme.css');

const sources = import.meta.glob<string>(['./*.tsx', './components/*.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Files whose buttons this audit does not judge, each with its reason (05 › Buttons). */
const EXEMPT_FILES: Record<string, string> = {
  'MarketingPage.tsx': "signed-out calls to action: the owner's call whether phones keep the pill",
  'ExploreDialog.tsx': 'deferred surface (AGENTS.md › Product Boundaries)',
  'ShareDialog.tsx': 'deferred surface (AGENTS.md › Product Boundaries)',
  'TeamsDialog.tsx': 'deferred surface (AGENTS.md › Product Boundaries)',
};

type Verdict =
  | 'ok'
  | 'no-radius'
  | 'chip'
  | 'row'
  | 'handle'
  | 'icon'
  | 'close'
  | 'link'
  | 'inline'
  | 'unresolved'
  | 'FAIL';

const UNRESOLVED = '@@UNRESOLVED@@';

function hasToken(classes: string, token: string): boolean {
  return classes.split(/\s+/).includes(token);
}

/** Every radius utility in a class string, with its variant prefix (`rounded-md`, `sm:rounded-pill`). */
function radiusTokens(classes: string): string[] {
  return classes.split(/\s+/).filter((t) => /(^|:)rounded(-|$)/.test(t));
}

/** Visible text that is only a close glyph (or nothing, an icon component): a close mark. */
function isCloseGlyph(text: string): boolean {
  const visible = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/[{}'"`]/g, ' ')
    .replace(/\s+/g, '');
  return /^[✕×✖]?$/.test(visible);
}

const BORDER = /(^|\s)border(-(?!l\b|r\b|t\b|b\b)[a-z][\w/-]*)?(?=\s|$)/;

/** Chip and toggle semantics only (05 › Chips & toggles): a pressed, checked or selected state. */
const CHIP_ROLES = new Set(['radio', 'tab', 'switch']);

type Attrs = Map<string, string>;

/** Classifies one resolved class string of a `<button>` or `<a>` with these attributes. */
export function judge(tag: string, attrs: Attrs, classes: string, text = ''): Verdict {
  if (classes.includes(UNRESOLVED)) return 'unresolved';
  const shaped =
    BORDER.test(classes) ||
    /(^|\s)bg-(?!transparent)/.test(classes) ||
    /(^|\s)rf-btn-/.test(classes);
  const radius = radiusTokens(classes);
  if (hasToken(classes, 'rounded-control') && hasToken(classes, 'sm:rounded-pill')) return 'ok';
  // A shaped control must carry a radius utility; an unshaped one (a composite, a bare text link)
  // draws nothing at rest.
  if (radius.length === 0) return shaped ? 'FAIL' : 'no-radius';
  // The radii a row, handle, icon or close mark may draw: a single scale value (or the circle it
  // draws from 640 px), never a one-off such as `rounded-md` or `rounded-[7px]`.
  const own = radius.every((t) =>
    ['rounded-control', 'rounded-pill', 'rounded-card', 'sm:rounded-full'].includes(t),
  );
  const single = radius.length === 1 && own;
  if (
    (['aria-pressed', 'aria-checked', 'aria-selected'].some((a) => attrs.has(a)) ||
      CHIP_ROLES.has(attrs.get('role') ?? '')) &&
    radius.length === 1 &&
    (radius[0] === 'rounded-pill' || radius[0] === 'rounded-control')
  ) {
    return 'chip';
  }
  // Rows, cards and menu items: the row's own radius, on a control that spans its row (full
  // width, a flex-1 share of it, a card, or a multi-column grid row). A left-aligned button of
  // its own width is a button.
  if (
    /(^|\s)text-left(?=\s|$)/.test(classes) &&
    /(^|\s)(w-full|flex-1|rounded-card|grid-cols-\S+)(?=\s|$)/.test(classes) &&
    single
  ) {
    return 'row';
  }
  // Sliders and drag handles: a drag cursor, not merely `absolute`.
  if (/(^|\s)(cursor-grab|cursor-ew-resize)(?=\s|$)/.test(classes) && own) {
    return 'handle';
  }
  // The dialogs' close mark (✕): an unshaped icon (no border, fill or `rf-btn-*`) with its own
  // radius, control or circle, at every width, that shows no words. A shaped, labeled Close button
  // is a normal button, and so is an unshaped one that reads "Close".
  if (
    /^Close\b/.test(attrs.get('aria-label') ?? '') &&
    isCloseGlyph(text) &&
    !shaped &&
    single &&
    (radius[0] === 'rounded-control' || radius[0] === 'rounded-pill')
  ) {
    return 'close';
  }
  // Icon-only and fixed-size controls: no horizontal padding, 44 px wide.
  if (/(^|\s)(min-w-11|w-11)(?=\s|$)/.test(classes) && !/(^|\s)px-/.test(classes) && own) {
    return 'icon';
  }
  if (tag === 'a' && !shaped) return 'link';
  // A lone cyan inline action keeps exactly `rounded-control` (checked against its siblings below).
  if (!shaped && hasToken(classes, 'text-interactive')) {
    return radius.length === 1 && radius[0] === 'rounded-control' ? 'inline' : 'FAIL';
  }
  return 'FAIL';
}

interface Found {
  file: string;
  line: number;
  tag: string;
  text: string;
  variants: string[];
  verdicts: Verdict[];
  /** The JSX element or fragment the button is a direct child of: its row. */
  row: string;
}

/** A component source the audit reads, named by its file name. */
interface Source {
  name: string;
  src: string;
}

const componentSources: Source[] = Object.entries(sources)
  .map(([key, src]) => ({ name: key.replace(/^\.\/(components\/)?/, ''), src }))
  .filter(({ name }) => !name.includes('.test.') && !(name in EXEMPT_FILES));

/**
 * Audits the app's component sources, or the given ones instead (synthetic sources, for the
 * locks below).
 */
function audit(files: Source[] = componentSources): Found[] {
  const parsed = new Map<string, { sf: ts.SourceFile; consts: Map<string, ts.Expression> }>();
  // Every file's top-level-or-nested constant by name. A name defined in more than one file is
  // only resolved across files when every definition reads the same (no first-wins guess).
  const shared = new Map<string, { node: ts.Expression; file: string }[]>();
  for (const { name, src } of files) {
    const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const consts = new Map<string, ts.Expression>();
    const collect = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name)) {
        consts.set(n.name.text, n.initializer);
        shared.set(n.name.text, [
          ...(shared.get(n.name.text) ?? []),
          { node: n.initializer, file: name },
        ]);
      }
      ts.forEachChild(n, collect);
    };
    collect(sf);
    parsed.set(name, { sf, consts });
  }

  /** Every class string a `className` expression can produce. */
  const variants = (n: ts.Node | undefined, file: string): string[] => {
    if (!n) return [''];
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n))
      return variants(n.expression, file);
    if (ts.isJsxExpression(n)) return variants(n.expression, file);
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return [n.text];
    if (ts.isTemplateExpression(n)) {
      let acc = [n.head.text];
      for (const span of n.templateSpans) {
        const v = variants(span.expression, file);
        acc = acc.flatMap((a) => v.map((x) => a + x + span.literal.text));
      }
      return acc;
    }
    if (ts.isConditionalExpression(n)) {
      return [...variants(n.whenTrue, file), ...variants(n.whenFalse, file)];
    }
    if (ts.isBinaryExpression(n)) {
      const kind = n.operatorToken.kind;
      if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return [...variants(n.right, file), ''];
      if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken) {
        return [...variants(n.left, file), ...variants(n.right, file)];
      }
      if (kind === ts.SyntaxKind.PlusToken) {
        const right = variants(n.right, file);
        return variants(n.left, file).flatMap((a) => right.map((b) => a + b));
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      // `${base} ${className}`.trim()
      if (n.expression.name.text === 'trim') return variants(n.expression.expression, file);
    }
    if (ts.isIdentifier(n)) {
      const local = parsed.get(file)?.consts.get(n.text);
      if (local) return variants(local, file);
      const others = shared.get(n.text) ?? [];
      const texts = new Set(others.map((o) => o.node.getText()));
      const [one] = others;
      if (one && texts.size === 1) return variants(one.node, one.file);
      // A `className` prop the caller adds to a base class.
      if (n.text === 'className') return [''];
    }
    return [UNRESOLVED];
  };

  /** The nearest enclosing JSX element or fragment, as `file:line` (siblings share it). */
  const rowOf = (n: ts.Node, sf: ts.SourceFile, file: string): string => {
    let cur: ts.Node | undefined = ts.isJsxOpeningElement(n) ? n.parent.parent : n.parent;
    while (cur && !ts.isJsxElement(cur) && !ts.isJsxFragment(cur)) cur = cur.parent;
    // A button with no JSX parent (a component's root) has no row to share.
    const at = (node: ts.Node): string =>
      `${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    return cur ? at(cur) : `${at(n)} (alone)`;
  };

  const found: Found[] = [];
  for (const [file, { sf }] of parsed) {
    const visit = (n: ts.Node): void => {
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName.getText();
        if (tag === 'button' || tag === 'a') {
          const props = n.attributes.properties.filter(ts.isJsxAttribute);
          const attrs: Attrs = new Map(
            props.map((p) => {
              const init = p.initializer;
              const value =
                init && ts.isStringLiteral(init)
                  ? init.text
                  : init &&
                      ts.isJsxExpression(init) &&
                      init.expression &&
                      ts.isStringLiteralLike(init.expression)
                    ? init.expression.text
                    : init &&
                        ts.isJsxExpression(init) &&
                        init.expression &&
                        ts.isTemplateExpression(init.expression)
                      ? init.expression.head.text
                      : '';
              return [p.name.getText(), value];
            }),
          );
          const cn = props.find((p) => p.name.getText() === 'className');
          if (cn?.initializer) {
            const vs = variants(cn.initializer, file);
            const el = ts.isJsxOpeningElement(n) ? n.parent : n;
            const text = ts.isJsxElement(el) ? el.children.map((c) => c.getText()).join(' ') : '';
            found.push({
              file,
              line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
              tag,
              text,
              variants: vs,
              verdicts: vs.map((v) => judge(tag, attrs, v, text)),
              row: rowOf(n, sf, file),
            });
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return found;
}

const found = audit();
const verdictsOf = (f: Found): Verdict[] => f.verdicts;

/**
 * Pre-existing buttons that fail the stricter audit and are outside RF-237's scope. Each entry is
 * `File.tsx:<first class tokens>` with the reason; the list is meant to stay empty.
 */
const ALLOWLIST: Record<string, string> = {};

/** Rows whose lone cyan inline action sits below, not beside, a rule-following button. */
const PAIR_ALLOWLIST: Record<string, string> = {
  'Login.tsx:365': 'stacked form links below the submit button (flex-col, self-start), not a row',
  'ResetPassword.tsx:183':
    'stacked Back to sign in link below the submit button (flex-col, self-start), not a row',
};

/**
 * The paired-control rule (05: "the paired buttons of one dialog, card or row"; RF-237 line 4):
 * in a row that holds a button following the rule, every cyan inline action or unshaped text
 * link of that row follows it too, unless the control's `file:line` is in `allow`.
 */
function pairedMismatches(items: Found[], allow: Record<string, string>): string[] {
  const rows = new Map<string, Found[]>();
  for (const f of items) rows.set(f.row, [...(rows.get(f.row) ?? []), f]);
  const mismatched: string[] = [];
  for (const [row, members] of rows) {
    const follows = members.some((m) => verdictsOf(m).every((v) => v === 'ok'));
    if (!follows) continue;
    for (const m of members) {
      // An unshaped text link in the row is a paired control too (RF-249 line 41).
      const paired = verdictsOf(m).some((v) => v === 'inline' || v === 'link');
      if (paired && !(`${m.file}:${m.line}` in allow)) {
        mismatched.push(`${m.file}:${m.line} in row ${row}`);
      }
    }
  }
  return mismatched;
}

/** 05 › Radius exceptions: the only files whose chips keep `control` at every width. */
const CHIP_CONTROL_FILES = new Set([
  // Not chips: the strip's selectable track segments are blocks of the timeline, which 05's
  // Icon-only row keeps at their own radius.
  'TimelineStrip.tsx',
  'IntensitySegmentedControl.tsx',
  'PasswordField.tsx',
  'Dashboard.tsx',
]);

const label = (f: Found): string => f.text.replace(/\s+/g, ' ').trim();

describe('RF-237: buttons follow 05 › Buttons radius rule', () => {
  it('judges the buttons it should (the audit cannot pass by finding nothing)', () => {
    expect(found.length).toBeGreaterThan(150);
    expect(found.filter((f) => verdictsOf(f).every((v) => v === 'ok')).length).toBeGreaterThan(100);
    // Each exception class of the 05 table is exercised by at least one real control.
    for (const kind of ['chip', 'row', 'handle', 'icon', 'close', 'link', 'inline'] as const) {
      expect(
        found.some((f) => verdictsOf(f).includes(kind)),
        kind,
      ).toBe(true);
    }
  });

  it('classifies synthetic controls as the 05 table says', () => {
    const none: Attrs = new Map();
    const copper = 'min-h-11 rf-btn-primary px-4';
    expect(judge('button', none, `${copper} rounded-pill`)).toBe('FAIL');
    expect(judge('button', none, `${copper} rounded-control`)).toBe('FAIL');
    expect(judge('button', none, `${copper} rounded-control sm:rounded-pill`)).toBe('ok');
    // A shaped control with no radius, or a radius the rule does not name, fails.
    expect(judge('button', none, copper)).toBe('FAIL');
    expect(judge('button', none, 'border border-border px-3 text-text-secondary')).toBe('FAIL');
    expect(judge('button', none, 'bg-bg-raised px-3 text-interactive')).toBe('FAIL');
    for (const r of ['rounded-md', 'rounded-full', 'rounded-card', 'rounded-[7px]', 'rounded']) {
      expect(judge('button', none, `border border-border px-3 ${r}`), r).toBe('FAIL');
      expect(judge('button', none, `px-2 text-interactive ${r}`), r).toBe('FAIL');
    }
    expect(
      judge('button', none, 'rounded-input border border-interactive px-3 text-interactive'),
    ).toBe('FAIL');
    expect(judge('button', none, 'rounded-pill px-3 text-text-tertiary')).toBe('FAIL');
    expect(judge('button', none, 'rounded-control px-3 text-state-danger')).toBe('FAIL');
    expect(judge('button', none, 'rounded-control border border-border px-3')).toBe('FAIL');
    // Chips: pressed, checked or selected state, or a radio, tab or switch role. Nothing else.
    const chip = 'rounded-pill border px-3';
    expect(judge('button', new Map([['aria-pressed', '']]), chip)).toBe('chip');
    expect(judge('button', new Map([['role', 'tab']]), chip)).toBe('chip');
    expect(judge('button', new Map([['role', 'switch']]), chip)).toBe('chip');
    expect(judge('button', new Map([['role', 'slider']]), chip)).toBe('FAIL');
    expect(judge('button', new Map([['role', 'button']]), chip)).toBe('FAIL');
    expect(judge('button', new Map([['aria-pressed', '']]), 'rounded-md border px-3')).toBe('FAIL');
    // An inline action is exactly `rounded-control`, cyan, and has no border or fill.
    expect(judge('button', none, 'rounded-control px-2 text-interactive')).toBe('inline');
    expect(judge('button', none, 'rounded-pill px-2 text-interactive')).toBe('FAIL');
    expect(judge('button', none, 'rounded-input px-2 text-interactive')).toBe('FAIL');
    expect(judge('button', none, 'rounded-control rounded-pill px-2 text-interactive')).toBe(
      'FAIL',
    );
    // Other exception classes.
    expect(judge('button', none, 'flex h-11 w-11 rounded-control border')).toBe('icon');
    expect(judge('button', none, 'flex min-w-11 rounded-md')).toBe('FAIL');
    expect(judge('button', none, 'flex w-full rounded-control text-left')).toBe('row');
    expect(judge('button', none, 'flex w-full rounded-md text-left')).toBe('FAIL');
    expect(judge('button', none, 'absolute top-0 cursor-ew-resize rounded-control')).toBe('handle');
    expect(judge('button', none, 'flex flex-1 rounded-control text-left')).toBe('row');
    expect(judge('button', none, 'grid grid-cols-[auto_1fr] rounded-control text-left')).toBe(
      'row',
    );
    expect(judge('button', none, 'flex rounded-card text-left')).toBe('row');
    // RF-249 line 41: a left-aligned button of its own width is not a row, and `absolute`
    // alone is not a drag handle.
    expect(judge('button', none, 'rounded-control border border-border px-3 text-left')).toBe(
      'FAIL',
    );
    expect(judge('button', none, 'rounded-control bg-bg-raised px-3 text-left')).toBe('FAIL');
    expect(judge('button', none, 'absolute top-0 rounded-control')).toBe('FAIL');
    expect(judge('button', none, 'absolute top-0 border rounded-pill')).toBe('FAIL');
    const close = new Map([['aria-label', 'Close dialog']]);
    expect(judge('button', close, 'rounded-pill px-2 text-text-tertiary')).toBe('close');
    expect(judge('button', close, 'rounded-pill px-2 text-text-tertiary', '✕')).toBe('close');
    expect(
      judge('button', close, 'rounded-control px-2', '<span aria-hidden="true">×</span>'),
    ).toBe('close');
    expect(judge('button', close, 'rounded-pill px-2', '<XMarkIcon className="h-4 w-4" />')).toBe(
      'close',
    );
    // RF-249 line 41: a Close label on an unshaped control that shows words is not a close mark.
    expect(judge('button', close, 'rounded-pill px-2 text-text-tertiary', 'Close')).toBe('FAIL');
    expect(judge('button', close, 'rounded-pill px-2', "{done ? 'Close' : 'Cancel'}")).toBe('FAIL');
    expect(judge('button', close, 'rounded-md px-2 text-text-tertiary')).toBe('FAIL');
    expect(judge('button', none, 'rounded-pill px-2 text-text-tertiary')).toBe('FAIL');
    // A shaped, labeled Close button is not a close mark: only the rule passes.
    expect(judge('button', close, 'rounded-control border border-interactive px-3')).toBe('FAIL');
    expect(judge('button', close, 'rounded-control rf-btn-primary px-3')).toBe('FAIL');
    expect(
      judge('button', close, 'rounded-control sm:rounded-pill border border-interactive px-3'),
    ).toBe('ok');
    expect(judge('a', none, 'rounded-control px-2 text-text-secondary')).toBe('link');
    expect(judge('a', none, 'rounded-pill border px-3 text-interactive')).toBe('FAIL');
    expect(judge('button', none, 'min-h-11 px-2')).toBe('no-radius');
  });

  it('has no outlined, ghost, destructive, paired or copper button with a fixed radius', () => {
    const failures = found
      .filter((f) => verdictsOf(f).includes('FAIL'))
      .map((f) => {
        const i = verdictsOf(f).indexOf('FAIL');
        return `${f.file}:${f.line} <${f.tag}> ${f.variants[i]}`;
      })
      .filter(
        (line) =>
          !Object.keys(ALLOWLIST).some(
            (k) =>
              line.startsWith(`${k.split(':')[0]}:`) &&
              line.includes(k.split(':').slice(1).join(':')),
          ),
      );
    expect(failures).toEqual([]);
  });

  it('resolves every button class it judges', () => {
    expect(
      found.filter((f) => verdictsOf(f).includes('unresolved')).map((f) => `${f.file}:${f.line}`),
    ).toEqual([]);
  });

  it('gives every copper primary outside the exempt files both radii', () => {
    const primaries = found.filter((f) => f.variants.some((v) => hasToken(v, 'rf-btn-primary')));
    expect(primaries.length).toBeGreaterThan(30);
    for (const f of primaries) {
      for (const v of f.variants.filter((x) => hasToken(x, 'rf-btn-primary'))) {
        expect(
          hasToken(v, 'rounded-control') && hasToken(v, 'sm:rounded-pill'),
          `${f.file}:${f.line}`,
        ).toBe(true);
      }
    }
  });

  it('every EXEMPT_FILES entry still names a component file', () => {
    const missing = Object.keys(EXEMPT_FILES).filter(
      (file) => !Object.hasOwn(sources, `./components/${file}`),
    );
    expect(missing).toEqual([]);
  });

  // Paired controls (05: "the paired buttons of one dialog, card or row"; RF-237 line 4). A cyan
  // inline action that shares its row with a button that follows the rule must follow it too, or
  // the row's corners differ from 640 px up. Only a lone inline action keeps `rounded-control`.
  it('every PAIR_ALLOWLIST entry still names a paired control the row rule would flag', () => {
    for (const key of Object.keys(PAIR_ALLOWLIST)) {
      const [file, line] = key.split(':');
      const entry = found.find((f) => f.file === file && String(f.line) === line);
      expect(entry, key).toBeDefined();
      if (!entry) continue;
      // Still an inline action or text link (RF-249 line 41), not a control that moved or now
      // follows the rule, and still beside a rule-following button, or the entry is stale.
      expect(
        verdictsOf(entry).some((v) => v === 'inline' || v === 'link'),
        `${key} is an inline action or link`,
      ).toBe(true);
      expect(
        found.some(
          (f) => f !== entry && f.row === entry.row && verdictsOf(f).every((v) => v === 'ok'),
        ),
        `${key} shares its row with a rule-following button`,
      ).toBe(true);
    }
  });

  it('keeps chips at control only in the files 05 names (RF-249 line 41)', () => {
    const controlChips = found.filter((f) =>
      f.variants.some(
        (v, i) =>
          f.verdicts[i] === 'chip' &&
          radiusTokens(v).includes('rounded-control') &&
          // A fixed-size pressed control (a colour swatch) is also an icon-size control, which
          // 05's Icon-only row lets keep `control`.
          judge(f.tag, new Map(), v, f.text) !== 'icon',
      ),
    );
    expect(controlChips.length).toBeGreaterThan(0);
    expect(
      controlChips.filter((f) => !CHIP_CONTROL_FILES.has(f.file)).map((f) => `${f.file}:${f.line}`),
    ).toEqual([]);
  });

  it('keeps the buttons of one row consistent from 640 px up', () => {
    expect(pairedMismatches(found, PAIR_ALLOWLIST)).toEqual([]);
  });

  // RF-249 line 57: lock the "unshaped link counts as paired" rule on its own. The real links
  // in such rows are in PAIR_ALLOWLIST, so dropping 'link' from the rule passes every other test.
  it('counts an unshaped text link beside a rule-following button as paired (RF-249 line 57)', () => {
    const rule = 'min-h-11 rf-btn-secondary rounded-control sm:rounded-pill px-4';
    const control = (line: number, tag: string, classes: string, row: string): Found => {
      const none: Attrs = new Map();
      return {
        file: 'Synthetic.tsx',
        line,
        tag,
        text: '',
        variants: [classes],
        verdicts: [judge(tag, none, classes)],
        row,
      };
    };
    const button = control(1, 'button', rule, 'Synthetic.tsx:1');
    const link = control(2, 'a', 'rounded-control px-2 text-text-secondary', 'Synthetic.tsx:1');
    const inline = control(3, 'button', 'rounded-control px-2 text-interactive', 'Synthetic.tsx:1');
    expect(link.verdicts).toEqual(['link']);
    expect(inline.verdicts).toEqual(['inline']);
    expect(pairedMismatches([button, link], {})).toEqual([
      'Synthetic.tsx:2 in row Synthetic.tsx:1',
    ]);
    expect(pairedMismatches([button, inline], {})).toEqual([
      'Synthetic.tsx:3 in row Synthetic.tsx:1',
    ]);
    // An allowlisted link passes, and a link with no rule-following button in its row is not paired.
    expect(pairedMismatches([button, link], { 'Synthetic.tsx:2': 'synthetic' })).toEqual([]);
    const lone = control(4, 'a', 'rounded-control px-2 text-text-secondary', 'Synthetic.tsx:9');
    expect(pairedMismatches([lone], {})).toEqual([]);
  });

  // RF-249 line 56: lock the "no first-wins across files" shared-constant rule. No constant is
  // defined differently in two files today, so reverting the rule to `if (one)` passes every
  // other test. Synthetic sources define one constant twice, with different values.
  it('leaves a shared constant unresolved when its definitions differ across files (RF-249 line 56)', () => {
    const user = (name: string) => ({
      name,
      src: 'export const A = () => <button type="button" className={RF293_SHARED}>Go</button>;\n',
    });
    const def = (name: string, value: string) => ({
      name,
      src: `const RF293_SHARED = '${value}';\n`,
    });
    const pill = 'min-h-11 rf-btn-primary rounded-pill px-4';
    const rule = 'min-h-11 rf-btn-primary rounded-control sm:rounded-pill px-4';
    const verdicts = (items: Found[], file: string) =>
      items.filter((f) => f.file === file).map((f) => f.verdicts);

    // Two files define it differently: the user cannot be resolved from either (no first-wins).
    const ambiguous = audit([
      def('SyntheticA.tsx', pill),
      def('SyntheticB.tsx', rule),
      user('SyntheticC.tsx'),
    ]);
    expect(verdicts(ambiguous, 'SyntheticC.tsx')).toEqual([['unresolved']]);
    // The same, with the definitions in the other order.
    const swapped = audit([
      def('SyntheticB.tsx', rule),
      def('SyntheticA.tsx', pill),
      user('SyntheticC.tsx'),
    ]);
    expect(verdicts(swapped, 'SyntheticC.tsx')).toEqual([['unresolved']]);
    // Defined in two files with the same value: resolved.
    const same = audit([
      def('SyntheticA.tsx', rule),
      def('SyntheticB.tsx', rule),
      user('SyntheticC.tsx'),
    ]);
    expect(verdicts(same, 'SyntheticC.tsx')).toEqual([['ok']]);
    // Defined in one other file: resolved.
    const single = audit([def('SyntheticA.tsx', pill), user('SyntheticC.tsx')]);
    expect(verdicts(single, 'SyntheticC.tsx')).toEqual([['FAIL']]);
  });

  // The rows RF-237 fixed for line 4's "paired controls", named by label and checked pairwise.
  it.each<[string, string[]]>([
    ['ChoreographyEditor.tsx', ['Save', 'Cancel']],
    ['ChoreographyEditor.tsx', ['Edit', 'Delete']],
    ['SegmentBand.tsx', ['Save', 'Cancel']],
    ['SegmentBand.tsx', ['Edit', 'Delete']],
    ['ClassPlanBlocks.tsx', ['Edit block', 'Move earlier', 'Move later']],
    ['Dashboard.tsx', ['Rename', "{cls.coverImageUrl ? 'Change cover' : 'Upload cover'}"]],
    ['CustomMovesDialog.tsx', ['Save', 'Cancel']],
    ['CustomMovesDialog.tsx', ['Edit', 'Delete']],
    ['UpdatePrompt.tsx', ['Later', 'Reload now']],
  ])('%s: the %j buttons share one radius rule', (file: string, labels: string[]) => {
    for (const l of labels) {
      const matches = found.filter((f) => f.file === file && label(f) === l);
      expect(matches.length, `${file} "${l}"`).toBeGreaterThan(0);
      for (const f of matches) {
        expect(
          verdictsOf(f).every((v) => v === 'ok'),
          `${f.file}:${f.line} "${l}"`,
        ).toBe(true);
      }
    }
  });

  it('TrackSearch: the saved playlist Retry button takes rounded-control sm:rounded-pill', () => {
    const matches = found.filter(
      (f) =>
        f.file === 'TrackSearch.tsx' &&
        label(f).includes('`Retry ${remainingPlaylistTrackCount} remaining`'),
    );
    expect(matches).toHaveLength(1);
    expect(verdictsOf(matches[0]!).every((v) => v === 'ok')).toBe(true);
  });

  // RF-237 acceptance lines 1, 2 and 4 name these controls; each is found by its exact label.
  it.each<[string, string]>([
    ['ClassesHome.tsx', '<span aria-hidden="true">+</span> Create'],
    ['CustomMovesDialog.tsx', 'Save'],
    ['Dashboard.tsx', "{saving ? 'Saving…' : 'Save profile'}"],
    [
      'Dashboard.tsx',
      "{creatingId === selectedPlaylist.playlistId ? 'Creating...' : 'Start class'}",
    ],
    ['PlaylistSongPicker.tsx', '{confirmLabel}'],
    ['SongPicks.tsx', "{creating ? 'Creating…' : 'Create class'}"],
    ['TrackSearch.tsx', 'Confirm previous import'],
    ['TrackSearch.tsx', 'Edit selection'],
    ['TrackSearch.tsx', 'Manage connections'],
    ['UpdatePrompt.tsx', 'Later'],
    ['UpdatePrompt.tsx', 'Reload now'],
    ['LiveWorkspace.tsx', 'Edit'],
    ['Dashboard.tsx', 'Add a playlist'],
    ['ConnectionsDialog.tsx', 'Disconnect {providerLabel(provider)}'],
    ['App.tsx', 'Skip to main content'],
  ])('%s: the "%s" button takes rounded-control sm:rounded-pill', (file: string, text: string) => {
    const matches = found.filter((f) => f.file === file && label(f) === text);
    expect(matches.length, `${file} "${text}"`).toBeGreaterThan(0);
    for (const f of matches) {
      expect(
        verdictsOf(f).every((v) => v === 'ok'),
        `${f.file}:${f.line} "${text}"`,
      ).toBe(true);
    }
  });
});

// RF-249 line 42: buttons whose label is a conditional, found by how the label ends.
it.each<[string, string]>([
  ['SourceList.tsx', ": 'Add'}"],
  ['TrackSearch.tsx', '`Import all ${results.length}`}'],
  ['TrackSearch.tsx', ": 'Import'}"],
])(
  '%s: the button whose label ends %j takes rounded-control sm:rounded-pill',
  (file: string, end: string) => {
    const matches = found.filter((f) => f.file === file && label(f).endsWith(end));
    expect(matches.length, `${file} "${end}"`).toBe(1);
    const [match] = matches;
    expect(match && verdictsOf(match).every((v) => v === 'ok')).toBe(true);
  },
);

const MUSIC_HEADER_BUTTON = '[data-music-layout] > header > button';

/**
 * How many style rules have `selector` in a selector list, counted by the list's opening
 * `{` (RF-249 line 62). Comments are stripped first, and every `{`, `}` and `;` ends a
 * prelude, so the first rule inside an @media, @supports or @layer block, and a rule after a
 * comment, are counted too. A selector that extends `selector` on the same element, such as
 * `html <selector>` or `<selector>:not(:disabled)`, counts as another rule for it. A selector whose subject carries `:hover` is a hover state, not the base rule, and is not
 * counted. RF-249 lines 90-92: CSS identifier escapes are decoded first; :is() and :where()
 * arguments are matched as if written in the selector's place, so `:is(<selector>)` counts; and
 * `<selector>:not(:hover)`, which styles the normal state, counts, while a subject that is
 * hovered, such as `<selector>:hover` or `<selector>:is(:hover)`, does not.
 */
function selectorRuleCount(css: string, selector: string): number {
  const source = decodeCssEscapes(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  const target = selector.replace(/\s+/g, ' ').trim();
  const targetsPlain = (item: string): boolean => {
    const at = item.lastIndexOf(target);
    if (at < 0) return false;
    const before = item.slice(0, at);
    const after = item.slice(at + target.length);
    // The target must start a compound: at the start, or after a combinator or whitespace.
    if (before !== '' && !/[\s>+~]$/.test(before)) return false;
    // ...and be the subject: nothing may follow it, or only more of the same compound.
    if (after !== '' && !/^[:.#[\w-]/.test(after)) return false;
    // A :not(:hover) on the subject applies in the normal state, so it does not make a hover rule.
    const state = after.replace(/:not\(\s*:hover\s*\)/gi, '');
    return !/:hover(?![\w-])/i.test(state);
  };
  const targets = (item: string): boolean => expandIsWhere(item).some(targetsPlain);
  let count = 0;
  let prelude = '';
  let depth = 0; // depth inside (), [] or quotes, where braces and ; are not structural
  let quote: string | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i] ?? '';
    if (quote) {
      prelude += c;
      if (c === '\\') {
        prelude += source[i + 1] ?? '';
        i += 1;
      } else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === '{' || c === '}' || c === ';')) {
      const head = prelude.replace(/\s+/g, ' ').trim();
      if (c === '{' && head !== '' && !head.startsWith('@')) {
        if (splitSelectorList(head).some(targets)) count += 1;
      }
      prelude = '';
      continue;
    }
    prelude += c;
  }
  return count;
}

/**
 * CSS identifier escapes decoded (RF-249 line 92): `\6f` or `\6f ` is "o", and `\x` is "x".
 * An escaped newline is kept as written, and a null or out-of-range code point becomes U+FFFD.
 */
function decodeCssEscapes(css: string): string {
  return css.replace(
    /\\(?:([\da-f]{1,6})(?:\r\n|[ \t\n\r\f])?|(\r\n|[\n\r\f])|([\s\S]))/gi,
    (match: string, hex: string | undefined, newline: string | undefined, char: string) => {
      if (hex !== undefined) {
        const code = parseInt(hex, 16);
        const bad = code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff);
        return bad ? '\uFFFD' : String.fromCodePoint(code);
      }
      return newline !== undefined ? match : char;
    },
  );
}

/**
 * A selector rewritten with each :is() or :where() replaced, one result per argument
 * (RF-249 line 90): `:is(a, b) > c` gives `a > c` and `b > c`. Nested :is()/:where() are
 * expanded too. :is() and :where() inside another function, such as :not() or :has(), stay
 * as written, because they do not stand for the selector's subject.
 */
function expandIsWhere(item: string): string[] {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < item.length; i += 1) {
    const c = item[i] ?? '';
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '[') depth += 1;
    else if (c === ']') depth = Math.max(0, depth - 1);
    else if (c === '(') {
      const fn = /:([\w-]+)$/.exec(item.slice(0, i))?.[1]?.toLowerCase();
      if (depth === 0 && (fn === 'is' || fn === 'where')) {
        let inner = 1;
        let j = i + 1;
        for (; j < item.length && inner > 0; j += 1) {
          if (item[j] === '(') inner += 1;
          else if (item[j] === ')') inner -= 1;
        }
        const close = inner === 0 ? j - 1 : item.length;
        const before = item.slice(0, i - fn.length - 1);
        const after = item.slice(close + 1);
        return splitSelectorList(item.slice(i + 1, close)).flatMap((arg) =>
          expandIsWhere(`${before}${arg.trim()}${after}`),
        );
      }
      depth += 1;
    } else if (c === ')') depth = Math.max(0, depth - 1);
  }
  return [item];
}

/** A selector list's items, split on commas outside (), [] and quotes. */
function splitSelectorList(list: string): string[] {
  const items: string[] = [];
  let item = '';
  let depth = 0;
  let quote: string | null = null;
  for (const c of list) {
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) {
      items.push(item.trim());
      item = '';
      continue;
    }
    item += c;
  }
  items.push(item.trim());
  return items;
}

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A selector or media query as a pattern that accepts any whitespace layout. */
const loose = (text: string): string =>
  text
    .trim()
    .split(/\s*([:>,])\s*/)
    .map((part, i) =>
      i % 2 === 1 ? `\\s*${escapeRe(part)}\\s*` : escapeRe(part).replace(/\s+/g, '\\s+'),
    )
    .join('');

/**
 * The declarations of the first rule whose selector list is exactly `selectors`, in any
 * whitespace or line layout (RF-249 line 42). Fails when no such rule exists.
 */
function block(css: string, ...selectors: string[]): string {
  const list = selectors.map(loose).join('\\s*,\\s*');
  const match = new RegExp(`(?:^|[;{}]|\\*/)\\s*${list}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, selectors.join(', ')).not.toBeNull();
  return match?.[1] ?? '';
}

/** The body of the first @media block with this query, in any whitespace layout. */
function media(css: string, query: string): string {
  const match = new RegExp(`@media\\s*\\(\\s*${loose(query)}\\s*\\)\\s*\\{`).exec(css);
  expect(match, query).not.toBeNull();
  if (!match) return '';
  let depth = 1;
  let i = match.index + match[0].length;
  const start = i;
  for (; i < css.length && depth > 0; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') depth -= 1;
  }
  return css.slice(start, i - 1);
}

/** An `@apply` rule's utilities, for judge(). */
const applied = (rule: string): string => /@apply\s+([^;]+);/.exec(rule)?.[1]?.trim() ?? '';

describe('RF-237: stylesheet buttons and the mockup', () => {
  it.each<string>([
    '.rf-classes-reset-filter',
    '.rf-classes-confirm-delete',
    '.rf-classes-cancel-delete',
  ])('index.css %s applies rounded-control sm:rounded-pill', (selector: string) => {
    const rule = block(indexCss, selector);
    expect(rule).toMatch(/(^|\s)rounded-control(\s|;)/);
    expect(rule).toMatch(/(^|\s)sm:rounded-pill(\s|;)/);
    expect(judge('button', new Map(), applied(rule))).toBe('ok');
  });

  // RF-249 line 42: the Music header's CSS-only button is a lone cyan inline action (no border,
  // no fill), so it keeps exactly `rounded-control` under 05's Inline actions row.
  it('index.css [data-music-layout] > header > button is a lone inline action', () => {
    const rule = block(indexCss, '[data-music-layout] > header > button');
    expect(judge('button', new Map(), applied(rule))).toBe('inline');
    // RF-249 line 62: count selector lists that end in `{`, so a later `:hover` rule that
    // repeats the selector text does not count as a second rule.
    expect(selectorRuleCount(indexCss, MUSIC_HEADER_BUTTON)).toBe(1);
  });

  it('counts a selector once per rule that lists it, not in a :hover rule (RF-249 line 62)', () => {
    const base = '[data-music-layout] > header > button {\n  color: red;\n}\n';
    expect(selectorRuleCount(base, MUSIC_HEADER_BUTTON)).toBe(1);
    expect(
      selectorRuleCount(
        base + '[data-music-layout] > header > button:hover {\n  color: blue;\n}\n',
        MUSIC_HEADER_BUTTON,
      ),
    ).toBe(1);
    expect(
      selectorRuleCount(
        '.other,\n[data-music-layout]   >  header > button {\n}\n',
        MUSIC_HEADER_BUTTON,
      ),
    ).toBe(1);
    expect(selectorRuleCount(base + base, MUSIC_HEADER_BUTTON)).toBe(2);
  });

  // Reviewer A on #898: selectorRuleCount() missed a duplicate that is the first rule inside an
  // at-rule block, or that follows a comment, and it ignored more specific overrides.
  it.each<[string, string]>([
    [
      'the first rule inside @media',
      '@media (min-width: 640px) {\n  SEL {\n    border-radius: 9999px;\n  }\n}\n',
    ],
    [
      'the first rule inside @layer',
      '@layer components {\n  SEL {\n    border-radius: 9999px;\n  }\n}\n',
    ],
    [
      'the first rule inside @supports',
      '@supports (display: grid) {\n  SEL {\n    border-radius: 9999px;\n  }\n}\n',
    ],
    [
      'the second rule inside @media',
      '@media (min-width: 640px) {\n  .other {\n  }\n  SEL {\n  }\n}\n',
    ],
    [
      'a rule nested in @media inside @layer',
      '@layer components {\n  @media (min-width: 640px) {\n    SEL {\n    }\n  }\n}\n',
    ],
    [
      'a rule after a comment on its own line',
      '/* second */\nSEL {\n  border-radius: 9999px;\n}\n',
    ],
    ['a rule after an inline comment', '/* c */ SEL {\n  border-radius: 9999px;\n}\n'],
    ['a duplicate in a comma selector list', '.other,\nSEL {\n}\n'],
    ['a more specific ancestor prefix', 'html SEL {\n  border-radius: 9999px;\n}\n'],
    ['a :not(:disabled) suffix', 'SEL:not(:disabled) {\n  border-radius: 9999px;\n}\n'],
    ['a ::after pseudo-element', 'SEL::after {\n}\n'],
  ])(
    'counts a duplicate Music header button rule: %s (RF-249 line 62)',
    (_name: string, extra: string) => {
      const base = 'SEL {\n  color: red;\n}\n'.replaceAll('SEL', MUSIC_HEADER_BUTTON);
      expect(selectorRuleCount(base, MUSIC_HEADER_BUTTON)).toBe(1);
      expect(
        selectorRuleCount(base + extra.replaceAll('SEL', MUSIC_HEADER_BUTTON), MUSIC_HEADER_BUTTON),
      ).toBe(2);
    },
  );

  it('does not count a :hover rule or a rule whose subject is a descendant (RF-249 line 62)', () => {
    const base = 'SEL {\n  color: red;\n}\n'.replaceAll('SEL', MUSIC_HEADER_BUTTON);
    for (const other of [
      'SEL:hover {\n}\n',
      'SEL:hover:not(:disabled) {\n}\n',
      '@media (min-width: 640px) {\n  SEL:hover {\n  }\n}\n',
      'SEL span {\n}\n',
      'SEL > svg {\n}\n',
      'xSEL {\n}\n',
    ]) {
      expect(
        selectorRuleCount(base + other.replaceAll('SEL', MUSIC_HEADER_BUTTON), MUSIC_HEADER_BUTTON),
        other,
      ).toBe(1);
    }
  });

  // RF-249 line 90: a duplicate written through :is() or :where() is the same rule for the button.
  it.each<[string, string]>([
    ['an :is() wrapper', ':is(SEL) {\n  border-radius: 9999px;\n}\n'],
    ['a :where() wrapper', ':where(SEL) {\n  border-radius: 9999px;\n}\n'],
    ['an :is() list with another selector', ':is(.other, SEL) {\n}\n'],
    ['an :is() wrapper inside @media', '@media (min-width: 640px) {\n  :is(SEL) {\n  }\n}\n'],
    ['a nested :is(:where()) wrapper', ':is(:where(SEL)) {\n}\n'],
    ['an :is() wrapper with an ancestor prefix', 'html :is(SEL) {\n}\n'],
    ['an :is() wrapper with a :not(:disabled) suffix', ':is(SEL):not(:disabled) {\n}\n'],
  ])(
    'counts a duplicate Music header button rule written through :is()/:where(): %s (RF-249 line 90)',
    (_name: string, extra: string) => {
      const base = 'SEL {\n  color: red;\n}\n'.replaceAll('SEL', MUSIC_HEADER_BUTTON);
      expect(selectorRuleCount(base, MUSIC_HEADER_BUTTON)).toBe(1);
      expect(
        selectorRuleCount(base + extra.replaceAll('SEL', MUSIC_HEADER_BUTTON), MUSIC_HEADER_BUTTON),
      ).toBe(2);
    },
  );

  it('does not count an :is()/:where() hover rule, or the selector inside :not() or :has() (RF-249 line 90)', () => {
    const base = 'SEL {\n  color: red;\n}\n'.replaceAll('SEL', MUSIC_HEADER_BUTTON);
    for (const other of [
      ':is(SEL):hover {\n}\n',
      ':where(SEL:hover) {\n}\n',
      'SEL:is(:hover) {\n}\n',
      ':not(SEL) {\n}\n',
      ':not(:is(SEL)) {\n}\n',
      'div:has(SEL) {\n}\n',
    ]) {
      expect(
        selectorRuleCount(base + other.replaceAll('SEL', MUSIC_HEADER_BUTTON), MUSIC_HEADER_BUTTON),
        other,
      ).toBe(1);
    }
  });

  // RF-249 line 91: :not(:hover) styles the button in its normal state.
  it('counts <selector>:not(:hover), but still not a real :hover rule (RF-249 line 91)', () => {
    const base = 'SEL {\n  color: red;\n}\n'.replaceAll('SEL', MUSIC_HEADER_BUTTON);
    const count = (extra: string): number =>
      selectorRuleCount(base + extra.replaceAll('SEL', MUSIC_HEADER_BUTTON), MUSIC_HEADER_BUTTON);
    expect(count('SEL:not(:hover) {\n  border-radius: 9999px;\n}\n')).toBe(2);
    expect(count(':is(SEL):not(:hover) {\n}\n')).toBe(2);
    expect(count('@media (min-width: 640px) {\n  SEL:not(:hover) {\n  }\n}\n')).toBe(2);
    expect(count('SEL:hover {\n}\n')).toBe(1);
    expect(count('SEL:not(:hover):hover {\n}\n')).toBe(1);
    expect(count(':is(SEL):hover {\n}\n')).toBe(1);
  });

  // RF-249 line 92: CSS identifier escapes are decoded before counting.
  it.each<[string, string]>([
    ['a hex escape', '[data-music-layout] > header > butt\\6fn {\n  border-radius: 9999px;\n}\n'],
    [
      'a hex escape ended by a space',
      '[data-music-layout] > header > butt\\6f n {\n  border-radius: 9999px;\n}\n',
    ],
    ['an escaped letter', '[data-music-layout] > header > butto\\n {\n}\n'],
    ['a trailing escaped space', 'SEL\\20 {\n  border-radius: 9999px;\n}\n'],
  ])(
    'counts a duplicate Music header button rule with CSS escapes: %s (RF-249 line 92)',
    (_name: string, extra: string) => {
      const base = 'SEL {\n  color: red;\n}\n'.replaceAll('SEL', MUSIC_HEADER_BUTTON);
      expect(
        selectorRuleCount(base + extra.replaceAll('SEL', MUSIC_HEADER_BUTTON), MUSIC_HEADER_BUTTON),
      ).toBe(2);
    },
  );

  // RF-249 line 93: comment stripping matters when a comment holds an apostrophe, which the
  // scanner would otherwise read as the start of a string.
  it('strips a comment with an apostrophe before a duplicate (RF-249 line 93)', () => {
    const base = 'SEL {\n  color: red;\n}\n'.replaceAll('SEL', MUSIC_HEADER_BUTTON);
    const dup = 'SEL {\n  border-radius: 9999px;\n}\n'.replaceAll('SEL', MUSIC_HEADER_BUTTON);
    expect(
      selectorRuleCount(`${base}/* the header's second rule */\n${dup}`, MUSIC_HEADER_BUTTON),
    ).toBe(2);
    expect(
      selectorRuleCount(
        `${base}/* don't count on layout */ SEL {\n}\n`.replaceAll('SEL', MUSIC_HEADER_BUTTON),
        MUSIC_HEADER_BUTTON,
      ),
    ).toBe(2);
    expect(
      selectorRuleCount(`${base}/* the header's note */\n.other {\n}\n`, MUSIC_HEADER_BUTTON),
    ).toBe(1);
  });

  it('the block and media readers tolerate formatting', () => {
    const css =
      '.a,\n.b{color:red}\n@media (min-width:640px){\n.button {\n  border-radius: x;\n}\n}';
    expect(block(css, '.a', '.b')).toBe('color:red');
    expect(block(media(css, 'min-width: 640px'), '.button')).toContain('border-radius: x;');
  });

  it('mockups/theme.css draws .button with the control radius, and the pill from 640 px', () => {
    expect(block(themeCss, '.button')).toMatch(/border-radius:\s*var\(--rf-radius-control\)/);
    expect(block(themeCss, '.button')).not.toContain('--rf-radius-input');
    // The first 640 px block that draws .button at all.
    const wide = themeCss
      .split(/(?=@media)/)
      .filter((part) => /^@media\s*\(\s*min-width:\s*640px\s*\)/.test(part))
      .map((part) => media(part, 'min-width: 640px'))
      .find((body) => /(^|[}\s])\.button\s*\{/.test(body));
    expect(wide).toBeDefined();
    expect(block(wide ?? '', '.button')).toMatch(/border-radius:\s*var\(--rf-radius-pill\)/);
    // The square icon button and the iPhone frame keep the control radius.
    expect(block(wide ?? '', '.button-square', '.phone .button')).toMatch(
      /border-radius:\s*var\(--rf-radius-control\)/,
    );
  });

  it('05 › Buttons states the rule and names the exceptions', () => {
    expect(components).toContain('`rounded-control sm:rounded-pill`');
    // RF-249 line 42: read the Radius exceptions table's rows, not the whole file.
    const start = components.indexOf('**Radius exceptions**');
    expect(start).toBeGreaterThanOrEqual(0);
    const lines = components.slice(start).split('\n');
    const first = lines.findIndex((l) => l.startsWith('|'));
    const end = lines.findIndex((l, i) => i > first && !l.startsWith('|'));
    const rows = lines
      .slice(first + 2, end) // past the header and its separator
      .map((l) =>
        l
          .split('|')
          .slice(1, -1)
          .map((c) => c.trim()),
      );
    expect(lines[first]).toMatch(/^\|\s*Control\s*\|\s*Radius\s*\|\s*Reason\s*\|$/);
    const control = (lead: string) => rows.find((cells) => cells[0]?.startsWith(lead));
    for (const [lead, radius] of [
      ['Chips, toggles and selection pills', /control` or `pill` at every width/],
      ['Inline actions', /^`control` at every width$/],
      ['Icon-only and fixed-size controls', /`control` or a circle/],
      ['Buttons that are a whole row', /row, card or menu radius/],
      ["The signed-out marketing page's calls to action", /^`pill` at every width$/],
      ['The Explore, Share and Teams dialogs', /^As built$/],
    ] as const) {
      expect(control(lead), lead).toBeDefined();
      expect(control(lead)?.[1], lead).toMatch(radius);
    }
    expect(rows).toHaveLength(6);
  });

  // RF-249 line 42: node-fs.d.ts stands in for @types/node in app source; when the package
  // gains @types/node the shim would shadow it, so delete the shim then.
  it('the node:fs shim is only here while the web package has no @types/node', () => {
    const pkg = JSON.parse(readText('../package.json')) as Record<string, Record<string, string>>;
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(Object.hasOwn(all, '@types/node'), 'delete src/node-fs.d.ts').toBe(false);
  });
});
