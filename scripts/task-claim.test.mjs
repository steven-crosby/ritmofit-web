import assert from 'node:assert/strict';
import test from 'node:test';
import { batchFrom, checkClaim, overview } from './task-claim.mjs';

const pr = (number, ref = 'fix/rf-103-claim', extra = {}) => ({
  number,
  title: `PR ${number}`,
  draft: true,
  created_at: '2026-12-15T21:50:19Z',
  head: { ref },
  ...extra,
});
const batch = (number, body, extra = {}) => ({
  number,
  title: 'Pre-approved batch',
  body,
  author_association: 'OWNER',
  ...extra,
});

// A fake REST API that pages like GitHub: `per_page` rows at a time.
const github =
  ({ pulls = [], issues = [], files = {}, comments = {} } = {}) =>
  (path) => {
    const url = new URL(path.replace('{owner}/{repo}', 'o/r'), 'https://x/');
    const size = Number(url.searchParams.get('per_page'));
    const start = (Number(url.searchParams.get('page')) - 1) * size;
    const [, , , , kind, number, child] = url.pathname.split('/');
    const rows =
      child === 'files'
        ? (files[number] ?? []).map((filename) => ({ filename }))
        : child === 'comments'
          ? (comments[number] ?? [])
          : kind === 'pulls'
            ? pulls
            : issues;
    return rows.slice(start, start + size);
  };

test('promotion and Done in the head do not release the PR; closure does', () => {
  for (const draft of [true, false])
    assert.match(
      checkClaim(['RF-103'], github({ pulls: [pr(839, undefined, { draft })] })),
      /#839$/,
    );
  assert.match(checkClaim(['RF-103'], github()), /no open PR claim$/);
  assert.throws(() => checkClaim(['RF-103', '839'], github()), /Unconfirmed claim/);
});

test('two builders can both see an empty queue; only the first PR can begin work', () => {
  for (const delayedFirstCheck of [false, true]) {
    const pulls = [];
    const check = (...args) => checkClaim(['RF-103', ...args], github({ pulls }));
    assert.match(check(), /no open PR claim$/); // builder A preflight
    assert.match(check(), /no open PR claim$/); // builder B preflight
    pulls.push(pr(840, 'fix/rf-103-a'));
    if (!delayedFirstCheck) assert.match(check('840'), /#840$/);
    pulls.unshift(pr(841, 'fix/rf-103-b'));
    assert.throws(() => check('841'), /claimed by #840/);
    if (delayedFirstCheck) assert.match(check('840'), /#840$/);
  }
});

test('checks every page, treats exact RF ids separately, and detects legacy record claims', () => {
  const others = Array.from({ length: 100 }, (_, index) => pr(200 + index, 'fix/rf-1030-other'));
  const pulls = [...others, pr(9, 'older-branch'), pr(10)];
  const readme = Array.from({ length: 100 }, (_, index) => `docs/${index}.md`);
  const files = { 9: [...readme, 'ritmofit_dev_plan/tasks/RF-103.json'] };
  assert.match(checkClaim(['RF-103'], github({ pulls, files })), /#9$/);
  assert.throws(() => checkClaim(['RF-103', '10'], github({ pulls, files })), /claimed by #9/);
});

test('inconclusive GitHub reads cannot authorize implementation', () => {
  assert.throws(
    () => checkClaim(['RF-103', '8'], github({ pulls: [pr(9)] })),
    /your PR #8 is not visible/,
  );
  assert.throws(() => checkClaim(['RF-103'], () => ({ message: 'rate limited' })), /incomplete/);
  assert.throws(
    () => checkClaim(['RF-103', '9'], github({ pulls: [pr(9, 'fix/rf-104-sibling')] })),
    /Unconfirmed claim/,
  );
});

test('a batch queue reserves its tasks unless a PR claimed one before the batch opened', () => {
  const issues = [batch(954, '  1. RF-103: first\n  2. **RF-104 — second.** Text')];
  assert.match(checkClaim(['RF-104'], github({ issues })), /reserved by open batch issue #954/);
  assert.throws(
    () => checkClaim(['RF-103', '960'], github({ issues, pulls: [pr(960)] })),
    /reserved by open batch issue #954.*Do not implement it on #960/,
  );
  assert.match(checkClaim(['RF-103', '929'], github({ issues, pulls: [pr(929)] })), /#929$/);
});

test('only an open batch issue from the owner reserves; pull requests are not issues', () => {
  const body = '1. RF-103: first';
  for (const issue of [
    batch(1, body, { author_association: 'NONE' }),
    batch(2, body, { title: 'Owner decisions' }),
    batch(3, body, { pull_request: {} }),
  ])
    assert.match(checkClaim(['RF-103'], github({ issues: [issue] })), /no open PR claim$/);
});

test('a pre-approval issue counts whatever its title says', () => {
  for (const extra of [
    { title: 'Owner pre-approval: unattended Neo session' },
    { title: 'Tonight', body: '**Owner pre-approval for one batch**\n1. RF-103: first' },
  ])
    assert.match(
      checkClaim(['RF-103'], github({ issues: [batch(954, '1. RF-103: first', extra)] })),
      /reserved by open batch issue #954/,
    );
});

test('a task a batch names outside its queue is unclear until someone reads the issue', () => {
  const issues = [batch(954, '1. RF-103: first\n\n**Conditional reserve** RF-105')];
  const pulls = [pr(960, 'fix/rf-105-x')];
  const check = (...args) => checkClaim(['RF-105', ...args], github({ issues, pulls }));
  assert.match(check(), /unclear, open claim #960, but open batch issue #954 names it/);
  assert.throws(() => check('960'), /Unconfirmed claim.*#954 names it.*--read-batch=954/);
  assert.throws(() => check('960', '--read-batch=1'), /Unconfirmed claim/);
  assert.equal(check('960', '--read-batch=954'), 'RF-105: open claim #960');
  // Reading the issue never overrides its queue.
  assert.throws(
    () => checkClaim(['RF-103', '960', '--read-batch=954'], github({ issues, pulls: [pr(960)] })),
    /reserved by open batch issue #954/,
  );
  const text = overview([{ id: 'RF-105', status: 'ready', title: 'x' }], github({ issues }));
  assert.match(text, /RF-105 ready: unclear, batch #954 names it/);
  assert.doesNotMatch(text, /no open claim/);
});

test('queue items may lead with several, linked or ranged IDs; later prose is only a mention', () => {
  const queue = (...items) => {
    const { queue: ids, mentioned } = batchFrom(
      batch(9, items.map((item, index) => `  ${index + 1}. ${item}`).join('\n')),
    );
    return [ids.join(' '), mentioned.join(' ')];
  };
  assert.deepEqual(queue('RF-103: a', 'RF-106 and RF-107, both'), ['RF-103 RF-106 RF-107', '']);
  assert.deepEqual(queue('[RF-107](https://x/y): b', '**`RF-8` — c**'), ['RF-107 RF-8', '']);
  assert.deepEqual(queue('RF-299–302: four'), ['RF-299 RF-300 RF-301 RF-302', '']);
  assert.deepEqual(queue('RF-308 (5–9 hours). Then RF-307'), ['RF-308', 'RF-307']);
  assert.deepEqual(queue('RF-1: a', 'Fix clocks (RF-2)'), ['RF-1', 'RF-2']);
  assert.deepEqual(batchFrom(batch(9, 'Queue: RF-1 to RF-3, RF-7/8')).queue, [
    'RF-1',
    'RF-2',
    'RF-3',
    'RF-7',
    'RF-8',
  ]);
  assert.deepEqual(batchFrom(batch(9, null)).queue, []);
});

test('the overview shows batches, their latest owner comment and who holds each active task', () => {
  const task = (id, status) => ({ id, status, title: `Task ${id}` });
  const text = overview(
    [
      task('RF-103', 'ready'),
      task('RF-104', 'ready'),
      task('RF-105', 'in_progress'),
      task('RF-106', 'done'),
    ],
    github({
      pulls: [pr(929)],
      issues: [batch(954, '1. RF-104: x\n2. RF-106: y')],
      comments: {
        954: [
          { author_association: 'OWNER', created_at: '2026-12-27T01:00:00Z', body: 'started' },
          {
            author_association: 'OWNER',
            created_at: '2026-12-27T03:00:00Z',
            body: '**Paused**\nby owner',
          },
          { author_association: 'NONE', created_at: '2026-12-27T04:00:00Z', body: 'resume now' },
        ],
      },
    }),
  );
  assert.match(text, /queue: RF-104 \(ready\), RF-106 \(done\)/);
  assert.match(text, /latest, 2026-12-27T03:00:00Z: \*\*Paused\*\* by owner/);
  assert.match(text, /RF-103 ready: held by PR #929 \(draft since 2026-12-15\)/);
  assert.match(text, /RF-104 ready: held by batch #954/);
  assert.match(text, /RF-105 in_progress: no open claim/);
  assert.doesNotMatch(text, /resume now|RF-106 done:/);
});
