import { MARKET_TIME_ZONE, type Bar, type Bar1m, type BarsQuery, type BarsResponse, type PriceClass, type Timeframe } from "@gemtrade/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { ApiClient } from "../../api/client";
import { ApiProvider } from "../../api/context";
import type { Candle } from "../../chart-data";
import { createMarketStore, type MarketStore } from "../../realtime/market-store";
import { RealtimeProvider } from "../../realtime/RealtimeProvider";
import type { WsClient } from "../../realtime/ws-client";
import { useLiveCandles } from "./use-live-candles";

const ALIAS = "VN30F1M";
const CONTRACT = "VN30F2512";
const vn = (localIso: string): number => Date.parse(`${localIso}+07:00`);
const AT_0900 = vn("2026-11-25T09:00:00");
const AT_0905 = vn("2026-11-25T09:05:00");
const AT_0906 = vn("2026-11-25T09:06:00");
const AT_0910 = vn("2026-11-25T09:10:00");
const DAY_START = vn("2026-11-25T00:00:00");

const REST_5M: readonly Candle[] = [
  { time: String(AT_0900), open: 100, high: 101, low: 99, close: 100, volume: 50 },
  { time: String(AT_0905), open: 100, high: 102, low: 100, close: 101, volume: 30 },
];
const REST_MINUTE: Bar = { time: String(AT_0905), open: 100, high: 102, low: 100, close: 101, volume: 30 };
const LIVE_CLOSE = 103;
const FOLDED_VOLUME = 42;
const NEW_BUCKET_VOLUME = 7;
const TWO_CALLS = 2;
const toBar1m = (startMs: number, candle: Omit<Candle, "time">): Bar1m => [
  startMs,
  candle.open,
  candle.high,
  candle.low,
  candle.close,
  candle.volume,
];
const LIVE_0906 = toBar1m(AT_0906, { open: 101, high: 104, low: 101, close: LIVE_CLOSE, volume: 12 });
const LIVE_0910 = toBar1m(AT_0910, { open: 103, high: 106, low: 103, close: 105, volume: NEW_BUCKET_VOLUME });
const PRIOR_DAYS: readonly Bar[] = [
  { time: "2026-11-23", open: 91, high: 93, low: 90, close: 92, volume: 100 },
  { time: "2026-11-24", open: 92, high: 94, low: 91, close: 93, volume: 200 },
];

function respond(query: BarsQuery): BarsResponse {
  const bars = query.tf === "1m" ? [REST_MINUTE] : PRIOR_DAYS;
  return { symbol: query.symbol, priceScale: 0, timeframe: query.tf, bars: [...bars] };
}

function createHarness() {
  const reconnectListeners = new Set<() => void>();
  const wsClient: WsClient = {
    status: "open",
    subscribe: () => () => undefined,
    onEvent: () => () => undefined,
    onReconnect: (callback) => {
      reconnectListeners.add(callback);
      return () => reconnectListeners.delete(callback);
    },
    onStatusChange: () => () => undefined,
    reconnect: () => undefined,
    close: () => undefined,
  };
  const getBars = vi.fn(async (query: BarsQuery) => respond(query));
  const api: ApiClient = { send: vi.fn(), getBars, searchInstruments: vi.fn() };
  const store: MarketStore = createMarketStore();
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <ApiProvider client={api}>
      <RealtimeProvider client={wsClient} store={store}>
        {children}
      </RealtimeProvider>
    </ApiProvider>
  );
  const reconnect = () => {
    for (const listener of reconnectListeners) listener();
  };
  return { wrapper, getBars, store, reconnect };
}

function renderLiveCandles(
  tf: Timeframe,
  baseCandles: readonly Candle[],
  extra: { readonly timeZone?: string; readonly priceClass?: PriceClass } = {},
) {
  const harness = createHarness();
  const view = renderHook(
    () =>
      useLiveCandles({
        symbol: ALIAS,
        liveSymbol: CONTRACT,
        tf,
        baseCandles,
        priceScale: 0,
        ...extra,
      }),
    { wrapper: harness.wrapper },
  );
  const pushBar = (bar: Bar1m) => act(() => harness.store.applyBar(`bar:${CONTRACT}:1m`, bar, false));
  return { ...harness, view, pushBar };
}

describe("useLiveCandles on 5m", () => {
  it("shows REST untouched until a live 1m bar arrives, then folds it into the current 5m bucket", async () => {
    const { view, pushBar, getBars } = renderLiveCandles("5m", REST_5M);
    expect(view.result.current.candles).toEqual(REST_5M);
    expect(getBars).not.toHaveBeenCalled();

    pushBar(LIVE_0906);
    await waitFor(() => expect(view.result.current.candles?.at(-1)?.close).toBe(LIVE_CLOSE));
    expect(getBars).toHaveBeenCalledWith({ symbol: ALIAS, tf: "1m", from: String(DAY_START), limit: 1440 });
    expect(view.result.current.candles).toEqual([
      REST_5M[0],
      { time: String(AT_0905), open: 100, high: 104, low: 100, close: 103, volume: 42 },
    ]);
  });

  it("starts a new bucket when the 1m bar crosses the boundary and keeps indicator candles on closed bars", async () => {
    const { view, pushBar } = renderLiveCandles("5m", REST_5M);
    pushBar(LIVE_0906);
    await waitFor(() => expect(view.result.current.candles?.at(-1)?.close).toBe(LIVE_CLOSE));
    pushBar(LIVE_0910);
    expect(view.result.current.candles?.map((candle) => candle.time)).toEqual([
      String(AT_0900),
      String(AT_0905),
      String(AT_0910),
    ]);
    expect(view.result.current.candles?.at(-1)?.volume).toBe(NEW_BUCKET_VOLUME);
    expect(view.result.current.indicatorCandles?.map((candle) => candle.time)).toEqual([
      String(AT_0900),
      String(AT_0905),
    ]);
    expect(view.result.current.indicatorCandles?.at(-1)?.volume).toBe(FOLDED_VOLUME);
  });

  it("refetches the current bucket's 1m bars from REST on reconnect", async () => {
    const { view, pushBar, getBars, reconnect } = renderLiveCandles("5m", REST_5M);
    pushBar(LIVE_0906);
    await waitFor(() => expect(view.result.current.candles?.at(-1)?.close).toBe(LIVE_CLOSE));
    expect(getBars).toHaveBeenCalledTimes(1);
    act(reconnect);
    await waitFor(() => expect(getBars).toHaveBeenCalledTimes(TWO_CALLS));
    expect(getBars).toHaveBeenLastCalledWith({ symbol: ALIAS, tf: "1m", from: String(DAY_START), limit: 1440 });
  });
});

describe("useLiveCandles on 1W", () => {
  it("adds the week's earlier daily bars to today's 1m bars", async () => {
    const restWeekly: readonly Candle[] = [{ time: "2026-11-23", open: 91, high: 94, low: 90, close: 93, volume: 300 }];
    const { view, pushBar, getBars } = renderLiveCandles("1W", restWeekly);
    pushBar(LIVE_0906);
    await waitFor(() => expect(view.result.current.candles?.at(-1)?.close).toBe(LIVE_CLOSE));
    expect(getBars).toHaveBeenCalledWith({ symbol: ALIAS, tf: "1D", from: "2026-11-23", to: "2026-11-24", limit: 31 });
    expect(view.result.current.candles).toEqual([
      { time: "2026-11-23", open: 91, high: 104, low: 90, close: 103, volume: 342 },
    ]);
  });
});

const NY_LIVE_CLOSE = 104;

describe("useLiveCandles exchange timeZone & priceClass (F-31)", () => {
  it("uses America/New_York day start when folding live bars for US realtime symbols", async () => {
    const nyDayStart = Date.parse("2026-11-24T05:00:00Z"); // 2026-11-24 00:00 EST
    const nyBarMs = Date.parse("2026-11-24T14:31:00Z"); // 09:31 EST
    const nyRest5m: readonly Candle[] = [
      { time: String(Date.parse("2026-11-24T14:30:00Z")), open: 100, high: 101, low: 99, close: 100, volume: 50 },
    ];
    const { view, pushBar, getBars } = renderLiveCandles("5m", nyRest5m, {
      timeZone: MARKET_TIME_ZONE.us,
      priceClass: "realtime",
    });

    pushBar(toBar1m(nyBarMs, { open: 100, high: 105, low: 99, close: NY_LIVE_CLOSE, volume: 20 }));
    await waitFor(() => expect(view.result.current.candles?.at(-1)?.close).toBe(NY_LIVE_CLOSE));
    expect(getBars).toHaveBeenCalledWith({ symbol: ALIAS, tf: "1m", from: String(nyDayStart), limit: 1440 });
  });

  it("never calls api.getBars({ tf: '1m' }) when priceClass is delayed", () => {
    const { view, pushBar, getBars, reconnect } = renderLiveCandles("15m", REST_5M, {
      timeZone: MARKET_TIME_ZONE.us,
      priceClass: "delayed",
    });

    pushBar(LIVE_0906);
    act(reconnect);
    expect(getBars).not.toHaveBeenCalled();
    expect(view.result.current.candles).toEqual(REST_5M);
  });
});
