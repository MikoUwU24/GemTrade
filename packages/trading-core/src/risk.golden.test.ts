import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { type FuturesAccountState, marginSnapshot } from "./futures.js";
import {
  assessMarginRisk,
  type LiquidationStep,
  type MarginRiskLevel,
  marginUtilizationBps,
  planLiquidation,
} from "./risk.js";
import { buildRuleSet } from "./rule-set.js";

const CONTRACTS_DIR = resolve(
  dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")),
  "..",
);
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
const FIXTURE_PATH = resolve(CONTRACTS_DIR, "fixtures/rules/futures-risk.json");

const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const vn30fRules = buildRuleSet(seed, "2030-01-07").futures;

interface RiskCase {
  readonly name: string;
  readonly account: FuturesAccountState;
  readonly pendingLiquidations: readonly LiquidationStep[];
  readonly expected: {
    readonly snapshot: { readonly netAsset: number; readonly marginInUse: number };
    readonly utilizationBps: number | null;
    readonly level: MarginRiskLevel;
    readonly plan: readonly LiquidationStep[];
  };
}

const cases = (
  JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as { cases: readonly RiskCase[] }
).cases;

describe("futures risk golden", () => {
  it.each(cases)("$name", ({ account, pendingLiquidations, expected }) => {
    const snap = marginSnapshot({ account, rules: vn30fRules });
    expect({ netAsset: snap.netAsset, marginInUse: snap.marginInUse }).toEqual(expected.snapshot);
    expect(marginUtilizationBps(snap)).toBe(expected.utilizationBps);
    expect(assessMarginRisk({ snapshot: snap, rules: vn30fRules })).toBe(expected.level);
    expect(planLiquidation({ account, pendingLiquidations, rules: vn30fRules })).toEqual(
      expected.plan,
    );
  });
});

const THRESHOLDS = { marginWarnBps: 8_000, marginLiquidateBps: 9_000 };
const NET_ASSET_BASE = 10_000;
const UTIL_JUST_BELOW_WARN = 7_999;
const UTIL_AT_WARN = 8_000;
const UTIL_JUST_BELOW_LIQ = 8_999;
const UTIL_AT_LIQ = 9_000;
const VPU = 10_000;

describe("margin risk boundaries", () => {
  it("classifies exact threshold boundaries and zero netAsset", () => {
    expect(marginUtilizationBps({ netAsset: 0, marginInUse: 0 })).toBeNull();
    expect(marginUtilizationBps({ netAsset: -1, marginInUse: 0 })).toBeNull();
    expect(
      assessMarginRisk({ snapshot: { netAsset: 0, marginInUse: 0 }, rules: THRESHOLDS }),
    ).toBe("insolvent");
    expect(
      assessMarginRisk({
        snapshot: { netAsset: NET_ASSET_BASE, marginInUse: UTIL_JUST_BELOW_WARN },
        rules: THRESHOLDS,
      }),
    ).toBe("ok");
    expect(
      assessMarginRisk({
        snapshot: { netAsset: NET_ASSET_BASE, marginInUse: UTIL_AT_WARN },
        rules: THRESHOLDS,
      }),
    ).toBe("warn");
    expect(
      assessMarginRisk({
        snapshot: { netAsset: NET_ASSET_BASE, marginInUse: UTIL_JUST_BELOW_LIQ },
        rules: THRESHOLDS,
      }),
    ).toBe("warn");
    expect(
      assessMarginRisk({
        snapshot: { netAsset: NET_ASSET_BASE, marginInUse: UTIL_AT_LIQ },
        rules: THRESHOLDS,
      }),
    ).toBe("liquidate");
  });
});

describe("planLiquidation ignores openOrders", () => {
  it("ignores openOrders in planLiquidation", () => {
    const account: FuturesAccountState = {
      cash: 60_000_000,
      positions: [
        {
          symbol: "41I1GC000",
          netQuantity: 1,
          avgPrice: 13_000,
          lastSettlePrice: null,
          markPrice: 13_000,
          vndPerPriceUnit: VPU,
        },
      ],
      openOrders: [
        {
          symbol: "41I1GC000",
          side: "buy",
          remainingQuantity: 5,
          marginPrice: 13_000,
          vndPerPriceUnit: VPU,
        },
      ],
    };
    expect(planLiquidation({ account, pendingLiquidations: [], rules: vn30fRules })).toEqual([]);
  });
});

describe("planLiquidation tie-breakers", () => {
  const pos = (input: {
    symbol: string;
    netQuantity: number;
    avgPrice: number;
    markPrice: number;
  }) => ({
    ...input,
    lastSettlePrice: null,
    vndPerPriceUnit: VPU,
  });

  it("breaks equal unrealized P&L ties by larger |netQuantity|", () => {
    const account: FuturesAccountState = {
      cash: 55_000_000,
      positions: [
        pos({ symbol: "41I1GA000", netQuantity: 1, avgPrice: 14_000, markPrice: 13_000 }),
        pos({ symbol: "41I1GB000", netQuantity: -2, avgPrice: 13_000, markPrice: 13_500 }),
      ],
      openOrders: [],
    };
    const plan = planLiquidation({ account, pendingLiquidations: [], rules: vn30fRules });
    expect(plan[0]).toEqual({ symbol: "41I1GB000", side: "buy", quantity: 1 });
  });

  it("breaks equal unrealized P&L and |netQuantity| ties by symbol ascending", () => {
    const account: FuturesAccountState = {
      cash: 55_000_000,
      positions: [
        pos({ symbol: "41I1GB000", netQuantity: 1, avgPrice: 14_000, markPrice: 13_000 }),
        pos({ symbol: "41I1GA000", netQuantity: 1, avgPrice: 14_000, markPrice: 13_000 }),
      ],
      openOrders: [],
    };
    const plan = planLiquidation({ account, pendingLiquidations: [], rules: vn30fRules });
    expect(plan).toEqual([{ symbol: "41I1GA000", side: "sell", quantity: 1 }]);
  });
});
