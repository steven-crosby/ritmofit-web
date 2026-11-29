#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTasks, renderBoard } from './tasks.mjs';

const taskPath = (rf) => `ritmofit_dev_plan/tasks/${rf}.json`;
const boardPath = 'ritmofit_dev_plan/tasks.md';
const rfPattern = /^RF-[1-9]\d*$/;

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

function readAt(cwd, ref, file) {
  return git(['show', `${ref}:${file}`], cwd);
}

function parseRawDiff(output) {
  const fields = output.split('\0');
  if (fields.at(-1) === '') fields.pop();
  const changes = [];
  for (let index = 0; index < fields.length; ) {
    const header = fields[index++];
    const match = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])$/.exec(header);
    if (!match || !fields[index]) throw new Error('git returned an invalid --raw -z diff');
    changes.push({ oldMode: match[1], newMode: match[2], status: match[3], path: fields[index++] });
  }
  return changes;
}

function withoutEvidence(record) {
  const copy = { ...record };
  delete copy.evidence;
  return copy;
}

async function loadPublishedTasks(cwd, head) {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'rf-publish-tree-'));
  try {
    git(['worktree', 'add', '--quiet', '--detach', temporaryRoot, head], cwd);
    return await loadTasks(temporaryRoot);
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', temporaryRoot], {
      cwd,
      encoding: 'utf8',
    });
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function validateDispositions(dispositions, eligibleFindingTitles) {
  if (!Array.isArray(dispositions)) throw new Error('dispositions must be an array');
  if (
    !Array.isArray(eligibleFindingTitles) ||
    eligibleFindingTitles.some((title) => typeof title !== 'string')
  ) {
    throw new Error('eligible finding titles must be an array of strings');
  }
  const eligible = new Set(eligibleFindingTitles);
  const handlingValues = new Set([
    'fixed here',
    'P1/P2 task filed in this PR',
    'polish note for the conductor',
    'dropped',
  ]);
  const ids = [];
  const filedFindings = [];
  const validated = [];
  for (const disposition of dispositions) {
    if (
      !disposition ||
      typeof disposition !== 'object' ||
      Array.isArray(disposition) ||
      typeof disposition.finding !== 'string' ||
      typeof disposition.handling !== 'string' ||
      !handlingValues.has(disposition.handling) ||
      typeof disposition.detail !== 'string'
    ) {
      throw new Error('invalid finding disposition');
    }
    validated.push({
      finding: disposition.finding,
      handling: disposition.handling,
      detail: disposition.detail,
    });
    if (disposition.handling !== 'P1/P2 task filed in this PR') continue;
    if (!eligible.has(disposition.finding)) {
      throw new Error(
        `filed finding "${disposition.finding}" is not an outstanding non-significant reviewed finding`,
      );
    }
    const matches =
      typeof disposition.detail === 'string' ? disposition.detail.match(/RF-[1-9]\d*/g) : null;
    if (!matches || matches.length !== 1) {
      throw new Error(`filed finding "${disposition.finding ?? ''}" must name exactly one RF task`);
    }
    ids.push(matches[0]);
    filedFindings.push(disposition.finding);
  }
  if (new Set(filedFindings).size !== filedFindings.length) {
    throw new Error('a reviewed finding may be filed only once');
  }
  if (new Set(ids).size !== ids.length) {
    throw new Error('finding dispositions cite a task more than once');
  }
  return { filedTaskIds: ids.sort(), dispositions: validated };
}

export async function validatePublish({
  cwd,
  base,
  head,
  rf,
  dispositions,
  eligibleFindingTitles,
}) {
  if (!rfPattern.test(rf)) throw new Error('invalid RF ID');
  const resolvedBase = git(['rev-parse', '--verify', `${base}^{commit}`], cwd).trim();
  const resolvedHead = git(['rev-parse', '--verify', `${head}^{commit}`], cwd).trim();
  // These two strings are the single serialization shared with the workflow. Git writes LF line
  // separators and a final LF for non-empty output; JSON escaping in the report preserves those
  // bytes (including an empty string for no output) without normalizing paths or trailing newlines.
  const nameStatus = git(
    [
      '-c',
      'core.quotePath=true',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--name-status',
      '--no-renames',
      resolvedBase,
      resolvedHead,
      '--',
    ],
    cwd,
  );
  const ticketRecordDiff = git(
    [
      '-c',
      'core.quotePath=true',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--unified=100000',
      resolvedBase,
      resolvedHead,
      '--',
      taskPath(rf),
    ],
    cwd,
  );
  const changes = parseRawDiff(
    git(
      [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--raw',
        '-z',
        '--no-renames',
        resolvedBase,
        resolvedHead,
      ],
      cwd,
    ),
  );
  if (!changes.length && resolvedBase !== resolvedHead) {
    throw new Error('head moved without a file diff');
  }

  const additions = [];
  let ticketChanged = false;
  let boardChanged = false;
  for (const change of changes) {
    if (
      change.status === 'A' &&
      /^ritmofit_dev_plan\/tasks\/RF-[1-9]\d*\.json$/.test(change.path)
    ) {
      if (change.oldMode !== '000000' || change.newMode !== '100644') {
        throw new Error(`${change.path}: added task must be a regular non-executable file`);
      }
      additions.push(change.path.slice('ritmofit_dev_plan/tasks/'.length, -'.json'.length));
      continue;
    }
    if (change.status === 'M' && change.path === taskPath(rf)) ticketChanged = true;
    else if (change.status === 'M' && change.path === boardPath) boardChanged = true;
    else throw new Error(`${change.status} ${change.path}: publish change is not allowed`);
    if (change.oldMode !== '100644' || change.newMode !== '100644') {
      throw new Error(`${change.path}: mode or file type changed`);
    }
  }

  if (ticketChanged) {
    const before = JSON.parse(readAt(cwd, resolvedBase, taskPath(rf)));
    const after = JSON.parse(readAt(cwd, resolvedHead, taskPath(rf)));
    if (JSON.stringify(withoutEvidence(before)) !== JSON.stringify(withoutEvidence(after))) {
      throw new Error(`${taskPath(rf)}: change is not evidence-only`);
    }
  }

  const tasks = await loadPublishedTasks(cwd, resolvedHead);

  for (const id of additions) {
    const added = tasks.find((task) => task.id === id);
    if (!added) throw new Error(`${id}: added path must contain the matching RF record`);
    if (
      added.status !== 'backlog' ||
      added.kind !== 'task' ||
      !['P1', 'P2'].includes(added.priority)
    ) {
      throw new Error(`${id}: added finding must be a Backlog P1/P2 task`);
    }
  }
  const validated = validateDispositions(dispositions, eligibleFindingTitles);
  for (const id of additions) {
    const added = tasks.find((task) => task.id === id);
    const disposition = validated.dispositions.find(
      (item) =>
        item.handling === 'P1/P2 task filed in this PR' &&
        item.detail.match(/RF-[1-9]\d*/g)?.[0] === id,
    );
    if (added.title !== disposition?.finding) {
      throw new Error(`${id}: task title must exactly match its reviewed finding title`);
    }
  }
  const expected = validated.filedTaskIds;
  if (JSON.stringify(additions.sort()) !== JSON.stringify(expected)) {
    throw new Error(
      `added finding tasks (${additions.join(', ')}) do not match dispositions (${expected.join(', ')})`,
    );
  }

  const expectedBoard = renderBoard(tasks);
  const actualBoard = readAt(cwd, resolvedHead, boardPath);
  if (actualBoard !== expectedBoard) {
    throw new Error(`${boardPath}: not the generated board for published records`);
  }
  if (additions.length && !boardChanged) {
    throw new Error(`${boardPath}: finding additions require a board update`);
  }

  return {
    approved: true,
    rf,
    base: resolvedBase,
    head: resolvedHead,
    additions,
    dispositions: validated.dispositions,
    eligibleFindingTitles: [...new Set(eligibleFindingTitles)],
    filesChanged: changes.length,
    nameStatus,
    ticketRecordDiff,
  };
}

function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1]) throw new Error(`missing ${name}`);
  return args[index + 1];
}

const invokedDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  try {
    const args = process.argv.slice(2);
    const report = await validatePublish({
      cwd: process.cwd(),
      base: option(args, '--base'),
      head: option(args, '--head'),
      rf: option(args, '--rf'),
      dispositions: JSON.parse(option(args, '--dispositions-json')),
      eligibleFindingTitles: JSON.parse(option(args, '--eligible-findings-json')),
    });
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
