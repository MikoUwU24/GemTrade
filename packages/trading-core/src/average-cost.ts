import { assertSafeInt } from "./money.js";

const HALF_DIVISOR = 2;

export function nextAverageCost(input: {
  readonly previousQuantity: number;
  readonly previousAverage: number;
  readonly quantity: number;
  readonly cost: number;
  readonly fee: number;
}): number {
  const totalQuantity = input.previousQuantity + input.quantity;
  if (totalQuantity <= 0) {
    return 0;
  }
  const totalCost = assertSafeInt(
    input.previousQuantity * input.previousAverage + input.cost + input.fee,
    "nextAverageCostTotal",
  );
  return Math.floor((totalCost + Math.floor(totalQuantity / HALF_DIVISOR)) / totalQuantity);
}
