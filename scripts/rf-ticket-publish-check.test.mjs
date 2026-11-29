import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderBoard } from './tasks.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checker = path.join(root, 'scripts/rf-ticket-publish-check.mjs');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

async function fixture() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'rf-publish-'));
  await cp(path.join(root, 'ritmofit_dev_plan/tasks'), path.join(cwd, 'ritmofit_dev_plan/tasks'), {
    recursive: true,
  });
  await cp(
    path.join(root, 'ritmofit_dev_plan/tasks.md'),
    path.join(cwd, 'ritmofit_dev_plan/tasks.md'),
  );
  git(cwd, 'init', '-q');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'user.name', 'Test');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'base');
  return cwd;
}

async function render(cwd) {
  const directory = path.join(cwd, 'ritmofit_dev_plan/tasks');
  const files = (await readdir(directory)).filter((file) => /^RF-[1-9]\d*\.json$/.test(file));
  const tasks = await Promise.all(
    files.map(async (file) => JSON.parse(await readFile(path.join(directory, file), 'utf8'))),
  );
  await writeFile(path.join(cwd, 'ritmofit_dev_plan/tasks.md'), renderBoard(tasks));
}

function check(cwd, base, dispositions = []) {
  return spawnSync(
    process.execPath,
    [
      checker,
      '--base',
      base,
      '--head',
      'HEAD',
      '--rf',
      'RF-252',
      '--dispositions-json',
      JSON.stringify(dispositions),
    ],
    { cwd, encoding: 'utf8' },
  );
}

async function changeRecord(cwd, id, change) {
  const file = path.join(cwd, `ritmofit_dev_plan/tasks/${id}.json`);
  const record = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, `${JSON.stringify(change(record), null, 2)}\n`);
}

test('real git check accepts the unchanged head and an evidence-only ticket edit', async (t) => {
  const cwd = await fixture();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = git(cwd, 'rev-parse', 'HEAD');
  assert.equal(check(cwd, base).status, 0);
  await changeRecord(cwd, 'RF-252', (record) => ({
    ...record,
    evidence: [
      ...record.evidence,
      {
        kind: 'pr',
        ref: 'https://example.com/1',
        summary: 'Test.',
        checkedOn: '2026-11-29',
      },
    ],
  }));
  await render(cwd);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'evidence');
  assert.equal(check(cwd, base).status, 0);
});

test('real git check accepts only Backlog additions named by finding dispositions', async (t) => {
  const cwd = await fixture();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = git(cwd, 'rev-parse', 'HEAD');
  const source = JSON.parse(await readFile(path.join(cwd, 'ritmofit_dev_plan/tasks/RF-252.json')));
  const added = {
    ...source,
    id: 'RF-9999',
    title: 'A review finding',
    status: 'backlog',
    parent: null,
    dependsOn: [],
    nextAction: 'Address the finding.',
    evidence: [],
    resolution: null,
  };
  await writeFile(
    path.join(cwd, 'ritmofit_dev_plan/tasks/RF-9999.json'),
    `${JSON.stringify(added, null, 2)}\n`,
  );
  await render(cwd);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'finding');
  const disposition = [
    {
      finding: 'A review finding',
      handling: 'P1/P2 task filed in this PR',
      detail: 'Filed RF-9999.',
    },
  ];
  assert.equal(check(cwd, base, disposition).status, 0);
  await changeRecord(cwd, 'RF-9999', (record) => ({ ...record, status: 'ready' }));
  await render(cwd);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'bad status');
  assert.match(check(cwd, base, disposition).stderr, /must be Backlog/);
});

test('real git check rejects a hand-edited board and mode-only changes', async (t) => {
  const cwd = await fixture();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = git(cwd, 'rev-parse', 'HEAD');
  await writeFile(path.join(cwd, 'ritmofit_dev_plan/tasks.md'), 'hand edited\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'board');
  assert.match(check(cwd, base).stderr, /not the generated board/);

  git(cwd, 'reset', '--hard', base);
  git(cwd, 'update-index', '--chmod=+x', 'ritmofit_dev_plan/tasks.md');
  git(cwd, 'commit', '-qm', 'mode');
  assert.match(check(cwd, base).stderr, /mode or file type changed/);
});

test('real git check rejects executable added records and non-evidence ticket edits', async (t) => {
  const cwd = await fixture();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = git(cwd, 'rev-parse', 'HEAD');
  await cp(
    path.join(cwd, 'ritmofit_dev_plan/tasks/RF-252.json'),
    path.join(cwd, 'ritmofit_dev_plan/tasks/RF-9998.json'),
  );
  await changeRecord(cwd, 'RF-9998', (record) => ({
    ...record,
    id: 'RF-9998',
    status: 'backlog',
    nextAction: 'Fix it.',
    evidence: [],
    resolution: null,
  }));
  await render(cwd);
  git(cwd, 'add', '.');
  git(cwd, 'update-index', '--chmod=+x', 'ritmofit_dev_plan/tasks/RF-9998.json');
  git(cwd, 'commit', '-qm', 'executable finding');
  assert.match(check(cwd, base).stderr, /regular non-executable file/);

  git(cwd, 'reset', '--hard', base);
  await changeRecord(cwd, 'RF-252', (record) => ({
    ...record,
    status: 'review',
    nextAction: 'Review.',
    resolution: null,
  }));
  await render(cwd);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'ticket status');
  assert.match(check(cwd, base).stderr, /not evidence-only/);
});
