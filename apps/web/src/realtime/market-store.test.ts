import type { Quote, QuoteWithFreshness } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { createMarketStore } from "./market-store";

const BASE_PX = 125_000;
const CEIL_PX = 133_750;
const FLOOR_PX = 116_250;
const UPDATED_PX = 126_500;
const UPDATED_CHG = 1500;
const UPDATED_CHG_PCT = 1.2;
const UPDATED_VOL = 800_000;
const BAR_TS = 1_763_620_200_000;
const ONE_SECOND_MS = 1000;
const EXPECTED_CALLS_AFTER_Q = 2;

const FPT_QUOTE: Quote = {
  v: 1,
  sym: "FPT",
  ts: BAR_TS,
  px: BASE_PX,
  ref: BASE_PX,
  ceil: CEIL_PX,
  floor: FLOOR_PX,
  open: BASE_PX,
  high: BASE_PX,
  low: BASE_PX,
  chg: 0,
  chgPct: 0,
  vol: 100,
  bid: [],
  ask: [],
  session: "CONT",
};

describe("marketStore", () => {
  it("merges frame q into existing quote preserving ref/ceil/floor and notifies only subscribers of that symbol", () => {
    const store = createMarketStore();
    let fptCalls = 0;
    let vnmCalls = 0;
    const unsubFpt = store.subscribe("FPT", () => {
      fptCalls += 1;
    });
    const unsubVnm = store.subscribe("VNM", () => {
      vnmCalls += 1;
    });

    store.applySnap("q:FPT", FPT_QUOTE);
    expect(fptCalls).toBe(1);
    expect(vnmCalls).toBe(0);

    store.applyQ(BAR_TS + ONE_SECOND_MS, [["FPT", UPDATED_PX, UPDATED_CHG, UPDATED_CHG_PCT, UPDATED_VOL]]);
    expect(fptCalls).toBe(EXPECTED_CALLS_AFTER_Q);
    expect(vnmCalls).toBe(0);
    expect(store.getQuote("FPT")).toMatchObject({
      sym: "FPT",
      px: UPDATED_PX,
      chg: UPDATED_CHG,
      chgPct: UPDATED_CHG_PCT,
      vol: UPDATED_VOL,
      ref: BASE_PX,
      ceil: CEIL_PX,
      floor: FLOOR_PX,
    });

    unsubFpt();
    unsubVnm();
  });

  it("tracks live 1m bars and session updates", () => {
    const store = createMarketStore();
    let barCalls = 0;
    store.subscribeBar("FPT", () => {
      barCalls += 1;
    });
    store.applyBar("bar:FPT:1m", [BAR_TS, BASE_PX, UPDATED_PX, BASE_PX, UPDATED_PX, UPDATED_VOL], true);
    expect(barCalls).toBe(1);
    expect(store.getBar("FPT")).toEqual({
      b: [BAR_TS, BASE_PX, UPDATED_PX, BASE_PX, UPDATED_PX, UPDATED_VOL],
      closed: true,
    });

    store.applySession({ phase: "ATC" });
    expect(store.getSession().phase).toBe("ATC");
  });
});

describe("marketStore session listener isolation", () => {
  it("does not notify sessionListeners on every applyQ frame unless session phase/source/delay changes", () => {
    const store = createMarketStore();
    let sessionCalls = 0;
    store.subscribeSession(() => {
      sessionCalls += 1;
    });
    store.applyQ(BAR_TS + ONE_SECOND_MS, [["FPT", UPDATED_PX, UPDATED_CHG, UPDATED_CHG_PCT, UPDATED_VOL]]);
    expect(sessionCalls).toBe(0);
    store.applySession({ phase: "CONT" });
    expect(sessionCalls).toBe(1);
    store.applySession({ phase: "CONT" });
    expect(sessionCalls).toBe(1);
  });
});

const US_SNAP_PX = 20_000;
const US_Q_PX = 20_100;
const US_Q_CHG = 100;
const US_Q_CHG_PCT = 0.5;
const US_Q_VOL = 500;
const TWO_SECONDS_MS = ONE_SECOND_MS + ONE_SECOND_MS;

describe("marketStore freshness preservation", () => {
  it("stores freshness from seedQuotes and preserves it across applySnap and applyQ", () => {
    const store = createMarketStore();
    const seeded: QuoteWithFreshness = {
      ...FPT_QUOTE,
      sym: "AAPL.US",
      freshness: { class: "delayed", asOf: "2030-01-07T14:30:00.000Z" },
    };
    store.seedQuotes([seeded]);
    expect(store.getQuote("AAPL.US")?.freshness).toEqual({ class: "delayed", asOf: "2030-01-07T14:30:00.000Z" });

    store.applySnap("q:AAPL.US", { ...FPT_QUOTE, sym: "AAPL.US", ts: BAR_TS + ONE_SECOND_MS, px: US_SNAP_PX });
    expect(store.getQuote("AAPL.US")?.px).toBe(US_SNAP_PX);
    expect(store.getQuote("AAPL.US")?.freshness).toEqual({ class: "delayed", asOf: "2030-01-07T14:30:00.000Z" });

    store.applyQ(BAR_TS + TWO_SECONDS_MS, [["AAPL.US", US_Q_PX, US_Q_CHG, US_Q_CHG_PCT, US_Q_VOL]]);
    expect(store.getQuote("AAPL.US")?.px).toBe(US_Q_PX);
    expect(store.getQuote("AAPL.US")?.freshness).toEqual({ class: "delayed", asOf: "2030-01-07T14:30:00.000Z" });
  });
});
