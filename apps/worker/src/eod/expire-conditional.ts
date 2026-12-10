import type { InternalJobResult } from "@gemtrade/contracts";
import { cancelOrphanedChildren, expireConditionalOrders } from "@gemtrade/trading-store";

import type { MatcherDeps } from "../matcher/matcher-deps.js";

/**
 * BR-137 / R3: expires conditionals past their 30th session and cancels attached exits whose parent
 * buy ended unfilled. Each step is one UPDATE guarded by status='active', so a rerun or a crash
 * between the two steps leaves every row either untouched or final.
 */
export async function runExpireConditionalOrders(deps: MatcherDeps, tradingDate: string): Promise<InternalJobResult> {
  const now = deps.now();
  const expired = await expireConditionalOrders(deps.db, { tradingDate, now });
  const orphansCancelled = await cancelOrphanedChildren(deps.db, { now });
  return {
    job: "expire-conditional-orders",
    tradingDate,
    status: "success",
    rows: expired + orphansCancelled,
    detail: { expired, orphansCancelled },
  };
}
