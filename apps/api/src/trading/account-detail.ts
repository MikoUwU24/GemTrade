import type { AccountDetail, InstrumentKind, InstrumentStatus, Position } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { marginSnapshot, tradingDateOf } from "@gemtrade/trading-core";
import {
  listPendingLots,
  loadLastTradingDate,
  loadRuleSet,
  type LockedAccount,
  readFuturesAccountState,
} from "@gemtrade/trading-store";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { readMarkPrices } from "./marks.js";

async function loadLatestClose(
  db: Kysely<DB>,
  symbol: string,
  tradingDate: string,
): Promise<number | null> {
  const row = await db
    .selectFrom("ohlcv_1d")
    .select("close")
    .where("symbol", "=", symbol)
    .where("date", "<=", tradingDate)
    .orderBy("date", "desc")
    .executeTakeFirst();
  return row?.close ?? null;
}

async function loadBasePositions(
  deps: { readonly db: Kysely<DB>; readonly tradingDate: string },
  accountId: string,
): Promise<Position[]> {
  const [positionRows, pendingLots] = await Promise.all([
    deps.db
      .selectFrom("positions")
      .innerJoin("instruments", "instruments.symbol", "positions.symbol")
      .select([
        "positions.symbol",
        "positions.qty_available",
        "positions.qty_held",
        "positions.qty_pending",
        "positions.avg_cost",
        "instruments.kind",
        "instruments.status",
      ])
      .where("positions.account_id", "=", accountId)
      .orderBy("positions.symbol", "asc")
      .execute(),
    listPendingLots(deps.db, accountId),
  ]);

  const nonZero = positionRows.filter((pos) => pos.qty_available + pos.qty_held + pos.qty_pending > 0);
  return Promise.all(
    nonZero.map(async (pos) => {
      const [lastClose, lastTradingDate] = await Promise.all([
        loadLatestClose(deps.db, pos.symbol, deps.tradingDate),
        loadLastTradingDate(deps.db, pos.symbol),
      ]);
      return {
        symbol: pos.symbol,
        kind: pos.kind as InstrumentKind,
        instrumentStatus: pos.status as InstrumentStatus,
        available: pos.qty_available,
        held: pos.qty_held,
        pending: pos.qty_pending,
        pendingLots: pendingLots
          .filter((lot) => lot.symbol === pos.symbol)
          .map((lot) => ({ quantity: lot.quantity, availableOn: lot.availableOn })),
        avgCost: pos.avg_cost,
        lastClose,
        lastTradingDate,
      };
    }),
  );
}

async function loadBaseDetail(
  deps: { readonly db: Kysely<DB>; readonly tradingDate: string },
  account: LockedAccount,
): Promise<AccountDetail> {
  const [cash, positions] = await Promise.all([
    deps.db
      .selectFrom("cash_balances")
      .select(["available", "held"])
      .where("account_id", "=", account.id)
      .executeTakeFirst(),
    loadBasePositions(deps, account.id),
  ]);

  return {
    kind: "base",
    id: account.id,
    status: account.status,
    periodNo: account.periodNo,
    initialCash: account.initialCash,
    cash: { available: cash?.available ?? 0, held: cash?.held ?? 0 },
    positions,
  };
}

async function fillFallbackMarks(
  db: Kysely<DB>,
  marks: Map<string, number>,
  input: { readonly symbols: readonly string[]; readonly tradingDate: string },
): Promise<void> {
  const missing = input.symbols.filter((sym) => !marks.has(sym));
  if (missing.length === 0) return;
  const rows = await db
    .selectFrom("reference_prices")
    .select(["symbol", "ref"])
    .where("symbol", "in", missing)
    .where("trading_date", "=", input.tradingDate)
    .execute();
  for (const row of rows) {
    if (row.ref > 0) marks.set(row.symbol, row.ref);
  }
}

async function loadDerivativesDetail(
  deps: { readonly db: Kysely<DB>; readonly redis: Redis; readonly tradingDate: string },
  account: LockedAccount,
): Promise<AccountDetail> {
  const rawState = await readFuturesAccountState(deps.db, {
    accountId: account.id,
    marks: new Map(),
  });
  const symbols = rawState.positions.map((pos) => pos.symbol);
  const marks = await readMarkPrices(deps.redis, symbols);
  await fillFallbackMarks(deps.db, marks, { symbols, tradingDate: deps.tradingDate });

  const [state, ruleSet] = await Promise.all([
    readFuturesAccountState(deps.db, { accountId: account.id, marks }),
    loadRuleSet(deps.db, deps.tradingDate),
  ]);
  const margin = marginSnapshot({ account: state, rules: ruleSet.futures });

  const positions = state.positions.map((pos) => {
    const refPrice = pos.lastSettlePrice ?? pos.avgPrice;
    const unrealizedPnl =
      pos.markPrice === null ? 0 : (pos.markPrice - refPrice) * pos.netQuantity * pos.vndPerPriceUnit;
    return {
      symbol: pos.symbol,
      netQuantity: pos.netQuantity,
      avgPrice: pos.avgPrice,
      lastSettlePrice: pos.lastSettlePrice,
      markPrice: pos.markPrice,
      unrealizedPnl,
    };
  });

  return {
    kind: "derivatives",
    id: account.id,
    status: account.status,
    periodNo: account.periodNo,
    initialCash: account.initialCash,
    cash: { balance: state.cash },
    margin,
    positions,
  };
}

export async function loadAccountDetail(
  deps: { readonly db: Kysely<DB>; readonly redis: Redis; readonly marketClock: () => Date },
  account: LockedAccount,
): Promise<AccountDetail> {
  const tradingDate = tradingDateOf(deps.marketClock());
  if (account.kind === "derivatives") {
    return loadDerivativesDetail({ db: deps.db, redis: deps.redis, tradingDate }, account);
  }
  return loadBaseDetail({ db: deps.db, tradingDate }, account);
}
