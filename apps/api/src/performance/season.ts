import {
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  internationalMarketSchema,
  type PerformanceSeason,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { assertSafeInt, type BenchmarkPoint, type NavPoint } from "@gemtrade/trading-core";
import { readWallets } from "@gemtrade/trading-store";
import { type Kysely, sql } from "kysely";

import { positionValueMinor } from "../trading/international-account.js";
import { dailyPnlMinor, loadPositionRows } from "./international.js";

/** Market of the season when `accountId` is the user's international competition account (BR-199). */
export async function findSeasonMarket(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly accountId: string | undefined },
): Promise<InternationalMarket | null> {
  if (input.accountId === undefined) return null;
  const row = await db
    .selectFrom("paper_accounts")
    .innerJoin("seasons", "seasons.id", "paper_accounts.season_id")
    .select("seasons.market")
    .where("paper_accounts.id", "=", input.accountId)
    .where("paper_accounts.user_id", "=", input.userId)
    .where("paper_accounts.kind", "=", "international")
    .executeTakeFirst();
  return row === undefined ? null : internationalMarketSchema.parse(row.market);
}

/** Closes of the market's own index; a season NAV row carries its session date, so dates match as they are. */
export async function fetchSeasonBenchmark(
  db: Kysely<DB>,
  input: { readonly market: InternationalMarket; readonly from: string; readonly to: string },
): Promise<readonly BenchmarkPoint[]> {
  const { rows } = await sql<{ date: string; close: number }>`
    SELECT to_char(date, 'YYYY-MM-DD') AS date, close::double precision AS close
    FROM public.ohlcv_1d
    WHERE symbol = ${INTERNATIONAL_MARKETS[input.market].benchmarkSymbol}
      AND date BETWEEN ${input.from}::date AND ${input.to}::date
    ORDER BY date ASC
  `.execute(db);
  return rows;
}

export async function buildSeasonExtras(
  db: Kysely<DB>,
  input: { readonly market: InternationalMarket; readonly accountId: string; readonly points: readonly NavPoint[] },
): Promise<PerformanceSeason> {
  const { market, accountId, points } = input;
  const { currency, benchmarkSymbol } = INTERNATIONAL_MARKETS[market];
  const [wallets, positions] = await Promise.all([readWallets(db, accountId), loadPositionRows(db, accountId)]);
  const wallet = wallets.find((candidate) => candidate.currency === currency);
  const positionsMinor = positions.reduce(
    (total, position) =>
      total +
      positionValueMinor({ symbol: position.symbol, qty: position.qty, close: position.close, avgCost: position.avg_cost }),
    0,
  );
  const latestNav = points.at(-1)?.nav;
  return {
    market,
    currency,
    benchmarkSymbol,
    navMinor: latestNav === undefined ? null : Math.round(latestNav),
    dailyPnlMinor: dailyPnlMinor(points),
    cashMinor: (wallet?.available ?? 0) + (wallet?.held ?? 0),
    positionsMinor: assertSafeInt(positionsMinor, "seasonPositionsMinor"),
  };
}
