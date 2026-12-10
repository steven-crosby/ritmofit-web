// Read-only. GitHub assigns PR numbers on creation, before either builder can
// pass the post-open check. A later opener cannot displace the earlier claim.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const openPullsQuery = `query($owner: String!, $repo: String!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: [OPEN], first: 100, after: $endCursor,
                 orderBy: {field: CREATED_AT, direction: ASC}) {
      nodes { number headRefName }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

function gh(args) {
  return JSON.parse(
    execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 16 << 20 }),
  );
}

// Legacy PRs can predate the RF branch convention. A changed record there is
// a possible claim, so callers must reconcile it rather than assume availability.
function winningClaim(id, pulls, legacyFiles) {
  let winner = null;
  for (const { number, headRefName } of pulls) {
    const primary = /^[^/]+\/rf-([1-9]\d*)(?:-|$)/i.exec(headRefName);
    const claimsTask = primary
      ? `RF-${primary[1]}` === id
      : legacyFiles(number).includes(`ritmofit_dev_plan/tasks/${id}.json`);
    if (claimsTask && (winner === null || number < winner)) winner = number;
  }
  return winner;
}

export function checkClaim([id, own, ...extra], api = gh) {
  if (!/^RF-[1-9]\d*$/.test(id) || extra.length || (own !== undefined && !/^[1-9]\d*$/.test(own))) {
    throw new Error('Usage: node scripts/task-claim.mjs RF-N [your-new-PR-number]');
  }
  const pages = api([
    'graphql',
    '--paginate',
    '--slurp',
    '-F',
    'owner={owner}',
    '-F',
    'repo={repo}',
    '-f',
    `query=${openPullsQuery}`,
  ]);
  const connections = pages.map((page) => {
    if (page.errors?.length) throw new Error('GitHub returned an incomplete PR inventory');
    return page.data.repository.pullRequests;
  });
  if (connections.at(-1)?.pageInfo.hasNextPage !== false)
    throw new Error('Incomplete PR pagination');
  const pulls = connections.flatMap((page) => page.nodes);
  if (own !== undefined && !pulls.some((pr) => pr.number === Number(own))) {
    throw new Error(
      `Unconfirmed claim: your PR #${own} is not visible. Retry before implementing.`,
    );
  }
  const winner = winningClaim(id, pulls, (number) => {
    const files = api([
      '--paginate',
      '--slurp',
      `repos/{owner}/{repo}/pulls/${number}/files?per_page=100`,
    ]).flat();
    if (files.length >= 3000)
      throw new Error(`#${number}: inspect its Git diff; the PR files API is capped.`);
    return files.map((file) => file.filename);
  });
  if (own !== undefined && winner !== Number(own)) {
    throw new Error(
      winner === null
        ? `Unconfirmed claim: your PR #${own} is not visible for ${id}. Retry before implementing.`
        : `${id} is claimed by #${winner}. Do not implement it on #${own}.`,
    );
  }
  return winner === null ? `${id}: no open PR claim` : `${id}: open claim #${winner}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(checkClaim(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
