import assert from 'node:assert/strict';
import test from 'node:test';
import { checkClaim } from './task-claim.mjs';

const pr = (number, headRefName = 'fix/rf-103-claim') => ({ number, headRefName });
const page = (nodes, hasNextPage = false) => ({
  data: { repository: { pullRequests: { nodes, pageInfo: { hasNextPage } } } },
});
const snapshot =
  (...pulls) =>
  () => [page(pulls)];

test('promotion and Done in the head do not release the PR; closure does', () => {
  const task = pr(839);
  assert.match(
    checkClaim(['RF-103'], snapshot({ ...task, isDraft: true, status: 'in_progress' })),
    /#839$/,
  );
  assert.match(
    checkClaim(['RF-103'], snapshot({ ...task, isDraft: false, status: 'done' })),
    /#839$/,
  );
  assert.match(checkClaim(['RF-103'], snapshot()), /no open PR claim$/);
  assert.throws(() => checkClaim(['RF-103', '839'], snapshot()), /Unconfirmed claim/);
});

test('two builders can both see an empty queue; only the first PR can begin work', () => {
  for (const delayedFirstCheck of [false, true]) {
    const open = [];
    const check = (...args) => checkClaim(['RF-103', ...args], snapshot(...open));
    assert.match(check(), /no open PR claim$/); // builder A preflight
    assert.match(check(), /no open PR claim$/); // builder B preflight
    open.push(pr(840, 'fix/rf-103-a'));
    if (!delayedFirstCheck) assert.match(check('840'), /#840$/);
    open.unshift(pr(841, 'fix/rf-103-b'));
    assert.throws(() => check('841'), /claimed by #840/);
    if (delayedFirstCheck) assert.match(check('840'), /#840$/);
  }
});

test('checks every page, treats exact RF ids separately, and detects legacy record claims', () => {
  const api = (args) => {
    if (args[0] === 'graphql')
      return [page([pr(5, 'fix/rf-1030-other')], true), page([pr(9, 'older-branch'), pr(10)])];
    assert.ok(args.includes('--paginate'));
    assert.match(args.at(-1), /pulls\/9\/files/);
    return [[{ filename: 'README.md' }], [{ filename: 'ritmofit_dev_plan/tasks/RF-103.json' }]];
  };
  assert.match(checkClaim(['RF-103'], api), /#9$/);
  assert.throws(() => checkClaim(['RF-103', '10'], api), /claimed by #9/);
  assert.throws(
    () => checkClaim(['RF-103', '9'], () => [page([pr(9)], true)]),
    /Incomplete PR pagination/,
  );
});

test('inconclusive GitHub reads cannot authorize implementation', () => {
  assert.throws(() => checkClaim(['RF-103', '8'], snapshot(pr(9))), /your PR #8 is not visible/);
  assert.throws(
    () => checkClaim(['RF-103', '9'], () => [{ errors: [{ message: 'rate limited' }] }]),
    /incomplete PR inventory/,
  );
  assert.throws(() => checkClaim(['RF-103', '9'], () => []), /Incomplete PR pagination/);
  assert.throws(
    () => checkClaim(['RF-103', '9'], snapshot(pr(9, 'fix/rf-104-sibling'))),
    /Unconfirmed claim/,
  );
});
