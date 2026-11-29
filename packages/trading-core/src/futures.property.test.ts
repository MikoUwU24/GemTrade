import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema, type OrderSide } from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { derivativesPolicy } from "./derivatives-policy.js";
import type { FuturesContract, FuturesPositionState } from "./futures.js";
import { isBalanced } from "./ledger.js";
import { buildRuleSet } from "./rule-set.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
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
const FEE_PER_CONTRACT_VND = 20_000;
const TAX_BPS = 5;
const MARGIN_BPS = 1_700;
const TAX_NUMERATOR_BPS = TAX_BPS * MARGIN_BPS;
const TAX_DENOMINATOR = 100_000_000;

type Fill = { readonly side: OrderSide; readonly quantity: number; readonly price: number };

function applySequence(fills: readonly Fill[]) {
  let position: FuturesPositionState = { netQuantity: 0, avgPrice: 0, lastSettlePrice: null };
  let realized = 0;
  let cash = 0;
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
    realized += outcome.realizedPnl;
    cash += outcome.postings
      .filter((posting) => posting.accountId === USER && posting.bucket === "fut.cash")
      .reduce((sum, posting) => sum + posting.amount, 0);
    position = outcome.next;
  }
  return { position, realized, cash };
}

/**
 * Builds a sequence that never adds to an open position (each step opens from flat, reduces,
 * or flips) and ends flat. Without adds the average price is never rounded, so realized P&L
 * must equal the raw cash flow of the trades exactly.
 */
function nonAddingSequence(steps: readonly { readonly quantity: number; readonly price: number; readonly openLong: boolean }[], closePrice: number): Fill[] {
  const fills: Fill[] = [];
  let net = 0;
  for (const step of steps) {
    const openSide: OrderSide = step.openLong ? "buy" : "sell";
    const side: OrderSide = net === 0 ? openSide : net > 0 ? "sell" : "buy";
    fills.push({ side, quantity: step.quantity, price: step.price });
    net += side === "buy" ? step.quantity : -step.quantity;
  }
  if (net !== 0) fills.push({ side: net > 0 ? "sell" : "buy", quantity: Math.abs(net), price: closePrice });
  return fills;
}

function cashFlowVnd(fills: readonly Fill[]): number {
  return fills.reduce(
    (sum, fill) => sum + (fill.side === "sell" ? 1 : -1) * fill.quantity * fill.price * CONTRACT.vndPerPriceUnit,
    0,
  );
}

function expectedCosts(fills: readonly Fill[]): number {
  return fills.reduce((sum, fill) => {
    const notional = fill.quantity * fill.price * CONTRACT.vndPerPriceUnit;
    return sum + fill.quantity * FEE_PER_CONTRACT_VND + Math.ceil((notional * TAX_NUMERATOR_BPS) / TAX_DENOMINATOR);
  }, 0);
}

const priceArb = fc.integer({ min: MIN_PRICE, max: MAX_PRICE });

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
  expect(feeSum + taxSum).toBe(expectedCosts(fills));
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

describe("futures realized P&L identity (independent of the policy's own cash formula)", () => {
  it("a flat-ending sequence without adds realizes exactly its trade cash flow, net of fees and taxes", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ quantity: fc.integer({ min: 1, max: MAX_FILL_QTY }), price: priceArb, openLong: fc.boolean() }),
          { minLength: 1, maxLength: MAX_SEQ_LEN },
        ),
        priceArb,
        (steps, closePrice) => {
          const fills = nonAddingSequence(steps, closePrice);
          const { position, realized, cash } = applySequence(fills);
          expect(position.netQuantity).toBe(0);
          expect(realized).toBe(cashFlowVnd(fills));
          expect(cash).toBe(cashFlowVnd(fills) - expectedCosts(fills));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
