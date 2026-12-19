import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import {
  buildRuleSet,
  checkConditionalLegs,
  closingSide,
  conditionalTriggerQuantity,
  isConditionalTriggered,
  reduceOnlyQuantity,
  settlementGate,
  tickSizeAt,
  type TradableInstrument,
  validateConditionalDraft,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const seed = marketRulesSeedSchema.parse(
  JSON.parse(readFileSync(resolve(CONTRACTS_DIR, "market-rules/seed.json"), "utf8")),
);
const rules = buildRuleSet(seed, "2030-03-04");
const FPT: TradableInstrument = { symbol: "FPT", kind: "stock", exchange: "HOSE", status: "listed" };

describe("isConditionalTriggered (R1 touch semantics)", () => {
  it.each([
    { name: "stop-loss 44.500 triggers when the bar low touches 44.500", low: 44_500, high: 45_000, expected: true },
    { name: "stop-loss 44.500 does not trigger when the low stays at 44.550", low: 44_550, high: 45_000, expected: false },
    { name: "stop-loss 44.500 triggers on a gap bar whose low is 43.000", low: 43_000, high: 43_500, expected: true },
  ])("$name", ({ low, high, expected }) => {
    expect(isConditionalTriggered({ kind: "stop_loss", side: "sell", triggerPrice: 44_500, bar: { low, high } })).toBe(
      expected,
    );
  });

  it.each([
    { name: "take-profit 50.000 triggers when the bar high touches 50.000", high: 50_000, expected: true },
    { name: "take-profit 50.000 does not trigger when the high stays at 49.950", high: 49_950, expected: false },
  ])("$name", ({ high, expected }) => {
    expect(
      isConditionalTriggered({ kind: "take_profit", side: "sell", triggerPrice: 50_000, bar: { low: 49_000, high } }),
    ).toBe(expected);
  });
});

describe("conditionalTriggerQuantity (R3)", () => {
  it.each([
    { name: "standalone conditional keeps its quantity", quantity: 500, parentFilledQty: null, expected: 500 },
    { name: "parent with 0 filled means wait (null)", quantity: 500, parentFilledQty: 0, expected: null },
    { name: "parent filled 300 of a 500 exit gives 300", quantity: 500, parentFilledQty: 300, expected: 300 },
    { name: "parent filled 800 caps at the exit quantity 500", quantity: 500, parentFilledQty: 800, expected: 500 },
  ])("$name", ({ quantity, parentFilledQty, expected }) => {
    expect(conditionalTriggerQuantity({ quantity, parentFilledQty })).toBe(expected);
  });
});

describe("settlementGate (R6, BR-139)", () => {
  it.each([
    { name: "available shares cover the quantity: trigger", available: 100, pending: 0, expected: "trigger" },
    { name: "only pending shares cover the quantity: defer", available: 0, pending: 100, expected: "defer" },
    { name: "partly available, rest pending: defer", available: 40, pending: 60, expected: "defer" },
    { name: "settlement cannot cover the quantity: trigger (placement rejects)", available: 0, pending: 50, expected: "trigger" },
  ])("$name", ({ available, pending, expected }) => {
    expect(settlementGate({ quantity: 100, available, pending })).toBe(expected);
  });
});

describe("validateConditionalDraft tick sizes", () => {
  it("rejects a 44.510 trigger on HOSE (tick 50) with CONDITIONAL_TICK_SIZE", () => {
    const result = validateConditionalDraft({
      legs: [{ kind: "stop_loss", triggerPrice: 44_510, limitPrice: null }],
      instrument: FPT,
      rules,
      side: "sell",
    });
    expect(result).toMatchObject({ ok: false, code: "CONDITIONAL_TICK_SIZE" });
    expect(result.ok ? "" : result.detail).toContain("use 44500 or 44550");
  });

  it("rejects an off-tick limit price even when the trigger is on tick", () => {
    const result = validateConditionalDraft({
      legs: [{ kind: "stop_loss", triggerPrice: 44_500, limitPrice: 44_420 }],
      instrument: FPT,
      rules,
      side: "sell",
    });
    expect(result).toMatchObject({ ok: false, code: "CONDITIONAL_TICK_SIZE" });
    expect(result.ok ? "" : result.detail).toContain("Limit price 44420");
  });

  it("uses rules.futures.tickSizes for a future instrument", () => {
    const future: TradableInstrument = { symbol: "VN30F2506", kind: "future", exchange: "HNX", status: "listed" };
    const samplePrice = 13_205;
    const tick = tickSizeAt(samplePrice, rules.futures.tickSizes);
    const triggerPrice = tick === 1 ? samplePrice : samplePrice - (samplePrice % tick) + 1;
    const result = validateConditionalDraft({
      legs: [{ kind: "stop_loss", triggerPrice, limitPrice: null }],
      instrument: future,
      rules,
      side: "sell",
    });
    expect(result).toMatchObject(tick === 1 ? { ok: true } : { ok: false, code: "CONDITIONAL_TICK_SIZE" });
  });

});

describe("validateConditionalDraft OCO ordering", () => {
  it("rejects OCO with stop 50.000 above take-profit 48.000 (CONDITIONAL_OCO_ORDER)", () => {
    const result = validateConditionalDraft({
      legs: [
        { kind: "stop_loss", triggerPrice: 50_000, limitPrice: null },
        { kind: "take_profit", triggerPrice: 48_000, limitPrice: null },
      ],
      instrument: FPT,
      rules,
      side: "sell",
    });
    expect(result).toMatchObject({ ok: false, code: "CONDITIONAL_OCO_ORDER" });
  });

  it("rejects OCO with equal stop and take-profit triggers", () => {
    const result = validateConditionalDraft({
      legs: [
        { kind: "stop_loss", triggerPrice: 48_000, limitPrice: null },
        { kind: "take_profit", triggerPrice: 48_000, limitPrice: null },
      ],
      instrument: FPT,
      rules,
      side: "sell",
    });
    expect(result).toMatchObject({ ok: false, code: "CONDITIONAL_OCO_ORDER" });
  });

  it("accepts an on-tick OCO with stop 42.000 (LO 41.900) below take-profit 50.000", () => {
    const result = validateConditionalDraft({
      legs: [
        { kind: "stop_loss", triggerPrice: 42_000, limitPrice: 41_900 },
        { kind: "take_profit", triggerPrice: 50_000, limitPrice: null },
      ],
      instrument: FPT,
      rules,
      side: "sell",
    });
    expect(result).toEqual({ ok: true });
  });
});

describe("isConditionalTriggered by side (FR1, FRF1)", () => {
  const touch = { low: 13_000, high: 13_250 };
  it("a buy stop-loss (closing a short) triggers when the bar high reaches the trigger", () => {
    expect(isConditionalTriggered({ kind: "stop_loss", side: "buy", triggerPrice: 13_200, bar: touch })).toBe(true);
    expect(isConditionalTriggered({ kind: "stop_loss", side: "buy", triggerPrice: 13_300, bar: touch })).toBe(false);
  });
  it("a buy take-profit (closing a short) triggers when the bar low reaches the trigger", () => {
    expect(isConditionalTriggered({ kind: "take_profit", side: "buy", triggerPrice: 13_000, bar: touch })).toBe(true);
    expect(isConditionalTriggered({ kind: "take_profit", side: "buy", triggerPrice: 12_990, bar: touch })).toBe(false);
  });
  it("a sell stop-loss keeps R1: low <= trigger", () => {
    expect(isConditionalTriggered({ kind: "stop_loss", side: "sell", triggerPrice: 13_000, bar: touch })).toBe(true);
    expect(isConditionalTriggered({ kind: "stop_loss", side: "sell", triggerPrice: 12_990, bar: touch })).toBe(false);
  });
});

describe("OCO ordering by side (FRF6)", () => {
  const tickTable = [{ minPrice: 0, tick: 1 }];
  it("accepts a buy OCO with stop 13.200 above take 12.800", () => {
    const result = checkConditionalLegs({
      side: "buy",
      tickTable,
      legs: [
        { kind: "stop_loss", triggerPrice: 13_200, limitPrice: null },
        { kind: "take_profit", triggerPrice: 12_800, limitPrice: null },
      ],
    });
    expect(result).toEqual({ ok: true });
  });
  it("rejects a buy OCO with stop below take (CONDITIONAL_OCO_ORDER)", () => {
    const result = checkConditionalLegs({
      side: "buy",
      tickTable,
      legs: [
        { kind: "stop_loss", triggerPrice: 12_800, limitPrice: null },
        { kind: "take_profit", triggerPrice: 13_200, limitPrice: null },
      ],
    });
    expect(result).toMatchObject({ ok: false, code: "CONDITIONAL_OCO_ORDER" });
  });
});

describe("closingSide and reduceOnlyQuantity (FR2)", () => {
  it("long closes with sell, short with buy, flat with nothing", () => {
    const longPosition = 3;
    const shortPosition = -2;
    expect(closingSide(longPosition)).toBe("sell");
    expect(closingSide(shortPosition)).toBe("buy");
    expect(closingSide(0)).toBeNull();
  });
  it("trims to the remaining position and refuses a flipped or flat one", () => {
    const orderQuantity = 2;
    const largerPosition = 5;
    const none = 0;
    expect(reduceOnlyQuantity({ quantity: orderQuantity, side: "sell", netQuantity: 1, pendingCloseQuantity: none })).toBe(1);
    expect(
      reduceOnlyQuantity({ quantity: orderQuantity, side: "sell", netQuantity: largerPosition, pendingCloseQuantity: none }),
    ).toBe(orderQuantity);
    expect(reduceOnlyQuantity({ quantity: orderQuantity, side: "sell", netQuantity: -1, pendingCloseQuantity: none })).toBeNull();
    expect(reduceOnlyQuantity({ quantity: orderQuantity, side: "buy", netQuantity: 0, pendingCloseQuantity: none })).toBeNull();
    expect(reduceOnlyQuantity({ quantity: orderQuantity, side: "buy", netQuantity: -1, pendingCloseQuantity: none })).toBe(1);
  });
  it("subtracts open closing orders and refuses when nothing is left to close", () => {
    const orderQuantity = 2;
    const longPosition = 3;
    expect(reduceOnlyQuantity({ quantity: orderQuantity, side: "sell", netQuantity: longPosition, pendingCloseQuantity: 2 })).toBe(1);
    expect(reduceOnlyQuantity({ quantity: orderQuantity, side: "sell", netQuantity: longPosition, pendingCloseQuantity: 3 })).toBeNull();
    expect(reduceOnlyQuantity({ quantity: orderQuantity, side: "buy", netQuantity: -2, pendingCloseQuantity: 4 })).toBeNull();
  });
});
