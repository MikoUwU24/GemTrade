import {
  type AccountDetail,
  type InstrumentKind,
  type InstrumentStatus,
  INTERNATIONAL_MARKET_IDS,
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  MARKET_TIME_ZONE,
  type MarketStatusValue,
  internationalMarketSchema,
  type Position,
  type WalletBalance,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { assertSafeInt, marginSnapshot, tradingDateOf } from "@gemtrade/trading-core";
import {
  listPendingLots,
  loadLastTradingDate,
  loadRuleSet,
  type LockedAccount,
  readFuturesAccountState,
  readWallets,
} from "@gemtrade/trading-store";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { readMarketStatus } from "../market/freshness.js";
import { computeInternationalNavUsdCents, positionValueMinor } from "./international-account.js";
import { listOpenFuturesSymbols, readFuturesMarks } from "./marks.js";

async function loadLatestClose(
  db: Kysely<DB>,
  input: { readonly symbol: string; readonly tradingDate: string; readonly preferLatestPrices: boolean },
): Promise<number | null> {
  if (input.preferLatestPrices) {
    const latest = await db
      .selectFrom("latest_prices")
      .select("close")
      .where("symbol", "=", input.symbol)
      .executeTakeFirst();
    if (latest !== undefined && latest.close > 0) return latest.close;
  }
  const row = await db
    .selectFrom("ohlcv_1d")
    .select("close")
    .where("symbol", "=", input.symbol)
    .where("date", "<=", input.tradingDate)
    .orderBy("date", "desc")
    .executeTakeFirst();
  return row?.close ?? null;
}

async function loadEquityPositions(
  deps: { readonly db: Kysely<DB>; readonly tradingDate: string; readonly preferLatestPrices: boolean },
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
        loadLatestClose(deps.db, {
          symbol: pos.symbol,
          tradingDate: deps.tradingDate,
          preferLatestPrices: deps.preferLatestPrices,
        }),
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
    loadEquityPositions({ ...deps, preferLatestPrices: false }, account.id),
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

/** An international competition account is one wallet in its season's currency (BR-199). */
async function loadSeasonMarket(db: Kysely<DB>, seasonId: string): Promise<InternationalMarket> {
  const season = await db.selectFrom("seasons").select("market").where("id", "=", seasonId).executeTakeFirstOrThrow();
  return internationalMarketSchema.parse(season.market);
}

function seasonValuation(
  market: InternationalMarket,
  input: { readonly wallets: readonly WalletBalance[]; readonly positions: readonly Position[] },
) {
  const { currency } = INTERNATIONAL_MARKETS[market];
  const wallets = input.wallets.filter((wallet) => wallet.currency === currency);
  const cash = wallets.reduce((total, wallet) => total + wallet.available + wallet.held, 0);
  const navMinor = input.positions.reduce(
    (total, position) =>
      total +
      positionValueMinor({
        symbol: position.symbol,
        qty: position.available + position.held + position.pending,
        close: position.lastClose,
        avgCost: position.avgCost,
      }),
    cash,
  );
  return { wallets, season: { market, currency, navMinor: assertSafeInt(navMinor, "seasonNavMinor") } };
}

async function loadInternationalDetail(
  deps: {
    readonly db: Kysely<DB>;
    readonly redis: Redis;
    readonly now: Date;
    readonly log: Pick<FastifyBaseLogger, "warn">;
  },
  account: LockedAccount,
): Promise<AccountDetail> {
  const tradingDate = tradingDateOf(deps.now, MARKET_TIME_ZONE.us);
  const [wallets, positions, marketStatuses] = await Promise.all([
    readWallets(deps.db, account.id),
    loadEquityPositions({ db: deps.db, tradingDate, preferLatestPrices: true }, account.id),
    readAllMarketStatuses(deps),
  ]);
  const valuation =
    account.seasonId === null
      ? {
          wallets,
          navUsdCents: await computeInternationalNavUsdCents(
            { db: deps.db, log: deps.log },
            { accountId: account.id, wallets, positions },
          ),
        }
      : { navUsdCents: null, ...seasonValuation(await loadSeasonMarket(deps.db, account.seasonId), { wallets, positions }) };
  return {
    kind: "international",
    id: account.id,
    status: account.status,
    periodNo: account.periodNo,
    initialCash: account.initialCash,
    ...valuation,
    positions,
    marketStatus: marketStatuses.us,
    marketStatuses,
  };
}

async function readAllMarketStatuses(deps: Parameters<typeof readMarketStatus>[0] & { readonly now: Date }) {
  const statuses = await Promise.all(
    INTERNATIONAL_MARKET_IDS.map(async (market) => [market, await readMarketStatus(deps, { market, now: deps.now })] as const),
  );
  return Object.fromEntries(statuses) as Record<InternationalMarket, MarketStatusValue>;
}

async function loadDerivativesDetail(
  deps: { readonly db: Kysely<DB>; readonly redis: Redis; readonly tradingDate: string },
  account: LockedAccount,
): Promise<AccountDetail> {
  const symbols = await listOpenFuturesSymbols(deps.db, account.id);
  const marks = await readFuturesMarks(deps, { symbols, tradingDate: deps.tradingDate });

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
  deps: {
    readonly db: Kysely<DB>;
    readonly redis: Redis;
    readonly marketClock: () => Date;
    readonly log: Pick<FastifyBaseLogger, "warn">;
  },
  account: LockedAccount,
): Promise<AccountDetail> {
  const now = deps.marketClock();
  if (account.kind === "international") {
    return loadInternationalDetail({ db: deps.db, redis: deps.redis, now, log: deps.log }, account);
  }
  const tradingDate = tradingDateOf(now);
  if (account.kind === "derivatives") {
    return loadDerivativesDetail({ db: deps.db, redis: deps.redis, tradingDate }, account);
  }
  return loadBaseDetail({ db: deps.db, tradingDate }, account);
}
