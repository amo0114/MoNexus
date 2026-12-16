#!/usr/bin/env bash
# Offline schema/data evidence only. Never attach this command to an existing DB.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage:
  BACKUP='monexus-backup.sql.gz.age' BACKUP_AGE_IDENTITY_FILE='/secure/backup.agekey' scripts/restore-check.sh

Creates and removes a fresh PostgreSQL 16 Docker fixture with networking disabled.
There is no target database URL, production override, host mount, or published port.
Legacy .sql.gz is accepted. Optional: RESTORE_SOURCE_ROLE=monexus (original dump
owner; created NOLOGIN), MIN_USER_ROWS=1 and MIN_POINT_LOG_ROWS=1.
This verifies database rows and relationships, not object bytes, RPO/RTO or traffic.
USAGE
}
if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then usage; exit 0; fi
fail() { printf '[FAIL] %s\n' "$1" >&2; exit 1; }

# Fail before invoking Docker or opening the backup; do not reveal supplied URLs.
[[ -z "${RESTORE_TARGET_URL:-}" && -z "${ALLOW_PRODUCTION_RESTORE:-}" && -z "${PSQL_COMMAND:-}" ]] ||
  fail 'Existing connection targets and restore overrides are no longer accepted.'
[[ $# -eq 0 ]] || fail 'Unknown argument.'
backup="${BACKUP:-}"
source_role="${RESTORE_SOURCE_ROLE:-monexus}"
min_users="${MIN_USER_ROWS:-1}"
min_logs="${MIN_POINT_LOG_ROWS:-1}"
[[ -n "$backup" && -f "$backup" ]] || fail 'BACKUP must be an existing .sql.gz or .sql.gz.age file.'
[[ "$backup" == *.sql.gz || "$backup" == *.sql.gz.age ]] || fail 'Unsupported backup format.'
[[ "$source_role" =~ ^[a-zA-Z_][a-zA-Z0-9_]{0,62}$ ]] || fail 'Invalid dump owner role.'
[[ "$min_users" =~ ^[0-9]{1,9}$ && "$min_logs" =~ ^[0-9]{1,9}$ ]] || fail 'Invalid row thresholds.'
command -v docker >/dev/null || fail 'A local Docker runtime is required.'
command -v gunzip >/dev/null || fail 'gunzip is required.'
if [[ "$backup" == *.age ]]; then
  [[ -f "${BACKUP_AGE_IDENTITY_FILE:-}" ]] || fail 'Backup decryption identity is required.'
  command -v age >/dev/null || fail 'age is required.'
fi

docker_local() { docker --host=unix:///var/run/docker.sock "$@"; }
decrypt() {
  if [[ "$backup" == *.age ]]; then age -d -i "$BACKUP_AGE_IDENTITY_FILE" "$backup"
  else cat -- "$backup"; fi
}
if ! (decrypt | gunzip -t) >/dev/null 2>&1; then fail 'Backup integrity or decryption check failed.'; fi

# Keep the immutable container ID returned by Docker; never remove a pre-existing
# container by user-supplied name. Trust auth is internal to the socket-only fixture.
cid=''
cleanup() {
  if [[ -n "$cid" ]]; then docker_local rm -f -v "$cid" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cid="$(docker_local run -d --network none --cap-drop NET_RAW --security-opt no-new-privileges \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=monexus_restore_rehearsal postgres:16 2>/dev/null)" ||
  fail 'Could not start the isolated PostgreSQL 16 fixture.'
[[ "$cid" =~ ^[a-f0-9]{64}$ ]] || { cid=''; fail 'Unexpected fixture identity.'; }

sql() {
  docker_local exec -i --user postgres "$cid" psql -X -q -v ON_ERROR_STOP=1 \
    --dbname monexus_restore_rehearsal "$@"
}
ready=false
# Image init briefly runs a temporary server. Wait for actual container PID 1
# to be postgres, then prove the intended database is answering on its socket.
for _ in {1..40}; do
  if docker_local exec "$cid" sh -c '[ "$(cat /proc/1/comm)" = postgres ] && pg_isready -q -U postgres -d monexus_restore_rehearsal'; then
    ready=true
    break
  fi
  sleep 1
done
[[ "$ready" == true ]] || fail 'Isolated PostgreSQL fixture did not become ready.'

if [[ "$source_role" != postgres ]]; then
  if ! sql -v dump_owner="$source_role" >/dev/null 2>&1 <<'SQL'
SELECT format('CREATE ROLE %I NOLOGIN', :'dump_owner')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'dump_owner')
\gexec
SQL
  then fail 'Could not initialize the fixture dump owner.'; fi
fi
if ! (decrypt | gunzip -c | sql --single-transaction --file=-) >/dev/null 2>&1; then
  fail 'Restore failed inside the disposable fixture; check backup version and dump owner.'
fi
# Fixed queries and numeric output; never include a connection string or row data.
counts="$(sql -At 2>/dev/null <<'SQL'
SELECT (SELECT count(*) FROM "User"),
       (SELECT count(*) FROM "PointLog"),
       (SELECT count(*) FROM "PointAccount"),
       (SELECT count(*) FROM "Order"),
       (SELECT count(*) FROM "DeliveryRecord"),
       (SELECT count(*) FROM "StoredObject"),
       (SELECT count(*) FROM "PointLog" p LEFT JOIN "User" u ON u.id = p."userId" WHERE u.id IS NULL)
       + (SELECT count(*) FROM "Order" o LEFT JOIN "User" u ON u.id = o."userId" WHERE u.id IS NULL)
       + (SELECT count(*) FROM "DeliveryRecord" d LEFT JOIN "Order" o ON o.id = d."orderId" WHERE o.id IS NULL)
       + (SELECT count(*) FROM "PointAccount" a LEFT JOIN "User" u ON u.id = a."userId" WHERE u.id IS NULL);
SQL
)" || fail 'Restored database is missing a required application table or column.'
[[ "$counts" =~ ^[0-9]+\|[0-9]+\|[0-9]+\|[0-9]+\|[0-9]+\|[0-9]+\|[0-9]+$ ]] || fail 'Unexpected evidence format.'
IFS='|' read -r users logs accounts orders deliveries objects orphans <<< "$counts"
(( users >= 10#$min_users && logs >= 10#$min_logs && orphans == 0 )) ||
  fail 'Restored data did not pass row-threshold or relationship checks.'
printf '[PASS] Isolated restore: users=%s ledger=%s accounts=%s orders=%s deliveries=%s object_metadata=%s\n' \
  "$users" "$logs" "$accounts" "$orders" "$deliveries" "$objects"
printf '[INFO] Private object content and business/RPO/RTO verification remain separate.\n'
