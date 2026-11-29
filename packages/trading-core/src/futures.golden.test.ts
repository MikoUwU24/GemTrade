import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema, type OrderSide } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  applyFuturesFill,
  type FuturesAccountState,
  type FuturesPositionState,
  futuresFee,
  futuresNotional,
  futuresTax,
  initialMargin,
  marginSnapshot,
  openingQuantity,
  vndPerPriceUnit,
} from "./futures.js";
import { buildRuleSet } from "./rule-set.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
const FIXTURE_PATH = resolve(CONTRACTS_DIR, "fixtures/rules/futures.json");

const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const vn30fRules = buildRuleSet(seed, "2030-01-07").futures;

interface FuturesCase {
  readonly name: string;
  readonly fn: string;
  readonly input: Record<string, unknown>;
  readonly expected: unknown;
}

const cases = (
  JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as { cases: readonly FuturesCase[] }
).cases;

const DISPATCH: Record<string, (input: Record<string, unknown>) => unknown> = {
  vndPerPriceUnit: (input) =>
    vndPerPriceUnit(input as { multiplier: number; priceScale: number }),
  futuresNotional: (input) =>
    futuresNotional(input as { quantity: number; price: number; vndPerPriceUnit: number }),
  initialMargin: (input) =>
    initialMargin({ notional: input["notional"] as number, rules: vn30fRules }),
  futuresFee: (input) =>
    futuresFee({ quantity: input["quantity"] as number, rules: vn30fRules }),
  futuresTax: (input) =>
    futuresTax({ notional: input["notional"] as number, rules: vn30fRules }),
  openingQuantity: (input) =>
    openingQuantity(input as { side: OrderSide; quantity: number; netQuantity: number }),
  applyFuturesFill: (input) =>
    applyFuturesFill(
      input as {
        position: FuturesPositionState;
        fill: { side: OrderSide; quantity: number; price: number };
        vndPerPriceUnit: number;
      },
    ),
  marginSnapshot: (input) =>
    marginSnapshot({ account: input["account"] as FuturesAccountState, rules: vn30fRules }),
};

describe("futures golden", () => {
  it.each(cases)("$fn: $name", ({ fn, input, expected }) => {
    const runner = DISPATCH[fn];
    if (runner === undefined) {
      throw new Error(`Unknown fn: ${fn}`);
    }
    expect(runner(input)).toEqual(expected);
  });
});
