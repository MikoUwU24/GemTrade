import type { Bar, BarsQuery, BarsResponse, InstrumentsResponse, Timeframe } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_CHART_LAYOUT } from "@gemtrade/contracts";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient } from "../../api/client";
import { ApiProvider } from "../../api/context";
import type { ChartSurface } from "../../chart/surface";
import { createFakeDrawingLayer } from "../../chart/fake-drawing-layer";
import { ChartSurfaceProvider } from "../../chart/surface-context";
import type { Candle, IndicatorSeries } from "../../chart-data";
import { createAppRouter } from "../../router";
import { readGuestLayout, writeGuestLayout } from "./layout/layout-storage";

const SYMBOL = "FPT";
const DAILY_BARS = 60;
const WEEKLY_BARS = 12;
const MONTHLY_BARS = 3;
const RSI_LIMIT = 1042;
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

function createFakeSurfaceFactory(recorder: SurfaceRecorder) {
  return (): ChartSurface => ({
    setPalette: () => undefined,
    setPriceScale: (priceScale) => recorder.priceScales.push(priceScale),
    setChartType: () => undefined,
    setCompare: () => undefined,
    firstVisibleTime: () => null,
    setCandles: (candles) => recorder.candleCalls.push(candles),
    setIndicators: (series) => recorder.indicatorCalls.push(series),
    setOverlay: () => undefined,
    priceToY: () => null,
    timeToX: () => null,
    yToPrice: () => null,
    onViewportChange: () => () => undefined,
    attachDrawingLayer: createFakeDrawingLayer,
    onCrosshair: () => () => undefined,
    dispose: () => undefined,
  });
}

function renderAt(url: string, client: ApiClient) {
  const recorder: SurfaceRecorder = { candleCalls: [], indicatorCalls: [], priceScales: [] };
  const router = createAppRouter({ history: createMemoryHistory({ initialEntries: [url] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={client}>
      <QueryClientProvider client={queryClient}>
        <ChartSurfaceProvider factory={createFakeSurfaceFactory(recorder)}>
          <RouterProvider router={router} />
        </ChartSurfaceProvider>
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
