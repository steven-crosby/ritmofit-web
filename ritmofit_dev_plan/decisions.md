# Decisions

Every locked decision, why it was made, and what we traded off. If you're considering changing one,
read the rationale first — several were chosen to avoid expensive retrofits. Where this synthesis
resolved a disagreement between the two source drafts, that's called out as **[Resolved]**.

---

## D1 — We own the account system

**Decision:** The backend has a canonical `users` table; Apple/Google/email are purely
identity-verification methods.

**Why:** An instructor needs one stable identity across iOS and web, and across playback providers.
Provider-agnostic *tracks* only make sense if the *account* is provider-agnostic too. With Better Auth
storing its tables in **our D1**, "owning the users table" is literal — not synced from an external
auth SaaS via webhook.

---

## D2 — Cloudflare-native platform: Workers + D1 + Workers static assets  **[Resolved]**

**Decision:** The API is a **Hono app on a Cloudflare Worker**; the database is **Cloudflare D1**
(SQLite); the web SPA is served as **Workers static assets from the same Worker as the API** (single
origin). *(Original plan considered a separate Cloudflare Pages site; in production we instead serve the
built SPA from the API Worker — `[assets]` in `wrangler.toml` with `run_worker_first=["/api/*"]` — so
SPA and API share one origin and the session cookie stays first-party. No separate Pages site.)*

**Why:**
- `ritmofit.studio` is already on Cloudflare DNS; staying on one platform keeps DNS, compute, DB, and
  static hosting in one account with one deploy story.
- **D1 binds directly to the Worker** — no connection-pooling or driver-over-HTTP problem. (This is the
  deployment gap the Postgres alternative left open: a Worker talking to managed Postgres needs
  Hyperdrive or a pooler. D1 sidesteps it entirely.)
- Lowest latency (DB co-located with compute at the edge), generous free tier, one vendor to reason
  about for a small team.

**Tradeoff considered — and how we cover it:** The Postgres/Supabase alternative would have handed us
managed Sign in with Apple (token rotation, private-relay emails) for free. By going CF-native we take
auth on ourselves — so we **do not hand-roll it**: we use **Better Auth** (D2a) which handles the
Apple/Google token dance on Workers+D1. We also lose Postgres niceties (RLS, richer SQL); the sharing
**union query** is simple enough in SQLite (see [`authorization.md`](./authorization.md)), and the
absence of RLS just means the app-level authz helper is the single gate — which we wanted anyway.

---

## D2a — Better Auth for the auth layer  **[Resolved]**

**Decision:** Use **Better Auth** with its D1/Drizzle adapter for email, Apple, and Google sign-in;
sessions and OAuth account links live in our D1.

**Why:** Sign in with Apple is the most expensive thing to get wrong (token rotation, private-relay
email handling) and the most common place hand-rolled auth breaks. Better Auth is Workers-compatible,
stores its tables in our own database (satisfying D1), and keeps us off external auth SaaS. If Better
Auth ever proves to be friction on Workers, the fallback is a minimal custom session system (hashed
session tokens in D1, secure HTTP-only cookies) — but we try the managed-library path first.

**Tradeoff:** A dependency in the auth-critical path. Accepted, because the alternative (hand-rolling
Apple token rotation) is riskier than the dependency.

---

## D3 — TypeScript everywhere (backend + web), Hono + Drizzle + React/Vite

**Decision:** One language across backend and web. Backend = Hono on a Worker. ORM = Drizzle. Web =
React + Vite SPA. Monorepo with a shared package.

**Why:**
- Shared types: `Class`, `Cue`, `Move`, `TrackRef` defined once in `packages/shared`, used by API and
  web. For a small team this roughly halves the mental surface area.
- **Hono over tRPC:** iOS (Swift) is also a client and can't consume tRPC ergonomically. A plain
  REST/OpenAPI surface gives both clients a documented contract. Hono is lightweight and a first-class
  Workers citizen.
- **Drizzle over Prisma:** TypeScript-native, generates readable SQL, drops to raw SQL when the
  timeline/sharing queries get gnarly, and has a clean D1 driver.
- **Vite SPA, not Next.js:** the planning tool sits behind a login; no SSR needed; a plain SPA is
  simpler and deploys as static assets on Cloudflare.

**Tradeoff named:** iOS (Swift) and this backend (TypeScript) don't share code — iOS consumes the
generated OpenAPI spec and maintains its own types. Unavoidable with a native client; explicit, not a
problem.

---

## D4 — Provider-agnostic tracks

**Decision:** A `track` is the abstract song; `track_provider_ids` attaches one row per provider
(Spotify / Apple Music / SoundCloud) with that provider's ID and optional URI.

**Why:** Supports "play through whichever app the instructor opens live." The same song resolves to a
Spotify URI at one studio and a SoundCloud URL at another. Schema-modeled in M1 (cheap now, painful to
retrofit) even though provider *API calls* are M2.

**Tradeoff:** More join complexity up front and a same-song matching problem later. Accepted.

**M1 ownership (resolved in audit):** tracks are a **per-user library**, not global singletons — `tracks`
carries `owner_user_id` and only the owner may edit a track. This avoids the multi-tenant footgun where
one user editing a shared global track silently mutates another user's class. Because tracks are
hand-entered in M1 with no provider IDs to match on, **duplicates across users are accepted**;
**cross-user track identity / ISRC dedup is deferred to M2**, when provider IDs give a stable matching
key. Provider-agnosticism is still modeled now (`track_provider_ids`); only *de-duplication* waits.

---

## D5 — Teams are many-to-many

**Decision:** `team_memberships` join table; a user belongs to many teams, a team has many users.

**Why:** Instructors freelance across studios. Cheap to model now, expensive to retrofit. **Schema in
M1; team/membership routes built later in the milestone** (routes-lean — see D9).

**Current product status (2026-07-05):** D20 keeps this scaffolding but makes Teams dormant. Do not
surface, polish, or expand team workflows unless the owner explicitly reopens community/collaboration
work.

---

## D6 — Classes belong to one user; sharing is layered (Google Drive model)

**Decision:** A `class` has exactly one `owner_user_id`. Access for others comes from a separate
`shares` table, which targets a single user *or* a whole team.

**Why:** Ownership stays simple and unambiguous (always one owner). Sharing is additive and revocable
without touching ownership — like sharing a Drive file. Cleaner than "classes live in team libraries."

**Tradeoff:** "List my classes" becomes a union (owned ∪ shared-directly ∪ shared-via-team). Fine at
our scale; a deliberate query shape in [`authorization.md`](./authorization.md).

**Current product status (2026-07-05):** D20 keeps this access scaffolding but removes sharing from the
current user-facing product. The solo library should feel owned and personal; old share rows may remain
reachable through backend scaffolding, but agents should not build new sharing UX now.

---

## D7 — Cues and Moves are separate, anchored per-class

**Decision:** `cues` and `class_track_moves` are distinct tables. Both attach to a `class_track` (a
track *in a class*), not to the global `track`. Both anchor to `anchor_ms` (+ optional beat/bar).

**Why:** Choreography depends on class context — the same song can have different cues in two classes.
Anchoring to `class_track` reflects how instructors actually work.

**Fork to be aware of:** because choreography lives on `class_track`, reusing a track in another class
does **not** auto-carry its cues/moves. "Copy a track across classes *with* its tags" is an explicit
**copy operation** (`POST /class-tracks/:id/copy`), not a side effect. Making choreography global to a
track would be a real schema change — revisit deliberately.

---

## D8 — Moves library (global + user) vs move placements  **[Resolved]**

**Decision:** Reconcile the two drafts' different "move" models into two layers:
- **Library** — `moves` (global seed: Climb, Sprint, Jog, Tap Back, Push, Recovery, … — full seed list in `schema.md`) + `user_moves`
  (a user's custom moves / personal coaching language, optional `base_move_id` → `moves`).
- **Placement** — `class_track_moves` is a *timeline instance* on a `class_track` (anchored by
  `anchor_ms`, optional intensity) that references a library move (`move_id` or `user_move_id`) or
  carries a freeform name.

**Why:** One draft treated "move" as a reusable named exercise (a library the picker pulls from); the
other treated it as a timeline marker. Both are real and the product needs both — the design system's
MovePicker shows "global moves first, user moves second," and the timeline shows placed move markers.
Custom user language ships from v1 because instructors have personal phrasing.

**Tradeoff:** Two tables where a naive model has one. Worth it: the library enables reuse and the
picker; the placement enables the timeline. `cues` stay separate (coaching prompts with text + color),
visually distinct from move markers on the timeline.

---

## D9 — M1 is schema-complete but routes-lean  **[Resolved]**

**Decision:** Model the expensive-to-retrofit relationships in M1 (provider-agnostic tracks,
many-to-many teams, owner+shares, cues/moves on `class_track`). But **build the routes in
builder-first order**: class + class_track + cues + moves end-to-end (with a **mock-track seam**)
*before* team/membership/share routes.

**Why:** Splits the two source drafts' disagreement at the right seam. One draft front-loaded all
teams/sharing routes in M1; the other deferred teams from the schema entirely. Schema is cheap to get
right now and costly to migrate later — so we keep it complete. Routes/UI are where premature surface
hurts — so we sequence them behind the core builder, which is what actually validates the product.

---

## D10 — Milliseconds everywhere for time  **[Resolved]**

**Decision:** All time-into-a-track and timeline offsets are integer **milliseconds**: `anchor_ms`
(cues/moves), `start_offset_ms` (class_track on the class timeline), `duration_ms` (tracks),
`target_duration_ms` (classes). One draft used seconds for offsets and ms for anchors — we standardize
on ms to avoid unit bugs at the boundary. Wall-clock ms is the provider-independent default; revisit
beat-grid alignment only when the live iOS player needs it.

---

## D11 — BPM is manual; playback is provider-authorized  **[Amended by D19, 2026-07-02]**

See [`music-providers.md`](./music-providers.md). Summary: Spotify BPM is unavailable to new apps
(deprecated Nov 2024), so BPM is hand-entered in M1 (`tracks.display_bpm`, optional
`class_tracks.display_bpm_override`); an optional third-party provider may come in M2. Ritmo Studio may
control playback inside the web app only through official provider-authorized SDKs/widgets. We never
cache audio, derive provider analysis, or treat provider playback as audio we own.

---

## D12 — Versioned run-payload as the iOS live contract  **[Resolved, adopted from the ChatGPT draft]**

**Decision:** Provide `GET /classes/:id/run-payload` — a single, versioned response containing
everything needed to run a class live (class + ordered tracks + provider refs + cues + moves). Hardened
in M3.

**Why:** The iOS live app runs on a bike in a studio, possibly on flaky wifi. Fetching a class as one
self-contained payload beats composing the live view from a dozen granular calls. The granular REST
endpoints still exist for editing; run-payload is the read-optimized live contract.

---

## D13 — Permanent non-goals: no audio ownership, no DAW (provider playback control is explicitly allowed by D19)  **[Amended by D19, 2026-07-02]**

> Original D13 item 1 read "no in-app audio playback / streaming — Ritmo Studio never plays tracks
> itself; it deep-links / hands off to the provider app." **D19** supersedes that half: official
> provider-authorized in-app playback is now allowed. Items 2–4 and the no-audio-ownership boundary
> are unchanged.

**Decision:** The following are **permanent product non-goals** — not "later milestones." They are
ruled out by the music-provider constraints ([`music-providers.md`](./music-providers.md)) and by the
product's purpose (synthesize *planning + choreography* with provider-authorized playback, not own audio
or become a production tool). A feature request that requires one of these should be **declined or
redesigned**, not scheduled.

1. **No Ritmo Studio-owned audio playback / streaming.** Ritmo Studio may control playback through official
   Spotify / Apple Music / SoundCloud SDKs/widgets, but the provider owns the audio stream,
   authorization, subscription checks, and availability. Ritmo Studio never downloads, proxies, caches,
   re-hosts, or serves provider audio. *(music-providers.md #2/#3.)*
2. **No audio mixing / crossfade between tracks.** We do not mix, beatmatch, or crossfade audio.
   Free-placement deliberately **rejects overlaps** for this reason: a class is a single playback
   timeline, and any provider-native gapless behavior remains provider-owned. *(music-providers.md #2.)*
3. **No destructive audio editing.** "Trimming" sets a per-class **playback window**
   (`clip_start_ms` / `clip_end_ms`), never an edit to the source file; there is no waveform/DSP layer.
   Ritmo Studio is not a DAW — the editing-granularity work (trim / beat-snap / free placement) raises
   *choreography* control, and stops short of audio production on purpose
   (see [`editing-granularity-scoping.md`](./editing-granularity-scoping.md)).
4. **No in-app audio analysis / decoding pipeline.** We do not decode or analyze audio to derive
   tempo/beat data. BPM is **manual** (`display_bpm` / `display_bpm_override`) or, optionally, from a
   dedicated third-party tempo service (M2); the beat grid's downbeat is **hand-marked**
   (`beat_anchor_ms`). *(music-providers.md #1/#3.)*

**Why:** These aren't backlog items waiting for capacity — they're platform/legal realities
(provider terms) and a scope boundary (provider playback control vs. audio ownership/production).
Listing them as locked decisions stops each one from being re-proposed as "just one more feature" and
keeps the build honest about what Ritmo Studio is.

**Revisit only if** the underlying provider terms materially change (e.g. a license that permits
first-party hosting, mixing, or derived audio), in which case treat it as a new, deliberately-scoped
initiative — and update [`music-providers.md`](./music-providers.md) first. Adjacent capabilities that
are *not* ruled out: official provider-authorized in-app playback
([`provider-playback-implementation.md`](./provider-playback-implementation.md)), beat-snapping a
dragged track start, carrying `timeline_mode` through whole-class copy, and per-track time signatures.

---

## D14 — RPM (cadence) + Holds per track  **[Resolved 2026-06-24, from the mockup-parity audit]**

**Decision:** Model **RPM** (pedal cadence) and **Holds** per track, surfaced on builder track rows and
the Live HUD (the mockup shows "118 RPM · 3 Holds" per row). RPM is a **manual per-track field**, kept
**distinct from BPM** — cadence ≠ music tempo (an instructor may pedal at half-time), so it is not
derived from `display_bpm` (cf. D11).

**Why:** Cadence is core spin-instructor language; the audit found prod models only BPM. The owner
chose to add it.

**Tradeoff:** New schema field(s) + builder/Live UI + a run-payload addition. The **Holds**
sub-question (derived count vs. manual field) was **settled as Option B — a manual per-track
`hold_count`** (null = unset, `0` = "no holds"), shipped end-to-end (schema, shared contract,
run-payload; PR #110). Keep RPM and BPM visually distinct so they're never conflated.

---

## D15 — Public marketing landing page  **[Resolved 2026-06-24]**

**Decision:** Build a public **marketing landing** at `/` (mockup `marketing.html`); sign-in becomes
secondary. Signed-out users see the landing, not the Login form directly.

**Why:** The owner wants a public front door for traction. (At decision time the signed-out gate in
`App.tsx` rendered `<Login>` straight away; the landing has since **shipped** —
`apps/web/src/components/MarketingPage.tsx`, the signed-out front door at `/`.)

**Tradeoff / note:** A marketing page wants SEO/pre-render, which lightly tensions with **D3** ("Vite
SPA, no SSR — the tool sits behind a login"). Resolve by **pre-rendering / serving the landing route as
static** (the Worker already serves static assets) rather than adopting full SSR/Next. Expands the
client routing + the signed-out branch in `App.tsx` (`KNOWN_PATHS`).

---

## D16 — Save model: auto-save + status indicator (not staged)  **[Resolved 2026-06-24]**

**Decision:** Keep **silent auto-save** (the current optimistic-write model) and add a subtle
**saving/saved status indicator**. Do **not** adopt the mockup's staged Save/Discard.

**Why:** Auto-save is lower-friction and already implemented across the builder's many independent
writes; an indicator delivers the mockup's "CLASS SHAPE SAVED" reassurance without a builder-state
rework.

**Tradeoff:** Needs one lightweight global save-status signal the per-field writes feed into; minor.

---

## D17 — Intensity vocabulary = spin zones (Build/Push/Attack/All Out)  **[Resolved 2026-06-24]**

**Decision:** Adopt **zone vocabulary** for the five intensity levels, matching the current mockups:
**Z0 None · Z1 Build · Z2 Push · Z3 Attack · Z4 All Out**. This is **display-layer only** — keep the
enum `none/easy/mod/hard/all_out` (`packages/shared` + DB) **unchanged** (no migration); change
`INTENSITY_LABEL` in `IntensityReadout.tsx` and optionally surface the `Z0–Z4` number. Supersedes both
the prod effort labels (easy/moderate/hard) and the design-system "movement" labels
(Arrival/Rise/Drive/Recover/Release).

**Why:** Spin-native and evocative; aligns prod to the latest mockups. The owner's call among three
competing vocabularies that had drifted apart.

**Tradeoff:** Backward-compatible (labels only). Pairs with flipping the intensity control from a
raw-enum dropdown to a labeled **segmented control** (mockup-parity backlog), and updating the design-system
rhythm/intensity doc to name the zones canonically.

---

## D18 — "Spotify for instructors": full surface parity (web ↔ iOS)  **[Resolved 2026-06-24; superseded for current planning by D20, 2026-07-05]**

> **Current status:** D20 pauses this as a hard product gate. Keep the contract/design sync lessons, but
> current web work is no longer blocked by landing the same capability on iOS or by tracking parity debt.
> D20 also removes Explore, sharing, and teams from the active core capability set.

**Decision:** Web and iOS are **two complete, co-equal surfaces of one product** — not a "planning
surface" and a "live surface." Every core instructor capability — **build & choreograph** a class,
**library**, **multi-provider search**, **explore**, **sharing/teams**, **and running a class live** —
exists on **both**, expressed in **each platform's native idiom** (iOS gestures + bottom tab bar; web
sidebar + keyboard). A surface may *lean* toward a context (web comfortable at a desk, iOS in the room),
but is **never capability-limited**. This **supersedes** the earlier asymmetric-surfaces framing in
`overview.md` (now archived), `DEVELOPMENT_PLAN.md`, and `08-ios-web-alignment.md`.

**Why:** The product promise — "Spotify for instructors" — is that you pick up either device and do
*everything*, intuitively. Spotify mirrors its core loop across mobile/desktop/web (platform-idiomatic,
not byte-identical); Ritmo Studio holds the same bar. Concretely, **the iOS app is iPhone-only**, so web is
today the *only* good large-screen / tablet / Android live surface — a presenter-only web would leave
every non-iPhone live scenario half-served.

**Former enforcement (paused by D20):** No feature merges on one surface without the same capability
landing on the other **or** a tracked, linked parity item on the other surface. **Existing asymmetries
are treated as defects**, worked down ahead of most net-new feature work. Mechanics, sync points, the
current parity backlog, and the documented exceptions live in
[`web-ios-parity.md`](./web-ios-parity.md).

**Documented exceptions (allowed divergence):** genuinely platform-bound affordances only — iPhone
haptics, lock-screen / Now-Playing integration, and motion/ambient sensing remain iOS-only. A
second-screen "presentation/cast" view (laptop → TV) is a web-leaning *enhancement*, not a limiter.
"UX expression" is **platform-idiomatic**, not a unified pixel-identical UI.

**Tradeoff:** Overturns the original asymmetric architecture; implied sizable near-term parity work in
**both** directions. Web's core live-run surface has since shipped. The current operating sequence is web
launch readiness first, then iOS catch-up for builder/library/search/explore/sharing and additive
run-payload fields; future web live work is framed as enhancement rather than the core parity gap. This
raises cross-repo coordination cost (two clients, one contract), accepted as the cost of the core
promise. **Open follow-on (not now):** iPad as a first-class iOS target — today the principle leans on web
to cover iPad.

---

## D19 — Provider-authorized in-app playback  **[Resolved 2026-07-02]**

**Decision:** Ritmo Studio may control music playback **inside the app**, exclusively through **official
provider-authorized mechanisms**: the Spotify Web Playback SDK / Connect playback (Premium required),
Apple Music MusicKit on the Web (subscriber authorization required), and the official SoundCloud
Widget API. One Ritmo Studio player surface, provider-specific adapters underneath; the provider owns the
audio stream, authorization, subscription checks, and availability — Ritmo Studio owns the class timeline,
playback windows, and provider choice. Implementation plan:
[`provider-playback-implementation.md`](./provider-playback-implementation.md).

**Why:** Sending an instructor to a provider app mid-class breaks the core promise (one continuous
creative/performance surface), and official browser SDKs/widgets now provide a terms-compliant path.
This is the deliberately-scoped initiative D13's revisit clause called for.

**Supersedes:** the playback halves of **D11** ("playback is external") and **D13 item 1** ("no in-app
audio playback/streaming — deep-link/hand-off only"). Provider handoff links remain only as a
recovery/fallback affordance, not the primary path.

**Explicitly unchanged:** everything else in D11/D13 and `music-providers.md` — no downloading,
proxying, caching, re-hosting, remixing, mixing, crossfading, beatmatching, decoding, analyzing, or
derivative provider audio; no BPM from Spotify; "shortening a song" stays a saved **playback window**
(`clip_start_ms` / `clip_end_ms`), never an edited audio asset; disconnect-purge behavior intact.

**Token boundary:** stored provider tokens are still never returned to clients. The single documented
exception is short-lived, provider-scoped **browser playback credentials** an official SDK requires —
minted per session, never logged or persisted client-side, never used for catalog/BPM shortcuts.

**Tradeoff:** entitlement-gated UX (Premium/subscriber checks, per-provider availability states),
expanded Spotify OAuth scopes with a reconnection path, and later iOS follow-up when native refinement
resumes. The current web slice should optimize rehearsal and Live Mode first; iOS parity is not a
present gate under D20.

---

## D20 — Solo-first creator reset: web first, community later  **[Resolved 2026-07-05]**

> **Current status (2026-11-07):** [D26](#d26--native-ios-and-macos-apps-on-testflight-come-first-resolved-2026-11-07)
> supersedes the web-first parts of D20: the native iOS and macOS apps now come first. D20's
> solo-first scope and its community deferrals stay in effect.

**Decision:** Ritmo Studio's current product is solo-first and web-first. It helps **individual rhythm
fitness instructors** build, choreograph, organize, rehearse, and run their own classes in one
continuous creative flow. The current core disciplines are rhythm cycle, Pilates, and HIIT. Web is the
product-definition surface now; the iOS app should follow later from the proven backend contract,
creative loop, and UX decisions.

**Doctrine:** Perfect the individual creator experience until instructors naturally want to share,
publish, and collaborate. Community features come later because the solo workflow has earned them, not
because the app assumes them.

**Creative-flow rule:** Do not force a single workflow. An instructor may start from "I have a standard
45-minute class Monday," "I need a Burn 30-minute ride," a specific song, a movement idea, an energy arc,
or a rehearsal need. The app should support finding the right songs, choreographing, organizing,
rehearsing, and running Live Mode without imposing one canonical order.

**Deferred surfaces:** Teams, invites, collaborators, public class pages, publishing flows, social
discovery, marketplace/community browsing, Explore, sharing UX, and share links are deferred until the
owner explicitly reopens them.

**Scaffolding retained:** The database schema, migrations, shared contracts, API routes, authorization
helpers, and some web components for teams/shares/public visibility/Explore may remain for now. Preserve
them as dormant scaffolding; do not delete or expand them in this reset. The current web app should hide
those user-facing surfaces and bias toward the caller's own personal library.

**Supersedes:** The active planning parts of D18 that made Explore/sharing/teams core capabilities and
made iOS parity a hard gate for current web work. D18 remains useful historical context for contract and
design sync, but it is not the current product gate.

**Why:** The app will be more valuable if the solo instructor loop is excellent before it becomes social.
The owner wants the web app dialed in near-perfectly first; that should make later iOS development and
refinement straightforward because the core loop and contract will already be proven.

**Tradeoff:** Previously shipped social/community scaffolding stays in the repo and backend. That can
create confusing affordance drift if future agents polish or expose it accidentally, so docs and UI must
label it dormant/deferred. Direct API access may still exist until a later hard-removal or migration
slice; that is accepted for this hybrid reset.

---

## D21 — Creator workstation shell over trusted music services  **[Resolved 2026-07-06]**

> **Current status (2026-11-07):** under [D26](#d26--native-ios-and-macos-apps-on-testflight-come-first-resolved-2026-11-07)
> this frame applies to the native iOS and macOS apps; where D21 names the web app as the workstation,
> D26 replaces it.

**Decision:** Ritmo Studio is a **creator workstation shell over trusted music services**. Spotify, Apple
Music, and SoundCloud are the reliable music **substrate**; Ritmo adds the instructor-specific layer —
class structure, choreography, rehearsal, playback windows, readiness, and Live Mode. Provider libraries
are the **raw material**; class-building is the **creative layer on top**. Ritmo started as a choreography
app with music references; it is becoming a familiar music workstation where provider libraries are the
raw material and class-building is the creative act on top.

**Creative principle — familiar before specialized:** The app should feel *familiar before it feels
specialized*. An instructor can browse, listen, inspect playlists, and follow curiosity **without being
forced into one creation flow** — then convert that curiosity into a class. This extends D20's
creative-flow rule (no single canonical order) to the *entry* of the loop: discovery is a first-class
on-ramp, not a detour.

**Player evolution (the shift that motivates this).** The original model was **handoff-oriented**: Ritmo
owned the choreography/timeline and sent users to a provider app or link for audio; Live Mode was mostly a
prompter and class clock. That changed in two steps:

1. **D19** allowed **provider-authorized in-app playback** through official SDKs/widgets only. Ritmo still
   never owns, caches, analyzes, mixes, or crossfades provider audio, but it can control playback windows
   through MusicKit on the Web, the SoundCloud Widget API, and (later) the Spotify Web Playback SDK.
2. The player becomes part of a broader **music-service shell**. It is no longer just "play this class
   live." The direction is: browse provider libraries inside Ritmo; open liked tracks and playlists like a
   music app; preview/listen while building; convert musical curiosity into class creation; and run Live
   Mode with provider playback, preflight, auto-advance, and recovery states.

**Deployed web-desktop slice (first implementation of the doctrine) — ✅ shipped 2026-07-07 (Worker `9d0a5710`, PR #232).** The workstation-shell consolidation is live: primary nav unified to Classes / Music / Live / Account; Music is a first-class provider/source workspace with saved-playlist and liked-tracks browsing on its shelves; Live is a runnable-class queue with preflight readiness; Account is an in-page settings workspace with three sections: **Profile**, **Music connections** and **Security**. There is no Preferences section (RF-131 decision 5, owner 2026-10-31: cut; RF-144). The product decisions that drove that slice:

- **Templates narrow to three.** Show only **Cycle**, **Pilates**, and **HIIT** as class templates.
  **Pilates maps to the existing `sculpt` enum value** for now — display-layer only, no migration (the
  same label-only pattern as D17); the stored enum (`cycle`/`hiit`/`sculpt`/`tread`) and the move-library
  grouping are unchanged, and legacy `tread`/`sculpt` classes still render their labels.
- **Require a template before a new class is created** — but only at the **create-class entry point**.
  Copy-class and Songs-by-Move deliberately create untemplated classes because they derive from an
  existing source; the requirement is on the "new blank class" path, not the whole API.
- **Replace unclear/empty workspace states with class readiness plus music discovery.** When no class is
  open, the workspace's resting state is the readiness/next-step surface and the discovery shell — not an
  empty panel (design principle 8: alive at rest).
- **Add provider shelves** for Spotify, Apple Music, and SoundCloud, and include **each service's
  liked/saved tracks card**.
- **Playlist cards open a playlist detail / track list, not an immediate import.**
- From a playlist/detail view, users can **browse/listen first, then `Start class` or `Add selected`.**

**Relationship to existing decisions.** D21 **builds on** and does not supersede D19 (provider-authorized
playback) or D20 (solo-first, web-first); it names the product frame those decisions serve. The
design-system Library guidelines (`ritmofit_design_system/11-library-guidelines.md`) already specify this
surface (a source rail of liked tracks / saved playlists / recent imports / provider filters, a low-noise
track list, and a selection tray); D21 makes that surface the near-term web target and the workspace's
resting state. The **hard music constraints are unchanged** (`music-providers.md`; D11/D13 as amended by
D19): browsing and previewing happen **only** through provider-authorized SDKs/widgets, and Ritmo never
downloads, caches, proxies, mixes, or derives provider audio, and never takes BPM from Spotify.

**As-built contract / scope.** The two new read surfaces (saved-playlist listing + playlist track drill-in) shipped as `GET /providers/:provider/playlists` and `GET /providers/:provider/playlists/:playlistId/tracks` (see `api.md` and `HISTORY.md` 2026-07-06). In-list preview extended the D19 playback stack (`apps/web/src/lib/playback/*`, `TrackPreview.tsx`) to cover not-yet-imported candidates as planned. See `provider-playback-implementation.md` → "Music-service shell direction (D21)."

**Why:** The solo loop is more valuable when it starts from *familiar music behavior* — the browsing and
listening instructors already do on Spotify/Apple/SoundCloud — and converts it into classes, instead of
demanding a cold "name a class, then fill it" start. The providers are the dependable substrate; Ritmo's
durable value is the instructor layer on top.

**Tradeoff:** Entitlement-gated discovery UX (connect/subscriber states per provider), new provider
read-surfaces with their upstream-quota and no-caching handling, and a browse-first on-ramp layered onto
the existing "a class *is* playlist + choreography" model (D6/overview) without weakening it — the
discovery surface always points at a create action, never a passive feed (design principle 1).

---

## D22 — Invite-only personal beta and provider-review trigger  **[Resolved 2026-07-14]**

**Decision:** v1 is an **invite-only, non-monetized private beta** for the owner’s household and a
small number of instructor friends who explicitly request access. Production account creation fails
closed unless the exact email is present in the `BETA_ALLOWED_EMAILS` Worker secret. Existing accounts
may continue to sign in.

**Playback boundary:** Provider-authorized playback through official SDKs/widgets remains in the beta,
with prompter-only Live Mode kept as a complete first-class path. Provider API credentials and an
instructor’s paid subscription prove technical access and user entitlement; they do **not** constitute
special written permission for Ritmo Studio’s commercial, public, or instructor-facing in-studio use.
This beta knowingly accepts that provider-policy uncertainty at its deliberately small, private,
non-monetized scale. Ritmo never caches, proxies, analyzes, mixes, or derives provider audio.

**Mandatory review trigger:** Before any public launch, monetization, broad self-service signup,
marketing-led acquisition, or other meaningful expansion, stop and re-review the then-current provider
terms and obtain written permission or commercial licensing wherever required. Do not infer approval
from issued API keys, SDK access, competitor behavior, or user subscriptions.

**Privacy boundary:** The beta tells instructors what is retained, attributes provider-derived music,
forgets provider tokens immediately on disconnect, and drains the existing seven-day provider-metadata
purge duty. Account deletion may be handled manually by the owner during the small beta; self-service
deletion becomes required before expansion.

**Deferred:** Public signup, billing, teams, sharing, publishing, Explore/community, collaboration,
native iOS parity, and growth infrastructure do not delay this beta.

---

## D23 — Simple. Stupid. Swift. takes priority in instructor-facing UX decisions  **[Resolved 2026-09-20]**

**Decision:** Ritmo Studio's instructor-facing surfaces are judged first by whether the instructor has to
think about the software. The principle is **Simple. Stupid. Swift.**: she should always know where she
is, what matters right now, what she can do next, and what just happened — with as little interpretation,
reading, configuration, and navigation as practical. The six-question test and ordered fix ladder are
canonical in [`01-design-principles.md` §0](../ritmofit_design_system/01-design-principles.md); D23 adopts
them without modification.

**Why:** the existing principles describe desirable visual and product qualities but do not establish a
first-pass comprehension test or an ordered response to confusion. D23 supplies both.

**Scope and guardrails:** apply the principle to instructor working surfaces while preserving the
campaign register and correctness floors defined in canonical §0. Serve both new instructors and
instructors with established workflows through progressive disclosure.

**Trade-off accepted:** this principle is a licence to delete. Applied carelessly it can strip affordances
an experienced instructor depends on, or flatten the "creative instrument" character the product is built
on (§2). Canonical §0 supplies the guardrails; changes made under this principle still go through the
normal plan gate and real-browser verification.

**Canon location:** [`../ritmofit_design_system/01-design-principles.md` §0](../ritmofit_design_system/01-design-principles.md).
The consolidated design-system summary is
[`../ritmofit_design_system/ritmofit-design-system.md` §3.0](../ritmofit_design_system/ritmofit-design-system.md).
The applying prompt pack is [`../agent-prompts/instructor-ux/`](../agent-prompts/instructor-ux/).

---

## D24 — Music drives creation and instruction until the instructor chooses otherwise **[Resolved 2026-09-30]**

<!-- note (Codex, 2026-09-30): Records Steven's explicit product decision and clock/override approval. -->

**Decision:** Music drives class creation and instruction until the instructor explicitly chooses
otherwise. Provider libraries and songs are the creative substrate. The assembled music timeline
positions teaching events; planned teaching duration remains an independent intention. Show mismatches
rather than silently retiming plans, songs, or choreography.

**Live authority:** While using in-app music, actual provider playback drives teaching progression.
Preparation, authorization waits, buffering, stalls, and playback failure hold the teaching position.
Do not advance the class through unavailable music or silently switch to a virtual clock. The
instructor may explicitly choose **Continue without music** (or **Run without music** before start),
which uses the prompter's own clock. Deliberately authored gaps retain their explicit silence/countdown
semantics; unexpected silence is not an authored gap.

**Truth and recovery:** Stored connection, catalog/library access, current-browser playback
authorization, and actual transport are separate capabilities. Preflight must not promise hands-free
playback from connection metadata alone. Preserve position and expose recovery where the instructor
can act; the instructor owns retry, skip, and the choice to abandon music.

**Refines:** D19/D21 and the earlier host-clock-master implementation posture. Ritmo still owns the
score, playback windows, and choreography; providers own audio and transport. This is approved product
canon, not a claim that current code implements it. The existing observational liveness probe does not
become an alerting controller merely because this decision exists.

**Implementation:** [Music-led instructor workflow plan](./music-led-instructor-workflow-plan.md).
Official authorized playback only, existing music constraints, D20 community deferrals, and separate
implementation/release approvals remain in effect.

---

## D25 — If a device can run the provider's app, Ritmo works there **[Resolved 2026-10-28]**

<!-- note (Claude Code, 2026-10-28): Records Steven's product decision from the 2026-10-28 session. -->

**Decision (owner's words):** "if the user has an Android, Windows, Mac, or Apple device, and they can
run Apple or Spotify apps no problem, then Ritmofit should work."

**Meaning:** the bar is the provider's own app on the same device and the same network. A network,
browser or device where the Apple Music or Spotify app works is in scope for Ritmo; "the network
blocks the provider" is not an acceptable explanation when the provider's own app plays there.
Where a provider cannot serve a platform through an official web SDK, Ritmo uses another official
path (for example controlling the provider's app) rather than declaring the platform unsupported.

**Evidence:** the [device, provider and network matrix](./device-provider-matrix.md) is the checklist
([RF-126](./tasks/RF-126.json)). A cell passes only on an audible, owner-witnessed result per the music
constraints; UI or SDK success alone does not pass.

**Refines:** D21/D24. Music constraints, official-SDK-only playback and separate implementation,
release and deploy approvals stay in effect. This is product canon, not a claim that current code
meets it.

---

## D26 — Native iOS and macOS apps on TestFlight come first **[Resolved 2026-11-07]**

<!-- note (Claude Code, Neo, 2026-11-07): Records Steven's product decision from the 2026-11-07 Neo session (RF-212). -->

**Decision (owner's words):** "I want our focus now to be getting a TestFlight ready iOS and MacOS
app. The reason is that I want my wife to start using the macOS and iOS app as soon as possible so
that we can get her immediate feedback, and make real meaningful progress. I think limiting putting
the web app first is limiting/handicapping our ability to deliver a complete app." The owner chose a
native SwiftUI macOS target (over the web app in a Mac window, or Mac Catalyst) and named Spotify as
the music service she teaches with.

**Meaning:**

- The native apps are the primary product surface: one SwiftUI app in `ritmofit-ios` that builds for
  iPhone and for macOS (one bundle ID, one App Store Connect record). The goal is TestFlight builds
  the owner's household uses now; her TestFlight feedback decides the order of work after M1.
- The web app stays live and maintained (fixes, deploys, the backend it ships with), but it is no
  longer where new product features land first, and native work no longer waits for a proven web
  slice.
- `ritmofit-web` stays the source of truth for the backend, the API contract, the design tokens and
  product decisions. A native feature that needs an API change still lands in web first, then the iOS
  snapshot refresh, as before.

**Order (each milestone ships to TestFlight when it is ready):**

1. **M0a — iOS on TestFlight.** The current iOS app, archived and uploaded; she runs Live and edits
   cues, and still builds classes on the web.
2. **M0b — macOS on TestFlight.** The same app for macOS: the iPhone-only API fixes, a Mac Live
   window, the keychain change and the App Sandbox that Mac TestFlight and the App Store require.
3. **M1 — Spotify plays in native Live.** Mac: Spotify's Web API controls the Spotify desktop app
   (`PUT /me/player/play` with the track and position), with the short-lived token from
   `GET /providers/spotify/playback-token`. iPhone: Spotify's official iOS SDK (App Remote) wakes
   and controls the Spotify app. Both start as spikes; neither needs a backend change, because she
   connects Spotify once on the web. This is D25's "control the provider's app" path.
4. **M2 — Native class building:** connect music services, browse playlists and liked songs, import a
   playlist, reorder tracks, sections. Native connect for Spotify and SoundCloud needs a backend
   redesign: the connect step keeps its state in a cookie set on the API response, which the native
   sign-in browser never sees. That is owner-gated provider and auth work.
5. **M3 — Choreography depth:** moves, plan blocks, BPM, covers, tags.

**Known limits (recorded 2026-11-07):** Spotify development-mode apps allow 5 allowlisted users
including the owner, and the app owner's account needs Premium. The 2026-11-07 reading of secondary
sources was that this project did not qualify for extended quota. Current eligibility remains
unverified. Apple Music in-app playback on macOS is documented for macOS 14+ but reported unreliable,
and is unverified here. SoundCloud's embedded widget may stop when an iPhone locks.

**Unchanged:** the music constraints, official-SDK-only playback, D22's invite-only, non-monetized
beta (TestFlight internal testing fits it; a public App Store release is a launch that triggers D22's
provider-terms review), D25, the owner gate, and deploy approvals. D20's community deferrals stay.

**Supersedes:** D20's "web-first" model and its rule that iOS follows proven web contracts and UX, and
D21 where it names the web app as the workstation. D21's frame (a creator workstation over trusted
music services) now applies to the native apps. D18's parity gate stays paused.

## D27 — Spotify first; Apple Music work is parked **[Resolved 2026-11-12]**

<!-- note (Claude Code, Air, 2026-11-12): Records Steven's product decision from the 2026-11-12 Air session (RF-214). -->

**Decision (owner's words):** "for now, let's just drop Apple Music. My wife doesn't use and her
peers, those using StructClub at her gym, don't use it either. We need Spotify working and
optimized". Asked whether that means parking Apple Music work while leaving it in the app, or also
hiding it, the owner chose "Park, leave in app"
([record](https://github.com/steven-crosby/ritmofit-web/pull/755#issuecomment-6840321636)).

**Meaning:**

- **Spotify is the music service that matters now,** on web and native. Spotify connect, library,
  Live playback, reliability and speed come first among music work.
- **Apple Music work is parked, not removed.** Apple Music stays in the app as shipped: no code is
  removed or hidden, and no deploy is needed. Open Apple Music-only RF records move to Backlog with a
  D27 note (RF-108, RF-121, RF-125, RF-128, RF-150, RF-159, RF-160, RF-161, RF-185, RF-186, RF-187).
  The owner's Apple Music device checks are no longer owed, and the subscription end around
  2026-11-27 no longer sets the order of work. RF-172's Apple Music check is on hold for the
  owner's decision.
- **Shared Live work is checked on Spotify,** not Apple Music (for example RF-188's timeline feel
  pass).
- **SoundCloud is unchanged** by this decision.
- Reopening Apple Music is the owner's call; a parked record restarts only then.

**Known limit:** D26 records that Spotify development-mode apps allow 5 allowlisted users including
the owner, and that the 2026-11-07 reading of secondary sources was that this project did not qualify
for extended quota. While the app remains in development mode, instructors outside the allowlist,
such as the owner's wife's peers, cannot use Ritmo with Spotify.

**Unchanged:** D26's native-first order, the music constraints, official-SDK-only playback, D25, the
owner gate and deploy approvals.

---

## D28 — Native parity with the web at Spotify's bar; the Mac matches the web **[Resolved 2026-11-19]**

<!-- note (Claude Code, Neo, 2026-11-19): Records Steven's product decision from the 2026-11-19 Neo session (RF-227). -->

**Decision (owner's words):** "Our priority goal is still 1:1, or nearly 1:1 feature and design
parity for macos/ios and the web-app. [...] deep dive research the feature and design parity of
Spotify web app and desktop app. That level of parity is what I want for Ritmo." After the
research, the owner was asked what bar the Mac app should meet against the web app. The two choices
were the way Spotify's desktop app matches its web player, or the "cohesion" Spotify uses for its
iPhone app on both native apps. The owner chose "Mac matches web"
([record](https://github.com/steven-crosby/ritmofit-web/pull/773#issuecomment-7022022472)).

**Research:** [Spotify parity research](../docs/audits/spotify-parity-2026-11-19/README.md).
In short:
- **Desktop and web.** Spotify's desktop app is the web player's React code running in a native
  shell. So the two share layout, components and keyboard shortcuts. They differ only where the
  shell reaches the operating system: offline downloads, local files, audio quality, notifications.
- **iPhone.** Spotify's iPhone app is separate native code. It shares the design system's tokens
  and per-component specs with the web, a bar Spotify calls "cohesion".

**Meaning:**

- **Parity with the web is the native apps' priority goal,** in features and in design. The bar is
  Spotify's: the same features on every surface, with each exception written down with the platform
  reason for it.
- **The Mac matches the web the way Spotify's desktop app matches its web player.** The Mac has the
  web's layout and navigation, icons, type and components, rebuilt in SwiftUI. Only Mac conventions
  may differ: the menu bar and its commands, the window frame, keyboard shortcuts and pointer hover.
  The iPhone's "expresses differently" table in
  [`08-ios-web-alignment.md`](../ritmofit_design_system/08-ios-web-alignment.md) (SF Symbols,
  SF Pro Text, the bottom tab bar, native density) does not apply to the Mac.
- **The iPhone keeps "same language, native grammar"** (`08-ios-web-alignment.md`): the web's
  features, tokens and design language, laid out the iPhone way. Both choices the owner was shown
  kept this.
- **Native stays SwiftUI (D26).** Pixel-identical screens would need the web app in a Mac window,
  which D26 turned down. The bar is the same layout, components and behaviour, not the same pixels.
- **The native parity matrix measures it:** ritmofit-ios `ritmofit_dev_plan/web-parity.md`
  ([iOS RF-1082](https://github.com/steven-crosby/ritmofit-ios/blob/main/ritmofit_dev_plan/tasks/RF-1082.json)).
  Under D28, a Mac design status that rests on an iPhone exception is a gap.

**Open, for the owner:**

- ~~The Mac half of iOS RF-1169 plans a Classes/Music sidebar, but the web has a top header. Its Mac
  scope is decided against D28 before it starts.~~ **Decided 2026-11-19:** the Mac uses the web's
  top bar, not the sidebar. The owner answered "Web's top bar"
  ([record](https://github.com/steven-crosby/ritmofit-ios/pull/205#issuecomment-7022765864); iOS
  RF-1169, recorded by iOS RF-1202).
- ~~`08-ios-web-alignment.md` has no Mac column yet. Until one is written, D28's "Meaning" above is
  the Mac rule.~~ **Written 2026-11-22:** 08's "What expresses differently" table has its Mac column
  (RF-233), with the owner's 2026-11-19 decisions from the iOS RF-1201 audit.

**Refines:** D26. Native-first stays, and the native apps now aim for parity with the web. The
principle D18 set (every capability on both surfaces) is the goal again, but D28 does not bring
back D18's merge gate: web changes still don't wait for native.

**Unchanged:** D25, D26's native-first order and its TestFlight milestones, D27's Spotify first,
the music constraints, official-SDK-only playback, D20's community deferrals, the owner gate and
deploy approvals. The order of native work stays the owner's Ready queue.

---

## Deferred from M1

- **Segments / class sections.** *(Deferred from M1; **shipped later**.)* In M1 segments were a design
  concept only — no `class_sections` table. They were added in the design-system builder build
  (**slice 16, migration `0006`**, PR #31) as a `class_sections` table with a fixed `segmentType` enum
  (`warm_up`/`climb`/`sprint`/`recovery`/`cool_down`) plus an additive run-payload `sections[]`
  (`schemaVersion` stayed 1). See slice 16 in `HISTORY.md`. *(So this is no longer "don't invent the
  table" — the table exists; build against it.)*
- **`class_snapshots`** (history/restore/iOS cache) — revisit when versioning is a real requirement. *(No active plan; revisit explicitly if undo/history becomes a product requirement.)*
- **`color_role` on class_tracks** — color belongs to the design layer, not the data model. (`color`
  on a *cue* stays — the design system uses it for visual cue tagging.) *(Abandoned — cue color covers the use case; a `color_role` field on `class_track` is not planned.)*
