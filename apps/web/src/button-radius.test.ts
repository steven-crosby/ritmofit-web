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

const BORDER = /(^|\s)border(-(?!l\b|r\b|t\b|b\b)[a-z][\w/-]*)?(?=\s|$)/;

/** Chip and toggle semantics only (05 › Chips & toggles): a pressed, checked or selected state. */
const CHIP_ROLES = new Set(['radio', 'tab', 'switch']);

type Attrs = Map<string, string>;

/** Classifies one resolved class string of a `<button>` or `<a>` with these attributes. */
export function judge(tag: string, attrs: Attrs, classes: string): Verdict {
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
  // Rows, cards and menu items: the row's own radius.
  if (/(^|\s)text-left(?=\s|$)/.test(classes) && single) return 'row';
  // Sliders and drag handles.
  if (/(^|\s)(absolute|cursor-grab|cursor-ew-resize)(?=\s|$)/.test(classes) && own) return 'handle';
  // The dialogs' close mark (✕): an unshaped icon (no border, fill or `rf-btn-*`) with its own
  // radius, control or circle, at every width. A shaped, labeled Close button is a normal button.
  if (
    /^Close\b/.test(attrs.get('aria-label') ?? '') &&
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
            found.push({
              file,
              line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
              tag,
              text: ts.isJsxElement(el) ? el.children.map((c) => c.getText()).join(' ') : '',
              variants: vs,
              verdicts: vs.map((v) => judge(tag, attrs, v)),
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
  'Login.tsx:361': 'stacked form links below the submit button (flex-col, self-start), not a row',
};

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
    expect(judge('button', none, 'absolute top-0 rounded-control')).toBe('handle');
    const close = new Map([['aria-label', 'Close dialog']]);
    expect(judge('button', close, 'rounded-pill px-2 text-text-tertiary')).toBe('close');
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

  // Paired controls (05: "the paired buttons of one dialog, card or row"; RF-237 line 4). A cyan
  // inline action that shares its row with a button that follows the rule must follow it too, or
  // the row's corners differ from 640 px up. Only a lone inline action keeps `rounded-control`.
  it('every PAIR_ALLOWLIST entry still names a real control', () => {
    for (const key of Object.keys(PAIR_ALLOWLIST)) {
      const [file, line] = key.split(':');
      expect(
        found.some((f) => f.file === file && String(f.line) === line),
        key,
      ).toBe(true);
    }
  });

  it('keeps the buttons of one row consistent from 640 px up', () => {
    const rows = new Map<string, Found[]>();
    for (const f of found) rows.set(f.row, [...(rows.get(f.row) ?? []), f]);
    const mismatched: string[] = [];
    for (const [row, members] of rows) {
      const follows = members.some((m) => verdictsOf(m).every((v) => v === 'ok'));
      if (!follows) continue;
      for (const m of members) {
        if (verdictsOf(m).includes('inline') && !(`${m.file}:${m.line}` in PAIR_ALLOWLIST)) {
          mismatched.push(`${m.file}:${m.line} in row ${row}`);
        }
      }
    }
    expect(mismatched).toEqual([]);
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
    ['TrackSearch.tsx', 'Add remaining songs at end'],
    ['TrackSearch.tsx', 'Manage connections'],
    ['UpdatePrompt.tsx', 'Later'],
    ['UpdatePrompt.tsx', 'Reload now'],
    ['LiveWorkspace.tsx', 'Edit'],
    ['Dashboard.tsx', 'Add a playlist'],
    ['ConnectionsDialog.tsx', 'Disconnect {providerLabel(provider)}'],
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
