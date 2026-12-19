import type {
  AccountSummary,
  Bar,
  BarsQuery,
  BarsResponse,
  ChartOverlay,
  InstrumentDetail,
  InstrumentsResponse,
  QuotesResponse,
  Timeframe,
  TradingInfo,
} from "@gemtrade/contracts";
import { DEFAULT_CHART_LAYOUT, MARKET_TIME_ZONE } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAMPLE_ME } from "../../auth/test-utils";
import { ApiError, type ApiClient } from "../../api/client";
import { ApiProvider } from "../../api/context";
import type { ChartSurface } from "../../chart/surface";
import { createFakeDrawingLayer } from "../../chart/fake-drawing-layer";
import { ChartSurfaceProvider } from "../../chart/surface-context";
import type { Candle, IndicatorSeries } from "../../chart-data";
import { createMarketStore } from "../../realtime/market-store";
import { RealtimeProvider } from "../../realtime/RealtimeProvider";
import { createAppRouter } from "../../router";
import { readGuestLayout, writeGuestLayout } from "./layout/layout-storage";

const SYMBOL = "FPT";
const DAILY_BARS = 60;
const WEEKLY_BARS = 12;
const MONTHLY_BARS = 3;
const RSI_LIMIT = 1291; // 1000 visible bars + historyBars(rsi 14) = 291 (BR-24)
const NOT_FOUND_STATUS = 404;
const SERVER_ERROR_STATUS = 500;
const BASE_PRICE = 100_000;
const DATE_WIDTH = 2;
const DAYS_PER_MONTH = 28;
const BAR_COUNTS: Record<Timeframe, number> = {
  "1m": DAILY_BARS,
  "5m": DAILY_BARS,
  "15m": DAILY_BARS,
  "1h": DAILY_BARS,
  "1D": DAILY_BARS,
  "1W": WEEKLY_BARS,
  "1M": MONTHLY_BARS,
};
const GENERIC_ERROR = /Không tải được dữ liệu/;
const NOT_FOUND_TEXT = /Không tìm thấy/;

interface SurfaceRecorder {
  readonly candleCalls: Candle[][];
  readonly indicatorCalls: IndicatorSeries[][];
  readonly priceScales: number[];
  readonly timeZones: string[];
}

type FetchBars = (query: BarsQuery) => Promise<BarsResponse>;

function makeBars(count: number, fixedClose?: number): Bar[] {
  return Array.from({ length: count }, (_, index) => {
    const month = String(Math.floor(index / DAYS_PER_MONTH) + 1).padStart(DATE_WIDTH, "0");
    const day = String((index % DAYS_PER_MONTH) + 1).padStart(DATE_WIDTH, "0");
    const close = fixedClose ?? BASE_PRICE + index;
    return { time: `2024-${month}-${day}`, open: close, high: close, low: close, close, volume: index };
  });
}

function barsResponse(query: BarsQuery, shape: { count?: number; priceScale?: number; close?: number } = {}): BarsResponse {
  return {
    symbol: query.symbol,
    priceScale: shape.priceScale ?? 0,
    timeframe: query.tf,
    bars: makeBars(shape.count ?? BAR_COUNTS[query.tf], shape.close),
  };
}

const defaultFetchBars: FetchBars = async (query) => barsResponse(query);

function createFakeClient(fetchBars: FetchBars = defaultFetchBars) {
  const getBars = vi.fn(fetchBars);
  const searchInstruments = vi.fn(async (): Promise<InstrumentsResponse> => ({
    instruments: [{ symbol: SYMBOL, exchange: "HOSE", name: "FPT Corp", kind: "stock", priceScale: 0 }],
  }));
  const client: ApiClient = { send: vi.fn(), getBars, searchInstruments };
  return { client, getBars };
}

function createFakeSurfaceFactory(recorder: SurfaceRecorder, priceToY: () => number | null = () => null) {
  return (): ChartSurface => ({
    setPalette: () => undefined,
    setPriceScale: (priceScale) => recorder.priceScales.push(priceScale),
    setTimeZone: (timeZone: string) => recorder.timeZones.push(timeZone),
    setChartType: () => undefined,
    setCompare: () => undefined,
    firstVisibleTime: () => null,
    setCandles: (candles) => recorder.candleCalls.push(candles),
    setIndicators: (series) => recorder.indicatorCalls.push(series),
    setOverlay: () => undefined,
    priceToY,
    timeToX: () => null,
    yToPrice: () => null,
    onViewportChange: () => () => undefined,
    attachDrawingLayer: createFakeDrawingLayer,
    onCrosshair: () => () => undefined,
    dispose: () => undefined,
  });
}

function renderAt(url: string, client: ApiClient, priceToY?: () => number | null) {
  const recorder: SurfaceRecorder = { candleCalls: [], indicatorCalls: [], priceScales: [], timeZones: [] };
  const router = createAppRouter({ history: createMemoryHistory({ initialEntries: [url] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={client}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider store={createMarketStore()}>
          <ChartSurfaceProvider factory={createFakeSurfaceFactory(recorder, priceToY)}>
            <RouterProvider router={router} />
          </ChartSurfaceProvider>
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { router, recorder, queryClient };
}

function createDeferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const lastCandles = (recorder: SurfaceRecorder) => recorder.candleCalls.at(-1) ?? [];
const lastIndicatorIds = (recorder: SurfaceRecorder) =>
  (recorder.indicatorCalls.at(-1) ?? []).map((series) => series.id);

// jsdom has no scrollTo; the router calls it for scroll restoration on every navigation.
beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (name: string) => storage.get(name) ?? null, setItem: (name: string, value: string) => storage.set(name, value) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("renders candles for FPT", async () => {
  const { client } = createFakeClient();
  const { recorder } = renderAt(`/symbol/${SYMBOL}`, client);
  await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));
  expect(await screen.findByRole("heading", { name: /FPT/ })).toHaveProperty("textContent", expect.stringContaining("HOSE"));
});

it("switching to 1W refetches with tf=1W", async () => {
  const { client, getBars } = createFakeClient();
  const { router, recorder } = renderAt(`/symbol/${SYMBOL}`, client);
  await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));
  fireEvent.click(screen.getByRole("radio", { name: "1W" }));
  await waitFor(() => expect(lastCandles(recorder)).toHaveLength(WEEKLY_BARS));
  expect(getBars).toHaveBeenCalledWith(expect.objectContaining({ symbol: SYMBOL, tf: "1W" }));
  expect(router.state.location.search).toMatchObject({ tf: "1W" });
});

it("TimeframeToggle exposes all 7 timeframes (1m, 5m, 15m, 1h, 1D, 1W, 1M) and switches tf search param", async () => {
  const { client, getBars } = createFakeClient();
  const { router, recorder } = renderAt(`/symbol/${SYMBOL}`, client);
  await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));
  for (const label of ["1m", "5m", "15m", "1h", "1D", "1W", "1M"]) {
    expect(screen.getByRole("radio", { name: label })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("radio", { name: "1m" }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ tf: "1m" }));
  expect(getBars).toHaveBeenCalledWith(expect.objectContaining({ symbol: SYMBOL, tf: "1m" }));
});

it("adding RSI 14 updates url and surface", async () => {
  const { client, getBars } = createFakeClient();
  const { router, recorder } = renderAt(`/symbol/${SYMBOL}`, client);
  await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));
  fireEvent.click(screen.getByRole("button", { name: "Thêm RSI" }));
  expect(screen.getByLabelText("n")).toHaveProperty("value", "14");
  fireEvent.click(screen.getByRole("button", { name: "Thêm vào biểu đồ" }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ ind: "rsi:14" }));
  await waitFor(() => expect(lastIndicatorIds(recorder)).toEqual(["rsi"]));
  expect(getBars).toHaveBeenCalledWith(expect.objectContaining({ limit: RSI_LIMIT }));
  expect(readGuestLayout(SYMBOL)?.indicators).toBe("rsi:14");
});

it("restores a guest indicator when the URL has no ind", async () => {
  writeGuestLayout(SYMBOL, { ...DEFAULT_CHART_LAYOUT, indicators: "rsi:14" });
  const { client } = createFakeClient();
  const { router, recorder } = renderAt(`/symbol/${SYMBOL}`, client);
  await waitFor(() => expect(lastIndicatorIds(recorder)).toEqual(["rsi"]));
  expect(router.state.location.search).toMatchObject({ ind: "rsi:14" });
});

it("RF11 Heikin-Ashi changes candles while indicators and the legend retain real prices", async () => {
  const swing = 1_000;
  const { client } = createFakeClient(async (query) => {
    const response = barsResponse(query);
    return { ...response, bars: response.bars.map((bar, index) => ({
      ...bar, high: bar.close + swing, low: bar.close - swing, close: bar.close + (index % swing === 0 ? swing : 0),
    })) };
  });
  const { recorder } = renderAt(`/symbol/${SYMBOL}?ind=rsi:14,sma:20`, client);
  await waitFor(() => expect(lastIndicatorIds(recorder)).toEqual(["rsi", "sma"]));
  const original = structuredClone(lastCandles(recorder));
  const indicators = structuredClone(recorder.indicatorCalls.at(-1));
  const legend = screen.getByLabelText("Chú giải").textContent;
  fireEvent.click(screen.getByRole("radio", { name: "Heikin-Ashi" }));
  await waitFor(() => expect(lastCandles(recorder)).not.toEqual(original));
  expect(recorder.indicatorCalls.at(-1)).toEqual(indicators);
  expect(screen.getByLabelText("Chú giải").textContent).toBe(legend);
});

it("shows a validation error under the field for out-of-range params", async () => {
  const { client } = createFakeClient();
  renderAt(`/symbol/${SYMBOL}`, client);
  fireEvent.click(await screen.findByRole("button", { name: "Thêm RSI" }));
  fireEvent.change(screen.getByLabelText("n"), { target: { value: "999" } });
  fireEvent.click(screen.getByRole("button", { name: "Thêm vào biểu đồ" }));
  expect(await screen.findByText("Nhập số nguyên từ 2 đến 50")).toBeTruthy();
});

it("invalid ind entries are ignored", async () => {
  const { client } = createFakeClient();
  const { recorder } = renderAt(`/symbol/${SYMBOL}?ind=rsi:999,bollinger:20:2`, client);
  await waitFor(() => expect(lastIndicatorIds(recorder)).toEqual(["bollinger"]));
});

it("legend exposes the raw indicator value for machine comparison", async () => {
  const { client } = createFakeClient();
  renderAt(`/symbol/${SYMBOL}?ind=rsi:14`, client);
  await waitFor(() => {
    const rawValue = screen.getByLabelText("Chú giải").querySelector("[data-output][data-value]")?.getAttribute("data-value");
    expect(Number.isFinite(Number(rawValue))).toBe(true);
  });
});

it("unknown symbol shows not-found message", async () => {
  const { client } = createFakeClient(async () => {
    throw new ApiError({ status: NOT_FOUND_STATUS, code: "INSTRUMENT_NOT_FOUND" });
  });
  const { recorder } = renderAt("/symbol/XYZ", client);
  expect(await screen.findByText("Không tìm thấy mã XYZ")).toBeTruthy();
  expect(recorder.candleCalls).toEqual([]);
});

it("sixth SMA is rejected", async () => {
  const { client } = createFakeClient();
  renderAt(`/symbol/${SYMBOL}?ind=sma:5,sma:10,sma:20,sma:50,sma:100`, client);
  const addSma = await screen.findByRole("button", { name: "Thêm SMA" });
  expect(addSma).toHaveProperty("disabled", true);
  expect(screen.getByText("Tối đa 5 đường SMA")).toBeTruthy();
});

it("draws only the last timeframe when responses arrive out of order", async () => {
  const pending = new Map<Timeframe, ReturnType<typeof createDeferred<BarsResponse>>>();
  const { client } = createFakeClient(async (query) => {
    if (query.tf === "1D") return barsResponse(query);
    const deferred = createDeferred<BarsResponse>();
    pending.set(query.tf, deferred);
    return deferred.promise;
  });
  const { recorder } = renderAt(`/symbol/${SYMBOL}`, client);
  await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));

  fireEvent.click(screen.getByRole("radio", { name: "1W" }));
  await waitFor(() => expect(pending.has("1W")).toBe(true));
  fireEvent.click(screen.getByRole("radio", { name: "1M" }));
  await waitFor(() => expect(pending.has("1M")).toBe(true));

  await act(async () => pending.get("1M")?.resolve(barsResponse({ symbol: SYMBOL, tf: "1M", limit: 1 })));
  await waitFor(() => expect(lastCandles(recorder)).toHaveLength(MONTHLY_BARS));
  const monthlyCallIndex = recorder.candleCalls.length - 1;
  await act(async () => pending.get("1W")?.resolve(barsResponse({ symbol: SYMBOL, tf: "1W", limit: 1 })));

  expect(lastCandles(recorder)).toHaveLength(MONTHLY_BARS);
  const lengthsAfterMonthly = recorder.candleCalls.slice(monthlyCallIndex).map((candles) => candles.length);
  expect(lengthsAfterMonthly).not.toContain(WEEKLY_BARS);
});

describe("load failures that are not an unknown symbol", () => {
  it.each([
    ["ApiError 500", new ApiError({ status: SERVER_ERROR_STATUS, code: "INTERNAL" })],
    ["TypeError (network)", new TypeError("Failed to fetch")],
    ["404 without INSTRUMENT_NOT_FOUND", new ApiError({ status: NOT_FOUND_STATUS, code: "NOT_FOUND" })],
  ])("%s shows the generic error", async (_, failure) => {
    const { client } = createFakeClient(async () => {
      throw failure;
    });
    renderAt(`/symbol/${SYMBOL}`, client);
    expect(await screen.findByText(GENERIC_ERROR)).toBeTruthy();
    expect(screen.queryByText(NOT_FOUND_TEXT)).toBeNull();
  });
});

it("a failed background refetch keeps the chart and shows an inline notice", async () => {
  let isFailing = false;
  const { client } = createFakeClient(async (query) => {
    if (isFailing) throw new ApiError({ status: SERVER_ERROR_STATUS, code: "INTERNAL" });
    return barsResponse(query);
  });
  const { recorder, queryClient } = renderAt(`/symbol/${SYMBOL}`, client);
  await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));

  isFailing = true;
  await act(() => queryClient.refetchQueries({ queryKey: ["bars"] }));

  expect(await screen.findByText(/Không cập nhật được dữ liệu mới/)).toBeTruthy();
  expect(screen.queryByText(GENERIC_ERROR)).toBeNull();
  expect(screen.getByLabelText("Chú giải")).toBeTruthy();
  expect(lastCandles(recorder)).toHaveLength(DAILY_BARS);
});

describe("prices use exactly priceScale decimals", () => {
  it.each([
    ["VNINDEX", { priceScale: 2, close: 169_710 }, "C 1.697,10"],
    [SYMBOL, { priceScale: 0, close: 45_000 }, "C 45.000"],
  ])("%s legend close", async (symbol, shape, expectedClose) => {
    const { client } = createFakeClient(async (query) => barsResponse(query, shape));
    const { recorder } = renderAt(`/symbol/${symbol}`, client);
    await waitFor(() => expect(screen.getByLabelText("Chú giải").textContent).toContain(expectedClose));
    await waitFor(() => expect(recorder.priceScales.at(-1)).toBe(shape.priceScale));
  });
});

function createUsFakeClient(options: {
  readonly detail: InstrumentDetail;
  readonly quotesResponse?: QuotesResponse;
  readonly fetchBars?: FetchBars;
}) {
  const getBars = vi.fn(
    options.fetchBars ?? (async (query: BarsQuery) => barsResponse(query, { priceScale: options.detail.priceScale, close: 33_865 })),
  );
  const searchInstruments = vi.fn(async (): Promise<InstrumentsResponse> => ({
    instruments: [options.detail],
  }));
  const send = vi.fn(async (_method: string, path: string) => {
    if (path === `/instruments/${encodeURIComponent(options.detail.symbol)}`) return options.detail;
    if (path.startsWith("/quotes?symbols=")) return options.quotesResponse;
    return undefined;
  });
  const client: ApiClient = { send, getBars, searchInstruments };
  return { client, getBars, send };
}

const AAPL_DELAYED_DETAIL: InstrumentDetail = {
  symbol: "AAPL.US",
  exchange: "NASDAQ",
  name: "Apple Inc.",
  kind: "stock",
  priceScale: 2,
  liveSymbol: "AAPL.US",
  market: "us",
  currency: "USD",
  priceClass: "delayed",
};

const AAPL_REALTIME_DETAIL: InstrumentDetail = {
  ...AAPL_DELAYED_DETAIL,
  symbol: "NVDA.US",
  name: "NVIDIA Corp.",
  liveSymbol: "NVDA.US",
  priceClass: "realtime",
};

const AAPL_DELAYED_QUOTE: QuotesResponse = {
  quotes: [
    {
      v: 1,
      sym: "AAPL.US",
      ts: Date.parse("2026-06-15T19:30:00Z"),
      px: 34_123,
      ref: 33_500,
      ceil: 0,
      floor: 0,
      open: 33_600,
      high: 34_200,
      low: 33_400,
      chg: 623,
      chgPct: 1.86,
      vol: 1_200_000,
      bid: [],
      ask: [],
      session: "CLOSED",
      freshness: { class: "delayed", asOf: "2026-06-15T19:30:00Z" },
    },
  ],
  session: "CLOSED",
  priceScales: { "AAPL.US": 2 },
};

const MIN_INDICATOR_OUTPUTS = 2;

describe("US symbol header, freshness, and chart (F-31, BR-196)", () => {
  it("renders AAPL · NASDAQ, SourceAttribution, FreshnessBadge, FreshPrice (cents scale), and hides VN-only alert button", async () => {
    const { client } = createUsFakeClient({ detail: AAPL_DELAYED_DETAIL, quotesResponse: AAPL_DELAYED_QUOTE });
    const { recorder } = renderAt("/symbol/AAPL.US", client);

    await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));
    expect(await screen.findByRole("heading", { name: /AAPL · NASDAQ/ })).toBeTruthy();
    expect(screen.getByText("Dữ liệu: Alpaca (IEX/SIP), Yahoo Finance")).toBeTruthy();
    expect(screen.getByText("Trễ · giá lúc 15:30 (ET)")).toBeTruthy();
    expect(screen.getByText(/341,23/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Tạo cảnh báo" })).toBeNull();
    expect(screen.getByLabelText("Chú giải").textContent).toContain("C 338,65");
    expect(screen.getByLabelText("Chú giải").textContent).toContain("Giờ New York (ET)");
    expect(recorder.timeZones.at(-1)).toBe(MARKET_TIME_ZONE.us);
  });

  it("never renders numeric price when US freshness is missing or lost (BR-174)", async () => {
    const lostQuote: QuotesResponse = {
      ...AAPL_DELAYED_QUOTE,
      quotes: [{ ...AAPL_DELAYED_QUOTE.quotes[0]!, freshness: { class: "lost", asOf: "2026-06-15T19:30:00Z" } }],
    };
    const { client } = createUsFakeClient({ detail: AAPL_DELAYED_DETAIL, quotesResponse: lostQuote });
    renderAt("/symbol/AAPL.US", client);

    expect(await screen.findByText("Mất dữ liệu")).toBeTruthy();
    expect(screen.queryByText(/341,23/)).toBeNull();

    cleanup();
    const missingFreshnessQuote: QuotesResponse = {
      ...AAPL_DELAYED_QUOTE,
      quotes: [{ ...AAPL_DELAYED_QUOTE.quotes[0]!, freshness: undefined }],
    };
    const missingClient = createUsFakeClient({ detail: AAPL_DELAYED_DETAIL, quotesResponse: missingFreshnessQuote });
    renderAt("/symbol/AAPL.US", missingClient.client);
    expect(await screen.findByRole("heading", { name: /AAPL · NASDAQ/ })).toBeTruthy();
    await waitFor(() => expect(missingClient.send).toHaveBeenCalledWith("GET", "/quotes?symbols=AAPL.US"));
    expect(screen.queryByText(/341,23/)).toBeNull();
  });

  it("computes SMA and RSI indicators on US bars at priceScale = 2", async () => {
    const { client } = createUsFakeClient({ detail: AAPL_DELAYED_DETAIL, quotesResponse: AAPL_DELAYED_QUOTE });
    const { recorder } = renderAt("/symbol/AAPL.US?ind=sma:5,rsi:14", client);

    await waitFor(() => expect(lastIndicatorIds(recorder)).toEqual(["sma", "rsi"]));
    const rawValues = [...screen.getByLabelText("Chú giải").querySelectorAll("[data-output][data-value]")]
      .map((element) => Number(element.getAttribute("data-value")));
    expect(rawValues.length).toBeGreaterThanOrEqual(MIN_INDICATOR_OUTPUTS);
    expect(rawValues.every((value) => Number.isFinite(value))).toBe(true);
  });
});

const VOD_DETAIL: InstrumentDetail = {
  symbol: "VOD.L",
  exchange: "LSE",
  name: "Vodafone Group",
  kind: "stock",
  priceScale: 2,
  liveSymbol: "VOD.L",
  market: "lse",
  currency: "GBP",
  priceClass: "delayed",
};

const VOD_PENCE = 123_450; // 1 234,50 GBX in hundredths of a penny

const VOD_QUOTE: QuotesResponse = {
  quotes: [
    {
      ...AAPL_DELAYED_QUOTE.quotes[0]!,
      sym: "VOD.L",
      px: VOD_PENCE,
      freshness: { class: "delayed", asOf: "2026-06-15T15:30:00Z" },
    },
  ],
  session: "CLOSED",
  priceScales: { "VOD.L": 2 },
};

describe("EU/JP symbol header, freshness and chart (F-31, BR-196)", () => {
  it("renders VOD · LSE, the price in GBX, the exchange-time freshness and the London clock on the chart", async () => {
    const { client } = createUsFakeClient({ detail: VOD_DETAIL, quotesResponse: VOD_QUOTE });
    const { recorder } = renderAt("/symbol/VOD.L", client);

    await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));
    expect(await screen.findByRole("heading", { name: /VOD · LSE/ })).toBeTruthy();
    expect(screen.getByText("Dữ liệu: Yahoo Finance")).toBeTruthy();
    expect(screen.getByText("Trễ · giá lúc 16:30 (giờ sàn)")).toBeTruthy();
    expect(screen.getByText(/1\.234,50\sGBX/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Tạo cảnh báo" })).toBeNull();
    expect(screen.getByLabelText("Chú giải").textContent).toContain("Giờ London (LSE)");
    expect(recorder.timeZones.at(-1)).toBe(MARKET_TIME_ZONE.lse);
  });
});

describe("US symbol timeframes by priceClass (BR-197)", () => {
  it("hides 1m/5m in TimeframeToggle and clamps ?tf=1m to 15m before querying useBars on delayed US symbols", async () => {
    const { client, getBars } = createUsFakeClient({ detail: AAPL_DELAYED_DETAIL, quotesResponse: AAPL_DELAYED_QUOTE });
    const { router, recorder } = renderAt("/symbol/AAPL.US?tf=1m", client);

    await waitFor(() => expect(lastCandles(recorder)).toHaveLength(DAILY_BARS));
    expect(screen.queryByRole("radio", { name: "1m" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "5m" })).toBeNull();
    for (const label of ["15m", "1h", "1D", "1W", "1M"]) {
      expect(screen.getByRole("radio", { name: label })).toBeTruthy();
    }
    expect(getBars).not.toHaveBeenCalledWith(expect.objectContaining({ tf: "1m" }));
    expect(getBars).not.toHaveBeenCalledWith(expect.objectContaining({ tf: "5m" }));
    expect(getBars).toHaveBeenCalledWith(expect.objectContaining({ symbol: "AAPL.US", tf: "15m" }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tf: "15m" }));
  });

  it("shows 1m/5m for US_REALTIME symbols and formats intraday legend times in America/New_York", async () => {
    const nyBarMs = Date.parse("2026-06-15T14:30:00Z"); // 10:30 EDT in New York, 21:30 in VN
    const { client, getBars } = createUsFakeClient({
      detail: AAPL_REALTIME_DETAIL,
      fetchBars: async (query) => ({
        symbol: query.symbol,
        priceScale: 2,
        timeframe: query.tf,
        bars: [{ time: String(nyBarMs), open: 33_800, high: 33_900, low: 33_700, close: 33_865, volume: 1_000 }],
      }),
    });
    renderAt("/symbol/NVDA.US?tf=1m", client);

    await waitFor(() => expect(getBars).toHaveBeenCalledWith(expect.objectContaining({ symbol: "NVDA.US", tf: "1m" })));
    expect(screen.getByRole("radio", { name: "1m" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "5m" })).toBeTruthy();
    await waitFor(() => {
      const legendText = screen.getByLabelText("Chú giải").textContent ?? "";
      expect(legendText).toContain("15/06 10:30");
      expect(legendText).toContain("Giờ New York (ET)");
    });
  });

  it("surfaces 404 instrument error instead of hanging when visiting /symbol/UNKNOWN.US?tf=1m", async () => {
    const send = vi.fn(async () => {
      throw new ApiError({ status: NOT_FOUND_STATUS, code: "INSTRUMENT_NOT_FOUND" });
    });
    const getBars = vi.fn(async () => {
      throw new ApiError({ status: NOT_FOUND_STATUS, code: "INSTRUMENT_NOT_FOUND" });
    });
    const searchInstruments = vi.fn(async (): Promise<InstrumentsResponse> => ({ instruments: [] }));
    renderAt("/symbol/UNKNOWN.US?tf=1m", { send, getBars, searchInstruments });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(NOT_FOUND_TEXT);
  });
});

const DERIV_ACCOUNT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FUTURES_HANDLE_Y = 100;
const FUTURES_DETAIL: InstrumentDetail = {
  symbol: "VN30F1M",
  exchange: "HNX",
  name: "VN30 Index Futures 1M",
  kind: "future",
  priceScale: 1,
  liveSymbol: "VN30F1M",
  market: "vn",
  currency: "VND",
  priceClass: "realtime",
};
const FUTURES_TRADING_INFO: TradingInfo = {
  symbol: "VN30F1M",
  contractSymbol: "41I1GC000",
  kind: "future",
  exchange: "HNX",
  status: "listed",
  priceScale: 1,
  tradingDate: "2030-01-07",
  phase: "CONT",
  tradable: true,
  lastTradingDate: "2030-01-17",
  lotSize: 1,
  tickSizes: [{ minPrice: 0, tick: 1 }],
  limits: { ref: 13_000, ceil: 13_910, floor: 12_090 },
  fees: null,
  futures: { vndPerPriceUnit: 10_000, initialMarginBps: 1_700, feePerContract: 20_000, taxBps: 5 },
};
const DERIV_ACCOUNT: AccountSummary = {
  id: DERIV_ACCOUNT_ID,
  kind: "derivatives",
  purpose: "personal",
  seasonId: null,
  status: "active",
  periodNo: 1,
  initialCash: 500_000_000,
  createdAt: "2030-01-01T00:00:00.000Z",
  closedAt: null,
  resetAvailableAt: null,
};
const FUTURES_OVERLAY: ChartOverlay = {
  accountId: DERIV_ACCOUNT_ID,
  position: { quantity: -2, avgPrice: 13_000 },
  pendingOrders: [
    { id: "11111111-1111-4111-8111-111111111112", side: "buy", type: "LO", limitPrice: 13_100, remainingQuantity: 1, status: "open", replaceable: true },
    { id: "11111111-1111-4111-8111-111111111113", side: "sell", type: "LO", limitPrice: 13_050, remainingQuantity: 1, status: "partially_filled", replaceable: false },
  ],
  conditionalOrders: [
    { id: "11111111-1111-4111-8111-111111111114", side: "buy", kind: "stop_loss", triggerPrice: 13_200, limitPrice: null, quantity: 2, ocoGroupId: null },
  ],
  fills: [],
  events: [],
  liquidationPrice: null,
};

function createFuturesOverlayClient(): ApiClient {
  const getBars = vi.fn(async (query: BarsQuery) => barsResponse(query, { priceScale: 1, close: 13_000 }));
  const searchInstruments = vi.fn(async (): Promise<InstrumentsResponse> => ({ instruments: [FUTURES_DETAIL] }));
  const send = vi.fn(async (_method: string, path: string) => {
    if (path === "/auth/me") return SAMPLE_ME;
    if (path === "/accounts") return { accounts: [DERIV_ACCOUNT] };
    if (path === "/instruments/VN30F1M") return FUTURES_DETAIL;
    if (path === "/instruments/VN30F1M/trading-info") return FUTURES_TRADING_INFO;
    if (path === "/chart-layouts/VN30F1M") throw new ApiError({ status: NOT_FOUND_STATUS, code: "CHART_LAYOUT_NOT_FOUND" });
    if (path === `/accounts/${DERIV_ACCOUNT_ID}/chart-overlay?symbol=VN30F1M`) return FUTURES_OVERLAY;
    return undefined;
  });
  return { send, getBars, searchInstruments };
}

describe("SymbolPage futures drag handles (F-21, BR-116, FR4)", () => {
  it("renders drag handles for replaceable futures LOs and active conditionals, and hides drag on non-replaceable orders", async () => {
    renderAt("/symbol/VN30F1M", createFuturesOverlayClient(), () => FUTURES_HANDLE_Y);

    expect(await screen.findByRole("button", { name: "Kéo Mua LO · 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Kéo Cắt lỗ (mua) · 2" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Kéo Bán LO · 1" })).toBeNull();
    expect(screen.getByRole("button", { name: "Hủy Bán LO · 1" })).toBeTruthy();
  });
});
