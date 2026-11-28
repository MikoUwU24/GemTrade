import { listOpenOrderIdsOnInactiveInstruments } from "@gemtrade/trading-store";

import type { MatcherDeps } from "../matcher/apply-bar-fill.js";
import { expireOrder } from "../matcher/expiry.js";

export async function expireInactiveInstrumentOrders(deps: MatcherDeps): Promise<number> {
  const orderIds = await listOpenOrderIdsOnInactiveInstruments(deps.db);
  let expired = 0;
  for (const orderId of orderIds) {
    if (await expireOrder(deps, orderId)) {
      expired += 1;
    }
  }
  return expired;
}
