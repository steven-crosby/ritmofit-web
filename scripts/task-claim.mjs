// Read-only. Says who already holds an RF task, from GitHub's open work PRs and open
// pre-approved batch issues. PRs and issues share one number sequence, assigned on creation, so
// the lowest number is the earliest claim and a later opener cannot displace it.
//
//   node scripts/task-claim.mjs              overview: open batches, held Ready / In progress tasks
//   node scripts/task-claim.mjs RF-N         is RF-N free?
//   node scripts/task-claim.mjs RF-N <PR>    did my new PR win the claim?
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

const idsIn = (text) => [...new Set(text.match(/\bRF-[1-9]\d*\b/g) ?? [])];

// A queue is the issue's numbered list, each item led by its RF ID. An issue without one is read
// conservatively: every ID it names counts as queued until someone reads it.
export function batchFrom({ number, title, body }) {
  const text = body ?? '';
  const listed = [...text.matchAll(/^\s*\d+\.\s+\**(RF-[1-9]\d*)\b/gm)].map((match) => match[1]);
  const named = idsIn(`${title}\n${text}`);
  const queue = listed.length ? [...new Set(listed)] : named;
  return { number, title, queue, mentioned: named.filter((id) => !queue.includes(id)) };
}

// The web repository is public, so only the owner's issues and comments can reserve or report.
const byOwner = (item) => item.author_association === 'OWNER';
// Pre-approval issues have had several titles, so the template's opening line counts too.
const isBatch = (issue) =>
  !issue.pull_request &&
  byOwner(issue) &&
  (/\bbatch\b|pre-?approv/i.test(issue.title) || /^\W*owner pre-?approval/i.test(issue.body ?? ''));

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
    .map(batchFrom);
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
    batchFor: (id) => first(batches.filter((batch) => batch.queue.includes(id))),
    // Named outside the numbered queue: perhaps a reserve, which its conductor claims by comment.
    mentionFor: (id) => first(batches.filter((batch) => batch.mentioned.includes(id))),
  };
}

export function checkClaim([id, own, ...extra], api = gh) {
  if (!/^RF-[1-9]\d*$/.test(id) || extra.length || (own !== undefined && !/^[1-9]\d*$/.test(own))) {
    throw new Error('Usage: node scripts/task-claim.mjs [RF-N [your-new-PR-number]]');
  }
  const { pulls, pullFor, batchFor, mentionFor } = readClaims(api);
  if (own !== undefined && !pulls.some((pull) => pull.number === Number(own))) {
    throw new Error(
      `Unconfirmed claim: your PR #${own} is not visible. Retry before implementing.`,
    );
  }
  const pull = pullFor(id);
  const batch = batchFor(id);
  if (own !== undefined && pull?.number !== Number(own)) {
    throw new Error(
      pull === null
        ? `Unconfirmed claim: your PR #${own} is not visible for ${id}. Retry before implementing.`
        : `${id} is claimed by #${pull.number}. Do not implement it on #${own}.`,
    );
  }
  if (batch && (pull === null || batch.number < pull.number)) {
    const reserved = `${id}: reserved by open batch issue #${batch.number}, for its named conductor and that conductor's builders only`;
    if (own !== undefined) throw new Error(`${reserved}. Do not implement it on #${own}.`);
    return reserved;
  }
  const mention = mentionFor(id);
  const warning = mention
    ? `. Batch issue #${mention.number} names it: read that issue and its comments for an earlier reserve activation before any work`
    : '';
  return `${id}: ${pull ? `open claim #${pull.number}` : 'no open PR claim'}${warning}`;
}

// Issue text is data for a person or agent to read, so it is kept to one short printable line.
const oneLine = (text, limit = 220) => {
  const line = text.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

export function overview(tasks, api = gh) {
  const { batches, pullFor, batchFor, mentionFor } = readClaims(api);
  const status = new Map(tasks.map((task) => [task.id, task.status]));
  const lines = [];
  lines.push(`Open batch issues: ${batches.length || 'none'}`);
  for (const batch of batches) {
    lines.push(`  #${batch.number} ${oneLine(batch.title)}`);
    lines.push(
      `    queue: ${batch.queue.map((id) => `${id} (${status.get(id) ?? 'no record in this checkout'})`).join(', ') || 'not readable; open the issue'}`,
    );
    const latest = readAll(api, `repos/{owner}/{repo}/issues/${batch.number}/comments`)
      .filter(byOwner)
      .at(-1);
    lines.push(
      latest
        ? `    latest, ${latest.created_at}: ${oneLine(latest.body)}`
        : '    no owner comments yet',
    );
  }
  lines.push('Ready and In progress tasks:');
  const active = tasks.filter((task) => ['ready', 'in_progress'].includes(task.status));
  if (!active.length) lines.push('  none');
  for (const task of active) {
    const pull = pullFor(task.id);
    const batch = batchFor(task.id);
    const mention = mentionFor(task.id);
    const holders = [
      pull && `PR #${pull.number} (${pull.draft ? 'draft' : 'open'} since ${pull.opened})`,
      batch && `batch #${batch.number}`,
    ].filter(Boolean);
    const claim = [
      holders.length && `held by ${holders.join(' and ')}`,
      mention && `named by batch #${mention.number}, read it for a reserve activation`,
    ].filter(Boolean);
    lines.push(
      `  ${task.id} ${task.status}: ${claim.join('; ') || 'no open claim'} · ${oneLine(task.title, 90)}`,
    );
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
