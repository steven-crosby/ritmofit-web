# Production Deployment & Recovery Runbook

Canonical operational procedure for the single Cloudflare Worker that serves `https://ritmofit.studio`
(API at `/api/*` + the built SPA from `apps/web/dist`). Deployments are **manual and production-facing** —
get owner confirmation before deploying (`AGENTS.md`). All commands run from the repo root unless noted;
API-scoped Wrangler commands use `pnpm --filter @ritmofit/api exec wrangler …`.

**Which machine.** Every Wrangler command against production in this runbook (deploy, tail,
`deployments status`, rollback, secrets, remote D1) runs only on a machine that holds the Cloudflare
credentials, the MacBook Neo or the Ritmo box, signed in by the owner with `wrangler login`
(`two-machine-rules.md` › 1; the Air is retired). A conductor may start `wrangler login` on the Neo or the Ritmo box so the owner can sign in and approve in that machine's browser; it never enters credentials or approves the consent screen, and it never runs `wrangler login` on any other machine. On an auth error, or a missing or expired session, start that flow when the owner is present, or stop and ask the owner to sign that machine in.

## Environment matrix

| Where                             | Contents                                                                                                                                                               | Notes                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `apps/api/wrangler.toml` `[vars]` | `BETTER_AUTH_URL`, `WEB_ORIGIN` (both `https://ritmofit.studio`)                                                                                                       | Committed, non-secret. The session cookie binds to `BETTER_AUTH_URL`.               |
| Worker secrets (prod)             | `BETTER_AUTH_SECRET`, `BETA_ALLOWED_EMAILS`, `ENCRYPTION_KEY`, `RESEND_API_KEY`, `EMAIL_FROM`, `SOUNDCLOUD_CLIENT_ID`/`_SECRET`, `SPOTIFY_CLIENT_ID`/`_SECRET`, Apple sign-in (`APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` or static `APPLE_CLIENT_SECRET`), Apple Music (`APPLE_MUSIC_TEAM_ID`, `APPLE_MUSIC_KEY_ID`, `APPLE_MUSIC_PRIVATE_KEY` or static `APPLE_MUSIC_DEVELOPER_TOKEN`) | `BETA_ALLOWED_EMAILS` is the private-beta account-creation allowlist. `wrangler secret list` shows names only. Never echo values in terminal logs or docs. |
| D1                                | database `ritmofit`, bound as `DB`                                                                                                                                     | Forward-only Drizzle migrations under `apps/api/migrations`. For the live level, run `pnpm --filter @ritmofit/api exec wrangler d1 migrations list ritmofit --remote` (don't trust a number hard-coded here). |
| Local dev                         | `apps/api/.dev.vars` (gitignored), `MOCK_PROVIDERS=true`, no `RESEND_API_KEY` (email logs to console)                                                                  | Never commit secrets.                                                               |

`MOCK_PROVIDERS` is unset in prod (live providers). **Auth target: email/password + Apple + Google
sign-in** on both web and iOS. Apple sign-in uses Better Auth plus a Worker-signed ES256 client-secret
JWT. Set `APPLE_CLIENT_ID` (the web Services ID), `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and
`APPLE_PRIVATE_KEY`; the legacy/static `APPLE_CLIENT_SECRET` fallback is accepted but expires and should
not be the default. The web Apple callback must be registered in Apple as
`https://ritmofit.studio/api/auth/callback/apple`. Google remains credential-gated by
`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`.

Apple Music is separate from Apple sign-in. Prefer `APPLE_MUSIC_TEAM_ID`, `APPLE_MUSIC_KEY_ID`, and
`APPLE_MUSIC_PRIVATE_KEY` so the Worker signs the developer token; `APPLE_MUSIC_DEVELOPER_TOKEN` remains
as a static fallback. Optional `APPLE_MUSIC_STOREFRONT` defaults to `us`.

SoundCloud OAuth connect uses `https://ritmofit.studio/api/v1/providers/soundcloud/callback` unless
`SOUNDCLOUD_REDIRECT_URI` overrides it. Spotify supports **both** server-side catalog/playlist search
(the client-credentials pair) **and** a per-user confidential Authorization Code connection. The
canonical scope set lives in `packages/music/src/spotify-oauth.ts`; it covers saved-library reads,
saved-playlist reads, and official Web Playback SDK/Connect playback. Do not duplicate the scope string
in this runbook. The callback is
`https://ritmofit.studio/api/v1/providers/spotify/callback` unless `SPOTIFY_REDIRECT_URI` overrides it,
and the registered Spotify dashboard URI must match exactly. There is still **no Spotify BPM path**
(permanent constraint — `music-providers.md`). Apple Music per-user connect uses **MusicKit JS** in the browser (no
redirect or new secret beyond the existing Apple Music developer-token creds): the SPA mints a
Music-User-Token and `POST`s it to `/providers/apple_music/connection`, stored encrypted.

Redirect-OAuth callbacks are top-level browser navigations, so the SPA's PWA service worker must keep
`/api/` in its `navigateFallbackDenylist`; otherwise the callback is captured by the SPA fallback.
Apple Music authorizes in-page and does not use this redirect path. Provider verification history belongs
in `HISTORY.md`; re-run the relevant live connect/playback checks after provider or auth changes instead
of treating an old verification note as current state.

**Optional automatic BPM lookup** (GetSongBPM) is likewise unprovisioned: `GETSONGBPM_API_KEY` is not
set in prod, so `POST /tracks/:id/bpm-lookup` returns a `503` with an instructor-facing fallback
message and manual BPM entry covers the loop. Set the key via
`pnpm --filter @ritmofit/api exec wrangler secret put GETSONGBPM_API_KEY`
post-launch to enable one-tap tempo fill (owner deferral, 2026-06-28). **BPM lookup is built but unprovisioned** (`GETSONGBPM_API_KEY` not set — activate at will); **Google sign-in is unprovisioned** (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` not set — activate when credentials are provisioned). Both tracked in `DEVELOPMENT_PLAN.md` → "Backlog / Open Items" → "Deferred (owner decision)."

## What is due: `pnpm release:status`

Each deploy that `scripts/deploy.sh` finishes leaves a `deploy/*` tag on the commit it shipped (see
[Deploy tag](#deploy-tag)). That tag is production's record in git; HISTORY stays the deploy log.
`pnpm release:status` runs `git fetch origin main '+refs/tags/deploy/*:refs/tags/deploy/*'` (the
`+` force-updates deploy tags, so one stale local copy cannot block anything), then reads local git
only. It never calls Cloudflare. It prints:

- the newest deploy tag, by creation date and then by name (name, commit, UTC time, Worker version
  from its message), with a warning when the tag is only local because its push failed;
- the `origin/main` tip, and each commit merged since, oldest first: PR number, squash SHA, title,
  whether it changes shipped code, and its owner-gate classes;
- a verdict: **deploy due**, with one `scripts/deploy.sh <sha>` step per deploy in merge order, or
  **nothing to ship** (no commit changes shipped code). With no deploy tag yet it says so and falls
  back to the newest HISTORY deploy entry.

**Shipped code** is a changed path that can change what production runs: anything under
`apps/api/`, `apps/web/` or `packages/`, plus the root build inputs `pnpm-lock.yaml`,
`pnpm-workspace.yaml`, `.pnpmfile.cjs`, `.npmrc`, `.nvmrc`, `tsconfig.base.json` and
`ritmofit_design_system/tokens.json`. Tests and their fixtures (`*.test.*`, `*.spec.*`,
`*.fixture.*`, `test/`, `__tests__/`, `__snapshots__/`, `vitest*.config.*`), Markdown (except files
the SPA serves from `apps/web/public/`) and the repo tools `apps/api/scripts/`, `apps/api/openapi/`,
`apps/api/drizzle.config.ts`, `apps/web/smoke/` and `apps/web/scripts/check-*` do not ship. Nor does
anything else: `scripts/`, `.github/`, `e2e/`, docs, task records, prompts, `ios-snapshot/` and the
root `package.json`.

A change is **deploy-alone** when one of its shipped files is owner-gated: `scripts/owner-gate.mjs`
classes D1 migrations / schema, auth / authz, provider / playback, or CI / deploy / infrastructure
(the agent-rules class never ships). It gets a step of its own (`AGENTS.md` › "Security And
Deployment"). Consecutive ordinary changes share a step. Each step still needs the owner's yes in
the session; the verdict is a list to ask about, not permission.

A Worker rollback (below) creates no tag, and neither does `wrangler secret put` or a dashboard
edit. After one, the newest tag no longer describes what production serves, and `release:status`
still counts from it. `scripts/deploy.sh` notices: it compares the live Worker version with the
newest tag's `worker version:` and refuses when they differ (see the live version check under
Pre-deploy). Say in the next deploy's ask what it ships again, and record the rollback or secret
change in HISTORY.

## Pre-deploy

Deploy with `scripts/deploy.sh`. It is the procedure below; do not run the gates and `wrangler deploy`
by hand unless you are debugging the script itself.

```bash
scripts/deploy.sh --self-check   # local guards only; does not deploy or call Cloudflare
scripts/deploy.sh                 # clean tree whose HEAD is origin/main
scripts/deploy.sh <sha>           # clean tree; HEAD may differ from origin/main
scripts/deploy.sh --allow-batch [sha]  # owner approved the batch in session; record in HISTORY
scripts/deploy.sh --accept-live <version-id> [sha]  # owner accepted this version in session; record in HISTORY
```

The script fetches `origin main` and the deploy tags (force-updated, as `release:status` does),
and refuses when `git status --porcelain` is not empty, with or without a SHA. A SHA does not
override a dirty tree. With no SHA it also refuses unless `HEAD` equals `origin/main`. A SHA deploys that commit from a clean tree whose HEAD is not
`origin/main`.

Before the guard, the script refuses unless `node -v`'s major matches `.nvmrc` (the file is `22`;
Node 24 or 26 does not pass).

**Deploy-alone guard.** Before it builds anything, the script runs
`node scripts/release-status.mjs --guard <sha>` over the range from the newest `deploy/*` tag to the
commit it is deploying. If that range holds a deploy-alone change and any other shipped change, it
refuses (exit 1), names them, and prints the steps to deploy instead, one `scripts/deploy.sh <sha>`
each. Nothing is built, uploaded or tagged. A range with one shipped change, or none (a redeploy of
the tag's commit), passes. For a commit older than the tag it passes and says the deploy takes the
newer changes back. **With no deploy tag yet it refuses:** the conductor backfills the first tag
(RF-245) before any deploy, or the owner approves `--allow-batch` in this session and the
conductor records that approval in HISTORY.

`--allow-batch` lets such a range through as one deploy. Pass it only when the owner, in the
session, has seen the steps and said to batch those changes; record the owner's words in that
deploy's HISTORY entry. The deploy tag's message records the batch (`batch: allowed by
--allow-batch (#789 with #790, #792)`). Never pass it on your own judgment or to save time.

After the guard, the script compares `wrangler secret list --format json` **names** to
`scripts/required-secrets.txt` and prints only missing requirement lines. It never prints secret
values, the raw list, or the allowlist. `BETA_ALLOWED_EMAILS` is one of those required names;
production HTTPS rejects every new account when it is absent.

`scripts/required-secrets.txt` is the committed list. Google sign-in and `GETSONGBPM_API_KEY` are
intentionally omitted (still unprovisioned). Apple sign-in accepts either the team/key/private-key
trio or static `APPLE_CLIENT_SECRET`. Apple Music accepts either its team/key/private-key trio or
static `APPLE_MUSIC_DEVELOPER_TOKEN`.

Before the gates, the script records `wrangler deployments status` (the rollback version) and lists
remote D1 migrations. If any migration is unapplied it exits. It does not apply migrations.

**Live version check.** The live Worker that `wrangler deployments status` shows should be the
newest deploy tag's `worker version:`. When both are known and differ, production is not the tag,
and this deploy replaces more than the range the guard checked. Three things make a new live
version without a tag: a rollback, `wrangler secret put` and a dashboard edit. The script refuses
(exit 1, nothing built or uploaded) and prints the live deployment's `Source:` line
(`Rollback`, `Secret Change`, `Upload`, …) so the owner can see which happened. When either version
is unknown it says so and goes on.

`--accept-live <version-id>` is the only way past that refusal; `--allow-batch` does not clear it.
The ID must be the single live version at 100%, or the script refuses. Pass it only when the owner,
in the session, has seen the live version and its source and said to deploy over it. Record the
owner's words in that deploy's HISTORY entry. For a [rollback rehearsal](#rollback-rehearsal),
the approval request that names `<previous-version-id>` as the version the rollback will publish
and the forward deploy will replace satisfies the requirement to show the owner the live version.
The script still checks the actual live version before proceeding. The tag message records it as
`live: accepted <version-id> (owner, in session)`.

## Deploy

**Migrations before code.** If the change adds migrations, apply them to remote D1 _before_
`scripts/deploy.sh`, so the new code never runs against an un-migrated database. The script only
lists; it will not continue while any are unapplied, and it will not apply them:

```bash
pnpm --filter @ritmofit/api exec wrangler d1 migrations apply ritmofit --remote
scripts/deploy.sh
```

### Expand-only migrations

Migrations only add tables, columns, or indexes. Apply them with the command above, then
`scripts/deploy.sh`. The script only lists remote D1. It will not continue while any migration is
unapplied, and it does not apply migrations.

A drop, a rename, or a type change that loses data waits for a later deploy. Ship it only after the
Worker that is running no longer depends on the old table, column, or type. The previous Worker has
to keep running against the schema you just applied, so rolling back to that previous version is
safe. Leave D1 where it is: `wrangler rollback` does not un-apply a migration.

### /tmp worktree

The script does not build the checkout you invoke it from. After it resolves the commit, it creates
a detached worktree at `/tmp/ritmofit-deploy.<random>` (`git worktree add --detach`) and runs
`pnpm install --frozen-lockfile`, the gates, the SPA build, and `wrangler deploy` there. On exit it
`git worktree remove --force`s that path. A dirty tree always refuses, so a dirty lane checkout
cannot be what gets uploaded. With no SHA, HEAD must also equal `origin/main`. A SHA is only how a
clean checkout deploys a commit that is not `origin/main`.

### Design system

`ritmofit_design_system` is not a workspace package. It has no dependencies and no lockfile, so
there is no `npm ci` for it. Do not add an install step. The gate is
`(cd ritmofit_design_system && npm run verify)`, and it runs with node only.

The deploy script's `run_gates` checks formatting, types, lint, design tokens, theme classes, unit
and integration tests, the web build, OpenAPI drift, iOS contract parity, and the dependency audit.
CI also runs the owner-gate, RF-trace, release-status and theme-class self-tests, task-system tests
and board validation, PR trace enforcement, and the Playwright browser smoke. Those checks run
outside `run_gates`. After the local gates, the deploy script builds the SPA again, then deploys. `pnpm --filter @ritmofit/api run deploy` is
only `wrangler deploy` and does not build web or set a message. The shell script calls:

```bash
pnpm --filter @ritmofit/web build
pnpm --filter @ritmofit/api exec wrangler deploy --message <short-sha>
```

Note the printed **Current Version ID** and the built SPA entry-asset hash (`built entry:` in the
script log). They prove different parts of the single-origin release: the version identifies Worker
code/bindings, while the asset hash identifies the served SPA. Never infer that checking only one
proves production matches the merged commit.

## Post-deploy smoke

The script runs this after `wrangler deploy`. It is not a second manual checklist.

**One agreeing fetch is not enough.** During the propagation window, edge nodes hold different
versions of `index.html`, so cache-busted fetches **alternate** between the old and new entry — a
single check can hit either and tell you nothing. The script reads the built entry from
`apps/web/dist/index.html` in the deploy worktree, then fetches
`https://ritmofit.studio/?cb=…` with `Cache-Control: no-cache` up to **30** times, sleeping 10
seconds between tries. It continues until **three consecutive** fetches match the built entry. If
that does not happen, it exits 1 and prints every hash it saw (`(none)` when a response had no
entry).

Observed 2026-07-27 on Worker `75fc1b8d`: the first post-deploy fetch returned the **previous**
entry, then four cache-busted fetches alternated old/new/old/new before settling a couple of minutes
later. Thirty tries covers that window. Only once it has settled is a mismatch worth investigating.

It then checks the fixed status list in `scripts/production-smoke.txt` (status only; response bodies
are not printed):

| URL                                      | Expected |
| ---------------------------------------- | -------- |
| `https://ritmofit.studio/`               | 200      |
| `https://ritmofit.studio/api/v1/health`  | 200      |
| `https://ritmofit.studio/api/v1/classes` | 401      |
| `https://ritmofit.studio/api/v1/explore` | 401      |
| `https://ritmofit.studio/api/v1/teams`   | 401      |

On `GET /api/v1/health` it also requires these response-header names: Strict-Transport-Security,
Content-Security-Policy, X-Frame-Options, X-Content-Type-Options, Referrer-Policy,
Permissions-Policy. It prints the matching header lines only.

Also smoke mounted launch routes so accidental route regressions show up as something other than
`404 NOT_FOUND`: class shares, playlist import, cover upload serving, provider search/import, and the
class cover/tag endpoints should reach their real handlers and fail as `401`/`403`/validation/domain
errors when unauthenticated or given invalid test data.

For UI-affecting changes, also run the browser smokes against a local stack (see
`apps/web/smoke/README.md`). Confirm the new Worker version with
`pnpm --filter @ritmofit/api exec wrangler deployments status`, and independently confirm the served
SPA entry hash matches the build. A matching Worker version does not prove static-asset alignment, and a
matching SPA hash does not prove the API Worker is current.

## Deploy tag

Once the propagation loop, the status list and the security headers have all passed, the script
creates an annotated tag on the deployed commit and pushes only that ref
(`git push --no-follow-tags origin refs/tags/<name>:refs/tags/<name>`, never `--tags`, and
`--no-follow-tags` so `push.followTags` sends nothing else), trying up to three times. Only
`scripts/deploy.sh` creates deploy tags, apart from RF-245's one-time backfill of the 2026-11-23
`1eed288` deploy and the exit-3 recovery it prints. No workflow runs on a tag push.

- **Name:** `deploy/<UTC YYYY-MM-DDTHHMMZ>-<sha7>`, the minute `wrangler deploy` returned, for
  example `deploy/2026-11-24T0237Z-1eed288`. The newest tag is the latest created (the tagger
  date), then the latest by name.
- **Message:** `commit:` (full SHA), `deployed:` (UTC time), `worker version:` (from the file
  `wrangler deploy` writes when `WRANGLER_OUTPUT_FILE_PATH` is set), `rollback version:` (the
  version or versions `wrangler deployments status` showed before the upload), `spa entry:` (the
  built entry the propagation loop matched), `since:` (the previous deploy tag), and only when they
  apply, `batch:` (an allowed batch) and `live: accepted …` (an accepted live version). A version the
  script could not read says `unknown`, with a warning; put the real one in HISTORY.
- **Exit 3:** the deploy went out and passed its checks, but the tag was not created or not pushed.
  The deploy stands: do not roll back for this. The script prints the exact command. After a failed
  push the tag exists locally, and
  `git push --no-follow-tags origin refs/tags/<name>:refs/tags/<name>` from the repo root sends it.
  Until it is pushed, `pnpm release:status` warns that the newest tag is only local. Record the
  deploy in HISTORY as usual, including the tag name.
- **Upload kept, check failed:** when the upload succeeded but the script then stopped (the
  propagation loop, the status list or the header check failed, or it was interrupted, SIGTERM and
  SIGHUP included), it exits non-zero without a tag. It says "the script stopped after the upload"
  and prints the `git tag -a … && git push …` command and the message file for this deploy. Follow
  [Rollback / recovery](#rollback--recovery) first. Run that command only if the owner keeps the
  deploy instead of rolling it back.
- **Upload failed or interrupted:** if Wrangler fails or the script is interrupted before it
  confirms the upload, the Worker may already be live. Run
  `pnpm --filter @ritmofit/api exec wrangler deployments status`. If a new version is at 100%,
  production changed without a tag: tell the owner, and follow this runbook (roll back, or deploy
  again once the owner accepts the live version).

A tag records what the script shipped, not what serves now: a rollback or a dashboard change leaves
no tag. When production state matters, the Worker version and served SPA entry checks in this
runbook still decide.

## Tail watch

After `scripts/deploy.sh` exits 0, watch live logs for about 5 minutes. The script does not tail.

```bash
pnpm --filter @ritmofit/api exec wrangler tail
```

Stop the tail (Ctrl-C) when those 5 minutes are up. Do not copy cookies, tokens, or authorization
headers out of the output. Read the HTTP status on each event. A `5xx` the Worker returned still
counts when the invocation did not throw. An uncaught error counts as an exception.

Stop and roll the Worker back (see Rollback / recovery) when the tail shows any of these:

- An exception.
- A burst of `5xx` responses.
- A failed health check. `/api/v1/health` has to stay `200`. `503` with `status: "unavailable"` is a
  failed health check.
- An auth failure that is not an expected unauthenticated `401`. Those `401`s are the smoke-list
  routes with no session: `/api/v1/classes`, `/api/v1/explore`, and `/api/v1/teams`. A `401` on a
  public route (`/` or `/api/v1/health`), or a failure from sign-in, a callback, or an authenticated
  request, means stop and roll back.

A quiet tail is not a substitute for the smoke checks above. The propagation loop, the status list
in `scripts/production-smoke.txt`, and the security-header check still have to pass. The tail only
shows requests that arrived while it was running.

## Authed production smoke

The curls above are unauthenticated. They do not prove a session, an authed D1 read, or that the
smoke account can still use Spotify. After that public smoke, run this check. It does
not replace the deploy procedure.

The session token for that account lives only in `apps/api/.qa-beta-token`. `.gitignore` lists
`apps/api/.qa-beta-token`. Never commit the file, print the token, or paste it into a log. The file
is one line: the session cookie value, or a single assignment. Production https uses
`__Secure-better-auth.session_token`. `http` and `localhost` use `better-auth.session_token`.
Either name is accepted in the file. Lines that start with `#` are comments. The smoke account
is the owner's own Ritmo account (owner, 2026-11-23): an allowlisted beta user with a working
Spotify connection.

```bash
pnpm --filter @ritmofit/api exec tsx scripts/authed-production-smoke.ts
```

`SMOKE_BASE_URL` overrides the default `https://ritmofit.studio`. The script sends
`__Secure-better-auth.session_token` when that base URL is https, and
`better-auth.session_token` for http and localhost. It prints paths and status codes only.
It exits non-zero unless both of these return 200:

- `GET /api/v1/classes`
- the Spotify connection check, `GET /api/v1/providers/spotify/playlists` (the stored grant can list
  that account's playlists; the body is discarded)

401 means the token is missing or expired. 409 on the Spotify check means that account needs to
reconnect Spotify. A redirect is not followed and does not count as 200.

**Renewing the token.** Only the owner renews it, because it is the owner's session; agents never
sign in or handle the value. Sign in on ritmofit.studio in a browser, open DevTools › Application ›
Cookies › `https://ritmofit.studio`, and copy the value of `__Secure-better-auth.session_token` as the
last thing copied. Then, from the repo root:

```bash
(umask 077 && pbpaste > apps/api/.qa-beta-token) && chmod 600 apps/api/.qa-beta-token
```

The token is the owner's live browser session: signing out of that browser ends it, and the smoke
then returns 401. Never use it for checks that sign out. Never screenshot or paste the value. If it
is exposed, sign out on ritmofit.studio (that ends the session) and save a fresh one. When the token
is missing or expired at a deploy, that deploy's HISTORY entry names the skipped authed smoke and
the reason, so it is never skipped silently.

`GET /api/v1/health` stays public. It runs D1 `SELECT 1` and includes `database` plus a `secrets`
object of booleans for required-secret presence. It never returns secret values. A missing database
binding or a failed `SELECT 1` responds **503** with `status: "unavailable"` and `database: false`,
so it does not look healthy. HTTP 200 on `/api/v1/health` means the probe returned a row. A false
secret boolean is reported as `false` and does not by itself change that status.

## Rollback / recovery

The [recorded recovery check](archive/REVIEW.md) listed retained Worker versions and retrieved
the current D1 Time Travel bookmark. Both were read-only observations. The check did not execute
a Worker rollback or a D1 restore.

### Worker code rollback

Cloudflare retains prior Worker versions. Use this after an expand-only migration too: the previous
Worker still matches the new schema. To revert code to a known-good version:

```bash
pnpm --filter @ritmofit/api exec wrangler deployments list     # find the last-good Version ID
pnpm --filter @ritmofit/api exec wrangler rollback <version-id> -m "reason"
```

This re-publishes that version's code **and bindings**; it does **not** touch D1 data. It creates
no deploy tag, so the newest `deploy/*` tag is then ahead of production (see
[What is due](#what-is-due-pnpm-releasestatus)); record the rollback in HISTORY.

Run production Wrangler commands on the MacBook Neo or the Ritmo box using the owner's own
Wrangler session on that machine
([machine rules, §1](two-machine-rules.md#1-machines-and-their-limits)). If the session has
expired, the owner signs that machine in again. If both credentialed machines are off, hand
recovery to the owner. Once a credentialed machine is available, use the live
`wrangler deployments list` output for the production Worker to select the last known-good
Version ID before issuing the rollback command.

### D1 point-in-time restore (data recovery)

D1 Time Travel keeps ~30 days of history. To inspect or restore:

```bash
pnpm --filter @ritmofit/api exec wrangler d1 time-travel info ritmofit          # current bookmark
pnpm --filter @ritmofit/api exec wrangler d1 time-travel restore ritmofit \
  --bookmark=<bookmark>           # or --timestamp=<ISO8601>
```

### Migration interaction (important)

Drizzle migrations are **forward-only** and are never rewritten after application. A Worker rollback
does **not** un-apply a migration. Follow the expand-only rule: the migration only added tables,
columns, or indexes, so the previous Worker still runs on the new schema. Roll the **code** back to
the prior version and leave D1 where it is.

If a migration was destructive anyway, and the previous Worker cannot read the new schema, restore
D1 with Time Travel to just before that migration **and** roll the code back. Then fix forward with
a corrected expand-only migration. Do both together so code and schema stay compatible.

### Rollback rehearsal

**Run this only when the owner asks.** It moves production back to an older Worker version, then
deploys that commit forward again. It is not part of a normal deploy. The forward deploy needs
`--accept-live <previous-version-id>`, because production then runs the rolled-back version, not the
newest tag's Worker. So the agent asks the owner for both, the rehearsal and that `--accept-live`,
in the same message, and records the owner's words in HISTORY. Before asking, confirm that
`git rev-parse <newest deploy/* tag>^{commit}` equals `<sha>`, so the forward deploy re-ships only
what the rollback took back.

Select `<previous-version-id>` from the production Worker's live `wrangler deployments list`
before asking for rehearsal approval. The pre-deploy script output can help identify the row.
`<sha>` is the commit to put back in front, deployed from a clean tree with `scripts/deploy.sh`.
Do not run `wrangler deploy` yourself.

Roll the Worker back:

```bash
pnpm --filter @ritmofit/api exec wrangler deployments list
pnpm --filter @ritmofit/api exec wrangler rollback <previous-version-id> -m "rollback rehearsal"
```

That re-publishes the named version's code and bindings. It does not touch D1, and it does not run
the script's smoke. Run the smoke checks below before going forward. If they fail, stop.

Deploy forward again:

```bash
scripts/deploy.sh --accept-live <previous-version-id> <sha>
```

The newest deploy tag is already on `<sha>`, so the deploy-alone guard sees nothing new. The live
version check sees production on `<previous-version-id>`, not the tag's Worker, and passes only
with that `--accept-live`, which the owner approved together with the rehearsal. Never use
`--allow-batch` for this. The script then tags `<sha>` again with this deploy's time and versions,
and the tag message records `live: accepted <previous-version-id> (owner, in session)`.

The script's upload line, which you do not run yourself, is:

```bash
pnpm --filter @ritmofit/api exec wrangler deploy --message <short-sha>
```

The script then runs the propagation loop, `scripts/production-smoke.txt`, and the security-header
check. When it exits 0, confirm the smoke checks below and run the tail watch.

#### Smoke checks after each direction

Run these after the rollback, and again after the forward deploy:

- `pnpm --filter @ritmofit/api exec wrangler deployments status` shows the version just published,
  at 100%. After rollback that is `<previous-version-id>`. After the forward deploy it is the
  version the script just uploaded.
- The status list in `scripts/production-smoke.txt`: `/` and `/api/v1/health` return `200`;
  `/api/v1/classes`, `/api/v1/explore`, and `/api/v1/teams` return `401`.
- `GET /api/v1/health` carries the security-header names from Post-deploy smoke:
  Strict-Transport-Security, Content-Security-Policy, X-Frame-Options, X-Content-Type-Options,
  Referrer-Policy, Permissions-Policy.
- Three consecutive cache-busted fetches of `https://ritmofit.studio/?cb=…` with
  `Cache-Control: no-cache`, 10 seconds apart, agree on that version's SPA entry hash. After
  rollback, the hash is the previous release's entry. One agreeing fetch is not enough.
- When `apps/api/.qa-beta-token` is present, run the authed production smoke. Do not print the
  token.

On the way forward, `scripts/deploy.sh` already runs the status list, the header check, and the
propagation loop before it exits. Still confirm `wrangler deployments status`, still run the authed
smoke when the token file is present, and still watch the tail. On the way back, `wrangler rollback`
runs none of those checks.

## References

- Manual deploy + migration ordering: `AGENTS.md` › "Security And Deployment".
- Deploy chronology: `ritmofit_dev_plan/HISTORY.md` (the archived
  `ritmofit_dev_plan/archive/REVIEW_HISTORY.md` holds the pre-launch remediation log) — one dated entry
  per production deploy or material production-state finding. Determine current live state with the
  commands in this runbook rather than a historical entry.
- Session close hygiene: `agent-prompts/daily/close-session.md`.
