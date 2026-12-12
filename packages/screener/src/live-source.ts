import { type RawBuilder, sql } from "kysely";

/**
 * Live snapshot source subquery (aliasable as `live`) per BR-81.
 * Joins `gold.screener_snapshot` with `public.instruments` (for `price_scale`)
 * and `public.latest_prices`, switching to intraday price when a newer VN date exists.
 */
export function liveSnapshotSource(): RawBuilder<unknown> {
  return sql`(
    SELECT
      s.*,
      CASE
        WHEN lp.ts IS NOT NULL AND (lp.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date > s.price_date
          THEN lp.close::numeric / power(10::numeric, i.price_scale)
        ELSE s.price
      END AS price_used,
      CASE
        WHEN lp.ts IS NOT NULL AND (lp.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date > s.price_date
          THEN 'live'
        ELSE 'eod'
      END AS price_source
    FROM gold.screener_snapshot s
    INNER JOIN public.instruments i ON i.symbol = s.symbol
    LEFT JOIN public.latest_prices lp ON lp.symbol = s.symbol
    WHERE s.kind IN ('stock', 'etf')
      AND i.market = 'vn'
  )`;
}
