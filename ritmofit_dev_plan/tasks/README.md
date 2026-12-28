# Repository task system

<!-- Codex, 2026-10-27: Established repository-owned tasks and replaced tool snapshots. -->
<!-- Claude Code, 2026-11-24, RF-250: added `tasks eligible` and `tasks stats`. -->

The canonical actionable backlog is this directory's `RF-<number>.json` records. The
[board](../tasks.md) is generated from them. Every tool and human works from the same git records;
no external board, account, project store, plugin, database, or hosted service is required.

## Everyday use

From the repository root (Node 22; no additional dependencies):

```bash
pnpm tasks list                    # all tasks
pnpm tasks list blocked            # one status
pnpm tasks show RF-29               # full acceptance, blocker and evidence
pnpm tasks create "Describe an observable outcome"
pnpm tasks update RF-97 patch.json  # shallow JSON object; arrays replace whole arrays
pnpm tasks eligible                 # unblocked Backlog/Ready tasks with no owner-only check
pnpm tasks stats                    # records created and finished per ISO week, from git log
pnpm tasks:render                   # regenerate the Markdown board
pnpm tasks:check                    # validate records, evidence paths and board drift
pnpm tasks:test                     # isolated fixtures; never edits the real board
node scripts/task-claim.mjs         # open batches, and who holds each Ready / In progress task
```

`eligible` lists Backlog and Ready tasks of kind `task` whose `dependsOn` are all Done and whose
acceptance names no owner-only check (an owner check, a device or iPhone, real provider playback or
audio, production, TestFlight, or an account the owner is signed in to), sorted P0 to P3, then
untriaged, then by ID. It is the RF pipeline's starting filter, not an eligibility verdict: claims,
whether a plan is needed, contract changes and owner-gate on the predicted files
([`two-machine-rules.md`](../two-machine-rules.md) › 7.3) stay the conductor's checks. `stats`
reads one `git log -p` of the records in the current checkout: per ISO week (by Monday, from the
commit date), the records created (the file added) and finished (the first commit that gives a
record the status Done or Cancelled; imported records that arrived Done count in their import
week), then the current totals by status.

You can also edit a record directly in any editor. For a new task, refine the generated acceptance
and next action before starting it. `create` starts in Backlog; it does not authorize execution.
`update` rejects ID changes, validates the resulting graph, refuses stale reads, and uses an
exclusive lock for competing command updates to the same record. The record is authoritative;
rendering is explicit so a failed renderer never loses a task update. Commands never execute
evidence text, contact providers, stage, commit, push, merge, deploy, or change task status implicitly.

Task changes follow the normal branch and PR workflow, including docs-only updates. Approval for
implementation does not imply authorization to publish those changes.

## Record format

All fields below are required except `ownerCheck` and `imported`. Unknown fields fail validation.

| Field | Meaning |
| --- | --- |
| `schemaVersion` | `1` |
| `id` | Stable `RF-N`, matching the filename. Never reuse or renumber it. |
| `title` | One line describing the task's bounded outcome. |
| `kind` | `task`, `plan`, `investigation`, `verification`, `release`, `documentation`, `group` |
| `status` | Lifecycle state from the table below. |
| `priority` | `P0`–`P3` or `untriaged`; numbering and board order are not priority. |
| `parent` | Grouping only, or `null`. It does not grant execution authority or imply a dependency. |
| `dependsOn` | Prerequisite RF IDs. Ready, In progress, Review and Done require these tasks Done. |
| `acceptance` | Nonempty list of observable checks for this task's scope. |
| `nextAction` | Required on open tasks; `null` on Done/Cancelled. |
| `blocker` | Required only for Blocked; names the missing input, decision or external condition. |
| `evidence` | Entries with `kind`, `ref`, `summary`, `checkedOn`. See below. |
| `resolution` | Required for Done/Cancelled; `null` otherwise. Explains the actual result. |
| `followUps` | IDs retaining remaining work outside this task's bounded acceptance. |
| `ownerCheck` | Optional, open tasks only: one line of at most 240 characters naming the check or decision only the owner can make. The board lists these under "Waiting on the owner". Remove it once the result is recorded (`null` in an `update` patch removes it). `eligible` skips a task that has it. |
| `imported` | Original snapshot status and title; provenance, never current authority. |

Evidence kinds are `source`, `pr`, `test`, `observation`, `document`. A `ref` is an HTTPS link or an
existing repo-relative file, optionally with a fragment. Tool-local and absolute filesystem paths
are rejected. `checkedOn` is an absolute `YYYY-MM-DD`, or `null` for carried-forward evidence.
A dated entry must say exactly what was checked: a PR merge check proves the merge, not audible
playback, product acceptance, a deploy, or a production migration. A source claim stays **recorded**
until its claimed behavior is actually verified. Never date a copied claim as fresh verification.

## Lifecycle and completion

| State | Meaning / exit condition |
| --- | --- |
| Backlog | Captured; scope, priority or approval may still be missing. |
| Ready | The owner's queue. Scope and acceptance are clear and prerequisites Done; any agent may execute it. Who may set Ready is defined once in `AGENTS.md` › "Working Agreement". |
| In progress | A session is executing it, claimed by its open work PR or pre-approved batch queue. State the session/branch and restart action. |
| Blocked | Waiting for a device check, document, account, decision or other condition; state who/what unblocks it. |
| For review | A plan, change or bounded result awaits review. This is not approval. |
| Done | This task's acceptance is met, evidence and resolution are present, all children are closed, and prerequisites are Done. |
| Cancelled | Scope was rejected, superseded or duplicated; explain why and link the replacement where applicable. Cancellation does not satisfy a prerequisite. |

The validator checks structure and relationships; reviewers must assess the truth and adequacy of
acceptance and evidence. It cannot infer human approval or validate an audible result. A PR merge,
deployment, investigation, and product acceptance can each be separate tasks with different
completion bars. Never close a playback outcome just because a proposed fix shipped. If scoped
implementation is done while acceptance remains, name a verification follow-up and keep the
product acceptance task open. Reopen a task by clearing its resolution and supplying a next action.

**Status is not authorization.** Task records never replace Steven's permissions for commit, push,
PR, merge, release, deploy, send, delete, or production access. The standing grant in `AGENTS.md` ›
"Delegation And Merge Policy" is where commit, push and PR come from; merging also needs the owner's permission for that PR. Ready is the only status that
grants anything (execution of that scope); a delegate brief or a direct ask from the owner also
authorizes the scope it names, including a task created for it. A Ready status an agent set on its
own grants nothing. Record the boundary in the next action.

## Authority, sync and concurrent work

- Tasks own actionable scope, dependencies, acceptance, evidence and current next action.
- `DEVELOPMENT_PLAN.md` owns product direction and a compact current-focus/production statement;
  link task IDs instead of maintaining a second actionable backlog.
- Handoffs own session restart details and observations. Reference task IDs instead of copying
  their mutable statuses. Historical observations keep their dates and are not live authority.
- `HISTORY.md` owns deployment and shipped-event evidence. Plans and decisions keep the detailed
  rationale; tasks point to tracked plans instead of embedding divergent copies.
- [Start-session](../../agent-prompts/daily/start-session.md) reads relevant records in every mode,
  names their revision and compares upstream/in-flight changes. Orientation is read-only. A stale
  generated board can be bypassed using valid JSON records read-only; invalid records/paths block
  dependent work. Neither case makes an external view authoritative.
- After scope approval, select/create the task, confirm prerequisites, and record In progress with
  the session/branch and restart action, then render, validate and open a draft PR as the visible
  claim. Add its URL as `pr` evidence. New tasks start in Backlog; Ready follows the rule in
  `AGENTS.md` › "Working Agreement".
- [Close-session](../../agent-prompts/daily/close-session.md) reconciles acceptance and remaining work,
  finishes evidence/handoff/docs edits and authorized retirements, then renders and validates the
  final records before any publication. A later file edit repeats final validation. The final state
  (usually Done) lands in the work PR itself, so merging publishes it. CI's RF-trace step requires a
  product PR to change a record whose `pr` evidence cites it and whose status is final (Done, For
  review, Blocked or Cancelled); a draft stays red until then. Work spanning several PRs uses one
  child record per PR (`parent: RF-N`); each PR finalizes its child and the parent closes with the
  last one. Merging also needs the owner's permission for that PR and green final-head checks.
- Before retiring a document used as task evidence, preserve its evidence in a durable repo file
  or immutable commit link and update the reference without upgrading its verification status.
  Final validation must run after retirement, not just before it.
- External views may be generated from these records. They must not introduce their own
  authoritative states or require a snapshot to resume work. No two-way remote sync is included.

Each task has its own file, reducing conflicts between concurrent sessions. `create` allocates
above the largest known ID with a floor of RF-86, and exclusive creation prevents an overwrite in
one checkout. Across checkouts, allocate on current main before parallel work, or coordinate ID
ranges. If two unpublished branches choose the same new ID, resolve explicitly before merge and
update all references. Published IDs never change. Concurrent edits to the same task require
reconciliation; do not resolve by blindly taking one side. Board conflicts are resolved by
re-rendering only after the records are reconciled. CI rejects stale output.

### Checking a PR claim

This check covers individual work PRs. First check current `origin/main` for eligibility and both
repositories for open pre-approved batch queues (§7.3). A queue claims primary tickets and activated reserves (§7.9) for its named
conductor under §7, including before a PR exists. The check below grants no scope or merge permission.

1. Before selecting RF-N, run `node scripts/task-claim.mjs RF-N` from the repository's checkout.
   It reads all open PRs, including ready-for-review PRs, and the owner's open batch issues from
   GitHub's REST API with authenticated `gh`. It never decides which tasks a batch covers: while
   a batch issue is open, read the issue and its comments for a queue entry or an activated reserve
   (§7.9). Step 3 confirms a PR opened after that issue only with `--read-batch=<issue>`, which says
   you have read it and it gives the task to no one else.
   Each work branch's primary `<type>/rf-<n>-<slug>` identifies its task through promotion,
   evidence edits and final status. A different task's incidental record edit does not claim yours.
   For legacy branch names the helper conservatively treats a matching record diff as a potential
   claim. Reconcile it with the author before taking the task. A parked draft still holds its claim.
2. On an authorized, eligible and unclaimed task, publish only the task record and board on your
   own new branch and open its draft. Select a distinct slug if another builder published that
   branch first. Never overwrite another branch or adopt someone else's existing PR on a failed create.
3. After creating the draft and **before implementation**, rerun the check with the number GitHub
   returned: `node scripts/task-claim.mjs RF-N 839` (replace 839 with your PR). Recheck current
   main and batch reservations. Start work only if your own PR is visible and has the lowest
   number among open claims for that RF. GitHub assigns the number when the PR opens, so
   simultaneous builders use the same winner even when both preflights found nothing.
   A duplicate closes only its own empty claim PR, records the reason, and selects another task.
4. A closed or merged PR leaves the open inventory. Before reclaiming abandoned work, reconcile
   the latest main record and remaining claims. Never infer release from inactivity. Resume an
   existing open PR only under the normal ownership/handoff rules. To reclaim after closure,
   use a new draft and post-open check instead of reopening an old, lower-numbered claim.

If `gh` is unavailable, use the connected GitHub API to apply the same rule: enumerate **all**
open PRs and open batch issues for this repository, match the primary RF in the head branch name, inspect changed
records for legacy names, and compare PR numbers including your newly opened PR. An API failure,
partial page, or missing own PR means the check is inconclusive; retry before implementation.

## Migration and review, 2026-10-27

Baseline: `f35d5d5992035c3895b948b3dc90e96ea6eaffa1`. Imported all **84** unique records through
RF-86. RF-20 and RF-27 were absent; they remain reserved gaps, not invented or recycled tasks.
Each imported record links to its immutable original line and preserves the original status/title.
Existing Done claims are historical, not freshly certified. Untriaged priority is deliberate.

The adversarial review found these operational failures and dispositions:

| Finding | Correction / retained work |
| --- | --- |
| Canon said repo/main was authoritative but the snapshot named an external live board; start/close never read or updated it. | Repo JSON records are now canonical; session prompts and CI own the sync path. |
| RF-22 remained In progress though #592 merged; RF-24 remained For review though #594 merged; RF-86 described a handoff already merged as #639. | Closed their bounded implementation/documentation scopes using checked PR state. RF-88 retains open deploy guard tests. |
| RF-32 still waited for B though B and A shipped. | Replaced its next action with explicit B/A/C acceptance reconciliation. Do not infer full C completion from the builder-navigation fix. |
| RF-80's plan and root-cause document exist only in a project store. | Marked Blocked. Recover the actual documents into git; no invented replacement plan or implementation approval. |
| RF-11 was Done but deferred open-tab deployment proof. | Scoped RF-11 to implementation and created RF-87 for verification. No deployment authorized. |
| FairPlay investigations/fix deploys accumulated Done labels while the iPhone outcome failed. | RF-29 is explicitly Blocked with audible acceptance and the exact owner retry; investigation tasks retain RF-29 as follow-up without claiming proved root cause. |
| Open #596 and #625 had no RF entries; six P1 audit findings had no RF intake. | RF-88/89 track PR review. RF-90–93 capture four proposed packets covering six P1s; RF-94 retains the remaining audit intake. Fixes are not approved by intake. |
| Development Plan still awaited an iPhone check that the latest handoff said failed. | Current focus now points to the task outcome and dated handoff. |
| Parent links were a mix of indentation and caret text. | Explicit parent fields, graph checks and terminal-parent checks. No dependency inferred merely from numbering. |

RF-96 retains the outstanding legacy backlog/handoff reconciliation. RF-95 tracks this local implementation and its publication boundary. These are task-system
findings, not a new certification of application behavior. The engineering audit's reproductions
were read, not rerun. Old handoffs remain dated historical records; current tasks supersede their
mutable next-action statements. No handoff was silently rewritten or deleted.
