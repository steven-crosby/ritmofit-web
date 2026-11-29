import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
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
  const records = await readdir(path.join(cwd, 'ritmofit_dev_plan/tasks'));
  for (const file of records.filter((name) => name.endsWith('.json'))) {
    const task = JSON.parse(
      await readFile(path.join(cwd, 'ritmofit_dev_plan/tasks', file), 'utf8'),
    );
    for (const entry of task.evidence) {
      if (entry.ref.startsWith('https://')) continue;
      const evidencePath = entry.ref.split('#')[0];
      await mkdir(path.dirname(path.join(cwd, evidencePath)), { recursive: true });
      await cp(path.join(root, evidencePath), path.join(cwd, evidencePath));
    }
  }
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

function check(
  cwd,
  base,
  dispositions = [],
  eligibleFindingTitles = dispositions
    .filter((item) => item?.handling === 'P1/P2 task filed in this PR')
    .map((item) => item.finding),
) {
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
      '--eligible-findings-json',
      JSON.stringify(eligibleFindingTitles),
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
  assert.equal(
    check(cwd, base, [
      { finding: 'Already fixed', handling: 'fixed here', detail: 'Fixed in round two.' },
      { finding: 'Not actionable', handling: 'dropped', detail: 'Not reproducible.' },
    ]).status,
    0,
  );
  const receipt = JSON.parse(
    check(cwd, base, [
      { detail: 'Fixed in round two.', handling: 'fixed here', finding: 'Already fixed' },
    ]).stdout,
  );
  assert.deepEqual(receipt.dispositions, [
    { finding: 'Already fixed', handling: 'fixed here', detail: 'Fixed in round two.' },
  ]);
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

test('real git CLI runs through a symlink and import stays side-effect free', async (t) => {
  const cwd = await fixture();
  const linkedRoot = await mkdtemp(path.join(tmpdir(), 'rf-publish-link-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  t.after(() => rm(linkedRoot, { recursive: true, force: true }));
  const linkedChecker = path.join(linkedRoot, 'checker.mjs');
  await symlink(checker, linkedChecker);
  const base = git(cwd, 'rev-parse', 'HEAD');

  assert.equal(check(cwd, base).status, 0);
  const valid = spawnSync(
    process.execPath,
    [
      linkedChecker,
      '--base',
      base,
      '--head',
      'HEAD',
      '--rf',
      'RF-252',
      '--dispositions-json',
      '[]',
      '--eligible-findings-json',
      '[]',
    ],
    { cwd, encoding: 'utf8' },
  );
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).approved, true);

  const invalid = spawnSync(process.execPath, [linkedChecker, '--base', base], {
    cwd,
    encoding: 'utf8',
  });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /missing --head/);

  const imported = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', `import(${JSON.stringify(checker)})`],
    {
      cwd,
      encoding: 'utf8',
    },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, '');
  assert.equal(imported.stderr, '');
});

test('real git CLI rejects malformed finding dispositions', async (t) => {
  const cwd = await fixture();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = git(cwd, 'rev-parse', 'HEAD');
  const malformed = [
    null,
    [],
    {},
    { finding: 'Missing handling', detail: 'No handling.' },
    { finding: 'Unknown handling', handling: 'ignored', detail: 'Unknown.' },
    { finding: 42, handling: 'fixed here', detail: 'Wrong finding type.' },
    { finding: 'Wrong detail type', handling: 'fixed here', detail: null },
  ];
  for (const disposition of malformed) {
    const result = check(cwd, base, [disposition]);
    assert.notEqual(result.status, 0, JSON.stringify(disposition));
    assert.match(result.stderr, /invalid finding disposition/);
  }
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
  assert.match(check(cwd, base, disposition).stderr, /Backlog P1\/P2 task/);
});

test('real git check rejects invented, duplicate, and retitled filing of a reviewed finding', async (t) => {
  const cwd = await fixture();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = git(cwd, 'rev-parse', 'HEAD');
  const source = JSON.parse(await readFile(path.join(cwd, 'ritmofit_dev_plan/tasks/RF-252.json')));
  await writeFile(
    path.join(cwd, 'ritmofit_dev_plan/tasks/RF-9999.json'),
    `${JSON.stringify(
      {
        ...source,
        id: 'RF-9999',
        title: 'Reviewed finding title',
        status: 'backlog',
        parent: null,
        dependsOn: [],
        nextAction: 'Address the finding.',
        evidence: [],
        resolution: null,
      },
      null,
      2,
    )}\n`,
  );
  await render(cwd);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'reviewed finding');
  const filed = {
    finding: 'Reviewed finding title',
    handling: 'P1/P2 task filed in this PR',
    detail: 'Filed RF-9999.',
  };

  assert.equal(check(cwd, base, [filed], [filed.finding]).status, 0);
  assert.match(
    check(cwd, base, [{ ...filed, finding: 'Invented finding' }], [filed.finding]).stderr,
    /not an outstanding non-significant reviewed finding/,
  );
  assert.match(check(cwd, base, [filed, filed], [filed.finding]).stderr, /filed only once/);

  await changeRecord(cwd, 'RF-9999', (record) => ({ ...record, title: 'Publisher rewrite' }));
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'retitle');
  assert.match(check(cwd, base, [filed], [filed.finding]).stderr, /must exactly match/);
});

test('real git check binds added paths to P1/P2 task records and dispositions', async (t) => {
  const cwd = await fixture();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = git(cwd, 'rev-parse', 'HEAD');
  const source = JSON.parse(await readFile(path.join(cwd, 'ritmofit_dev_plan/tasks/RF-252.json')));
  const finding = (id, priority = 'P1') => ({
    ...source,
    id,
    title: `Finding ${id}`,
    status: 'backlog',
    priority,
    parent: null,
    dependsOn: [],
    nextAction: 'Address the finding.',
    evidence: [],
    resolution: null,
  });
  await writeFile(
    path.join(cwd, 'ritmofit_dev_plan/tasks/RF-9997.json'),
    `${JSON.stringify(finding('RF-9996'), null, 2)}\n`,
  );
  await writeFile(
    path.join(cwd, 'ritmofit_dev_plan/tasks/RF-9996.json'),
    `${JSON.stringify(finding('RF-9997'), null, 2)}\n`,
  );
  await render(cwd);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'swapped ids');
  const dispositions = ['RF-9996', 'RF-9997'].map((id) => ({
    finding: `Finding ${id}`,
    handling: 'P1/P2 task filed in this PR',
    detail: `Filed ${id}.`,
  }));
  assert.match(check(cwd, base, dispositions).stderr, /filename must match id/);

  git(cwd, 'reset', '--hard', base);
  await writeFile(
    path.join(cwd, 'ritmofit_dev_plan/tasks/RF-9997.json'),
    `${JSON.stringify(finding('RF-9997', 'P3'), null, 2)}\n`,
  );
  await render(cwd);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'p3 finding');
  assert.match(check(cwd, base, [dispositions[1]]).stderr, /Backlog P1\/P2 task/);
});

test('real git check validates evidence from the published tree', async (t) => {
  const cwd = await fixture();
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const base = git(cwd, 'rev-parse', 'HEAD');
  await changeRecord(cwd, 'RF-252', (record) => ({
    ...record,
    evidence: [
      ...record.evidence,
      {
        kind: 'test',
        ref: '.claude/workflows/rf-ticket.test.mjs',
        summary: 'Evidence present in the published tree.',
        checkedOn: '2026-11-29',
      },
    ],
  }));
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'valid evidence');
  assert.equal(check(cwd, base).status, 0);

  git(cwd, 'reset', '--hard', base);
  await changeRecord(cwd, 'RF-252', (record) => ({
    ...record,
    evidence: [
      ...record.evidence,
      {
        kind: 'test',
        ref: 'fixtures/dirty-only-evidence.txt',
        summary: 'This file is not published.',
        checkedOn: '2026-11-29',
      },
    ],
  }));
  await render(cwd);
  git(cwd, 'add', 'ritmofit_dev_plan');
  git(cwd, 'commit', '-qm', 'missing evidence');
  await mkdir(path.join(cwd, 'fixtures'), { recursive: true });
  await writeFile(path.join(cwd, 'fixtures/dirty-only-evidence.txt'), 'dirty evidence\n');
  assert.match(check(cwd, base).stderr, /ENOENT/);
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
