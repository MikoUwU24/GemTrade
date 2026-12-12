import { expect, it } from "vitest";
import { foreignFlowSchema, timeSalesResponseSchema, TIME_SALES_MAX_ROWS } from "./foreign.js";

const flow = {
  symbol: "FPT", ts: Date.parse("2026-12-11T15:33:09.657+07:00"),
  buyVolume: 3_796_812, buyValue: 181_546_210_900, sellVolume: 1_518_807, sellValue: 72_616_176_350,
  netVolume: 2_278_005, netValue: 108_930_034_550, roomRemaining: 438_460_750,
};
const MAX_ROWS = 500;
const trade = { ts: flow.ts, price: 47_600, volume: 100, side: "B" };
const session = { symbol: "FPT", session: "current", date: "2026-12-11" };

it("accepts safe integer totals, signed net values and unknown room", () => {
  expect(foreignFlowSchema.parse(flow)).toEqual(flow);
  expect(foreignFlowSchema.safeParse({ ...flow, netValue: -1, netVolume: -1, roomRemaining: null }).success).toBe(true);
});

it.each([{ buyVolume: -1 }, { sellValue: -1 }, { buyValue: Number.MAX_SAFE_INTEGER + 1 }, { sellVolume: 0.5 }])(
  "rejects invalid foreign totals %#", (invalid) => {
    expect(foreignFlowSchema.safeParse({ ...flow, ...invalid }).success).toBe(false);
  },
);

it("accepts 500 time and sales rows and rejects 501", () => {
  expect(TIME_SALES_MAX_ROWS).toBe(MAX_ROWS);
  const rows = Array.from({ length: MAX_ROWS }, () => trade);
  expect(timeSalesResponseSchema.safeParse({ ...session, rows }).success).toBe(true);
  expect(timeSalesResponseSchema.safeParse({ ...session, rows: [...rows, trade] }).success).toBe(false);
});

it.each([{ price: 0 }, { volume: 0 }, { side: "BUY" }])("rejects invalid trade %#", (invalid) => {
  expect(timeSalesResponseSchema.safeParse({ ...session, rows: [{ ...trade, ...invalid }] }).success).toBe(false);
});
