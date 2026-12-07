#!/usr/bin/env bash
set -euo pipefail

CONTAINER="${1:-gemtrade-postgres-1}"
DB_NAME="${2:-gemtrade}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
PG_USER="${PG_USER:-gemtrade}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y-%m-%d_%H%M%S)"
DUMP_FILE="${BACKUP_DIR%/}/${DB_NAME}_${TIMESTAMP}.dump"
TMP_DUMP_FILE="${DUMP_FILE}.tmp"

cleanup() {
  rm -f "$TMP_DUMP_FILE"
}
trap cleanup EXIT INT TERM

echo "pg-backup: dumping ${DB_NAME} from ${CONTAINER}..."
docker exec "$CONTAINER" pg_dump -U "$PG_USER" -Fc "$DB_NAME" > "$TMP_DUMP_FILE"

if [[ ! -s "$TMP_DUMP_FILE" ]]; then
  echo "error: pg_dump produced an empty file" >&2
  exit 1
fi

mv "$TMP_DUMP_FILE" "$DUMP_FILE"
echo "pg-backup: wrote ${DUMP_FILE}"

node "$SCRIPT_DIR/backup-retention.mjs" "$BACKUP_DIR" --prefix "$DB_NAME"
