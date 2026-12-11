# Ritmo Studio — Development Plan

> **Read this first.** Entry point for any AI assistant (or human) working in this repo. **"Now"** is
> the only dated block: current focus, the next step, open owner decisions, and `main` vs production.
> The rest is the product map — what we're building, locked decisions and hard constraints.
> Actionable work lives in [RF task records](./tasks/README.md); legacy backlog sections below are
> historical planning context until explicitly triaged into records, never a second execution queue. Shipped history lives in [`HISTORY.md`](./HISTORY.md); what a session or lane still owes
> forward lives in [`handoffs/`](./handoffs/README.md). Keep "Now" under ~30 lines: when it changes,
> move the superseded text into a HISTORY entry instead of letting it accumulate here.

---

## Now

<!-- Claude Code, 2026-11-01: Close trimmed Now; older Now notes and superseded text are in git history and HISTORY. Production unchanged since 67496ab; RF-157 rescoped (#695). -->
<!-- Claude Code, 2026-11-02: Production observed from the Air at start-session; #654 closed; records for #697/#698. -->
<!-- Claude Code, 2026-11-02: Air close: owner gate (RF-100/176) and auth (RF-177/178) merged; Air paused. -->
<!-- Claude Code, 2026-11-02: RF-183 auth deploy af800c8 (Worker d05bb48f); RF-183 Blocked on owner checks (#713 review). -->
<!-- Claude Code, 2026-11-03: Air close-light: RF-183 #714 review folded in. -->
<!-- Claude Code, 2026-11-03: Device runs recorded (#717): RF-151, RF-147 Done; RF-185..RF-189 filed. -->
<!-- Claude Code (Air), 2026-11-06: RF-188 deploy 75f09a1; Next step rewritten (see HISTORY). -->
<!-- Claude Code (Air), 2026-11-07: Web deploy f55b449a; RF-187 moved to the instrumented run (#743 review). -->
<!-- Claude Code (Neo), 2026-11-07: D26 focus line (RF-212). -->
<!-- Claude Code (Air), 2026-11-12: D27 Spotify first, Apple Music parked; machine split recorded (RF-214). -->
<!-- Claude Code (Air), 2026-11-12: Deploys 1b30e7e1 (#756) and eaddb1da (#758, RF-216); RF-217 is the next owner check. -->
<!-- Claude Code (Air), 2026-11-13: Web priorities under the machine split (owner approved in session). -->
<!-- Claude Code (Air), 2026-11-13: Deploy 579c5950 (#761, RF-158); RF-158 owner check passed. -->
<!-- Claude Code (third machine), 2026-11-13: Close: #764, #767, #766, #768 merged and not deployed; RF-218 and RF-136 Done, RF-211 For review; RF-221..RF-225 filed. -->
<!-- Claude Code (Neo), 2026-11-19: D28 parity bar line (RF-227). -->
<!-- Claude Code (Neo), 2026-11-19: Machines line: the Air retired, the Neo holds the owner's wrangler login (RF-229). -->
<!-- Claude Code (Neo), 2026-11-21: Four deploys from the Neo up to 35b5e73 (#764, #767, #766, #768); owner checks next. -->
<!-- Claude Code (Neo), 2026-11-22: Production observed at start-session; RF-231's button (#783) is the first undeployed runtime change. -->
<!-- Claude Code (Neo), 2026-11-23: Deploy of b9e8141 from the Neo (#783 RF-231, #786 RF-236); RF-238 owner check. -->
<!-- Claude Code (Neo), 2026-11-23: Round 1123 close: RF-130 (#789) and RF-149 (#790) merged, not deployed; production observed at b9e8141. -->
<!-- Claude Code (Neo), 2026-11-23: Round 1123b close: RF-241 (#792) and RF-157 (#793) merged, not deployed. -->
<!-- Claude Code (Neo), 2026-11-23: Deploy of 1eed288 from the Neo (#789 RF-130, #790 RF-149, #792 RF-241, #793 RF-157). -->
<!-- Claude Code (Neo), 2026-11-24: Round 1124 close: RF-244 (#796) deploy tags, release:status and the deploy-alone guard; the 1eed288 tag backfilled. -->
<!-- Ritmo (Ritmo box), 2026-12-04: Machines line: the Ritmo box may hold the owner's wrangler login and run web deploys; web work is handed to Ritmo (RF-262). -->
<!-- Ritmo (Ritmo box), 2026-12-05: #863 ios-snapshot merged as 72d20b46; production still cc454bc; release:status nothing to ship. -->

**Focus (D26, 2026-11-07):** native iOS and macOS apps on TestFlight first, so the owner's wife uses
them now: M0a iOS on TestFlight, M0b macOS, M1 Spotify in native Live, then native class building
([decision](./decisions.md#d26--native-ios-and-macos-apps-on-testflight-come-first-resolved-2026-11-07);
work is tracked as iOS RF records). Web work below continues as maintenance and production checks.
**Current actionable state:** [RF board](./tasks.md), backed by canonical [task records](./tasks/README.md).
The order of work is [Phases](#phases) below; each phase lists RF records, not a second backlog.
**Main vs production (2026-12-10 Mountain Time)** — `main` at `cdeaee22` and [production](https://ritmofit.studio) (`cdeaee22`) are in sync.
The last deploy put `cdeaee22` live at 11:56 PM MT on December 10 on Worker `7ba06eb4-a8a2-47e3-b0cd-5985eed4cb56` (100%), serving `assets/index-DMrXo1_R.js`. It shipped the Dec 10 evening RF-249 batch: #898 (RF-293), #899 (RF-291), #900 (RF-292) and #901 (RF-294), so nothing is waiting to ship.
Before it, `f8a19309` went live at 12:48 PM MT on December 10, shipping #811 (RF-111), #830 (RF-207) and #827 (RF-119). Six owner-approved releases went out on December 9 and 10: `9df30aee`, `ac3ed0f5`, `e7836517`, `7f3db7b7` and `7411e9a5` on the evening of December 9, then `f330e469` early on December 10. They shipped #884, #882, #885, #883, #888, #887, #890 (RF-280) and #891 (RF-281), with records from #881, #886, #889 and #892.
See [HISTORY](./HISTORY.md) for the [latest deploy tag](https://github.com/steven-crosby/ritmofit-web/tree/deploy/2026-12-11T0656Z-cdeaee2) and verification, and the [temporary maintenance assignment](https://github.com/steven-crosby/ritmofit-ios/issues/113#issuecomment-7452818094) for coverage through the Grok usage reset.
**In flight:** [RF-183](./tasks/RF-183.json) is Blocked on the owner's checks: sign in again after
sign-out (the rest of the native check passed on the simulator, #715), and on web two `expiresAt`
readings from the app's own get-session at least 24 hours apart (first not yet taken). The signed-in
`/auth/session` checks need their own session, not the smoke token, which since 2026-11-23 is the owner's own
browser session ([RF-155](./tasks/RF-155.json)).
**Spotify first (D27, 2026-11-12):** Spotify working and optimized is the music priority; Apple
Music work is parked and Apple Music stays in the app
([decision](./decisions.md#d27--spotify-first-apple-music-work-is-parked-resolved-2026-11-12)). The
Apple Music device checks (RF-128, RF-185, RF-186, RF-187, RF-108) are parked in Backlog and no
longer owed; the Apple Music subscription end no longer sets the order. Spotify development mode
allows 5 allowlisted users (D26), so other instructors cannot use Spotify in Ritmo yet.
**Parity bar (D28, 2026-11-19):** near 1:1 feature and design parity between the native apps and
the web is the priority goal, at Spotify's bar. The Mac matches the web the way Spotify's desktop app
matches its web player, and the iPhone keeps native grammar
([decision](./decisions.md#d28--native-parity-with-the-web-at-spotifys-bar-the-mac-matches-the-web-resolved-2026-11-19)).
The iOS parity matrix measures it. D26's TestFlight order and the web priorities below are unchanged
by it.
**Machines (owner, 2026-12-04):** the Air is retired. The Neo and the Ritmo box (Grok Bot assistant
"Ritmo" on its own cloud Linux machine) may each hold the owner's own `wrangler login`; the owner
signs in on that machine, and every deploy still needs the owner's confirmation first. The current
split: web development of ritmofit-web is handed to Ritmo; Codex agents complete the iOS/macOS app
on the Neo ([RF-262](./tasks/RF-262.json)). The 2026-11-19 record that retired the Air and first put
the login on the Neo is [RF-229](./tasks/RF-229.json)
([record](https://github.com/steven-crosby/ritmofit-ios/issues/113#issuecomment-7032728249)). The
web priorities set under the 2026-11-12 split (owner approved in the Air session, 2026-11-13) still stand: Spotify working end
to end, then Live polish, one RF per PR. Order: [RF-158](./tasks/RF-158.json) (scrub or pause during a
Spotify start), [RF-74](./tasks/RF-74.json) (closes RF-92), [RF-218](./tasks/RF-218.json),
[RF-136](./tasks/RF-136.json) (preflight groups), [RF-130](./tasks/RF-130.json) and
[RF-211](./tasks/RF-211.json) (Live polish), [RF-149](./tasks/RF-149.json) and
[RF-157](./tasks/RF-157.json) (Spotify library depth), then [RF-138](./tasks/RF-138.json) after a design
pass. [RF-167](./tasks/RF-167.json) waits on a non-allowlisted Spotify account to probe. Owner checks
alongside: RF-217, RF-205, RF-148, RF-155. Account security (RF-116, RF-140) is not in this order.
**Next step:** #764, #767, #766 and #768 are deployed (2026-11-21), so the owner checks they need are next:
[RF-211](./tasks/RF-211.json) on iPhone Safari, [RF-224](./tasks/RF-224.json) (preflight groups with a
provider disconnected), and RF-217, which also covers RF-218. In the order above RF-158, RF-74, RF-218 and
RF-136 are Done, RF-211 is For review, and RF-130, RF-149 and RF-157 are Done (rounds 1123 and 1123b, deployed
2026-11-23 in `1eed288`); next to build is [RF-138](./tasks/RF-138.json) after a design pass. The rounds' follow-ups are
RF-239, RF-240, RF-242 and RF-243 (Backlog). Round 1124's: [RF-245](./tasks/RF-245.json) (the first real tagged
deploy; its backfill is done), RF-246 and RF-247 (Backlog).
Follow-ups from the 2026-11-13 reviews are RF-221 to RF-225 (Backlog). Owner checks on production:
[RF-130](./tasks/RF-130.json): a glance at Cue-by-Cue's Next song line at a song's last cue.
[RF-149](./tasks/RF-149.json): Load more past 200 real likes in the class editor.
[RF-238](./tasks/RF-238.json): Continue with Apple on ritmofit.studio/sign-in reaches Apple's sign-in page.
[RF-217](./tasks/RF-217.json): Spotify stays playable past the
hour and asks to reconnect only for a dead grant (desktop Chrome, three steps). iPhone feel pass on a Spotify class: the Live
timeline [RF-188](./tasks/RF-188.json) (tap to track start, drag then lift, a long still hold).
[RF-205](./tasks/RF-205.json): Spotify ▶ on desktop. [RF-172](./tasks/RF-172.json): the owner
decides whether SoundCloud ▶ alone closes it while Apple Music is parked. Spotify liked songs load in
production for the owner account (playlists and playback not rechecked; [RF-92](./tasks/RF-92.json)).
RF-134's live labels are still unchecked.
**Open owner decisions:** whether Live stops showing "No BPM set" on every cue
([RF-168](./tasks/RF-168.json)); the review queue (RF-91, RF-93, RF-94, RF-96, RF-16, RF-23, RF-32);
whether [RF-80](./tasks/RF-80.json) is cancelled or rescoped after RF-124's root cause; the native
sign-out Origin design ([RF-180](./tasks/RF-180.json)); Live finish placement (see Backlog).

## Phases

<!-- Claude Code, 2026-10-29: Owner-approved phased plan (session 2026-10-29). -->

> **D27 (2026-11-12):** Phase 1's Apple Music records are parked and Spotify comes first. The new
> phase order is the owner's to set; until then, read this table as the 2026-10-29 order with
> Phase 1's Apple Music items paused.

Ordered by the Apple Music window, then by the audit's P0s. A phase lists records; each record's
status, acceptance and next action stay canonical. Agents still need the owner's Ready, a brief or a
direct ask before starting one.

| Phase | Target | Records | Why this order |
| --- | --- | --- | --- |
| 0. Land what is in flight | this week | Done 2026-10-29: #657 deployed, [RF-124](./tasks/RF-124.json) and [RF-29](./tasks/RF-29.json) closed, #658 merged. Open: #654. [RF-131](./tasks/RF-131.json) answered 2026-10-31 | Clears the P1 playback fix and unblocks the UX P0s |
| 1. Apple hardening | by ~2026-11-20 | Done 2026-10-30: [RF-132](./tasks/RF-132.json), [RF-123](./tasks/RF-123.json). Open: [RF-108](./tasks/RF-108.json), [RF-128](./tasks/RF-128.json) and [RF-147](./tasks/RF-147.json) (Ready, one lane), [RF-125](./tasks/RF-125.json), [RF-121](./tasks/RF-121.json), [RF-136](./tasks/RF-136.json), [RF-126](./tasks/RF-126.json) (incl. desktop Safari) | Needs a live Apple subscription |
| 2. Trust and truth | after RF-131 | [RF-133](./tasks/RF-133.json), [RF-134](./tasks/RF-134.json), [RF-135](./tasks/RF-135.json) and [RF-137](./tasks/RF-137.json) (both Done 2026-10-31), [RF-165](./tasks/RF-165.json), [RF-166](./tasks/RF-166.json), [RF-129](./tasks/RF-129.json) (absorbs RF-139), [RF-138](./tasks/RF-138.json), [RF-145](./tasks/RF-145.json) | The audit's main theme; mostly web |
| 3. Spotify | when the `403` is resolved | [RF-92](./tasks/RF-92.json) (with [RF-74](./tasks/RF-74.json)), [RF-16](./tasks/RF-16.json), [RF-167](./tasks/RF-167.json) (RF-131 decision 6) | Blocked by the developer-app allowlist |
| 4. Beta-expansion gate | before inviting more instructors | [RF-116](./tasks/RF-116.json) → [RF-140](./tasks/RF-140.json) (self-service deletion, D22), the D22 provider-terms review | Required before expansion |
| 5. Polish | fill-in | [RF-141](./tasks/RF-141.json), [RF-142](./tasks/RF-142.json) (absorbs RF-73), [RF-143](./tasks/RF-143.json), [RF-144](./tasks/RF-144.json), [RF-146](./tasks/RF-146.json) | Copy, accessibility, benchmark triage |
| Background | between phases | [RF-100](./tasks/RF-100.json) (Ready), [RF-87](./tasks/RF-87.json), RF-101–RF-106, RF-109–RF-115, RF-117–RF-120, [RF-127](./tasks/RF-127.json) | Small hardening (mostly P3; RF-87 and RF-115 are P2) |

---

## Legacy focus context

Retained for [RF-96](./tasks/RF-96.json) reconciliation. The dated observations and outstanding
items below are historical inputs, not a second execution queue or current authorization.

_Last updated 2026-10-27 (Cursor). Deployed tree was `535e61a` at that observation. Worker `24cdedc9-8103-417c-a502-23b0846c0967`. [#637](https://github.com/steven-crosby/ritmofit-web/pull/637) (better-auth 1.7.14) and [#636](https://github.com/steven-crosby/ritmofit-web/pull/636) (iOS Safari FairPlay probe without `WebKitMediaKeys`) are live. [#636](https://github.com/steven-crosby/ritmofit-web/pull/636) subsequently failed the recorded iPhone check; see RF-29. Rollback is Worker `df90f169-a51d-4476-bb9a-d4fbf6ab3663`. Apple 5:18 debugging stays tabled; Spotify stayed tabled at that observation (reopened by the owner on 2026-10-28)._

- **Focus:** music-led Phase 1 ([D24](./decisions.md#d24--music-drives-creation-and-instruction-until-the-instructor-chooses-otherwise-resolved-2026-09-30)) — reliable Apple Music Live playback, desktop Cycle/Pilates first, then iPhone. Spotify was tabled here; the owner reopened it on 2026-10-28.
- **Production:** deploy on 2026-10-27 at 2:06 PM MT (2026-10-27T20:06:15Z): Worker `24cdedc9-8103-417c-a502-23b0846c0967`, tree `535e61a`. [#637](https://github.com/steven-crosby/ritmofit-web/pull/637) (better-auth 1.6.25 → 1.7.14, `2bd73e0`) and [#636](https://github.com/steven-crosby/ritmofit-web/pull/636) (FairPlay probe on iOS Safari without `WebKitMediaKeys`) are in that tree. [#636](https://github.com/steven-crosby/ritmofit-web/pull/636) subsequently failed the recorded iPhone check; see RF-29. Rollback Worker `df90f169-a51d-4476-bb9a-d4fbf6ab3663` (`bf31706`). SPA `assets/index-CClNobxY.js` (was `assets/index-DvFKqouw.js`); CSS `assets/index-DGcMUSRx.css` unchanged. No migration applied. [HISTORY](./HISTORY.md).
- **Main vs production:** observed 2026-10-27 2:06 PM MT, immediately after deploy: Worker `24cdedc9-8103-417c-a502-23b0846c0967` at 100%, SPA `assets/index-CClNobxY.js` (3/3 cache-busted fetches matched the build), health 200 with `database: true`. Deployed tree was `535e61a` at that observation. [#636](https://github.com/steven-crosby/ritmofit-web/pull/636) is deployed; the later failed iPhone check remains RF-29. This docs record is not in the deployed tree. Remote D1 had no migrations to apply. Rollback target is Worker `df90f169-a51d-4476-bb9a-d4fbf6ab3663`. Since then `main` gained only tooling, docs and tests ([#640](https://github.com/steven-crosby/ritmofit-web/pull/640), [#641](https://github.com/steven-crosby/ritmofit-web/pull/641), [#625](https://github.com/steven-crosby/ritmofit-web/pull/625), [#596](https://github.com/steven-crosby/ritmofit-web/pull/596)); `git diff 535e61a` over `apps`/`packages` touches no runtime file, so no deploy is owed for them.
- **Delivery:** #518 Live short-screen teaching/completion and #519 Builder refresh/Live-return/deletion ownership are live; #520–#526 add evidence/status/cleanup records. The 2026-10-20 deploy of main `9e43307` includes [#527](https://github.com/steven-crosby/ritmofit-web/pull/527) (Live tab keyboard navigation and Hono 4.13.7 → 4.13.11, [GHSA-5r4p-p66f-jhc7](https://github.com/advisories/GHSA-5r4p-p66f-jhc7)), [#528](https://github.com/steven-crosby/ritmofit-web/pull/528) (docs), [#529](https://github.com/steven-crosby/ritmofit-web/pull/529) (class-route access and run-payload contract integration tests), and [#530](https://github.com/steven-crosby/ritmofit-web/pull/530) (2s presentation grace on the Live Waiting for music panel). The 2026-10-21 deploy of main `80b5e0f` ships [#532](https://github.com/steven-crosby/ritmofit-web/pull/532) (preserve untouched clip-end precision, `421d0dc`), [#535](https://github.com/steven-crosby/ritmofit-web/pull/535) (builder failure fallback when an error has no message, `3a1cc3f`), and [#536](https://github.com/steven-crosby/ritmofit-web/pull/536) (Live preflight Exit stays inside the header, `80b5e0f`). Docs records [#531](https://github.com/steven-crosby/ritmofit-web/pull/531) and [#534](https://github.com/steven-crosby/ritmofit-web/pull/534) are in that same tree. The later 2026-10-21 deploy of main `3ffb7e0` ships [#533](https://github.com/steven-crosby/ritmofit-web/pull/533) (prioritize actionable Live preflight checks, `037199a`) and [#538](https://github.com/steven-crosby/ritmofit-web/pull/538) (class summary recovery for a blank load error, `3ffb7e0`). The 2026-10-21 6:10 PM MT deploy of main `4770ab9` ships [#540](https://github.com/steven-crosby/ritmofit-web/pull/540) (fill blank TrackPreview failure alerts). The 2026-10-22 12:39 PM MT deploy of main `2a85509` ships [#543](https://github.com/steven-crosby/ritmofit-web/pull/543) (SegmentBand blank failure lines, `decf9f7`), [#544](https://github.com/steven-crosby/ritmofit-web/pull/544) (TrackSearch blank Add-music failure copy, `910ecc1`), [#549](https://github.com/steven-crosby/ritmofit-web/pull/549) (Live playback blank failure, `968379d`), and [#548](https://github.com/steven-crosby/ritmofit-web/pull/548) (Apple connect blank failure, `2a85509`). Docs records [#541](https://github.com/steven-crosby/ritmofit-web/pull/541), [#542](https://github.com/steven-crosby/ritmofit-web/pull/542), [#545](https://github.com/steven-crosby/ritmofit-web/pull/545), and [#547](https://github.com/steven-crosby/ritmofit-web/pull/547) are in that same tree. The 2026-10-22 3:39 PM MT deploy of main `b644217` ships [#551](https://github.com/steven-crosby/ritmofit-web/pull/551) (authored sections under Class Pulse). Docs record `5edeb78` (the earlier same-day Worker `f559fcca` record) is in that tree and does not change runtime. The 2026-10-22 6:34 PM MT deploy of main `a56e0ee` ships [#553](https://github.com/steven-crosby/ritmofit-web/pull/553) (teaching-order cue list on a builder song) and applies remote migration `0021_rainy_falcon.sql`. Docs record `8541f9e` (the earlier same-day Worker `d5dc04f9` record) is in that tree and does not change runtime. The 2026-10-23 9:05 AM MT deploy of main `a4a021d` ships [#555](https://github.com/steven-crosby/ritmofit-web/pull/555) (stored cue fields on the run payload, `82b5b9d`) and [#556](https://github.com/steven-crosby/ritmofit-web/pull/556) (teach the cue hold on Cue-by-Cue). Docs record `a42c0f1` is in that tree and does not change runtime. No migration was applied. Draft [#546](https://github.com/steven-crosby/ritmofit-web/pull/546) was not deployed. The 2026-10-23 9:57 PM MT deploy of main `4cc4121` ships [#560](https://github.com/steven-crosby/ritmofit-web/pull/560) (patch zod 4.4.3 → 4.6.7 for [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), `003d4b6`; includes regenerated `openapi.json`). Docs [#559](https://github.com/steven-crosby/ritmofit-web/pull/559) (`4cc4121`) and `0f3d18a` ([#558](https://github.com/steven-crosby/ritmofit-web/pull/558), the 2026-10-23 teaching screen deploy record) are in that tree and do not change runtime. No migration was applied. Drafts [#546](https://github.com/steven-crosby/ritmofit-web/pull/546) and [#557](https://github.com/steven-crosby/ritmofit-web/pull/557) were not deployed. [Round handoff](https://github.com/steven-crosby/ritmofit-web/blob/711c54339834b9c7ef3ddff312c9fd3cc744ce4e/ritmofit_dev_plan/handoffs/2026-10-21-r20261021-round-close.md).
- **Technical verification:** the 2026-10-13 preflight completed a fresh 12-surface × 5-width local matrix, native Chrome 200%, dialog inert/focus wrapping/return, Full List/completion/Exit. Eleven production HTTP probes and security headers passed on that build; authenticated QA Builder and narrow prompter-only Live/Exit passed. [Evidence and limits](../docs/audits/deployment-preflight-518-519-2026-10-13/README.md).
- **Human acceptance:** the earlier owner-approved desktop Cycle/Pilates spot-check remains historical ([record](../docs/audits/apple-natural-acceptance-2026-10-09/README.md)). On the 2026-10-13 build, Steven confirmed Apple authorization, audible start and clean natural handover to Bad Romance; a transient Waiting for music panel appeared and cleared. Apple post-Exit silence and all four SoundCloud hearing checks are now confirmed. A separate later Apple recovery at 5:18 was unwitnessed; stability/cause remain open. UI/SDK state, synthetic completion and deployment do not close these checks. Real iPhone Safari remains unverified.
- **Next step:** the owner device retry in [RF-29](./tasks/RF-29.json); confirm the loaded bundle before trying Break Stuff once. No product-code PR or deployment is authorized by this task. Apple 5:18 debugging remains tabled. Spotify was tabled at this observation; the owner reopened it on 2026-10-28.
- **Cleanup:** #520–#523 completed publication branches removed locally/remotely after merge/tree checks. Three superseded root handoffs retired through #523. SoundCloud QA was deleted with its recorded 404; Apple fixture `75b7af90-141f-4f56-b02b-0bdd2c1c9dfe`, investigation handoff and all evidence stay. The completed cleanup handoff is closed and kept to preserve audit links. On 2026-10-19 the local worktrees and local branches for #518 and #519 were removed; neither tree had product files missing from `main`. Their untracked planning briefs were kept outside the repo. The same day, after an explicit owner yes, origin branches `codex/r20261011c-live-short-viewport` (`a06e0e6`) and `codex/r20261011c-builder-refresh-integrity` (`3d7bfd6`) were deleted. The local verification tag, the Apple fixture, and original classes stay. [Close receipt](../docs/audits/session-close-2026-10-13/receipt.json).
- **Owner decisions:** further fixture cleanup separately; Live finish placement, style, and confirmation still open (wording decided 2026-10-24: the live header control reads End Class, same handler, no confirmation); playlist import builds blocks only (decided 2026-10-24, [design](./playlist-import-blocks-design.md); slice A merged as [#572](https://github.com/steven-crosby/ritmofit-web/pull/572) (`88128ef`); slice B, the picker and paste-a-link preview, is draft [#573](https://github.com/steven-crosby/ritmofit-web/pull/573); the 15-song cap is per import, owner 2026-10-25); liveness alerting; F-02/D11. Missing-page and error screens keep `rf-hero-glow` (owner, 2026-10-24). OD-02 resolved: current cue remains the Live hero.

---

## What Ritmo Studio is

Ritmo Studio helps **individual rhythm fitness instructors** build, choreograph, organize, rehearse, and
run their own classes in one continuous creative flow. The current core disciplines are rhythm cycle,
Pilates, and HIIT.

- **Solo-first product:** perfect the individual creator experience until instructors naturally want to
  share, publish, and collaborate. Community features come later because the solo workflow has earned
  them, not because the app assumes them.
- **Native-first product development ([D26](./decisions.md#d26--native-ios-and-macos-apps-on-testflight-come-first-resolved-2026-11-07)):**
  the iOS and macOS apps come first on TestFlight for the owner's household. The web app stays live
  and maintained while native development proceeds on its own schedule.
- **One shared backend:** this repo remains the source of truth for the backend, API contract,
  design tokens, and product decisions. When a native feature needs an API change, the change lands
  here first, followed by a refresh of the native contract snapshot.
- **Creator workstation shell over trusted services (D21):** Spotify, Apple Music, and SoundCloud are the
  reliable music substrate; Ritmo adds the instructor layer — class structure, choreography, rehearsal,
  playback windows, readiness, and Live Mode. Provider libraries are the raw material and class-building
  is the creative layer on top. The app should feel *familiar before it feels specialized*: browse, listen,
  and inspect playlists, then convert curiosity into a class — no single forced creation flow.
- **Simple. Stupid. Swift. (D23):** the first instructor-facing comprehension test. Prefer the defensible
  workflow that makes the instructor think least about the software, within the correctness boundaries in
  [`design principle 0`](../ritmofit_design_system/01-design-principles.md).
- **Private-beta release boundary (D22):** v1 is invite-only and non-monetized for a small instructor
  cohort. Official provider SDK/widget playback remains available alongside a first-class
  prompter-only path. API credentials are technical access, not proof of commercial or in-studio-use
  permission. Re-review provider terms and obtain any required written approval before public launch,
  monetization, or meaningful scale.

**The core product insight:** today instructors build a playlist in Spotify/Apple Music/SoundCloud,
then import it into a separate app (e.g. StructClub) to choreograph, then run it live in a third mode.
That context-switching breaks creative flow. Ritmo Studio's bet: *building a playlist* and *choreographing
a class* are one creative act split by tooling — so **the class IS the playlist plus choreography**,
modeled as a single object from day one.

## Competitive reference

StructClub remains the clearest product reference for rhythm-instructor expectations: fast discovery,
rich class/library presentation, movement-oriented creation paths, and a confident live-running surface.
Ritmo Studio intentionally diverges where provider constraints require it: playback may be controlled inside
Ritmo Studio only through official provider SDKs/widgets, while providers still own the audio stream and
availability. StructClub includes community/sharing concepts, but Ritmo Studio's current improvement target
is the solo creator loop: planning, music selection, choreography, organization, rehearsal, live prompting,
and provider-authorized playback as one instructor workflow. The old point-in-time StructClub audit and the completed launch gate are archived for provenance
([`archive/`](./archive/README.md)).

---

## ⚠️ Hard constraints — read before designing ANY music feature

These are platform/legal realities, not preferences. Full reasoning in [`music-providers.md`](./music-providers.md).
If a feature seems to require breaking one, **stop and flag it** — don't design around it.

1. **No BPM from Spotify.** Spotify deprecated the audio-features (tempo) endpoint for new apps in
   **November 2024**. BPM is **manual entry** in M1 (`tracks.display_bpm`, optional per-class override);
   an optional third-party BPM provider may come later. Never build against Spotify BPM.
2. **Official provider playback only; no mixing / crossfade.** Ritmo Studio may control playback through
   official Spotify, Apple Music, and SoundCloud SDKs/widgets. It never downloads, proxies, re-hosts,
   mixes, beatmatches, or crossfades provider audio.
3. **No caching of audio or platform-derived data.** We store **references** (provider IDs/URIs) and
   **our own** metadata (classes, cues, moves, intensity, timeline, manual BPM) — never audio.

> Always re-verify provider API terms before each music milestone — they change.

---

## Locked decisions

| Area | Decision |
|---|---|
| Surface model | **Solo-first, native-first** — the iOS and macOS apps (one SwiftUI app) come first, on TestFlight for the owner's household; the web app stays live and maintained, and the backend and contract stay in this repo (D26, superseding D20's web-first; D18 parity gate paused) |
| Product frame | **Creator workstation shell over trusted music services** — providers (Spotify/Apple/SoundCloud) are the substrate; Ritmo adds the instructor layer; provider libraries are raw material and class-building is the layer on top; familiar before specialized (D21) |
| Platform | **Cloudflare-native** — Workers (API) + D1 (database) + the SPA served as Workers static assets from the **same Worker/origin** as the API (no separate Pages site, single origin) |
| Account system | We own the `users` table; auth providers only verify identity |
| Auth | **Better Auth** on Workers + D1 (email, Apple, Google). Sessions in our D1. |
| Backend framework | **Hono** (TypeScript) on a Worker; REST surface documented with OpenAPI |
| Database | **Cloudflare D1** (SQLite); **Drizzle** ORM + migrations |
| Validation / contract | **Zod** schemas + inferred types in `packages/shared`, consumed by API and web |
| Web frontend | **React + Vite + TypeScript** (SPA, no SSR) + Tailwind w/ Ritmo Studio design tokens |
| iOS and macOS | One native SwiftUI app for iPhone and Mac, separate repo (`ritmofit-ios`); consumes the same backend via the OpenAPI contract |
| Repo shape | **Monorepo**: `packages/shared`, `apps/api`, `apps/web` (add packages only when earned) |
| Track identity | **Provider-agnostic** `track` + many `track_provider_ids` |
| Teams | **Dormant scaffolding** (`team_memberships`); preserve schema/routes, but do not surface or expand team workflows now |
| Class ownership | A class belongs to **one user**; sharing scaffolding exists but is deferred from the current product |
| Cues vs Moves | **Separate concepts**, both anchored to a `class_track` by `anchor_ms` |
| Moves library | Global `moves` seed + `user_moves` custom language; placements reference them |
| Time encoding | **Milliseconds everywhere** (`anchor_ms`, `start_offset_ms`, `duration_ms`) |
| iOS live contract | A versioned **`GET /classes/:id/run-payload`** — one request runs a class |
| Playback | **Provider-authorized only** (D19) — official SDKs/widgets (Spotify Web Playback SDK, MusicKit on the Web, SoundCloud Widget API); providers own the audio stream, Ritmo Studio owns the class timeline and playback windows |

Rationale + named tradeoffs for each: [`decisions.md`](./decisions.md).

---

## Working agreement for AI assistants

1. **Follow [`../AGENTS.md`](../AGENTS.md)** — it is canonical, including "Working Agreement" (plan →
   confirm before substantial work) and "Session Workflow" (start-session → plan → PR → close-session
   → handoff; lanes never merge).
2. **Respect the hard constraints above.** Never cache audio, pull Spotify BPM, or mix audio in-app.
3. **The shared package is the contract.** Entity shapes live once in `packages/shared`; don't
   redefine them in `apps/api` or `apps/web`.
4. **Centralize authorization.** One `requireAccess` helper, not scattered checks. D1 has no
   row-level security, so the app-level gate is the *only* gate — see [`authorization.md`](./authorization.md).
5. **Verify product/platform facts.** Provider APIs and auth pricing change; check current docs over
   training data.

---

## Milestones (headline)

Backend **M1–M4 are complete and deployed**, the web launch gate is complete, and the app is live at
`https://ritmofit.studio` (one Worker, single origin). Provider-authorized playback is complete for all
three providers (2026-07-06). The active track is the solo creator loop (D20/D21) and, within it,
music-led Phase 1 (D24). Community surfaces are dormant scaffolding, not active product.

- **M1 ✅ Auth + class/cue data model** — schema-complete, routes-lean, versioned run-payload.
- **M2 ✅ Music-provider integration** — SoundCloud, Spotify, Apple Music catalog adapters; the shared
  provider-capability matrix hides unsupported account-specific capabilities.
- **M3 ✅ Live mode + run-payload hardening.**
- **M4 ✅ historically, now dormant: Explore / sharing** — routes and schema remain; Teams, Sharing,
  Publish, and Explore stay hidden (D20).
- **Web Launch Readiness ✅** — gate and deferrals archived in
  [`archive/web-launch-readiness.md`](./archive/web-launch-readiness.md); full milestone definitions in
  [`archive/milestones.md`](./archive/milestones.md).

---

## Index

| File | Purpose |
|---|---|
| [`tasks.md`](./tasks.md) / [`tasks/`](./tasks/README.md) | Generated RF board / canonical actionable task records |
| [`handoffs/`](./handoffs/README.md) | Session restart context and dated observations; link RF records for current actionable work |
| [`HISTORY.md`](./HISTORY.md) | Dated build/deploy/verification log (PRs, Worker versions, migrations), newest first |
| [`decisions.md`](./decisions.md) | Every locked decision with rationale + tradeoffs |
| [`music-led-instructor-workflow-plan.md`](./music-led-instructor-workflow-plan.md) | D24 phased plan: connection/playback reliability → mobile teaching clarity → Builder speed/rehearsal |
| [`instructor-class-score-blueprint.md`](./instructor-class-score-blueprint.md) | Owner-approved class-building UX direction: run of show, optional precision score, timed exercise steps |
| [`class-template-handoff.md`](./class-template-handoff.md) | Settled scaffold/recipe rules for class templates (a product spec, not a session handoff) |
| [`class-scaffold-contract.md`](./class-scaffold-contract.md) | Cross-lane contract for class scaffolds and the Classes home |
| [`playlist-import-blocks-design.md`](./playlist-import-blocks-design.md) | Decided playlist-import block policy (2026-10-24); implementation not started |
| [`architecture.md`](./architecture.md) | Cloudflare-native stack, repo layout, data flow, deployment |
| [`schema.md`](./schema.md) | Current data model (D1/SQLite): tables, columns, relationships |
| [`api.md`](./api.md) | REST surface, run-payload, auth, error conventions |
| [`authorization.md`](./authorization.md) | The ownership + sharing access model (app-level gate) |
| [`music-providers.md`](./music-providers.md) | The three hard constraints; BPM/playback strategy |
| [`provider-playback-implementation.md`](./provider-playback-implementation.md) | As-built player architecture for all three provider adapters, Live preflight/auto-advance, Builder preview |
| [`editing-granularity-scoping.md`](./editing-granularity-scoping.md) | As-built trim / beat-snap / free-placement; the granularity boundary (D13) |
| [`deployment-runbook.md`](./deployment-runbook.md) | Production deploy + rollback/recovery, secrets matrix, smoke checks |
| [`prod-fixture-hygiene.md`](./prod-fixture-hygiene.md) | Naming/tagging and cleanup of `[QA]` fixtures created in production |
| [`conventions.md`](./conventions.md) | Code style, naming, env, wrangler/D1, git, testing |
| [`glossary.md`](./glossary.md) | Domain terms (cue, move, class_track, share, etc.) |
| [`web-ios-parity.md`](./web-ios-parity.md) | Paused web ↔ iOS parity record (sync context, not a current gate; D20) |
| [`archive/`](./archive/README.md) | Superseded docs (overview, milestones, launch readiness, Classes-home proposal) and the retired remote maintenance loop |
| [`../agent-prompts/README.md`](../agent-prompts/README.md) | Session workflow prompts: start/close-session, parallel rounds, templates, audit packs |

---

## Backlog / Open Items

Curated forward work. Shipped detail and evidence live in [`HISTORY.md`](./HISTORY.md); the
2026-10-06 entry there preserves the narrative this section replaced.

**Music-led workflow (D24) — active.** Phase 1 (1A connection recovery, 1B music-authoritative Live
clock, 1C truthful preflight with explicit Apple browser authorization) shipped 2026-10-02 (#478).
Remaining for Phase 1 acceptance: production natural boundaries and full uninterrupted classes
(see Now), audible output, iPhone Safari behavior, and interruption handling; scenarios in the
[acceptance record](../docs/audits/music-led-phase-1-acceptance/README.md). Later phases await owner
approval.

**Playlist → class → Live — decided 2026-10-24.** Playlist import builds blocks only: one block per
song, source order, no generated cues, notes, or teaching content. The first block is warm-up and the
last block is cooldown. Importing into an empty Classes template replaces those scaffold blocks.
Over 15 songs in one import, the instructor picks a source-ordered subset before the class or the
import is written; the import never silently truncates. The 15-song cap is per import (owner,
2026-10-25): it counts only the songs in that `songBlocks` request. Tracks already on the class do
not count, so a class with 10 tracks may import 15 more. Manual add is uncapped, per-batch cost is
what matters for performance, and the picker does not compute remaining slots. The cap is playlist
import only: search, manual add, and Songs-by-Move copy stay uncapped. Paste-a-link uses the same
blocks, labels, scaffold replacement, and picker. More than 100 occurrences is a 422 with no write,
and the provider fetch stops as soon as the count exceeds 100. The preview times out after 8 seconds
with a retryable error and no partial write. A 100-song link should open the picker in under 2
seconds. Design: [`playlist-import-blocks-design.md`](./playlist-import-blocks-design.md). Slice A
(the `songBlocks` commit) merged as [#572](https://github.com/steven-crosby/ritmofit-web/pull/572)
(`88128ef`). Slice B (picker, paste-a-link preview, scaffold labels) is draft
[#573](https://github.com/steven-crosby/ritmofit-web/pull/573). Evidence:
[desktop audit 2026-10-03](../docs/audits/playlist-to-live-2026-10-03/coverage.md).

**Class-building direction.** The [class-score blueprint](./instructor-class-score-blueprint.md)
proposes a 20-minute HIIT interaction prototype and contract proposal as its first slice; it does not
authorize implementation. Recipe/scaffold rules: [`class-template-handoff.md`](./class-template-handoff.md).

**Instructor benchmark gaps (2026-09-29)** — findings only, to be triaged into records by
[RF-146](./tasks/RF-146.json); evidence in
[`docs/audits/instructor-benchmark-2026-09-29/evidence/`](../docs/audits/instructor-benchmark-2026-09-29/evidence/README.md):

- Verify Apple Music from web Live on a real iPhone for a full class (Bluetooth output, screen
  locked/unlocked, one notification). The result decides web Live vs native iOS Live on the phone.
- Ask the instructor what Struct Club's Live "Open" intensity means and where she sees a
  beats-remaining count.
- (P0) portrait-first glance screen; (P0) a class that finishes hands-free after one playback error;
  (P1) cue plus per-cue note (schema change); (P1) beats-to-next-cue count; (P1) builder speed — mark a
  cue at the playhead, copy a routine between songs; (P1) real rehearse mode; (P2) discipline-specific
  effort words in Live.

**SPC-09 — provider permission vs provider error.** Design the API signals that separate a permission
failure from a provider error before adding UI states (Studio Pulse Check; ledger:
[`run-decisions.md`](../docs/audits/studio-pulse-check-2026-09-13/run-decisions.md)). Replaced as the
next focus by Phase 1 (2026-09-30); tracked as [RF-145](./tasks/RF-145.json).

**Spotify — reopened (owner, 2026-10-28).** It was tabled on 2026-10-02 until Apple Music UI/UX and
Live playback were hardened. The family now has Spotify Family. The Apple Music subscription ends
around 2026-11-27, so Apple hardening and Apple device checks come first in that window. Known issue
on resume: the connected account is rejected by the Spotify developer app ("The user is not
registered for this application"), so every Spotify Web API call returns `403`.

**Open owner decisions:**

- Live finish control: wording decided (owner, 2026-10-24). The live header button reads “End Class”
  before and after the class ends, with the same handler and no confirmation. Finished-class copy is
  the screen-reader line “That's the class — great ride.”, the run-state label “Class complete” (the
  ` · Track n of total` suffix stays), compact status still “Complete”, and the music rail “Last song
  done” when playback has ended. Placement, style, and whether End Class confirms are still open. On
  the last track, disabled Next leaves no separate nearby early-finish control. Owner feedback from
  the 2026-10-11 attended Cycle spot-check; routed from INBOX at close.
- Alerting half of playback liveness (the observer still observes only; never alerts or calls `fail()`).
- F-02: D11 `createPattern` remains unconfirmed
  ([design-audit ledger](../docs/audits/claude-design-audit-2026-07-24/run-decisions.md)).

**Decided (owner, 2026-10-24):** missing-page (`NotFound.tsx`) and error (`ErrorBoundary.tsx`) screens
keep `rf-hero-glow`. OD-01 removed that warmth from sign-in only. No further glow change.

**Pending live verification (non-blocking):**

- Round-9 provider checks: real SoundCloud/Apple catalog playlist-URL imports and the Apple
  library-link `400`.
- Live-site SoundCloud audio: accept the PWA refresh and repeat audible Preview + Live pause/resume
  once against a real public SoundCloud track.

**Deferred (owner decision):**

- **Google sign-in** — `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` unprovisioned; Google is excluded
  from the Login UI. Activation steps in `deployment-runbook.md` (deferred 2026-06-28).
- **Automatic BPM lookup (GetSongBPM)** — adapter built; `GETSONGBPM_API_KEY` not provisioned, so
  `POST /tracks/:id/bpm-lookup` returns `503`. Activate with `wrangler secret put GETSONGBPM_API_KEY`
  (deferred 2026-06-28).
- **Community surfaces** (Teams, Sharing, Publish, Explore, invites, collaborators, public class pages,
  social discovery, share links, Explore merchandising) — deferred until the owner reopens them (D20).
- **Cues vs notes split** — resolved as *don't split*; if anchored per-moment notes are ever needed,
  add a `kind` discriminator to `cues` ([archived decision](./archive/cues-vs-notes-decision.md)).

**Landed reference (not current work):** the 2026-07-24 design-audit implementation (six slices,
shipped 2026-07-27; [kickoff](../docs/audits/claude-design-audit-2026-07-24/IMPLEMENTATION-KICKOFF.md))
and the Studio Pulse Check batches 1–3 (shipped through 2026-09-19; ledger above). #470's v2 recipes
are deployed: a Worker rollback below `dd9a27e9` is unsafe once any v2-recipe class exists.
