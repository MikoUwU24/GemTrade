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
const BATCH_SETTLE_MS = 300;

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
  liveSymbol: "CFPT2501",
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
  symbol: "VN30F1M",
  liveSymbol: "VN30F2511",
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

describe("InstrumentInfo subscriptions", () => {
  it("subscribes to idx:VN30 and to the front-month q:VN30F2511 (liveSymbol), never the alias q:VN30F1M (I-7)", async () => {
    const sent: Array<{ readonly op: string; readonly ch?: readonly string[] }> = [];
    const socket = {
      readyState: 1,
      onopen: null as (() => void) | null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send(data: string) {
        sent.push(JSON.parse(data) as { readonly op: string; readonly ch?: readonly string[] });
      },
      close() {},
    };
    const store = createMarketStore();
    store.seedQuotes([makeQuote("VN30F2511", FUTURES_PX), makeQuote("VN30", VN30_PX)]);
    const { createWsClient } = await import("../../realtime/ws-client");
    const client = createWsClient({ url: "ws://localhost/ws?v=1", socketFactory: () => socket, store });
    socket.onopen?.();

    render(
      <RealtimeProvider client={client} store={store}>
        <InstrumentInfo detail={FUTURE_DETAIL} />
      </RealtimeProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, BATCH_SETTLE_MS));
    const subChannels = sent.filter((item) => item.op === "sub").flatMap((item) => item.ch ?? []);
    expect(subChannels).toContain("q:VN30F2511");
    expect(subChannels).toContain("idx:VN30");
    expect(subChannels).not.toContain("q:VN30F1M");
    client.close();
  });
});
