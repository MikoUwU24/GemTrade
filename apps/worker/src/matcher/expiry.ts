import {
  closeOrder,
  listOpenOrderIdsBefore,
  listOpenOrderIdsByMarket,
  lockAccount,
  lockOrder,
} from "@gemtrade/trading-store";

import { publishOrderChanged } from "../publish.js";
import type { MatcherDeps } from "./apply-bar-fill.js";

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

export async function expireStaleOrders(deps: MatcherDeps, today: string): Promise<number> {
  const ids = await listOpenOrderIdsBefore(deps.db, today);
  let count = 0;
  for (const orderId of ids) {
    if (await expireOrder(deps, orderId)) {
      count += 1;
    }
  }
  return count;
}
