#!/usr/bin/env bash
#
# File: deploy/backup.sh
#
# A BACKUP THAT IS NOT VERIFIED IS NOT A BACKUP
# ==============================================
# A backup script that has never run is a backup that does not exist. This one
# runs, and then PROVES what it wrote: it re-reads the archive it just created,
# checks the checksum, and compares the member list against the source tree.
# If any of that fails, it exits NON-ZERO and says why.
#
# The failure it is built to prevent is the quiet one: a tarball that contains
# nothing (a mistyped path, a directory that did not exist, a `--exclude` that
# matched everything), written next to a log line that says "backup complete".
# The operator restores from it one day later and finds an empty archive.
#
# The exit code is the contract. A caller that ignores it has no backup.
#
# WHY THIS SCRIPT AVOIDS `wc`, `cut`, `sed`, `sort`, `diff` AND `basename`
# -----------------------------------------------------------------------
# Not for style. Every one of those is a FORK, and a deploy runs on a box
# that is already busy serving players, and a fork on a loaded machine is
# milliseconds-to-seconds of scheduler latency. The line and set handling
# below is plain bash — associative arrays, parameter expansion, `read` loops —
# and it does the same work without the processes. The tools that remain are
# the ones that genuinely need to exist: `find`, `tar`, `sha256sum` and `wc`.
#
# Usage:
#   deploy/backup.sh --data-dir DIR [--data-dir DIR ...] --out DIR [--label NAME]
#
#   --data-dir DIR   A directory to back up. Repeatable. EVERY directory the
#                    server writes to must be listed, or the backup is
#                    incomplete in a way nothing reports.
#   --out DIR        Where the backup is written. Created if missing.
#   --label NAME     A prefix for the backup directory name. Default: "backup".
#
# Output: one line per directory, then a summary:
#   BACKUP_OK <name> <archive> <sha256> <file-count>
#   BACKUP_SUMMARY <dir> <bytes> <files>

set -euo pipefail

LABEL="backup"
OUT_DIR=""
DATA_DIRS=()

usage() {
  cat >&2 <<'EOF'
Usage: backup.sh --data-dir DIR [--data-dir DIR ...] --out DIR [--label NAME]

  --data-dir DIR   Directory to back up (repeatable). Every directory the
                   server writes to must be listed.
  --out DIR        Directory the backup is written to.
  --label NAME     Prefix for the backup directory name (default: backup).
  --help           This text.
EOF
}

fail() {
  echo "BACKUP_FAILED: $*" >&2
  exit 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --data-dir)
      [ "$#" -ge 2 ] || fail "--data-dir needs a value"
      DATA_DIRS+=("$2")
      shift 2
      ;;
    --out)
      [ "$#" -ge 2 ] || fail "--out needs a value"
      OUT_DIR="$2"
      shift 2
      ;;
    --label)
      [ "$#" -ge 2 ] || fail "--label needs a value"
      LABEL="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "BACKUP_FAILED: unknown argument '$1'" >&2
      usage
      exit 2
      ;;
  esac
done

[ -n "$OUT_DIR" ] || fail "--out is required"
[ "${#DATA_DIRS[@]}" -gt 0 ] || fail "at least one --data-dir is required"

for tool in tar sha256sum find wc; do
  command -v "$tool" >/dev/null 2>&1 || fail "required tool not found: $tool"
done

# GNU tar reads an argument that looks like `host:path` as a REMOTE ARCHIVE
# and tries to reach the host. A Windows path (`C:\data`) looks exactly like
# that, and tar then fails with "Cannot connect to C: resolve failed" — a
# failure that has nothing to do with the backup. `--force-local` says "this
# is a local file", which is what it is everywhere this script runs. It is a
# GNU flag, so it is used only where it exists.
TAR_FORCE_LOCAL="--force-local"
if ! tar --force-local --version >/dev/null 2>&1; then
  TAR_FORCE_LOCAL=""
fi

mkdir -p "$OUT_DIR" || fail "could not create the output directory: $OUT_DIR"

# The timestamp. `printf '%(...)T'` is a bash 4.2 builtin and costs no fork;
# `date` is the fallback for a shell that does not have it.
STAMP="$(printf '%(%Y%m%dT%H%M%SZ)T' -1 2>/dev/null || date -u +%Y%m%dT%H%M%SZ)"
[ -n "$STAMP" ] || fail "could not read the current time"

BACKUP_DIR="$OUT_DIR/${LABEL}-${STAMP}"
mkdir -p "$BACKUP_DIR" || fail "could not create the backup directory: $BACKUP_DIR"

TOTAL_BYTES=0
TOTAL_FILES=0

# ── One directory at a time ───────────────────────────────────────────────────
# Each directory is archived, then INDEPENDENTLY VERIFIED before the next one
# starts. A failure part-way through leaves the earlier archives on disk —
# they are real backups and are not deleted — and the script exits non-zero,
# so the caller knows the backup is INCOMPLETE.
for SRC in "${DATA_DIRS[@]}"; do
  [ -d "$SRC" ] || fail "data directory does not exist: $SRC"

  NAME="${SRC##*/}"
  # Two directories with the same basename would overwrite each other's
  # archive. Fail rather than silently keep the second one.
  ARCHIVE="$BACKUP_DIR/${NAME}.tar.gz"
  [ ! -e "$ARCHIVE" ] || fail "two data directories share the name '$NAME'"

  # ── The source file list ───────────────────────────────────────────────────
  # Relative to the source root, one per line. This is the thing the archive
  # is compared against — not a count, because a count can match while the
  # wrong files are inside.
  SOURCE_LIST="$BACKUP_DIR/${NAME}.source-files.txt"
  : > "$SOURCE_LIST"
  SOURCE_COUNT=0
  while IFS= read -r entry; do
    relative="${entry#./}"
    printf '%s\n' "$relative" >> "$SOURCE_LIST"
    SOURCE_COUNT=$((SOURCE_COUNT + 1))
  done < <( cd "$SRC" && find . -type f )

  [ "$SOURCE_COUNT" -gt 0 ] || fail "the data directory is empty: $SRC (an empty backup is not a backup)"

  tar $TAR_FORCE_LOCAL -czf "$ARCHIVE" -C "$SRC" . || fail "tar failed for: $SRC"
  [ -s "$ARCHIVE" ] || fail "the archive is empty: $ARCHIVE"

  # ── Verification 1: the checksum ───────────────────────────────────────────
  # `sha256sum -c` re-reads the archive and compares it against the recorded
  # digest. It is written with the archive's BARE NAME so the manifest is
  # verifiable from inside the backup directory, which is what an operator
  # restoring from a copy of that directory would do.
  ( cd "$BACKUP_DIR" && sha256sum "${NAME}.tar.gz" > "${NAME}.tar.gz.sha256" ) \
    || fail "could not write the checksum for: $ARCHIVE"
  ( cd "$BACKUP_DIR" && sha256sum -c "${NAME}.tar.gz.sha256" >/dev/null ) \
    || fail "the checksum does not verify: $ARCHIVE"
  DIGEST_LINE=""
  IFS= read -r DIGEST_LINE < "$BACKUP_DIR/${NAME}.tar.gz.sha256" || true
  DIGEST="${DIGEST_LINE%% *}"

  # ── Verification 2: the member list ────────────────────────────────────────
  # The archive is re-read and its members compared with the source list, as
  # SETS: a tarball that is empty, truncated, or missing files fails here
  # even though its checksum verifies — the checksum only proves the bytes
  # did not change, not that the bytes are the right ones.
  ARCHIVE_LIST="$BACKUP_DIR/${NAME}.archive-files.txt"
  : > "$ARCHIVE_LIST"
  ARCHIVE_COUNT=0
  while IFS= read -r entry; do
    relative="${entry#./}"
    # The archive's own root entry and every directory entry are not files.
    case "$relative" in
      ''|*/) continue ;;
    esac
    printf '%s\n' "$relative" >> "$ARCHIVE_LIST"
    ARCHIVE_COUNT=$((ARCHIVE_COUNT + 1))
  done < <( tar $TAR_FORCE_LOCAL -tzf "$ARCHIVE" )

  declare -A source_set=()
  declare -A archive_set=()
  while IFS= read -r relative; do
    [ -n "$relative" ] || continue
    source_set["$relative"]=1
  done < "$SOURCE_LIST"
  while IFS= read -r relative; do
    [ -n "$relative" ] || continue
    archive_set["$relative"]=1
  done < "$ARCHIVE_LIST"

  REPORT="$BACKUP_DIR/${NAME}.files.diff"
  : > "$REPORT"
  MISSING=0
  EXTRA=0
  for relative in "${!source_set[@]}"; do
    if [ -z "${archive_set["$relative"]+present}" ]; then
      printf 'MISSING_FROM_ARCHIVE %s\n' "$relative" >> "$REPORT"
      MISSING=$((MISSING + 1))
    fi
  done
  for relative in "${!archive_set[@]}"; do
    if [ -z "${source_set["$relative"]+present}" ]; then
      printf 'NOT_IN_SOURCE %s\n' "$relative" >> "$REPORT"
      EXTRA=$((EXTRA + 1))
    fi
  done

  [ "$MISSING" -eq 0 ] || fail "the archive is missing $MISSING file(s) the source had (see ${NAME}.files.diff)"
  [ "$EXTRA" -eq 0 ] || fail "the archive holds $EXTRA file(s) the source did not have (see ${NAME}.files.diff)"
  [ "$ARCHIVE_COUNT" -eq "$SOURCE_COUNT" ] \
    || fail "the archive holds $ARCHIVE_COUNT files and the source holds $SOURCE_COUNT"

  BYTES="$(wc -c < "$ARCHIVE")"
  BYTES=$((BYTES))
  TOTAL_BYTES=$((TOTAL_BYTES + BYTES))
  TOTAL_FILES=$((TOTAL_FILES + ARCHIVE_COUNT))

  echo "BACKUP_OK ${NAME} ${ARCHIVE} ${DIGEST} ${ARCHIVE_COUNT}"
done

echo "BACKUP_SUMMARY ${BACKUP_DIR} ${TOTAL_BYTES} ${TOTAL_FILES}"
exit 0
