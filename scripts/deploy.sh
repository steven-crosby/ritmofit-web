#!/usr/bin/env bash
set -euo pipefail

# Deploy the Cloudflare Worker that serves https://ritmofit.studio.
# See ritmofit_dev_plan/deployment-runbook.md.
#
#   scripts/deploy.sh              # clean tree whose HEAD is origin/main
#   scripts/deploy.sh <sha>        # clean tree; HEAD may differ from origin/main
#   scripts/deploy.sh --allow-batch [sha]  # owner approved the batch in session; record in HISTORY
#   scripts/deploy.sh --accept-live <version-id> [sha]  # owner accepted this version in session; record in HISTORY
#   scripts/deploy.sh --self-check # local guards only; does not deploy
#
# A dirty tree always refuses, including when a sha is passed. The sha only
# permits a HEAD that is not origin/main.
#
# Before building, the deploy-alone guard (scripts/release-status.mjs --guard)
# refuses a range from the newest deploy/* tag to the commit that mixes a
# deploy-alone change with other shipped changes, and prints the steps. It also
# refuses when there is no deploy tag yet. --allow-batch lets these through;
# pass it only on the owner's word in this session and record that word in HISTORY.
#
# Before the gates, it refuses when production's live Worker is not the newest
# tag's (a rollback, a secret change or a dashboard edit). Only
# --accept-live <the live version id>, on the owner's word in this session
# recorded in HISTORY, lets that through;
# --allow-batch does not.
#
# The script checks out a detached worktree under /tmp and builds there.
# ritmofit_design_system has no lockfile and no dependencies: do not npm ci.
#
# After every post-deploy check passes, it tags the deployed commit
# deploy/<UTC YYYY-MM-DDTHHMMZ>-<sha7> and pushes only that tag. Exit 3 means
# the deploy stands but the tag did not reach origin; the script prints the
# command that pushes it.

PROPAGATION_TRIES=30
PROPAGATION_SLEEP_SECONDS=10
PROPAGATION_CONSECUTIVE=3
TAG_PUSH_TRIES=3
TAG_PUSH_SLEEP_SECONDS=5
# Exit status when the deploy went out but its tag was not created or pushed.
TAG_FAILED_EXIT=3

# Set by deploy_guard for the live-version check and the tag message.
DEPLOY_SINCE="none"
DEPLOY_SINCE_WORKER="unknown"
DEPLOY_BATCH=""
# The version id passed with --accept-live, and the tag-message line it adds.
DEPLOY_ACCEPT_LIVE=""
DEPLOY_LIVE_NOTE=""
# Read by on_deploy_exit: after an upload whose later check failed, it prints
# how to tag the deploy if the owner keeps it.
DEPLOY_SHA=""
DEPLOY_UPLOADING=0
DEPLOY_UPLOADED=0
DEPLOY_TAGGING=0
DEPLOY_TAG_NAME=""
DEPLOY_TAG_MSG=""

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REQUIRED_SECRETS_FILE="${SCRIPT_DIR}/required-secrets.txt"
SMOKE_FILE="${SCRIPT_DIR}/production-smoke.txt"
RELEASE_STATUS="${SCRIPT_DIR}/release-status.mjs"

usage() {
  printf '%s\n' \
    "usage: scripts/deploy.sh [--allow-batch] [--accept-live <version-id>] [sha]" \
    "       scripts/deploy.sh --self-check" \
    "git status --porcelain must be empty. A dirty tree always refuses." \
    "With no sha, HEAD must equal origin/main. A sha deploys that commit anyway." \
    "--allow-batch lets a deploy-alone change ship with other changes, or a deploy go" \
    "ahead with no deploy tag yet. --accept-live <version-id> accepts a live Worker" \
    "that is not the newest tag's; it must be the version at 100%. Pass either only" \
    "when the owner said so in this session, and record the owner's words in HISTORY."
}

nvmrc_major() {
  local contents="$1"
  local line major
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%%#*}"
    line="${line//[[:space:]]/}"
    [[ -z "$line" ]] && continue
    line="${line#v}"
    line="${line#V}"
    major="${line%%.*}"
    if [[ ! "$major" =~ ^[0-9]+$ ]]; then
      return 1
    fi
    printf '%s\n' "$major"
    return 0
  done <<< "$contents"
  return 1
}

node_major() {
  local version="$1"
  version="${version#v}"
  version="${version#V}"
  version="${version%%.*}"
  if [[ ! "$version" =~ ^[0-9]+$ ]]; then
    return 1
  fi
  printf '%s\n' "$version"
}

assert_node_major() {
  local nvmrc_contents="$1"
  local node_version="$2"
  local required actual
  if ! required="$(nvmrc_major "$nvmrc_contents")"; then
    printf '%s\n' "node check failed: .nvmrc has no major version" >&2
    return 1
  fi
  if ! actual="$(node_major "$node_version")"; then
    printf '%s\n' "node check failed: could not read a node major from '${node_version}'" >&2
    return 1
  fi
  if [[ "$actual" != "$required" ]]; then
    printf '%s\n' "node major ${actual} does not match .nvmrc ${required}" >&2
    return 1
  fi
  printf '%s\n' "node major ${actual} matches .nvmrc"
}

# Prints the commit to deploy. A dirty tree always refuses. With no argument,
# HEAD must equal origin/main. An explicit sha skips only that HEAD check.
resolve_deploy_sha() {
  if [[ -n "$(git status --porcelain)" ]]; then
    printf '%s\n' "refusing to deploy: git status --porcelain is not empty" >&2
    return 1
  fi
  if [[ $# -gt 0 && -n "${1:-}" ]]; then
    git rev-parse --verify "${1}^{commit}"
    return 0
  fi
  local head origin_main
  head="$(git rev-parse HEAD)"
  origin_main="$(git rev-parse origin/main)"
  if [[ "$head" != "$origin_main" ]]; then
    printf '%s\n' "refusing to deploy: HEAD ${head} is not origin/main ${origin_main}" >&2
    return 1
  fi
  printf '%s\n' "$head"
}

create_deploy_worktree() {
  local sha="$1"
  local wt
  wt="$(mktemp -d /tmp/ritmofit-deploy.XXXXXX)"
  rmdir "$wt"
  git worktree add --detach "$wt" "$sha" >&2
  printf '%s\n' "$wt"
}

# Read wrangler secret list JSON on stdin. Write names only, one per line.
# Never prints the raw payload or any field other than a safe name.
secret_names_from_json() {
  node -e '
    const fs = require("fs");
    let data;
    try {
      const raw = fs.readFileSync(0, "utf8");
      const start = raw.indexOf("[");
      const end = raw.lastIndexOf("]");
      if (start < 0 || end < start) throw new Error("no array");
      data = JSON.parse(raw.slice(start, end + 1));
    } catch (err) {
      console.error("wrangler secret list was not a JSON array; refusing to print the response");
      process.exit(1);
    }
    if (!Array.isArray(data)) {
      console.error("wrangler secret list was not a JSON array; refusing to print the response");
      process.exit(1);
    }
    for (const item of data) {
      const name = item && typeof item === "object" ? item.name : null;
      if (typeof name !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(name)) {
        console.error("secret list entry had an unexpected name; refusing to print it");
        process.exit(1);
      }
      process.stdout.write(name + "\n");
    }
  '
}

# Return 0 when every + -separated name is in present_file.
group_present() {
  local group="$1"
  local present_file="$2"
  local names="$group"
  local name
  while [[ -n "$names" ]]; do
    name="${names%%+*}"
    if [[ "$names" == *"+"* ]]; then
      names="${names#*+}"
    else
      names=""
    fi
    if [[ -z "$name" ]]; then
      return 2
    fi
    if ! grep -qx -- "$name" "$present_file"; then
      return 1
    fi
  done
  return 0
}

# Return 0 if one |-separated alternative in the requirement line is present.
requirement_satisfied() {
  local line="$1"
  local present_file="$2"
  local alternatives="$line"
  local alternative status
  while [[ -n "$alternatives" ]]; do
    alternative="${alternatives%%|*}"
    if [[ "$alternatives" == *"|"* ]]; then
      alternatives="${alternatives#*|}"
    else
      alternatives=""
    fi
    if [[ -z "$alternative" ]]; then
      return 2
    fi
    if group_present "$alternative" "$present_file"; then
      return 0
    else
      status=$?
    fi
    if [[ "$status" -eq 2 ]]; then
      return 2
    fi
  done
  return 1
}

check_required_secrets() {
  local spec_file="$1"
  local present_file="$2"
  local line trimmed missing=0 status
  while IFS= read -r line || [[ -n "$line" ]]; do
    trimmed="${line%%#*}"
    trimmed="${trimmed//[[:space:]]/}"
    [[ -z "$trimmed" ]] && continue
    if requirement_satisfied "$trimmed" "$present_file"; then
      continue
    else
      status=$?
    fi
    if [[ "$status" -eq 2 ]]; then
      printf '%s\n' "required-secrets list has an empty name in: ${trimmed}" >&2
      return 1
    fi
    printf '%s\n' "missing required secret: ${trimmed}" >&2
    missing=1
  done < "$spec_file"
  [[ "$missing" -eq 0 ]]
}

print_hashes() {
  local label="$1"
  shift
  printf '%s\n' "$label"
  printf '%s\n' "hashes seen:"
  if [[ $# -gt 0 ]]; then
    printf '%s\n' "$@"
  fi
}

propagation_loop() {
  local expected="$1"
  local max_tries="$2"
  local sleep_s="$3"
  local consecutive_needed="$4"
  local fetcher="$5"
  local -a seen=()
  local consecutive=0
  local i hash hash_file
  # Redirect the fetcher instead of capturing it. A command substitution would
  # run it in a subshell and drop any in-shell progress it records.
  hash_file="$(mktemp)"
  for ((i = 1; i <= max_tries; i++)); do
    "$fetcher" "$i" >"$hash_file"
    hash="$(tr -d '\n' <"$hash_file")"
    seen+=("$hash")
    if [[ "$hash" == "$expected" ]]; then
      consecutive=$((consecutive + 1))
      if [[ "$consecutive" -ge "$consecutive_needed" ]]; then
        rm -f "$hash_file"
        print_hashes "propagation ok after ${i} tries; expected ${expected}" "${seen[@]}"
        return 0
      fi
    else
      consecutive=0
    fi
    if [[ "$i" -lt "$max_tries" && "$sleep_s" != "0" ]]; then
      sleep "$sleep_s"
    fi
  done
  rm -f "$hash_file"
  print_hashes "propagation failed after ${max_tries} tries; expected ${expected}" "${seen[@]}"
  return 1
}

fetch_entry_hash() {
  local nonce="$1"
  local body hash
  body="$(
    curl -sS --max-time 20 -H 'Cache-Control: no-cache' \
      "https://ritmofit.studio/?cb=${nonce}-${RANDOM}" || true
  )"
  hash="$(printf '%s\n' "$body" | grep -oE -m 1 'assets/index-[A-Za-z0-9_-]+\.js' || true)"
  if [[ -z "$hash" ]]; then
    printf '%s\n' "(none)"
  else
    printf '%s\n' "$hash"
  fi
}

curl_status() {
  local url="$1"
  curl -sS -o /dev/null --max-time 20 -w '%{http_code}' "$url"
}

smoke_statuses() {
  local file="$1"
  local fetcher="${2:-curl_status}"
  local line url expected got fails=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%%#*}"
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [[ -z "$line" ]] && continue
    read -r url expected <<< "$line"
    if [[ -z "$url" || -z "$expected" || ! "$expected" =~ ^[0-9][0-9][0-9]$ ]]; then
      printf '%s\n' "bad smoke line: ${line}" >&2
      return 1
    fi
    got="$("$fetcher" "$url")"
    if [[ "$got" != "$expected" ]]; then
      printf '%s\n' "smoke failed: ${url} expected ${expected} got ${got}" >&2
      fails=1
    else
      printf '%s\n' "smoke ok: ${url} ${got}"
    fi
  done < "$file"
  [[ "$fails" -eq 0 ]]
}

security_headers_ok() {
  local dump="$1"
  local token missing=0
  for token in strict-transport content-security x-frame x-content-type referrer permissions; do
    if ! grep -qi "$token" <<< "$dump"; then
      printf '%s\n' "missing security header matching: ${token}" >&2
      missing=1
    fi
  done
  [[ "$missing" -eq 0 ]] || return 1
  printf '%s\n' "security headers present"
  grep -iE 'strict-transport|content-security|x-frame|x-content-type|referrer|permissions' <<< "$dump"
}

fetch_security_headers() {
  curl -sS -D - -o /dev/null --max-time 20 https://ritmofit.studio/api/v1/health
}

run_gates() {
  pnpm format:check
  pnpm -r typecheck
  pnpm lint
  # ritmofit_design_system has no dependencies and no lockfile. There is no
  # npm ci. verify runs with node only.
  (cd ritmofit_design_system && npm run verify)
  pnpm --filter @ritmofit/web theme-classes
  pnpm test
  pnpm --filter @ritmofit/api test:integration
  pnpm --filter @ritmofit/web build
  pnpm --filter @ritmofit/api openapi
  git diff --exit-code apps/api/openapi/openapi.json
  pnpm --filter @ritmofit/api contract-parity
  pnpm audit:ci
}

# Runs the deploy-alone guard (scripts/release-status.mjs --guard) for sha in the
# current repo and prints its report. Sets DEPLOY_SINCE (the newest deploy tag,
# or "none"), DEPLOY_SINCE_WORKER (that tag's Worker version) and DEPLOY_BATCH
# (set only for an --allow-batch batch). Returns 1 when the range must not ship
# as one deploy, when there is no deploy tag yet, or when the guard could not
# decide; nothing has been built or uploaded at that point.
deploy_guard() {
  local sha="$1"
  local allow="${2:-}"
  local out line status=0
  out="$(mktemp)"
  if [[ "$allow" == "allow" ]]; then
    node "$RELEASE_STATUS" --guard "$sha" --allow-batch >"$out" || status=$?
  else
    node "$RELEASE_STATUS" --guard "$sha" >"$out" || status=$?
  fi
  DEPLOY_SINCE="none"
  DEPLOY_SINCE_WORKER="unknown"
  DEPLOY_BATCH=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    printf '%s\n' "$line"
    case "$line" in
      "since: "*) DEPLOY_SINCE="${line#since: }" ;;
      "since-worker: "*) DEPLOY_SINCE_WORKER="${line#since-worker: }" ;;
      "batch: "*) DEPLOY_BATCH="${line#batch: }" ;;
    esac
  done <"$out"
  rm -f "$out"
  if [[ "$status" -ne 0 ]]; then
    printf '%s\n' "deploy guard stopped the deploy (exit ${status}); nothing was built or uploaded" >&2
    return 1
  fi
}

# deploy_tag_name <40-hex sha> <UTC YYYY-MM-DDTHH:MM:SSZ>
# Prints deploy/<YYYY-MM-DDTHHMMZ>-<sha7>.
deploy_tag_name() {
  local sha="$1"
  local when="$2"
  local sha_re='^[0-9a-f]{40}$'
  local when_re='^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}):([0-9]{2}):[0-9]{2}Z$'
  if [[ ! "$sha" =~ $sha_re ]]; then
    printf '%s\n' "deploy tag: not a full commit sha: ${sha}" >&2
    return 1
  fi
  if [[ ! "$when" =~ $when_re ]]; then
    printf '%s\n' "deploy tag: not a UTC time: ${when}" >&2
    return 1
  fi
  printf 'deploy/%sT%s%sZ-%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" \
    "${sha:0:7}"
}

# deploy_tag_message <sha> <deployed UTC> <worker version> <rollback version>
#   <SPA entry> <since tag> [batch] [live line]
deploy_tag_message() {
  printf '%s\n' \
    "deploy ${1:0:7} to production" \
    "" \
    "commit: ${1}" \
    "deployed: ${2}" \
    "worker version: ${3}" \
    "rollback version: ${4}" \
    "spa entry: ${5}" \
    "since: ${6}"
  if [[ -n "${7:-}" ]]; then
    printf '%s\n' "batch: ${7}"
  fi
  if [[ -n "${8:-}" ]]; then
    printf '%s\n' "${8}"
  fi
}

# Prints the Worker version ID from the file wrangler deploy writes when
# WRANGLER_OUTPUT_FILE_PATH is set (one JSON object per line), or "unknown".
# Prints nothing else from the file.
worker_version_from_output() {
  node -e '
    const fs = require("fs");
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    let id = "unknown";
    let text = "";
    try {
      text = fs.readFileSync(process.argv[1], "utf8");
    } catch {}
    for (const line of text.split("\n")) {
      try {
        const entry = JSON.parse(line);
        if (entry && entry.type === "deploy" && uuid.test(entry.version_id)) id = entry.version_id;
      } catch {}
    }
    process.stdout.write(id + "\n");
  ' "$1"
}

# Prints the versions a captured `wrangler deployments status` named, as
# "<id> (<pct>%)" joined by ", ", or "unknown". Colour codes are ignored.
rollback_version_from_status() {
  node -e '
    const fs = require("fs");
    let text = "";
    try {
      text = fs.readFileSync(process.argv[1], "utf8");
    } catch {}
    text = text.replace(/\u001b\[[0-9;]*m/g, "");
    const re = /\(([\d.]+)%\)\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g;
    const found = [...text.matchAll(re)].map((m) => m[2] + " (" + m[1] + "%)");
    process.stdout.write((found.length ? found.join(", ") : "unknown") + "\n");
  ' "$1"
}

# tag_deploy <repo> <tag name> <sha> <message file>
# Creates the annotated deploy tag and pushes only that ref. The deploy has
# already happened, so a failure never undoes it: it says so, prints what to
# run, and returns TAG_FAILED_EXIT.
tag_deploy() {
  local repo="$1"
  local name="$2"
  local sha="$3"
  local msg="$4"
  local try
  if ! git -C "$repo" tag -a "$name" "$sha" -F "$msg"; then
    printf '%s\n' \
      "DEPLOYED ${sha:0:7}, but creating the deploy tag ${name} failed." \
      "The deploy stands; do not roll back for this. From the repo root, save the message below" \
      "to a file, then run:" \
      "  git tag -a ${name} ${sha} -F <that file> && $(tag_push_command "$name")" \
      "and record the deploy in HISTORY as usual. Tag message:" >&2
    cat "$msg" >&2
    return "$TAG_FAILED_EXIT"
  fi
  printf '%s\n' "tagged ${sha:0:7} as ${name}"
  for ((try = 1; try <= TAG_PUSH_TRIES; try++)); do
    # --no-follow-tags: push.followTags must not send any other tag with it.
    if git -C "$repo" push --no-follow-tags origin "refs/tags/${name}:refs/tags/${name}"; then
      printf '%s\n' "pushed ${name} to origin"
      return 0
    fi
    if [[ "$try" -lt "$TAG_PUSH_TRIES" && "$TAG_PUSH_SLEEP_SECONDS" != "0" ]]; then
      sleep "$TAG_PUSH_SLEEP_SECONDS"
    fi
  done
  printf '%s\n' \
    "DEPLOYED ${sha:0:7}, but pushing ${name} to origin failed ${TAG_PUSH_TRIES} times." \
    "The deploy stands; do not roll back for this. The tag exists locally. From the repo root:" \
    "  $(tag_push_command "$name")" \
    "and record the deploy in HISTORY as usual." >&2
  return "$TAG_FAILED_EXIT"
}

# The one command that pushes a deploy tag and nothing else.
tag_push_command() {
  printf 'git push --no-follow-tags origin refs/tags/%s:refs/tags/%s\n' "$1" "$1"
}

# Prints the deployment-level `Source:` line(s) of a captured
# `wrangler deployments status` (Upload, Secret Change, Rollback, Dashboard...),
# colour codes removed, or nothing.
live_sources_from_status() {
  node -e '
    const fs = require("fs");
    let text = "";
    try {
      text = fs.readFileSync(process.argv[1], "utf8");
    } catch {}
    text = text.replace(/\u001b\[[0-9;]*m/g, "");
    for (const line of text.split("\n")) {
      if (/^\s*Source:/.test(line)) process.stdout.write(line.trim() + "\n");
    }
  ' "$1"
}

# check_live_version <live versions from rollback_version_from_status> [status log]
# Production should run the newest deploy tag's Worker. When the live version
# read before the gates and the tag's `worker version:` are both known and
# differ (a rollback, a secret change or a dashboard edit), the guard's range
# does not describe what this deploy changes. Refuses unless --accept-live
# names the live version, which must be the single version at 100%; that sets
# DEPLOY_LIVE_NOTE for the tag message. --allow-batch does not clear it.
check_live_version() {
  local live="$1"
  local status_log="${2:-}"
  local uuid_re='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  local single_re='^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) \(100%\)$'
  local note live_id=""
  DEPLOY_LIVE_NOTE=""
  if [[ "$live" =~ $single_re ]]; then
    live_id="${BASH_REMATCH[1]}"
  fi
  if [[ -n "$DEPLOY_ACCEPT_LIVE" && "$DEPLOY_ACCEPT_LIVE" != "$live_id" ]]; then
    printf '%s\n' \
      "refusing to deploy: --accept-live ${DEPLOY_ACCEPT_LIVE} is not the single live version" \
      "at 100% (wrangler deployments status shows: ${live}). Nothing was built or uploaded." >&2
    return 1
  fi
  if [[ -n "$DEPLOY_ACCEPT_LIVE" ]]; then
    DEPLOY_LIVE_NOTE="live: accepted ${DEPLOY_ACCEPT_LIVE} (owner, in session)"
  fi
  if [[ "$DEPLOY_SINCE" == "none" ]]; then
    return 0
  fi
  if [[ ! "$DEPLOY_SINCE_WORKER" =~ $uuid_re || "$live" == "unknown" ]]; then
    printf '%s\n' "live version check: skipped (production ${live}; ${DEPLOY_SINCE} records ${DEPLOY_SINCE_WORKER})"
    return 0
  fi
  if [[ "$live" == "${DEPLOY_SINCE_WORKER} (100%)" ]]; then
    printf '%s\n' "live version check: production runs ${DEPLOY_SINCE}'s Worker ${DEPLOY_SINCE_WORKER}"
    return 0
  fi
  note="production runs ${live}, not ${DEPLOY_SINCE}'s Worker ${DEPLOY_SINCE_WORKER}"
  if [[ -n "$DEPLOY_ACCEPT_LIVE" ]]; then
    printf '%s\n' "live version check: ${note}; accepted with --accept-live ${DEPLOY_ACCEPT_LIVE}"
    return 0
  fi
  {
    printf '%s\n' \
      "refusing to deploy: ${note}." \
      "A rollback, a secret change or a dashboard edit made a new live version, so this deploy" \
      "replaces more than the range the deploy-alone guard checked. The live deployment's source:"
    if [[ -n "$status_log" ]]; then
      live_sources_from_status "$status_log" | sed 's/^/  /'
    fi
    printf '%s\n' \
      "Ask the owner. Only on the owner's word in this session, pass" \
      "--accept-live <the live version id> and record the owner's words in HISTORY;" \
      "--allow-batch does not clear this. Nothing was built or uploaded."
  } >&2
  return 1
}

# keep_and_tag_hint <tag name> <sha> <message file>
# For an upload the script did not finish checking: the runbook decides between
# rolling back and keeping the deploy; a kept deploy still gets its tag.
keep_and_tag_hint() {
  local name="${1:-deploy/<UTC YYYY-MM-DDTHHMMZ>-<sha7>}"
  printf '%s\n' \
    "UPLOADED ${2:0:7}, but the script stopped after the upload (a check failed or it was" \
    "interrupted), so it was not tagged." \
    "Follow the runbook: roll back, or, if the owner keeps this deploy, tag it from the repo root:" \
    "  git tag -a ${name} ${2} -F ${3} && $(tag_push_command "$name")" \
    "Tag message (${3}):"
  cat "$3" 2>/dev/null || true
}

# The EXIT trap for a deploy. EXIT runs in the shell, so state is in globals.
# --force drops the untracked install and build in the detached worktree.
on_deploy_exit() {
  trap '' TERM HUP INT
  local status="$1"
  cd /
  if [[ "$status" -ne 0 && "$DEPLOY_UPLOADING" == "1" && "$DEPLOY_UPLOADED" == "0" ]]; then
    printf '%s\n' \
      "wrangler deploy failed or was interrupted (exit ${status}); it may have uploaded. Run pnpm --filter @ritmofit/api exec wrangler deployments status." \
      "If a new version is at 100%, production changed without a tag. Follow the runbook." >&2
  fi
  if [[ "$status" -ne 0 && "$DEPLOY_UPLOADED" == "1" && "$DEPLOY_TAGGING" == "0" ]]; then
    keep_and_tag_hint "$DEPLOY_TAG_NAME" "$DEPLOY_SHA" "$DEPLOY_TAG_MSG" >&2
  fi
  git -C "$DEPLOY_REPO" worktree remove --force "$DEPLOY_WT" >/dev/null 2>&1 || true
  exit "$status"
}

# On bash 3.2 a TERM/HUP can enter EXIT with the previous command's status.
# Explicit 143/129 exits preserve the signal failure for the recovery hint.
install_deploy_traps() {
  trap 'on_deploy_exit "$?"' EXIT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
}

deploy_tree() {
  local sha="$1"
  local short wt names_file mig_out expected count status_log rollback deploy_out deployed_at
  local worker tag_status=0
  short="$(git rev-parse --short "$sha")"
  printf '%s\n' "deploying ${sha} (${short})"

  DEPLOY_SHA="$sha"
  DEPLOY_REPO="$(git rev-parse --show-toplevel)"
  wt="$(create_deploy_worktree "$sha")"
  DEPLOY_WT="$wt"
  printf '%s\n' "worktree: ${wt}"
  install_deploy_traps

  cd "$wt"
  pnpm install --frozen-lockfile

  names_file="$(mktemp)"
  if ! pnpm --filter @ritmofit/api exec wrangler secret list --format json | secret_names_from_json >"$names_file"; then
    rm -f "$names_file"
    printf '%s\n' "failed to read secret names" >&2
    exit 1
  fi
  count="$(wc -l <"$names_file" | tr -d '[:space:]')"
  printf '%s\n' "read ${count} secret names"
  check_required_secrets "$REQUIRED_SECRETS_FILE" "$names_file"
  rm -f "$names_file"

  mig_out="$(mktemp)"
  pnpm --filter @ritmofit/api exec wrangler d1 migrations list ritmofit --remote >"$mig_out"
  if ! grep -q "No migrations to apply" "$mig_out"; then
    printf '%s\n' "remote D1 has unapplied migrations; apply them, then rerun scripts/deploy.sh" >&2
    cat "$mig_out" >&2
    rm -f "$mig_out"
    exit 1
  fi
  rm -f "$mig_out"
  printf '%s\n' "remote D1 migrations: none to apply"

  printf '%s\n' "current Worker version (rollback target):"
  status_log="$(mktemp)"
  pnpm --filter @ritmofit/api exec wrangler deployments status | tee "$status_log"
  rollback="$(rollback_version_from_status "$status_log")"
  printf '%s\n' "rollback version for the deploy tag: ${rollback}"
  if [[ "$rollback" == "unknown" ]]; then
    printf '%s\n' "warning: could not read the live Worker version; the deploy tag will say unknown." \
      "Read it with wrangler deployments status and put it in HISTORY." >&2
  fi
  if ! check_live_version "$rollback" "$status_log"; then
    rm -f "$status_log"
    exit 1
  fi
  rm -f "$status_log"

  run_gates
  pnpm --filter @ritmofit/web build

  expected="$(grep -oE -m 1 'assets/index-[A-Za-z0-9_-]+\.js' apps/web/dist/index.html || true)"
  if [[ -z "$expected" ]]; then
    printf '%s\n' "built index.html has no SPA entry hash" >&2
    exit 1
  fi
  printf '%s\n' "built entry: ${expected}"

  # wrangler appends one JSON object per line to this file, including the new
  # version ID. Reading it leaves the upload's own output and prompts as they are.
  deploy_out="$(mktemp)"
  DEPLOY_UPLOADING=1
  WRANGLER_OUTPUT_FILE_PATH="$deploy_out" \
    pnpm --filter @ritmofit/api exec wrangler deploy --message "$short"
  deployed_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  worker="$(worker_version_from_output "$deploy_out")"
  rm -f "$deploy_out"
  printf '%s\n' "deployed Worker version: ${worker} at ${deployed_at}"
  if [[ "$worker" == "unknown" ]]; then
    printf '%s\n' "warning: could not read the new Worker version; the deploy tag will say unknown." \
      "Read it with wrangler deployments status and put it in HISTORY." >&2
  fi
  # From here a failed check leaves an untagged upload; on_deploy_exit says how to tag it.
  DEPLOY_UPLOADED=1
  DEPLOY_TAG_MSG="$(mktemp)"
  deploy_tag_message "$sha" "$deployed_at" "$worker" "$rollback" "$expected" "$DEPLOY_SINCE" \
    "$DEPLOY_BATCH" "$DEPLOY_LIVE_NOTE" >"$DEPLOY_TAG_MSG"
  DEPLOY_TAG_NAME="$(deploy_tag_name "$sha" "$deployed_at")" || DEPLOY_TAG_NAME=""

  propagation_loop "$expected" "$PROPAGATION_TRIES" "$PROPAGATION_SLEEP_SECONDS" \
    "$PROPAGATION_CONSECUTIVE" fetch_entry_hash
  smoke_statuses "$SMOKE_FILE"
  security_headers_ok "$(fetch_security_headers)"

  # Every post-deploy check passed: record what production now runs.
  DEPLOY_TAGGING=1
  if [[ -n "$DEPLOY_TAG_NAME" ]]; then
    tag_deploy "$DEPLOY_REPO" "$DEPLOY_TAG_NAME" "$sha" "$DEPLOY_TAG_MSG" || tag_status=$?
  else
    printf '%s\n' "DEPLOYED ${short}, but no deploy tag name could be built. The deploy stands." \
      "Tag message:" >&2
    cat "$DEPLOY_TAG_MSG" >&2
    tag_status="$TAG_FAILED_EXIT"
  fi
  rm -f "$DEPLOY_TAG_MSG"
  if [[ "$tag_status" -ne 0 ]]; then
    exit "$tag_status"
  fi
}

self_check() {
  # Every git command below runs in throwaway repos; an exported GIT_DIR or
  # GIT_WORK_TREE must not point them at the caller's repository.
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY \
    GIT_ALTERNATE_OBJECT_DIRECTORIES
  local fails=0
  local out status
  fail() {
    printf '%s\n' "self-check FAIL: $*" >&2
    fails=$((fails + 1))
  }
  pass() {
    printf '%s\n' "self-check ok: $*"
  }

  local line2
  line2="$(sed -n '2p' "${SCRIPT_DIR}/deploy.sh")"
  if [[ "$line2" == "set -euo pipefail" ]]; then
    pass "set -euo pipefail"
  else
    fail "line 2 is not set -euo pipefail"
  fi

  if out="$(assert_node_major $'22\n' "v22.23.4" 2>&1)"; then
    pass "node 22 matches .nvmrc 22"
  else
    fail "node 22 should match ($out)"
  fi
  if out="$(assert_node_major "22.13" "v22.1.0" 2>&1)"; then
    pass "node 22.1 matches .nvmrc 22.13"
  else
    fail "node 22.1 should match 22.13 ($out)"
  fi
  if out="$(assert_node_major "22" "v26.7.0" 2>&1)"; then
    fail "node 26 should not match .nvmrc 22"
  else
    if [[ "$out" == *"does not match"* && "$out" != *"v26.7.0"* ]]; then
      pass "node 26 refused"
    else
      fail "node 26 refusal message was: $out"
    fi
  fi
  if out="$(assert_node_major $'# comment only\n\n' "v22.13.0" 2>&1)"; then
    fail "comment-only .nvmrc should fail"
  else
    if [[ "$out" == *"no major version"* ]]; then
      pass "comment-only .nvmrc is refused"
    else
      fail "comment-only .nvmrc output: $out"
    fi
  fi
  if out="$(assert_node_major $'# pin\n\nv22.13.0\n' "V22.23.4" 2>&1)"; then
    pass "commented .nvmrc matches node 22"
  else
    fail "commented .nvmrc should match ($out)"
  fi

  local present spec
  present="$(mktemp)"
  spec="$(mktemp)"
  cat >"$spec" <<'EOF'
# comment
BETA_ALLOWED_EMAILS
APPLE_TEAM_ID+APPLE_KEY_ID+APPLE_PRIVATE_KEY|APPLE_CLIENT_SECRET
APPLE_MUSIC_TEAM_ID+APPLE_MUSIC_KEY_ID+APPLE_MUSIC_PRIVATE_KEY|APPLE_MUSIC_DEVELOPER_TOKEN
EOF
  printf '%s\n' BETA_ALLOWED_EMAILS APPLE_CLIENT_SECRET APPLE_MUSIC_DEVELOPER_TOKEN >"$present"
  if check_required_secrets "$spec" "$present"; then
    pass "alternate secret groups"
  else
    fail "alternate secret groups should pass"
  fi
  printf '%s\n' BETA_ALLOWED_EMAILS APPLE_TEAM_ID APPLE_KEY_ID >"$present"
  if out="$(check_required_secrets "$spec" "$present" 2>&1)"; then
    fail "incomplete apple group should fail"
  else
    if [[ "$out" == *"APPLE_TEAM_ID+APPLE_KEY_ID+APPLE_PRIVATE_KEY|APPLE_CLIENT_SECRET"* && "$out" != *"SUPER_SECRET"* ]]; then
      pass "incomplete apple group names the requirement"
    else
      fail "incomplete apple group output: $out"
    fi
  fi

  local committed_present
  committed_present="$(mktemp)"
  cat >"$committed_present" <<'EOF'
BETTER_AUTH_SECRET
BETA_ALLOWED_EMAILS
ENCRYPTION_KEY
RESEND_API_KEY
EMAIL_FROM
SOUNDCLOUD_CLIENT_ID
SOUNDCLOUD_CLIENT_SECRET
SPOTIFY_CLIENT_ID
SPOTIFY_CLIENT_SECRET
APPLE_CLIENT_ID
APPLE_TEAM_ID
APPLE_KEY_ID
APPLE_PRIVATE_KEY
APPLE_MUSIC_TEAM_ID
APPLE_MUSIC_KEY_ID
APPLE_MUSIC_PRIVATE_KEY
EOF
  if check_required_secrets "$REQUIRED_SECRETS_FILE" "$committed_present"; then
    pass "committed required-secrets accepts the signing set"
  else
    fail "committed required-secrets rejected the signing set"
  fi
  printf '%s\n' APPLE_CLIENT_SECRET >"$committed_present"
  # Rebuild a static-token production set.
  cat >"$committed_present" <<'EOF'
BETTER_AUTH_SECRET
BETA_ALLOWED_EMAILS
ENCRYPTION_KEY
RESEND_API_KEY
EMAIL_FROM
SOUNDCLOUD_CLIENT_ID
SOUNDCLOUD_CLIENT_SECRET
SPOTIFY_CLIENT_ID
SPOTIFY_CLIENT_SECRET
APPLE_CLIENT_ID
APPLE_CLIENT_SECRET
APPLE_MUSIC_DEVELOPER_TOKEN
EOF
  if check_required_secrets "$REQUIRED_SECRETS_FILE" "$committed_present"; then
    pass "committed required-secrets accepts static token fallbacks"
  else
    fail "static token fallbacks should satisfy the committed list"
  fi
  if out="$(check_required_secrets "$REQUIRED_SECRETS_FILE" "$spec" 2>&1)"; then
    fail "tiny present-file should not satisfy the committed list"
  else
    if [[ "$out" == *"missing required secret: BETTER_AUTH_SECRET"* ]]; then
      pass "missing BETTER_AUTH_SECRET is reported by name"
    else
      fail "missing-name output: $out"
    fi
  fi
  printf '%s\n' '|APPLE_CLIENT_SECRET' >"$spec"
  printf '%s\n' APPLE_CLIENT_SECRET >"$present"
  if out="$(check_required_secrets "$spec" "$present" 2>&1)"; then
    fail "empty secret alternative should fail"
  else
    if [[ "$out" == *"empty name"* ]]; then
      pass "empty secret alternative fails closed"
    else
      fail "empty secret alternative output: $out"
    fi
  fi

  local json_out json_err
  json_out="$(mktemp)"
  json_err="$(mktemp)"
  if printf '%s\n' '[{"name":"BETA_ALLOWED_EMAILS","type":"secret_text","value":"SUPER_SECRET_DO_NOT_PRINT"}]' | secret_names_from_json >"$json_out" 2>"$json_err"; then
    if [[ "$(cat "$json_out")" == "BETA_ALLOWED_EMAILS" ]] && ! grep -q "SUPER_SECRET_DO_NOT_PRINT" "$json_out" "$json_err"; then
      pass "secret JSON emits names only"
    else
      fail "secret JSON leaked or parsed wrong"
    fi
  else
    fail "secret JSON should parse a name field"
  fi
  if printf '%s\n' 'not-json SUPER_SECRET_DO_NOT_PRINT' | secret_names_from_json >"$json_out" 2>"$json_err"; then
    fail "non-json secret list should fail"
  else
    if grep -q "refusing to print the response" "$json_err" && ! grep -q "SUPER_SECRET_DO_NOT_PRINT" "$json_out" "$json_err"; then
      pass "non-json secret list is not printed"
    else
      fail "non-json secret list printed payload or the wrong error"
    fi
  fi
  if printf '%s\n' 'wrangler: logged a warning' '[{"name":"BETA_ALLOWED_EMAILS","value":"SUPER_SECRET_DO_NOT_PRINT"}]' | secret_names_from_json >"$json_out" 2>"$json_err"; then
    if [[ "$(cat "$json_out")" == "BETA_ALLOWED_EMAILS" ]] && ! grep -q "SUPER_SECRET_DO_NOT_PRINT" "$json_out" "$json_err"; then
      pass "secret JSON ignores a log preamble"
    else
      fail "preamble secret JSON leaked or parsed wrong"
    fi
  else
    fail "secret JSON should parse an array after a log preamble"
  fi
  if printf '%s\n' '[wrangler] ready' '[{"name":"BETA_ALLOWED_EMAILS","value":"SUPER_SECRET_DO_NOT_PRINT"}]' | secret_names_from_json >"$json_out" 2>"$json_err"; then
    fail "a bracketed log line must not be parsed as the secret list"
  else
    if grep -q "refusing to print the response" "$json_err" && ! grep -q "SUPER_SECRET_DO_NOT_PRINT" "$json_out" "$json_err" && ! grep -q "BETA_ALLOWED_EMAILS" "$json_out"; then
      pass "bracketed log line fails without printing the payload"
    else
      fail "bracketed log line printed the payload or the wrong error"
    fi
  fi
  if printf '%s\n' '[{"name":"super-secret-do-not-print","value":"ALSO_DO_NOT_PRINT"}]' | secret_names_from_json >"$json_out" 2>"$json_err"; then
    fail "unexpected secret name should fail"
  else
    if grep -q "unexpected name" "$json_err" && ! grep -q "super-secret-do-not-print" "$json_out" "$json_err" && ! grep -q "ALSO_DO_NOT_PRINT" "$json_out" "$json_err"; then
      pass "unexpected secret name is not printed"
    else
      fail "unexpected secret name printed a name or value"
    fi
  fi

  local tmp wt sha worktree_head worktree_status dirty_err dirty_sha_err diverge_err
  tmp="$(mktemp -d)"
  dirty_err="$(mktemp)"
  dirty_sha_err="$(mktemp)"
  diverge_err="$(mktemp)"
  (
    # Bash ignores errexit in a subshell used as an && condition. Check each step.
    cd "$tmp" || exit 1
    wt=""
    trap 'if [[ -n "${wt:-}" ]]; then git worktree remove --force "$wt" >/dev/null 2>&1 || true; fi' EXIT
    git init -b main >/dev/null || exit 1
    git config user.email deploy-selfcheck@example.com || exit 1
    git config user.name deploy-selfcheck || exit 1
    echo a >a.txt || exit 1
    git add a.txt || exit 1
    git commit -m init >/dev/null || exit 1
    git update-ref refs/remotes/origin/main HEAD || exit 1
    if ! resolve_deploy_sha >/dev/null; then
      printf '%s\n' "clean origin/main was refused" >&2
      exit 1
    fi
    echo dirty >dirty.txt || exit 1
    if resolve_deploy_sha >/dev/null 2>"$dirty_err"; then
      printf '%s\n' "dirty tree was accepted" >&2
      exit 1
    fi
    grep -q "not empty" "$dirty_err" || exit 1
    sha="$(git rev-parse HEAD)" || exit 1
    if resolve_deploy_sha "$sha" >/dev/null 2>"$dirty_sha_err"; then
      printf '%s\n' "dirty tree with a sha was accepted" >&2
      exit 1
    fi
    grep -q "not empty" "$dirty_sha_err" || exit 1
    # Advance HEAD while origin/main stays on the first commit.
    git commit --allow-empty -m second >/dev/null || exit 1
    rm -f dirty.txt || exit 1
    if resolve_deploy_sha >/dev/null 2>"$diverge_err"; then
      printf '%s\n' "diverged HEAD was accepted" >&2
      exit 1
    fi
    grep -q "not origin/main" "$diverge_err" || exit 1
    if ! resolve_deploy_sha HEAD >/dev/null; then
      printf '%s\n' "clean tree with a sha was refused" >&2
      exit 1
    fi
    wt="$(create_deploy_worktree HEAD)" || exit 1
    sha="$(git rev-parse HEAD)" || exit 1
    worktree_head="$(git -C "$wt" rev-parse HEAD)" || exit 1
    [[ "$worktree_head" == "$sha" ]] || exit 1
    worktree_status="$(git -C "$wt" status --porcelain)" || exit 1
    [[ -z "$worktree_status" ]] || exit 1
    git worktree remove --force "$wt" || exit 1
    [[ ! -d "$wt" ]] || exit 1
  ) && pass "git guard and /tmp worktree" || fail "git guard and /tmp worktree"

  PROP_SEQ=()
  PROP_I=0
  prop_seq_fetch() {
    local value="${PROP_SEQ[$PROP_I]}"
    PROP_I=$((PROP_I + 1))
    printf '%s\n' "$value"
  }
  local prop_out
  prop_out="$(mktemp)"
  PROP_SEQ=("old.js" "old.js" "new.js" "new.js" "new.js")
  if propagation_loop "new.js" 30 0 3 prop_seq_fetch >"$prop_out"; then
    if [[ "$PROP_I" -eq 5 ]] && grep -q "propagation ok after 5 tries" "$prop_out" && grep -q "old.js" "$prop_out" && grep -q "hashes seen:" "$prop_out"; then
      pass "propagation accepts three consecutive hashes"
    else
      fail "propagation success output unexpected (i=$PROP_I)"
    fi
  else
    fail "propagation should succeed on three consecutive matches"
  fi
  PROP_SEQ=()
  local n
  for n in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do
    if [[ $((n % 2)) -eq 0 ]]; then
      PROP_SEQ+=("new.js")
    else
      PROP_SEQ+=("old.js")
    fi
  done
  PROP_I=0
  if propagation_loop "new.js" 30 0 3 prop_seq_fetch >"$prop_out"; then
    fail "alternating hashes should fail"
  else
    if [[ "$PROP_I" -eq 30 ]] && grep -q "propagation failed after 30 tries" "$prop_out" && grep -q "old.js" "$prop_out" && grep -q "new.js" "$prop_out"; then
      local hash_count
      hash_count="$(grep -Ec '^(old|new)\.js$|^\(none\)$' "$prop_out" || true)"
      if [[ "$hash_count" -eq 30 ]]; then
        pass "propagation exits 1 after 30 hashes"
      else
        fail "propagation printed ${hash_count} hashes, expected 30"
      fi
    else
      fail "propagation failure did not print the hashes (i=$PROP_I)"
    fi
  fi

  local smoke_tmp smoke_out
  smoke_tmp="$(mktemp)"
  printf '%s\n' "https://example.test/ 200" "https://example.test/missing 401" >"$smoke_tmp"
  fake_status() {
    if [[ "$1" == "https://example.test/" ]]; then
      printf '%s' "200"
    else
      printf '%s' "500"
    fi
  }
  if smoke_out="$(smoke_statuses "$smoke_tmp" fake_status 2>&1)"; then
    fail "smoke mismatch should fail"
  else
    if [[ "$smoke_out" == *"smoke ok: https://example.test/ 200"* && "$smoke_out" == *"expected 401 got 500"* && "$smoke_out" != *"SECRET_BODY"* ]]; then
      pass "smoke reports status only"
    else
      fail "smoke output: $smoke_out"
    fi
  fi
  printf '%s\n' 'https://example.test/ nope' >"$smoke_tmp"
  leak_status() {
    printf '%s' "SECRET_BODY"
  }
  if smoke_out="$(smoke_statuses "$smoke_tmp" leak_status 2>&1)"; then
    fail "bad smoke line should fail"
  else
    if [[ "$smoke_out" == *"bad smoke line"* && "$smoke_out" != *"SECRET_BODY"* ]]; then
      pass "bad smoke line fails before the request"
    else
      fail "bad smoke line output: $smoke_out"
    fi
  fi

  local headers
  headers="$(printf '%s\n' \
    'HTTP/1.1 200' \
    'strict-transport-security: max-age=1' \
    "content-security-policy: default-src 'self'" \
    'x-frame-options: DENY' \
    'x-content-type-options: nosniff' \
    'referrer-policy: no-referrer' \
    'permissions-policy: camera=()' \
    'set-cookie: SECRET_COOKIE=nope')"
  if out="$(security_headers_ok "$headers")"; then
    if [[ "$out" == *"security headers present"* && "$out" == *"x-frame-options: DENY"* && "$out" != *"SECRET_COOKIE"* ]]; then
      pass "security headers omit unrelated lines"
    else
      fail "security header output leaked or dropped a match"
    fi
  else
    fail "complete security headers should pass"
  fi
  if security_headers_ok $'strict-transport-security: 1\n' >/dev/null 2>&1; then
    fail "partial security headers should fail"
  else
    pass "partial security headers fail"
  fi

  local smoke_lines=()
  local smoke_line
  while IFS= read -r smoke_line || [[ -n "$smoke_line" ]]; do
    smoke_line="${smoke_line%%#*}"
    smoke_line="${smoke_line#"${smoke_line%%[![:space:]]*}"}"
    smoke_line="${smoke_line%"${smoke_line##*[![:space:]]}"}"
    [[ -z "$smoke_line" ]] && continue
    smoke_lines+=("$smoke_line")
  done <"$SMOKE_FILE"
  if [[ "${#smoke_lines[@]}" -eq 5 \
    && "${smoke_lines[0]}" == "https://ritmofit.studio/ 200" \
    && "${smoke_lines[1]}" == "https://ritmofit.studio/api/v1/health 200" \
    && "${smoke_lines[2]}" == "https://ritmofit.studio/api/v1/classes 401" \
    && "${smoke_lines[3]}" == "https://ritmofit.studio/api/v1/explore 401" \
    && "${smoke_lines[4]}" == "https://ritmofit.studio/api/v1/teams 401" ]]; then
    pass "fixed production smoke list"
  else
    fail "production-smoke.txt drifted"
  fi

  # Deploy tag and deploy-alone guard (RF-244), against throwaway repos only.
  local sha40 tagname tagmsg batchmsg
  sha40="1eed288b3759dde832e775687eed5e83c3b4ca1d"
  tagmsg="$(deploy_tag_message "$sha40" 2026-11-24T02:37:16Z \
    515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85 "fedc7fbf-1bc2-46cd-a90a-3059505e0a7b (100%)" \
    assets/index-CFKeSijz.js deploy/2026-11-23T1730Z-b9e8141 "")"
  batchmsg="$(deploy_tag_message "$sha40" 2026-11-24T02:37:16Z w r e s \
    "allowed by --allow-batch (#789 with #790)")"
  if tagname="$(deploy_tag_name "$sha40" 2026-11-24T02:37:16Z)" \
    && [[ "$tagname" == "deploy/2026-11-24T0237Z-1eed288" ]] \
    && ! deploy_tag_name 1eed288 2026-11-24T02:37:16Z >/dev/null 2>&1 \
    && ! deploy_tag_name "$sha40" "2026-11-24 02:37" >/dev/null 2>&1 \
    && [[ "$tagmsg" == "deploy 1eed288 to production"$'\n\n'"commit: ${sha40}"* ]] \
    && [[ "$tagmsg" == *$'\n'"deployed: 2026-11-24T02:37:16Z"$'\n'* ]] \
    && [[ "$tagmsg" == *$'\n'"worker version: 515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85"$'\n'* ]] \
    && [[ "$tagmsg" == *$'\n'"rollback version: fedc7fbf-1bc2-46cd-a90a-3059505e0a7b (100%)"$'\n'* ]] \
    && [[ "$tagmsg" == *$'\n'"spa entry: assets/index-CFKeSijz.js"$'\n'* ]] \
    && [[ "$tagmsg" == *$'\n'"since: deploy/2026-11-23T1730Z-b9e8141" ]] \
    && [[ "$tagmsg" != *"batch:"* ]] \
    && [[ "$batchmsg" == *$'\n'"batch: allowed by --allow-batch (#789 with #790)" ]]; then
    pass "deploy tag name and message"
  else
    fail "deploy tag name or message: ${tagname:-} / ${tagmsg}"
  fi

  local vfile
  vfile="$(mktemp)"
  printf '%s\n' '{"type":"wrangler-session","version":1}' \
    '{"type":"deploy","version":1,"worker_name":"ritmofit-api","version_id":"515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85","targets":["ritmofit.studio"]}' \
    >"$vfile"
  out="$(worker_version_from_output "$vfile")"
  printf '%s\n' 'not json' '{"type":"deploy","version_id":"SUPER_SECRET_DO_NOT_PRINT"}' >"$vfile"
  local out_bad out_missing status_one status_split status_decimal status_none
  out_bad="$(worker_version_from_output "$vfile")"
  out_missing="$(worker_version_from_output "${vfile}.missing")"
  printf 'Created:  2026-11-23T17:30:46.000Z\nSource:  Upload\nVersion(s):  \033[36m(100%%)\033[39m fedc7fbf-1bc2-46cd-a90a-3059505e0a7b\n      Created:  2026-11-23T17:30:46.000Z\n' >"$vfile"
  status_one="$(rollback_version_from_status "$vfile")"
  printf '%s\n' 'Version(s):  (60%) aaaaaaaa-1111-2222-3333-444444444444' '' \
    '             (40%) bbbbbbbb-1111-2222-3333-444444444444' >"$vfile"
  status_split="$(rollback_version_from_status "$vfile")"
  printf '%s\n' 'Version(s):  (33.3%) aaaaaaaa-1111-2222-3333-444444444444' '' \
    '             (66.7%) bbbbbbbb-1111-2222-3333-444444444444' >"$vfile"
  status_decimal="$(rollback_version_from_status "$vfile")"
  printf '%s\n' 'wrangler: not authenticated' >"$vfile"
  status_none="$(rollback_version_from_status "$vfile")"
  rm -f "$vfile"
  if [[ "$out" == "515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85" && "$out_bad" == "unknown" \
    && "$out_missing" == "unknown" \
    && "$status_one" == "fedc7fbf-1bc2-46cd-a90a-3059505e0a7b (100%)" \
    && "$status_split" == "aaaaaaaa-1111-2222-3333-444444444444 (60%), bbbbbbbb-1111-2222-3333-444444444444 (40%)" \
    && "$status_decimal" == "aaaaaaaa-1111-2222-3333-444444444444 (33.3%), bbbbbbbb-1111-2222-3333-444444444444 (66.7%)" \
    && "$status_none" == "unknown" ]]; then
    pass "Worker and rollback versions for the tag message"
  else
    fail "version parsing: $out / $out_bad / $out_missing / $status_one / $status_split / $status_decimal / $status_none"
  fi

  # The live version read before the gates against the newest tag's Worker.
  local live_a live_b live_out live_log live_tag
  live_a="515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85"
  live_b="fedc7fbf-1bc2-46cd-a90a-3059505e0a7b"
  live_tag="deploy/2026-11-24T0237Z-1eed288"
  live_out="$(mktemp)"
  live_log="$(mktemp)"
  printf 'Created:  2026-11-25T01:00:00.000Z\n\033[2mSource:\033[22m  Secret Change\nVersion(s):  (100%%) %s\n' \
    "$live_b" >"$live_log"
  # check_with <since> <since worker> <allow> <accept-live> <live>: prints DEPLOY_LIVE_NOTE on success.
  check_with() {
    (DEPLOY_SINCE="$1" DEPLOY_SINCE_WORKER="$2" DEPLOY_ALLOW="$3" DEPLOY_ACCEPT_LIVE="$4" \
      DEPLOY_BATCH="" && check_live_version "$5" "$live_log" \
      && printf 'NOTE=%s\n' "$DEPLOY_LIVE_NOTE")
  }
  if check_with "$live_tag" "$live_a" "" "" "${live_a} (100%)" >"$live_out" 2>&1 \
    && grep -q "production runs ${live_tag}'s Worker ${live_a}" "$live_out" \
    && grep -qx "NOTE=" "$live_out" \
    && check_with none unknown "" "" "${live_b} (100%)" >"$live_out" 2>&1 \
    && check_with "$live_tag" unknown "" "" "${live_b} (100%)" >"$live_out" 2>&1 \
    && grep -q "live version check: skipped" "$live_out" \
    && check_with "$live_tag" "$live_a" "" "" unknown >"$live_out" 2>&1 \
    && grep -q "live version check: skipped" "$live_out"; then
    pass "live version check passes a matching, unknown or untagged production"
  else
    fail "live version check pass cases: $(cat "$live_out")"
  fi
  if check_with "$live_tag" "$live_a" "" "" "${live_b} (100%)" >"$live_out" 2>&1; then
    fail "a production Worker that is not the newest tag's should be refused"
  elif grep -q "refusing to deploy: production runs ${live_b} (100%), not ${live_tag}'s Worker ${live_a}" "$live_out" \
    && grep -qx "  Source:  Secret Change" "$live_out" \
    && grep -q -- "--accept-live <the live version id>" "$live_out" \
    && grep -q -- "--allow-batch does not clear this" "$live_out"; then
    pass "live version check refuses a mismatch and shows the live source"
  else
    fail "live version mismatch: $(cat "$live_out")"
  fi
  local since expected_worker
  for expected_worker in "$live_a" "$live_b" unknown none; do
    since="$live_tag"
    if [[ "$expected_worker" == none ]]; then since=none; fi
    if check_with "$since" "$expected_worker" "" "$live_b" "${live_b} (100%)" >"$live_out" 2>&1 \
      && grep -qx "NOTE=live: accepted ${live_b} (owner, in session)" "$live_out"; then
      pass "--accept-live with the live version id passes and is recorded (tag Worker: ${expected_worker})"
    else
      fail "--accept-live with the right id (tag Worker: ${expected_worker}): $(cat "$live_out")"
    fi
  done
  local duplicate_status=0
  # A parsing regression must never reach a real repository or deploy.
  (cd / && bash "$SCRIPT_DIR/deploy.sh" --accept-live "$live_a" --accept-live "$live_b") >"$live_out" 2>&1 || duplicate_status=$?
  if [[ "$duplicate_status" == 2 ]] && grep -q -- '--accept-live may be passed only once' "$live_out"; then
    pass "repeated --accept-live is refused before any Git operation"
  else
    fail "repeated --accept-live (status ${duplicate_status}): $(cat "$live_out")"
  fi
  if check_with "$live_tag" "$live_a" "" "$live_a" "${live_b} (100%)" >"$live_out" 2>&1; then
    fail "--accept-live with a version that is not live should be refused"
  elif grep -q "refusing to deploy: --accept-live ${live_a} is not the single live version" "$live_out" \
    && ! check_with "$live_tag" "$live_a" "" "$live_b" "${live_b} (60%), ${live_a} (40%)" \
      >"$live_out" 2>&1 \
    && grep -q "is not the single live version" "$live_out"; then
    pass "--accept-live with a wrong or split version is refused"
  else
    fail "--accept-live with a wrong id: $(cat "$live_out")"
  fi
  if check_with "$live_tag" "$live_a" allow "" "${live_b} (100%)" >"$live_out" 2>&1; then
    fail "--allow-batch alone must not clear a live version mismatch"
  elif grep -q "refusing to deploy: production runs ${live_b} (100%)" "$live_out"; then
    pass "--allow-batch alone does not clear a live version mismatch"
  else
    fail "--allow-batch and a live mismatch: $(cat "$live_out")"
  fi
  rm -f "$live_out" "$live_log"

  # A fixture main: #786 (deployed and tagged), docs, #789 (provider / playback,
  # deploys alone), #790 (an ordinary screen change), #793 (tests only).
  local gtmp gorigin gout gerr gmsg g_base g_alone g_tip gname gname2 gstatus
  gtmp="$(mktemp -d)"
  gorigin="$(mktemp -d)"
  gout="$(mktemp)"
  gerr="$(mktemp)"
  gmsg="$(mktemp)"
  fixture_commit() {
    local subject="$1"
    local f
    shift
    for f in "$@"; do
      mkdir -p "${gtmp}/$(dirname "$f")"
      printf '%s\n' "$subject" >>"${gtmp}/${f}"
    done
    git -C "$gtmp" add -A
    git -C "$gtmp" commit -q -m "$subject"
    git -C "$gtmp" rev-parse HEAD
  }
  git -C "$gtmp" init -q -b main
  git -C "$gtmp" config user.email deploy-selfcheck@example.com
  git -C "$gtmp" config user.name deploy-selfcheck
  git -C "$gtmp" config commit.gpgSign false
  git -C "$gtmp" config tag.gpgSign false
  g_base="$(fixture_commit 'fix(web): one button radius (#786)' apps/web/src/components/Button.tsx)"

  if (cd "$gtmp" && deploy_guard "$g_base") >"$gout" 2>"$gerr"; then
    fail "with no deploy tag the guard should refuse"
  elif grep -q "no deploy/\* tag yet: the conductor backfills it (RF-245) before any deploy, or pass --allow-batch on the owner's word" "$gerr" \
    && (cd "$gtmp" && deploy_guard "$g_base" allow \
      && printf 'SINCE=%s\nBATCH=%s\n' "$DEPLOY_SINCE" "$DEPLOY_BATCH") >"$gout" 2>"$gerr" \
    && grep -qx "SINCE=none" "$gout" \
    && grep -qx "BATCH=allowed by --allow-batch (no deploy tag to compare with)" "$gout"; then
    pass "deploy guard refuses with no deploy tag unless --allow-batch"
  else
    fail "no-tag guard: $(cat "$gout" "$gerr")"
  fi

  git -C "$gtmp" tag -a "deploy/2026-11-23T1730Z-${g_base:0:7}" -m "deploy ${g_base:0:7}" \
    -m "worker version: 515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85" "$g_base"
  fixture_commit 'docs: record a deploy (#788)' ritmofit_dev_plan/HISTORY.md >/dev/null
  g_alone="$(fixture_commit 'feat(web): Live names the next song (#789)' \
    apps/web/src/components/LiveMode.tsx apps/web/src/components/LiveMode.test.tsx)"
  fixture_commit 'feat(web): likes past 200 (#790)' apps/web/src/components/TrackSearch.tsx >/dev/null
  g_tip="$(fixture_commit 'test(web): likes in pick mode (#793)' \
    apps/web/src/components/Dashboard.test.tsx e2e/smoke.spec.ts)"

  if (cd "$gtmp" && deploy_guard "$g_alone" \
    && printf 'SINCE=%s\nWORKER=%s\nBATCH=%s\n' "$DEPLOY_SINCE" "$DEPLOY_SINCE_WORKER" "$DEPLOY_BATCH") \
    >"$gout" 2>"$gerr" && grep -q "deploy guard: ok, 1 shipped change" "$gout" \
    && grep -qx "SINCE=deploy/2026-11-23T1730Z-${g_base:0:7}" "$gout" \
    && grep -qx "WORKER=515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85" "$gout" && grep -qx "BATCH=" "$gout"; then
    pass "deploy guard lets a deploy-alone change ship alone"
  else
    fail "deploy-alone change alone: $(cat "$gout" "$gerr")"
  fi

  if (cd "$gtmp" && deploy_guard "$g_tip") >"$gout" 2>"$gerr"; then
    fail "a deploy-alone change batched with another shipped change should be refused"
  elif grep -q "refusing to deploy ${g_tip:0:7}" "$gerr" \
    && grep -q "#789 ${g_alone:0:7} deploys alone (provider / playback)" "$gerr" \
    && grep -q "also shipped: #790" "$gerr" \
    && grep -q "1\. scripts/deploy.sh ${g_alone:0:7} .*#789 alone (provider / playback)" "$gerr" \
    && grep -q "2\. scripts/deploy.sh ${g_tip:0:7} .*#790" "$gerr" \
    && grep -q "nothing was built or uploaded" "$gerr"; then
    pass "deploy guard refuses a deploy-alone batch and prints the steps"
  else
    fail "batch refusal output: $(cat "$gout" "$gerr")"
  fi

  if (cd "$gtmp" && deploy_guard "$g_tip" allow && printf 'BATCH=%s\n' "$DEPLOY_BATCH") \
    >"$gout" 2>"$gerr" && grep -q "batching under --allow-batch" "$gout" \
    && grep -qx "BATCH=allowed by --allow-batch (#789 with #790)" "$gout"; then
    pass "deploy guard --allow-batch records the batch"
  else
    fail "--allow-batch: $(cat "$gout" "$gerr")"
  fi

  git init -q --bare "${gorigin}/origin.git"
  git -C "$gtmp" remote add origin "${gorigin}/origin.git"
  # push.followTags would also send this annotated tag unless the push says --no-follow-tags.
  git -C "$gtmp" config push.followTags true
  git -C "$gtmp" tag -a not-a-deploy-tag -m "another annotated tag" "$g_base"
  gname="deploy/2026-11-24T0237Z-${g_tip:0:7}"
  deploy_tag_message "$g_tip" 2026-11-24T02:37:16Z 515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85 \
    "fedc7fbf-1bc2-46cd-a90a-3059505e0a7b (100%)" assets/index-CFKeSijz.js \
    "deploy/2026-11-23T1730Z-${g_base:0:7}" "" >"$gmsg"
  TAG_PUSH_SLEEP_SECONDS=0
  if tag_deploy "$gtmp" "$gname" "$g_tip" "$gmsg" >"$gout" 2>"$gerr" \
    && [[ "$(git -C "${gorigin}/origin.git" for-each-ref --format='%(refname)')" == "refs/tags/${gname}" ]] \
    && [[ "$(git -C "${gorigin}/origin.git" cat-file -t "refs/tags/${gname}")" == "tag" ]] \
    && [[ "$(git -C "${gorigin}/origin.git" rev-parse "refs/tags/${gname}^{commit}")" == "$g_tip" ]] \
    && git -C "${gorigin}/origin.git" cat-file -p "refs/tags/${gname}" \
      | grep -qx "worker version: 515bc8fb-24fd-4ff7-b8be-6f7c28aa1e85" \
    && grep -q "pushed ${gname} to origin" "$gout"; then
    pass "deploy tag pushes only its own ref"
  else
    fail "tag push: $(cat "$gout" "$gerr")"
  fi

  git -C "$gtmp" remote set-url origin "${gorigin}/missing.git"
  gname2="deploy/2026-11-24T0238Z-${g_tip:0:7}"
  gstatus=0
  tag_deploy "$gtmp" "$gname2" "$g_tip" "$gmsg" >"$gout" 2>"$gerr" || gstatus=$?
  if [[ "$gstatus" -eq "$TAG_FAILED_EXIT" ]] \
    && git -C "$gtmp" rev-parse -q --verify "refs/tags/${gname2}" >/dev/null \
    && grep -q "DEPLOYED ${g_tip:0:7}, but pushing ${gname2} to origin failed 3 times" "$gerr" \
    && grep -q "do not roll back" "$gerr" \
    && grep -qF "git push --no-follow-tags origin refs/tags/${gname2}:refs/tags/${gname2}" "$gerr"; then
    pass "failed tag push keeps the local tag and exits 3"
  else
    fail "failed tag push (status ${gstatus}): $(cat "$gout" "$gerr")"
  fi

  gstatus=0
  tag_deploy "$gtmp" "$gname" "$g_tip" "$gmsg" >"$gout" 2>"$gerr" || gstatus=$?
  if [[ "$gstatus" -eq "$TAG_FAILED_EXIT" ]] && grep -q "creating the deploy tag ${gname} failed" "$gerr" \
    && grep -q "worker version: 515bc8fb" "$gerr"; then
    pass "failed tag creation prints the message and exits 3"
  else
    fail "failed tag creation (status ${gstatus}): $(cat "$gout" "$gerr")"
  fi

  # The EXIT trap: an upload the script did not finish checking, a failed
  # upload, and signals before and after the upload has been confirmed.
  local trap_upload=0 trap_before=0 trap_tagging=0 trap_failed=0 trap_term=0 trap_hup=0
  local trap_out2 trap_out3 trap_out4 trap_out5
  trap_out2="$(mktemp)"
  trap_out3="$(mktemp)"
  trap_out4="$(mktemp)"
  trap_out5="$(mktemp)"
  run_exit_trap() {
    # run_exit_trap <uploading> <uploaded> <tagging> <exit status | TERM | HUP>.
    (DEPLOY_REPO="$gtmp" DEPLOY_WT="${gtmp}/no-such-worktree" DEPLOY_SHA="$g_tip" \
      DEPLOY_UPLOADING="$1" DEPLOY_UPLOADED="$2" DEPLOY_TAGGING="$3" DEPLOY_TAG_NAME="$gname2" \
      DEPLOY_TAG_MSG="$gmsg" && install_deploy_traps \
      && if [[ "$4" == "TERM" || "$4" == "HUP" ]]; then
        sh -c 'kill -"$1" "$PPID"' sh "$4"
        exit 0
      else
        exit "$4"
      fi)
  }
  run_exit_trap 1 1 0 1 >"$gout" 2>"$gerr" || trap_upload=$?
  run_exit_trap 0 0 0 1 >"$trap_out2" 2>&1 || trap_before=$?
  run_exit_trap 1 1 1 3 >"$trap_out3" 2>&1 || trap_tagging=$?
  run_exit_trap 1 0 0 1 >"$trap_out4" 2>&1 || trap_failed=$?
  run_exit_trap 1 1 0 TERM >"$trap_out5" 2>&1 || trap_term=$?
  if [[ "$trap_upload" -eq 1 && "$trap_before" -eq 1 && "$trap_tagging" -eq 3 ]] \
    && grep -q "UPLOADED ${g_tip:0:7}, but the script stopped after the upload (a check failed or it was" "$gerr" \
    && grep -qF "git tag -a ${gname2} ${g_tip} -F ${gmsg} && git push --no-follow-tags origin refs/tags/${gname2}:refs/tags/${gname2}" "$gerr" \
    && grep -q "worker version: 515bc8fb" "$gerr" \
    && ! grep -q "UPLOADED\|wrangler deploy failed" "$trap_out2" "$trap_out3"; then
    pass "a stop after the upload prints how to tag a kept deploy"
  else
    fail "upload kept, check failed (${trap_upload}/${trap_before}/${trap_tagging}): $(cat "$gerr" "$trap_out2" "$trap_out3")"
  fi
  if [[ "$trap_failed" -eq 1 ]] && grep -qF "wrangler deploy failed or was interrupted (exit 1); it may have uploaded. Run pnpm --filter @ritmofit/api exec wrangler deployments status." "$trap_out4" \
    && grep -q "If a new version is at 100%, production changed without a tag" "$trap_out4" \
    && ! grep -q "UPLOADED" "$trap_out4"; then
    pass "a failed upload says to check wrangler deployments status"
  else
    fail "failed upload (${trap_failed}): $(cat "$trap_out4")"
  fi
  if [[ "$trap_term" -eq 143 ]] && grep -q "UPLOADED ${g_tip:0:7}, but the script stopped" "$trap_out5"; then
    pass "SIGTERM after upload exits 143 so EXIT reports the untagged deploy"
  else
    fail "SIGTERM after the upload (${trap_term}): $(cat "$trap_out5")"
  fi
  run_exit_trap 1 0 0 HUP >"$trap_out5" 2>&1 || trap_hup=$?
  if [[ "$trap_hup" == 129 ]] && grep -qF "wrangler deploy failed or was interrupted (exit 129); it may have uploaded." "$trap_out5"; then
    pass "SIGHUP during upload exits 129 so EXIT reports the uncertain upload"
  else
    fail "SIGHUP during upload (${trap_hup}): $(cat "$trap_out5")"
  fi
  # Interrupt the recovery hint itself, then check the actual fixture worktree was removed.
  local cleanup_status=0 cleanup_wt
  cleanup_wt="$(mktemp -d)"
  git -C "$gtmp" worktree add --quiet --detach "$cleanup_wt" "$g_tip"
  (
    keep_and_tag_hint() {
      sh -c 'kill -TERM "$PPID"'
      printf '%s\n' "finished recovery hint"
    }
    DEPLOY_REPO="$gtmp" DEPLOY_WT="$cleanup_wt" DEPLOY_UPLOADED=1 DEPLOY_TAGGING=0
    install_deploy_traps
    exit 129
  ) >"$trap_out5" 2>&1 || cleanup_status=$?
  if [[ "$cleanup_status" == 129 && ! -d "$cleanup_wt" ]] && grep -qx 'finished recovery hint' "$trap_out5"; then
    pass "a second signal preserves the recovery hint, worktree cleanup and original exit"
  else
    fail "signal during cleanup (status ${cleanup_status}): $(cat "$trap_out5")"
    git -C "$gtmp" worktree remove --force "$cleanup_wt" || true
  fi
  rm -f "$trap_out2" "$trap_out3" "$trap_out4" "$trap_out5"
  rm -rf "$gtmp" "$gorigin"
  rm -f "$gout" "$gerr" "$gmsg"

  rm -f "$present" "$spec" "$committed_present" "$json_out" "$json_err" "$smoke_tmp" "$prop_out" \
    "$dirty_err" "$dirty_sha_err" "$diverge_err"
  rm -rf "$tmp"
  if [[ "$fails" -ne 0 ]]; then
    printf '%s\n' "self-check failed: ${fails}" >&2
    return 1
  fi
  printf '%s\n' "self-check passed"
}

main() {
  local allow_batch="" accept_live="" target="" arg
  local uuid_re='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
    usage
    exit 0
  fi
  if [[ "${1:-}" == "--self-check" ]]; then
    if [[ $# -ne 1 ]]; then
      usage >&2
      exit 2
    fi
    self_check
    exit 0
  fi
  while [[ $# -gt 0 ]]; do
    arg="$1"
    shift
    case "$arg" in
      --allow-batch)
        allow_batch="allow"
        ;;
      --accept-live)
        if [[ -n "$accept_live" ]]; then
          printf '%s\n' "--accept-live may be passed only once" >&2
          exit 2
        fi
        if [[ $# -eq 0 || ! "$1" =~ $uuid_re ]]; then
          printf '%s\n' "--accept-live needs the live Worker version id (a lowercase UUID)" >&2
          usage >&2
          exit 2
        fi
        accept_live="$1"
        shift
        ;;
      -*)
        usage >&2
        exit 2
        ;;
      *)
        if [[ -n "$target" ]]; then
          usage >&2
          exit 2
        fi
        target="$arg"
        ;;
    esac
  done

  local repo sha nvmrc
  repo="$(git rev-parse --show-toplevel)"
  cd "$repo"
  # Deploy tags too, force-updated so one stale local tag cannot block a
  # deploy: the newest deploy/* tag is where the deploy-alone guard starts.
  git fetch origin main '+refs/tags/deploy/*:refs/tags/deploy/*'

  if [[ -n "$target" ]]; then
    sha="$(resolve_deploy_sha "$target")"
  else
    sha="$(resolve_deploy_sha)"
  fi

  nvmrc="$(git show "${sha}:.nvmrc")"
  assert_node_major "$nvmrc" "$(node -v)"
  DEPLOY_ACCEPT_LIVE="$accept_live"
  deploy_guard "$sha" "$allow_batch"
  deploy_tree "$sha"
}

main "$@"
