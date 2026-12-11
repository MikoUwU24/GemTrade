import { futuresRuleParamsSchema } from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { type FuturesAccountState, marginSnapshot } from "./futures.js";
import { estimateLiquidationPrice } from "./liquidation.js";
import { assessMarginRisk } from "./risk.js";

const SYMBOL = "VN30F2503";
const TICK = 1;
const MARK = 13_000;
const VND_PER_PRICE_UNIT = 10_000;
const SAFE_CASH = 60_000_000;
const LOW_CASH = 10_000_000;
const TWO_CONTRACTS = 2;
const TEN_CONTRACTS = 10;
const MIN_RANDOM_CASH = 20_000_000;
const MAX_RANDOM_CASH = 500_000_000;
const rules = futuresRuleParamsSchema.parse({
  lotSize: 1, tickSizes: [{ minPrice: 0, tick: TICK }], bandBps: 700,
  initialMarginBps: 1_700, feePerContract: 20_000, taxBps: 5,
});

function account(netQuantity: number, cash: number): FuturesAccountState {
  return {
    cash,
    openOrders: [],
    positions: [{ symbol: SYMBOL, netQuantity, avgPrice: MARK, lastSettlePrice: MARK, markPrice: MARK, vndPerPriceUnit: VND_PER_PRICE_UNIT }],
  };
}

function riskAt(value: FuturesAccountState, price: number): string {
  const moved = { ...value, positions: value.positions.map((position) => ({ ...position, markPrice: price })) };
  return assessMarginRisk({ snapshot: marginSnapshot({ account: moved, rules }), rules });
}

function estimate(value: FuturesAccountState): number | null {
  return estimateLiquidationPrice({ account: value, rules, symbol: SYMBOL, tick: TICK });
}

describe("estimateLiquidationPrice", () => {
  it("long: liquidation below mark and one tick higher is safer", () => {
    const value = account(TWO_CONTRACTS, SAFE_CASH);
    const price = estimate(value);
    expect(price).not.toBeNull();
    expect(price!).toBeLessThan(MARK);
    expect(["liquidate", "insolvent"]).toContain(riskAt(value, price!));
    expect(["ok", "warn"]).toContain(riskAt(value, price! + TICK));
  });

  it("short: liquidation above mark and one tick lower is safer", () => {
    const value = account(-TWO_CONTRACTS, SAFE_CASH);
    const price = estimate(value);
    expect(price).not.toBeNull();
    expect(price!).toBeGreaterThan(MARK);
    expect(["liquidate", "insolvent"]).toContain(riskAt(value, price!));
    expect(["ok", "warn"]).toContain(riskAt(value, price! - TICK));
  });

  it("returns null without a position in the requested symbol", () => {
    expect(estimateLiquidationPrice({ account: { cash: SAFE_CASH, positions: [], openOrders: [] }, rules, symbol: SYMBOL, tick: TICK })).toBeNull();
  });

  it("returns null when already at liquidation", () => {
    expect(estimate(account(TWO_CONTRACTS, LOW_CASH))).toBeNull();
  });

  it("keeps the one-tick boundary for random long and short positions", () => {
    fc.assert(fc.property(
      fc.integer({ min: 1, max: TEN_CONTRACTS }), fc.boolean(),
      fc.integer({ min: MIN_RANDOM_CASH, max: MAX_RANDOM_CASH }),
      (quantity, long, cash) => {
        const value = account(long ? quantity : -quantity, cash);
        const price = estimate(value);
        if (price === null) return true;
        const safer = long ? price + TICK : price - TICK;
        return ["liquidate", "insolvent"].includes(riskAt(value, price)) && ["ok", "warn"].includes(riskAt(value, safer));
      },
    ));
  });
});
