---
date: 2026-11-28
tool: 'Codex (Neo conductor, Codex Cloud builders)'
lane: 'orchestrator'
branch: 'fix/rf-252-publish-review'
head: 'ecd9588fcb3b3f68d1855b7a5931bbdde2fe9470'
base: '49306838aa565b76f647768e0d2607013ae34c66'
prs: ['#817 (draft)', '#818 (draft, separate ticket)']
status: open
---

# RF-252 publish-check review

[Draft #817](https://github.com/steven-crosby/ritmofit-web/pull/817) contains the Cloud implementation and two fix rounds. The owner approved development through reviewed drafts. Individual merge decisions follow. [RF-252](../tasks/RF-252.json) carries the two outstanding findings and restart action.

The correctness reviewer exercised the public command through both macOS spellings of the same temporary worktree path. The resolved path ran validation. The symlink-spelled absolute path exited successfully with empty output even for invalid arguments. The existing direct-invocation guard in `scripts/tasks.mjs` covers this case.

The acceptance auditor and verifier used the workflow's existing mocked runner. A headerless ticket patch containing only empty JSON and duplicate board-change lines could each retain review when paired with a successful helper report. The Git-object checker independently validated the real tree. The mismatch is in how the workflow compares the reported command output with that check.

All 14 focused workflow and real-Git tests passed on `ecd9588`. The independent checks above cover cases outside those tests. The PR body records the final CI outcome. The web API and iOS contract are outside this workflow change. Web #818 has its own reviews and merge decision.
