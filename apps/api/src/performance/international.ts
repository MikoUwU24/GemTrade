import {
  INTERNATIONAL_BENCHMARK_NOTE,
  INTERNATIONAL_MARKETS,
  INTERNATIONAL_BENCHMARK_SYMBOL,
  type PerformanceInternational,
  type PerformanceQuery,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { assertSafeInt, type BenchmarkPoint, type FxRates, type NavPoint } from "@gemtrade/trading-core";
import { readWallets } from "@gemtrade/trading-store";
import type { FastifyBaseLogger } from "fastify";
import { type Kysely, sql } from "kysely";

import {
  loadLatestFxRateMap,
  positionMarket,
  positionValueUsdCents,
  walletValueUsdCents,
} from "../trading/international-account.js";

const MARKET_CASH = "cash";
const CURRENCY_USD = "USD";
const PREVIOUS_POINT_OFFSET = -2;

interface PositionValueRow {
  readonly symbol: string;
  readonly qty: number;
  readonly avg_cost: number;
  readonly close: number | null;
}

interface AllocationItem {
  readonly key: string;
  readonly valueUsdCents: number;
}

type AllocationLog = Pick<FastifyBaseLogger, "warn">;

/** True when the query targets the international account (kind filter or an owned account id). */
export async function isInternationalScope(
  db: Kysely<DB>,
  userId: string,
  query: PerformanceQuery,
): Promise<boolean> {
  if (query.accountId === undefined) return query.account === "international";
  const row = await db
    .selectFrom("paper_accounts")
    .select("kind")
    .where("id", "=", query.accountId)
    .where("user_id", "=", userId)
    .executeTakeFirst();
  return row?.kind === "international";
}

async function resolveAccountId(
  db: Kysely<DB>,
  userId: string,
  accountId: string | undefined,
): Promise<string | null> {
  if (accountId !== undefined) return accountId;
  const row = await db
    .selectFrom("paper_accounts")
    .select("id")
    .where("user_id", "=", userId)
    .where("kind", "=", "international")
    .where("purpose", "=", "personal")
    .where("status", "=", "active")
    .executeTakeFirst();
  return row?.id ?? null;
}

async function loadPositionRows(db: Kysely<DB>, accountId: string): Promise<PositionValueRow[]> {
  const { rows } = await sql<PositionValueRow>`
    SELECT p.symbol,
           (p.qty_available + p.qty_held + p.qty_pending)::int AS qty,
           p.avg_cost::double precision AS avg_cost,
           (SELECT d.close::double precision
              FROM public.ohlcv_1d d
             WHERE d.symbol = p.symbol
             ORDER BY d.date DESC
             LIMIT 1) AS close
    FROM public.positions p
    JOIN public.instruments i ON i.symbol = p.symbol
    WHERE p.account_id = ${accountId}::uuid
      AND i.market <> 'vn'
      AND (p.qty_available + p.qty_held + p.qty_pending) > 0
  `.execute(db);
  return rows;
}

function sortedItems(values: ReadonlyMap<string, number>): AllocationItem[] {
  return [...values.entries()]
    .filter(([, valueUsdCents]) => valueUsdCents > 0)
    .map(([key, valueUsdCents]) => ({ key, valueUsdCents }))
    .toSorted((left, right) => right.valueUsdCents - left.valueUsdCents);
}

async function loadAllocation(
  db: Kysely<DB>,
  accountId: string,
  log: AllocationLog,
): Promise<{ byMarket: AllocationItem[]; byCurrency: AllocationItem[] }> {
  const [wallets, positions] = await Promise.all([
    readWallets(db, accountId),
    loadPositionRows(db, accountId),
  ]);
  const hasForeign =
    wallets.some((w) => w.currency !== CURRENCY_USD && w.available + w.held > 0) ||
    positions.some((position) => positionMarket(position.symbol) !== "us");
  const rates = hasForeign ? await loadLatestFxRateMap(db) : new Map<keyof FxRates, string>();

  const byCurrency = new Map<string, number>();
  let cashUsdCents = 0;
  for (const wallet of wallets) {
    const cents = walletValueUsdCents(wallet, rates, { accountId, log });
    cashUsdCents += cents;
    byCurrency.set(wallet.currency, (byCurrency.get(wallet.currency) ?? 0) + cents);
  }

  const byMarket = new Map<string, number>();
  for (const position of positions) {
    const market = positionMarket(position.symbol);
    const value = positionValueUsdCents(
      { symbol: position.symbol, qty: position.qty, close: position.close, avgCost: position.avg_cost },
      { rates, accountId, log },
    );
    byMarket.set(market, assertSafeInt((byMarket.get(market) ?? 0) + value, "allocationPositionsUsdCents"));
    const currency = INTERNATIONAL_MARKETS[market].currency;
    byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + value);
  }
  byMarket.set(MARKET_CASH, cashUsdCents);

  return {
    byMarket: sortedItems(byMarket),
    byCurrency: sortedItems(byCurrency),
  };
}

/**
 * BR-198: a NAV row dated D is the 00:00 UTC snapshot priced on the latest US session before D.
 * Keeps one point per priced session (the first snapshot after it), folds the net flow of the
 * dropped calendar-day rows into the next kept point, and pairs each kept point with the S&P 500
 * close of that same session. Without any S&P bar the points are returned unfiltered.
 */
export function alignToUsSessions(
  points: readonly NavPoint[],
  bars: readonly BenchmarkPoint[],
): { readonly points: NavPoint[]; readonly benchmark: BenchmarkPoint[] } {
  if (bars.length === 0) return { points: [...points], benchmark: [] };
  const kept: NavPoint[] = [];
  const benchmark: BenchmarkPoint[] = [];
  let lastSession: string | null = null;
  let pendingFlow = 0;
  for (const point of points) {
    const bar = bars.findLast((candidate) => candidate.date < point.date);
    if (bar === undefined || bar.date === lastSession) {
      pendingFlow += point.netFlow;
      continue;
    }
    lastSession = bar.date;
    kept.push({ ...point, netFlow: point.netFlow + pendingFlow });
    benchmark.push({ date: point.date, close: bar.close });
    pendingFlow = 0;
  }
  return { points: kept, benchmark };
}

function dailyPnlUsdCents(points: readonly NavPoint[]): number | null {
  const last = points.at(-1);
  const previous = points.at(PREVIOUS_POINT_OFFSET);
  if (last === undefined || previous === undefined) return null;
  return Math.round(last.nav - previous.nav - last.netFlow);
}

export async function buildInternationalExtras(
  db: Kysely<DB>,
  input: {
    readonly userId: string;
    readonly accountId: string | undefined;
    readonly points: readonly NavPoint[];
    readonly latestNavUsdCents: number | null;
    readonly log: AllocationLog;
  },
): Promise<PerformanceInternational> {
  const accountId = await resolveAccountId(db, input.userId, input.accountId);
  const allocation =
    accountId === null
      ? { byMarket: [], byCurrency: [] }
      : await loadAllocation(db, accountId, input.log);
  return {
    benchmarkSymbol: INTERNATIONAL_BENCHMARK_SYMBOL,
    benchmarkNote: INTERNATIONAL_BENCHMARK_NOTE,
    navUsdCents: input.latestNavUsdCents,
    dailyPnlUsdCents: dailyPnlUsdCents(input.points),
    allocationByMarket: allocation.byMarket,
    allocationByCurrency: allocation.byCurrency,
  };
}
