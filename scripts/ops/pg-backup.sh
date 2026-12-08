#!/usr/bin/env bash
set -euo pipefail
umask 077

CONTAINER="${1:-gemtrade-postgres-1}"
DB_NAME="${2:-gemtrade}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
PG_USER="${PG_USER:-gemtrade}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KEY_TABLES=("instruments" "ohlcv_1d" "users" "paper_accounts" "orders" "seasons")

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y-%m-%d_%H%M%S)"
DUMP_FILE="${BACKUP_DIR%/}/${DB_NAME}_${TIMESTAMP}.dump"
COUNTS_FILE="${DUMP_FILE}.counts"
TMP_DUMP_FILE="${DUMP_FILE}.tmp"
TMP_COUNTS_FILE="${COUNTS_FILE}.tmp"
SNAPSHOT_WORK_DIR="$(mktemp -d)"
IN_FIFO="${SNAPSHOT_WORK_DIR}/psql.in"
OUT_FIFO="${SNAPSHOT_WORK_DIR}/psql.out"
PSQL_PID=""

cleanup() {
  if [[ -n "$PSQL_PID" ]] && kill -0 "$PSQL_PID" 2>/dev/null; then
    kill "$PSQL_PID" 2>/dev/null || true
    wait "$PSQL_PID" 2>/dev/null || true
  fi
  exec 3>&- 2>/dev/null || true
  exec 4<&- 2>/dev/null || true
  rm -rf "$SNAPSHOT_WORK_DIR"
  rm -f "$TMP_DUMP_FILE" "$TMP_COUNTS_FILE"
}
trap cleanup EXIT INT TERM

mkfifo "$IN_FIFO" "$OUT_FIFO"
exec 3<>"$IN_FIFO"
exec 4<>"$OUT_FIFO"

echo "pg-backup: opening consistent snapshot on ${DB_NAME} (${CONTAINER})..."
docker exec -i "$CONTAINER" psql -U "$PG_USER" -d "$DB_NAME" -X -q -t -A -v ON_ERROR_STOP=1 \
  < "$IN_FIFO" > "$OUT_FIFO" &
PSQL_PID=$!

printf 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;\n' >&3
printf 'SELECT pg_export_snapshot();\n' >&3

if ! IFS= read -r -t 15 SNAPSHOT_ID <&4 || [[ ! "$SNAPSHOT_ID" =~ ^[0-9A-Fa-f-]+$ ]]; then
  echo "error: failed to export PostgreSQL snapshot (got: '${SNAPSHOT_ID:-}')" >&2
  exit 1
fi

: > "$TMP_COUNTS_FILE"
for table in "${KEY_TABLES[@]}"; do
  printf "SELECT '%s=' || COUNT(*) FROM public.\"%s\";\n" "$table" "$table" >&3
  if ! IFS= read -r -t 30 count_line <&4 || [[ ! "$count_line" =~ ^${table}=[0-9]+$ ]]; then
    echo "error: failed to read snapshot row count for ${table} (got: '${count_line:-}')" >&2
    exit 1
  fi
  printf '%s\n' "$count_line" >> "$TMP_COUNTS_FILE"
done

echo "pg-backup: dumping ${DB_NAME} from ${CONTAINER} at snapshot ${SNAPSHOT_ID}..."
docker exec "$CONTAINER" pg_dump -U "$PG_USER" --snapshot="$SNAPSHOT_ID" -Fc "$DB_NAME" > "$TMP_DUMP_FILE"

printf 'COMMIT;\n\\q\n' >&3
wait "$PSQL_PID"
PSQL_PID=""

if [[ ! -s "$TMP_DUMP_FILE" ]]; then
  echo "error: pg_dump produced an empty file" >&2
  exit 1
fi

if [[ ! -s "$TMP_COUNTS_FILE" ]]; then
  echo "error: snapshot row counts file is empty" >&2
  exit 1
fi

mv "$TMP_DUMP_FILE" "$DUMP_FILE"
mv "$TMP_COUNTS_FILE" "$COUNTS_FILE"
echo "pg-backup: wrote ${DUMP_FILE} and ${COUNTS_FILE}"

node "$SCRIPT_DIR/backup-retention.mjs" "$BACKUP_DIR" --prefix "$DB_NAME"
