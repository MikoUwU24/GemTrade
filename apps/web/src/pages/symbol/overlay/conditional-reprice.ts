import type { ChartOverlay, ConditionalReplaceBody } from "@gemtrade/contracts";

import { ApiError } from "../../../api/client";

export function conditionalReplaceBody(
  overlay: Pick<ChartOverlay, "conditionalOrders"> | undefined,
  id: string,
  price: number,
): ConditionalReplaceBody {
  const order = overlay?.conditionalOrders.find((candidate) => candidate.id === id);
  if (!order) throw new ApiError({ status: 409, code: "CONDITIONAL_NOT_ACTIVE" });
  return order.limitPrice === null ? { triggerPrice: price } :
    { triggerPrice: price, limitPrice: price + order.limitPrice - order.triggerPrice };
}
