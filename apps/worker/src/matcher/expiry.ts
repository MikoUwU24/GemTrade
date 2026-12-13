import { type Market, MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { tradingDateOf } from "@gemtrade/trading-core";
import {
  closeOrder,
  listOpenOrderIdsBefore,
  listOpenOrderIdsByMarket,
  listOpenUsOrderIds,
  loadMarketSessionWindow,
  lockAccount,
  lockOrder,
  type MarketSessionWindow,
} from "@gemtrade/trading-store";

import { publishOrderChanged } from "../publish.js";
import type { MatcherDeps } from "./matcher-deps.js";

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

export interface ExpireUsOrdersOptions {
  readonly now?: Date;
  readonly session?: MarketSessionWindow | null;
  readonly graceMs?: number;
}

/**
 * Expires every open US order for today (including orders whose symbol is `lost`) once the
 * injected clock reaches `trading_calendar.closes_at + graceMs` for `market = 'us'` (including early closes).
 */
export async function expireUsOrdersIfClosed(
  deps: MatcherDeps,
  options: ExpireUsOrdersOptions = {},
): Promise<number> {
  const now = options.now ?? deps.now();
  const usTradingDate = tradingDateOf(now, MARKET_TIME_ZONE.us);
  const session =
    options.session !== undefined
      ? options.session
      : await loadMarketSessionWindow(deps.db, { market: "us", tradingDate: usTradingDate });
  const graceMs = options.graceMs ?? 0;
  if (session === null || now.getTime() < session.closesAt.getTime() + graceMs) {
    return 0;
  }
  const ids = await listOpenUsOrderIds(deps.db, usTradingDate);
  const pinnedDeps: MatcherDeps = { ...deps, now: () => now };
  let count = 0;
  for (const orderId of ids) {
    if (await expireOrder(pinnedDeps, orderId)) {
      count += 1;
    }
  }
  if (count > 0) {
    deps.log.info({ usTradingDate, closesAt: session.closesAt.toISOString(), count }, "expired US orders at session close");
  }
  return count;
}
