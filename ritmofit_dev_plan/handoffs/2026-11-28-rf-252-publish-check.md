---
date: 2026-11-28
tool: 'Codex'
lane: 'orchestrator'
branch: 'fix/rf-252-publish-review'
head: 'ba2eaadf3eeb3ccae9e80ae1962f9305b50c0a82'
base: '333b239d71eb6cfa9decca7ccfa99846aa70f8bc'
prs: ['#817 (draft)']
status: open
---

# RF-252 duplicate finding across review rounds

The [RF-252 record](../tasks/RF-252.json) holds the current disposition. [Web PR #817](https://github.com/steven-crosby/ritmofit-web/pull/817) incorporates web #818 and fixes both issues from the prior handoff. Real and symlinked CLI invocations now agree, and a genuine helper receipt rejects a substituted ticket patch or path list. The exact-head test suite passed all 21 cases.

The independent acceptance auditor used two rounds of mocked reviewer output. Returning the same finding, from the same reviewer, with the same values but a different JSON property order allowed the workflow to accept two task filings. With identical property order it required review. The difference comes from the object serialization in `distinctFindings`. A regression should preserve the existing positive case for two genuinely different findings that share a title.
