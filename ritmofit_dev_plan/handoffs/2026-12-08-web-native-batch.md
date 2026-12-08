---
date: 2026-12-08
tool: Codex
lane: orchestrator
branch: docs/dec08-batch-close
head: 27fa9edcbccdd624684830e70b9264676fbc8be0
base: 27fa9edcbccdd624684830e70b9264676fbc8be0
prs: ['#876', '#878', '#879', '#877', 'iOS #300']
status: open
---

# Web batch release handoff

## Done

Web main contains the D26 guidance ([RF-213](../tasks/RF-213.json)), provider and Live button radii ([RF-266](../tasks/RF-266.json)), stale-edit protection ([RF-174](../tasks/RF-174.json)) and native token checks ([RF-234](../tasks/RF-234.json)). [Native PR #300](https://github.com/steven-crosby/ritmofit-ios/pull/300) refreshed the conventions snapshot and regenerated the Swift tokens. All 21 parity comparisons passed.

## Restart context

At close, the latest web deployment tag was deploy/2026-12-06T0614Z-a1d2720. The release check on web main 27fa9edc listed two steps requiring owner approval. Deploy 84993d2 first for #878 alone, then 27fa9ed for #879. Run the release check again before shipping and follow the [deployment runbook](../deployment-runbook.md). This batch has no production or physical-device verification.
