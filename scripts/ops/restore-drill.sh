#!/usr/bin/env bash
set -euo pipefail

# Positional arg 1 is accepted for backward compatibility with pg-backup.sh invocations;
# row counts are verified against the dump's MVCC snapshot sidecar rather than the live DB.
_UNUSED_SOURCE_CONTAINER="${1:-gemtrade-postgres-1}"
DB_NAME="${2:-gemtrade}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
PG_USER="${PG_USER:-gemtrade}"

DRILL_CONTAINER="gemtrade-restore-drill"
DRILL_IMAGE="timescale/timescaledb:2.17.2-pg16"
KEY_TABLES=("instruments" "ohlcv_1d" "users" "paper_accounts" "orders" "seasons")

cleanup() {
  docker rm -f "$DRILL_CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

if [[ ! -d "$BACKUP_DIR" ]]; then
  echo "error: backup directory not found: $BACKUP_DIR" >&2
  exit 1
fi

shopt -s nullglob
CANDIDATES=(
  "${BACKUP_DIR%/}/${DB_NAME}_"[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9].dump
)
shopt -u nullglob

if [[ ${#CANDIDATES[@]} -eq 0 ]]; then
  echo "error: no ${DB_NAME}_YYYY-MM-DD_HHMMSS.dump files found in $BACKUP_DIR" >&2
  exit 1
fi

LATEST_DUMP="$(ls -1t "${CANDIDATES[@]}" | head -n 1)"
COUNTS_FILE="${LATEST_DUMP}.counts"

if [[ ! -s "$COUNTS_FILE" ]]; then
  echo "error: snapshot row counts sidecar not found or empty: $COUNTS_FILE" >&2
  exit 1
fi

echo "restore-drill: using dump ${LATEST_DUMP} (counts: ${COUNTS_FILE})"

# Ensure no leftover container from an earlier aborted run blocks startup.
cleanup

START_MS="$(node -e 'process.stdout.write(String(Date.now()))')"

docker run -d --name "$DRILL_CONTAINER" \
  -p 127.0.0.1:0:5432 \
  -e POSTGRES_USER="$PG_USER" \
  -e POSTGRES_PASSWORD=gemtrade \
  -e POSTGRES_DB="$DB_NAME" \
  "$DRILL_IMAGE" >/dev/null

ready=0
for _ in $(seq 1 45); do
  # Check TCP (-h 127.0.0.1) because docker-entrypoint runs initdb on a temporary
  # Unix-socket-only server before restarting Postgres with TCP enabled.
  if docker exec -e PGPASSWORD=gemtrade "$DRILL_CONTAINER" pg_isready -h 127.0.0.1 -U "$PG_USER" -d "$DB_NAME" >/dev/null 2>&1 \
    && docker exec -e PGPASSWORD=gemtrade "$DRILL_CONTAINER" psql -h 127.0.0.1 -U "$PG_USER" -d "$DB_NAME" -tAc "SELECT 1" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done

if [[ "$ready" -ne 1 ]]; then
  echo "error: $DRILL_CONTAINER did not become ready within 45s" >&2
  exit 1
fi

docker exec -e PGPASSWORD=gemtrade "$DRILL_CONTAINER" psql -h 127.0.0.1 -U "$PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 \
  -c "CREATE EXTENSION IF NOT EXISTS timescaledb;" >/dev/null
docker exec -e PGPASSWORD=gemtrade "$DRILL_CONTAINER" psql -h 127.0.0.1 -U "$PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 \
  -c "SELECT timescaledb_pre_restore();" >/dev/null

docker exec -i -e PGPASSWORD=gemtrade "$DRILL_CONTAINER" pg_restore -h 127.0.0.1 -U "$PG_USER" -d "$DB_NAME" --no-owner --no-acl < "$LATEST_DUMP"

docker exec -e PGPASSWORD=gemtrade "$DRILL_CONTAINER" psql -h 127.0.0.1 -U "$PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 \
  -c "SELECT timescaledb_post_restore();" >/dev/null

mismatch=0
printf "\n%-20s | %-12s | %-12s | %s\n" "TABLE" "SNAPSHOT" "RESTORED" "STATUS"
printf "%-20s-+-%-12s-+-%-12s-+-%s\n" "--------------------" "------------" "------------" "--------"
for table in "${KEY_TABLES[@]}"; do
  expected_line="$(grep -E "^${table}=" "$COUNTS_FILE" | head -n 1 || true)"
  snapshot_count="${expected_line#*=}"
  if [[ -z "$expected_line" || ! "$snapshot_count" =~ ^[0-9]+$ ]]; then
    echo "error: missing or invalid snapshot count for table '${table}' in ${COUNTS_FILE}" >&2
    exit 1
  fi
  dst_count="$(docker exec -e PGPASSWORD=gemtrade "$DRILL_CONTAINER" psql -h 127.0.0.1 -U "$PG_USER" -d "$DB_NAME" -tA -v ON_ERROR_STOP=1 -c "SELECT COUNT(*) FROM public.\"${table}\";")"
  if [[ "$snapshot_count" == "$dst_count" ]]; then
    status="MATCH"
  else
    status="MISMATCH"
    mismatch=1
  fi
  printf "%-20s | %-12s | %-12s | %s\n" "$table" "$snapshot_count" "$dst_count" "$status"
done

RTO_SECONDS="$(node -e "process.stdout.write(((Date.now() - ${START_MS}) / 1000).toFixed(2))")"
echo ""
echo "restore-drill: measured RTO = ${RTO_SECONDS}s"

if [[ "$mismatch" -ne 0 ]]; then
  echo "error: row count mismatch detected during restore drill" >&2
  exit 1
fi

echo "restore-drill: PASS"
