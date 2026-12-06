import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema, type OrderSide } from "@gemtrade/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  type FuturesAccountState,
  type FuturesExposure,
  marginSnapshot,
} from "./futures.js";
import { assessMarginRisk, type LiquidationStep, planLiquidation } from "./risk.js";
import { buildRuleSet } from "./rule-set.js";

const CONTRACTS_DIR = resolve(
  dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")),
  "..",
);
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const vn30fRules = buildRuleSet(seed, "2030-01-07").futures;

const SYMBOLS = ["41I1G1000", "41I1G2000", "41I1G3000"] as const;
const VPU = 10_000;
const BASE_PRICE = 13_000;
const MIN_MARK = 9_100; // -30% of 13_000
const MAX_MARK = 16_900; // +30% of 13_000
const MAX_ABS_NET = 20;
const MIN_CASH = -50_000_000;
const MAX_CASH = 800_000_000;
const NUM_RUNS = 200;

function applyStepsAtMark(
  account: FuturesAccountState,
  steps: readonly LiquidationStep[],
): FuturesAccountState {
  let cash = account.cash;
  const positions = account.positions.map((pos) => ({ ...pos }));
  for (const step of steps) {
    const pos = positions.find((p) => p.symbol === step.symbol);
    if (pos === undefined || pos.netQuantity === 0) continue;
    const expectedCloseSide: OrderSide = pos.netQuantity > 0 ? "sell" : "buy";
    if (step.side !== expectedCloseSide) continue;
    const closeQty = Math.min(Math.abs(pos.netQuantity), step.quantity);
    const mark = pos.markPrice ?? pos.lastSettlePrice ?? pos.avgPrice;
    const ref = pos.lastSettlePrice ?? pos.avgPrice;
    cash += (mark - ref) * closeQty * Math.sign(pos.netQuantity) * pos.vndPerPriceUnit;
    pos.netQuantity -= Math.sign(pos.netQuantity) * closeQty;
  }
  return { cash, positions, openOrders: [] };
}

const positionArb = (symbol: string): fc.Arbitrary<FuturesExposure> =>
  fc.record({
    symbol: fc.constant(symbol),
    netQuantity: fc.integer({ min: -MAX_ABS_NET, max: MAX_ABS_NET }),
    avgPrice: fc.constant(BASE_PRICE),
    lastSettlePrice: fc.constant(null),
    markPrice: fc.integer({ min: MIN_MARK, max: MAX_MARK }),
    vndPerPriceUnit: fc.constant(VPU),
  });

const scenarioArb = fc
  .integer({ min: 1, max: SYMBOLS.length })
  .chain((count) =>
    fc.record({
      cash: fc.integer({ min: MIN_CASH, max: MAX_CASH }),
      positions: fc.tuple(...SYMBOLS.slice(0, count).map(positionArb)),
    }),
  )
  .chain(({ cash, positions }) =>
    fc
      .tuple(
        ...positions.map((pos) =>
          fc.integer({ min: 0, max: Math.abs(pos.netQuantity) }).map((qty) => ({
            symbol: pos.symbol,
            side: (pos.netQuantity > 0 ? "sell" : "buy") as OrderSide,
            quantity: qty,
          })),
        ),
      )
      .map((rawPending) => ({
        account: { cash, positions, openOrders: [] } as FuturesAccountState,
        pendingLiquidations: rawPending.filter((step) => step.quantity > 0),
      })),
  );

describe("risk property invariants", () => {
  it("planLiquidation brings account to ok or flat and never exceeds remaining closeable quantity", () => {
    fc.assert(
      fc.property(scenarioArb, ({ account, pendingLiquidations }) => {
        const afterPending = applyStepsAtMark(account, pendingLiquidations);
        const beforeLevel = assessMarginRisk({
          snapshot: marginSnapshot({ account: afterPending, rules: vn30fRules }),
          rules: vn30fRules,
        });

        const plan = planLiquidation({ account, pendingLiquidations, rules: vn30fRules });

        // No step exceeds |netQuantity| - pending and every step closes its position
        const pendingBySymbol = new Map<string, number>();
        for (const p of pendingLiquidations) {
          pendingBySymbol.set(p.symbol, (pendingBySymbol.get(p.symbol) ?? 0) + p.quantity);
        }
        const seenSymbols = new Set<string>();
        for (const step of plan) {
          expect(seenSymbols.has(step.symbol)).toBe(false);
          seenSymbols.add(step.symbol);
          const pos = account.positions.find((p) => p.symbol === step.symbol);
          expect(pos).toBeDefined();
          const remaining = Math.abs(pos!.netQuantity) - (pendingBySymbol.get(step.symbol) ?? 0);
          expect(step.quantity).toBeGreaterThan(0);
          expect(step.quantity).toBeLessThanOrEqual(remaining);
          expect(step.side).toBe(pos!.netQuantity > 0 ? "sell" : "buy");
        }

        if (beforeLevel === "ok" || beforeLevel === "warn") {
          expect(plan).toEqual([]);
          return;
        }

        const afterPlan = applyStepsAtMark(afterPending, plan);
        const afterLevel = assessMarginRisk({
          snapshot: marginSnapshot({ account: afterPlan, rules: vn30fRules }),
          rules: vn30fRules,
        });
        const allFlat = afterPlan.positions.every((p) => p.netQuantity === 0);
        expect(afterLevel === "ok" || allFlat).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
