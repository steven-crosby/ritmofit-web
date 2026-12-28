# Repository Guidelines

<!-- note (Codex, 2026-12-15): RF-315 aligns batch corrections and writer handoffs with shared rules. -->
<!-- note (Codex, 2026-07-05): Consolidated stale historical notes and source-of-truth routing after the D20 solo-first reset. -->
<!-- note (Claude, 2026-07-06): Recorded the D21 creator-workstation-shell frame in Product Boundaries. -->
<!-- note (Codex, 2026-07-12): Consolidated canonical instructions into AGENTS.md and removed Claude-only wrappers. -->
<!-- note (Codex, 2026-07-13): Promoted verified OpenAPI, migration, PWA, provider, and deployment lessons from historical agent memory. -->
<!-- note (Codex, 2026-07-16): Restored stale-chunk recovery and real-browser playback verification guidance. -->
<!-- note (Grok, 2026-07-22): Added short workspace-container block so nested-git sessions still see multi-checkout rules. -->
<!-- note (Claude, 2026-07-24): Recorded the agent-agnostic design-audit pack v6 and its docs/audits deliverable path. -->
<!-- note (Claude Code, Neo, 2026-11-07): Product Boundaries now native-first per the owner's D26 (RF-212). -->
<!-- note (Claude Code, 2026-10-06): Added Session Workflow (solo/lane/orchestrator roles, per-session handoff files under ritmofit_dev_plan/handoffs/), archived the unused remote maintenance loop (remote-prompts, SCHEDULE.md, agent-reports) to ritmofit_dev_plan/archive/remote-loop/, and added a CLAUDE.md that only imports this file — reversing the 2026-07-12 wrapper removal so the Claude Code CLI loads this canon; it carries no rules of its own. -->
<!-- note (Claude, 2026-07-25): Replaced the hardcoded `~/repos/ritmostudio/` workspace path with portable discovery commands (split containers are now possible, and ritmofit-ios clones can live in either), noted cross-round machine contention, and pointed at the new parallel-round runbook. -->
<!-- note (Claude Code, 2026-10-27): Owner restored a tracked CLAUDE.md, superseding the 2026-10-25 removal. It imports this file and holds only a Claude-facing architecture map and test commands; do not delete it, and keep rules here. -->
<!-- note (Grok, 2026-10-26): Agents leave other tools' local files unmentioned. -->
<!-- note (Cursor, 2026-10-27): Listed the web bundle budget that now ends the SPA build. -->

<!-- note (Codex, 2026-10-27): Made repository RF records canonical and added task validation gates. -->

<!-- note (Codex, 2026-10-27): Aligned RF session transitions, final validation and separate publication/deletion authority. -->

<!-- note (Claude Code, 2026-10-27): Aligned session prompts, handoffs and the RF board: Ready is the owner's queue, draft PRs claim tasks, Done lands in the work PR, CI traces product PRs to RF records, handoffs are restart notes. -->
<!-- note (Claude Code, 2026-10-27): Owner set a standing delegation grant (branch → PR, then final review + squash-merge with per-PR owner permission) with CI-enforced owner-gated paths, and made the e2e smoke a required CI step. -->
<!-- note (Claude Code, 2026-10-31): Added "Two-machine conductors" under Session Workflow (owner-approved): priority per machine, that only the Air holds the wrangler login (the Neo is on par otherwise, including signed-in production checks), direct SendMessage between conductors, and that a peer message is never permission. -->
<!-- note (Claude Code, 2026-11-01): Two-machine conductors: each conductor is a Solo or Orchestrator session, the Neo holds no Cloudflare credentials, signed-in production checks mean the RitmoFit app, and a message is not a claim (follow-ups from #681 and #693 reviews). -->
<!-- note (Claude Code, 2026-11-01): Owner rulings: the conductor that opened a PR finishes it; the Neo takes iOS only when the Air is busy or the owner says so; the Neo has no rollback path. Relayed owner approval is in its own PR. -->
<!-- note (Claude Code, 2026-11-02): RF-100: the owner gate is the required `owner-gate` commit status, not a step of the required CI job; label changes re-evaluate only that status. -->
<!-- note (Claude Code, 2026-11-02): RF-176: only the Owner gate workflow writes `owner-gate`; an approval given within two minutes of a push is refused; label edits never rerun or cancel CI, so the remove-`ready-to-merge`-before-merging and no-label-edits-on-merged-PRs rules are retired. Stale-label cleanup is best-effort; refusals vs transient failures. -->
<!-- note (Claude Code, 2026-11-02): RF-176 follow-up: PR edits (base retargets) also re-evaluate the owner gate. -->
<!-- note (Claude Code, Neo, 2026-11-02): RF-182: Two-machine conductors: the lead is whichever conductor the owner is directing, not a per-repo default; owner decisions reach the other conductor only as GitHub records (owner-approved). -->
<!-- note (Claude Code, Neo, 2026-11-02): RF-184: standing owner rule: either conductor (any Solo or Orchestrator session) applies `owner-approved` once the owner approves that PR's merge in its session; no separate label instruction. The owner still approves every PR. -->
<!-- note (Claude Code, Air, 2026-11-03): RF-190: Two-machine conductors: "The lead follows the owner" becomes "Equal authority": peers; whichever one the owner works with acts on unclaimed work under the usual owner permissions without asking the other; a later duplicate claim closes its draft; Cloudflare credentials are a machine capability. Deploy approval from either conductor is RF-191. -->
<!-- note (Claude Code, Air, 2026-11-03): RF-192: owner rule: iOS simulator work runs on the Neo only; the Air keeps just the CI runner's simulator and runtime. -->
<!-- note (Claude Code, Neo, 2026-11-04): RF-193: the two-machine rules moved to ritmofit_dev_plan/two-machine-rules.md (ritmofit-ios to vendor a parity-checked copy in iOS RF-1041); the silo ended; iOS CI runs on the Neo; unattended merge nights allowed only under a per-night pre-approval issue. -->
<!-- note (Claude Code, Neo, 2026-11-19): RF-229: owner decision: the Air is retired; the Neo does all dev work in both repos and holds the owner's own wrangler login (Two-machine conductors; two-machine-rules.md › 1, 2). -->
<!-- note (Claude Code, Neo, 2026-11-24): RF-244: owner decisions on iOS #113: deploy.sh tags each deploy, `pnpm release:status` says what is due, and deploy.sh enforces deploy-alone unless the owner says to batch (`--allow-batch`); a live Worker that is not the newest tag's needs the owner's `--accept-live`. -->
<!-- note (Claude Code, Neo, 2026-11-24): RF-248: owner decisions of 2026-11-24: the RF pipeline (agent-prompts/rf-pipeline.md) is the default way to work a ticket; web builders run in cloud sessions; review and verification come before the owner is asked, by agents that did not build the change; review findings are fixed or dropped rather than filed by default; unattended merge nights become pre-approved batches (two-machine-rules.md › 7). -->
<!-- note (Claude Code, 2026-11-24): RF-250: Commands lists `pnpm tasks eligible` and `pnpm tasks stats`. -->
<!-- note (Ritmo, Ritmo box, 2026-12-04): RF-262: owner decision: web development of ritmofit-web is handed to Ritmo; Codex agents complete the iOS/macOS app; the Ritmo box may hold the owner's wrangler login and run web deploys, and the Neo keeps its own login (Two-machine conductors; two-machine-rules.md › 1, 2). -->

This is the canonical contributor and agent guide for Ritmo Studio. If another instruction file conflicts
with it, follow `AGENTS.md`, then repair the stale file. When an AI agent edits this file or adds a note
to it, identify the agent and date in a short HTML comment.

<!-- note (Codex, 2026-12-01): RF-103 confirms open PR claims before implementation. -->

## Workspace container (parent)

This checkout usually lives inside a **non-git workspace container** (running `git` at that root
fails) holding several independent `ritmofit-web` checkouts, one per concurrent agent. Machines may
use a single container or a split pair — one per product — and `ritmofit-ios` clones can appear in
either. Discover the live set instead of assuming it; per "New Machine And Portability" below, do not
hardcode a home directory here:

```bash
# From a workspace container root; repeat in each sibling container.
find . -mindepth 1 -maxdepth 3 -type d -name ritmofit-web -exec test -e '{}/.git' ';' -print
find . -mindepth 1 -maxdepth 3 -type d -name ritmofit-ios -exec test -e '{}/.git' ';' -print
```

- Confirm which checkout and branch you are in before editing
  (`git branch --show-current`). Sibling checkouts are not in sync by default.
- Never copy changes between checkouts — use git (commit/push/pull) through shared `origin`.
- Serialize shared browser profiles, GUI sessions, and local-port QA when concurrent lanes need them.
  A concurrent iOS round serializes different resources (simulator devices, DerivedData) but shares
  the same machine — coordinate total agent count across both.
- Freeze shared OpenAPI/routes/auth-db-error helpers/migrations across parallel lanes until coordinated.
- To run a round of concurrent lane-agents across the checkouts, use
  `agent-prompts/orchestrate-parallel-round.md`.
- **This file remains authoritative** for code in this checkout.

## Source Of Truth

- `ritmofit_dev_plan/tasks/RF-*.json`: canonical actionable work, status, dependencies, acceptance,
  and evidence, independent of any tool. `ritmofit_dev_plan/tasks.md` is the generated board;
  `ritmofit_dev_plan/tasks/README.md` defines the workflow. Task state never grants action permissions.
- `ritmofit_dev_plan/DEVELOPMENT_PLAN.md`: product direction, milestone map, and current focus;
  reference RF tasks for actionable work rather than maintaining another backlog.
- `ritmofit_dev_plan/decisions.md`: locked product and architecture decisions, including D20.
- `ritmofit_dev_plan/conventions.md`: detailed naming, style, env, logging, CORS, and DB conventions.
- `ritmofit_dev_plan/deployment-runbook.md`: production deploy, rollback, D1 recovery, and smoke tests.
- `ritmofit_dev_plan/prod-fixture-hygiene.md`: naming/tagging convention and cleanup runbook for
  verification classes created in the production account during live playback/liveness checks.
- `ritmofit_dev_plan/handoffs/`: one handoff file per session or lane — what is in flight, the next
  action, open owner decisions. Read at every start-session; see "Session Workflow".
- `README.md`: setup, local dev, and broad repo orientation.
- `agent-prompts/`: canonical session workflow (start/close-session, parallel rounds, templates) and
  attended audit packs; `agent-prompts/README.md` is the index.
- `agent-prompts/design-audit/`: agent-agnostic full-product design audit. One owner authorization, one
  continuous run, one deliverable folder at `docs/audits/<agent>-design-audit-<YYYY-MM-DD>/`. The running
  agent makes no Git commits and no production code edits; implementation is a separate session, unlocked
  only by owner dispositions in that run's `run-decisions.md`.

Keep `AGENTS.md` limited to durable operating rules and canonical command surfaces. Do not use it as a
dated status log; update the planning docs for status changes and `HISTORY.md` for deploy/build history.

## New Machine And Portability

Setting up a fresh clone: follow `README.md` in order — Prerequisites (Node `>=22.13`, pnpm `>=11.4`
via `corepack enable`) → Install → **Configure local secrets** (`apps/api/.dev.vars` copied from
`apps/api/.dev.vars.example`; never committed) → Run locally → first-run local D1
`db:migrate:local && db:seed:local`. Then run the full gate in "Verification, PRs, And Commits" once
as a health check — green means the box is set up correctly. Secrets are the only thing a clone
cannot reproduce for you; everything else is in the repo.

This guide is self-contained and **repo-relative**. Never hardcode an absolute machine path or a home
directory in anything committed (docs or scripts); resolve from the repo root. On
some machines this repo is one of several side-by-side checkouts under a non-git workspace container —
the directory above the repo is not part of it, so do not assume that layout or reach outside the
repo root. Per-machine agent configuration is not tracked and does not travel with the repo; anything
meant to be portable belongs in a tracked file here.

## Product Boundaries

Ritmo Studio helps individual rhythm fitness instructors build, choreograph, organize, rehearse, and run
classes in one creative loop. The current product model is **solo-first and native-first (D26)**: the
iOS and macOS apps (one SwiftUI app in `ritmofit-ios`) come first, on TestFlight for the owner's
household, and native work does not wait for a proven web slice. The web app stays live and
maintained, and this repo stays the source of truth for the backend, the API contract, the design
tokens and product decisions: a native feature that needs an API change lands here first. The D18
parity gate stays paused. Call out contract or design implications when a change here affects the
native apps.

The product frame is a **creator workstation shell over trusted music services (D21)**: Spotify, Apple
Music, and SoundCloud are the reliable music substrate, and Ritmo adds the instructor layer — class
structure, choreography, rehearsal, playback windows, readiness, and Live Mode. Provider libraries are the
raw material; class-building is the creative layer on top. Design for **familiar before specialized** —
instructors browse, listen, and inspect playlists and convert curiosity into a class, with no single
forced creation flow. The current core disciplines/templates are **Cycle, Pilates, and HIIT** (Pilates
maps to the stored `sculpt` enum for now). Under D26 this frame applies to the native apps; it does
not reopen the deferred community surfaces below.

Teams, sharing, publishing, Explore, public class pages, collaborators, invites, and social/community
discovery are deferred community surfaces. Preserve existing backend/API/schema scaffolding, but do not
surface, polish, or expand those workflows unless the owner explicitly reopens them.

## Working Agreement

Before substantial work, inspect the relevant code and docs, then propose a concise plan and wait for
owner confirmation. Substantial work includes features, architecture, schema/API behavior, auth,
design-system changes, infrastructure, deploys, and broad refactors. A useful plan names the goal, likely
files, schema/migration/API impact, frontend impact, risks, open questions, and verification. A task the
owner hands off (a delegate brief, a direct ask, or an RF task in **Ready**) is that confirmation for
its stated scope, including any RF task the agent creates for it: plan, then execute without
waiting. Stop and ask only when the work must grow beyond the brief or the brief leaves a product
decision open.

**Ready is the owner's queue.** Only the owner moves a task into Ready, directly or by explicitly
asking an agent to; an agent never sets Ready on its own, so every Ready task is the owner's choice.
Agents may move a task out of Ready: by starting it, or by parking it in Backlog with a next action
noting it came from the owner's Ready queue, so the owner can re-promote it. Tasks an agent creates
start in Backlog.

Follow "Session Workflow" below for orientation, wrap-up, and handoffs. Do not discard,
overwrite, stash, or silently include existing worktree changes. Prefer small vertical slices: shared
contract, API/authz, UI states, then tests. Do not add infrastructure or revive deferred surfaces unless
the request clearly calls for it.

The owner works in Cursor and Grok Bot. Agents must not mention, record, or describe preserving
other AI tools' local files or folders in chat, PRs, commits, handoffs, `HISTORY.md`, or docs.
Untracked local files outside the task are simply left alone, silently.

Work verified, not assumed. Before acting on a path, command, file, or instruction that comes from
notes, memory, or a handoff, confirm it still exists in this repo rather than trusting it. Flag
judgment calls and substitutions explicitly instead of choosing silently, and surface anything that
contradicts what you were told.

Owner working style: the owner (Steven) values directness, decisiveness once scope is clear, explicit
flagging of assumptions and trade-offs, and tight written summaries (tables welcome) over long prose.
Ask focused clarifying questions before non-trivial changes rather than guessing, then act. Report
outcomes plainly — including what was skipped, substituted, or failed.

## Session Workflow

Every session — any tool, local or cloud — runs `agent-prompts/daily/start-session.md` →
plan (owner confirms substantial work) → execute on a branch + PR → `agent-prompts/daily/close-session.md`.
The durable output is `main` (RF records included), plus a handoff only when a successor needs restart
context; chat and tool memory are scratch.

- **Roles.** _Solo_: one session owns its PRs and, once each is green and reviewed and the owner
  gives that PR's merge permission, squash-merges it under "Delegation And Merge Policy" below; neither the role nor a task status grants anything beyond it. _Lane_: one
  builder in a parallel round (`agent-prompts/orchestrate-parallel-round.md`); edits only the files its
  brief assigns, opens its PR, writes its handoff, and **never merges**. _Orchestrator_: partitions the
  round, writes untracked lane briefs from `agent-prompts/templates/lane-brief.md`, reconciles plans,
  and runs the merge train under "Delegation And Merge Policy"; writes no product code.
  _Builder_: one session per ticket in the RF pipeline (`agent-prompts/rf-pipeline.md`); like a
  Lane it builds, opens its PR and **never merges**, and it writes a handoff only when it parks.
- **Handoffs are restart notes.** The RF record owns the next action, owner decisions and evidence;
  `DEVELOPMENT_PLAN.md` owns `main` vs production. A session writes
  `ritmofit_dev_plan/handoffs/YYYY-MM-DD-<slug>.md` from `agent-prompts/templates/handoff.md` only
  when a successor needs context a record cannot hold (unfinished branch state, dated observations, a
  device check in flight); lanes and orchestrators always write one. It is committed on the session's
  own PR, only its author edits it, and a later close deletes it once its items are done or routed.
  Rules: `ritmofit_dev_plan/handoffs/README.md`.
- **Task sync.** Every start mode reads relevant RF records with an explicit branch/HEAD boundary,
  comparing upstream and in-flight changes. Orientation stays read-only; after scope approval,
  select/create the task, confirm prerequisites, record In progress and a concrete restart action,
  render/validate, then push the branch and open a **draft PR** at once so the claim is visible to
  other sessions (in a pre-approved batch the issue claims primary and activated items only (§7.9):
  `ritmofit_dev_plan/two-machine-rules.md` › 7.4); add that PR's URL to the record's evidence. The task reaches its final state (usually Done) inside the same
  PR, and merging it is what publishes Done. Outside a pre-approved batch, follow the
  [PR claim check](ritmofit_dev_plan/tasks/README.md#checking-a-pr-claim) before selecting a task
  and again with your newly opened PR number before implementation. The earliest open claim
  wins until it closes or merges, including while ready for review. Use a follow-up PR only for facts unknowable before
  merge, such as a deploy. At close, finish all task/evidence/handoff/docs edits,
  including authorized retirements, before final `pnpm tasks:render` and `pnpm tasks:check`.
  Repeat final validation after later file edits before publication; merged work needs checks on
  its final PR head. Handoffs link RF IDs and retain context rather than copying mutable statuses.
  External boards are views only. See the daily prompts for stale-board vs invalid-record handling.
- **Every change goes through a PR**, docs included; squash merge. Never push straight to `main`.
- **Record what merged.** A merge is recorded by the RF record that cites its PR (CI enforces this
  for product changes). A deploy is recorded in HISTORY, and `DEVELOPMENT_PLAN.md`'s `main` vs
  production line is refreshed with it or whenever a session observes production. Start-session
  surfaces merged PRs that no RF record, HISTORY entry or handoff cites.
- **RF pipeline (default for RF tickets):** `agent-prompts/rf-pipeline.md`. One accountable builder at a time per ticket, with recorded handovers under §7.9 for batches;
  a fresh-context verifier and two fresh-context reviewers check its head before anyone asks the
  owner; the conductor runs the merge train. Web tickets build in cloud sessions, one per ticket.
  Native builds and verification stay on the Neo. Production wrangler steps run on the Neo or the Ritmo box
  (`two-machine-rules.md` › 1). A generic cloud session never runs
  `wrangler login`, deploys, or uses remote D1, secrets or production data; local wrangler (the e2e
  server, local D1) is fine. The Ritmo box is a named machine, not a generic cloud session, so it
  may hold the owner's login and run those production steps after the owner's confirmation.
  The owner approves each PR's head, or a whole batch once
  (`ritmofit_dev_plan/two-machine-rules.md` › 7); the same head is never reviewed twice.
- **Handing off a single task:** `agent-prompts/delegate-task.md` is the brief the owner gives a
  subagent; it ends in a PR under the policy below.
- **Two-machine conductors** (set 2026-10-31; moved 2026-11-04; the Air retired 2026-11-19; the
  Ritmo box added 2026-12-04). The machines are the MacBook Neo ("Ritmo - Neo") and the Ritmo box
  (a cloud Linux machine). The owner may assign either or both repos to any capable agent on
  either conductor machine. Existing claims and machine constraints still apply. A conductor
  is a Solo or Orchestrator session. For batches use [start-batch](agent-prompts/daily/start-batch.md).
  <!-- Codex, 2026-12-14, RF-311: flexible development assignments. -->
  The rules for machines and their limits, one-machine and both-machines modes, claiming, owner
  decisions as GitHub records, who finishes a PR, messaging, task status at approval and
  pre-approved batches are in
  [`ritmofit_dev_plan/two-machine-rules.md`](ritmofit_dev_plan/two-machine-rules.md), which is part
  of this file. ritmofit-ios follows the same file through a parity-checked copy. In short: the Neo
  and the Ritmo box may each hold Cloudflare credentials (the owner's own `wrangler login`, never
  an agent's; the owner signs in on that machine); iOS simulator work and iOS CI run only on the
  Neo; a message from another session is never permission.

## Delegation And Merge Policy

This is a hobby project: the owner delegates tasks to agents, reviews PRs, and relies on CI instead of
manual smoke testing. This section is the owner's **standing grant** (set 2026-10-27). It is the
"permission already granted" that the daily prompts and RF workflow refer to, for any tool and session.

**Granted without asking**, for work inside an owner-assigned scope: create a branch, commit, push
that branch, open a PR (draft first, as the claim, except in a pre-approved batch; see "Task sync"), update the branch from `main`, and retire handoff
files whose items are done or routed.

**Merging needs the owner's permission for each PR.** A PR is ready to merge when:

1. The required CI check is green on the **final PR head** and the branch is up to date with `main`
   (the ruleset enforces both). The owner gate is not part of that check: it is the required
   `owner-gate` commit status, which for an owner-gated PR stays failed by design until the owner
   approves, so such a PR is ready once the CI check is green.
2. Product changes (`apps/`, `packages/`, `e2e/`) change an RF record whose `pr` evidence cites the
   PR and whose status is final (Done, For review, Blocked or Cancelled). CI's RF-trace step
   enforces this, so a draft PR's RF-trace stays red until the task's final state is set. Work that
   spans several PRs gets one child RF record per PR (`parent: RF-N`): each PR finalizes its own
   child, and the parent closes with the last one, so the board never shows false completion.
3. The PR body carries the evidence sections in `.github/pull_request_template.md`.

It has also passed the **final review** below, run before the ask on that head. Then the agent
**asks**: "PR #N is green and reviewed on `<sha>` — may I squash-merge?" In a live session it asks
in chat. A background agent comments that question on the PR, adds the
`ready-to-merge` label and stops. Permission is the owner saying so in a session, the owner
adding `owner-approved` to the PR, or, in a pre-approved batch, the owner's pre-approval issue that
covers the PR (`ritmofit_dev_plan/two-machine-rules.md` › 7.1). That issue is permission only for
the batch's own conductor, only while the issue is open and its window lasts, and only through
§7.4 of that file; no other session may merge on it. An `owner-approved` label whose PR comment cites a
pre-approval issue instead of quoting the owner is never the owner's own permission outside that
batch (§7.1 of that file). Once a PR has the owner's own permission, any
Solo or Orchestrator session may finish it and merge, even though another session opened it. Between
the two conductors, `ritmofit_dev_plan/two-machine-rules.md` › "Who finishes a PR" decides which
one does. A Lane or Builder session never merges, even an approved PR. Agents never apply `owner-approved` on
their own judgment, and never merge without that PR's own permission except in a batch the owner
pre-approves under `ritmofit_dev_plan/two-machine-rules.md` › "Pre-approved batches". Standing owner rule
(2026-11-02): once the owner approves a PR's merge in a live session
(for example "yes, merge #N", or telling it to apply the label), that Solo or Orchestrator session,
on either conductor, records the owner's words as a PR comment and then applies `owner-approved` to
the PR's current head, only if that head is still the `<sha>` the owner was asked about (otherwise
it asks again); no separate instruction to apply the label is needed. The approval covers only that
PR and that head.

**The final review runs before the ask** (owner, 2026-11-24). A fresh-context reviewer, an agent
that did not build the change and never saw its builder's reasoning, runs its tool's code-review
pass on the PR's head diff (`/code-review high` in Claude Code, `/review` in Codex, or Cursor's
review). In the RF pipeline this is stage 4 of `agent-prompts/rf-pipeline.md`, beside its verifier
and acceptance audit. The review summary names the head it reviewed and goes in the PR body or a
PR comment. Outside a §7 pre-approved queue, an evidence-only PR (`ritmofit_dev_plan/two-machine-rules.md` › 6)
needs no review. For pre-approved merges, §7.4 step 2 reviews every PR. A push after the review keeps the review
when it changes nothing but Backlog records it adds for the review's findings, the task's evidence
and the re-rendered board, or when it is an update from `main` that leaves the PR's own diff
unchanged (the same `git diff origin/main...HEAD | git patch-id --verbatim` before and after); the
ask then names the new head. Any other push needs a new review first. A finding is **significant** only if it is:

- (a) a correctness bug in executable code (app code, scripts, CI workflow), including security,
  data loss and missing authz; or
- (b) a contradiction about who grants permission, sets Ready, or merges.

Significant findings are fixed before the ask, and each fix gets a fresh pass on the new diff.
The default is two corrections. Only explicit batch recovery under shared §7.9 allows up to two more before final parking.
Everything else (wording, coverage gaps, design trade-offs, ideas) follows "Findings: fix or drop"
in `agent-prompts/rf-pipeline.md`: fixed in the same PR when small and inside the task, filed as a
Backlog RF task only at P1 or P2, otherwise one line in the rolling polish record or dropped with a
reason in the review comment. None of it blocks. Then:

- **Permission for the head asked about** (the reviewed head, or one that differs from it only by
  a push the review keeps): squash-merge with
  `gh pr merge <n> --squash --match-head-commit <approved sha>` and remove `ready-to-merge`. The
  same head is never reviewed twice.
- **Any push after the ask** needs a new review first unless it is a push the review keeps
  (above), and every push needs green CI again and a fresh permission. Any push after permission
  voids it:
  approval counts only for the commit it was given on. The one exception is a batch's pre-approval
  issue, which covers its queued PRs for the window while the batch's merge bar passes again on
  each new head (`two-machine-rules.md` › 7.1). When the owner adds `owner-approved`, the
  `Owner gate` workflow records an `owner-approval` commit status on that exact head, and the gate
  requires both the label and that status on the current head. After new commits the workflow
  also drops a label added before them; that cleanup is best-effort (a label it cannot date stays),
  and the gate never counts a label without an approval on the current head. The workflow refuses
  to record an approval given less than two minutes after the head was pushed (the owner may not
  have seen that commit), or one whose label or push time it cannot read. The agent asks again.
  Agents never create the `owner-approval` or `owner-gate` status by hand.

Auto-merge is off and branches must be current, so concurrent agents merge **one at a time**: update
the branch, wait for CI on the new head, ask, merge, then the next.

**Owner-gated** — the `owner-gate` status fails until `owner-approved` is present. Only the `Owner
gate` workflow writes it, on every PR event (new commits, label changes, and edits such as a base
retarget; `success` when no owner-gated path changed); the newest write counts. Label changes never rerun or cancel CI, so
`ready-to-merge` may be removed before or after merging, and a label edit on a merged PR starts
only an `Owner gate` run whose jobs skip (RF-176, 2026-11-02). The agent adds `needs-owner`,
names the manual check left in the PR, and asks as above. These PRs need the `owner-approved` label
itself, because the gate reads it; it is both the gate approval and the merge permission. The agent still sets the task's final state in the PR: the
open PR is the review, so a rejected PR never reaches `main`. The authoritative path list is
`scripts/owner-gate.mjs`:

- D1 migrations and the Drizzle schema
- auth and authz (Better Auth, sessions, `requireAccess` helpers, their tests)
- provider and playback code — CI uses mock providers and cannot prove real playback
- CI, deploy scripts, Worker config, security headers, workspace overrides
- agent rules (`AGENTS.md`, `CLAUDE.md`, `agent-prompts/`, `.claude/`,
  `ritmofit_dev_plan/two-machine-rules.md`)

**The owner gate is a guardrail, not a security boundary.** It catches an agent misjudging its own
change. It cannot stop a deliberate bypass: every agent pushes as the owner's account, and a
`pull_request` run uses the PR's own workflows, so a PR could edit the gate or forge a status. An
approval that is not recorded leaves it uncounted, and a gate run that errors writes `owner-gate` as
failure; all fail closed. `owner-gate`'s description says which: a **refusal** (the head was
pushed under two minutes before the label, or a time could not be read, or `owner-approved` is on
the PR but not recorded for the current head) means the owner reviews the head, then removes and
re-adds the label; a **transient failure** ("Recording owner approval failed" or "Owner gate
errored") means re-run the job or re-add the label. The real backstop is
the owner's permission for every merge; agents never edit the gate to get a PR through.

**Never granted:** deploys, remote D1 migrations, secrets, production data, repository settings or
rulesets, applying `owner-approved` except on the owner's in-session approval of that PR or under a
batch's pre-approval issue that covers it, at that batch's merge-bar step 6 (`two-machine-rules.md`
› 7.4: steps 1–5 passed on the PR's final head, the issue re-check succeeded, and a comment cites the
issue and that head SHA), merging
any PR without that PR's permission, force-pushing another session's branch, merging another
session's PR except in the orchestrator's merge train, when relaying a subagent's ask, or when a
Solo or Orchestrator session finishes a PR that already has the owner's permission (between the two
conductors, as `two-machine-rules.md` › "Who finishes a PR" decides; a Lane or Builder never merges), and branch deletion. Those keep
their separate explicit permission. The Neo and the Ritmo box may hold the owner's own
`wrangler login` and, after that confirmation, run the production wrangler steps the runbook
allows; generic cloud sessions may not (`two-machine-rules.md` › 1).

**What CI proves:** the required job runs format, task, owner-gate self-test, RF-trace and release-status checks, typecheck, lint,
design-system verify, theme classes, unit and D1 integration tests, the web build with bundle budget,
a Playwright smoke of the signed-in core loop at 1440 and 390 wide (overflow and axe WCAG 2.2 AA),
OpenAPI drift, iOS contract parity and the dependency audit. It uploads per-page screenshots as the
`e2e-screenshots` artifact. It does **not** prove real Spotify/Apple Music/SoundCloud playback, real
devices, or production; a PR that could affect those names the remaining check.

## Project Structure

- `apps/web`: React/Vite/Tailwind SPA; components in `src/components`, helpers and tests in `src/lib`,
  generated styles in `src/styles`, public assets in `public`.
- `apps/api`: Hono Cloudflare Worker; routes in `src/routes`, helpers in `src/lib`, Drizzle schema/seed
  in `src/db`, migrations in `migrations`, integration tests in `test`.
- `packages/shared`: canonical Zod schemas, enums, and inferred TypeScript types.
- `packages/music`: provider adapters and music-domain helpers.
- `ritmofit_design_system`: design tokens, component guidance, accessibility, motion, and layout rules.
- `INBOX.md`: raw breadcrumb catcher; surface at start-session and route/delete at close-session.
- `ritmofit_dev_plan/archive/`: superseded docs and the retired remote maintenance loop; read only for
  provenance, never revive silently.

## Commands

Use Node `>=22.13` and pnpm `>=11.4`.

- `pnpm install --frozen-lockfile`: install workspace dependencies.
- `pnpm dev:api`: run the Worker locally at `http://localhost:8787`.
- `pnpm dev:web`: generate tokens and run Vite at `http://localhost:5173`.
- `pnpm build`: build all workspaces.
- `pnpm tasks`: list/show/create/update RF tasks; see the task README for arguments.
- `pnpm tasks:render`, `pnpm tasks:check`, `pnpm tasks:test`: render the board, validate records and
  board drift, and test task tooling using isolated fixtures.
- `pnpm tasks eligible`: Backlog and Ready tasks of kind `task` whose `dependsOn` are Done and whose
  acceptance names no owner-only check, highest priority first; the RF pipeline's starting filter,
  not the batch eligibility check (`two-machine-rules.md` › 7.3).
- `node scripts/task-claim.mjs`: open batch issues to read, and the open PR that holds each Ready or In
  progress task; with an RF ID, that task's claim. It only reads.
  <!-- Claude Code (cloud), 2026-12-27, RF-329. -->
- `pnpm tasks stats`: RF records created and finished per ISO week from git history, plus current
  totals by status; it only reads.
- `pnpm format:check`, `pnpm -r typecheck`, `pnpm lint`, `pnpm test`: core local gates.
- `pnpm --filter @ritmofit/api test:integration`: Worker/D1 integration tests.
- `pnpm --filter @ritmofit/web build`: production SPA build. It ends with the bundle budget, which
  fails when the startup entry is over 180 kB gzip; `pnpm --filter @ritmofit/web bundle-budget`
  re-checks an existing `dist/` (`--selftest` verifies the checker itself).
- `pnpm --filter @ritmofit/web theme-classes`: fail on colour utilities Tailwind never generates
  (`--selftest` verifies the checker itself). `tsc` and ESLint cannot see these — a class is a string.
- `pnpm --filter @ritmofit/api openapi`: regenerate `apps/api/openapi/openapi.json`.
- `pnpm --filter @ritmofit/api contract-parity`: compare backend/OpenAPI run-payload DTOs with the
  vendored iOS snapshot allowlist.
- `pnpm e2e`: build the SPA and run the Playwright smoke (mock providers, fresh local D1, port 8798).
  Once per machine: `pnpm --filter @ritmofit/e2e exec playwright install chromium`.
- `pnpm owner-gate:test`: test the owner-gated path list in `scripts/owner-gate.mjs` and the
  approval, void and status decisions in `.github/scripts/pr-gates.sh` (against a fake `gh`).
- `pnpm rf-trace:test`: test `scripts/rf-trace.mjs`, which requires product PRs to cite an RF record.
- `pnpm release:status`: compare `origin/main` with the newest `deploy/*` tag and say "deploy due"
  (with the `scripts/deploy.sh` steps) or "nothing to ship"; `pnpm release-status:test` tests it.

The root `pnpm test` uses `--if-present`. When a workspace package gains its first tests, add an
explicit `test` script to that package so a green root command cannot silently mean zero tests ran.

For local API setup after schema changes:

```bash
pnpm --filter @ritmofit/api db:migrate:local
pnpm --filter @ritmofit/api db:seed:local
```

## Engineering Rules

TypeScript is strict. Prettier uses two spaces, single quotes, semicolons, trailing commas, and a
100-column width. Use camelCase values, PascalCase types/components, snake_case SQL columns,
lower_snake enum values, plural kebab-case routes, and `_ms` suffixes for millisecond fields.

Define entity shapes once in `packages/shared`; API validation, web types, and OpenAPI output consume
those schemas. Class-scoped access must go through `requireAccess` or the matching centralized authz
helper. D1 has no row-level security, so missing app-level authz is a security bug. Return the standard
JSON error envelope and preserve documented 404 behavior for hidden resources.

The OpenAPI generator in `apps/api/scripts/generate-openapi.ts` manually registers component schemas
and paths. When adding or changing a route or DTO, inspect both registries directly; regeneration with
no diff does not prove the surface was registered.

Generate and commit new Drizzle migrations. Never rewrite an applied migration without explicit approval.
Keep queries SQLite-compatible and reconcile `schema.md` with Drizzle before dependent code. Review the
generated SQL before applying it, especially table-rebuild `INSERT ... SELECT` column/value alignment,
because a syntactically valid rebuild can silently move the wrong data.

For UI work, use `ritmofit_design_system` tokens and established components. Include loading, empty,
error, and permission states. Controls must be keyboard accessible, visibly focused, and labeled; never
encode meaning by color alone. Respect `prefers-reduced-motion`. Use browser viewport emulation for
narrow responsive QA; shrinking a headless window can capture a cropped wider layout. Preserve the PWA
prompted-update path, and keep service-worker navigation fallback denied for `/api/` routes so OAuth and
auth callbacks reach the Worker rather than a cached SPA shell. Preserve an update/reload recovery path
for stale service-worker chunks after a deployment.

## Music Constraints

These rules are non-negotiable:

- Never cache provider audio or provider-derived analysis.
- Never obtain BPM from Spotify; use manual BPM or a dedicated permitted tempo provider.
- Never download, proxy, remix, mix, crossfade, decode, analyze, or create derivative provider audio.
- In-app playback is allowed only through official provider-authorized SDKs/widgets. Providers own the
  audio stream, authorization, subscription checks, and availability.

Re-verify provider API and authentication behavior before changing integrations. Keep Sign in with Apple
separate from Apple Music. Never log tokens, cookies, authorization headers, private keys, or provider
secrets. Diagnose provider API-shape drift separately from authorization/scope failures. Verify connect,
browse/import, readiness, playback, seeking, pause/resume, and reconnect as distinct capabilities; success
in one does not prove the others. For provider/audio playback changes, API probes and automated tests are
not enough; verify actual playback behavior in a real browser.

## Verification, PRs, And Commits

Name tests `*.test.ts` / `*.test.tsx`; Worker/D1 suites use `*.integration.test.ts`. Add focused coverage
for non-trivial helpers, authz, route mounting, query behavior, and regressions.

Before submitting code, run the CI-equivalent gate unless the owner accepts a narrower docs-only check:

```bash
pnpm format:check
pnpm owner-gate:test
pnpm rf-trace:test
pnpm release-status:test
pnpm tasks:test
pnpm tasks:check
pnpm -r typecheck
pnpm lint
(cd ritmofit_design_system && npm run verify)
pnpm --filter @ritmofit/web theme-classes --selftest
pnpm --filter @ritmofit/web theme-classes
pnpm test
pnpm --filter @ritmofit/api test:integration
pnpm --filter @ritmofit/web build
pnpm --filter @ritmofit/e2e e2e
pnpm --filter @ritmofit/api openapi
git diff --exit-code apps/api/openapi/openapi.json
pnpm --filter @ritmofit/api contract-parity
pnpm audit:ci
```

CI is the required merge gate (see "Delegation And Merge Policy") and never deploys. Use small Conventional Commits, commonly scoped:
`feat(web): ...`, `fix(api): ...`, `test(api): ...`, `docs: ...`. PRs follow
`.github/pull_request_template.md` even when the body is passed on the command line: behavior and
risk, RF IDs, verification, screenshots for UI changes (the CI artifact is fine), schema, migration,
shared-contract, config, secret and deployment impacts, and what CI cannot prove.

Solo project, multiple AI tools across local and remote sessions: `main` must carry the published
source of truth between sessions. Publish finished work under "Delegation And Merge Policy" without
re-asking for what it grants; ask once per PR head (or once per batch) for the merge. For anything it does not grant, leave the concrete next
step in the RF record and handoff rather than inferring approval. See
`agent-prompts/daily/close-session.md` for ordering.

## Security And Deployment

<!-- Codex, 2026-12-01: RF-247 clarifies owner authorization for the first deploy tag. -->

Never commit `.env`, `.dev.vars`, credentials, tokens, private keys, or production data dumps. Local
Worker secrets belong in ignored `apps/api/.dev.vars`; production secrets are managed with
`wrangler secret put`.

Deployments are manual and production-facing. Merging is not deploying: keep `main` deployable, but ship
in deliberate batches. Deploy immediately only for a production bug, regression, security fix, or
live-verification finding. Deploy schema/migration, auth, provider, and infrastructure changes on their
own; apply required remote D1 migrations before code. `scripts/deploy.sh` enforces this: it refuses a
deploy that mixes such a change with other shipped changes unless the owner says, in the session, to
batch them (`--allow-batch`, recorded in HISTORY). Each deploy tags its commit
`deploy/<UTC time>-<sha7>`; that tag is production's record, and `pnpm release:status` reads it to
say what is due. With no deploy tag yet the conductor backfills the first tag (RF-245), unless the
owner approves `--allow-batch` in this session and the conductor records that approval in HISTORY.
When production's Worker is not the newest tag's (a rollback, secret change or dashboard edit), it
refuses unless the owner, in the session, accepts that live version (`--accept-live <version-id>`,
recorded in HISTORY; `--allow-batch` does not clear it). The Worker deploy command does not build
the SPA; build `apps/web/dist` before deploying the Worker that serves it.

For deploys and rollback, follow `ritmofit_dev_plan/deployment-runbook.md`. After deployment, smoke-test
the SPA, health endpoint, a protected endpoint, relevant assets/headers, and report the Worker version
plus remote migration state. If an asset-hash check disagrees with a confirmed deploy, cache-bust the
request before diagnosing a rollback or broken release.
