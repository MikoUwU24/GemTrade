import type { Quote } from "@gemtrade/contracts";
import { TOP_MOVER_MIN_VALUE_VND } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { liquidQuotes } from "./movers";

const PRICE = 10_000;
const PRICE_SCALE = 0;
const ONE_BILLION_VOLUME = TOP_MOVER_MIN_VALUE_VND / PRICE;
const TWO_DECIMALS = 2;
const TWO_DECIMALS_FACTOR = 100;

function quoteOf(sym: string, vol: number): Quote {
  return { v: 1, sym, ts: 0, px: PRICE, ref: PRICE, ceil: PRICE, floor: PRICE, open: 0, high: 0, low: 0, chg: 0, chgPct: 0, vol, bid: [], ask: [], session: "CONT" };
}

describe("liquidQuotes (BR-121, RF7)", () => {
  it("keeps a session value of exactly 1.000.000.000 đ and drops 999.990.000 đ", () => {
    const quotes = [quoteOf("BIG", ONE_BILLION_VOLUME), quoteOf("SMALL", ONE_BILLION_VOLUME - 1)];
    expect(liquidQuotes(quotes, () => PRICE_SCALE).map((quote) => quote.sym)).toEqual(["BIG"]);
  });

  it("scales prices stored with decimals", () => {
    const scaled = { ...quoteOf("SCALED", ONE_BILLION_VOLUME), px: PRICE * TWO_DECIMALS_FACTOR };
    expect(liquidQuotes([scaled], () => TWO_DECIMALS).map((quote) => quote.sym)).toEqual(["SCALED"]);
  });
});
