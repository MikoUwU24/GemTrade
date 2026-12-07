import { type RawBuilder, sql } from "kysely";

/**
 * Historical snapshot source subquery (aliasable as `live`) per BR-84.
 * Mirrors `liveSnapshotSource()`'s column set using historical EOD prices
 * from `gold.screener_snapshot_history` for the requested `asOf` date.
 */
export function historySnapshotSource(asOf: string): RawBuilder<unknown> {
  return sql`(
    SELECT
      s.*,
      s.price AS price_used,
      'eod'::text AS price_source
    FROM gold.screener_snapshot_history s
    WHERE s.as_of = ${asOf}::date
      AND s.kind IN ('stock', 'etf')
  )`;
}
