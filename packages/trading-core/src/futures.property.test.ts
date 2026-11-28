import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { marketRulesSeedSchema, type OrderSide } from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { derivativesPolicy } from "./derivatives-policy.js";
import type { FuturesContract, FuturesPositionState } from "./futures.js";
import { isBalanced } from "./ledger.js";
import { buildRuleSet } from "./rule-set.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = resolve(HERE, "../../contracts/market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const vn30fRules = buildRuleSet(seed, "2030-01-07").futures;

const USER = "11111111-1111-4111-8111-111111111111";
const CONTRACT: FuturesContract = {
  symbol: "41I1GC000",
  vndPerPriceUnit: 10_000,
  lastTradingDate: "2030-01-17",
};
const MAX_FILL_QTY = 20;
const MIN_PRICE = 12_090;
const MAX_PRICE = 13_910;
const MAX_SEQ_LEN = 12;
const NUM_RUNS = 200;

function runFillSequence(
  fills: readonly { readonly side: OrderSide; readonly quantity: number; readonly price: number }[],
): void {
  let position: FuturesPositionState = { netQuantity: 0, avgPrice: 0, lastSettlePrice: null };
  let posSum = 0;
  let cashSum = 0;
  let realizedSum = 0;
  let feeSum = 0;
  let taxSum = 0;

  for (const fill of fills) {
    const outcome = derivativesPolicy.fillPostings({
      accountId: USER,
      symbol: CONTRACT.symbol,
      side: fill.side,
      fill: { quantity: fill.quantity, price: fill.price },
      position,
      contract: CONTRACT,
      rules: vn30fRules,
    });
    expect(isBalanced(outcome.postings)).toBe(true);
    for (const posting of outcome.postings) {
      if (posting.accountId === USER && posting.bucket === "fut.position") posSum += posting.amount;
      if (posting.accountId === USER && posting.bucket === "fut.cash") cashSum += posting.amount;
    }
    realizedSum += outcome.realizedPnl;
    feeSum += outcome.fee;
    taxSum += outcome.tax;
    position = outcome.next;
  }

  expect(posSum).toBe(position.netQuantity);
  expect(realizedSum).toBe(cashSum + feeSum + taxSum);
  if (position.netQuantity === 0) expect(position.avgPrice).toBe(0);
}

describe("futures property invariants", () => {
  it("random fill sequences preserve ledger balance, position sum, cash identity, and flat avg", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            side: fc.constantFrom<OrderSide>("buy", "sell"),
            quantity: fc.integer({ min: 1, max: MAX_FILL_QTY }),
            price: fc.integer({ min: MIN_PRICE, max: MAX_PRICE }),
          }),
          { minLength: 1, maxLength: MAX_SEQ_LEN },
        ),
        runFillSequence,
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
