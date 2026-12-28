# Reliability batch planning review · December 14, 2026

**Scope:** Web, iPhone and Mac, from start-session through planning and workflow review.
The unattended product run had **not started**. This dated record preserves why the plan
changed. Use live RF records, owner decisions and GitHub claims for execution authority.
[RF-312](tasks/RF-312.json) covers this write-up only.

## What changed the plan

The owner chose reliability across class preparation and Live, with four candidates per repo.
Checking the implementation turned a proposed wording improvement into the highest-priority
web investigation. On native, prior fixes and open drafts narrowed the work to four specific
gaps. Spotify Follow recovery remains a separate effort.

The planning baseline was web [56b59bfc](https://github.com/steven-crosby/ritmofit-web/commit/56b59bfca4782e3fdb349f8837f252b475e8c3f5)
and native [633246c](https://github.com/steven-crosby/ritmofit-ios/commit/633246cb0986f3509ac3641530bf0804389ffc50).
Both boards validated (296 web and 268 native records) and all 21 parity comparisons passed.
Web had no Ready items. The initial native count missed RF-1047, already claimed by
[native #266](https://github.com/steven-crosby/ritmofit-ios/pull/266). Neither repo had
unclaimed Ready work. The earlier [web](https://github.com/steven-crosby/ritmofit-web/blob/ecc0d1a2151bca25853c0afbead6c8de76af5c7f/ritmofit_dev_plan/handoffs/2026-12-14-web-close.md) and
[native](https://github.com/steven-crosby/ritmofit-ios/blob/633246c/ritmofit_dev_plan/handoffs/2026-12-14-native-close.md)
handoffs describe the preceding batch and releases.

## Discovery · saved playlist recovery can widen a selection

A local in-memory exercise ran the actual ordered-import functions with simulated API calls
and session storage. It captured outgoing placement requests. No real account was used.

1. Create an 18-song saved playlist session. Select the first two occurrence IDs and import
   them with song blocks enabled. Both succeed.
2. Reverse the two stored class rows, reopen the session and reconcile membership.
   The session now reports that it needs recovery.
3. Follow the arguments used by **Add remaining songs at end**. Preserve the arrangement
   and call the importer without selected IDs, with song blocks disabled.

| Captured request | Songs submitted | Song blocks |
| --- | --- | --- |
| Original selection | 1 and 2 | Enabled |
| Recovery | 3 through 18, all 16 previously unselected | Disabled |

The [picker passes IDs and enables blocks](https://github.com/steven-crosby/ritmofit-web/blob/56b59bfc/apps/web/src/components/TrackSearch.tsx#L1768-L1771).
The [recovery action](https://github.com/steven-crosby/ritmofit-web/blob/56b59bfc/apps/web/src/components/TrackSearch.tsx#L1424-L1429)
omits those arguments. The [import filter](https://github.com/steven-crosby/ritmofit-web/blob/56b59bfc/apps/web/src/lib/ordered-import.ts#L342-L347)
then admits every outstanding entry. That request exceeds the picker's 15-song limit.
The exercise did not establish browser reachability, Worker acceptance or production impact.

**Owner choice · Retry plus Edit selection.** Retry only unresolved selections in one tap.
Reopening the picker on every failure would slow repeated retries. An optional edit lets the
instructor replace a wrong recording. Preserve successful placements, deliberate removals,
class order and the cap. Require review if the original selection cannot be established.

**First regression check.** Reproduce through a browser and local Worker. In the two-success
case there is nothing left to retry. Assert zero additional placements. Separately fail one
selected occurrence, retry and inspect the exact IDs and block mode. Exercise duplicates,
deliberate deletion, selection edits, reload and uncertain receipts. Keep the saved playlist
path distinct from URL import and rejected class creation ([RF-304](tasks/RF-304.json)).

## Proposed work after challenge

Numbers below were planning labels, unreserved at the time. Check for collisions before
creating records. Use the outcomes to identify these proposals if numbers change.

| Candidate | Reason and proof still needed |
| --- | --- |
| Web RF-308 · P1 | Preserve selection during recovery. Establish the browser regression above before implementation. |
| Web RF-307 · P2 | Exercise the picker at 320–390 CSS px with long titles, duplicate badges, keyboard focus and the selection limit. Reproduce before changing layout. Serialize with RF-308 if files overlap. |
| Web RF-309 · P2 | Restore focus to the nearest remaining preflight group when the opener disappears. [RF-301](tasks/RF-301.json) already distinguishes button names. Check other dialogs and avoid gated playback changes. |
| Web RF-310 · P2 | Verify saved, edited and deleted cues and moves through Rehearsal and Live. [RF-305](tasks/RF-305.json) covers Builder reload and Live. Check track-relative and class-relative times separately. |
| Native RF-1297 · P2 | Reproduce letter-by-letter PUSH wrapping at 320 pt and Large. Preserve seek behavior, accessible grouping and the wider header. The previous fix covered event rows. |
| Native RF-1298 · P2 | Reproduce the disconnected recovery card clipping on main at largest text. The owner chose adaptive stacking and wrapping, compact when it fits, all actions reachable without shrinking text. Leave playback logic alone. |
| Native RF-1296 · P2 | Test Music song titles at accessibility sizes with selection controls, position and duration. Preserve the spoken label and separate accessory. |
| Native RF-1299 · P2 | Verify the actual Next Song row, visible title, applied accessibility label, transition and disappearance. Existing tests already exercise timing, wording and rendered size. |

Native evidence comes from [RF-1244](https://github.com/steven-crosby/ritmofit-ios/blob/633246c/ritmofit_dev_plan/tasks/RF-1244.json)
items 43, 44, 18 and 33 respectively. Avoid conflicting edits to LivePrompter in #266 or
LiveRecovery in [#322](https://github.com/steven-crosby/ritmofit-ios/pull/322). The latter
exhausted two correction rounds with unresolved cooldown and Mac pause issues. Keep it parked
pending separate authorization. Preserve the BPM and pressed-row drafts and the RF-1185 hold
in the [December 13 handoff](https://github.com/steven-crosby/ritmofit-ios/blob/633246c/ritmofit_dev_plan/handoffs/2026-12-13-native-close.md).

## Decisions and operating improvements

- **Assignment.** The owner chose Codex to conduct this batch across both repos. For future
  work, the owner assigns a capable agent for the stated scope. A question about Grok leading
  a similar run prompted the portability review. No handover occurred. Preserve claims and
  machine limits. GPT-6.3 Astra was permitted for this run, with agent capacity to be verified.
- **Window and authority.** The owner selected 36 hours after preparation, hourly active
  conductor reviews and updates, and qualifying merges through closeout. Reserve the final
  hour for finishing work under §7. Finish early when exhausted. Exact issue text, scope,
  timing and exceptions still require confirmation per repo. No deploy or TestFlight approval.
- **Coordination.** Advance on handoffs and CI. Use hourly checks to catch missed events and
  report even unchanged intervals. Check evidence before interrupting agents. Reserve slots
  for a fresh verifier and two reviewers. Avoid repeated reviews of unchanged work. Track
  product correction rounds separately from CI retries. Isolate blocked tickets where allowed.
- **Discovery.** Check both boards and open work before filing distinct, evidence-backed
  P1/P2 follow-ups in Backlog. Route small observations to the rolling polish records or
  drop with a reason. Late discoveries go into the authorized handoff. Keep the queue fixed.

The workflow drafts [web #922](https://github.com/steven-crosby/ritmofit-web/pull/922)
and [native #327](https://github.com/steven-crosby/ritmofit-ios/pull/327) introduced one
shared start-batch procedure with native checks. The review removed fixed agent ownership,
separated attendance from merge authority and clarified two edge cases. Ordinary queues still
use draft claims. Fully attended work needs no scheduled wake test. At heads `8b5f9694` and
`b54bdb7a`, independent reviews cleared the corrections, all 20 prompt links resolved against
the pair and the shared rules matched byte for byte. Merge web first and verify native parity
against updated web main. These workflow checks do not prove unattended execution.

## Before dispatch and after the run

- Recheck the runner and disk headroom. At planning, the Neo service was stopped and
  [native main CI](https://github.com/steven-crosby/ritmofit-ios/actions/runs/49454485214)
  reported lost contact. Free space varied from about 11 to 13 GiB. The cause was unconfirmed.
  Native builds, verification and CI share one slot. Do not assume cleanup permission.
- The old Cloud subcommand failed, but the saved web environment matched the repository and
  was listed as runnable. Prove toolchain, fixtures, browser and Git handoff before dispatch.
  The local hourly schedule was configured. Demonstrate wake, session recovery and delivery
  before relying on it. Check for an existing timer before scheduling another.
- Confirm current claims, candidate eligibility, owner decisions, review capacity and start,
  cutoff and end times. No product work or batch authorization issues were created by this review.
- At closeout compare planned and merged work, regression evidence, first-pass success, waits
  for CI or conductor action, corrections, missed updates, interventions and parked work.
  Record which assumptions held and link actual outcomes from the closeout. Preserve this
  pre-run baseline for comparison.
