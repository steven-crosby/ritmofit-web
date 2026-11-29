import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflow = (await readFile(new URL('./rf-ticket.js', import.meta.url), 'utf8')).replace(
  'export const meta =',
  'const meta =',
);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const run = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', workflow);

const reviewed = '1111111111111111111111111111111111111111';
const published = '2222222222222222222222222222222222222222';
const record = {
  schemaVersion: 1,
  id: 'RF-252',
  title: 'Publish review check',
  kind: 'task',
  status: 'done',
  priority: 'P2',
  parent: null,
  dependsOn: [],
  acceptance: ['The check is strict.'],
  nextAction: null,
  blocker: null,
  evidence: [],
  resolution: 'Implemented.',
  followUps: [],
};

function recordDiff(before, after) {
  const lines = (value, prefix) =>
    JSON.stringify(value, null, 2)
      .split('\n')
      .map((line) => prefix + line);
  return [
    'diff --git a/ritmofit_dev_plan/tasks/RF-252.json b/ritmofit_dev_plan/tasks/RF-252.json',
    '--- a/ritmofit_dev_plan/tasks/RF-252.json',
    '+++ b/ritmofit_dev_plan/tasks/RF-252.json',
    '@@ -1,17 +1,17 @@',
    ...lines(before, '-'),
    ...lines(after, '+'),
  ].join('\n');
}

async function dryRun(
  changedSinceReview,
  ticketRecordDiff = '',
  approvalCheck,
  stageHeads = {},
  publishedDispositions,
) {
  const reviewedStage = stageHeads.reviewed ?? reviewed;
  const publishedStage = stageHeads.published ?? published;
  const additions = (Array.isArray(changedSinceReview) ? changedSinceReview : [])
    .filter((line) => line.startsWith('A\tritmofit_dev_plan/tasks/'))
    .map((line) => line.slice('A\tritmofit_dev_plan/tasks/'.length, -'.json'.length));
  const nameStatus = Array.isArray(changedSinceReview)
    ? changedSinceReview.map((line) => `${line}\n`).join('')
    : changedSinceReview;
  const dispositions =
    publishedDispositions ??
    additions.map((id) => ({
      finding: `Finding for ${id}`,
      handling: 'P1/P2 task filed in this PR',
      detail: `Filed ${id}.`,
    }));
  const reviewedFindings =
    stageHeads.reviewedFindings ??
    dispositions
      .filter((item) => item.handling === 'P1/P2 task filed in this PR')
      .map((item) => ({
        title: item.finding,
        location: 'scripts/example.mjs:1',
        detail: 'A genuinely reviewed non-significant finding.',
        significant: false,
        reason: 'Eligible under fix-or-drop.',
      }));
  let activeHead = reviewedStage;
  let reviewRound = 0;
  const agent = async (_prompt, options) => {
    if (options.agentType === 'rf-builder' && options.phase === 'Build') {
      return {
        status: 'built',
        branch: 'fix/rf-252-publish-review',
        headSha: reviewedStage,
        prUrl: 'https://github.com/steven-crosby/ritmofit-web/pull/817',
        summary: 'built',
        blockedReason: '',
      };
    }
    if (options.agentType === 'rf-builder' && options.phase === 'Fix') {
      activeHead = stageHeads.fixed ?? reviewedStage;
      return {
        status: 'built',
        branch: 'fix/rf-252-publish-review',
        headSha: activeHead,
        prUrl: 'https://github.com/steven-crosby/ritmofit-web/pull/817',
        summary: 'fixed',
        blockedReason: '',
      };
    }
    if (options.agentType === 'rf-verifier') {
      return {
        headSha: activeHead,
        verdict: 'pass',
        summary: 'pass',
        gate: [],
        acceptance: [],
        findings: [],
        treeClean: true,
        screenshotsDir: '',
      };
    }
    if (options.agentType === 'rf-reviewer') {
      const findings = stageHeads.reviewRounds?.[reviewRound] ?? reviewedFindings;
      reviewRound += 1;
      return { headSha: activeHead, summary: 'pass', findings };
    }
    if (options.agentType === 'rf-acceptance-auditor') {
      return { headSha: activeHead, summary: 'pass', acceptance: [], findings: [] };
    }
    if (options.phase === 'Publish') {
      if (stageHeads.publishNoResponse) return null;
      return {
        prUrl: 'https://github.com/steven-crosby/ritmofit-web/pull/817',
        headSha: publishedStage,
        ready: false,
        needsOwner: true,
        dispositions,
        ownerChecks: [],
        changedSinceReview: nameStatus,
        ticketRecordDiff,
        approvalCheck:
          approvalCheck ??
          JSON.stringify({
            approved: true,
            rf: 'RF-252',
            base: stageHeads.fixed ? activeHead : reviewed,
            head: published,
            additions,
            dispositions,
            filesChanged: Array.isArray(changedSinceReview) ? changedSinceReview.length : 0,
            nameStatus,
            ticketRecordDiff,
          }),
        summary: 'published',
      };
    }
    throw new Error(`Unexpected mocked agent call: ${options.label}`);
  };
  return run(
    { rf: 'RF-252' },
    agent,
    (jobs) => Promise.all(jobs.map((job) => job())),
    () => {},
    () => {},
  );
}

test('mocked publish workflow allows a newly added finding record', async () => {
  const result = await dryRun([
    'A\tritmofit_dev_plan/tasks/RF-999.json',
    'M\tritmofit_dev_plan/tasks.md',
  ]);
  assert.equal(result.status, 'published');
});

test('mocked publish workflow allows an evidence-only ticket update', async () => {
  const after = { ...record, evidence: [{ kind: 'pr', ref: 'https://example.com/pr/1' }] };
  const result = await dryRun(
    ['M\tritmofit_dev_plan/tasks/RF-252.json', 'M\tritmofit_dev_plan/tasks.md'],
    recordDiff(record, after),
  );
  assert.equal(result.status, 'published');
});

test('mocked publish workflow rejects a ticket status update', async () => {
  const result = await dryRun(
    ['M\tritmofit_dev_plan/tasks/RF-252.json'],
    recordDiff(record, { ...record, status: 'review', nextAction: 'Review it.', resolution: null }),
    '',
  );
  assert.equal(result.status, 'needs-review');
});

test("mocked publish workflow rejects an edit to another ticket's record", async () => {
  const result = await dryRun(['M\tritmofit_dev_plan/tasks/RF-251.json'], '', '');
  assert.equal(result.status, 'needs-review');
});

test('mocked publish workflow fails closed without deterministic command data', async () => {
  const result = await dryRun([], '', '');
  assert.equal(result.status, 'needs-review');
});

test('mocked publish workflow rejects missing change data and a stray ticket diff', async () => {
  assert.equal((await dryRun(null)).status, 'needs-review');
  assert.equal((await dryRun([], 'not a real ticket diff')).status, 'needs-review');
});

test('mocked publish workflow requires full commit IDs in the checker report', async () => {
  const abbreviatedReport = JSON.stringify({
    approved: true,
    rf: 'RF-252',
    base: reviewed.slice(0, 12),
    head: published.slice(0, 12),
    additions: [],
    filesChanged: 0,
    nameStatus: '',
    ticketRecordDiff: '',
  });
  assert.equal((await dryRun([], '', abbreviatedReport)).status, 'needs-review');

  // Stage results retain their existing abbreviation contract; full checker hashes bind to them.
  const after = { ...record, evidence: [{ kind: 'pr', ref: 'https://example.com/pr/2' }] };
  const result = await dryRun(
    ['M\tritmofit_dev_plan/tasks/RF-252.json'],
    recordDiff(record, after),
    undefined,
    { reviewed: reviewed.slice(0, 12), published: published.slice(0, 12) },
  );
  assert.equal(result.status, 'published');
});

test('mocked publish workflow binds both verbatim Git strings to the checker report', async () => {
  const lines = [
    'A\tritmofit_dev_plan/tasks/RF-999.json',
    'M\tritmofit_dev_plan/tasks.md',
  ];
  const expectedNameStatus = lines.map((line) => `${line}\n`).join('');
  const patch = recordDiff(record, { ...record, evidence: [] });
  const report = {
    approved: true,
    rf: 'RF-252',
    base: reviewed,
    head: published,
    additions: ['RF-999'],
    dispositions: [
      {
        detail: 'Filed RF-999.',
        handling: 'P1/P2 task filed in this PR',
        finding: 'Finding for RF-999',
      },
    ],
    filesChanged: 2,
    nameStatus: expectedNameStatus,
    ticketRecordDiff: patch,
  };

  assert.equal((await dryRun(lines, patch, JSON.stringify(report))).status, 'published');
  for (const substituted of [
    expectedNameStatus.replace('RF-999', 'RF-998'),
    'M\tritmofit_dev_plan/tasks.md\nA\tritmofit_dev_plan/tasks/RF-999.json\n',
    `${expectedNameStatus}M\tritmofit_dev_plan/tasks.md\n`,
  ]) {
    const result = await dryRun(substituted, patch, JSON.stringify(report));
    assert.equal(result.status, 'needs-review');
  }
  assert.equal(
    (await dryRun(lines, `${patch}\n`, JSON.stringify(report))).status,
    'needs-review',
  );
  assert.equal(
    (await dryRun(lines, JSON.stringify(record), JSON.stringify(report))).status,
    'needs-review',
  );
  assert.equal(
    (await dryRun(lines, patch.slice(0, -12), JSON.stringify(report))).status,
    'needs-review',
  );
  assert.equal((await dryRun(lines, '', JSON.stringify(report))).status, 'needs-review');
});

test('mocked publish workflow binds every disposition semantically to the checker receipt', async () => {
  const lines = ['A\tritmofit_dev_plan/tasks/RF-999.json', 'M\tritmofit_dev_plan/tasks.md'];
  const dispositions = [
    {
      finding: 'Finding for RF-999',
      handling: 'P1/P2 task filed in this PR',
      detail: 'Filed RF-999.',
    },
    { finding: 'Small note', handling: 'dropped', detail: 'Not reproducible.' },
  ];
  const report = JSON.stringify({
    approved: true,
    rf: 'RF-252',
    base: reviewed,
    head: published,
    additions: ['RF-999'],
    dispositions: dispositions.map(({ finding, handling, detail }) => ({
      detail,
      finding,
      handling,
    })),
    filesChanged: 2,
    nameStatus: lines.map((line) => `${line}\n`).join(''),
    ticketRecordDiff: '',
  });
  assert.equal((await dryRun(lines, '', report, {}, dispositions)).status, 'published');

  const mismatches = [
    dispositions.map((item, index) =>
      index ? item : { ...item, detail: 'Filed RF-998.' },
    ),
    dispositions.map((item, index) => (index ? item : { ...item, handling: 'dropped' })),
    [],
    dispositions.slice(0, 1),
    [...dispositions, dispositions[1]],
  ];
  for (const mismatch of mismatches) {
    assert.equal((await dryRun(lines, '', report, {}, mismatch)).status, 'needs-review');
  }
});

test('mocked publish rejects an invented filing despite an authentic approval for a reviewed finding', async () => {
  const reviewedFinding = {
    title: 'Reviewed finding title',
    location: 'scripts/example.mjs:1',
    detail: 'The reviewer found this.',
    significant: false,
    reason: 'Eligible under fix-or-drop.',
  };
  const approvedDisposition = {
    finding: reviewedFinding.title,
    handling: 'P1/P2 task filed in this PR',
    detail: 'Filed RF-999.',
  };
  const lines = ['A\tritmofit_dev_plan/tasks/RF-999.json', 'M\tritmofit_dev_plan/tasks.md'];
  const authenticReceipt = JSON.stringify({
    approved: true,
    rf: 'RF-252',
    base: reviewed,
    head: published,
    additions: ['RF-999'],
    dispositions: [approvedDisposition],
    filesChanged: 2,
    nameStatus: lines.map((line) => `${line}\n`).join(''),
    ticketRecordDiff: '',
  });
  const inventedDisposition = {
    ...approvedDisposition,
    finding: 'Invented publisher finding',
  };

  const result = await dryRun(
    lines,
    '',
    authenticReceipt,
    { reviewedFindings: [reviewedFinding] },
    [inventedDisposition],
  );
  assert.equal(result.status, 'needs-review');
});

test('mocked publish keeps a genuine earlier finding eligible after a same-title blocking fix', async () => {
  const earlierFinding = {
    title: 'Preserve the error context',
    location: 'scripts/example.mjs:20',
    detail: 'The first review found a follow-up worth filing.',
    significant: false,
    reason: 'It is a separate P2 follow-up.',
  };
  const blockingFinding = {
    title: earlierFinding.title,
    location: 'scripts/example.mjs:10',
    detail: 'The first review found a blocking defect.',
    significant: true,
    reason: 'The receipt can be bypassed.',
  };
  const disposition = {
    finding: earlierFinding.title,
    handling: 'P1/P2 task filed in this PR',
    detail: 'Filed RF-999.',
  };
  const lines = ['A\tritmofit_dev_plan/tasks/RF-999.json', 'M\tritmofit_dev_plan/tasks.md'];

  const result = await dryRun(lines, '', undefined, {
    fixed: '3333333333333333333333333333333333333333',
    reviewRounds: [[blockingFinding, earlierFinding], []],
  }, [disposition]);
  assert.equal(result.status, 'published');
});

test('mocked publish preserves distinct eligible findings that share a title', async () => {
  const sharedTitle = 'Preserve the error context';
  const findings = [
    {
      title: sharedTitle,
      location: 'scripts/first.mjs:10',
      detail: 'The first call site loses its context.',
      significant: false,
      reason: 'It warrants its own P2 follow-up.',
    },
    {
      title: sharedTitle,
      location: 'scripts/second.mjs:20',
      detail: 'The second call site loses different context.',
      significant: false,
      reason: 'It warrants a separate P2 follow-up.',
    },
  ];
  const dispositions = ['RF-999', 'RF-998'].map((id) => ({
    finding: sharedTitle,
    handling: 'P1/P2 task filed in this PR',
    detail: `Filed ${id}.`,
  }));
  const lines = [
    'A\tritmofit_dev_plan/tasks/RF-999.json',
    'A\tritmofit_dev_plan/tasks/RF-998.json',
    'M\tritmofit_dev_plan/tasks.md',
  ];

  assert.equal(
    (await dryRun(lines, '', undefined, { reviewedFindings: findings }, dispositions)).status,
    'published',
  );
  assert.equal(
    (await dryRun(lines, '', undefined, { reviewedFindings: findings.slice(0, 1) }, dispositions))
      .status,
    'needs-review',
  );
});

test('mocked publish deduplicates reordered copies of a finding across review rounds', async () => {
  const sharedFinding = {
    title: 'Preserve the error context',
    location: 'scripts/example.mjs:20',
    detail: 'The review found a follow-up worth filing.',
    significant: false,
    reason: 'It is a P2 follow-up.',
  };
  const reorderedFinding = {
    reason: sharedFinding.reason,
    significant: sharedFinding.significant,
    detail: sharedFinding.detail,
    location: sharedFinding.location,
    title: sharedFinding.title,
  };
  const blockingFinding = {
    title: 'Reject an invalid receipt',
    location: 'scripts/example.mjs:10',
    detail: 'The first review also found a blocking defect.',
    significant: true,
    reason: 'The receipt can be bypassed.',
  };
  const lines = [
    'A\tritmofit_dev_plan/tasks/RF-999.json',
    'M\tritmofit_dev_plan/tasks.md',
  ];
  const filing = {
    finding: sharedFinding.title,
    handling: 'P1/P2 task filed in this PR',
    detail: 'Filed RF-999.',
  };
  const stageHeads = {
    fixed: '3333333333333333333333333333333333333333',
    reviewRounds: [[blockingFinding, sharedFinding], [reorderedFinding]],
  };

  assert.equal((await dryRun(lines, '', undefined, stageHeads, [filing])).status, 'published');
  assert.equal(
    (await dryRun(lines, '', undefined, stageHeads, [filing, filing])).status,
    'needs-review',
  );
});

test('mocked publish workflow returns needs-review when publish gives no response', async () => {
  const result = await dryRun([], '', undefined, { publishNoResponse: true });
  assert.equal(result.status, 'needs-review');
  assert.equal(result.headSha, null);
  assert.equal(result.reviewedHeadSha, reviewed);
  assert.match(result.reason, /conductor must read the PR head/);
  assert.match(result.reason, /restart verify and review/);
});
