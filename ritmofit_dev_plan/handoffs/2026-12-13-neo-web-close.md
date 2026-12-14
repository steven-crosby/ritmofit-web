---
date: 2026-12-13
tool: 'Codex (Neo)'
lane: 'lane-web-close'
branch: 'docs/dec13-web-release-close'
head: '11778b906bc17ce18e44beebb479c13f63a3ed51'
base: '11778b906bc17ce18e44beebb479c13f63a3ed51'
prs: ['#909 (merged)', '#911 (merged)', '#910 (merged)', '#912 (merged)']
status: open
---

# December 13 web release closeout

## Done

- The four web PRs landed and post-merge CI passed. The deploy and production probes are recorded in
  [HISTORY](../HISTORY.md).

## Tasks

- [RF-299](../tasks/RF-299.json), [RF-300](../tasks/RF-300.json), [RF-301](../tasks/RF-301.json) and
  [RF-302](../tasks/RF-302.json) cover the merged work.
- [RF-303](../tasks/RF-303.json) owns the standalone narrow-width smoke follow-up.

## In flight

- The docs branch above carries the deploy record, release-state update and smoke follow-up for
  review and owner merge approval.

## Restart context

- In the broader standalone run, the post-create Builder heading appeared without the script's
  expected class-row click. Its later responsive checks did not finish. The maintained smoke
  passed against an isolated local mock, so use its coverage when scoping RF-303.

## Verification

- The maintained browser smoke passed 12 of 12 at 320, 390, 680, 953, 1280 and 1440 px.
- Signed-in Classes and Spotify playlist reads returned 200. Real provider playback in a browser
  remained unverified.

## Production as observed

- At close, `origin/main` and the live deploy tag both pointed to `11778b90`. Worker
  `b40bac5d-e575-469d-922a-fc24965bcd6e` served 100% of traffic and production served
  `assets/index-C_6LYilC.js`. The release check reported nothing to ship.

## Shared zones touched

- RF-299 touched `Dashboard.tsx` in the merged batch. This closeout changes documentation and task
  records.

## Notes for other lanes / iOS

- The web batch changed presentation and test coverage. Its shared contract is unchanged. The
  internal native TestFlight builds are recorded in
  [iOS #317](https://github.com/steven-crosby/ritmofit-ios/pull/317).
