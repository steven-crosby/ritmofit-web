import assert from 'node:assert/strict';
import test from 'node:test';
import { checkClaim, overview } from './task-claim.mjs';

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

test('while a batch is open, a later PR is confirmed only once its issue has been read', () => {
  // Whatever the issue says, and however it is written, the script never decides for the reader.
  for (const body of ['1. RF-103: first', 'RF-101, 102 and 103', '**RF-101**–**RF-104**', null]) {
    const api = github({ issues: [batch(954, body)], pulls: [pr(960)] });
    assert.match(checkClaim(['RF-103'], api), /open claim #960\. A batch may also hold it.*#954/);
    assert.throws(() => checkClaim(['RF-103', '960'], api), /Unconfirmed.*#954.*--read-batch=954/);
    assert.throws(() => checkClaim(['RF-103', '960', '--read-batch=1'], api), /Unconfirmed/);
    assert.equal(checkClaim(['RF-103', '960', '--read-batch=954'], api), 'RF-103: open claim #960');
  }
  assert.throws(() => checkClaim(['RF-103', '960', '--force'], github()), /Usage/);
});

test('every earlier open batch must be read, and a later one cannot displace the PR', () => {
  const issues = [batch(954, 'a'), batch(955, 'b'), batch(970, '1. RF-103')];
  const check = (...flags) =>
    checkClaim(['RF-103', '960', ...flags], github({ issues, pulls: [pr(960)] }));
  assert.throws(() => check('--read-batch=954'), /issue #955 and.*--read-batch=955\./);
  assert.match(check('--read-batch=954', '--read-batch=955'), /open claim #960$/);
});

test('reading a batch never overrides an earlier PR', () => {
  const api = github({ issues: [batch(954, 'x')], pulls: [pr(950), pr(960)] });
  assert.throws(() => checkClaim(['RF-103', '960', '--read-batch=954'], api), /claimed by #950/);
});

test('only the owner opens a batch; its title may say batch or pre-approval, or its body does', () => {
  const free = /: no open PR claim$/;
  const claim = (issue) => checkClaim(['RF-103'], github({ issues: [issue] }));
  assert.match(claim(batch(1, '', { author_association: 'NONE' })), free);
  assert.match(claim(batch(2, 'notes', { title: 'Owner decisions' })), free);
  assert.match(claim(batch(3, '', { pull_request: {} })), free);
  assert.match(claim(batch(4, '', { title: 'Owner pre-approval: Neo session' })), /#4/);
  assert.match(claim(batch(5, 'Owner pre-approval for one batch', { title: 'Tonight' })), /#5/);
});

test('the overview shows batches, their latest owner comment and who holds each active task', () => {
  const task = (id, status) => ({ id, status, title: `Task ${id}` });
  const tasks = [task('RF-103', 'ready'), task('RF-105', 'in_progress'), task('RF-106', 'done')];
  const comment = (author_association, hour, body) => ({
    author_association,
    created_at: `2026-12-27T0${hour}:00:00Z`,
    body,
  });
  const text = overview(
    tasks,
    github({
      pulls: [pr(929)],
      issues: [batch(954, '1. RF-105: x')],
      comments: {
        954: [
          comment('OWNER', 1, 'started'),
          comment('OWNER', 3, '**Paused**\nby owner'),
          comment('NONE', 4, 'resume now'),
        ],
      },
    }),
  );
  assert.match(text, /latest, 2026-12-27T03:00:00Z: \*\*Paused\*\* by owner/);
  assert.match(text, /RF-103 ready: held by PR #929 \(draft since 2026-12-15\)/);
  assert.match(text, /RF-105 in_progress: no PR, check batch #954/);
  assert.doesNotMatch(text, /resume now|RF-106/);
  assert.match(
    overview(tasks, github()),
    /RF-103 ready: no PR or batch in this repository holds it/,
  );
});
