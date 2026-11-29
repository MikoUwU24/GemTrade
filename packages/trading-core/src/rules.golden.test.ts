import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema, type TickTable } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  buildRuleSet,
  computePriceLimits,
  dueSettlementLots,
  estimateBuyHold,
  isOnTick,
  type PendingLot,
  sellTax,
  settlementDate,
  tickSizeAt,
  tradeFee,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const SEED_PATH = resolve(CONTRACTS_DIR, "market-rules/seed.json");
const FIXTURES_DIR = resolve(CONTRACTS_DIR, "fixtures/rules");

const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));
const ruleSet = buildRuleSet(seed, "2026-11-23");

function loadFixture<T>(name: string): readonly T[] {
  const parsed = JSON.parse(readFileSync(resolve(FIXTURES_DIR, name), "utf8")) as {
    cases: readonly T[];
  };
  expect(parsed.cases.length).toBeGreaterThan(0);
  return parsed.cases;
}

function resolveTable(name: string): TickTable {
  const tables: Record<string, TickTable> = {
    "HOSE.stock": ruleSet.exchanges.HOSE.tickSizes.stock,
    "HOSE.etf": ruleSet.exchanges.HOSE.tickSizes.etf,
    "HNX.stock": ruleSet.exchanges.HNX.tickSizes.stock,
    "UPCOM.stock": ruleSet.exchanges.UPCOM.tickSizes.stock,
    CW: ruleSet.cw.tickSizes,
  };
  const table = tables[name];
  if (table === undefined) throw new Error(`Unknown table ${name}`);
  return table;
}

interface TickSizeCase {
  name: string;
  input: { table: string; price: number };
  expected: { tick: number; onTick: boolean };
}

interface PriceLimitsCase {
  name: string;
  input: { table: string; bandBps: number; ref: number };
  expected: { ref: number; ceil: number; floor: number };
}

interface FeesCase {
  name: string;
  input:
    | { op: "fee" | "tax"; value: number }
    | { op: "hold"; quantity: number; price: number; lotSize: number };
  expected: number;
}

interface SettlementCase {
  name: string;
  input: { tradeDate: string; days: number; nonTradingDates: string[] };
  expected: string;
}

interface SettlementDueCase {
  name: string;
  input: { tradingDate: string };
  expected: PendingLot[];
}

describe("golden rules", () => {
  const tickCases = loadFixture<TickSizeCase>("tick-size.json");
  it.each(tickCases)("tick-size: $name", ({ input, expected }) => {
    const table = resolveTable(input.table);
    expect({
      tick: tickSizeAt(input.price, table),
      onTick: isOnTick(input.price, table),
    }).toEqual(expected);
  });

  const limitCases = loadFixture<PriceLimitsCase>("price-limits.json");
  it.each(limitCases)("price-limits: $name", ({ input, expected }) => {
    expect(
      computePriceLimits({
        ref: input.ref,
        bandBps: input.bandBps,
        tickTable: resolveTable(input.table),
      }),
    ).toEqual(expected);
  });

  const feeCases = loadFixture<FeesCase>("fees.json");
  it.each(feeCases)("fees: $name", ({ input, expected }) => {
    if (input.op === "fee") {
      expect(tradeFee(input.value, ruleSet.fees)).toBe(expected);
    } else if (input.op === "tax") {
      expect(sellTax(input.value, ruleSet.fees)).toBe(expected);
    } else if (input.op === "hold") {
      expect(
        estimateBuyHold({
          quantity: input.quantity,
          price: input.price,
          lotSize: input.lotSize,
          fees: ruleSet.fees,
        }),
      ).toBe(expected);
    }
  });

  const settlementCases = loadFixture<SettlementCase>("settlement.json");
  it.each(settlementCases)("settlement: $name", ({ input, expected }) => {
    expect(
      settlementDate({
        tradeDate: input.tradeDate,
        days: input.days,
        nonTradingDates: new Set(input.nonTradingDates),
      }),
    ).toBe(expected);
  });
});

describe("golden settlement due", () => {
  const pendingLots: readonly PendingLot[] = [
    { symbol: "FPT", availableOn: "2026-12-01", quantity: 100 },
    { symbol: "HPG", availableOn: "2026-11-26", quantity: 100 },
    { symbol: "VNM", availableOn: "2026-11-25", quantity: 0 },
  ];
  const dueCases = loadFixture<SettlementDueCase>("settlement-due.json");
  it.each(dueCases)("settlement-due: $name", ({ input, expected }) => {
    expect(dueSettlementLots(pendingLots, input.tradingDate)).toEqual(expected);
  });
});
