# Start a batch

<!-- Codex, 2026-12-14, RF-311. Shared conductor procedure for web and native. -->

> Run start-batch for both repos. Hybrid, 36 hours, hourly updates. Target four tickets
> per repo. Prioritize teaching reliability. Propose a pre-approved merge queue.

That example starts planning. Use the owner's actual settings. This is the shared procedure
for one or both repos. Run it **once per batch**, even if both entry points were invoked.
Each checkout's [AGENTS.md](../../AGENTS.md) governs its work. Read its RF pipeline and
[shared rules](../../ritmofit_dev_plan/two-machine-rules.md) before acting. For native work
also apply the [Neo checks](https://github.com/steven-crosby/ritmofit-ios/blob/main/agent-prompts/daily/start-batch.md#neo-checks).
Use fetched revisions for decisions. Resolve any material conflict before the affected step.

## 1. Orient and agree on scope

Run the local [start-session](start-session.md) in each participating repo, read-only.
Check both repos for active queues, claims, dependencies and parity obligations. Reconcile
branches, drafts, handoffs and prior results against current main. If this batch already
exists, go to [Resume](#resume) before creating anything.

Capture the owner's objective, repos, named conductor session and host, target size, reporting
interval and destination, duration and constraints. Ask one unresolved decision at a time
with a recommendation and trade-offs. Keep these choices independent.

| Choice | Options |
| --- | --- |
| Attendance | Attended throughout, unattended execution after confirmation, or hybrid with an explicit handoff and return point |
| Merge authority per repo | Stop at reviewed PRs, ask separately for each final head, or propose pre-approval under §7 |

Without confirmed merge authority, stop at reviewed PRs. Attendance, a Ready task, a timer
and a prior batch confer no merge permission. Keep production, signing and releases outside
the batch. Queue any release decisions for a separate attended session.

## 2. Prove the plan can run

- Verify access to the intended revisions, Git handoff, checks, storage, runtime and available
  agents. Qualify each build and verification environment under [Planning a batch](../rf-pipeline.md#planning-a-batch).
  Keep capacity for a fresh verifier and two independent reviewers. Use isolated branches and
  serialize overlapping files and shared resources. Name the handoff for each remote step.
- Before promising unattended operation, demonstrate a harmless scheduled wake, recovery of
  the correct session and a read-only progress check. For periodic reports, also verify delivery
  to the agreed destination when unattended. Reuse a verified schedule when suitable. Avoid duplicate timers.
  If a capability is missing, explain its effect and agree on a supported alternative before
  committing to the affected work. Never substitute a reminder for resumed execution.
- Challenge each candidate against actual code, tests, prior fixes, open work and owner-only
  checks. Separate observed failures from hypotheses. Use recent throughput and allow time
  for fixes and closeout. Propose fewer tickets if necessary. No filler.
- Present one ordered queue per repo. For each item give RF ID, outcome, evidence, dependencies,
  files, build and verification locations, tests, risk, estimate and eligibility. Identify
  shared files, deferred checks and excluded work. Confirm substantial plans before building.

Plan optional reserves separately under [shared §7.9](../../ritmofit_dev_plan/two-machine-rules.md#79-recovery-reserves-and-decision-windows).
Check owner-approved Ready, actual prerequisites, prior claims and available disk headroom.
Budget back from both publication cutoff and finish, including integration, likely corrections,
CI, independent verification, reviews and close-out. Keep primary work and recovery viable.
Reserve capacity is optional. Never activate solely to fill time.

## 3. Authorize before dispatch

Confirm the primary list, optional reserve IDs and activation conditions, tickets eligible
for bounded recovery, ordering constraints and owner availability. Ask one decision at a time.
Record the owner's actual words. An example, spare time or prior grant cannot enable recovery.
Use shared §7.9 for decisions and claims in every mode. No special merge authority follows.

**Reviewed PRs or individual approvals.** Confirm scope and Ready status. Open draft PRs as
claims before implementation. Leave unapproved heads open. Do not borrow §7's queue claim or merge grant.

**Pre-approved merges.** Apply §§7.1–7.3 in each merging repo. Check actual paths and gates.
Show the full issue text with verbatim owner scope, exceptions, conductor identity, local
and UTC times, final-hour cutoff and optional close-out PR. Obtain confirmation for each
issue, create it unchanged before the start and verify the live claims. If one repo cannot
start, respect dependencies and the agreed scope. Do not silently switch modes or conductors.

## 4. Run and report

**Delegate outcomes.** One builder owns writes per ticket at a time. Builders may change
technical approach, use internal milestones and seek read-only specialist help within the
approved plan. The conductor may transfer ownership after a confirmed handoff. Keep assessors
who contributed to the design out of independent verification and reviews. No extra PRs,
weaker criteria, architectural departures or new permissions. Preserve platform limits.

**Verify the instructor's outcome.** Add risk-based evidence to required checks. For visual
changes inspect affected sizes and states. For focus and accessibility inspect actual
interaction and applied semantics. For persistence, recovery or connected flows follow the
next meaningful instructor action. Compare intent, persisted IDs and order, visible state
and allowed next actions. Exercise relevant combinations such as replay then close and
reload, or remove then restore then edit. Check repeat actions for unintended writes.
A screenshot alone cannot establish speech or accessibility semantics. Name what remains
unverified. Investigate specific gaps without repeating valid checks or expanding scope.

**Handle exceptions immediately.** Apply §7.9 on handoffs and failures. If related defects
recur, examine common causes and invariants before spending another correction. Record rounds
and the frozen revision. Distinguish shared paths from behavioral dependencies. If a decision
can unlock material work, ask promptly with a recommendation, alternatives, impact of silence
and the latest useful reply time. Keep progressing elsewhere. Reporting is never a gate.

Start only within the agreed window. Confirm the schedule is active for unattended work and
that the same authorized conductor can resume. Summarize the latest actions in the agreed reporting channel.
Use RF records, issues, PR heads and handoffs as the durable source of truth.

Follow the [pipeline stages](../rf-pipeline.md#stages-per-ticket) and
[conductor checkpoints](../rf-pipeline.md#conductor-checkpoints). Advance on handoffs and CI.
Check for missed events between reports. Verify the exact revision and required evidence
before advancing. Seek a regression test that fails before a fix and passes afterward.
Keep review rounds distinct from CI retries. Apply §7.4–7.7 for pre-approved merges.

Report even an unchanged interval. Use one concise update across participating repos.

> Elapsed / remaining · by repo: queued, building, verifying, reviewing, correcting,
> merge-ready, merged, parked · evidence since last update · blockers and decisions ·
> filed / pending follow-ups · next work.

These are reporting labels. Keep RF statuses authoritative. Count a merge only after confirming
it on the intended base. Surface urgent risks immediately. Keep future work outside this queue.

### Advance work between reports

For attended, hybrid and unattended work, name who receives each handoff and how they learn
that a builder, verifier, reviewer or CI job finished. Test that path at setup and again when
attendance changes. Act on completion immediately within authority. Keep review capacity free
and advance independent work while a shared file, approval or machine blocks another ticket.

- **Separate checks from reports.** Prefer completion events. If events can be missed, reuse
  one quiet check of changed state. Five minutes is a starting interval while work is active.
  A fully attended conductor can watch directly. Keep owner updates on the agreed clock
  (hourly if requested), escalate urgent risks immediately and avoid duplicate timers or reports.
  Measure the first actual handoff delay. A configured interval alone proves no response time.
- **Recover before retrying.** After a stream disconnect or missed wake, check the original
  agent or job, its last result, remote SHA and current claim. Resume pending work once.
  Silence alone warrants neither a status ping nor duplicate dispatch.
- **Let builders hand off.** An authorized builder can push a completed pre-PR correction
  while a verifier reads an isolated, pinned older commit, subject to machine and branch
  rules. Keep the older result tied to its SHA. Consolidate findings by head and apply the
  full required gates to the new candidate. Preserve publication, post-PR push and merge rules.
- **Check integration early.** Compare with fetched main before verification and again before
  publication. For a generated board conflict, reconcile the RF records, run
  `node scripts/tasks.mjs render` and `node scripts/tasks.mjs check`, then compare the full
  diffs. Apply the governing review rules, including §7.4 for a changed diff. A regenerated
  board grants no automatic exemption.

At close, use existing timestamps to measure builder finish to verifier start, review completion
to publication, and green CI to approval and merge. Distinguish conductor delay from pending
checks, permission, resource contention and dependencies. Record missing timestamps as unknown.
Track correction rounds separately from CI retries. Compare observed waits after each change.

**December 15, 2026 field note.** During the first three hours of [web #926](https://github.com/steven-crosby/ritmofit-web/issues/926)
and [native #330](https://github.com/steven-crosby/ritmofit-ios/issues/330), web handoffs waited
42–55 minutes for verification. After CI passed, web #927 waited about 29 minutes for approval
and native #331 about 21 minutes for merge. These intervals overlap. The conductor switched
to five-minute checks with hourly reports. The four later product PRs took 1m10s to 4m28s from the
principal CI check to merge. See the [retrospective](../../ritmofit_dev_plan/2026-12-15-batch-retrospective.md).

## Resume

Reconcile the last report with live issues, claims, PR heads, running agents, checks, parity,
remaining time and any revocations. Skip duplicate actions and send one catch-up report after
a gap. A replacement session cannot inherit another session's batch permission. Obtain fresh
authorization before taking over. Never restart the clock. Apply hard stops even during recovery.

## Close

Before closing early, apply the §7.9 assessment, including useful time left for pending
decisions. Reconcile main RF records and the board with PRs, claims, issues and handoffs.
Within authority correct stale status and next actions using supported states. Preserve open
claims. If a record cannot safely change, identify the discrepancy and authoritative revision
in the handoff and require reconciliation before dispatch. For unfinished work preserve
portable, sanitized reproduction steps or fixtures, expected and observed results, revisions,
failed approaches, rounds left, dependencies, permissions and next action. Avoid secrets,
raw logs and temporary-only references. Scale detail to risk. Report reserve activations,
actual waits and unused opportunities with reasons. Mark unknown timings explicitly.

Finish early when the queue is exhausted. Reserve closeout time **inside** the window. For §7,
open no new PR in the final hour except an authorized close-out PR. Follow §7.8 in each repo.
Use local [close-session](close-session.md) for applicable records and handoffs within authority.
Report verified outcomes, parked work, remaining owner checks and [measures](../rf-pipeline.md#measures).
Retire the schedule once. On cancellation or expiry stop work, resolve outstanding approval
labels under §7.4 and report any unfinished closeout. Never extend a window to finish a task.
