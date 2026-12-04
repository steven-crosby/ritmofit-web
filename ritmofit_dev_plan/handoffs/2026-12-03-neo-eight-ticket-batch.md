---
date: 2026-12-03
tool: Codex on MacBook Neo
lane: orchestrator
branch: fix/rf-259-classes-navigation-accessibility
head: 0026bf46d67bfd8c34a220e0294dc8e943d23a13
base: f5bdf246556f2a4e190580c6784553cceed5e890
prs: ['web #849 (draft)', 'web #850 (draft)', 'web #851 (draft)', 'web #852 (merged)', 'iOS #276–279 (merged)']
status: open
---

# Resume the remaining three web PRs on the Neo

## Done

The four native PRs landed on iOS main. They cover [RF-1007](https://github.com/steven-crosby/ritmofit-ios/pull/276), [RF-1146](https://github.com/steven-crosby/ritmofit-ios/pull/277), [RF-1016](https://github.com/steven-crosby/ritmofit-ios/pull/278) and [RF-1172](https://github.com/steven-crosby/ritmofit-ios/pull/279). Web [RF-260](https://github.com/steven-crosby/ritmofit-web/pull/852) landed at f5bdf246.

## Tasks and worktrees

Read the RF JSON from its own PR branch. Each contains the owner's December 3 decision and the outstanding verification. Worktrees are under the workspace's `.worktrees/web-batch-2026-12-03/` directory.

| Worktree | RF record on the working branch | Existing PR | Approved scope |
| --- | --- | --- | --- |
| rf-257 | [RF-257](https://github.com/steven-crosby/ritmofit-web/blob/fix/rf-257-recording-match-attach/ritmofit_dev_plan/tasks/RF-257.json) | [#849](https://github.com/steven-crosby/ritmofit-web/pull/849) | Require supporting artist metadata before attaching ambiguous single-word credits to a clean-title recording. Lookup can request confirmation and import can create a separate track. |
| rf-258 | [RF-258](https://github.com/steven-crosby/ritmofit-web/blob/fix/rf-258-url-import-retry/ritmofit_dev_plan/tasks/RF-258.json) | [#850](https://github.com/steven-crosby/ritmofit-web/pull/850) | Reconcile equivalent SoundCloud IDs and stale partial or delayed Builder imports, including after reopening the class. |
| rf-259 | [RF-259](../tasks/RF-259.json) | [#851](https://github.com/steven-crosby/ritmofit-web/pull/851) | Protect a saved rename against stale list data and preserve focus deliberately moved during empty-class loading. |

## In flight and verification

All three remain drafts. This close recorded decisions only. The successor owns implementation and must bring each verified commit to the owner for its own squash-merge approval as soon as it is ready.

- RF-257 previously passed 267 focused tests and CI at a221c562. Review reproduced silent wrong attachments for “feat. RadioCut” and “feat. カラオケ”. Include equivalent bracketed credits and legitimate corroborated artists in regressions.
- RF-258 previously passed 172 focused tests and 10 browser cases at 42ad8a6d. Reproduce a partial 429 where the stored list changes but its count stays the same. For dismissal, wait for the write to start before closing the picker and releasing its response. The batch directory contains the synchronized scratch spec.
- RF-259 passed 54 local Chromium cases, 24 WebKit cases and 354 focused unit tests on product commit 76d73157. Independent review reproduced both outstanding defects there. A subsequent record-only push superseded the CI run. An earlier green run cannot qualify the next product head.

## Restart context and shared files

Run the documented start-session prompt. Fetch both mains and compare each PR head with the corresponding local worktree before editing. Cloud qualification previously passed using system Chromium, but the owner selected the Neo for this work. The scratch checkout combined-scoped-round and the review logs in the batch directory hold diagnostic evidence only.

Coordinate edits to Dashboard.tsx, music picker loading and the shared lazy loader between #850 and #851. Preserve both behaviors when updating against main, rerender the RF board and rerun affected tests. Use the existing RF pipeline for independent verification, correctness and acceptance on each final head. Preserve the current cross-repo parity policy and the documented fast refresh path if #849 changes a snapshotted contract.

## Production as observed

The read-only release scripts reported ten ordered web deploy steps through f5bdf24, and separate iPhone and Mac TestFlight uploads due for native main 48f514e. Live Worker assets and devices were not checked during close. Deployment and each upload require separate owner decisions.
