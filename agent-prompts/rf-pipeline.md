# RF pipeline — one ticket, one builder, independent verify and review

<!-- Claude Code (Neo conductor), 2026-11-24, RF-248: written from the owner's decisions of
2026-11-24 (batch pre-approval, web work in cloud sessions, fix-or-drop findings, both repos). -->
<!-- Claude Code, 2026-11-24, RF-250: stage 1 starts from `pnpm tasks eligible`, Measures from
`pnpm tasks stats`; Claude Code's agents and rf-ticket workflow named under Roles. -->
<!-- Claude Code (Neo conductor), 2026-11-25, RF-253: "Planning a batch" records the method the
owner asked to keep after iOS batches #233 and #241. -->
<!-- Ritmo (Ritmo box), 2026-12-04, RF-262: production wrangler steps may run on the Neo or the
Ritmo box; generic cloud sessions stay barred from wrangler login, deploys and production data. -->

> **The default way to work an RF ticket in ritmofit-web.** A builder implements one task on its
> own branch; agents that did not build it then verify and review it before anyone asks the
> owner. The owner approves work once per batch (`ritmofit_dev_plan/two-machine-rules.md` › 7) or
> once per PR head, and the same head is never reviewed twice. `AGENTS.md` wins on any conflict. For one hand-off
> without the pipeline, use [`delegate-task.md`](delegate-task.md); for broad partitioned work
> across checkouts, [`orchestrate-parallel-round.md`](orchestrate-parallel-round.md).

## Roles

| Role                 | Who                                                                      | Does                                                                                                                        | Never                                                                     |
| -------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **Conductor**        | The Solo or Orchestrator session the owner works with, or a batch's named conductor | Proposes batches, dispatches builders, tracks each ticket's stage, runs the merge train, keeps the owner-check list | Writes product code; merges except with the owner's permission for that head, or as a batch's named conductor merging a queued PR under § 7.4 within the window |
| **Builder**          | One session per ticket, on its own branch and checkout                   | Implements the ticket, fixes findings, publishes the PR                                                                     | Merges; edits another ticket's branch; reviews its own work               |
| **Verifier**         | A fresh-context agent that did not build the change                      | Runs the gate, captures screenshots, checks each provable acceptance line                                                    | Edits product code; merges or applies labels                              |
| **Reviewers (two)**  | Fresh-context agents that did not build the change                       | Correctness review; acceptance audit                                                                                         | Edit anything; merge or apply labels; read the builder's notes or reasoning |
| **Triage**           | The conductor or an agent it starts                                      | Proposes the next batch and P3 cancellations, with evidence                                                                  | Sets Ready or cancels a task on its own                                   |

"Fresh context" means the agent starts from only the diff, the RF record and this repo's rules. It
never sees the builder's chat, plan or summary, so it cannot inherit the builder's assumptions.

In Claude Code these roles are the agents in `.claude/agents/` (`rf-builder`, `rf-verifier`,
`rf-reviewer`, `rf-acceptance-auditor`), and the saved workflow `.claude/workflows/rf-ticket.js`
runs stages 2–6 for one ticket; `CLAUDE.md` says how to run them. Other tools follow this file.

## Where work runs

- **Web tickets run in generic cloud sessions,** one per ticket, so each has its own container,
  browser and ports. Native builders and verifiers run on the Neo. Production wrangler steps run on the Neo or
  the Ritmo box (`two-machine-rules.md` › 1). Generic cloud sessions can run local Wrangler and
  local D1 for fixtures such as the e2e Worker. A generic cloud session never runs `wrangler login`,
  deploys, or touches remote D1, secrets or production data. The Ritmo box is a named machine, not
  a generic cloud session, so it may hold the owner's login and run those production steps after
  the owner's confirmation.
- **On the Neo instead,** for web work that needs a capability the cloud container lacks (a
  signed-in browser, real provider playback, the owner's device). Keep those tickets out of the
  pre-approved merge queue and serialize their browser work on the Neo.
- **Concurrency:** at most four web builders at once, and never two at once on tickets whose
  expected files overlap (`Dashboard.tsx` is the usual one): wait for merge or confirmed freeze and release under
  [shared §7.9](../ritmofit_dev_plan/two-machine-rules.md#79-recovery-reserves-and-decision-windows). Merges stay one at a time.

## Stages, per ticket

1. **Eligible.** The conductor starts from `pnpm tasks eligible`: Backlog and Ready tasks of kind
   `task` whose `dependsOn` are Done and whose acceptance names no owner-only check, highest
   priority first. That list is only a filter; claims, whether a plan is needed, contract changes
   and owner-gate (`two-machine-rules.md` › 7.3) stay the conductor's checks. The conductor
   confirms the task is Ready (or in the §7 pre-approved queue), its `dependsOn` are Done, and no open PR
   claims it. It lists the files the builder is expected to change and runs
   `printf '%s\n' <files> | node scripts/owner-gate.mjs`. A gated prediction is fine outside a
   batch; the PR then stops for the owner. When several builders may create RF records, the
   conductor reserves an ID range for each one first.
2. **Build.** The builder runs `daily/start-session.md` in **Builder** mode with the RF record as
   its brief, branches `<type>/rf-<n>-<slug>` from current `origin/main`, records In progress,
   and opens a draft claim for review-only and per-head work. Only a §7 pre-approved queue
   replaces this claim and delays opening the PR until stage 6. For draft claims confirm the
   [PR claim check](../ritmofit_dev_plan/tasks/README.md#checking-a-pr-claim) before implementation. It builds in small vertical slices with focused tests (`AGENTS.md` ›
   "Engineering Rules"), runs the tests it touched, sets the task's final state on the branch
   (`two-machine-rules.md` › 6) and pushes. It hands the conductor the head SHA.
3. **Verify.** The verifier checks out that exact head and runs the CI-equivalent gate in
   `AGENTS.md` › "Verification, PRs, And Commits", including `pnpm e2e`. For a UI change it also
   captures the changed surface at 1440 and 390 wide, with loading, empty, error and permission
   states where they apply. For each acceptance line it reports **proven** (test name or
   screenshot), **not provable here** (real playback, devices, production: an owner check), or
   **failing**. Its verdict names the head SHA.
4. **Review.** On the same head, two reviewers read `git diff origin/main...HEAD`:
   - **Correctness:** the tool's code review at high recall (`/code-review high` in Claude Code),
     reporting findings with the significance test in `AGENTS.md` › "Delegation And Merge Policy".
   - **Acceptance audit:** maps every acceptance line to the diff and the verifier's evidence;
     flags a line the change does not meet, scope beyond the ticket, a contract or design
     implication the PR does not call out, and any music-constraint or authz risk.
5. **Fix.** A significant finding, a failing gate or a failing acceptance line goes back to the
   builder. After the fix, stages 3 and 4 run again on the whole new diff. After **two** standard
   corrections, pause. Apply §7.9 before publishing a parked draft. Only explicitly enabled
   batch tickets can use one recovery effort of up to two more rounds. Without eligibility
   or on exhaustion, the ticket **parks**: the record goes to For review with the open findings
   as its next action. Keep the draft open. For a §7 item open a draft for individual review
   only if the window still permits a new PR. Otherwise leave the branch pushed. Notify the owner.
6. **Publish.** The builder fills `.github/pull_request_template.md` plus a **Pipeline** section:
   the verifier's verdict, each reviewer's summary, the head SHA they all checked, how each
   finding was handled, and the owner checks left. It cites the PR as the record's `pr` evidence
   and marks the PR ready for review.
7. **Merge.** The conductor runs the merge train, one PR at a time. For §7 pre-approved
   items use the merge bar in §7.4. Stop at reviewed PRs for review-only work. For individual
   merges follow `AGENTS.md` › "Delegation And Merge Policy". Stage 4 supplies the final review.

## Findings: fix or drop

Reviews no longer grow the backlog by default. For each finding:

- **Significant** (`AGENTS.md` definition): fixed before the PR is ready, or the ticket parks.
- **Small and inside the ticket** (its files and its scope, roughly 20 changed lines or fewer):
  fixed in the same PR.
- **Worth its own task at P1 or P2:** the builder files it as a Backlog RF task in the same PR
  (with an ID the conductor reserved) and cites it in the Pipeline section. A push that only adds
  such records keeps the review (`AGENTS.md` › "Delegation And Merge Policy").
- **Anything else:** listed in the PR's Pipeline section as a polish note, or dropped there with a
  one-line reason. The conductor copies the batch's polish notes into this repo's rolling polish
  record ([RF-249](../ritmofit_dev_plan/tasks/RF-249.json)) at close-out, so parallel builders
  never edit it. Reviews never file a new P3 record.

The polish record is an ordinary Backlog task; triage proposes it for a batch once its lines are
worth a PR, and the next polish record starts when it closes.

## Batches — the owner's loop

Begin with [start-batch](daily/start-batch.md). The loop below describes pre-approved merges.
Review-only and per-head queues follow the ordinary claim and merge rules in stages 1–7.

1. **Triage,** weekly or when Ready runs dry. The conductor proposes up to 20 tasks that pass
   `two-machine-rules.md` › 7.3, each with its expected files and the owner-gate result, plus the
   P3 tasks it would cancel, each with evidence (superseded by a named PR, a duplicate of a named
   RF, paused by a decision, or a premise the current code contradicts).
2. **Owner approves** in a live session: the tasks named go to Ready, the cancellations are made
   with the owner's words in each record's evidence, and the pre-approval issue is created
   (`two-machine-rules.md` › 7.1–7.2).
3. **Dispatch:** the conductor starts eligible primary or activated work in priority order, allowing §7.9 resequencing, within the
   concurrency above, and starts each ticket's verifier and reviewers as its builder hands over.
4. **Merge train** under 7.4, then **close-out** under 7.8.

## Conductor checkpoints

<!-- Codex, 2026-12-14, RF-311: owner-requested guidance for both batch modes. -->

For attended and unattended batches, **advance work on handoffs and CI results**. A scheduled
update is a chance to catch missed events. Nobody waits for it to start an authorized next step.
Agree on the reporting interval with the owner before dispatch. Use the same approach for a
review-only queue, stopping at the agreed review boundary. A schedule grants no permissions.

1. **Keep work moving.** Check actual agent capacity and file ownership before dispatch. Leave
   room for verification and both independent reviews. When slots are scarce, finish work already
   handed over before opening more lanes. Keep fresh reviewers isolated from builder reasoning.
   Let builders choose implementation details within the approved plan.
2. **Check what changed.** Use existing branch, PR, CI and agent evidence since the last check.
   For completed work, match the handoff to the commit, scope, acceptance evidence, verifier,
   reviewer findings and checks due at that stage. Resolve gaps or conflicting evidence with a
   focused inspection. Reuse valid results under stages 3–7 and §7.4. A checkpoint adds no extra
   review, build or sign-off. Keep every required check and repeat it when the rules require it.
3. **Intervene on evidence.** Silence or a long build alone says little. Check job state, resource
   waits and ownership before contacting an agent. Ask one targeted question if needed. Never
   duplicate a live assignment. Consolidate required fixes for the builder by head. Track review
   rounds and CI attempts separately. Escalate urgent risks and owner decisions promptly. Isolate
   blocked work and continue independent tasks wherever the applicable stop rules allow.
4. **Triage findings once.** Apply “Findings: fix or drop” above. Check both boards, open work and
   earlier decisions before reserving a follow-up ID. A distinct P1/P2 needs evidence, impact and
   a testable outcome. Have the builder file it in Backlog before publication. If discovered too
   late for an allowed push, record it as pending for authorized close-out or handoff. Keep minor
   notes for the rolling record or drop with a reason. Never add work to the approved queue.
5. **Report and resume.** At each agreed interval, even if unchanged, report time remaining where
   applicable, progress by repo, verified outcomes, blockers, filed versus pending follow-ups and
   next actions. Use existing records to resume after a gap. Reconcile live claims, heads, jobs,
   prior actions and authority before dispatching or merging. Send one catch-up update. For
   pre-approved batches, preserve the original window, revocations, last-hour PR cutoff and
   hard stops (§7). Plan close-out inside the window. Report unfinished work and retire any
   scheduled check at completion, cancellation or expiry.

## Planning a batch

The method that ran iOS batches #233 and #241. The conductor follows it before it asks the owner to
approve a batch issue. Use the same per-ticket execution assignments when the batch ends at reviewed
PRs with individual merge approval.

1. **Find candidates, then check each one where its code actually lives.**
   - Start from `pnpm tasks eligible` (iOS: `node scripts/tasks.mjs list` plus the gated-area
     grep). Then run § 7.3 against the files
     each acceptance line will really touch: grep for the types and functions the line names, and
     check their folders, not only the folders the record mentions.
   - A gated area makes a task ineligible for pre-approved merging, unless § 7.3 allows an owner
     exception for that area (never agent rules, CI or auth) and the owner names it. (#241 dropped
     RF-1122 after planning: its outbox code is in iOS `Core/Cache`, and one line was an undecided
     product choice.)
   - An acceptance line that says "decide" needs the owner's answer before implementation. Keep
     tickets with owner-only acceptance on the owner-check list. In a review-only plan, list any
     owner-authorized preparation separately from the ticket queue and name the check still open.
   - **Designate where each RF ticket runs.** Give each queue entry a **Build** location, a
     **Verify** location, and the acceptance evidence those stages must produce. Name the specific
     cloud environment or the MacBook Neo for each stage. Put the assignment in the
     review-only plan or pre-approval issue. For split work, name the Git branch handoff and the
     checks the next stage will run on its exact commit. The initial pre-approved verification
     runs on the pushed branch before the PR opens (§ 7.4). Review-only work can use its draft PR.
   - **Qualify the named cloud environment.** Check access to the intended checkout, the
     repository's toolchain and dependencies, available browser and local fixtures when needed,
     and a working Git handoff to the PR. Designate the ticket Cloud for both stages when its
     required checks and evidence can be produced there. If the Cloud builder can produce the
     change and the verifier needs a signed-in browser or another capability on the Neo, list the
     work as split and budget time for the Neo check.
   - **Reserve Neo time for local requirements.** Assign Xcode, simulator and Mac app verification
     to the Neo and budget its single native build and CI slot. Apply § 7.3 to each ticket in a
     pre-approved merge queue.
2. **Hold a plan sitting for features.**
   - A feature needs a confirmed plan (`AGENTS.md`); a plan confirmed in the owner's own words
     quoted in the issue meets § 7.3. One read-only planning agent per feature
     returns, in 25 lines or fewer:
     - the outcome;
     - the states (loading, empty, error, offline, not connected), on each platform;
     - the exact files;
     - what it reuses;
     - the tests;
     - the risks;
     - each owner decision, with a recommended answer;
     - an eligibility verdict;
     - a size.
   - The owner confirms each plan, one decision at a time (§ 7.2), in one sitting. The issue quotes the owner's answers, each with
     the question and option text, and summarises each plan.
   - The builder builds exactly that plan. Every detail it adds must appear in the text the owner
     saw, or a reviewer treats it as a departure, which blocks the merge. (In #241, RF-1182's viewer
     copy was "in neither the plan nor the web" and cost a fix round.)
3. **Size the queue to the window, from measured throughput.**
   - Use the "Measures" from recent close-outs, not guesses. In batch #233 an iOS ticket took
     2–4 h from build start to merge, one builder at a time on the Neo, and merges came about 1.8 h
     apart. Each fix round added about 1–1.5 h.
   - Plan about six tickets per 24 h on the Neo; that is deliberately conservative. Web tickets in cloud sessions run up to four at once.
   - Unused window is not filler. To add work mid-window, the conductor proposes a second issue,
     because issues are never edited.
4. **Order by priority, then by shared files.**
   - Serialize shared edits. A frozen predecessor can release files under §7.9. Keep real dependencies blocked.
   - The conductor may build a later ticket first when the next one overlaps a ticket that hasn't
     merged yet. The issue's order is priority, not a schedule.
5. **For pre-approved merges, create the issue.**
   - Set its start a few minutes after the moment it is created, so the issue exists before its
     window opens.
   - List "close-out PR, if needed" as the last queue item, in words the owner approves.
   - When the owner decides something mid-batch in the session (a superseded line, a pause, a
     resume), record their words as a comment on the issue at once, and cite that comment in the RF
     record. A record must never cite owner words that exist only in a chat. A comment may narrow,
     pause or resume the batch; it never adds an item or widens a scope.
6. **Run it.**
   - One builder or verifier uses the build machine at a time. Before every build, a wait loop
     blocks until CI is idle and no other build runs; a single check is not enough (it let builds
     overlap in #233).
   - A fixer never edits a worktree while a verifier uses it.
   - Update a branch from `main` by merging, never by force-pushing. Then prove the PR's own diff
     is unchanged, file by file, with `git patch-id --verbatim`.
   - Each agent writes only under its own scratch folder.
7. **For pre-approved merges, close out** under § 7.8, with the measures below. Copy the PRs' polish notes into the polish
   record and close the issue. In the close-out comment, list the release status and the open owner
   checks for the next close-session.

## Owner checks

A task whose acceptance needs the owner (a device, real provider playback, production, an account
only the owner holds) is never batched. Its next action holds the exact steps. At each close-out,
and whenever the owner asks, the conductor lists every open owner check in both repos as one list:
task, what to do, where, and what result counts, so the owner can clear them in one sitting.

## Outcome and restart evidence

For batches, use the risk and evidence checks in [start-batch](daily/start-batch.md#4-run-and-report)
within stages 2–4. Use one accountable builder at a time. An agent who designed or built the
solution cannot verify or review it. Use individual stages for §7 and whenever a fixed workflow
could miss a cutoff, bypass the §7.9 assessment or lose a prior round count.

## Measures

Each batch close-out reports: tasks done and created in the window (`pnpm tasks stats` counts RF
records created and finished per ISO week from git history, with current totals by status),
product PRs vs records-only PRs merged, how long each ticket took from Ready to merged, tickets
parked and why, and any revert. Use available timestamps and review records to identify first-pass outcomes, correction rounds,
defects caught, waiting for agents, CI or conductor action, missed reports and avoidable interruptions.
Compare planned and merged work, explain delays and propose improvements. Mark unknowns explicitly.
Do not set ticket quotas or interrupt agents to collect metrics.
