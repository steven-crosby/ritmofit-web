// Read-only. Says which open work PR holds an RF task, and which pre-approved batch issues are open.
// A batch claims its tasks in prose (queue, conditional reserves, activation comments), so this
// script never guesses which ones: while a batch is open, someone has to read its issue. PRs and
// issues share one number sequence, assigned on creation, so the lowest number is the earliest.
// It reads only this checkout's repository. The other repository may hold the task too.
//
//   node scripts/task-claim.mjs              overview: open batches, Ready / In progress tasks
//   node scripts/task-claim.mjs RF-N         does an open PR hold RF-N?
//   node scripts/task-claim.mjs RF-N <PR>    did my new PR win the claim?
//   ... RF-N <PR> --read-batch=<issue>       same, once I have read that batch issue and its
//                                            comments and it gives RF-N to no one else. Repeat the
//                                            flag for each open batch.
//
// REST only: cloud sessions refuse GraphQL. Pages are requested one by one because
// `gh api --paginate` can stop early there without an error.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadTasks, repoRoot } from './tasks.mjs';

const pageSize = 100;

// `gh` resolves {owner}/{repo} from its directory, so run it in the checkout the records come from.
function gh(path) {
  return JSON.parse(
    execFileSync('gh', ['api', path], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 << 20 }),
  );
}

function readAll(api, path) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const batch = api(`${path}${path.includes('?') ? '&' : '?'}per_page=${pageSize}&page=${page}`);
    if (!Array.isArray(batch)) throw new Error(`GitHub returned an incomplete list for ${path}`);
    rows.push(...batch);
    if (batch.length < pageSize) return rows;
  }
}

// The web repository is public, so only the owner's issues and comments count.
const byOwner = (item) => item.author_association === 'OWNER';
// Pre-approval issues have had several titles, so the template's opening line counts too.
const isBatch = (issue) =>
  !issue.pull_request &&
  byOwner(issue) &&
  (/\bbatch\b/i.test(issue.title) || /pre-?approv/i.test(`${issue.title}\n${issue.body ?? ''}`));

function readClaims(api) {
  const pulls = readAll(api, 'repos/{owner}/{repo}/pulls?state=open').map((pull) => ({
    number: pull.number,
    title: pull.title,
    draft: pull.draft,
    opened: pull.created_at?.slice(0, 10),
    branch: pull.head.ref,
  }));
  const batches = readAll(api, 'repos/{owner}/{repo}/issues?state=open')
    .filter(isBatch)
    .map(({ number, title }) => ({ number, title }));
  const files = new Map();
  // Legacy and cloud branches may not follow the RF branch convention. A changed record there is a
  // possible claim, so callers must reconcile it rather than assume availability.
  const holds = (pull, id) => {
    const primary = /^[^/]+\/rf-([1-9]\d*)(?:-|$)/i.exec(pull.branch);
    if (primary) return `RF-${primary[1]}` === id;
    if (!files.has(pull.number)) {
      const changed = readAll(api, `repos/{owner}/{repo}/pulls/${pull.number}/files`);
      if (changed.length >= 3000)
        throw new Error(`#${pull.number}: inspect its Git diff; the PR files API is capped.`);
      files.set(pull.number, new Set(changed.map((file) => file.filename)));
    }
    return files.get(pull.number).has(`ritmofit_dev_plan/tasks/${id}.json`);
  };
  const first = (items) => items.sort((a, b) => a.number - b.number)[0] ?? null;
  return {
    pulls,
    batches,
    pullFor: (id) => first(pulls.filter((pull) => holds(pull, id))),
  };
}

const list = (batches) => batches.map(({ number }) => `#${number}`).join(', ');

export function checkClaim([id, own, ...flags], api = gh) {
  const read = flags.map((flag) => /^--read-batch=([1-9]\d*)$/.exec(flag)?.[1]);
  if (
    !/^RF-[1-9]\d*$/.test(id) ||
    (own !== undefined && !/^[1-9]\d*$/.test(own)) ||
    read.includes(undefined)
  ) {
    throw new Error(
      'Usage: node scripts/task-claim.mjs [RF-N [your-new-PR-number [--read-batch=<issue> ...]]]',
    );
  }
  const { pulls, batches, pullFor } = readClaims(api);
  const pull = pullFor(id);
  if (own === undefined) {
    const claim = pull ? `open claim #${pull.number}` : 'no open PR claim';
    return batches.length
      ? `${id}: ${claim}. A batch may also hold it: read open batch issue ${list(batches)} and its comments before taking it`
      : `${id}: ${claim}`;
  }
  if (!pulls.some(({ number }) => number === Number(own))) {
    throw new Error(
      `Unconfirmed claim: your PR #${own} is not visible. Retry before implementing.`,
    );
  }
  if (pull?.number !== Number(own)) {
    throw new Error(
      pull === null
        ? `Unconfirmed claim: your PR #${own} is not visible for ${id}. Retry before implementing.`
        : `${id} is claimed by #${pull.number}. Do not implement it on #${own}.`,
    );
  }
  // A batch issue opened after this PR cannot displace it.
  const unread = batches.filter(
    ({ number }) => number < Number(own) && !read.includes(String(number)),
  );
  if (unread.length) {
    throw new Error(
      `Unconfirmed claim: read open batch issue ${list(unread)} and its comments. If its queue, or a reserve activated before #${own} opened, gives ${id} to someone else, close #${own}. Otherwise rerun with ${unread.map(({ number }) => `--read-batch=${number}`).join(' ')}.`,
    );
  }
  return `${id}: open claim #${own}`;
}

// Issue text is data for a person or agent to read, so it is kept to one short printable line.
const oneLine = (text, limit = 220) => {
  const line = text.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

export function overview(tasks, api = gh) {
  const { batches, pullFor } = readClaims(api);
  const lines = [`Open batch issues: ${batches.length || 'none'}`];
  for (const { number, title } of batches) {
    const latest = readAll(api, `repos/{owner}/{repo}/issues/${number}/comments`)
      .filter(byOwner)
      .at(-1);
    lines.push(
      `  #${number} ${oneLine(title)}`,
      latest
        ? `    latest, ${latest.created_at}: ${oneLine(latest.body ?? '')}`
        : '    no owner comments yet',
    );
  }
  if (batches.length)
    lines.push('  Read each issue and its comments: its tasks are taken even with no PR below.');
  lines.push('Ready and In progress tasks:');
  const active = tasks.filter((task) => ['ready', 'in_progress'].includes(task.status));
  if (!active.length) lines.push('  none');
  for (const task of active) {
    const pull = pullFor(task.id);
    const claim = pull
      ? `held by PR #${pull.number} (${pull.draft ? 'draft' : 'open'} since ${pull.opened})`
      : `no PR${batches.length ? `, check batch ${list(batches)}` : ' or batch in this repository holds it'}`;
    lines.push(`  ${task.id} ${task.status}: ${claim} · ${oneLine(task.title, 90)}`);
  }
  return lines.join('\n');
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
    console.log(args.length ? checkClaim(args) : overview(await loadTasks()));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
