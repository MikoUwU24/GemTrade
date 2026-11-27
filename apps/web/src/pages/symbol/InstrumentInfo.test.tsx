import type { InstrumentDetail, Quote } from "@gemtrade/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createMarketStore } from "../../realtime/market-store";
import { RealtimeProvider } from "../../realtime/RealtimeProvider";
import { InstrumentInfo } from "./InstrumentInfo";

const UNDERLYING_PX = 30_000;
const EXERCISE_PRICE = 28_000;
const CONVERSION_RATIO = 4;
const FUTURES_PX = 18_180;
const VN30_PX = 181_025;
const MULTIPLIER = 100_000;

function makeQuote(sym: string, px: number): Quote {
  return {
    v: 1,
    sym,
    ts: 1,
    px,
    ref: px,
    ceil: px,
    floor: px,
    open: px,
    high: px,
    low: px,
    chg: 0,
    chgPct: 0,
    vol: 100,
    bid: [],
    ask: [],
    session: "CONT",
  };
}

const CW_DETAIL: InstrumentDetail = {
  symbol: "CFPT2501",
  exchange: "HOSE",
  name: "CW FPT",
  kind: "cw",
  priceScale: 0,
  cw: {
    underlying: "FPT",
    issuer: "SSI",
    exercisePrice: EXERCISE_PRICE,
    conversionRatio: CONVERSION_RATIO,
    maturityDate: "2026-06-30",
    lastTradingDate: "2026-06-26",
  },
};

const FUTURE_DETAIL: InstrumentDetail = {
  symbol: "VN30F2511",
  exchange: "HNX",
  name: "VN30 Futures",
  kind: "future",
  priceScale: 1,
  future: {
    underlyingIndex: "VN30",
    contractMonth: "2025-11-01",
    lastTradingDate: "2025-11-20",
    multiplier: MULTIPLIER,
  },
};

afterEach(cleanup);

describe("InstrumentInfo", () => {
  it("renders CW issuer, underlying link, conversion ratio, exercise price, maturity date and ITM badge", () => {
    const store = createMarketStore();
    store.seedQuotes([makeQuote("FPT", UNDERLYING_PX)]);

    render(
      <RealtimeProvider store={store}>
        <InstrumentInfo detail={CW_DETAIL} />
      </RealtimeProvider>,
    );

    expect(screen.getByText(/SSI/)).toBeDefined();
    const underlyingLink = screen.getByRole("link", { name: "FPT" });
    expect(underlyingLink.getAttribute("href")).toBe("/symbol/FPT");
    expect(screen.getByText(/4:1/)).toBeDefined();
    expect(screen.getByText(/28\.000/)).toBeDefined();
    expect(screen.getByText(/2026-06-30/)).toBeDefined();
    expect(screen.getByText("ITM")).toBeDefined();
  });

  it("renders Futures contract month, last trading date and live basis against VN30", () => {
    const store = createMarketStore();
    store.seedQuotes([makeQuote("VN30F2511", FUTURES_PX), makeQuote("VN30", VN30_PX)]);

    render(
      <RealtimeProvider store={store}>
        <InstrumentInfo detail={FUTURE_DETAIL} />
      </RealtimeProvider>,
    );

    expect(screen.getByText(/2025-11-01/)).toBeDefined();
    expect(screen.getByText(/2025-11-20/)).toBeDefined();
    expect(screen.getByText(/\+7,8/)).toBeDefined();
  });
});
