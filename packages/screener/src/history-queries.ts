import type { ScreenQuery } from "@gemtrade/contracts";
import { type QueryExecutorProvider, sql } from "kysely";
import { compileConditions } from "./compile.js";
import { withSnapshotErrorHandling } from "./errors.js";
import { historySnapshotSource } from "./history-source.js";

const HISTORY_TABLE = "gold.screener_snapshot_history";

export async function runScreenOnHistory(
  db: QueryExecutorProvider,
  query: Pick<ScreenQuery, "conditions">,
  asOf: string,
): Promise<string[]> {
  const whereClause = compileConditions(query.conditions);
  const result = await withSnapshotErrorHandling(
    async () =>
      sql<{ readonly symbol: string }>`
        SELECT live.symbol
        FROM ${historySnapshotSource(asOf)} AS live
        WHERE ${whereClause}
        ORDER BY live.symbol ASC
      `.execute(db),
    HISTORY_TABLE,
  );
  return result.rows.map((row) => row.symbol);
}

export async function listHistoryDates(
  db: QueryExecutorProvider,
  limit: number,
): Promise<string[]> {
  if (limit <= 0) return [];

  const result = await withSnapshotErrorHandling(
    async () =>
      sql<{ readonly as_of: string }>`
        SELECT to_char(as_of, 'YYYY-MM-DD') AS as_of
        FROM (
          SELECT DISTINCT as_of
          FROM gold.screener_snapshot_history
          WHERE as_of IS NOT NULL
          ORDER BY as_of DESC
          LIMIT ${limit}
        ) dates
        ORDER BY as_of DESC
      `.execute(db),
    HISTORY_TABLE,
  );
  return result.rows.map((row) => row.as_of);
}
