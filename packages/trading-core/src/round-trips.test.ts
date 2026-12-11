import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { RoundTrip } from "@gemtrade/contracts";
import fc from "fast-check";
import { expect, it } from "vitest";

import { buildRoundTrips, summarizeTrades, type FillForTrip } from "./round-trips.js";

const OPEN = "2030-01-07T02:20:00.000Z";
const NEXT = "2030-01-08T02:20:00.000Z";
const CLOSE = "2030-01-09T02:20:00.000Z";
const ISO_DATE_LENGTH = 10;
const HOLDING_SESSIONS = 2;
const SAMPLE_ENTRY = 4_450_000;
const LARGER_LOSS = -30_000;
const SMALLER_LOSS = -10_000;
const ORDER1 = "11111111-1111-4111-8111-111111111111";
const ORDER2 = "22222222-2222-4222-8222-222222222222";
const ORDER3 = "33333333-3333-4333-8333-333333333333";
const ORDER4 = "44444444-4444-4444-8444-444444444444";
const ORDER5 = "55555555-5555-4555-8555-555555555555";
const options = { sessionsBetween: () => HOLDING_SESSIONS, tagsByOrder: new Map([[ORDER1, "breakout"], [ORDER2, "breakout"], [ORDER4, "chốt lời"]]) };

function fill(fields: Partial<FillForTrip>): FillForTrip {
  const at = fields.at ?? OPEN;
  return { symbol: "FPT", orderId: ORDER1, side: "buy", quantity: 100, price: 44_500, fee: 0, tax: 0, at, tradingDate: at.slice(0, ISO_DATE_LENGTH), ...fields };
}

it("keeps the unmatched FIFO entry value after a partial sale and closes only at flat", () => {
  const fills = [
    fill({ fee: 1_000 }),
    fill({ orderId: ORDER2, at: NEXT, quantity: 200, price: 45_000, fee: 2_000 }),
    fill({ orderId: ORDER3, at: CLOSE, side: "sell", quantity: 150, price: 46_000, fee: 2_000, tax: 1_000 }),
  ];
  expect(buildRoundTrips(fills, options)).toEqual({ trips: [], openTrips: [{
    symbol: "FPT", openedAt: OPEN, quantity: 150, entryValue: 6_750_000, orderIds: [ORDER1, ORDER2, ORDER3],
  }] });
  fills.push(fill({ orderId: ORDER4, at: CLOSE, side: "sell", quantity: 150, price: 47_000, fee: 2_500, tax: 1_200 }));
  expect(buildRoundTrips(fills, options)).toEqual({ openTrips: [], trips: [{
    symbol: "FPT", openedAt: OPEN, closedAt: CLOSE, quantity: 300, holdingSessions: HOLDING_SESSIONS,
    entryValue: 13_450_000, exitValue: 13_950_000, fees: 7_500, taxes: 2_200, pnl: 490_300,
    orderIds: [ORDER1, ORDER2, ORDER3, ORDER4], tags: ["breakout", "chốt lời"],
  }] });
});

it("splits a futures fill across zero and gives the opening leg the fee and tax remainder", () => {
  const futures = { ...options, accountKind: "derivatives" as const };
  const results = buildRoundTrips([
    fill({ symbol: "VN30F", quantity: 2, price: 130_000_000 }),
    fill({ symbol: "VN30F", orderId: ORDER2, at: NEXT, side: "sell", quantity: 5, price: 131_000_000, fee: 11, tax: 7 }),
    fill({ symbol: "VN30F", orderId: ORDER3, at: CLOSE, quantity: 3, price: 129_000_000, fee: 8, tax: 4 }),
  ], futures);
  expect(results.openTrips).toEqual([]);
  expect(results.trips).toEqual([
    expect.objectContaining({ quantity: 2, entryValue: 260_000_000, exitValue: 262_000_000, fees: 4, taxes: 2, pnl: 1_999_994, orderIds: [ORDER1, ORDER2] }),
    expect.objectContaining({ quantity: 3, entryValue: 393_000_000, exitValue: 387_000_000, fees: 15, taxes: 9, pnl: 5_999_976, orderIds: [ORDER2, ORDER3] }),
  ]);
});

it("sorts fills by time and opens a new independent trip after flat without shorting base", () => {
  const { trips, openTrips } = buildRoundTrips([
    fill({ orderId: ORDER4, at: CLOSE, side: "sell", price: 45_000 }),
    fill({ orderId: ORDER2 }),
    fill({ orderId: ORDER5, at: CLOSE, price: 46_000 }),
    fill({ orderId: ORDER3, at: NEXT, side: "sell", quantity: 40, price: 44_500 }),
    fill({ side: "sell", at: "2030-01-04T02:20:00.000Z" }),
  ], options);
  expect(trips).toEqual([expect.objectContaining({ orderIds: [ORDER2, ORDER3, ORDER4], quantity: 100, exitValue: 4_480_000 })]);
  expect(openTrips).toEqual([expect.objectContaining({ orderIds: [ORDER5], quantity: 100, entryValue: 4_600_000 })]);
});

it("conserves all shares and fill costs when a series returns to flat", () => {
  const size = fc.integer({ min: 1, max: 10_000 });
  fc.assert(fc.property(size, size, size, (first, second, fee) => {
    const { trips, openTrips } = buildRoundTrips([
      fill({ quantity: first, fee }), fill({ orderId: ORDER2, at: NEXT, quantity: second }),
      fill({ orderId: ORDER3, at: CLOSE, side: "sell", quantity: first + second }),
    ], options);
    expect(trips.map((trip) => trip.quantity)).toEqual([first + second]);
    expect(trips.map((trip) => trip.fees)).toEqual([fee]);
    expect(openTrips).toEqual([]);
  }));
});

function makeTrip(symbol: string, pnl: number, closedAt = CLOSE): RoundTrip {
  return { symbol, pnl, openedAt: OPEN, closedAt, quantity: 100, entryValue: SAMPLE_ENTRY,
    exitValue: SAMPLE_ENTRY + pnl, fees: 0, taxes: 0, holdingSessions: HOLDING_SESSIONS, orderIds: [ORDER1], tags: [] };
}

it("uses earliest closure for ties and counts each distinct non-empty tag once", () => {
  const first = makeTrip("FPT", LARGER_LOSS, NEXT);
  const second = makeTrip("SSI", SMALLER_LOSS, NEXT);
  const stats = summarizeTrades([makeTrip("VNM", LARGER_LOSS), makeTrip("HPG", SMALLER_LOSS),
    { ...first, tags: ["breakout", "breakout", ""] }, second]);
  expect(stats.best).toBe(second);
  expect(stats.worst?.symbol).toBe("FPT");
  expect(stats.averageHoldingSessions).toBe(HOLDING_SESSIONS);
  expect(stats.pnlByTag).toEqual({ breakout: -30_000 });
  expect(stats.pnlBySymbol).toEqual({ VNM: -30_000, HPG: -10_000, FPT: -30_000, SSI: -10_000 });
  expect(summarizeTrades([])).toMatchObject({ tradeCount: 0, winRate: null, averagePnl: null, best: null, worst: null });
});

const contractsPath = dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts"));
const fixtures = resolve(contractsPath, "../fixtures/trade-stats");
const names = readdirSync(fixtures).filter((name) => name.endsWith(".json"));
it.each(names)("RF7 matches shared journal/backtest fixture %s", (name) => {
  const fixture = JSON.parse(readFileSync(resolve(fixtures, name), "utf8")) as {
    trips: { symbol: string; pnl: number }[];
    expected: Pick<ReturnType<typeof summarizeTrades>, "tradeCount" | "winRate" | "averagePnl">;
  };
  const actual = summarizeTrades(fixture.trips.map(({ symbol, pnl }) => makeTrip(symbol, pnl)));
  expect(actual).toMatchObject(fixture.expected);
});
