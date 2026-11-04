#!/usr/bin/env bash
#
# File: deploy/deploy.sh
#
# THE DEPLOY
# ==========
# build → back up → rsync → restart → poll health → verify the SERVED bundle
#
# Every one of those six steps is a step that can fail, and the whole point
# of this script is that a failure is VISIBLE. A deploy that half-works is
# worse than a deploy that does not start: the first one leaves a box serving
# a build nobody asked for, and the second one leaves a box serving the last
# known-good build and an operator with a message.
#
# THE THREE FAILURE SHAPES THIS SCRIPT EXISTS FOR
# ------------------------------------------------
#
# 1. THE SWALLOWED rsync.
#    `rsync ... || true` — or a pipeline whose exit status is the status of
#    `echo` — reports success for a copy that did not happen. The script
#    checks the exit status of every external command, and the LAST thing it
#    does is print a success marker. If the marker is not there, the deploy
#    failed, and the exit code says so.
#
# 2. THE STALE SERVING PATH.
#    The public domain is Caddy, and Caddy's root pointed at a directory the
#    deploy does not write to. The domain served the October 4-7 build for
#    THREE DAYS while `http://<ip>:8080/` served the current one and every
#    check that used the IP passed. So the last step of this deploy compares
#    the BYTES SERVED over the public URL with the BYTES BUILT, file by
#    file, and fails when they differ. It also fails when it compared
#    NOTHING — a verification that matched no files is not a passing
#    verification, it is a verification that never ran.
#
# 3. THE DEPLOY THAT DELETES THE SAVES.
#    The data root lives outside the release directory, and this script
#    REFUSES to run if the two overlap. The check is at the top, before
#    anything is touched, because the check is the only thing standing
#    between a mistyped path and everybody's inventories.
#
# Usage:
#   deploy/deploy.sh --host root@box [options]        # build here, push there
#   deploy/deploy.sh --target local [options]         # build and push on this box
#
# Options:
#   --target local|remote   Where the release is installed. Default: remote.
#   --host HOST             SSH target. REQUIRED for --target remote.
#   --release-dir DIR       Where the release lives on the box.
#                            Default: /opt/game-server
#   --data-dir DIR          The server's data root (the saves).
#                            Default: /var/lib/game-server
#   --chat-dir DIR          The chat history directory (an absolute path
#                            outside the data root today). Default: /data
#   --backup-dir DIR        Where backups are written on the box.
#                            Default: /var/backups/game-server
#   --public-url URL        The PUBLIC origin the browser uses. The served
#                            bundle is compared against what this serves.
#                            Default: https://ogui.duckdns.org
#   --health-url URL        The health endpoint to poll. Default: the public
#                            URL + /status. There is no /health route on this
#                            server; /status is the live-state route and it
#                            is what the poll uses.
#   --service NAME          The systemd unit. Default: game-server
#   --repo-root DIR         The checkout to build from. Default: the parent
#                            of this script's directory.
#   --health-timeout SEC    How long to wait for the server to come back.
#                            Default: 60
#   --skip-build            Use the build output that is already there.
#   --skip-bundle-verify    Skip the served-bundle comparison. It exists
#                            because a deploy once served a stale build for
#                            three days; skipping it is a decision, not a
#                            default.
#   --dry-run               Print the plan and change nothing.
#   --help                  This text.
#
# EXIT CODES
#   0  the deploy finished and the served bundle matches the build
#   1  a step failed (the message says which)
#   2  the arguments were wrong

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

TARGET="remote"
HOST=""
RELEASE_DIR="/opt/game-server"
DATA_DIR="/var/lib/game-server"
CHAT_DIR="/data"
BACKUP_DIR="/var/backups/game-server"
PUBLIC_URL="https://ogui.duckdns.org"
HEALTH_URL=""
HEALTH_PATH="/status"
SERVICE="game-server"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
HEALTH_TIMEOUT=60
HEALTH_INTERVAL=2
SKIP_BUILD=0
SKIP_BUNDLE_VERIFY=0
DRY_RUN=0

usage() {
  # The header comment above IS the usage text. One definition, not two — a
  # second copy of the flag list is a second thing that can drift.
  # Pure bash, because the usage is printed on the argument-error path,
  # which runs BEFORE the tool check.
  local line
  local first=1
  while IFS= read -r line; do
    if [ "$first" = 1 ]; then
      first=0
      continue
    fi
    case "$line" in
      set\ -euo*) break ;;
    esac
    printf '%s\n' "${line#\# }"
  done < "$0"
}

fail() {
  echo "DEPLOY_FAILED: $*" >&2
  exit 1
}

step() {
  echo "== $*"
}

# ── Argument parsing ──────────────────────────────────────────────────────────
# An unknown argument is an ERROR, not a shrug. A deploy that silently ignores
# a misspelled --release-dir is a deploy that writes somewhere nobody meant.
while [ "$#" -gt 0 ]; do
  case "$1" in
    --target)        [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --target needs a value" >&2; exit 2; }; TARGET="$2"; shift 2 ;;
    --host)          [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --host needs a value" >&2; exit 2; }; HOST="$2"; shift 2 ;;
    --release-dir)   [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --release-dir needs a value" >&2; exit 2; }; RELEASE_DIR="$2"; shift 2 ;;
    --data-dir)      [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --data-dir needs a value" >&2; exit 2; }; DATA_DIR="$2"; shift 2 ;;
    --chat-dir)      [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --chat-dir needs a value" >&2; exit 2; }; CHAT_DIR="$2"; shift 2 ;;
    --backup-dir)    [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --backup-dir needs a value" >&2; exit 2; }; BACKUP_DIR="$2"; shift 2 ;;
    --public-url)    [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --public-url needs a value" >&2; exit 2; }; PUBLIC_URL="$2"; shift 2 ;;
    --health-url)    [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --health-url needs a value" >&2; exit 2; }; HEALTH_URL="$2"; shift 2 ;;
    --health-path)   [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --health-path needs a value" >&2; exit 2; }; HEALTH_PATH="$2"; shift 2 ;;
    --service)       [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --service needs a value" >&2; exit 2; }; SERVICE="$2"; shift 2 ;;
    --repo-root)     [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --repo-root needs a value" >&2; exit 2; }; REPO_ROOT="$2"; shift 2 ;;
    --health-timeout) [ "$#" -ge 2 ] || { echo "DEPLOY_FAILED: --health-timeout needs a value" >&2; exit 2; }; HEALTH_TIMEOUT="$2"; shift 2 ;;
    --skip-build)    SKIP_BUILD=1; shift ;;
    --skip-bundle-verify) SKIP_BUNDLE_VERIFY=1; shift ;;
    --dry-run)       DRY_RUN=1; shift ;;
    --help|-h)       usage; exit 0 ;;
    *)
      echo "DEPLOY_FAILED: unknown argument '$1'" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$TARGET" in
  local|remote) ;;
  *) echo "DEPLOY_FAILED: --target must be 'local' or 'remote'" >&2; exit 2 ;;
esac

if [ "$TARGET" = "remote" ] && [ -z "$HOST" ]; then
  echo "DEPLOY_FAILED: --target remote needs --host (e.g. root@167.233.238.54)" >&2
  exit 2
fi

[ -n "$HEALTH_URL" ] || HEALTH_URL="${PUBLIC_URL}${HEALTH_PATH}"

# ── The check that protects the saves ─────────────────────────────────────────
# BEFORE anything else, because everything else can be undone and this cannot.
# The data root and the release directory must not overlap in EITHER
# direction: a release inside the data root would be rsynced over the saves,
# and a data root inside the release root would be deleted by `rsync --delete`.
strip_trailing_slash() {
  local value="$1"
  while [ "${value%/}" != "$value" ] && [ "${value%/}" != "/" ]; do
    value="${value%/}"
  done
  printf '%s' "$value"
}

# The comparison runs on NORMALIZED copies: the separator is a forward slash
# and there is no trailing one. A path spelled with backslashes would never
# match a glob written with forward slashes, and a trailing slash would make
# `"/opt/game-server/"/*` miss `"/opt/game-server"`. The variables themselves
# are left exactly as the operator spelled them, because they are passed on
# to rsync and mkdir.
normalize_for_compare() {
  local value="$1"
  value="${value//\\//}"
  strip_trailing_slash "$value"
}

RELEASE_COMPARE="$(normalize_for_compare "$RELEASE_DIR")"
DATA_COMPARE="$(normalize_for_compare "$DATA_DIR")"
CHAT_COMPARE="$(normalize_for_compare "$CHAT_DIR")"

case "$DATA_COMPARE/" in
  "$RELEASE_COMPARE"/*) fail "the data directory ($DATA_DIR) is inside the release directory ($RELEASE_DIR). A deploy rsyncs over the release directory, so this would DELETE the saves. Pick a data root outside it." ;;
esac
case "$RELEASE_COMPARE/" in
  "$DATA_COMPARE"/*) fail "the release directory ($RELEASE_DIR) is inside the data directory ($DATA_DIR). Refusing to deploy." ;;
esac
case "$CHAT_COMPARE/" in
  "$RELEASE_COMPARE"/*) fail "the chat directory ($CHAT_DIR) is inside the release directory ($RELEASE_DIR). Refusing to deploy." ;;
esac

# ── Tools ─────────────────────────────────────────────────────────────────────
# The tools this script actually runs. `command -v` is a shell builtin, so
# the check itself costs no process.
for tool in curl sha256sum find; do
  command -v "$tool" >/dev/null 2>&1 || fail "required tool not found: $tool"
done
if [ "$TARGET" = "local" ]; then
  command -v rsync >/dev/null 2>&1 || fail "required tool not found: rsync"
  command -v systemctl >/dev/null 2>&1 || fail "required tool not found: systemctl"
else
  command -v rsync >/dev/null 2>&1 || fail "required tool not found: rsync"
  command -v ssh >/dev/null 2>&1 || fail "required tool not found: ssh"
fi

# ── Target helpers ────────────────────────────────────────────────────────────
# Every command that touches the box goes through one of these, so that the
# local and the remote path cannot drift apart. They are also the ONLY places
# `ssh` and `systemctl` are named, which is what makes the failure paths
# testable: a fake `rsync`/`systemctl`/`ssh` on PATH is enough to drive every
# failure the script can have.
run_target() {
  if [ "$TARGET" = "local" ]; then
    "$@"
  else
    ssh -o BatchMode=yes "$HOST" "$@"
  fi
}

target_test_file() {
  run_target test -f "$1"
}

target_mkdir() {
  run_target mkdir -p "$1"
}

# ── The build ─────────────────────────────────────────────────────────────────
# `node scripts/build.ts` (server/package.json) is a TYPESCRIPT file run by
# node directly, which needs node's type stripping: unflagged from 22.18, and
# NOT AVAILABLE in node 20. The repository's `.nvmrc` and `engines.node` both
# say 20.x, so this is a live possibility rather than a theoretical one, and
# the failure would be a confusing `ERR_UNKNOWN_FILE_EXTENSION` in the middle
# of a deploy. It is checked HERE, before anything is copied, so the operator
# reads a sentence instead of a stack trace.
version_at_least() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    split(a, x, "."); split(b, y, ".");
    n = (x[1] > y[1]) || (x[1] == y[1] && ((x[2]+0) > (y[2]+0) || ((x[2]+0) == (y[2]+0) && (x[3]+0) >= (y[3]+0))));
    exit (n ? 0 : 1)
  }'
}

do_build() {
  step "building"
  [ -f "$REPO_ROOT/package.json" ] || fail "no package.json in the repo root: $REPO_ROOT"

  local node_version
  node_version="$(node -p 'process.versions.node' 2>/dev/null || echo "0.0.0")"
  version_at_least "$node_version" "22.18.0" \
    || fail "node $node_version cannot run 'node scripts/build.ts' (it needs type stripping: node >= 22.18). The repository's .nvmrc says 20.19, which CANNOT build the server bundle."

  ( cd "$REPO_ROOT" && npm run dev:contracts ) || fail "the shared contracts did not build"
  ( cd "$REPO_ROOT" && npm --prefix server run build:prod ) || fail "the server bundle did not build"
  ( cd "$REPO_ROOT" && npm --prefix client run build ) || fail "the client bundle did not build"

  # THE BUILD IS NOT DONE UNTIL ITS OUTPUT IS THERE. A build that reports
  # success and produces nothing is the same shape as a deploy that reports
  # success and copies nothing.
  [ -f "$REPO_ROOT/server/dist-bundle/server.js" ] || fail "the server bundle is missing: $REPO_ROOT/server/dist-bundle/server.js"
  [ -f "$REPO_ROOT/client/dist/index.html" ] || fail "the client bundle is missing: $REPO_ROOT/client/dist/index.html"
}

# ── The backup ────────────────────────────────────────────────────────────────
# The backup runs BEFORE the release is touched, and its output is verified
# after it returns. `deploy/backup.sh` verifies its own archive (checksum plus
# a member-list comparison against the source); the deploy then checks that
# the backup really produced files, because "the script printed BACKUP_OK" is
# not the same fact as "the archive exists".
do_backup() {
  step "backing up the saves"
  local args=(--out "$BACKUP_DIR" --label "predeploy")
  args+=(--data-dir "$DATA_DIR")
  # The chat history lives at an absolute path outside the data root today.
  # It is a save, so it is backed up; if the directory does not exist on the
  # box it is not an error, because then there is nothing to save.
  if [ "$TARGET" = "local" ]; then
    if [ -d "$CHAT_DIR" ]; then args+=(--data-dir "$CHAT_DIR"); fi
  else
    if ssh -o BatchMode=yes "$HOST" test -d "$CHAT_DIR" 2>/dev/null; then
      args+=(--data-dir "$CHAT_DIR")
    fi
  fi

  local output
  if [ "$TARGET" = "local" ]; then
    output="$(bash "$SCRIPT_DIR/backup.sh" "${args[@]}")" || fail "the backup failed — the release was NOT touched"
  else
    output="$(ssh -o BatchMode=yes "$HOST" bash -s -- "${args[@]}" < "$SCRIPT_DIR/backup.sh")" \
      || fail "the backup failed — the release was NOT touched"
  fi
  echo "$output"

  # THE BACKUP HAS TO BE PROVED, NOT ASSUMED. A backup script that never ran
  # is a backup that does not exist, and a backup script that ran and wrote
  # nothing is the same thing.
  local summary=""
  local line
  while IFS= read -r line; do
    case "$line" in
      BACKUP_SUMMARY\ *) summary="$line" ;;
    esac
  done <<< "$output"
  [ -n "$summary" ] || fail "the backup did not report a summary — the release was NOT touched"
  # "BACKUP_SUMMARY <dir> <bytes> <files>" — the file count is the last field.
  local files="${summary##* }"
  if [ -z "$files" ] || ! [ "$files" -gt 0 ] 2>/dev/null; then
    fail "the backup captured $files files — the release was NOT touched"
  fi
  echo "BACKUP_VERIFIED $files files"
}

# ── The release ───────────────────────────────────────────────────────────────
# SIX things are shipped, and the list is not a guess: each one is a file the
# server READS AT RUNTIME, and two of them are read at MODULE LOAD, where a
# missing file is a server that cannot boot.
#
#   server/dist-bundle/        -> dist-bundle/          the server itself
#   server/src/prefabs/        -> prefabs/              SpawnSystem reads
#                                                        ../prefabs/player_v1.json
#                                                        at module load and
#                                                        THROWS without it
#   client/dist/               -> client/dist/          Caddy's root AND the
#                                                        server's own static
#                                                        handler
#   client/src/assets/         -> client/src/assets/    MapCollisionData reads
#                          mapColliders.json              mapColliders.json from
#                                                        the working directory
#   deploy/compose.mqtt.yml    -> deploy/                the optional authenticated
#   deploy/mosquitto/*         -> deploy/mosquitto/       MQTT broker
do_release() {
  step "copying the release to $RELEASE_DIR"
  local rsync_common=(-a --delete)

  if [ "$TARGET" = "local" ]; then
    rsync "${rsync_common[@]}" "$REPO_ROOT/server/dist-bundle/" "$RELEASE_DIR/dist-bundle/" \
      || fail "rsync failed for the server bundle"
    rsync "${rsync_common[@]}" "$REPO_ROOT/server/src/prefabs/" "$RELEASE_DIR/prefabs/" \
      || fail "rsync failed for the server prefabs"
    rsync "${rsync_common[@]}" "$REPO_ROOT/client/dist/" "$RELEASE_DIR/client/dist/" \
      || fail "rsync failed for the client bundle"
    target_mkdir "$RELEASE_DIR/client/src/assets"
    rsync -a "$REPO_ROOT/client/src/assets/mapColliders.json" "$RELEASE_DIR/client/src/assets/mapColliders.json" \
      || fail "rsync failed for the shared collider data"
    target_mkdir "$RELEASE_DIR/deploy/mosquitto"
    rsync -a "$REPO_ROOT/deploy/compose.mqtt.yml" "$RELEASE_DIR/deploy/compose.mqtt.yml" \
      || fail "rsync failed for the MQTT compose file"
    rsync -a --delete "$REPO_ROOT/deploy/mosquitto/" "$RELEASE_DIR/deploy/mosquitto/" \
      || fail "rsync failed for the Mosquitto configuration"
  else
    rsync -az --delete -e "ssh -o BatchMode=yes" "$REPO_ROOT/server/dist-bundle/" "$HOST:$RELEASE_DIR/dist-bundle/" \
      || fail "rsync failed for the server bundle"
    rsync -az --delete -e "ssh -o BatchMode=yes" "$REPO_ROOT/server/src/prefabs/" "$HOST:$RELEASE_DIR/prefabs/" \
      || fail "rsync failed for the server prefabs"
    rsync -az --delete -e "ssh -o BatchMode=yes" "$REPO_ROOT/client/dist/" "$HOST:$RELEASE_DIR/client/dist/" \
      || fail "rsync failed for the client bundle"
    ssh -o BatchMode=yes "$HOST" mkdir -p "$RELEASE_DIR/client/src/assets" \
      || fail "could not create $RELEASE_DIR/client/src/assets on the box"
    rsync -az -e "ssh -o BatchMode=yes" "$REPO_ROOT/client/src/assets/mapColliders.json" "$HOST:$RELEASE_DIR/client/src/assets/mapColliders.json" \
      || fail "rsync failed for the shared collider data"
    ssh -o BatchMode=yes "$HOST" mkdir -p "$RELEASE_DIR/deploy/mosquitto" \
      || fail "could not create $RELEASE_DIR/deploy/mosquitto on the box"
    rsync -az -e "ssh -o BatchMode=yes" "$REPO_ROOT/deploy/compose.mqtt.yml" "$HOST:$RELEASE_DIR/deploy/compose.mqtt.yml" \
      || fail "rsync failed for the MQTT compose file"
    rsync -az --delete -e "ssh -o BatchMode=yes" "$REPO_ROOT/deploy/mosquitto/" "$HOST:$RELEASE_DIR/deploy/mosquitto/" \
      || fail "rsync failed for the Mosquitto configuration"
  fi
}

# better-sqlite3 is a native addon: install it on the target so npm selects
# or builds the Linux binary for the server's Node runtime, never the build
# machine's platform. Express and ws are external to the bundle as well.
install_runtime_dependencies() {
  step "installing production server dependencies"
  run_target npm install --prefix "$RELEASE_DIR" --no-save --omit=dev --no-package-lock \
    "better-sqlite3@12.11.1" "express@^4.18.2" "ws@^8.14.2" \
    || fail "could not install production server dependencies on the target"
}

# THE RELEASE IS CHECKED AGAINST WHAT THE SERVER ACTUALLY READS. This is the
# check that stops a deploy from shipping a server that cannot boot: the
# files are the ones the unit's ExecStart, SpawnSystem and MapCollisionData
# resolve at runtime, and each one is asserted to be there.
verify_release() {
  step "checking that the release contains what the server reads"
  local required=(
    "$RELEASE_DIR/dist-bundle/server.js"
    "$RELEASE_DIR/prefabs/player_v1.json"
    "$RELEASE_DIR/client/dist/index.html"
    "$RELEASE_DIR/client/src/assets/mapColliders.json"
    "$RELEASE_DIR/deploy/compose.mqtt.yml"
    "$RELEASE_DIR/deploy/mosquitto/mosquitto.conf"
    "$RELEASE_DIR/deploy/mosquitto/entrypoint.sh"
    "$RELEASE_DIR/node_modules/better-sqlite3/build/Release/better_sqlite3.node"
  )
  local path
  for path in "${required[@]}"; do
    target_test_file "$path" || fail "the release is missing $path — the server would not boot"
  done
  # And the saves must still be there. `rsync --delete` ran over the release
  # directory; this asserts it did not run over the data directory.
  run_target test -d "$DATA_DIR" || fail "the data directory ($DATA_DIR) is gone after the release — STOP and restore from the backup"
  echo "RELEASE_VERIFIED ${#required[@]} files"
}

# ── The restart ───────────────────────────────────────────────────────────────
do_restart() {
  step "restarting $SERVICE"
  if [ "$TARGET" = "local" ]; then
    systemctl restart "$SERVICE" || fail "systemctl restart $SERVICE failed"
  else
    ssh -o BatchMode=yes "$HOST" systemctl restart "$SERVICE" || fail "systemctl restart $SERVICE failed on $HOST"
  fi
}

# ── The health poll ───────────────────────────────────────────────────────────
# POLLED OVER THE PUBLIC URL, not over 127.0.0.1. The question this answers is
# "what does the browser get", and the answer to that is not the answer to
# "is the process listening on localhost" — a stray server on the build
# machine answered exactly that, and cost an hour of confused probes.
wait_for_health() {
  step "waiting for $HEALTH_URL"
  local deadline=$((SECONDS + HEALTH_TIMEOUT))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if curl -fsS -o /dev/null "$HEALTH_URL" 2>/dev/null; then
      echo "HEALTHY $HEALTH_URL"
      return 0
    fi
    sleep "$HEALTH_INTERVAL"
  done
  fail "the server did not answer $HEALTH_URL within ${HEALTH_TIMEOUT}s"
}

# ── The served-bundle verification ────────────────────────────────────────────
# THE STEP THE THREE-DAY OUTAGE WAS MISSING.
#
# Every .js file and the index.html of the build are compared, BYTE FOR BYTE,
# with what the public URL serves. The client bundle's filenames carry a
# content hash, so a stale serving path fails on the FIRST file: the stale
# tree does not have the new file, or has it with different bytes.
#
# It fails when it compared NOTHING as well. A verification that matched no
# files has not verified anything, and reporting that as a pass is the exact
# shape of the bug this step replaces.
verify_served_bundle() {
  step "verifying the served bundle against the build"
  local dist_dir="$REPO_ROOT/client/dist"
  [ -d "$dist_dir" ] || fail "the client build directory is missing: $dist_dir"

  # The files to compare: every .js chunk and the shell that loads them.
  # `find` is the one process here; the filtering is bash, because a deploy
  # should not fork a `sed` and a `sort` per file on a busy box.
  local candidates=()
  while IFS= read -r entry; do
    relative="${entry#./}"
    case "$relative" in
      *.js|index.html) candidates+=("$relative") ;;
    esac
  done < <( cd "$dist_dir" && find . -type f )

  local compared=0
  local rel local_hash served_hash
  for rel in ${candidates[@]+"${candidates[@]}"}; do
    [ -n "$rel" ] || continue
    local_hash="$(sha256sum "$dist_dir/$rel")"
    local_hash="${local_hash%% *}"
    served_hash="$(curl -fsS "${PUBLIC_URL}/${rel}" 2>/dev/null | sha256sum)" \
      || fail "could not fetch ${PUBLIC_URL}/${rel} — the public path is not serving the build"
    served_hash="${served_hash%% *}"
    if [ "$local_hash" != "$served_hash" ]; then
      fail "the served bundle does not match the build: $rel (served $served_hash, built $local_hash). The public serving path is stale — check Caddy's root."
    fi
    compared=$((compared + 1))
  done

  [ "$compared" -gt 0 ] || fail "the bundle verification compared NOTHING — the build has no .js or index.html to compare, so the serving path was never checked"
  echo "BUNDLE_VERIFIED $compared files"
}

# ── The plan ──────────────────────────────────────────────────────────────────
print_plan() {
  echo "DEPLOY PLAN"
  echo "  target        : $TARGET${HOST:+ ($HOST)}"
  echo "  repo root     : $REPO_ROOT"
  echo "  release dir   : $RELEASE_DIR"
  echo "  data dir      : $DATA_DIR"
  echo "  chat dir      : $CHAT_DIR"
  echo "  backup dir    : $BACKUP_DIR"
  echo "  service       : $SERVICE"
  echo "  public url    : $PUBLIC_URL"
  echo "  health url    : $HEALTH_URL"
  echo "  build         : $([ "$SKIP_BUILD" = 1 ] && echo skipped || echo "npm run dev:contracts + server build:prod + client build")"
  echo "  bundle verify : $([ "$SKIP_BUNDLE_VERIFY" = 1 ] && echo SKIPPED || echo enabled)"
}

if [ "$DRY_RUN" = 1 ]; then
  print_plan
  echo "DEPLOY_DRY_RUN"
  exit 0
fi

print_plan

# ── Run it ────────────────────────────────────────────────────────────────────
if [ "$SKIP_BUILD" = 0 ]; then
  do_build
else
  step "skipping the build"
  [ -f "$REPO_ROOT/server/dist-bundle/server.js" ] || fail "--skip-build was given but there is no server bundle to deploy"
  [ -f "$REPO_ROOT/client/dist/index.html" ] || fail "--skip-build was given but there is no client bundle to deploy"
fi

do_backup
do_release
install_runtime_dependencies
verify_release
do_restart
wait_for_health
if [ "$SKIP_BUNDLE_VERIFY" = 1 ]; then
  echo "BUNDLE_VERIFY_SKIPPED"
else
  verify_served_bundle
fi

# THE MARKER. Printed last, and only if every step above succeeded. A deploy
# whose output does not contain this line is a deploy that failed, whatever
# else it printed.
echo "DEPLOY_OK"
exit 0
