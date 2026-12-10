# API

REST surface for the current Ritmo Studio backend, documented with OpenAPI so web and iOS share one
contract. This lists the shape and intent of endpoints; exact request/response bodies are the Zod
schemas in `packages/shared`, surfaced in the generated OpenAPI spec.

## Conventions

- **Base:** `/api/v1`
- **Auth:** endpoints require a valid Better Auth session unless explicitly marked public. Middleware
  validates the session and resolves the canonical `users` row. The cover-image delivery endpoint is
  public so stored class artwork can render without an authenticated API request.
- **IDs:** UUIDs (as `TEXT`) in paths.
- **Validation:** request bodies validated against shared Zod schemas; `422` on failure.
- **Errors:** consistent JSON `{ error: { code, message, details? } }`.
  - `401` not authenticated · `403` authenticated but not authorized · `404` not found (or hidden for
    resources the user can't see) · `409` conflict · `422` validation.
  - A class id that is not a UUID on a nested `/classes/:id/...` route is `404 NOT_FOUND` with this
    JSON envelope. It is not the SPA shell. A UUID the caller cannot see stays on the path above
    (`401` without a session, `404` once authenticated).
  - Common error codes: `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`,
    `RATE_LIMITED`, `INTERNAL_ERROR`. Provider routes also use stable domain codes including
    `PROVIDER_UNAVAILABLE`, `PROVIDER_FORBIDDEN`, `NOT_CONNECTED`, `REAUTH_REQUIRED`, and
    `PLAYBACK_REAUTH_REQUIRED`; see the generated operation responses for status semantics.
- **Authorization:** all class-scoped reads/writes go through the central `requireAccess` helper in
  `lib/authz.ts` (see `authorization.md`). Never inline ad-hoc checks — D1 has no RLS back-stop.
- **Casing:** responses map snake_case DB columns to camelCase via the shared schemas.

> **Contract source:** `apps/api/openapi/openapi.json` is the generated contract of record. Keep this
> narrative route map in sync when route groups ship or change behavior.

> Dev-only `/mock/track-search` and `/mock/track-import` operations remain in OpenAPI for local tooling
> but are intentionally omitted from this production route narrative.

> **D20 solo-first note:** Teams, Shares, public visibility, and Explore remain documented because the
> backend/API scaffolding exists. They are dormant/deferred product surfaces and should not be expanded or
> promoted in the current web app unless the owner explicitly reopens community work.

---

## Auth

| Method | Path | Purpose |
|---|---|---|
| POST | `/auth/session` | Validate the Better Auth session and return the canonical profile. Better Auth's adapter **creates** the `users` row; this route **reconciles our extra columns** (`display_name`, `image_url`) on first sight — it does not mint the identity. Called after login and at native app launch and foreground; the only `/api/v1` route that extends the session server-side. Sets no cookie (see below). |
| GET | `/auth/me` | Return the signed-in caller's canonical profile. Used by account/settings surfaces and auth smoke checks. |
| PATCH | `/auth/me` | Update caller-owned profile fields (`displayName`, `imageUrl`). Email, password, and provider identity remain Better Auth-owned. |

(Better Auth's own sign-in/callback routes are mounted under `/api/auth/*` by the library.)

**Session refresh and native clients (RF-177, RF-178).** Sessions last 7 days and roll forward
once they are older than Better Auth's `updateAge` (1 day). In the REST surface only
`POST /auth/session` refreshes: when the session is due, the server extends it in D1. Every other
`/api/v1` route resolves the session with refresh disabled, so the next `/auth/session` still finds
the row due. **No `/api/v1` response sets a session cookie**: not the refresh, and not Better
Auth's clearing cookie on 401. The session cookie has the same name for every account and URLSession
applies `Set-Cookie` on its own, so any session cookie on a slow response for one account could
overwrite a newer sign-in's cookie. Instead the client's cookie never changes: its value names the
session, and the server decides whether that session is still alive. Browsers refresh through
Better Auth's own `GET /api/auth/get-session` (the SPA's `useSession()`), which does set the
refreshed cookie. A native client (iOS keeps the cookie in the Keychain) stores the cookie with no
client-side expiry, calls `/auth/session` at launch and on return to the foreground (confirmed
sessions included), and treats any 401 as signed out, discarding its stored cookie itself. If no
`/auth/session` call extends it for 7 days, the session expires on the server and the next call
gets 401.

`POST /api/auth/sign-out` revokes the server session. A native client may send it without an
`Origin` header if it sends `Content-Type: application/json` and no `Referer` or `Sec-Fetch-*`
headers; the Worker then supplies its own origin for Better Auth's CSRF check. Any other
cookie-bearing `POST /api/auth/*` from a native client must send `Origin` set to the API base URL's
origin (it is always trusted). See `authorization.md` › "Sessions and CSRF".

---

## Classes

| Method | Path | Purpose |
|---|---|---|
| GET | `/classes` | List classes the user can see: owned ∪ shared-directly ∪ shared-via-team. Indicates each class's highest effective access level. Web callers use `?limit=&cursor=` keyset pagination ordered by `updatedAt DESC, id DESC`; the opaque next cursor is returned in `X-RitmoFit-Next-Cursor`. Under D20, the current web UI filters this to the caller's own personal library. |
| POST | `/classes` | Create a class (owner = caller). `{ mode: "scaffold", title, recipeId }` atomically materializes one of the nine versioned recipes and derives its discipline/target duration; `{ mode: "empty", title, template }` creates no plan blocks. The legacy body remains accepted as empty creation. |
| GET | `/classes/:id` | Fetch one class (owner or any share). |
| PATCH | `/classes/:id` | Update class fields (edit access). Setting `visibility` (`private`/`public`) is the dormant M4 publish/Explore mechanism; do not surface it in the current solo-first web product. |
| DELETE | `/classes/:id` | Delete (owner only). |
| GET | `/classes/:id/run-payload` | **Versioned single-fetch payload to run the class live** (see below). |
| POST | `/classes/:id/cover` | Upload/replace a class cover image (owner/edit access; stored in R2 when configured). |
| POST | `/classes/:id/tags` | Add a lowercase class tag. |
| DELETE | `/classes/:id/tags/:tag` | Remove a class tag. |

## Class plan blocks

Plan blocks are music-independent authoring structure. They keep planned duration separate from actual
track playback duration and are deliberately absent from the initial Live run payload.

| Method | Path | Purpose |
|---|---|---|
| GET | `/classes/:id/plan-blocks` | List blocks in planned order (view access). |
| POST | `/classes/:id/plan-blocks` | Append an instructor-authored block whose discipline guidance matches the class template (edit access). |
| PATCH | `/plan-blocks/:id` | Update block content or planned duration without changing music playback windows (edit access). |
| POST | `/classes/:id/plan-blocks/reorder` | Replace block order with a complete permutation (edit access). |
| DELETE | `/plan-blocks/:id` | Delete an empty block. A block with assigned tracks returns `409` until those tracks are moved or detached. |

## Tracks within a class

| Method | Path | Purpose |
|---|---|---|
| POST | `/classes/:id/tracks` | Add a track to a class → creates a `class_track`. Body references an existing `track` or creates one and may name a same-class `planBlockId`. Edit access. |
| GET | `/classes/:id/tracks` | List `class_tracks` in `position` order, with cues + moves. |
| PATCH | `/class-tracks/:id` | Update intensity, bpm/RPM/count overrides, trim/beat anchors, start offset, notes. |
| PATCH | `/class-tracks/:id/plan-block` | Assign the real track to a same-class plan block or detach it with `null`. Sequential classes regroup tracks by block; free classes reject an assignment that would interleave blocks. |
| DELETE | `/class-tracks/:id` | Remove a track from the class. |
| POST | `/classes/:id/tracks/reorder` | Reorder `class_tracks` (accepts the new ordered list of ids). Assigned block groups must remain contiguous and follow plan-block order. |
| POST | `/class-tracks/:id/copy` | Copy this class_track **with its cues/moves** into a target class (D7). |

## Cues

| Method | Path | Purpose |
|---|---|---|
| GET | `/class-tracks/:id/cues` | List cues for a class_track. |
| POST | `/class-tracks/:id/cues` | Create a cue (anchor_ms + optional beat/bar, text, color). |
| PATCH | `/cues/:id` | Update a cue. |
| DELETE | `/cues/:id` | Delete a cue. |

For class and cue PATCH, clients can send the optional `expectedUpdatedAt` field with the integer
`updatedAt` from the resource they edited. A mismatch returns HTTP 412 with
`{ "error": { "code": "STALE_WRITE", "message": "…" } }` and leaves the resource unchanged.
Refresh and reconcile before retrying. Omitting the field keeps the existing unconditional PATCH.
Every successful PATCH advances `updatedAt` even if consecutive saves land in the same millisecond.
Use the value returned by the server as the next precondition.

## Sections (segment bands)

| Method | Path | Purpose |
|---|---|---|
| GET | `/classes/:id/sections` | List a class's segment bands (VIEW). |
| POST | `/classes/:id/sections` | Add a section (`type` from the fixed segment enum + `startOffsetMs`; edit access). |
| PATCH | `/sections/:id` | Update a section (edit access via the section → class chain). |
| DELETE | `/sections/:id` | Delete a section (edit access). |

## Moves on the timeline

| Method | Path | Purpose |
|---|---|---|
| GET | `/class-tracks/:id/moves` | List placed moves (`class_track_moves`) for a class_track. |
| POST | `/class-tracks/:id/moves` | Place a move (anchor_ms; references a library move or freeform name; optional intensity). |
| PATCH | `/class-track-moves/:id` | Update a placed move. |
| DELETE | `/class-track-moves/:id` | Remove a placed move. |

## Moves library

| Method | Path | Purpose |
|---|---|---|
| GET | `/moves?template=cycle` | List global library moves (optionally by template). |
| GET | `/moves/:id/songs` | Reverse lookup songs/classes that use a global move. |
| GET | `/user-moves` | List the caller's custom moves. |
| POST | `/user-moves` | Create a custom move (optional `baseMoveId`). |
| GET | `/user-moves/:id/songs` | Reverse lookup songs/classes that use a custom move. |
| PATCH | `/user-moves/:id` | Update a custom move. |
| DELETE | `/user-moves/:id` | Delete a custom move. |

## Tracks & provider IDs

Tracks are a **per-user library** (D4): creation sets `owner_user_id` = caller, and
update/delete/attach are **owner-only** (a simple ownership check, *not* `requireAccess` — see
`authorization.md`). They can be hand-entered or imported from a connected provider.

| Method | Path | Purpose |
|---|---|---|
| POST | `/tracks` | Create a provider-agnostic track (title, artist, optional manual BPM). Owner = caller. |
| GET | `/tracks/:id` | Fetch a track with its provider IDs (owner only). |
| PATCH | `/tracks/:id` | Update track fields, e.g. set/correct manual BPM (owner only). |
| POST | `/tracks/:id/provider-ids` | Attach a provider ID — provider + providerTrackId + optional uri (owner only). |
| POST | `/tracks/:id/bpm-lookup` | Optional third-party tempo lookup; never uses Spotify audio features. |
| POST | `/tracks/:id/resolve-provider` | Resolve the track to a **playable** provider (cross-provider same-song search; owner only). Auto-attaches a strong match, else returns candidates to confirm via `POST /tracks/:id/provider-ids`. See `provider-playback-implementation.md`. |
| DELETE | `/track-provider-ids/:id` | Remove a provider ID (owner of the parent track only). |

Among duration-compatible recordings, an exact title and artist take precedence.
An exact title with compatible artist billing ranks above matches that remove a
featured credit or remaster label. Multiple distinct references at the best matching
level require confirmation. An anchored remaster label may differ across catalogs. Its optional four-digit year can appear before or after the label,
with or without a space.
A dash introducing a standalone remaster suffix can have asymmetric spacing.
When both recordings identify featured performers, conflicting performer lists prevent
automatic matching, even with matching lead artists and compatible durations. A title can
credit only part of a shared lineup when the artist fields support the differing credits
without breaking up a billed act.

A title can use the same syntax for a performer and a production label. A feature
name that appears in only one title needs explicit corroboration in an artist field
before it can be treated as cosmetic. This applies to every omitted name, even a
single word such as “RadioCut” followed by a separately supported guest. A fragment
of a billed act name or a feature marker nested in a recording annotation does not
count. Delimited version text and quoted recording annotations remain literal.
Matching the full artist billing across feature and comma spellings retains every
name. A bare comma-delimited billing cannot prove an individual feature credit
because it can contain punctuation that belongs to an act's name. Equivalent
feature markers, enclosures, and joiners can preserve the full credit in both
titles, including a safe remaster nested in a feature annotation. An unresolved
credit stays distinct from a recording version label.
Without sufficient evidence, the resolver offers candidates for confirmation and
import keeps the recordings separate. Reimporting that provider ID returns the
existing separate track.

A resolve request can send `recording` with the displayed `title` and `artist`.
If they differ from the current library track, the server returns `recordingChanged: true`
with no candidates and skips the catalog request. Source duration is checked on the server
during lookup and confirmation because class previews can show a clipped or overridden length.
Existing callers can omit this initial precondition.

A resolution with candidates includes `recording` with the exact track `title`, `artist`, and
nullable `durationMs` used for the search. Send it back unchanged with the chosen reference to
`POST /tracks/:id/provider-ids`. With this precondition, the server attaches only while those
fields still match and the track has no different link from that provider. If the chosen
reference is already linked to this track, the response returns the stored link, including its
original ID spelling and URI. If the recording changes during search, resolution returns `200`
with an empty candidate list and `recordingChanged: true`. If the recording changes or a
different link is added before confirmation, confirmation returns `409`. Search again when
the recording changes or confirmation returns a conflict. Direct attachments without
`recording` still return `409` for an already registered provider reference.

SoundCloud numeric and URN aliases represent one candidate. Conflicting catalog
metadata for the same alias omits both spellings from lookup results. Independent
choices can still be offered for confirmation. If stored aliases already identify
different tracks, import returns `409` and leaves both references intact.

> `POST /classes/:id/tracks` may inline-create a track (per its body); the inline-create sets
> `owner_user_id` = caller and uses the **same** shared Zod shape as `POST /tracks`. Referencing an
> *existing* track in that route requires the caller to own it.

## Providers & playlist import

| Method | Path | Purpose |
|---|---|---|
| GET | `/providers/:provider/search` | Search a connected/supported provider catalog for import candidates. |
| GET | `/providers/:provider/likes` | Fetch one page of liked/saved tracks (library songs for Apple Music) when the provider supports it, in the provider's own order. The body stays `TrackSearchResult[]`; about 200 songs per page (whole provider pages), and when more remain the opaque next cursor is returned in `X-RitmoFit-Next-Cursor` (pass it back as `?cursor=`). The cursor wraps the provider's own continuation, is bound to the provider, is validated (host/path) before any token is sent, and is never stored. `?q=` (Apple Music only, not with `cursor`) searches the user's library server-side via Apple's library search (up to 100 matches, unpaged). Invalid or foreign cursors and unsupported `q` are 422. Page reads share the per-user `provider-likes` limit (20/min); `q` searches use `provider-likes-search` (30/min). RF-132. |
| GET | `/providers/:provider/playlists` | List the caller's saved playlists for a connected provider (Spotify OAuth, SoundCloud OAuth, Apple Music Music-User-Token). Returns `ProviderPlaylistSummary[]`. Shipped 2026-07-06. |
| GET | `/providers/:provider/playlists/:playlistId/tracks` | Drill into one saved playlist and return its tracks as `TrackSearchResult[]`. Shipped 2026-07-06. |
| POST | `/providers/:provider/playlists/:playlistId/import` | Bulk-import a saved playlist into the caller's track library. Returns created/existing/failure counts; bounded and deduplicated server-side. |
| POST | `/providers/track-import` | Import a provider result into the caller's per-user track library with provider refs. Also used for bulk playlist import (the web client calls this in concurrency-4 batches for "Import all N"). |
| POST | `/providers/:provider/connect` | Start provider OAuth and return the provider authorization URL. Apple Music uses the concrete MusicKit routes below instead. |
| GET | `/providers/:provider/callback` | Complete provider OAuth and store encrypted tokens. |
| GET | `/providers/connections` | List the caller's connected providers. Each row carries `refreshable` (RF-216, 2026-11-12): true while the server holds a refresh token it can use. Spotify is still connected after `expiresAt` passes while `refreshable` is true; the server clears it when Spotify refuses the refresh grant, so the row then needs a reconnect. |
| DELETE | `/providers/:provider/connection` | Disconnect a provider and enqueue required provider-metadata purge work. |
| GET | `/providers/apple_music/config` | Return the developer token and storefront used to configure MusicKit JS. |
| POST | `/providers/apple_music/connection` | Store the Music-User-Token returned by MusicKit JS, encrypted at rest. |
| POST | `/classes/:id/import-playlist` | Preview a public Spotify, SoundCloud, or Apple Music catalog playlist URL. Returns ordered occurrences and writes nothing. Over 100 occurrences is 422. A preview that exceeds 8 seconds is 504 `PROVIDER_TIMEOUT` with no writes. Gated by `providerCapabilities.playlistImport`. |

## Provider playback tokens

> **Spotify Web Playback SDK only.** Short-lived, memory-only tokens. Never persisted or logged.

| Method | Path | Purpose |
|---|---|---|
| GET | `/providers/spotify/playback-token` | Mint a short-lived Spotify access token scoped for the Web Playback SDK. The token is returned to the client for the SDK session only — never stored server-side after the response. Requires a connected Spotify account with playback-capable scopes. Shipped 2026-07-06. Errors (RF-216, 2026-11-12): `409` `NOT_CONNECTED`, `PLAYBACK_REAUTH_REQUIRED` or `REAUTH_REQUIRED` (Spotify answered OAuth `invalid_grant` to the refresh) mean reconnect; `502` `PROVIDER_UNAVAILABLE` and `429` `PROVIDER_QUOTA_EXCEEDED` mean the server-side refresh hit a Spotify outage, network failure or rate limit, so retry rather than reconnect. Since RF-218 (2026-11-13) any other token-endpoint 4xx (for example `invalid_client` after Ritmo's client secret changes) is also the `502`, on this route and on the Spotify and SoundCloud likes and playlist reads, and the stored grant is kept. |

## Uploads

This delivery route is public. Uploading or changing a class cover remains authenticated and
class-authorized through `POST /classes/:id/cover`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/uploads/covers/:filename` | Serve uploaded class cover images from the configured storage layer. |

## Explore

> **Dormant under D20:** keep these endpoints and contracts, but do not build or polish user-facing
> Explore/publishing flows now.

| Method | Path | Purpose |
|---|---|---|
| GET | `/explore` | List `public` classes, newest first, each with its owner's display label + track count (`ExploreClass`). Authed, but **not** `requireAccess`-gated — it's a public catalog (the `visibility` column is the gate). A public class is then openable via the normal `GET /classes/:id` / `/run-payload` thanks to the public VIEW floor (`authorization.md`). Featured curation is deferred. |
| POST | `/classes/:id/copy` | **Save a copy** of a class into the caller's library (M4 slice 3b). **VIEW** access (so a `public` class qualifies via the floor). Returns a fresh `draft` / `private` class the caller owns, cloning every class_track with its cues + placed moves. Reuses the class_track-copy cross-user safety: foreign tracks (+ their not-already-owned provider ids) are cloned into the caller's library and private `user_move` refs snapshotted to `name_override`; a foreign track shared by several tracks is cloned once. Optional body `{ title }` overrides the default `Copy of …`. |

---

## Teams

> **Dormant under D20:** keep these endpoints and contracts, but do not build or polish team/member
> workflows now.

| Method | Path | Purpose |
|---|---|---|
| GET | `/teams` | List teams the caller belongs to. |
| POST | `/teams` | Create a team (caller becomes owner). |
| GET | `/teams/:id` | Fetch a team (member only). |
| GET | `/teams/:id/members` | List members. |
| POST | `/teams/:id/members` | Add a member (owner/admin only). Targets **exactly one** of `userId` or `email`; `email` is resolved to a user id server-side (M4) — same privacy stance as `POST /shares` (no user-search endpoint). Unknown email → `422`; already a member → `409`. |
| DELETE | `/teams/:id/members/:userId` | Remove a member (owner/admin, or self-leave). |

## Shares

> **Dormant under D20:** keep these endpoints and contracts, but do not build or polish sharing UX now.

| Method | Path | Purpose |
|---|---|---|
| GET | `/classes/:id/shares` | List shares on a class (owner only). Each row is enriched with its target's display fields (`targetEmail` / `targetDisplayName` for a user, `targetTeamName` for a team) so the UI can show *who* without a second lookup. |
| POST | `/shares` | Share a class with a user OR a team, at view/edit. **Exactly one** target: `targetUserId`, `targetTeamId`, or `targetEmail`. `targetEmail` is resolved to a user id server-side (M4) so the web UI can share by email without a user-search endpoint; an unknown email → `422`, self-share → `422`. Re-sharing the same (resource, target) updates the existing row. |
| PATCH | `/shares/:id` | Change a share's permission. |
| DELETE | `/shares/:id` | Revoke a share. |

---

## The run-payload (iOS live contract) — decision D12

`GET /classes/:id/run-payload` returns everything needed to run a class in one request. Versioned via
`schemaVersion`; hardened in M3. Shape (camelCase, ms-based):

```json
{
  "schemaVersion": 1,
  "class": {
    "id": "…",
    "title": "Mon POWER 6/8",
    "template": "cycle",
    "targetDurationMs": 2700000,
    "totalDurationMs": 2640000,
    "timelineMode": "sequential"
  },
  "tracks": [
    {
      "classTrackId": "…",
      "position": 0,
      "displayBpm": 122,
      "displayRpm": 75,
      "holdCount": 8,
      "intensity": "mod",
      "startOffsetMs": 0,
      "clipStartMs": 0,
      "beatAnchorMs": 0,
      "notes": "Start seated, build energy",
      "track": {
        "id": "…",
        "title": "Baianá",
        "artist": "Bakermat",
        "durationMs": 180000,
        "baseDurationMs": 180000,
        "albumArtUrl": "…"
      },
      "providerRefs": [
        { "provider": "soundcloud", "providerTrackId": "…", "providerUri": "…" }
      ],
      "cues": [
        {
          "id": "…",
          "anchorMs": 45000,
          "beat": 1,
          "bar": 23,
          "text": "Prepare for the drop",
          "color": "#3AC0D4",
          "durationMs": 15000,
          "bpm": 96,
          "intensity": "open",
          "position": 0
        }
      ],
      "moves": [
        { "id": "…", "anchorMs": 30000, "beat": 1, "bar": 16, "name": "Climb", "intensity": "hard" }
      ]
    }
  ],
  "sections": [
    { "id": "…", "type": "climb", "startOffsetMs": 300000 }
  ]
}
```

> **Additive growth since v1 froze (`schemaVersion` stays 1):** top-level **`sections[]`** (segment
> bands — builder slice 16, migration `0006`) and a stable **`id`** on every cue and placed move
> (slice 17, so two cues/moves at the same `anchorMs` disambiguate). Each **`sections[]`** band now
> carries that same stable **`id`** (D21), so two bands sharing a `type` are individually
> addressable / deep-linkable.
> Per-track **`clipStartMs`** + **`beatAnchorMs`** (trimming + beat-snapping) and derived **`beat`/`bar`**
> on cues *and* moves; per-track **`displayRpm`** and **`holdCount`**. Per-track nested
> **`track.baseDurationMs`** (resolved length before clipping; `durationMs` stays the
> already-clipped effective length). With trimming, cue/move `anchorMs` are **re-based to the clip start** (so the live
> timeline lines up); `beat`/`bar` are derived from the original track-relative anchor + BPM + downbeat
> (4/4), null without a tempo or before bar 1. Each cue also carries **`durationMs`**, **`bpm`**,
> **`intensity`** (the cue enum, including `open`; JSON `null` when unset), and **`position`**
> (nonnegative integer). The cue array stays in `anchorMs` order. `note` stays off the payload.
> Top-level **`class.timelineMode`** (`sequential` | `free`):
> in `free` mode `startOffsetMs` is author-set with gaps, and `totalDurationMs` is the latest track end —
> a consumer detects a gap wherever a track's `startOffsetMs` exceeds the previous track's end.

The granular endpoints above remain the **edit** surface; run-payload is the read-optimized **live**
contract — one fetch so the iOS app isn't composing the live view from a dozen calls on studio wifi.

**Server-side resolution (the contract the clients depend on):**
- **`displayBpm`** = `class_track.display_bpm_override ?? track.display_bpm` (the override wins; may be
  `null` if neither is set — BPM is optional/manual or from a permitted tempo provider).
- **`displayRpm` / `holdCount`** are emitted from the per-class track fields and may be `null`.
- **`track.baseDurationMs`** = `class_track.duration_ms_override ?? track.duration_ms` (resolved
  length before clipping; may be `null` when neither is known). Additive to v1.
- **`track.durationMs`** = the effective played duration:
  `min(clipEndMs ?? baseDurationMs, baseDurationMs) - clipStartMs`. Live mode must not start
  while any entry is null.
- **move `name`** = `move.name ?? user_move.name ?? class_track_move.name_override` (resolve the library
  reference; fall back to the freeform name). Exactly one source is set per placement.
- **cue `durationMs` / `bpm` / `intensity` / `position`** are copied from the stored cue. Unset
  duration, BPM, and intensity are JSON `null` on a required key. `position` is the teaching-order
  integer. The cue array stays in `anchorMs` order. `note` is not on the payload. Cue `bpm` does not
  change derived `beat`/`bar` (those still use the track `displayBpm`). Clip re-base changes
  `anchorMs` only; a stored `durationMs` is copied unchanged.
- **`startOffsetMs`** is recomputed in `sequential` mode (back-to-back from preceding effective
  durations) and read from persisted authored offsets in `free` mode. Each entry runs `startOffsetMs` →
  `startOffsetMs + track.durationMs`.
- **`class.totalDurationMs`** is the assembled timeline length: the sum of effective durations in
  `sequential` mode, and the latest track end in `free` mode. It is distinct from the instructor's
  planned `targetDurationMs` and drives the live interval timer without client-side summing. `0` for an
  empty class.
- **`tracks`** are emitted in `position` order.

---

## Notes

- The `GET /classes` access union, deduplication, ordering, and optional keyset limit execute in D1.
  See `authorization.md` for the access predicate and pagination shape.
- Choreography endpoints (`cues`, `moves`) inherit the parent class's access level via the
  `cue/move → class_track → class` chain, resolved by the authz helper.

### Ordered playlist placement import

`POST /classes/:id/tracks/import` requires edit access and consumes shared
`ImportClassTracks`: `operationId`, an `expectedTracks` snapshot (`id`, `position`,
`updatedAt`), resolved `placements` (`id`, `trackId`), a complete `orderedIds`
permutation, and optional `planBlockId`. Each occurrence has a stable placement
UUID; repeated songs may reference the same library track. Up to 100 resolved
placements may be committed in one request; this is not a class-size policy.

The server atomically commits the occurrence rows and complete layout, preserving
plan-block grouping and instructor notes/cues. The response is 201 with the
serialized class tracks. Replay the exact operation after an ambiguous response;
a stored receipt returns its original result without replaying writes. A different
body with the same operation ID, or a stale class snapshot, returns 409. After a
definitive conflict, refresh the class and use a fresh operation ID with the same
occurrence IDs. Foreign library tracks or blocks retain hidden-resource 404 behavior.

URL imports use `POST /classes/:id/tracks/import-guarded`. This edit-authorized
route requires a `songBlocks` request and `duplicateGuard` on each placement.
The guard carries its `provider`, `providerTrackId`, and `allowedPlacementIds`
for existing occurrences confirmed by the instructor or written by the same
import. The transaction compares exact provider references, including equivalent
SoundCloud numeric IDs and URNs, and returns 409 for an unconfirmed match.

The browser resolves URL songs through `POST /providers/track-import-guarded`.
Both guarded requests carry the `expectedUserId` of the initiating account.
A changed session returns 403 before provider or write work. The browser retains
the exact pending placement request and its guarded route for authenticated replay.
An older Worker returns 404 for the guarded routes. Legacy and native imports
continue to use `POST /providers/track-import` and `POST /classes/:id/tracks/import`.

Sequential offsets are derived from effective durations. Free timelines preserve
existing authored offsets: new placements append or fit available gaps, and an
import that would overlap or reorder existing free placements returns 409. No Live
DTO changes. Apply migration 0020 before deploying clients that use this endpoint.

Single-song `POST /classes/:id/tracks` uses the same guarded transaction. A stale
add returns 409 without inserting a placement or an inline library track; refresh
and retry. Existing per-song context and clip-window duration semantics are retained.

The web client retains uncertain operations in session storage for the current tab.
Saved playlists exposes those operations even if the provider playlist is unavailable;
confirmation replays the exact request without resolving more provider songs. Cached
completion is reconciled against current class placement IDs. If an instructor changed
the arrangement during a partial import, the explicit "Add remaining songs at end"
action preserves existing order, notes, and cues instead of restoring playlist order.
For pasted links, receipts are scoped to the signed-in account. Retry appends only
unresolved songs in source order after the current class placements. Storage loss or closing the browser tab is outside this
recovery guarantee.
