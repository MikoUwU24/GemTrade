import type { OrderSide, OrderType } from "@gemtrade/contracts";

export function orderRequestFingerprint(draft: {
  readonly symbol: string;
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly quantity: number;
  readonly limitPrice: number | null;
}): string {
  const priceToken = draft.limitPrice === null ? "-" : String(draft.limitPrice);
  return `${draft.symbol}|${draft.side}|${draft.type}|${String(draft.quantity)}|${priceToken}`;
}
