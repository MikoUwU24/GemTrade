import { type InternationalMarket, type Market, MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { tradingDateOf } from "@gemtrade/trading-core";
import {
  closeOrder,
  listOpenOrderIds,
  listOpenOrderIdsBefore,
  listOpenMarketOrders,
  listOpenOrderIdsByMarket,
  loadMarketSessionWindow,
  lockAccount,
  lockOrder,
  type MarketSessionWindow,
} from "@gemtrade/trading-store";

import { publishOrderChanged } from "../publish.js";
import type { MatcherDeps } from "./matcher-deps.js";
import { isMarketSessionDegraded, isRealtimeUsSymbol } from "./us-freshness.js";

export const EXPIRY_GRACE_MS = 15_000;

export async function expireOrder(deps: MatcherDeps, orderId: string): Promise<boolean> {
  const head = await deps.db
    .selectFrom("orders")
    .select(["account_id", "status"])
    .where("id", "=", orderId)
    .executeTakeFirst();
  if (head === undefined || (head.status !== "open" && head.status !== "partially_filled")) {
    return false;
  }
  const now = deps.now();
  const outcome = await deps.db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, head.account_id);
    const order = await lockOrder(trx, orderId);
    if (order === undefined || (order.status !== "open" && order.status !== "partially_filled")) {
      return { expired: false, userId: null };
    }
    await closeOrder(trx, { order, status: "expired", now });
    return { expired: true, userId: account.userId };
  });

  if (outcome.expired) {
    await publishOrderChanged({
      redis: deps.redis,
      userId: outcome.userId,
      orderId,
      status: "expired",
      log: deps.log,
    });
  }
  return outcome.expired;
}

export async function expireOpenOrders(
  deps: MatcherDeps,
  input: { readonly market: string; readonly throughTradingDate: string; readonly type?: "ATO" },
): Promise<number> {
  const ids = await listOpenOrderIdsByMarket(deps.db, input);
  let count = 0;
  for (const orderId of ids) {
    if (await expireOrder(deps, orderId)) {
      count += 1;
    }
  }
  return count;
}

export async function expireStaleOrders(
  deps: MatcherDeps,
  today: string,
  market?: Market,
): Promise<number> {
  const ids = await listOpenOrderIdsBefore(deps.db, today, market);
  let count = 0;
  for (const orderId of ids) {
    if (await expireOrder(deps, orderId)) {
      count += 1;
    }
  }
  return count;
}

/** C1: a delayed symbol's last 15-minute bar is due by `closes_at + 30 min` at the latest. */
const US_DELAYED_EXPIRY_AFTER_CLOSE_MS = 1_800_000;

/**
 * Where the US close-expiry clock stands for a session:
 * - `before_close`: nothing expires yet.
 * - `deferred_degraded`: the session is degraded (BR-176); every pending US order is kept until its
 *   last bar arrives (back-fill) or the US date rolls over (`expireStaleOrders`).
 * - `realtime_only`: from `closes_at + grace`, orders on realtime symbols expire (R14).
 * - `all`: from `closes_at + 30 min + grace`, every remaining order of the session expires.
 */
type UsExpiryStage = "before_close" | "deferred_degraded" | "realtime_only" | "all";

export interface ExpireUsOrdersOptions {
  /** Absent means `us`. EU/JP symbols are all delayed, so they skip `realtime_only` in effect. */
  readonly market?: InternationalMarket;
  readonly now?: Date;
  readonly session?: MarketSessionWindow | null;
  readonly graceMs?: number;
}

export interface UsExpiryResult {
  readonly stage: UsExpiryStage;
  readonly expired: number;
}

async function usExpiryStage(
  deps: MatcherDeps,
  input: { readonly market: InternationalMarket; readonly now: Date; readonly session: MarketSessionWindow; readonly graceMs: number },
): Promise<UsExpiryStage> {
  const closeMs = input.session.closesAt.getTime() + input.graceMs;
  if (input.now.getTime() < closeMs) return "before_close";
  if (await isMarketSessionDegraded(deps, { market: input.market, session: input.session, now: input.now })) return "deferred_degraded";
  return input.now.getTime() >= closeMs + US_DELAYED_EXPIRY_AFTER_CLOSE_MS ? "all" : "realtime_only";
}

async function selectExpiringUsOrders(
  deps: MatcherDeps,
  input: { readonly market: InternationalMarket; readonly stage: UsExpiryStage; readonly usTradingDate: string },
): Promise<string[]> {
  const open = await listOpenMarketOrders(deps.db, { market: input.market, throughTradingDate: input.usTradingDate });
  if (input.stage === "all") return open.map((order) => order.id);
  if (input.market !== "us") return [];
  const realtimeBySymbol = new Map<string, boolean>();
  const expiring: string[] = [];
  for (const order of open) {
    let realtime = realtimeBySymbol.get(order.symbol);
    if (realtime === undefined) {
      realtime = await isRealtimeUsSymbol(deps, order.symbol);
      realtimeBySymbol.set(order.symbol, realtime);
    }
    if (realtime) expiring.push(order.id);
  }
  return expiring;
}

/**
 * Expires US orders of today's session (`trading_calendar` market `us`, early closes included) by the
 * stages of `UsExpiryStage`: realtime symbols at the close, delayed symbols once their last bar was
 * matched (see `expireUsOrdersAfterLastBar`) or 30 minutes after the close, nothing while degraded.
 */
export async function expireUsOrdersIfClosed(
  deps: MatcherDeps,
  options: ExpireUsOrdersOptions = {},
): Promise<UsExpiryResult> {
  const market = options.market ?? "us";
  const now = options.now ?? deps.now();
  const usTradingDate = tradingDateOf(now, MARKET_TIME_ZONE[market]);
  const session =
    options.session !== undefined
      ? options.session
      : await loadMarketSessionWindow(deps.db, { market, tradingDate: usTradingDate });
  if (session === null) return { stage: "before_close", expired: 0 };
  const stage = await usExpiryStage(deps, { market, now, session, graceMs: options.graceMs ?? 0 });
  if (stage === "before_close" || stage === "deferred_degraded") return { stage, expired: 0 };

  const ids = await selectExpiringUsOrders(deps, { market, stage, usTradingDate });
  const pinnedDeps: MatcherDeps = { ...deps, now: () => now };
  let expired = 0;
  for (const orderId of ids) {
    if (await expireOrder(pinnedDeps, orderId)) expired += 1;
  }
  if (expired > 0) {
    deps.log.info({ market, tradingDate: usTradingDate, closesAt: session.closesAt.toISOString(), stage, count: expired }, "expired international orders after the close");
  }
  return { stage, expired };
}

/**
 * C1 / BR-187: once the bar that ends at `closes_at` has been matched for a symbol, no eligible bar is
 * left, so the symbol's still-open orders of that session expire (whatever the market status).
 */
export async function expireUsOrdersAfterLastBar(
  deps: MatcherDeps,
  input: {
    readonly symbol: string;
    readonly tradingDate: string;
    readonly barEnd: Date;
    /** The session of `tradingDate` when the caller already loaded it. */
    readonly session?: MarketSessionWindow | null;
    /** Absent means `us`. */
    readonly market?: InternationalMarket;
  },
): Promise<number> {
  const session =
    input.session === undefined
      ? await loadMarketSessionWindow(deps.db, { market: input.market ?? "us", tradingDate: input.tradingDate })
      : input.session;
  if (session === null || input.barEnd.getTime() < session.closesAt.getTime()) return 0;
  let expired = 0;
  for (const orderId of await listOpenOrderIds(deps.db, { symbol: input.symbol, tradingDate: input.tradingDate })) {
    if (await expireOrder(deps, orderId)) expired += 1;
  }
  if (expired > 0) {
    deps.log.info({ symbol: input.symbol, tradingDate: input.tradingDate, count: expired }, "expired international orders after the session's last bar");
  }
  return expired;
}
