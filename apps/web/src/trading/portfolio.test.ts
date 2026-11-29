import type { Position, Quote } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { pendingLabel, valuePosition } from "./portfolio";

const BASE_POSITION: Position = {
  symbol: "FPT",
  kind: "stock",
  instrumentStatus: "listed",
  available: 0,
  held: 0,
  pending: 100,
  pendingLots: [{ quantity: 100, availableOn: "2030-01-09" }],
  avgCost: 44_567,
  lastClose: 44_000,
  lastTradingDate: null,
};

const QUOTE: Quote = {
  v: 1,
  sym: "FPT",
  ts: 1_893_985_200_000,
  px: 45_000,
  open: 44_900,
  high: 45_200,
  low: 44_800,
  vol: 50_000,
  ref: 44_900,
  ceil: 48_000,
  floor: 41_800,
  chg: 100,
  chgPct: 0.22,
  bid: [],
  ask: [],
  session: "CONT",
};

const EXPECTED_PNL_PCT = 0.97;
const PCT_PRECISION = 2;

describe("portfolio helpers", () => {
  it("pending 100 at avg 44,567 with px 45,000 → value 4,500,000, P&L +43,300 (+0.97%)", () => {
    const result = valuePosition({ position: BASE_POSITION, quote: QUOTE });
    expect(result).toMatchObject({
      totalQuantity: 100,
      marketPrice: 45_000,
      marketValue: 4_500_000,
      unrealizedPnl: 43_300,
      frozen: false,
    });
    expect(result.unrealizedPct).toBeCloseTo(EXPECTED_PNL_PCT, PCT_PRECISION);
  });

  it("delisted → frozen at lastClose, quote ignored (BR-50)", () => {
    const delisted: Position = {
      ...BASE_POSITION,
      instrumentStatus: "delisted",
      lastClose: 42_000,
    };
    expect(valuePosition({ position: delisted, quote: QUOTE })).toMatchObject({
      frozen: true,
      marketPrice: 42_000,
      marketValue: 4_200_000,
    });
  });

  it("no quote → lastClose; no lastClose → nulls", () => {
    expect(valuePosition({ position: BASE_POSITION, quote: undefined })).toMatchObject({
      marketPrice: 44_000,
      marketValue: 4_400_000,
    });
    expect(
      valuePosition({ position: { ...BASE_POSITION, lastClose: null }, quote: undefined }),
    ).toMatchObject({
      marketPrice: null,
      marketValue: null,
      unrealizedPnl: null,
      unrealizedPct: null,
    });
  });

  it("pendingLabel lists each lot with its date", () => {
    expect(pendingLabel([{ quantity: 100, availableOn: "2030-01-09" }])).toBe("100 về 09/01");
  });
});
