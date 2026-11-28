import type { FeeRuleParams } from "@gemtrade/contracts";

import { assertSafeInt, ceilBps } from "./money.js";

export function tradeFee(value: number, fees: FeeRuleParams): number {
  return ceilBps(value, fees.tradeFeeBps);
}

export function sellTax(value: number, fees: FeeRuleParams): number {
  return ceilBps(value, fees.sellTaxBps);
}

export function estimateBuyHold(input: {
  readonly quantity: number;
  readonly price: number;
  readonly lotSize: number;
  readonly fees: FeeRuleParams;
}): number {
  const { quantity, price, lotSize, fees } = input;
  const principal = assertSafeInt(quantity * price, "buyHoldPrincipal");
  const lots = quantity / lotSize;
  const feePerLot = tradeFee(lotSize * price, fees);
  return assertSafeInt(principal + lots * feePerLot, "buyHoldTotal");
}
