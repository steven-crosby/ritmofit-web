# Two-machine rules (shared by ritmofit-web and ritmofit-ios)

<!-- Claude Code (Neo conductor), 2026-11-04, RF-193: written from the owner's decisions in
https://github.com/steven-crosby/ritmofit-web/pull/718#issuecomment-6637458064 -->
<!-- Claude Code (Neo conductor), 2026-11-19, RF-229: the owner retired the Air; the Neo does all
dev work and holds the owner's wrangler login (§1, §2). -->
<!-- Claude Code (Neo conductor), 2026-11-24, RF-248: owner decision of 2026-11-24: unattended merge
nights become pre-approved batches, attended or not, over a window of up to seven days; the batch's
review step is the RF pipeline's verify and review (§7). -->
<!-- Ritmo (Ritmo box), 2026-12-04, RF-262: owner decision of 2026-12-04: web development of
ritmofit-web is handed to Ritmo; Codex agents complete the iOS/macOS app; the Ritmo box may hold
the owner's wrangler login and run web deploys, and the Neo keeps its own login (§1, §2). -->

This file holds the rules for how the owner works with agents on two machines. Since 2026-12-04
those machines are the MacBook Neo and the Ritmo box (§1). The Air remains retired. **It is canonical in ritmofit-web.** ritmofit-ios vendors a
read-only copy at `web-contract/two-machine-rules.md`. Drift warns “copy owed from web” and
stops merging in pre-approved batches. Change the web original first, then refresh the snapshot
in a separate iOS PR. Merge web first and confirm parity before the next batch.

This file is part of each repo's `AGENTS.md`, which points here. Each `AGENTS.md` keeps its own
merge mechanics: labels, statuses, checks and the review level. Where this file names an exception
to those mechanics (§7), the matching `AGENTS.md` text names it too. In ritmofit-web this file is
owner-gated as agent rules.

## 1. Machines and their limits

**The MacBook Air is retired** (owner, 2026-11-19,
[record](https://github.com/steven-crosby/ritmofit-ios/issues/113#issuecomment-7032728249)). On
2026-12-04 the owner added the Ritmo box, a cloud Linux machine. The owner may designate
a capable agent on either conductor machine for development in either or both repos.
The owner runs at most one conductor session on each machine. Sections 2 and 4 apply. §3 and §5 still hold for any other session (a subagent, a generic cloud session):
only the owner's GitHub records cross, and a message is never permission. A limit below is a
machine capability, not a difference in authority.

- **The Neo and the Ritmo box may each hold Cloudflare credentials:** the owner's own
  `wrangler login`. The owner signs in on that machine. Deploys and every wrangler step against
  production (remote D1 migrations, secrets, rollback, tail, `wrangler deployments status`) may
  run on either. Which of them need the owner's yes in the session is set by web `AGENTS.md`
  ("Never granted": deploys, remote D1 migrations, secrets, production data) and the deploy
  runbook; this file adds nothing to that. Every deploy still requires the owner's confirmation
  first, as before. A conductor may start `wrangler login` on the Neo or the Ritmo box so the owner can complete the sign-in in that machine's browser; it never enters credentials, never approves the consent screen, and never signs in to Cloudflare itself. If the
  session is missing or expired, it starts that flow when the owner is present, or stops and asks the owner to sign that machine in. Generic
  cloud sessions and any other machine hold no Cloudflare credentials of any kind. While both
  credentialed machines are off, the owner is the production backstop.
  - The owner accepted a trade-off: the ritmofit-ios CI runner runs as the same macOS user, so a
    CI job could read the Neo's wrangler session.
- **iOS simulator work runs only on the Neo.** That is building, running or testing the iOS app in a
  simulator for development or verification.
- **iOS CI runs only on the Neo.** The ritmofit-ios self-hosted runner (label `neo`, simulator
  `RitmoFit-CI`) is there. While the Neo sleeps or is off, no iOS PR can get its required check,
  so none merges.
- Any machine may run signed-in checks of production in the RitmoFit app itself (never the
  Cloudflare dashboard). Changing production data stays never granted (web `AGENTS.md`).

## 2. Modes

<!-- Codex, 2026-12-14, RF-311: flexible assignments replace the December 4 split. -->

Neither agent nor machine owns a repo. The owner's current assignment applies for the named
task, session or batch and expires with that scope or window. One active conductor session
per machine, one named conductor per batch. A temporary split is recorded on GitHub (§3).
Assignments do not transfer active claims, merge permissions, machine capabilities or release
authority. A change of conductor requires fresh authorization under §7 for batch merges.

- **One or both machines on.** Within its assignment and §1, a conductor may take unclaimed
  work under the usual RF permissions without asking a peer. Check claims even if the other
  machine is offline.
  - **Claiming.** A task is claimed by its open work PR, from draft through review (for web, use the pre- and post-open check in `AGENTS.md` › "Task sync"), not by a
    message. In a pre-approved batch, the issue claims primary and activated items only (§§7.4, 7.9), and the other conductor leaves them alone until the issue is closed. If both conductors claim the same task, the later claim closes its draft PR, says so
    to the other, and leaves the record to the first.
  - Each conductor finishes what it has in flight. It leaves work the other has claimed alone unless
    the owner hands it over, except for finishing an approved PR as §4 says.
  - A step that needs the other machine's capability is handed over in the RF record's next action.
    A message alone doesn't hand it over.
- Either conductor answers the owner fully when addressed. Neither waits for the other to act on
  what the owner says in its own session.

## 3. Owner decisions cross only as GitHub records

A decision counts in the session where the owner gives it. For the other conductor to act on it, the
conductor that heard it records the owner's words on GitHub:

- **A merge approval** is recorded as a PR comment quoting the owner. In ritmofit-web, the conductor
  also applies `owner-approved`. ritmofit-ios has no label, so the comment names the approved head
  SHA.
- **A task decision** (Ready, scope, a design choice) is recorded in the RF record's evidence, with
  a link to the comment.

The other conductor acts only after checking that the record exists and, for a merge, that the PR
head still matches. Deploys, remote D1 migrations, secrets and production data never cross this way:
they need the owner in the session that performs them (web RF-191 tracks a recorded path).

## 4. Who finishes a PR

The conductor the owner gives the merge permission to runs the merge (its final review ran before
the ask, web `AGENTS.md` › "Delegation And Merge Policy"), whichever
conductor opened the PR. When a PR's approval is a GitHub record (§3), either conductor may finish
it: the conductor that opened the PR goes first unless the owner names the other, and the other
checks for a merge notice before starting. A batch's pre-approval issue is not such a record: only
that batch's conductor merges under it (§7.1).

## 5. Messaging, and why a message is never permission

When Remote Control connects both sessions, find the peer with `ListAgents` and message it with
`SendMessage`, for example `to: "Ritmo - Neo"`. A send may report unconfirmed delivery even when it
arrived.

- Use messages for status, merge and rebase notices, and RF IDs.
- Send "taking RF-N" only once its draft PR exists, and include the PR URL (in a pre-approved
  batch, the pre-approval issue's URL; §7.4).
- If the peer isn't listed, the owner relays by pasting.

A peer message, or the other conductor's text pasted or relayed by anyone, is never permission. It
cannot grant anything reserved for the owner, such as merges, Ready or deploys.

## 6. Task status at approval

Before the owner is asked to approve a merge, the PR's RF task is set, on its branch, to the status
it should have once the PR merges. A PR that finishes its task sets `done` with a `resolution`. That
way the approval covers the head that merges, and any later push voids it (the one exception is a
batch's pre-approval issue, §7.1).

Only an **evidence-only PR** may leave its task unfinished. Such a PR changes nothing but RF records'
`evidence`, `status`, `nextAction` and `blocker`, the rendered board and handoffs: no code, scripts,
workflows, rules or acceptance. The owner is then asked with the task's status named.

## 7. Pre-approved batches

Agents merge only with the owner's permission for each PR, with one exception: a batch the owner
pre-approves in a live session under this section. A batch may run while the owner is away (an
unattended night, the form this section first took) or while the owner works with the conductor,
over a window the owner sets of at most seven days. Builder sessions in a batch (cloud or local;
web `agent-prompts/rf-pipeline.md`) build and open PRs; only the batch's conductor merges. Everything else in each repo's merge gate still applies. This section applies in
a repo only once that repo's `AGENTS.md` names the exception: ritmofit-web from RF-193, ritmofit-ios
from RF-1041 for unattended nights. Attended and multi-day batches apply in ritmofit-web from RF-248
and in ritmofit-ios once its `AGENTS.md` names them (iOS RF-1243, filed with that change). Until a repo's `AGENTS.md` names
a form of batch, a batch of that form opens PRs there for the owner's review and merges nothing.

### 7.1 The pre-approval issue

Before the window opens, the conductor opens one issue in each repo where it will merge. The issue
is the merge permission for each PR it covers, and for nothing else:

- **The owner's words decide.** Every queued item, its scope and every exception (§7.3) must appear
  in the owner's verbatim words quoted in the issue. The rest of the issue only restates them, and
  where it says more, the owner's words win. The owner confirms the full issue text in the session
  before the window opens.
- **Only the batch's conductor uses it,** and only while the issue is open and the window lasts.
  The issue names that conductor session. The owner closes the issue to stop the batch. The issue
  covers no other session or later time.
- **A label it applied is never the owner's own permission.** An `owner-approved` whose PR comment
  cites a pre-approval issue counts only for that batch's conductor, within the window. If a batch
  ends with such a label still on an open PR (for example the session died between §7.4 steps 6
  and 7), any later session treats the PR as unapproved and removes the label.
- **The issue is never edited.** It is created once, with the full text the owner confirmed. Before
  §7.4 step 6 for each PR, the agent checks that the body was never edited: `lastEditedAt` from
  `gh api graphql -f query='{repository(owner:"steven-crosby",name:"<repo>"){issue(number:<n>){lastEditedAt}}}'`
  must be empty. If it isn't, merging stops for the batch. A mistake in the issue is fixed by the
  owner in a session, never by editing it. Comments don't count as edits.
- **ritmofit-ios:** the merge comment cites the issue and the merged head SHA.
- **ritmofit-web:** at §7.4 step 6, the batch's conductor (never a builder) applies `owner-approved` to the PR's final head with a
  comment citing the issue and the head SHA, then merges once `owner-gate` succeeds on that head.

The permission covers each primary or validly activated PR for the whole window, not one head. A push that §7.4 step 4
allows (a CI fix, a conflict resolution or an update from `main`) doesn't void it, but the bar runs
again on the new head.

Paste this block into the issue and fill it in:

```markdown
Owner pre-approval for one batch (ritmofit_dev_plan/two-machine-rules.md › 7).
- **Owner's words:** <verbatim answers, one per line; they name every queued item and exception>
- **Conductor:** <agent, unique session and conductor machine> · **Repo:** <ritmofit-web|ritmofit-ios>
- **Builders:** <execution environments and concurrency limits>
- **Verification:** <environment and evidence per ticket, including any branch handoff>
- **Attended:** <attended | unattended | hybrid with transition points>
- **Window:** <start> to <end> (local and Z). No new PR after <end minus 1 hour>, except the close-out PR.
- **Pre-approved queue, in priority order (each merges once it passes 7.4):** <RF-N: scope; eligibility checked (7.3)>; last, only if the owner's words name it: close-out PR, if needed (§7.8)
- **Conditional reserves:** <none or owner-named Ready IDs, order, scope, evidence, activation conditions and §7.3 results>
- **Recovery:** <off or owner-authorized §7.9 for named IDs, including eligible reserves>
- **Resequencing:** <allowed within scope under §7.9 or list stricter owner constraints>
- **Pending decisions:** <delivery channel, availability and any response constraints>
- **Owner-named exceptions:** <none | RF-N may change <area>>
- **Not pre-approved (opened for the owner's review only):** <RF-N: why>
- **Merge bar:** 7.4, unchanged | <owner's changes>
- **Hard stops:** 7.5, unchanged | <owner's changes>
- **Local dev:api:** <no | only for the auth/networking PRs named above>
- **Report:** <interval, destination, close-out comment and handoff>
```

### 7.2 Planning

Ask the owner one decision at a time. Show the owner the full issue text, then create the issue
with exactly that text after the owner's yes, before the window opens.

### 7.3 Queue eligibility

Check each item while planning, and note the result in the issue. An item is eligible only if it
passes all five checks:

- **Unclaimed.** No open work PR, in-progress RF record or other active queue claim in
  either repo covers it (§7.9).
- **No plan needed, or a plan the owner confirmed.** It isn't substantial work that `AGENTS.md` says
  needs a confirmed plan, or its plan is confirmed in the owner's own words quoted in the issue.
- **No contract or snapshot changes.** It changes no API contract and no file that one repo copies
  from the other:
  - in ritmofit-web: `apps/api/openapi/openapi.json`, every web file iOS vendors (the list in iOS
    `web-contract/README.md`, plus `ritmofit_design_system/tokens.json`), this file, and
    `ios-snapshot/`;
  - in ritmofit-ios: `Core/Models`, `Core/Networking`, `web-contract/` and `design-tokens/`.
- **No gated areas.**
  - In ritmofit-web, ask `owner-gate`. While planning, list the files the item will change and run
    `printf '%s\n' <files> | node scripts/owner-gate.mjs`. On the final head, run
    `git fetch -q origin && git diff --name-only origin/main...HEAD | node scripts/owner-gate.mjs`.
    The final-head run is the binding one. For an item without an exception, both must print "none
    owner-gated". For an item with an exception, every path they list must fall inside the area the
    owner named.
  - In ritmofit-ios, the PR changes no CI workflow or script (`.github/`, `scripts/`), agent
    rules (`AGENTS.md`, `CLAUDE.md`, `agent-prompts/`), signing, entitlements, `Info.plist`,
    xcconfig, auth (`Core/Networking`) or the SwiftData schema.
  - Gated items go on the not-pre-approved list. The owner may name an exception for one item in
    their own words, with the gated area spelled out (for example "RF-1013 may change
    `Info.plist`"). It covers only that item and area. Any gated change outside it stops the PR.
    In ritmofit-web it still needs the label from §7.4 step 6, so `owner-gate` records it.
  - **Never an exception:**
    - in ritmofit-web, any path `owner-gate` puts in its "agent rules", "CI / deploy /
      infrastructure", "D1 migrations / schema" or "auth / authz" class;
    - in ritmofit-ios, agent rules (`AGENTS.md`, `CLAUDE.md`, `agent-prompts/`, `web-contract/`),
      `.github/`, `scripts/check-cross-repo-parity.mjs`, and auth (`Core/Networking`).
- **Mergeable on its own.** It merges independently. Anything the checks themselves depend on (the
  task tool, for example) merges last.

Apply §7.9 before declaring the queue exhausted. End early when it is. Never add filler.

### 7.4 Merge bar, for every pre-approved PR

This replaces the repo's usual final review for the batch's PRs.

1. **Task status.** The RF task is set on the branch as §6 says.
2. **Verify and review.** Before the PR is opened, the RF pipeline's verify and review stages pass
   on the branch head (web `agent-prompts/rf-pipeline.md` stages 3–5; ritmofit-ios uses its own
   copy once it has one, and until then a fresh-context reviewer subagent runs `/code-review high`
   on the branch diff). Each reviewer is a fresh-context agent that did not build the change. A finding that the repo's merge policy calls significant (in web `AGENTS.md`: a correctness bug in
   executable code, or a contradiction about who grants permission, sets Ready or merges) is fixed,
   or it stops this PR. Every other finding follows web `agent-prompts/rf-pipeline.md` ›
   "Findings: fix or drop". A push that web `AGENTS.md` says keeps the review (only adding the
   findings' Backlog records, or only the task's evidence, with the board) needs no new one. The
   review summary goes in the PR body. The pre-approval issue's queue is the batch's claim (§2),
   so the PR isn't opened early as a draft.
3. **Open and cite.** Open the PR, then add its URL as the record's `pr` evidence and push at once,
   before the first CI run starts its tests. That push changes only the record's evidence and the
   rendered board. A run superseded that early hasn't started a simulator.
4. **Later pushes.** Only three kinds are allowed:
   - a CI fix, changing only what the failing check needs;
   - a conflict resolution, changing only the conflict;
   - an update from `main` with no other change.

   Anything more stops this PR. After a push that changes the PR's own diff, the verify and review
   in step 2 run again on the whole diff. An update from `main` that leaves that diff unchanged needs no
   re-review.
5. **Checks.** Every check `gh pr checks` lists for the final head is green: in ritmofit-ios at least
   `ios build · test` and `parity`, in ritmofit-web the required CI job. Pending isn't green. In
   ritmofit-web, re-run the §7.3 `owner-gate` check on the final head.
6. **Approval record** (the batch's conductor only). First re-check the issue (§7.1): still open, never edited, and the window
   still open. The owner closing the issue revokes the batch. In
   ritmofit-ios, comment the issue and the final head SHA on the PR. In ritmofit-web, apply
   `owner-approved` at least two minutes after the final push, with that comment, and wait for
   `owner-gate` to succeed on that head. A refusal stops this PR.
7. **Merge.** In ritmofit-ios,
   `gh pr merge <n> --squash --delete-branch --match-head-commit <sha>`. In ritmofit-web,
   `gh pr merge <n> --squash --match-head-commit <sha>` (no branch deletion; web `AGENTS.md`
   doesn't grant it).
8. **On failure or stop.** If any step fails, or the batch stops for any reason (§7.5, the window
   ending, the issue closing), every PR left open stays open for the owner. On each one where the
   agent applied `owner-approved`, it removes the label and comments why, before stopping, so no
   later session mistakes it for the owner's approval.

### 7.5 Hard stops

- **Never touched:** production, deploys, remote D1, secrets, signing, TestFlight, real xcconfig
  values, or API contract changes.
- **CI fixes:** at most 2 attempts to fix a red CI run per PR, counting a re-run of a flake. After
  that, the PR stays open.
- **Merging stops** if the CI runner goes offline, or if parity turns red from drift in the other
  repo.
- **Timing:** no new PR in the window's last hour, except the close-out PR (§7.8). Everything stops
  at the window's end.

### 7.6 CI hygiene on the Neo

- **Never cancel a CI run by hand.** A cancelled run may break the next one (iOS RF-1040). Open a PR only once its branch is reviewed, so that concurrency cancels are rare.
- **No local simulator runs during iOS CI.** Don't build, run or test in a local simulator while an
  iOS CI job is running.
- **Local `pnpm dev:api` only when needed.** Run it only for a PR that touches auth, networking or
  cache sync. Stop it before that PR's CI runs, and prove it stopped: `lsof -i :8787` is empty and
  no `wrangler` or `workerd` process is left.

### 7.7 Claims and hygiene

- **Check results.** State one only with its head SHA, read when you write it.
- **Absence.** Never claim something is absent from output that was cut short (`head`, a page
  limit). Count it, or search the whole output.
- **Paths.** Use absolute paths, or `cd` in the same command; the shell's directory doesn't
  persist. Keep worktrees outside the repo, or excluded from git.
- **Task IDs.** Reserve RF IDs at the start when several worktrees create tasks.
- **JSON.** Write it with non-ASCII characters kept literal.

### 7.8 Close-out

1. **Close-out PR, only if needed.** Each PR sets its own task's final state, so many batches need
   none. When the batch's PRs listed polish notes (web `agent-prompts/rf-pipeline.md` › "Findings:
   fix or drop"), or a successor needs restart context a record cannot hold, open one last docs PR
   that only copies those notes into the polish record, adds the batch's handoff and updates RF
   records. It merges under §7.4 only if the pre-approval issue of the repo it lives in lists it as
   the queue's last item (the issue may list it as "close-out PR, if needed"). Otherwise, or if it
   can't merge, it stays open for the owner, and the close-out comment says so.
2. **Close-out comment.** Comment on each pre-approval issue: what merged (PR, RF ID, head SHA),
   what is open and why, hard stops hit, flakes and re-runs, any correction, and the measures in
   web `agent-prompts/rf-pipeline.md` › "Measures".
3. **Close the issue.**

### 7.9 Recovery, reserves and decision windows

Use these procedures for attended, hybrid and unattended batches. They confer no permission
by themselves. Preserve each repo's claims, mode, owner scope and merge bar. Outside §7 use
the confirmed plan and ordinary draft claims and approvals. Never infer optional grants for
an existing batch. A restriction, revocation, cutoff or hard stop wins over any path below.

**Recover before final parking.** Count a correction when the builder returns a revised
candidate for a failed gate, review or acceptance line. Group findings per head. Log the RF ID,
candidate SHA, round and outcome in the existing handoff or issue. The initial candidate and
evidence checks without a product correction do not consume a round. Changing builder, branch,
strategy or session cannot reset the count. Recover missing history before continuing.
Keep §7.5 CI attempts separate. Never classify a product correction as a CI retry.

After two standard corrections, pause implementation. Only when the owner explicitly enabled
recovery for that ticket may the conductor allow **one** recovery effort with **up to two**
further corrections (four total). For §7 make this decision **before** publishing a draft.
After publication §7.4 step 4 still controls every push. Outside §7 an ordinary draft claim
does not prevent authorized corrections. A previously parked draft requires separate direction.

Have a fresh assessor reproduce or confirm the failure from evidence, explain why earlier
fixes missed it and identify a materially different strategy and a regression check. Start
only if scope, acceptance, permissions and gated boundaries hold and the full delivery fits.
Record the decision and remaining allowance. Run stages 3 and 4 on each corrected diff.
Park sooner if the approach is unsafe or unlikely to succeed. On exhaustion follow stage 5
and notify the owner. A fifth round or a disguised replacement ticket is outside this grant.

**Release files deliberately.** Keep one accountable writer per ticket. Before a handover
confirm the old writer has stopped, reconcile disconnected jobs and pending pushes, and record
the branch, frozen SHA, paths and new writer. If uncertain, keep the hold. The conductor
can reorder authorized work on clean current main when the earlier implementation is frozen,
the next outcome is independent and integration risk is understood. Respect stricter owner
ordering. A frozen ticket retains its claim. Never release a functional prerequisite on the
strength of a clean Git merge. Before resuming, reacquire exclusive ownership, integrate
current main and verify both behaviors together. Apply §7.4 to changed diffs.

**Activate a reserve.** List optional reserves separately in the confirmed plan and, for §7,
in the immutable issue with the owner's words. They carry conditional authority only. Activated reserves precede close-out.
A named but inactive reserve is neither claimed nor eligible for batch execution. Require
owner-approved Ready and §7.3 eligibility at planning and again before activation. Never
promote Backlog or add a discovery by comment. Protect primary delivery and recovery first.
Independent reserve work may run alongside them only with adequate build, review, CI,
storage and close-out capacity. No quotas. Unused reserves stay unclaimed.

For §7 record activation by the named conductor in a new issue comment with repo, RF ID,
base SHA and reason. Before dispatch, reread the live issues and activation comments in
both repos, PRs and task state. Only an unedited activation from the named conductor counts, for that listed reserve alone.
If identity or history cannot be verified, hold the affected work.
An earlier valid claim wins, including a draft. Use server timestamps for activation comments, primary issues and PRs.
For same-type ties use the existing PR rule or lowest comment ID for activations.
For any unresolved tie, including simultaneous primary issues or different claim types,
both conductors pause the affected work and resolve ownership before writing. Record withdrawal
of a losing activation. Recheck claims before publishing and merging. Never count the
same batch's valid activation as a competing claim. Outside §7 use normal claim checks.

**Decide whether to wait.** Raise consequential decisions promptly, one at a time, with
recommendation, alternatives, blocked work and the consequence of no reply. Calculate a
latest useful response time by working backward from the original end through close-out,
CI, integration, review, verification, likely corrections and implementation. Also allow
enough time to publish before the earlier PR cutoff. Use observed durations, resource queues,
owner availability and uncertainty. Give the deadline in local time and UTC. Do not invent
a time limit for an untimed attended session. Agree a check-in or handoff instead.

Keep the opportunity open while an answer can materially help. Continue independent work
and agreed reports without repeating the question. Update the deadline with reasons if
conditions materially change. Silence grants nothing. Recheck authority and feasibility on
a late reply. Never reset the clock or reopen a closed grant.
Resume only if the response still fits scope, capacity, gates and time. A comment can narrow, pause
or resume authorized work. Additional scope needs separate authorization.

**Before §7.8 close-out**, check unfinished primary work, recovery, releasable overlap,
useful in-scope investigation, eligible reserves and pending decisions. Record why remaining
paths cannot progress. Preserve time for close-out. On cancellation or expiry obey the stop
immediately, even with a decision pending. Complete no further development under that grant.
