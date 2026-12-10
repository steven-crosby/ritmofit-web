---
date: 2026-12-01
tool: Codex (cloud)
lane: orchestrator
branch: docs/rf-179-rollback-runbook
head: 2c898d54ae0cd161d99049e0299a08e8bf66da6a
base: ced78121a54c8602d625564ab596874d0ed90344
prs: ['#832', '#833', '#834', '#835', '#836', '#837', '#838', '#839', '#840', '#841', '#842', '#843']
status: open
---

# Restart the December 1 web merge queue

The three cloud batches opened twelve web PRs from the same main baseline. The owner requested
reviewed PRs. Merge permission is specific to each PR and its current head.

## Recommended order

| Order | PRs and RF records | Shared work to check |
| --- | --- | --- |
| 1 | [#832](https://github.com/steven-crosby/ritmofit-web/pull/832) ([RF-198](../tasks/RF-198.json)), [#835](https://github.com/steven-crosby/ritmofit-web/pull/835) ([RF-164](../tasks/RF-164.json)), then [#838](https://github.com/steven-crosby/ritmofit-web/pull/838) ([RF-141](../tasks/RF-141.json)) | Music controls, instructor copy and browser selectors |
| 2 | [#837](https://github.com/steven-crosby/ritmofit-web/pull/837) ([RF-239](../tasks/RF-239.json)), then [#842](https://github.com/steven-crosby/ritmofit-web/pull/842) ([RF-240](../tasks/RF-240.json)) | Live's next cue and next song |
| 3 | [#836](https://github.com/steven-crosby/ritmofit-web/pull/836) ([RF-109](../tasks/RF-109.json)), then [#840](https://github.com/steven-crosby/ritmofit-web/pull/840) ([RF-181](../tasks/RF-181.json)) | Auth errors and session responses |
| 4 | [#833](https://github.com/steven-crosby/ritmofit-web/pull/833) ([RF-246](../tasks/RF-246.json)), [#834](https://github.com/steven-crosby/ritmofit-web/pull/834) ([RF-110](../tasks/RF-110.json)), then [#841](https://github.com/steven-crosby/ritmofit-web/pull/841) ([RF-179](../tasks/RF-179.json)) | Release checks and deployment runbook |
| 5 | [#839](https://github.com/steven-crosby/ritmofit-web/pull/839) ([RF-103](../tasks/RF-103.json)), then [#843](https://github.com/steven-crosby/ritmofit-web/pull/843) ([RF-171](../tasks/RF-171.json)) | Ticket-claim workflow, then final Classes and Builder UI checks |

## Before each merge

Inspect the current head, reviews, open findings and workflow results on GitHub. Use the
[merge policy](../../AGENTS.md#delegation-and-merge-policy) one PR at a time. After each merge,
update the next branch against current main and regenerate the shared board from the RF records
with `pnpm tasks:render`; validate with `pnpm tasks:check`. Recheck the PR diff, complete any
required re-review, and wait for green CI on that head. Ask for approval of that specific commit
and follow the owner gate where applicable.

## Other work

The parked web drafts #811, #827 and #830 remain separate. Native [iOS #266](https://github.com/steven-crosby/ritmofit-ios/pull/266)
needs the physical iPhone interruption and recovery checks.

## Production as observed

At close-session, `release:status` reported main `ced7812` three commits past
`deploy/2026-11-30T0041Z-33818c5`. It identified the #831 change as due for deployment at
`ced7812`. The live Worker version and served SPA entry hash were not checked from this
environment. Recheck release status before any separate deployment decision.
