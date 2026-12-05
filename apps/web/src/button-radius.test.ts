// RF-237: 05 › Buttons draws every button `rounded-control sm:rounded-pill` (10 px below the sm
// breakpoint, a pill from 640 px) unless a row of its "Radius exceptions" table names it. This
// audit reads each component's source with the TypeScript parser, resolves its `className`
// (string, template, ternary and same-file or shared constants), and fails on a `<button>` or a
// button-styled `<a>` that is neither conforming nor in one of the exception classes below. It
// reads class strings, so it cannot see a radius that is set in a stylesheet or computed at run
// time; the three `index.css` button classes and the mockup `.button` are checked separately.
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import components from '../../../ritmofit_design_system/05-components.md?raw';

// Vitest hands a stylesheet imported with `?raw` back empty, so the CSS files are read directly.
const readText = (relative: string): string =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');
const indexCss = readText('./index.css');
const themeCss = readText('../../../ritmofit_design_system/mockups/theme.css');

const sources = import.meta.glob<string>('./components/*.tsx', {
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
  // Owner-gated paths (scripts/owner-gate.mjs, "provider / playback"): a pre-approved batch cannot
  // change them. RF-266 holds the change; remove these three lines with it.
  'LiveMode.tsx': 'owner-gated; RF-266',
  'ProviderConnectAction.tsx': 'owner-gated; RF-266',
  'SpotifyActivationAction.tsx': 'owner-gated; RF-266',
};

type Verdict =
  | 'ok'
  | 'no-radius'
  | 'chip'
  | 'row'
  | 'icon'
  | 'link'
  | 'inline'
  | 'unresolved'
  | 'FAIL';

const UNRESOLVED = '@@UNRESOLVED@@';

function hasToken(classes: string, token: string): boolean {
  return classes.split(/\s+/).includes(token);
}

const BORDER = /(^|\s)border(-(?!l\b|r\b|t\b|b\b)[a-z][\w/-]*)?(?=\s|$)/;

/** Classifies one resolved class string of a `<button>` or `<a>` with these attributes. */
export function judge(tag: string, attrs: Set<string>, classes: string): Verdict {
  if (classes.includes(UNRESOLVED)) return 'unresolved';
  const radius = classes.split(/\s+/).filter((t) => /^rounded-(control|pill|input)$/.test(t));
  if (radius.length === 0 && !hasToken(classes, 'sm:rounded-pill')) return 'no-radius';
  if (hasToken(classes, 'rounded-control') && hasToken(classes, 'sm:rounded-pill')) return 'ok';
  if (['aria-pressed', 'aria-checked', 'aria-selected', 'role'].some((a) => attrs.has(a))) {
    return 'chip';
  }
  if (/(^|\s)(text-left|absolute|cursor-grab|cursor-ew-resize)(?=\s|$)/.test(classes)) {
    return 'row';
  }
  if (/(^|\s)(min-w-11|w-11)(?=\s|$)/.test(classes) && !/(^|\s)px-/.test(classes)) return 'icon';
  const shaped =
    BORDER.test(classes) ||
    /(^|\s)bg-(?!transparent)/.test(classes) ||
    hasToken(classes, 'rf-btn-primary');
  if (tag === 'a' && !shaped) return 'link';
  if (!shaped && hasToken(classes, 'text-interactive')) return 'inline';
  return 'FAIL';
}

interface Found {
  file: string;
  line: number;
  tag: string;
  text: string;
  variants: string[];
  verdicts: Verdict[];
}

function audit(): Found[] {
  const files = Object.entries(sources)
    .map(([key, src]) => ({ name: key.replace('./components/', ''), src }))
    .filter(({ name }) => !name.includes('.test.') && !(name in EXEMPT_FILES));
  const parsed = new Map<string, { sf: ts.SourceFile; consts: Map<string, ts.Expression> }>();
  const shared = new Map<string, { node: ts.Expression; file: string }>();
  for (const { name, src } of files) {
    const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const consts = new Map<string, ts.Expression>();
    const collect = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name)) {
        consts.set(n.name.text, n.initializer);
        if (!shared.has(n.name.text)) shared.set(n.name.text, { node: n.initializer, file: name });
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
      const other = shared.get(n.text);
      if (other) return variants(other.node, other.file);
      // A `className` prop the caller adds to a base class.
      if (n.text === 'className') return [''];
    }
    return [UNRESOLVED];
  };

  const found: Found[] = [];
  for (const [file, { sf }] of parsed) {
    const visit = (n: ts.Node): void => {
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName.getText();
        if (tag === 'button' || tag === 'a') {
          const props = n.attributes.properties.filter(ts.isJsxAttribute);
          const attrs = new Set(props.map((p) => p.name.getText()));
          const cn = props.find((p) => p.name.getText() === 'className');
          if (cn?.initializer) {
            const vs = variants(cn.initializer, file);
            const el = ts.isJsxOpeningElement(n) ? n.parent : n;
            found.push({
              file,
              line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
              tag,
              text: ts.isJsxElement(el) ? el.children.map((c) => c.getText()).join(' ') : '',
              variants: vs,
              verdicts: vs.map((v) => judge(tag, attrs, v)),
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

describe('RF-237: buttons follow 05 › Buttons radius rule', () => {
  it('judges the buttons it should (the audit cannot pass by finding nothing)', () => {
    expect(found.length).toBeGreaterThan(150);
    expect(found.filter((f) => verdictsOf(f).every((v) => v === 'ok')).length).toBeGreaterThan(100);
    // Each exception class of the 05 table is exercised by at least one real control.
    for (const kind of ['chip', 'row', 'icon', 'link', 'inline'] as const) {
      expect(
        found.some((f) => verdictsOf(f).includes(kind)),
        kind,
      ).toBe(true);
    }
  });

  it('classifies synthetic controls as the 05 table says', () => {
    const none = new Set<string>();
    const copper = 'min-h-11 rf-btn-primary px-4';
    expect(judge('button', none, `${copper} rounded-pill`)).toBe('FAIL');
    expect(judge('button', none, `${copper} rounded-control`)).toBe('FAIL');
    expect(judge('button', none, `${copper} rounded-control sm:rounded-pill`)).toBe('ok');
    expect(
      judge('button', none, 'rounded-input border border-interactive px-3 text-interactive'),
    ).toBe('FAIL');
    expect(judge('button', none, 'rounded-pill px-3 text-text-tertiary')).toBe('FAIL');
    expect(judge('button', none, 'rounded-control px-3 text-state-danger')).toBe('FAIL');
    expect(judge('button', none, 'rounded-control border border-border px-3')).toBe('FAIL');
    expect(judge('button', new Set(['aria-pressed']), 'rounded-pill border px-3')).toBe('chip');
    expect(judge('button', none, 'rounded-control px-2 text-interactive')).toBe('inline');
    expect(judge('button', none, 'flex h-11 w-11 rounded-control border')).toBe('icon');
    expect(judge('button', none, 'flex w-full rounded-control text-left')).toBe('row');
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
      });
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

  // RF-237 acceptance lines 1, 2 and 4 name these controls; each is found by its label.
  it.each<[string, string]>([
    ['ClassesHome.tsx', 'Create'],
    ['CustomMovesDialog.tsx', 'Cancel'],
    ['Dashboard.tsx', 'Start class'],
    ['PlaylistSongPicker.tsx', '{confirmLabel}'],
    ['SongPicks.tsx', 'Create class'],
    ['SourceList.tsx', 'Add'],
    ['TrackSearch.tsx', 'Import'],
    ['TrackSearch.tsx', 'Confirm previous import'],
    ['TrackSearch.tsx', 'Add remaining songs at end'],
    ['TrackSearch.tsx', 'Manage connections'],
    ['UpdatePrompt.tsx', 'Later'],
    ['UpdatePrompt.tsx', 'Reload now'],
    ['LiveWorkspace.tsx', 'Edit'],
    ['LiveWorkspace.tsx', 'Preflight'],
    ['Dashboard.tsx', 'Add a playlist'],
    ['ConnectionsDialog.tsx', 'Disconnect'],
  ])('%s: the "%s" button takes rounded-control sm:rounded-pill', (file: string, label: string) => {
    const matches = found.filter(
      (f) => f.file === file && f.text.replace(/\s+/g, ' ').includes(label),
    );
    expect(matches.length, `${file} "${label}"`).toBeGreaterThan(0);
    for (const f of matches) {
      expect(
        verdictsOf(f).every(
          (v) => v === 'ok' || v === 'chip' || v === 'inline' || v === 'no-radius',
        ),
      ).toBe(true);
    }
    expect(
      matches.some((f) =>
        f.variants.some((v) => hasToken(v, 'rounded-control') && hasToken(v, 'sm:rounded-pill')),
      ),
      `${file} "${label}"`,
    ).toBe(true);
  });
});

describe('RF-237: stylesheet buttons and the mockup', () => {
  const block = (css: string, selector: string): string => {
    const start = css.indexOf(`${selector} {`);
    expect(start, selector).toBeGreaterThanOrEqual(0);
    return css.slice(start, css.indexOf('}', start));
  };

  it.each<string>([
    '.rf-classes-reset-filter',
    '.rf-classes-confirm-delete',
    '.rf-classes-cancel-delete',
  ])('index.css %s applies rounded-control sm:rounded-pill', (selector: string) => {
    const rule = block(indexCss, selector);
    expect(rule).toMatch(/(^|\s)rounded-control(\s|;)/);
    expect(rule).toMatch(/(^|\s)sm:rounded-pill(\s|;)/);
  });

  it('mockups/theme.css draws .button with the control radius, and the pill from 640 px', () => {
    expect(block(themeCss, '.button')).toContain('border-radius: var(--rf-radius-control);');
    expect(block(themeCss, '.button')).not.toContain('--rf-radius-input');
    const media = themeCss.indexOf('@media (min-width: 640px) {\n  .button {');
    expect(media).toBeGreaterThan(0);
    const rule = block(themeCss.slice(media), '  .button');
    expect(rule).toContain('border-radius: var(--rf-radius-pill);');
    // The square icon button and the iPhone frame keep the control radius.
    const keep = block(themeCss.slice(media), '  .button-square,\n  .phone .button');
    expect(keep).toContain('border-radius: var(--rf-radius-control);');
  });

  it('05 › Buttons states the rule, names the exceptions and the known gap', () => {
    expect(components).toContain('`rounded-control sm:rounded-pill`');
    expect(components).toContain('**Radius exceptions**');
    for (const row of [
      'Chips, toggles',
      'Inline actions',
      'Icon-only',
      'whole row',
      'marketing page',
      'Explore, Share and Teams',
    ]) {
      expect(components, row).toContain(row);
    }
    expect(components).toContain('RF-266');
  });
});
