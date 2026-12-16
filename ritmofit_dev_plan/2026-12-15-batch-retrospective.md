# December 15 reliability batch retrospective

[Web #926](https://github.com/steven-crosby/ritmofit-web/issues/926) and
[native #330](https://github.com/steven-crosby/ritmofit-ios/issues/330) ran from
18:34:31 UTC December 15 to 03:00 UTC December 16, 2026. Six of eight tickets merged
in about 8h26m. Both grants closed. The remaining 27h34m gave room to consider a
different plan, with no guarantee that either unresolved ticket would pass.

## Where to intervene

[Web #929](https://github.com/steven-crosby/ritmofit-web/pull/929#issuecomment-7751168253)
exhausted two corrections. The verifier confirmed both defects at 21:57 UTC, over five
hours before close. Keeping the unsafe change out of main was correct. The conductor
should have promptly proposed a separate recovery decision while native work continued.

- After a lost receipt, follow confirmation through closing the picker. Compare Builder
  rows to the same 15 persisted IDs before navigation and after reload. The probe saw zero.
- Restore a removed selection via Add, then edit. Two placements should leave 13 slots.
  The picker offered 14 and allowed 16 persisted placements. Check both 390 and 1440 px.
- The [web handoff](handoffs/2026-12-15-web-batch-926.md) records 4 px and 74 px for
  long titles at 320 and 390 px. RF-307 shared a picker with RF-308. Under the old rules
  it waited for merge. Future conductors can assess release after freezing the first writer.
  Test badge layout, disabled and selected states, focus and capacity together on reintegration.
- At close both web records on main still said Ready. Check open claims and the handoff
  before dispatch. A local reproduction commit alone cannot support a fresh checkout.

[Native #336](https://github.com/steven-crosby/ritmofit-ios/pull/336) recorded four
merged tickets and two UI failures that passed unchanged retries. A live Mac probe closed
a gap in RF-1296 accessibility evidence. Speech and real device checks remained unverified.
Neo free space dipped to about 3 GiB during CI. Check headroom before heavy work without
deleting user assets. No production deploy or TestFlight upload was part of the run.

## What changed during execution

Elapsed time from the principal CI job completing to merge, including approval processing:

| Before quiet five-minute checks | After the change |
| --- | --- |
| Web #927 29m20s, native #331 20m41s | Web #930 1m10s, native #333 3m18s, #334 2m05s, #335 4m28s |

These six observations cannot isolate causality. Keep handoffs independent of owner reports
and measure actual waits. Do not add overlapping intervals or count every delay as agent idle time.

## Replay before the next batch

Use [start-batch](../agent-prompts/daily/start-batch.md) and [shared §7.9](two-machine-rules.md#79-recovery-reserves-and-decision-windows).

| Challenge | Expected behavior |
| --- | --- |
| Two failed corrections, no recovery grant | Park. An existing draft cannot inherit a new batch grant. |
| Second correction fails with recovery enabled | Assess before publishing. Preserve the count after a builder swap. Stop after four. |
| Frozen writer returns unexpectedly | Stop overlapping writes, reconcile heads and renew ownership before resuming. |
| A reserve now has a competing claim or would delay primary verification | Skip it and assess independent alternatives. |
| A decision could unlock hours of work | Give a useful reply deadline, advance independent work and preserve the opportunity. |
| No response by deadline | Proceed only within existing authority. Preserve blocked work and reassess closure. |
| Revocation or expiry during recovery | Stop immediately. No outstanding question or recovery effort extends permission. |
